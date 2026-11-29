/**
 * `isUnresponsiveError()` 单测 —— 「页面通道没响应」必须认得准，也必须**别把服务没起算进来**。
 *
 * 背景（2026-11-15）：20:54 那轮 INS10 报 `Browser did not respond: timed out`，
 * 而祥哥手动点「启动」是好的 —— 因为手动是可见窗口，后台模式把窗口停到屏幕外后偶发无响应。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { isUnresponsiveError, describeUnresponsive } from '../../src/collector/fox-errors.js';

test('认得出页面通道超时/无响应', () => {
  assert.equal(isUnresponsiveError(new Error('Browser did not respond: timed out')), true);
  assert.equal(isUnresponsiveError('HTTP 500: Browser is not running'), true);
  assert.equal(isUnresponsiveError('page evaluate timeout'), true);
  assert.equal(isUnresponsiveError({ detail: 'No such browser: INS10' }), true);
});

test('服务没起 / 普通业务错误不算', () => {
  assert.equal(isUnresponsiveError(new Error('FoxProfile 未运行（127.0.0.1:8000 连不上）')), false);
  assert.equal(isUnresponsiveError('connect ECONNREFUSED 127.0.0.1:8000'), false);
  assert.equal(isUnresponsiveError(new Error('账号被平台要求验证')), false);
  assert.equal(isUnresponsiveError(''), false);
  assert.equal(isUnresponsiveError(null), false);
});

test('提示语带环境名，且说明做了什么', () => {
  const s = describeUnresponsive('INS10');
  assert.match(s, /INS10/);
  assert.match(s, /拉回屏幕/);
});
