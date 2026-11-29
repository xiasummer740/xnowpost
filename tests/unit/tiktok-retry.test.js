import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isRetryableError } from '../../src/publisher/tiktok.js';

/**
 * publishWithRetry 的闸门：判断错一次 = 重复发布一条内容。
 * 2026-11-21 pm_1226 / pm_1253 两轮各重试 3 次，每次都已真发出去 → 内容页各 4 条重复作品。
 */

test('点过 Post（posted=true）→ 绝不重试', () => {
  const err = new Error('后续步骤出错');
  err.posted = true;
  assert.equal(isRetryableError(err), false);
});

test('平台明确拒绝（rejected=true）→ 同轮不重试，交给下一轮 scanUnpublished', () => {
  const err = new Error('TikTok 拒绝发布：Upload failed');
  err.rejected = true;
  assert.equal(isRetryableError(err), false);
});

test('预算耗尽 → 不重试', () => {
  const err = new Error('发布预算已用完');
  err.name = 'BudgetExceededError';
  assert.equal(isRetryableError(err), false);
});

test('未登录 → 不重试（重试也是登录页）', () => {
  assert.equal(isRetryableError(new Error('未登录，无法发布')), false);
});

test('没有视频可发布 → 不重试', () => {
  assert.equal(isRetryableError(new Error('没有视频可发布')), false);
});

test('网络类临时故障 → 重试', () => {
  assert.equal(isRetryableError(new Error('net::ERR_CONNECTION_RESET')), true);
  assert.equal(isRetryableError(new Error('connect ECONNREFUSED 127.0.0.1:8000')), true);
});

test('环境没打开 / 上传超时 → 重试', () => {
  assert.equal(isRetryableError(new Error('无法打开指纹浏览器环境 TK05')), true);
  assert.equal(isRetryableError(new Error('上传处理超时 (180s)')), true);
});

test('未知错误 → 不重试（宁可少发一轮，也不盲试）', () => {
  assert.equal(isRetryableError(new Error('某种没人见过的情况')), false);
});
