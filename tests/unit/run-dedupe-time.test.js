import test from 'node:test';
import assert from 'node:assert/strict';

import { buildRunRecord } from '../../src/scheduled-run.js';
import { checkRun, seedFiredFromRecords, unlockRescheduled } from '../../src/run-dedupe.js';

// 2026-12-24 事故的固化复现（问题①）：
// 组 #1 20:47 跑过一轮（id 901000），老板把时间改成 23:26 重存，期间应用升级重启过。
// 旧实现解锁「今天跑过」只跟内存里的 LAST_JOB_TIME 比，重启后表是空的 → 比对不发生
// → 23:26 到点被「今天已经跑过」静默跳过。修法：跑的是几点那一版随轮次记录落盘，重启后从记录里还原。

const DAY = '2026-12-24';

test('轮次记录记下这一轮跑的是几点那一版', () => {
  const rec = buildRunRecord({ job: { id: 901000, time: '20:47', label: '改时', mode: 'warmup' } });
  assert.equal(rec.time, '20:47');
  // 老闹钟没有 time 就不写这个键，老记录结构保持一致
  const bad = buildRunRecord({ job: { id: 1, time: '瞎写', label: 'x' } });
  assert.equal('time' in bad, false);
});

test('重启还原：记录里的 time 一起还原；deferred 不算跑过', () => {
  const entries = [
    { name: `${DAY}-2047-901000.json`, record: { jobId: 901000, time: '20:47', result: 'ok', deferred: false } },
    { name: `${DAY}-2047-901003.json`, record: { jobId: 901003, result: 'skipped', deferred: true } },
    { name: '2026-12-23-2326-901000.json', record: { jobId: 901000, time: '23:26' } },
    { name: `${DAY}-2047-901004.json`, record: { jobId: 901004, time: '20:47', deferred: true } },
  ];
  const { fired, times } = seedFiredFromRecords(entries, DAY);
  assert.deepEqual([...fired], [`${DAY}-901000`]);
  assert.equal(times.get(`${DAY}-901000`), '20:47');
});

test('读不出内容的文件按文件名兜底登记（宁可少补也不重复跑）', () => {
  const { fired, times } = seedFiredFromRecords([{ name: `${DAY}-2047-901000.json`, record: null }], DAY);
  assert.deepEqual([...fired], [`${DAY}-901000`]);
  assert.equal(times.has(`${DAY}-901000`), false, '不知道当时几点 → 不入时间表');
});

test('问题①复现：重启后把时间改了 → 解锁，按新时间照常跑', () => {
  const { fired, times } = seedFiredFromRecords([
    { name: `${DAY}-2047-901000.json`, record: { jobId: 901000, time: '20:47', result: 'ok' } },
  ], DAY);
  const edited = { id: 901000, time: '23:26', label: '改时' };
  // 解锁前：被拦（这就是老板看到的「今天已经跑过」）
  assert.equal(checkRun({ job: edited, day: DAY, fired }).skip, true);

  const removed = unlockRescheduled([edited], fired, times, DAY);
  assert.deepEqual(removed, [{ id: '901000', from: '20:47', to: '23:26' }]);
  assert.equal(fired.has(`${DAY}-901000`), false);
  // 解锁后按新时间放行
  assert.equal(checkRun({ job: edited, day: DAY, fired }).skip, false);
});

test('时间没改 → 不解锁，同一天第二次触发照样拦（防重复保护还在）', () => {
  const fired = new Set([`${DAY}-901000`]);
  const times = new Map([[`${DAY}-901000`, '23:26']]);
  const job = { id: 901000, time: '23:26', label: '改时' };
  assert.deepEqual(unlockRescheduled([job], fired, times, DAY), []);
  assert.equal(checkRun({ job, day: DAY, fired }).skip, true);
});

test('解锁之后同刻再触发一次仍被拦：改时只放行一轮，不是把守卫拆了', () => {
  const { fired, times } = seedFiredFromRecords([
    { name: `${DAY}-2047-901000.json`, record: { jobId: 901000, time: '20:47', result: 'ok' } },
  ], DAY);
  const job = { id: 901000, time: '23:26', label: '改时' };
  unlockRescheduled([job], fired, times, DAY);
  const first = checkRun({ job, day: DAY, fired });
  assert.equal(first.skip, false);
  fired.add(first.key);            // runJobTracked 入队即登记
  times.set(first.key, job.time);
  assert.equal(checkRun({ job, day: DAY, fired }).skip, true);
});

test('老记录没有 time 字段 → 保守当「跑过」拦着，不凭空解锁', () => {
  const { fired, times } = seedFiredFromRecords([{ name: `${DAY}-2047-901000.json`, record: { jobId: 901000, result: 'ok' } }], DAY);
  assert.deepEqual(unlockRescheduled([{ id: 901000, time: '23:26' }], fired, times, DAY), []);
  assert.equal(fired.has(`${DAY}-901000`), true);
});

test('跨日不互相影响：昨天记录里的时间不参与今天的比对', () => {
  const { fired, times } = seedFiredFromRecords([
    { name: '2026-12-23-2047-901000.json', record: { jobId: 901000, time: '20:47', result: 'ok' } },
  ], DAY);
  assert.equal(fired.size, 0);
  assert.equal(unlockRescheduled([{ id: 901000, time: '23:26' }], fired, times, DAY).length, 0);
});

test('非补零时间（8:30）也归一化成 08:30：改时后重启能解锁，不改时不误解锁', () => {
  const rec = buildRunRecord({ job: { id: 5, time: '8:30', label: '老闹钟' } });
  assert.equal(rec.time, '08:30');
  const { fired, times } = seedFiredFromRecords([
    { name: `${DAY}-0830-5.json`, record: rec },
  ], DAY);
  assert.deepEqual([...fired], [`${DAY}-5`]);
  assert.equal(times.get(`${DAY}-5`), '08:30');
  // 配置还写着 8:30（没改）→ 归一化后一致 → 不解锁
  assert.deepEqual(unlockRescheduled([{ id: 5, time: '8:30' }], fired, times, DAY), []);
  assert.equal(fired.has(`${DAY}-5`), true);
  // 真改了 → 解锁，from/to 都是归一化后的补零格式
  const removed = unlockRescheduled([{ id: 5, time: '23:26' }], fired, times, DAY);
  assert.deepEqual(removed, [{ id: '5', from: '08:30', to: '23:26' }]);
});
