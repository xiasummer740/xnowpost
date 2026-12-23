/**
 * 页面侧取值函数（EXTRACT_COUNTS）的守卫测试。
 *
 * 为什么必须有这一组（2026-12-23 事故）：
 * 那个函数是**模板字符串**里的一段浏览器代码，Node 侧只把它当字符串拼，语法对不对
 * 在单测里完全看不见。于是 `location.pathname.match(/\/@([^/?#]+)/)` 里的 `\/`
 * 被模板字符串吃掉，浏览器拿到的是 `match(//@(...))` —— `//` 起行注释，整个函数
 * 语法错误；而调用处 `.catch(() => null)` 把错误吞了。
 *
 * 结果：A 机 56 个号里 53 个「主页没读出粉丝/关注/获赞」，100% 复现，
 * 但日志只写「没读出」，看起来像 TikTok 页面问题，查了一整天才定位到这一行。
 *
 * 所以：求值 + 在假 document 上真跑一遍，缺一不可。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const SRC = path.resolve(import.meta.dirname, '../../src/collector/scrapers/tiktok-profile.js');

/** 把源码里的 EXTRACT_COUNTS 原样取出来，并按模板字符串求值（= 浏览器真正收到的代码） */
function browserCode() {
  const src = fs.readFileSync(SRC, 'utf-8');
  const start = src.indexOf('const EXTRACT_COUNTS = `');
  assert.ok(start >= 0, '源码里找不到 EXTRACT_COUNTS');
  const bodyStart = src.indexOf('`', start) + 1;
  const bodyEnd = src.indexOf('`;', bodyStart);
  assert.ok(bodyEnd > bodyStart, '找不到 EXTRACT_COUNTS 的结尾');
  const raw = src.slice(bodyStart, bodyEnd);
  const bt = String.fromCharCode(96);
  // eslint-disable-next-line no-eval
  return eval(bt + raw + bt);
}

const CODE = browserCode();

/** 在假页面上跑一次，返回函数结果 */
function runOn(ssrData, { pathname = '/@tiktok', domCount = 0, bodyText = '' } = {}) {
  const doc = {
    getElementById: (id) => (id === '__UNIVERSAL_DATA_FOR_REHYDRATION__' && ssrData !== undefined
      ? { textContent: typeof ssrData === 'string' ? ssrData : JSON.stringify(ssrData) }
      : null),
    querySelector: () => null,
    querySelectorAll: () => new Array(domCount).fill({}),
    body: { innerText: bodyText },
  };
  const loc = { pathname, href: `https://www.tiktok.com${pathname}` };
  // eslint-disable-next-line no-new-func
  return new Function('document', 'location', 'return ' + CODE)(doc, loc);
}

/** 造一份和 TikTok 真实结构一致的 SSR 数据 */
function ssr({ uid = 'tiktok', followers = '98173327', following = '2', heart = '473504557' } = {}) {
  return {
    __DEFAULT_SCOPE__: {
      'webapp.user-detail': {
        userInfo: {
          user: { uniqueId: uid },
          stats: { followerCount: Number(followers), followingCount: Number(following) },
          statsV2: { followerCount: followers, followingCount: following, heartCount: heart, heart },
        },
      },
    },
  };
}

test('EXTRACT_COUNTS 求值后必须是合法 JS（模板字符串不许吃掉正则的转义）', () => {
  assert.doesNotThrow(() => new Function('return ' + CODE), '浏览器端代码语法错误 —— 检查模板字符串里的反斜杠');
  // 语法检查才是本质判据；这里再确认 handle 走的是字符串切分（不用正则，就没有转义坑）
  assert.match(CODE, /location\.pathname\.split\('\/@'\)/, 'handle 应该用字符串切分取，别再写正则字面量');
});

test('真实结构的 SSR → 粉丝/关注/获赞 三个数都能读出来', () => {
  const out = runOn(ssr());
  assert.equal(out.followers, '98173327');
  assert.equal(out.following, '2');
  assert.equal(out.likes, '473504557');
  assert.match(out.diag, /SSR 有/);
  assert.match(out.diag, /statusCode/);
});

test('新号 0 粉 0 关注也是真值，不能当成"没读到"', () => {
  const out = runOn(ssr({ followers: '0', following: '0', heart: '0' }));
  assert.equal(out.followers, '0');
  assert.equal(out.following, '0');
});

test('UID 与本页 @handle 不一致 → 不采信 SSR（别把别人的数记成自己的）', () => {
  const out = runOn(ssr({ uid: 'someoneelse' }), { pathname: '/@tiktok' });
  assert.equal(out.followers, null);
  assert.equal(out.following, null);
  // 诊断里仍要能看出 uid 是什么，方便事后定位
  assert.match(out.diag, /uid=somoneelse|uid=someoneelse/);
});

test('pathname 带 query / 结尾斜杠时 handle 仍能正确切出来', () => {
  for (const p of ['/@tiktok/', '/@tiktok?lang=zh', '/@tiktok#top']) {
    const out = runOn(ssr(), { pathname: p });
    assert.equal(out.followers, '98173327', `pathname=${p} 时应该仍能对上 uid`);
  }
});

test('页面没有 SSR 脚本 → 不抛错，三个数全 null，诊断说清是"不存在"', () => {
  const out = runOn(undefined, { domCount: 0 });
  assert.equal(out.followers, null);
  assert.equal(out.following, null);
  assert.equal(out.likes, null);
  assert.match(out.diag, /SSR 脚本不存在/);
  assert.match(out.diag, /data-e2e 命中 0/);
});

test('data-e2e 已从 TikTok 主页消失这件事必须体现在诊断里（DOM 兜底现在是死的）', () => {
  const out = runOn(undefined, { domCount: 0 });
  assert.match(out.diag, /data-e2e/);
});
