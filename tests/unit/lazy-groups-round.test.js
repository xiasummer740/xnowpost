import test from 'node:test';
import assert from 'node:assert/strict';

import { applyGroupOutcome } from '../../src/lazy-groups.js';

// 2026-12-24 事故的固化复现（问题②）：
// 一次性组「改时」三件套 23:26 起跑，前两件过了零点才收尾。收尾块用完成时刻的 todayStr()
// 选槽键 → 昨天那轮的 id 被记进【今天】的槽；今天自己那轮只跑了 2 件，
// 槽里却凑满 3 个 done → 判 done → disableGroupOnce 把组停了。
// 修法：日期由触发那一刻钉住（job._runDay），收尾只记回开始那天。

const YDAY = '2026-12-23';
const TODAY = '2026-12-24';
const G = { id: 1, label: '改时', slotIdx: 0, slotTime: '23:26', tasks: 3, once: true };
const jobOf = (taskIdx) => ({ id: 901000 + taskIdx, time: '23:26', label: '养号', _group: G });

test('跨日收尾：过了零点才跑完的一件，只记回开始那天，今天的槽不动', () => {
  const state = {
    [`${TODAY}/1/0`]: { groupId: 1, slotIdx: 0, jobIds: [], doneIds: [], skippedIds: [], status: 'running' },
  };
  const r = applyGroupOutcome(state, {
    job: jobOf(0), runDay: YDAY, tasks: 3, once: true, outcome: { result: 'ok' },
  });
  assert.equal(r.key, `${YDAY}/1/0`);
  assert.deepEqual(state[`${YDAY}/1/0`].doneIds, [901000]);
  // 今天的槽一个 id 都没多出来 —— 这就是问题②的根：原来它会把 901000 记进今天
  assert.deepEqual(state[`${TODAY}/1/0`].doneIds, []);
  assert.equal(state[`${TODAY}/1/0`].status, 'running');
});

test('今天自己那轮只跑 2 件 → 不许判 done、不许停一次性组', () => {
  const state = {};
  for (const t of [1, 2]) {
    applyGroupOutcome(state, { job: jobOf(t), runDay: TODAY, tasks: 3, once: true, outcome: { result: 'ok' } });
  }
  const cur = state[`${TODAY}/1/0`];
  assert.equal(cur.doneIds.length, 2);
  assert.equal(cur.status, 'running');
  const r = applyGroupOutcome(state, { job: jobOf(2), runDay: TODAY, tasks: 3, once: true, outcome: { result: 'ok' } });
  assert.equal(r.finished, false, '重复收尾同一件不许凑数');
});

test('被去重跳过的一件记 skipped：3 件齐了才算收尾，状态叫 partial 不是 done', () => {
  const state = {};
  applyGroupOutcome(state, { job: jobOf(1), runDay: TODAY, tasks: 3, once: true, outcome: { result: 'ok' } });
  applyGroupOutcome(state, { job: jobOf(2), runDay: TODAY, tasks: 3, once: true, outcome: { result: 'ok' } });
  const r = applyGroupOutcome(state, {
    job: jobOf(0), runDay: TODAY, tasks: 3, once: true,
    outcome: { result: 'skipped', reason: '今天已经跑过（重复触发已跳过）' },
  });
  assert.equal(r.finished, true);
  assert.equal(r.status, 'partial');
  assert.equal(r.done, 2);
  assert.equal(r.skipped, 1);
  assert.match(r.summary, /完成 2、跳过 1/);
  const cur = state[`${TODAY}/1/0`];
  assert.deepEqual(cur.doneIds.sort(), [901001, 901002]);
  assert.deepEqual(cur.skippedIds, [901000]);
});

test('三件都真跑完 → done，收尾口径写「完成 3、跳过 0」', () => {
  const state = {};
  let r = null;
  for (const t of [0, 1, 2]) {
    r = applyGroupOutcome(state, { job: jobOf(t), runDay: TODAY, tasks: 3, once: true, outcome: { result: 'ok' } });
  }
  assert.equal(r.status, 'done');
  assert.equal(r.finished, true);
  assert.match(r.summary, /完成 3、跳过 0/);
});

test('先当跳过、后来真跑成了：从跳过名单挪进完成名单，一件不记两笔', () => {
  const state = {};
  applyGroupOutcome(state, { job: jobOf(0), runDay: TODAY, tasks: 3, once: true, outcome: { result: 'skipped', reason: '今天已经跑过' } });
  applyGroupOutcome(state, { job: jobOf(1), runDay: TODAY, tasks: 3, once: true, outcome: { result: 'ok' } });
  const r = applyGroupOutcome(state, { job: jobOf(0), runDay: TODAY, tasks: 3, once: true, outcome: { result: 'ok' } });
  const cur = state[`${TODAY}/1/0`];
  assert.deepEqual(cur.doneIds.sort(), [901000, 901001]);
  assert.deepEqual(cur.skippedIds, []);
  assert.equal(r.status, 'running', '第三件还没跑，不凑齐');
  assert.equal(r.finished, false);
});

