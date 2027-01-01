/**
 * 2026-12-31 修复的固化回归：A 机两个「失败原因看不见」的现场。
 *
 * 背景（A 机 2026-12-29 21:56 ~ 12-30 21:30，四轮一模一样）：
 *
 *  · YouTube：`⚠️ YT01 看了 6 条（真播 0 条，共 0 秒） · 无动作`
 *    实际是连续 6 条都放不起来、开跑 127 秒就熔断退场了，但 `yt-warmup.mjs`
 *    的 giveUp 从来没传给 `judgeWarmupRun`，流水里看不出是"熔断"还是"跑了 8 分钟一条没播"。
 *    而且 6 条 < judgeWarmupRun 的样本门槛 8，光靠"连续未播"也抓不到 —— giveUp 是唯一通道。
 *
 *  · Instagram：`❌ INS06  undefined  看 0 条/0 秒` —— 重试兜底对象漏了 verdict 字段，
 *    真实原因（Page.goto: NS_ERROR_NET_RESET）只进了 problems，界面上变成 undefined。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { judgeWarmupRun } from '../../src/warmup.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** YT01 现场的原始形态：6 条，一条都没播成。 */
const sixMissed = () =>
  Array.from({ length: 6 }, () => ({ played: false, watchedSec: 0, actions: [] }));

test('YouTube 连续 6 条放不起来 → giveUp 把"熔断"写进问题，而不是只说"只养了 0 秒"', () => {
  // 没有 giveUp 时：0 秒只是被笼统判成"提前退场"，看不出是连续 6 条都放不起来
  const noGiveUp = judgeWarmupRun(sixMissed(), null, { planSec: 480 });
  assert.equal(noGiveUp.ok, false, '0 秒本身就会判失败（走"提前退场"那条判据）');
  assert.doesNotMatch(noGiveUp.problems.join('；'), /中途熔断|连续 \d+ 条视频没能播放/,
    '6 条样本 < 8 门槛，"连续未播"判据不生效，没有 giveUp 就没人说得出真因');

  const withGiveUp = judgeWarmupRun(sixMissed(), null, {
    planSec: 480,
    giveUp: '连续 6 条放不起来，首页不给播',
  });
  assert.equal(withGiveUp.ok, false);
  assert.match(withGiveUp.problems.join('；'), /中途熔断：连续 6 条放不起来/);
});

test('giveUp 里的数字是真实条数，不是写死的 6', () => {
  const r = judgeWarmupRun(sixMissed(), null, { giveUp: '连续 7 条放不起来，首页不给播' });
  assert.match(r.problems.join('；'), /连续 7 条/);
});

test('giveUp 为空串 / 未传 → 不加"中途熔断"（不误报正常跑完的轮次）', () => {
  const played = Array.from({ length: 12 }, () => ({ played: true, watchedSec: 14, actions: [] }));
  for (const extra of [{ planSec: 480 }, { planSec: 480, giveUp: '' }, { planSec: 480, giveUp: '   ' }]) {
    const r = judgeWarmupRun(played, null, extra);
    assert.equal(r.ok, true);
    assert.doesNotMatch(r.problems.join('；'), /中途熔断/);
  }
});

test('yt-warmup.mjs 的三处提前退场都把原因记进 giveUp，并真的传给判定', () => {
  const src = fs.readFileSync(path.join(ROOT, 'scripts/yt-warmup.mjs'), 'utf-8');
  assert.match(src, /let giveUp = ''/, '必须有 giveUp 变量');
  // 三处 break：循环上限 / 连续推不动 / 连续放不起来
  assert.match(src, /giveUp = `循环 \$\{loops\} 次都推不动同一条视频`/, '循环上限要记原因');
  assert.match(src, /giveUp = '连续 2 次都推不动，Shorts 流不换内容'/, '推不动要记原因');
  assert.match(src, /giveUp = `连续 \$\{noPlayStreak\} 条放不起来，首页不给播`/, '连续未播要记原因');
  // 传给 judgeWarmupRun（否则记了也白记）
  assert.match(src, /judgeWarmupRun\(records, caps, \{[\s\S]{0,200}?giveUp,/, 'giveUp 必须传进 judgeWarmupRun');
});

test('ins-warmup.mjs 的重试兜底对象必须自带 verdict（否则汇总行打 undefined）', () => {
  const src = fs.readFileSync(path.join(ROOT, 'scripts/ins-warmup.mjs'), 'utf-8');
  const tail = src.slice(src.indexOf('if (attempt.value) results.push(attempt.value)'));
  const block = tail.slice(0, tail.indexOf('const gapSec'));
  assert.match(block, /verdict:/, '兜底对象要有 verdict 字段');
  assert.match(block, /一条视频都没播起来/, 'verdict 要带人话原因');
  assert.doesNotMatch(block, /results\.push\(\{ env, platform: 'instagram', ok: false, error: attempt[\s\S]{0,80}summary:/,
    '不许退回"没有 verdict 的一行式 push"');
});

/**
 * 2026-12-31 B 机装机暴露：打包后 platforms.json 读不到。
 * 打包后 __dirname 在 app.asar 里，而 config/ 被 extraResources 放到 app.asar.unpacked/。
 * 这里钉住两件事：开发态能读到 6 个平台；asar → asar.unpacked 的替换规则不会误伤。
 */
test('platforms.json 开发态读到全部 6 个平台（内置兜底只有 tiktok，不能悄悄退回去）', async () => {
  const { getAllPlatforms } = await import('../../src/platforms/index.js');
  const keys = getAllPlatforms().map((p) => p.key).sort();
  assert.deepEqual(keys, ['facebook', 'instagram', 'tiktok', 'x', 'xiaohongshu', 'youtube']);
});

test('打包路径替换：app.asar → app.asar.unpacked（已 unpacked 的不能再替换）', () => {
  const fake = 'C:\\app\\resources\\app.asar\\src\\platforms';
  assert.equal(
    fake.replace(/app\.asar(?!\.unpacked)/, 'app.asar.unpacked'),
    'C:\\app\\resources\\app.asar.unpacked\\src\\platforms',
  );
  const already = 'C:\\app\\resources\\app.asar.unpacked\\src\\platforms';
  assert.equal(already.replace(/app\.asar(?!\.unpacked)/, 'app.asar.unpacked'), already);
});
