import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import {
  normalizeWarmupDefaults,
  applyWarmupDefaults,
  readWarmupDefaults,
  writeWarmupDefaults,
  patchWarmupDefaults,
  isUnset,
  FIELD_TO_JOB_KEY,
} from '../../src/warmup-defaults.js';

function tmpFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wd-'));
  return path.join(dir, 'warmup-defaults.json');
}

test('normalize：全空 → {}，不写一堆空字符串进文件', () => {
  assert.deepEqual(normalizeWarmupDefaults({}), {});
  assert.deepEqual(normalizeWarmupDefaults({ keywords: '', likes: '  ', gapMin: null, gapMax: undefined }), {});
  assert.deepEqual(normalizeWarmupDefaults(null), {});
});

test('normalize：整数夹到边界，非数字直接丢', () => {
  assert.equal(normalizeWarmupDefaults({ likes: '999' }).likes, 20);   // 上限 20
  assert.equal(normalizeWarmupDefaults({ likes: '-5' }).likes, 0);     // 下限 0
  assert.equal(normalizeWarmupDefaults({ gapMax: '9999' }).gapMax, 600);
  assert.deepEqual(normalizeWarmupDefaults({ likes: 'abc' }), {});      // NaN 不留
  assert.equal(normalizeWarmupDefaults({ searchEveryMin: '3.9' }).searchEveryMin, 3);
});

test('normalize：区间写反（min>max）自动对调', () => {
  const r = normalizeWarmupDefaults({ gapMin: '120', gapMax: '45' });
  assert.equal(r.gapMin, 45);
  assert.equal(r.gapMax, 120);
  const s = normalizeWarmupDefaults({ searchEveryMin: '9', searchEveryMax: '2' });
  assert.equal(s.searchEveryMin, 2);
  assert.equal(s.searchEveryMax, 9);
});

test('normalize：关键词统一归一成逗号串（多行 / 顿号 / 分号都认）', () => {
  // 2026-12-17：界面上的关键词框从单行 input 换成了多行 textarea。存盘必须只剩逗号一种形态 ——
  // 多行原文原样进 config 后，调度器会 `--keywords "词1\n词2"` 丢给命令行，
  // Windows 上换行会被当参数分隔吃掉后半截，用户填了 10 个词实际只搜 1 个。
  assert.equal(normalizeWarmupDefaults({ keywords: '  a, b ,c ' }).keywords, 'a,b,c');
  assert.equal(normalizeWarmupDefaults({ keywords: '涨粉\n起号\n出海' }).keywords, '涨粉,起号,出海');
  assert.equal(normalizeWarmupDefaults({ keywords: '涨粉、起号；出海' }).keywords, '涨粉,起号,出海');
});

test('normalize：关键词去重 / 传数组也接（预设 keywords 就是数组）', () => {
  assert.equal(normalizeWarmupDefaults({ keywords: ['xnow', '涨粉'] }).keywords, 'xnow,涨粉');
  assert.equal(normalizeWarmupDefaults({ keywords: 'a,A,a' }).keywords, 'a');
  assert.deepEqual(normalizeWarmupDefaults({ keywords: [] }), {});
});

test('isUnset：空白字符串 / null / undefined 都算没设，0 算设了', () => {
  assert.equal(isUnset(undefined), true);
  assert.equal(isUnset(null), true);
  assert.equal(isUnset(''), true);
  assert.equal(isUnset('   '), true);
  assert.equal(isUnset(0), false);
  assert.equal(isUnset('0'), false);
});

test('read：文件不存在返回 {}（养号照常跑，回落脚本默认）', () => {
  assert.deepEqual(readWarmupDefaults(tmpFile()), {});
});

test('read：文件损坏也返回 {}，不抛错', () => {
  const f = tmpFile();
  fs.ensureDirSync(path.dirname(f));
  fs.writeFileSync(f, '{ 这不是 json');
  assert.deepEqual(readWarmupDefaults(f), {});
});

test('write + read 往返：存下去的值能原样读回来', () => {
  const f = tmpFile();
  const saved = writeWarmupDefaults({ keywords: 'xnow,涨粉', likes: '3', gapMin: '30', gapMax: '60' }, f);
  assert.equal(saved.likes, 3);
  const back = readWarmupDefaults(f);
  assert.deepEqual(back, { keywords: 'xnow,涨粉', likes: 3, gapMin: 30, gapMax: 60 });
  // 不该留临时文件
  assert.equal(fs.existsSync(`${f}.tmp`), false);
});

test('write：写入前自动建目录（数据目录被清空也能存）', () => {
  const f = tmpFile();
  fs.removeSync(path.dirname(f));            // 模拟 config 目录被清掉
  assert.equal(fs.existsSync(path.dirname(f)), false);
  writeWarmupDefaults({ likes: '1' }, f);
  assert.equal(fs.existsSync(f), true);
});

test('apply：闹钟留空用全局值', () => {
  const job = { id: 'j1', mode: 'warmup', warmupKeywords: '', warmupLikes: '' };
  const out = applyWarmupDefaults(job, { keywords: 'xnow', likes: 5, gapMin: 10 });
  assert.equal(out.warmupKeywords, 'xnow');
  assert.equal(out.warmupLikes, 5);
  assert.equal(out.warmupGapMin, 10);
  assert.equal(out.mode, 'warmup');   // 其它字段不动
});

