import test from 'node:test';
import assert from 'node:assert/strict';

import { localDay, runKey, checkRun, jobIdFromRunFile, firedKeysFromRuns } from '../../src/run-dedupe.js';

// 2026-11-18 事故的固化复现：批量生成+发布（#27，17:37）跑完一轮后又被触发一次，
// 差点把 11 条视频整轮重发。守卫必须是「同一 job 同一天只放行一次」。

test('localDay 用本地日期（不是 UTC），格式 YYYY-MM-DD', () => {
  const d = new Date(2026, 10, 18, 0, 30); // 本地 11-18 00:30
  assert.equal(localDay(d), '2026-11-18');
});

test('runKey 按 id 区分同一个闹钟，不按时间（改过时间还是同一个）', () => {
  const a = runKey({ id: 27, time: '17:37', label: '批量生成+发布' }, '2026-11-18');
  const b = runKey({ id: 27, time: '18:37', label: '批量生成+发布' }, '2026-11-18');
  assert.equal(a, '2026-11-18-27');
  assert.equal(a, b);
});

test('没有 id 的脏配置退回 时间|标签，也不会被当成同一个任务', () => {
  const k1 = runKey({ time: '17:37', label: '批量生成+发布' }, '2026-11-18');
  const k2 = runKey({ time: '08:53', label: '养号' }, '2026-11-18');
  assert.notEqual(k1, k2);
  assert.match(k1, /^2026-11-18-17:37\|/);
});

test('第一次触发放行；同一 job 第二次触发被跳过（这就是当晚那次事故）', () => {
  const job = { id: 27, time: '17:37', label: '批量生成+发布' };
  const day = '2026-11-18';
  const fired = new Set();

  const first = checkRun({ job, day, fired });
  assert.equal(first.skip, false);
  assert.equal(first.key, '2026-11-18-27');
  fired.add(first.key);   // runJobTracked 入队时就登记

  const second = checkRun({ job, day, fired });
  assert.equal(second.skip, true);
  assert.match(second.reason, /今天已经跑过/);
  assert.match(second.reason, /#27/);
});

test('跨天不互相影响：明天的同一 job 照常放行', () => {
  const job = { id: 27, time: '17:37', label: '批量生成+发布' };
  const fired = new Set(['2026-11-18-27']);
  const next = checkRun({ job, day: '2026-11-19', fired });
  assert.equal(next.skip, false);
});

test('不同 job 之间互不影响（养号 08:53 与批量 17:37 同一天都能跑）', () => {
  const fired = new Set(['2026-11-18-27']);
  const warm = checkRun({ job: { id: 3, time: '08:53', label: '养号' }, day: '2026-11-18', fired });
  assert.equal(warm.skip, false);
});

test('XNOWPOST_ALLOW_RERUN=1 时显式解除守卫', () => {
  const job = { id: 27, time: '17:37', label: '批量生成+发布' };
  const fired = new Set(['2026-11-18-27']);
  const r = checkRun({ job, day: '2026-11-18', fired, allowRerun: true });
  assert.equal(r.skip, false);
});

test('jobIdFromRunFile 认得调度器写的轮次文件名，坏名字返回 null', () => {
  assert.equal(jobIdFromRunFile('2026-11-18-1737-27.json'), 27);
  assert.equal(jobIdFromRunFile('2026-11-18-0853-3.json'), 3);
  assert.equal(jobIdFromRunFile('2026-11-18-1737-999.json'), 999);
  // 约定是 1~999（src/job-ids.js:22 MAX_JOB_ID），运行时 reconcileJobIds 会把超界的
  // 旧时间戳 id 重发号，所以正常不会出现四位。
  // 2026-12-02 审查 P2-18：正则从 (\d{1,3}) 放宽成 (\d+)。理由是一旦出现认不出的 id，
  // 后果是「重启后当天可以再跑一轮」（发布类 = 重复上传），而这个函数是最后一道守卫，
  // 不值得为「本不该出现」的情况留一个静默失效的口子。
  assert.equal(jobIdFromRunFile('2026-11-18-1737-1000.json'), 1000);
  assert.equal(jobIdFromRunFile('2026-11-18-1737-1783852240727.json'), 1783852240727);
  assert.equal(jobIdFromRunFile('2026-11-18-1737-batch.json'), null);
  assert.equal(jobIdFromRunFile('notes.json'), null);
  assert.equal(jobIdFromRunFile(''), null);
  assert.equal(jobIdFromRunFile(null), null);
});

test('重启后从今天的轮次记录还原守卫（否则重启一次就能再整轮重发）', () => {
  const files = [
    '2026-11-18-0853-3.json',
    '2026-11-18-1737-27.json',
    '2026-11-17-1737-27.json',   // 昨天的不算
    '2026-11-18-1737-batch.json', // 解析不出的不算
  ];
  const fired = firedKeysFromRuns(files, '2026-11-18');
  assert.deepEqual([...fired].sort(), ['2026-11-18-27', '2026-11-18-3']);

  // 还原之后，同一个 job 今天不会再跑
  const again = checkRun({ job: { id: 27, time: '17:37', label: '批量生成+发布' }, day: '2026-11-18', fired });
  assert.equal(again.skip, true);

  // 空目录 / undefined 不炸
  assert.equal(firedKeysFromRuns([], '2026-11-18').size, 0);
  assert.equal(firedKeysFromRuns(undefined, '2026-11-18').size, 0);
});
