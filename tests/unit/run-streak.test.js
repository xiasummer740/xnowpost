/**
 * 连续失败判据（electron/lib/run-streak.js）。
 *
 * 背景：2026-11-18 首页任务表背景里「批量生成+发布」连跑四轮全失败，页首还写「一切就绪」。
 * 这些用例钉住三件事：哪些结果码算失败、非失败码必须**断链**、手动轮次不参与。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { computeRunStreaks, buildStreakView } from '../../electron/lib/run-streak.js';

const rec = (jobId, result, finishedAtMs, reason = '') => ({ jobId, result, finishedAtMs, reason });

test('两轮连续失败 → 报 count 2', () => {
  const out = computeRunStreaks([
    rec(27, 'failed', 1000, '引擎异常退出 (code: 1)'),
    rec(27, 'failed', 2000, 'API 余额不足'),
  ]);
  assert.equal(out[27].count, 2);
  // 取**最近**那条的 reason（用户要看到的是最后一次为什么挂）
  assert.equal(out[27].reason, 'API 余额不足');
});

test('中间夹一次成功 → 只数最新那段', () => {
  const out = computeRunStreaks([
    rec(27, 'failed', 1000),
    rec(27, 'ok', 2000),
    rec(27, 'failed', 3000),
    rec(27, 'failed', 4000),
  ]);
  assert.equal(out[27].count, 2);
});

test('只有一轮失败 → 不报（count < 2）', () => {
  const out = computeRunStreaks([rec(27, 'failed', 1000)]);
  assert.equal(out[27], undefined);
});

test('interrupted 不是失败，而且会断链', () => {
  const out = computeRunStreaks([
    rec(27, 'failed', 1000),
    rec(27, 'failed', 2000),
    rec(27, 'interrupted', 3000),
  ]);
  assert.equal(out[27], undefined, '最新一轮是"应用重启打断"，不该报连续失败');
});

test('partial / insufficient / skipped 都不算失败', () => {
  for (const res of ['partial', 'insufficient', 'skipped']) {
    const out = computeRunStreaks([rec(9, 'failed', 1000), rec(9, res, 2000)]);
    assert.equal(out[9], undefined, `${res} 不该被当成失败`);
  }
});

test('timeout 算失败，unconfirmed 只断链不算失败', () => {
  // timeout：任务真的跑不完
  const a = computeRunStreaks([rec(3, 'timeout', 1000), rec(3, 'timeout', 2000)]);
  assert.equal(a[3].count, 2);
  assert.equal(a[3].result, 'timeout');

  // unconfirmed：发了但没证明公开 —— 记录原文是「成功 10，失败 1（09），未确认 1 条」，
  // 算成"连续失败"会让页首出现「已连续失败 4 轮 —— 成功 10，失败 1」这种自相矛盾的话。
  const b = computeRunStreaks([rec(4, 'failed', 1000), rec(4, 'unconfirmed', 2000)]);
  assert.equal(b[4], undefined, 'unconfirmed 必须断链');

  // 最新一轮是 unconfirmed → 任务本身是跑完了的，不该再报"正在连续失败"
  const c = computeRunStreaks([
    rec(5, 'failed', 1000),
    rec(5, 'failed', 2000),
    rec(5, 'unconfirmed', 3000),
  ]);
  assert.equal(c[5], undefined, '最新一轮是 unconfirmed 就不告警（它已经跑完了）');
});

test('手动轮次（jobId 0 / null）不参与', () => {
  const out = computeRunStreaks([
    rec(0, 'failed', 1000),
    rec(0, 'failed', 2000),
    rec(null, 'failed', 3000),
    rec(null, 'failed', 4000),
  ]);
  assert.deepEqual(out, {});
});

test('输入乱序也按 finishedAtMs 从新到旧判', () => {
  const out = computeRunStreaks([
    rec(5, 'failed', 3000),
    rec(5, 'failed', 1000),
    rec(5, 'ok', 2000),
  ]);
  // 从新到旧：failed(3000) → ok(2000) 停 → count 1
  assert.equal(out[5], undefined);
});

test('不同 job 各算各的', () => {
  const out = computeRunStreaks([
    rec(1, 'failed', 1000),
    rec(1, 'failed', 2000),
    rec(1, 'failed', 3000),
    rec(2, 'failed', 1000),
    rec(2, 'failed', 2000),
  ]);
  assert.equal(out[1].count, 3);
  assert.equal(out[2].count, 2);
});

test('同一 jobId 换了任务（label 不同）→ 断链，别把两个任务算成一段', () => {
  // 真机：`#27` 11-17 13:19 是「养号」失败，11-18 改成「批量生成+发布」又失败三轮。
  // 不按 label 断链就会报「连续失败 4 轮」，并且 reason 取到别的一轮，完全对不上。
  const lab = (jobId, result, ms, label) => ({ jobId, result, finishedAtMs: ms, reason: 'x', label });
  const out = computeRunStreaks([
    lab(27, 'failed', 1000, '养号'),
    lab(27, 'failed', 2000, '批量生成+发布'),
    lab(27, 'failed', 3000, '批量生成+发布'),
    lab(27, 'failed', 4000, '批量生成+发布'),
  ]);
  assert.equal(out[27].count, 3, '只数改名之后那三轮');
  assert.equal(out[27].label, '批量生成+发布');
});

test('结果里带回 label / startedAtMs，界面才能说清"谁、哪一轮"', () => {
  const out = computeRunStreaks([
    { jobId: 28, result: 'failed', finishedAtMs: 2000, startedAtMs: 1900, reason: 'x', label: '批量生成+发布' },
    { jobId: 28, result: 'timeout', finishedAtMs: 3000, startedAtMs: 2800, reason: '超时', label: '批量生成+发布' },
  ]);
  assert.equal(out[28].label, '批量生成+发布');
  assert.equal(out[28].startedAtMs, 2800);
  assert.equal(out[28].result, 'timeout');
});

/* ── buildStreakView：同名不同 id + 已停用（2026-11-29 真机）─────────────────
 * 用户报「上面一直显示报错，下面又是完成了」：真机 `#27`（07:00，启用中，天天 ok）和
 * `#34`（18:00，11-25 之后已停用，连挂四轮）label 一模一样都叫「批量生成+发布」。
 * 这几条钉住：界面必须能区分"哪个任务号、还跑不跑"。 */

