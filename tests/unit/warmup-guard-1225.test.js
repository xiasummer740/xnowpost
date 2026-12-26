/**
 * 养号告警守门（2026-12-25 A 机实跑暴露的 4 类告警）。
 *
 * 老板要求：A 机 1.13.178 养号时反复出现这 4 句告警，要做成「改坏了就会红」的守门单测。
 *
 *   ① ⚠️ 第 N 条没能播放（可能被拦/白屏）
 *   ② ⚠️ 点赞/收藏/关注点了但没确认到变化
 *   ③ ⚠️ 点「下一个」后内容没变（可能卡在同一条）
 *   ④ ⚠️ 这条视频读不到点赞/收藏/关注按钮（页面结构可能变了）
 *
 * 这 4 句本身不是 bug，**它们周围的止损判据**才是当年真金白银换来的：
 *   - 不设 6 条上限 → 2026-10-23 TK04/TK05 整轮 12 分钟 40 条全「没能播放」，白烧 20 分钟；
 *   - 动作失败不先扣额度 → 2026-12-16 真机点赞尝试 57 次只成 5 次，额度被当成「尝试次数」；
 *   - 卡住不换键 → 箭头被吃掉就整轮退场；
 *   - 读不到按钮逐条告警 → 日志刷屏，收尾汇总被迫取消。
 *
 * 钉法：先把注释剥掉再断言（注释里就写着 "noPlayStreak >= 6" 这类字样，
 * 不剥会把注释当代码，测试永远假绿）；只钉**结构性判据**（阈值、语句先后、去重条件），
 * 不钉文案 —— 改措辞不会红，删掉止损逻辑一定红。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SRC = fs.readFileSync(path.join(ROOT, 'scripts/tk-warmup.mjs'), 'utf-8');

/** 把注释替换成等长空白（保留换行与下标），避免注释里的示例代码被当成真代码。 */
function stripComments(s) {
  return s
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/^[ \t]*\/\/[^\n]*/gm, (m) => m.replace(/[^\n]/g, ' '));
}

const CODE = stripComments(SRC);

test('① 连续 6 条放不起来就退出（不许开着浏览器空耗整轮）', () => {
  const guard = CODE.indexOf('noPlayStreak >= 6');
  assert.ok(guard > 0, '丢了「连续 6 条没能播放就退出」的止损（2026-10-23 TK04/TK05 白烧 20 分钟）');
  assert.match(CODE.slice(guard, guard + 300), /break/, '连续 6 条没能播放后必须 break，不能只打日志继续翻');
  assert.ok(CODE.indexOf('noPlayStreak = 0', guard) > guard, '播放成功后必须把连续计数清零，否则累计值会误触发');
});

test('② 点赞/收藏/关注：先扣额度再点（判据瞎了也不会一路点下去）', () => {
  for (const [field, kind] of [['likes', 'like'], ['favorites', 'favorite'], ['follows', 'follow']]) {
    const dec = CODE.indexOf(`budgets.${field}--`);
    const call = CODE.indexOf(`clickAndVerify(page, '${kind}'`);
    assert.ok(dec > 0, `${kind}: 找不到 budgets.${field}--（额度扣减不见了）`);
    assert.ok(call > 0, `${kind}: 找不到 clickAndVerify 调用`);
    assert.ok(
      dec < call,
      `${kind}: 扣额度必须在点击之前 —— 否则判据失效时会把「额度」变成「尝试次数」（2026-12-16 真机 57 次点成 5 次）`,
    );
  }
});

test('③ 连推两次不动就切键盘强推，键盘再不动当场收（不许留第三次）', () => {
  const guard = CODE.indexOf('stuckStreak >= 2');
  assert.ok(guard > 0, '丢了「连推两次不动就换 ↓ 键」的判据');
  assert.ok(CODE.indexOf('forceKey: true') > guard, '切键盘那一支必须真的用 forceKey');
  // 原来写成 === 2 时，forceKey 失败会落回下一轮再跑一次完整的四轮 nextVideo（白耗 8 秒）
  assert.equal(CODE.indexOf('stuckStreak === 2'), -1, '比较不能只等于 2，必须 >= 2');
  assert.ok(CODE.indexOf('stuckStreak = 0', guard) > guard, '成功换条后必须把卡住计数清零');
});

test('④ 读不到动作按钮：整轮只告警一次（不能逐条刷屏）', () => {
  const guard = CODE.indexOf('noBtnCount === 1');
  assert.ok(guard > 0, '丢了「读不到按钮只告警一次」的去重条件');
  assert.match(CODE, /!st\.like\s*&&\s*!st\.favorite\s*&&\s*!st\.follow/, '「读不到按钮」的判据必须是三个都空');
});

test('⑤ 告警要进 problems，收尾要能读出结论（不能只在日志里滚过去）', () => {
  assert.match(CODE, /judgeWarmupRun/, '收尾判定函数不能丢');
  assert.match(CODE, /problems/, 'problems 字段不能丢（账号页健康体检读的就是它）');
});
