/**
 * 「补跑今天错过的闹钟」与「中断轮次标记」的单测。
 *
 * 这两件事都直接改用户对"定时任务到底跑没跑"的认知，错一次的代价是：
 *   · 补跑把半夜的任务拖到晚上跑（抢环境、发错时间）→ 所以有 minAge/maxAge。
 *   · 把正常跑完的轮次标成"被中断" → 所以已有收尾记录就不写。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { pickCatchUpJobs, parseHHMM, describeCatchUp } from '../../src/catch-up.js';
import { detectInterruptedRun } from '../../electron/lib/interrupted-run.js';

const jobs = [
  { id: 23, time: '02:00', mode: 'warmup', label: '养号', enabled: true },
  { id: 27, time: '07:00', mode: 'batch', label: '批量生成+发布', enabled: true },
  { id: 11, time: '06:00', mode: 'collect', label: '数据采集 + 日报', enabled: true },
  { id: 30, time: '18:10', mode: 'warmup', label: '养号', enabled: false },
];

test('parseHHMM：合法/非法时间', () => {
  assert.equal(parseHHMM('07:00'), 420);
  assert.equal(parseHHMM('0:05'), 5);
  assert.equal(parseHHMM('24:00'), -1);
  assert.equal(parseHHMM('7:0'), -1);
  assert.equal(parseHHMM(''), -1);
});

test('pickCatchUpJobs：只挑"今天过点、没有记录、已启用"的', () => {
  const nowMin = 11 * 60;           // 11:00
  const picked = pickCatchUpJobs({ jobs, runsToday: [{ jobId: 27, result: 'ok' }], nowMin });
  assert.deepEqual(picked.map((x) => x.job.id), [23, 11], '07:00 今天跑过 → 不补；18:10 未启用 → 不补');
  assert.equal(picked[0].lateMin, 9 * 60);  // 02:00 → 11:00 晚 9 小时
});

test('pickCatchUpJobs：刚过点（<5 分钟）不抢 cron 的活', () => {
  const picked = pickCatchUpJobs({ jobs, runsToday: [], nowMin: 7 * 60 + 2 }); // 07:02
  assert.deepEqual(picked.map((x) => x.job.id), [23, 11], '07:00 才过 2 分钟 → 交给 cron');
});

test('pickCatchUpJobs：太老的不补（默认 12 小时）', () => {
  const picked = pickCatchUpJobs({ jobs, runsToday: [], nowMin: 22 * 60 }); // 22:00
  assert.deepEqual(picked.map((x) => x.job.id), [], '02:00 已过 20 小时、07:00 过 15 小时、06:00 过 16 小时 → 全不补');
});

test('pickCatchUpJobs：maxAgeMin 可调；skipped 也算"跑过"', () => {
  const picked = pickCatchUpJobs({
    jobs, runsToday: [{ jobId: 23, result: 'skipped' }], nowMin: 9 * 60, maxAgeMin: 24 * 60,
  });
  assert.deepEqual(picked.map((x) => x.job.id), [11, 27], '23 今天跳过了也算跑过；06:00 与 07:00 都补（按时间升序）');
});

test('pickCatchUpJobs：deferred（等锁超时被放弃）不算跑过，当天还要能补（P1-8）', () => {
  const picked = pickCatchUpJobs({
    jobs,
    runsToday: [{ jobId: 23, result: 'skipped', deferred: true }],
    nowMin: 9 * 60,
    maxAgeMin: 24 * 60,
  });
  // 23 只是「排不上队、没真跑」，不能被当成今天跑过 —— 否则这条内容当天彻底没机会
  assert.ok(picked.some((x) => x.job.id === 23), 'deferred 的 23 必须还能补跑');
  const all = picked.map((x) => x.job.id);
  assert.deepEqual(all, [23, 11, 27], '三个都补（02:00 → 06:00 → 07:00 按时间升序）');
});

test('pickCatchUpJobs：deferred=false 或没有这个字段 → 照旧算跑过（老记录文件兼容）', () => {
  const picked = pickCatchUpJobs({
    jobs,
    runsToday: [{ jobId: 23, result: 'ok', deferred: false }, { jobId: 11, result: 'ok' }],
    nowMin: 9 * 60,
    maxAgeMin: 24 * 60,
  });
  assert.deepEqual(picked.map((x) => x.job.id), [27]);
});

test('describeCatchUp：日志人话（小时/分钟都要对）', () => {
  assert.equal(describeCatchUp({ job: { time: '02:00', label: '养号' }, lateMin: 372 }), '02:00 养号（晚 6 小时 12 分）');
  assert.equal(describeCatchUp({ job: { time: '07:00', label: '批量' }, lateMin: 8 }), '07:00 批量（晚 8 分钟）');
});

test('detectInterruptedRun：日志里最后一条 🚀 没收尾 → 判为被中断', () => {
  const lines = [
    '[2026-11-15 02:00:00] 🚀 养号 任务开始（超时预算 23280s）',
    '[2026-11-15 02:10:00] ✅ TK01 看了 21 条',
    '[2026-11-15 03:05:45] ❌ 养号 第1次失败: 退出码 4294967295',
  ];
  const r = detectInterruptedRun({ lines, jobs, runsToday: [] });
  assert.equal(r.jobId, 23);
  assert.equal(r.at, '02:00');
});

test('detectInterruptedRun：已经有收尾记录 → 不重复写', () => {
  const lines = [
    '[2026-11-15 02:00:00] 🚀 养号 任务开始（超时预算 23280s）',
    '[2026-11-15 02:10:00] ✅ TK01 看了 21 条',
  ];
  const r = detectInterruptedRun({ lines, jobs, runsToday: [{ jobId: 23, result: 'interrupted', finishedAt: '2026-11-15T03:00:00Z' }] });
  assert.equal(r, null);
});

test('detectInterruptedRun：整轮跑完了（有收尾行）→ 不是中断', () => {
  const lines = [
    '[2026-11-15 02:00:00] 🚀 养号 任务开始（超时预算 23280s）',
    '[2026-11-15 02:30:00] ✅ 养号 完成',
  ];
  assert.equal(detectInterruptedRun({ lines, jobs, runsToday: [] }), null);
});

test('detectInterruptedRun：空日志/没跑过 → null', () => {
  assert.equal(detectInterruptedRun({ lines: [], jobs, runsToday: [] }), null);
  assert.equal(detectInterruptedRun({ lines: ['[2026-11-15 01:00:00] 🚀 养号 任务开始'], jobs: [], runsToday: [] })?.jobId, null);
});
