/**
 * 组编号分配（assignGroupIds）单测 —— 2026-12-24「新建组当天不跑」事故的回归测试。
 *
 * 事故：组 1 在 23:26 跑完一轮，老板接着把这一组删掉、重新建了一个一模一样的组。
 * 旧代码新建组取「现有最大 + 1」，删完就剩空列表 → 新组又拿到 1 →
 * 展开出的闹钟 id（synthJobId(1,0,0)=901000）和当天已跑过的旧组一模一样，
 * 去重键 `2026-12-24-901000` 命中 → 「今天已经跑过一轮，跳过」→ 56 个号一个没养。
 *
 * 现在编号只增不回退：水位（maxGroupId）由保存流程带着走。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { assignGroupIds, groupIdFloor, synthJobId } from '../../src/lazy-groups.js';
import { firedKeysFromRuns, checkRun } from '../../src/run-dedupe.js';

test('首次分配：原有编号原样保留，水位 = 现有最大', () => {
  const r = assignGroupIds([{ id: 1, label: 'A' }, { id: 2, label: 'B' }], 0);
  assert.deepEqual(r.groups.map((g) => g.id), [1, 2]);
  assert.deepEqual(r.idChanges, []);
  assert.equal(r.maxGroupId, 2);
});

test('没有编号的组：从水位往上发，不从 1 起找最小空号', () => {
  const r = assignGroupIds([{ label: '新组' }], 5);
  assert.equal(r.groups[0].id, 6);
  assert.equal(r.maxGroupId, 6);
  assert.deepEqual(r.idChanges, [{ from: 0, to: 6, label: '新组' }]);
});

test('撞号：第二条重新发号，拿到水位之上，两条都留下', () => {
  const r = assignGroupIds([{ id: 3, label: 'A' }, { id: 3, label: 'B' }], 0);
  assert.deepEqual(r.groups.map((g) => g.id), [3, 4]);
  assert.deepEqual(r.idChanges, [{ from: 3, to: 4, label: 'B' }]);
  assert.equal(r.maxGroupId, 4);
});

test('越界编号（0/负数/超 999）重新发号', () => {
  const r = assignGroupIds([{ id: 0 }, { id: -2 }, { id: 1200 }], 7);
  assert.deepEqual(r.groups.map((g) => g.id), [8, 9, 10]);
  assert.equal(r.maxGroupId, 10);
});

test('空列表不降水位（删掉最后一组再保存，水位还是旧的）', () => {
  const r = assignGroupIds([], 3);
  assert.deepEqual(r.groups, []);
  assert.equal(r.maxGroupId, 3);
});

test('复现事故：删掉组 1 再新建，新组不会拿到 1，去重键不撞当天已跑过的旧组', () => {
  const day = '2026-12-24';
  // 当天已跑过：组 1 第一槽第一个任务 → 901000
  const fired = firedKeysFromRuns([`${day}-2326-${synthJobId(1, 0, 0)}.json`], day);
  assert.ok(fired.has(`${day}-901000`));

  // 老板删掉组 1（保存时后端把水位 1 记下），然后新建
  const afterEmpty = assignGroupIds([], /* floor */ 1);
  assert.equal(afterEmpty.maxGroupId, 1);
  const afterNew = assignGroupIds([{ label: '重新建的组' }], afterEmpty.maxGroupId);
  const newId = afterNew.groups[0].id;
  assert.equal(newId, 2);

  // 新组展开出的闹钟不该被「今天已跑过」挡住
  const newJob = { id: synthJobId(newId, 0, 0), time: '23:39', label: '重新建的组' };
  assert.equal(newJob.id, 902000);
  assert.equal(checkRun({ job: newJob, day, fired }).skip, false);

  // 旧行为（复用 1）确实会被挡 —— 这条断言就是事故本身
  const reusedJob = { id: synthJobId(1, 0, 0), time: '23:39', label: '重新建的组' };
  assert.equal(checkRun({ job: reusedJob, day, fired }).skip, true);
});

test('连续两次新建（还没保存）也各拿一个新号', () => {
  const first = assignGroupIds([{ id: 1, label: 'A' }, {}], 1);
  assert.deepEqual(first.groups.map((g) => g.id), [1, 2]);
  const second = assignGroupIds(first.groups.concat([{}]), first.maxGroupId);
  assert.deepEqual(second.groups.map((g) => g.id), [1, 2, 3]);
});

test('水位计算（groupIdFloor）：三者取大，删空也不回落', () => {
  assert.equal(groupIdFloor({ groups: [], maxGroupId: 4 }), 4);
  assert.equal(groupIdFloor({ groups: [{ id: 7 }], maxGroupId: 0 }), 7);
  assert.equal(groupIdFloor({ groups: [{ id: 2 }], maxGroupId: 9 }), 9);
  // 老版本文件（直接是数组、没有 maxGroupId）
  assert.equal(groupIdFloor([{ id: 3 }, { id: 5 }]), 5);
  assert.equal(groupIdFloor(null), 0);
  assert.equal(groupIdFloor({ groups: [{ id: 'x' }, { id: -1 }] }), 0);
});

test('水位被手改到 999：标记 overflow，交给保存流程拒绝（不静默复用旧号）', () => {
  const r = assignGroupIds([{}], 999);
  assert.equal(r.overflow, true);
  const ok = assignGroupIds([{}], 998);
  assert.equal(ok.overflow, false);
  assert.equal(ok.groups[0].id, 999);
});