test('手动停止 / 等补 都不凑数、不收尾（一次性组不停用）', () => {
  const state = {};
  const i = applyGroupOutcome(state, { job: jobOf(0), runDay: TODAY, tasks: 3, once: true, outcome: { result: 'interrupted', reason: '用户手动停止' } });
  assert.equal(i.finished, false);
  assert.equal(i.status, 'interrupted');
  const d = applyGroupOutcome(state, { job: jobOf(1), runDay: TODAY, tasks: 3, once: true, outcome: { result: 'skipped', deferred: true, reason: '账号忙' } });
  assert.equal(d.finished, false);
  assert.equal(d.status, 'deferred');
  const cur = state[`${TODAY}/1/0`];
  assert.deepEqual(cur.doneIds, []);
  assert.deepEqual(cur.skippedIds, []);
});

test('老状态文件没有 skippedIds 字段也不炸；跨日收尾写回昨天时不删今天的槽', () => {
  const state = {
    [`${TODAY}/2/0`]: { groupId: 2, slotIdx: 0, jobIds: [901002], doneIds: [901002], status: 'running' },
  };
  // 昨天起跑、今天才收尾：只写昨天那条键，今天另一槽一个字节都不动
  const r = applyGroupOutcome(state, { job: jobOf(1), runDay: YDAY, tasks: 3, once: true, outcome: { result: 'ok' } });
  assert.equal(r.finished, false);
  assert.deepEqual(state[`${TODAY}/2/0`].doneIds, [901002], '今天另一槽的记账不被动');
  assert.deepEqual(state[`${YDAY}/1/0`].doneIds, [901001]);
  // 前天/更早的历史键（今天的收尾之前就在文件里）会被清掉
  state['2026-12-10/3/0'] = { doneIds: [] };
  applyGroupOutcome(state, { job: jobOf(2), runDay: TODAY, tasks: 3, once: true, outcome: { result: 'ok' } });
  assert.equal(state['2026-12-10/3/0'], undefined);
});

test('更早的日期键会被清掉：这个文件不该无限长大', () => {
  const state = { '2026-12-01/9/0': { doneIds: [] }, [`${TODAY}/1/0`]: { groupId: 1, slotIdx: 0, jobIds: [], doneIds: [] } };
  applyGroupOutcome(state, { job: jobOf(0), runDay: TODAY, tasks: 3, once: false, outcome: { result: 'ok' } });
  assert.equal(state['2026-12-01/9/0'], undefined);
});

test('脏参数不炸：没有 _group / 没有 runDay 一律不写', () => {
  assert.equal(applyGroupOutcome({}, { job: { id: 1 }, runDay: TODAY }).key, '');
  assert.equal(applyGroupOutcome({}, { job: jobOf(0), runDay: '' }).key, '');
  assert.deepEqual(applyGroupOutcome(undefined, {}).done, 0);
});

// 2026-12-25 修 P1-d：失败件原来和成功一起塞进 doneIds，槽写「完成 56」里混着没养成的号。
// 现在单记 failedIds：凑数口径不变（失败号不会把组卡在 running），但完成数可信、状态是 partial。
test('失败件记 failedIds 不进 doneIds：三件齐了照样收尾，状态是 partial 不是 done', () => {
  const state = {};
  const a = applyGroupOutcome(state, { job: jobOf(0), runDay: TODAY, tasks: 3, once: true, outcome: { result: 'ok' } });
  assert.equal(a.finished, false);
  const b = applyGroupOutcome(state, { job: jobOf(1), runDay: TODAY, tasks: 3, once: true, outcome: { result: 'ok' } });
  assert.equal(b.finished, false);
  const r = applyGroupOutcome(state, { job: jobOf(2), runDay: TODAY, tasks: 3, once: true, outcome: { result: 'failed', reason: '一个号都没养成' } });
  assert.equal(r.finished, true, '失败件也要算进凑数，不然组永远卡在 running');
  assert.equal(r.done, 2);
  assert.equal(r.failed, 1);
  assert.equal(r.status, 'partial');
  assert.deepEqual(state[`${TODAY}/1/0`].doneIds, [901000, 901001]);
  assert.deepEqual(state[`${TODAY}/1/0`].failedIds, [901002]);
  assert.match(r.summary, /失败 1/);
});

test('失败后重跑成功：从 failedIds 挪进 doneIds，不重复记账', () => {
  const state = {};
  applyGroupOutcome(state, { job: jobOf(0), runDay: TODAY, tasks: 3, once: false, outcome: { result: 'failed' } });
  const cur0 = state[`${TODAY}/1/0`];
  assert.deepEqual(cur0.failedIds, [901000]);
  assert.deepEqual(cur0.doneIds, []);
  const r = applyGroupOutcome(state, { job: jobOf(0), runDay: TODAY, tasks: 3, once: false, outcome: { result: 'ok' } });
  assert.deepEqual(cur0.failedIds, []);
  assert.deepEqual(cur0.doneIds, [901000]);
  assert.equal(r.failed, 0);
});

test('老状态文件没有 failedIds 字段也能跑', () => {
  const state = { [`${TODAY}/1/0`]: { groupId: 1, slotIdx: 0, jobIds: [], doneIds: [], skippedIds: [], status: 'running' } };
  const r = applyGroupOutcome(state, { job: jobOf(0), runDay: TODAY, tasks: 3, once: false, outcome: { result: 'failed' } });
  assert.equal(r.failed, 1);
  assert.deepEqual(state[`${TODAY}/1/0`].failedIds, [901000]);
});
