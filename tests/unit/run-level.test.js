/**
 * 判级单一真源：一轮任务到底算成功/部分成功/失败。
 * 规则来自 2026-12-04 的真实事故 —— 07:00 那轮 16 个号发出 14 条，
 * 记录里 result 仍是 failed（进程退出码），首页于是被染红、页首报「连续失败 3 轮」。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyRunLevel, runLevelClass, BAD_RESULTS } from '../../src/run-level.js';

const ok = (n) => Array.from({ length: n }, () => ({ level: 'ok' }));
const err = (n) => Array.from({ length: n }, () => ({ level: 'error' }));
const warn = (n) => Array.from({ length: n }, () => ({ level: 'warn' }));

test('12-04 真实场景：16 个号 14 成功 1 失败 1 未确认 → 部分成功，不是失败', () => {
  const accs = [...ok(14), ...err(1), ...warn(1)];
  assert.equal(classifyRunLevel('failed', accs), 'partial');
});

test('全崩才判失败：16 个号全错', () => {
  assert.equal(classifyRunLevel('failed', err(16)), 'failed');
});

test('账号少（<3）不按比例放水：1 个号失败就是失败', () => {
  assert.equal(classifyRunLevel('failed', [...ok(1), ...err(1)]), 'failed');
  assert.equal(classifyRunLevel('failed', err(2)), 'failed');
});

test('刚好一半成功就算部分成功（ceil 取上界）', () => {
  assert.equal(classifyRunLevel('failed', [...ok(2), ...err(2)]), 'partial');
  assert.equal(classifyRunLevel('failed', [...ok(1), ...err(2)]), 'failed');
});

test('超时 / 未确认同样按比例复核，没过半时保持原判', () => {
  assert.equal(classifyRunLevel('timeout', [...ok(10), ...err(2)]), 'partial');
  assert.equal(classifyRunLevel('unconfirmed', [...ok(10), ...err(2)]), 'partial');
  assert.equal(classifyRunLevel('timeout', err(5)), 'timeout');
  assert.equal(classifyRunLevel('unconfirmed', err(5)), 'unconfirmed');
  assert.equal(classifyRunLevel('timeout', []), 'timeout');
});

test('应用被重启打断 → 部分成功（不染红）', () => {
  assert.equal(classifyRunLevel('interrupted', []), 'partial');
  assert.equal(classifyRunLevel('interrupted', ok(5)), 'partial');
});

test('记录层不碰正常结果码：ok / partial / insufficient 原样返回', () => {
  assert.equal(classifyRunLevel('ok', ok(16)), 'ok');
  assert.equal(classifyRunLevel('partial', []), 'partial');
  assert.equal(classifyRunLevel('insufficient', []), 'insufficient');
  assert.equal(classifyRunLevel('skipped', []), 'skipped');
});

test('视图层：结果码 ok 但个别号出错，照样染黄/红', () => {
  assert.equal(runLevelClass('ok', [...ok(9), ...err(1)]), 'partial');
  assert.equal(runLevelClass('ok', err(3)), 'bad');
  assert.equal(runLevelClass('ok', [...ok(5), ...warn(1)]), 'partial');
  assert.equal(runLevelClass('ok', ok(16)), 'ok');
});

test('视图层：数据不足 / 跳过 / 超时 各自对应颜色', () => {
  assert.equal(runLevelClass('insufficient', []), 'partial');
  assert.equal(runLevelClass('skipped', []), 'ok');
  assert.equal(runLevelClass('timeout', []), 'bad');
  assert.equal(runLevelClass('unconfirmed', []), 'bad');
  assert.equal(runLevelClass('interrupted', []), 'partial');
});

test('视图层契约：只返回 ok / partial / bad（runTagClass 按这三个值分支）', () => {
  const all = ['ok', 'partial', 'insufficient', 'skipped', 'timeout', 'unconfirmed', 'failed', 'interrupted', 'failed'];
  for (const res of all) {
    for (const accs of [[], ok(3), err(3), [...ok(2), ...err(1)]]) {
      assert.ok(['ok', 'partial', 'bad'].includes(runLevelClass(res, accs)), `result=${res} 返回了非法值`);
    }
  }
});

test('没有逐号结论时保持原判（没有证据不猜）', () => {
  assert.equal(classifyRunLevel('failed', []), 'failed');
  assert.equal(classifyRunLevel('ok', []), 'ok');
  assert.equal(classifyRunLevel(undefined, undefined), 'ok');
});

test('坏结果码清单与 RUN_RESULTS 对齐', () => {
  assert.deepEqual(BAD_RESULTS, ['failed', 'timeout', 'unconfirmed']);
});

test('视图层：ok 绿 / partial 黄 / failed 红', () => {
  assert.equal(runLevelClass('ok'), 'ok');
  assert.equal(runLevelClass('partial'), 'partial');
  assert.equal(runLevelClass('failed'), 'bad');
});
