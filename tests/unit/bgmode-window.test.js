/**
 * 「后台模式」开关与采集窗口的联动（2026-12-10 老板报的问题）。
 *
 * 现场：开关显示「窗口正常显示」，点重采，浏览器**没出来**；
 * 日志 `C:\XNOWPost-data\logs\app-2026-12-10.log` 23:38:00 写着
 * `🗕 已把 YT01 的窗口缩到任务栏`，而 `config/user.json` 里 `backgroundMode=False`。
 *
 * 根因两层叠加：
 *   ① `src/collector/foxprofile.js` 的窗口处理只有一句 `if (opts.minimize)`，不看开关；
 *   ② 采集入口 `src/collector/index.js` 硬写 `{ minimize: true }`。
 * 修法：把决策抽成纯函数 `decideWindowAction`，开关关着一律 restore。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { decideWindowAction } from '../../src/collector/foxprofile.js';

test('后台模式关 + 采集（minimize:true）→ 必须 restore 窗口（这就是老板看到的那个 bug）', () => {
  assert.equal(decideWindowAction(false, { minimize: true }), 'restore');
});

test('后台模式关 + 不带 opts → 也是 restore（窗口就在屏幕上）', () => {
  assert.equal(decideWindowAction(false), 'restore');
  assert.equal(decideWindowAction(false, {}), 'restore');
});

test('后台模式开 + 采集 → 缩到任务栏（不挡屏幕）', () => {
  assert.equal(decideWindowAction(true, { minimize: true }), 'minimize');
});

test('后台模式开 + 要点击的任务（养号/发布）→ 什么都不做，交给上层 park 到屏幕外', () => {
  assert.equal(decideWindowAction(true, {}), 'none');
  assert.equal(decideWindowAction(true), 'none');
});

test('opts 是 null / undefined 不能炸（调用方可能不传第三个参数）', () => {
  assert.equal(decideWindowAction(true, null), 'none');
  assert.equal(decideWindowAction(true, undefined), 'none');
});