test('apply：闹钟自己填了就以闹钟为准', () => {
  const job = { warmupLikes: 1, warmupKeywords: '自己的词' };
  const out = applyWarmupDefaults(job, { likes: 5, keywords: 'xnow' });
  assert.equal(out.warmupLikes, 1);
  assert.equal(out.warmupKeywords, '自己的词');
});

test('apply：闹钟写 0（明确不点赞）不能被全局值盖掉', () => {
  const out = applyWarmupDefaults({ warmupLikes: 0 }, { likes: 5 });
  assert.equal(out.warmupLikes, 0);
});

test('apply：全局也为空时保持空（继续回落脚本内置默认）', () => {
  const out = applyWarmupDefaults({ warmupFollows: '' }, {});
  assert.equal(out.warmupFollows, '');
});

test('apply：不改原对象（调用方还要拿原值写日志）', () => {
  const job = { warmupLikes: '' };
  applyWarmupDefaults(job, { likes: 7 });
  assert.equal(job.warmupLikes, '');
});

test('patch：没提到的键连一个字符都不动（上一版存的长值不会被今天的规则改写）', () => {
  // 复审 P2（2026-12-17）：patch 以前走 readWarmupDefaults + writeWarmupDefaults，
  // 两头都跑 normalize —— 只改一个 likes，也会把别的页存的 80 字评论顺手截成 60 字。
  // 现在改成原样读 + 原样写，只有本次 patch 提到的键会变。
  const f = tmpFile();
  const longComment = '这'.repeat(80); // 超过 COMMENT_MAX_LEN(60)
  fs.writeJsonSync(f, { comments: longComment, likes: 3 });
  patchWarmupDefaults({ likes: 5 }, f);
  const after = fs.readJsonSync(f);
  assert.equal(after.comments, longComment, '别的页存的评论不能被顺带截断');
  assert.equal(after.likes, 5, '这次提到的键要真的写进去');
});

test('patch：传了空值 = 删掉这个键（回内置），没传 = 保留', () => {
  const f = tmpFile();
  fs.writeJsonSync(f, { keywords: '涨粉,起号', likes: 3 });
  patchWarmupDefaults({ keywords: '' }, f);
  const after = fs.readJsonSync(f);
  assert.ok(!('keywords' in after), '清空关键词要删键，让脚本回落内置词库');
  assert.equal(after.likes, 3, '没提到的键要保留');
});

test('字段映射表覆盖界面全部项 + 截止时间 + 评论', () => {
  // 12-14 加了第 9 项 endBefore（养到几点就停），界面「养号设置」页也补了对应输入框。
  // 12-16 加了第 10/11 项：comments（词库，多行文本）+ commentsPerAccount（每号几条）。
  //
  // 不再用「长度等于 N」断言：每加一个字段就挂一次，而它真正要防的是
  // 「界面上加了个输入框、映射表忘了加」—— 那种漏掉用数字断言根本抓不住。
  // 现在逐项点名，缺哪个直接报哪个。
  for (const k of [
    'keywords', 'likes', 'favorites', 'follows',
    'searchEveryMin', 'searchEveryMax', 'gapMin', 'gapMax', 'endBefore',
    'comments', 'commentsPerAccount',
  ]) {
    assert.ok(k in FIELD_TO_JOB_KEY, `映射表缺 ${k}：界面上填了也传不到脚本`);
  }
  for (const [k, v] of Object.entries(FIELD_TO_JOB_KEY)) {
    assert.ok(v.startsWith('warmup'), `${k} → ${v} 应该是 warmupXxx`);
  }
  assert.equal(FIELD_TO_JOB_KEY.endBefore, 'warmupEndBefore', '截止时间必须映射到 job 的 warmupEndBefore');
  assert.equal(FIELD_TO_JOB_KEY.comments, 'warmupComments');
  assert.equal(FIELD_TO_JOB_KEY.commentsPerAccount, 'warmupCommentsPerAccount');
});

// ── 界面保存口子（2026-12-17）────────────────────────────────────────────
// 两个页面共用同一个 config 文件，但各自只该写自己那几项。
// 走整份覆盖写（saveWarmupDefaults）时，form 里没有的键会被当场写成空 ——
// 也就是「在养号设置页点保存 → 评论词库整个清空」，这种事故比 bug 难发现得多，
// 所以直接对源码钉一条，谁改回整份覆盖谁测挂。
for (const [page, ownKey] of [
  ['WarmupSettings.vue', 'keywords'],
  ['WarmupComments.vue', 'comments'],
]) {
  test(`界面：${page} 保存必须走 patch（只写自己那几项，别清空别人的）`, () => {
    const src = fs.readFileSync(
      new URL(`../../src/renderer/views/${page}`, import.meta.url), 'utf8');
    // 断言的是"真的调了这个 IPC"，不是"文件里出现过这个词"—— 写死 includes 的话，
    // 一句注释就能骗过去（复审 P2，2026-12-17）。所以带上 xnowpost 前缀和调用括号。
    assert.match(src, /xnowpost\?*\.patchWarmupDefaults\?*\.\s*\(/,
      `${page} 保存要真的调 patchWarmupDefaults（${ownKey} 之外的值不能被覆盖）`);
    assert.ok(!/xnowpost\?*\.saveWarmupDefaults/.test(src),
      `${page} 不能调 saveWarmupDefaults：整份覆盖写会把另一页配好的内容清空`);
  });
}
