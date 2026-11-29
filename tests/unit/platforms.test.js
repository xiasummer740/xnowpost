/**
 * 平台注册表守卫（2026-11-12 加 Ins 平台时立的）
 *
 * 这个文件守的不是"代码能跑"，而是**界面上对用户说的话不许撒谎**：
 *   - 卡片上写「自动发布 ✕」就必须真的没有发布器；
 *   - 卡片上写「采集 ✓」就必须真的在 SCRAPERS 表里注册过；
 *   - 加新平台时漏了哪一步，这里会直接红。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PLATFORMS, CAP_LABELS, platformOf, allPlatforms, capsSummary } from '../../src/renderer/platforms.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');

/** 从 collector/index.js 里抠出 SCRAPERS 注册的键（不 import 它：那会拉起 playwright 一整条依赖链） */
function scraperKeys() {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'collector', 'index.js'), 'utf8');
  const m = src.match(/const SCRAPERS = \{([\s\S]*?)\n\};/);
  assert.ok(m, 'collector/index.js 里找不到 SCRAPERS 表 —— 结构变了，这条守卫要跟着改');
  return [...m[1].matchAll(/^\s*([a-z]+)\s*:/gm)].map((x) => x[1]);
}

/** 有没有该平台专属的发布器文件 */
function hasPublisher(key) {
  return fs.existsSync(path.join(ROOT, 'src', 'publisher', `${key}.js`));
}

test('每个平台定义字段齐全（key/name/emoji/caps/metrics 都得有）', () => {
  for (const p of allPlatforms()) {
    assert.ok(p.key, '缺 key');
    assert.ok(p.name, `${p.key} 缺 name`);
    assert.ok(p.emoji, `${p.key} 缺 emoji`);
    assert.equal(typeof p.caps, 'object', `${p.key} 缺 caps`);
    for (const c of ['collect', 'publish', 'warmup', 'generate']) {
      assert.equal(typeof p.caps[c], 'boolean', `${p.key} 的 caps.${c} 必须是布尔值（界面直接拿它画 ✓/✕）`);
    }
    assert.ok(Array.isArray(p.metrics), `${p.key} 缺 metrics`);
    assert.ok(Array.isArray(p.notes) && p.notes.length > 0, `${p.key} 至少要写一条注意事项`);
  }
});

test('注册表的 key 和 PLATFORMS 的键完全一致（漏一个就会出现点不开的平台卡）', () => {
  const scraper = scraperKeys().sort();
  const ui = Object.keys(PLATFORMS).sort();
  assert.deepEqual(ui, scraper, `界面上有而采集器没注册：${ui.filter((k) => !scraper.includes(k))}；` +
    `采集器有而界面上没定义：${scraper.filter((k) => !ui.includes(k))}`);
});

test('说「采集已接通」的平台必须真的在 SCRAPERS 表里', () => {
  const keys = scraperKeys();
  for (const p of allPlatforms()) {
    if (p.caps.collect) {
      assert.ok(keys.includes(p.key),
        `${p.key} 标了 collect:true，但 SCRAPERS 里没有它 —— 用户点采集会直接「不支持的平台」`);
    }
  }
});

test('说「发布已接通」的平台必须有对应发布器文件', () => {
  for (const p of allPlatforms()) {
    if (p.caps.publish) {
      assert.ok(hasPublisher(p.key),
        `${p.key} 标了 publish:true，但 src/publisher/${p.key}.js 不存在`);
    }
  }
});

test('没有发布器的平台不许标 publish:true（目前只有 TikTok 和 Instagram 接通了发布）', () => {
  for (const p of allPlatforms()) {
    if (!hasPublisher(p.key)) {
      assert.equal(p.caps.publish, false,
        `${p.key} 没有发布器却标了能发 —— 这正是用户最容易被骗的地方`);
    }
  }
});

test('TikTok 是全能力平台（采集/发布/养号/生成都在）', () => {
  const tk = platformOf('tiktok');
  for (const c of ['collect', 'publish', 'warmup', 'generate']) {
    assert.equal(tk.caps[c], true, `TikTok 的 ${c} 应该是接通的`);
  }
});