const LIVE_JOBS = [
  { id: 27, time: '07:00', label: '批量生成+发布', enabled: true },
  { id: 34, time: '18:00', label: '批量生成+发布', enabled: false },
];

const MIXED_RECORDS = [
  // #27 今天成功
  { jobId: 27, result: 'ok', finishedAtMs: 9000, startedAtMs: 8000, label: '批量生成+发布' },
  // #34 连挂四轮（11-22 ~ 11-25）
  { jobId: 34, result: 'failed', finishedAtMs: 5000, startedAtMs: 4000, label: '批量生成+发布' },
  { jobId: 34, result: 'failed', finishedAtMs: 4000, startedAtMs: 3500, label: '批量生成+发布' },
  { jobId: 34, result: 'failed', finishedAtMs: 3000, startedAtMs: 2500, label: '批量生成+发布' },
  { jobId: 34, result: 'failed', finishedAtMs: 2000, startedAtMs: 1500, label: '批量生成+发布' },
];

test('同名不同 id：只有真连挂的那个进 streak，成功那个不进', () => {
  const v = buildStreakView(MIXED_RECORDS, LIVE_JOBS);
  assert.equal(v[27], undefined, '#27 最近一轮是 ok，不该有连续失败');
  assert.equal(v[34].count, 4);
});

test('已停用的任务必须标出来（否则用户以为是启用中那条在失败）', () => {
  const v = buildStreakView(MIXED_RECORDS, LIVE_JOBS);
  assert.equal(v[34].enabled, false, '#34 在 schedule.json 里 enabled=false');
  assert.equal(v[34].planTime, '18:00', '要能显示"18:00 那条"以便和 07:00 那条区分');
  assert.equal(v[34].label, '批量生成+发布');
});

test('启用中的任务 enabled=true，界面不会误标"已停用"', () => {
  const recs = [
    { jobId: 35, result: 'failed', finishedAtMs: 2000, startedAtMs: 1000, label: '批量生成+发布 (复制)' },
    { jobId: 35, result: 'failed', finishedAtMs: 3000, startedAtMs: 2500, label: '批量生成+发布 (复制)' },
  ];
  const v = buildStreakView(recs, [{ id: 35, time: '13:36', label: '批量生成+发布 (复制)', enabled: true }]);
  assert.equal(v[35].count, 2);
  assert.equal(v[35].enabled, true);
  assert.equal(v[35].planTime, '13:36');
});

test('任务已从 schedule.json 删掉 → 当成不会再跑（enabled=false）', () => {
  const recs = [
    { jobId: 99, result: 'failed', finishedAtMs: 2000, startedAtMs: 1000, label: '老任务' },
    { jobId: 99, result: 'failed', finishedAtMs: 3000, startedAtMs: 2500, label: '老任务' },
  ];
  const v = buildStreakView(recs, LIVE_JOBS);
  assert.equal(v[99].enabled, false);
  assert.equal(v[99].planTime, '');
});

test('buildStreakView 不吞掉 computeRunStreaks 的过滤口径（未确认 / 数据不足仍然断链）', () => {
  const recs = [
    { jobId: 36, result: 'unconfirmed', finishedAtMs: 3000, startedAtMs: 2500, label: 'x' },
    { jobId: 36, result: 'failed', finishedAtMs: 2000, startedAtMs: 1500, label: 'x' },
    { jobId: 36, result: 'failed', finishedAtMs: 1000, startedAtMs: 500, label: 'x' },
  ];
  const v = buildStreakView(recs, []);
  assert.equal(v[36], undefined, '最近的 unconfirmed 要断链，不能把它算成失败');
});