/**
 * YouTube（2026-11-15）：发布真发过 3 条、养号真机跑通过（刷 Shorts），
 * 所以 caps 里这几项必须是真的；同时"没做的"要写在 todo 里，不许含糊。
 */
test('YouTube：发布（真发 3 条）+ 养号（刷 Shorts）都已接通，且写清了证据与窗口模式', () => {
  const yt = platformOf('youtube');
  assert.equal(yt.caps.publish, true, '已真发 3 条 Shorts');
  assert.equal(yt.caps.warmup, true, 'scripts/yt-warmup.mjs 已真机跑通');
  assert.equal(yt.caps.profile, true, '资料同步（含 @handle / 视频数）已接通');
  assert.ok(yt.notes.some((n) => /yt-warmup\.mjs/.test(n)), '要写明养号脚本名，方便排查');
  assert.ok(yt.notes.some((n) => /Shorts/.test(n)), '养号刷的是 Shorts，这点必须写出来');
  assert.ok(yt.notes.some((n) => /最小化/.test(n)), '窗口模式（最小化而不是 park）是关键坑，必须写在界面上');
  assert.ok(Array.isArray(yt.todo) && yt.todo.length >= 1, 'todo 不能空（横屏长视频还没真发）');
});

test('Instagram：采集/发布/养号都接了，并且写清了真机验证与平台隔离', () => {
  const ins = platformOf('instagram');
  assert.equal(ins.caps.collect, true, 'Ins 采集器已存在（scrapers/instagram.js）');
  assert.equal(ins.caps.publish, true, 'Ins 发布器已写并在真号上实发验证（publisher/instagram.js）');
  assert.equal(ins.caps.warmup, true, 'Ins 养号已写并真机跑通（scripts/ins-warmup.mjs）');
  assert.ok(Array.isArray(ins.todo), 'Ins 必须列出还差哪几件事');
  assert.ok(ins.todo.length >= 1, 'todo 不能空（图文轮播等还没做）');
  // 用户名必填这件事必须写在注意事项里（采集器就是靠它打开主页的）
  assert.ok(ins.notes.some((n) => /username/i.test(n)), 'Ins 的注意事项要提到必须填 username');
  assert.ok(ins.metrics.includes('followers'));
  // 平台隔离是用户明确要求的口径，必须写在界面上让人看得见
  assert.ok(ins.notes.some((n) => /隔离|分开/.test(n)), '要说明 Ins 与 TikTok 的发布/养号是隔离开的');
  // 被停用的号是最常见的坑，必须写在注意事项里（否则会被误判成选择器问题）
  assert.ok(ins.notes.some((n) => /停用|suspended/i.test(n)), '要提示「账号被停用」这种情况');
});

test('平台定义里不许出现"假装能发"的措辞', () => {
  for (const p of allPlatforms()) {
    if (p.caps.publish) continue;
    for (const n of p.notes || []) {
      assert.ok(!/支持自动发布|可以自动发布|自动发帖(已)?支持/.test(n),
        `${p.key} 没接发布，注意事项却写着能自动发：${n}`);
    }
  }
});

test('platformOf 对未知平台给兜底而不是崩（配置里可能有历史脏值）', () => {
  const u = platformOf('myspace');
  assert.equal(u.key, 'myspace');
  assert.equal(u.caps.collect, false);
  assert.equal(u.caps.publish, false);
  assert.ok(u.notes[0].includes('不是已注册的平台'));
  // 空值也要能兜
  const e = platformOf('');
  assert.ok(e.name);
  assert.ok(typeof capsSummary('') === 'string');
  assert.ok(typeof capsSummary(undefined) === 'string');
});

test('能力徽章文案齐全（界面模板直接从 CAP_LABELS 取）', () => {
  for (const c of ['collect', 'publish', 'warmup', 'generate', 'profile']) {
    assert.ok(CAP_LABELS[c], `缺 ${c} 的徽章文案`);
    assert.ok(CAP_LABELS[c].on && CAP_LABELS[c].off);
  }
});

test('capsSummary：接通了就列出来，什么都没接就直说', () => {
  assert.ok(capsSummary('tiktok').includes('采集'));
  assert.ok(capsSummary('tiktok').includes('发布'));
  assert.equal(capsSummary('myspace'), '还不能用（采集/发布/养号都没接）');
});
