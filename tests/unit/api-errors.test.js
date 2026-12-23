import test from 'node:test';
import assert from 'node:assert/strict';
import { fatalApiReason, isBalanceFailure } from '../../src/engine/api-errors.js';

/**
 * 402/401/403 是「重试也不会变好」的错误。
 *
 * 真机现场（2026-12-21 04:10）：批量 56 号跑到第 11 个号，DeepSeek 账户欠费，
 * 每个号都白发 2 次请求、白等约 3 秒，44 个号连撞 44 遍，日志最后只剩
 * 「退出码 1：结束但不完整：失败环节 视频」—— 没人看得出是欠费。
 * 所以这里锁死两条口径：① 立刻抛人话、不重试；② 批量侧认出欠费就整轮收手。
 */

test('402 Insufficient Balance：判成致命，话术里必须出现「余额不足」和「充值」', () => {
  const err = new Error('402 Insufficient Balance (request_id: fdd65de3-7f05)');
  const r = fatalApiReason(err);
  assert.ok(r, '402 必须判成致命');
  assert.equal(r.fatal, true);
  assert.equal(r.status, 402);
  assert.match(r.why, /余额不足/);
  assert.match(r.why, /充值/);
  assert.match(r.why, /本轮不重试/);
});

test('SDK 带 status=402 但 message 没写余额：一样判致命', () => {
  const err = new Error('Bad Request');
  err.status = 402;
  const r = fatalApiReason(err);
  assert.ok(r);
  assert.equal(r.status, 402);
  assert.match(r.why, /余额不足/);
});

test('401/403：判致命并点出 Key 问题（不能当成网络抖动重试）', () => {
  for (const s of [401, 403]) {
    const err = new Error('unauthorized');
    err.status = s;
    const r = fatalApiReason(err);
    assert.ok(r, `${s} 必须判成致命`);
    assert.equal(r.status, s);
    assert.match(r.why, /API Key/);
    assert.doesNotMatch(r.why, /余额不足/, '401/403 别把话说成欠费');
  }
});

test('普通网络错误/5xx 不判致命：那是该重试的', () => {
  assert.equal(fatalApiReason(new Error('ETIMEDOUT')), null);
  const e500 = new Error('Internal Server Error');
  e500.status = 500;
  assert.equal(fatalApiReason(e500), null);
  assert.equal(fatalApiReason(new Error('socket hang up')), null);
});

test('空错误不崩（宁可返回 null 交给重试逻辑）', () => {
  assert.equal(fatalApiReason(null), null);
  assert.equal(fatalApiReason(undefined), null);
  assert.equal(fatalApiReason(''), null);
});

test('isBalanceFailure：真机那条 reason 必须认出来（批量整轮靠它收手）', () => {
  const real = '退出码 1：结束但不完整：失败环节 视频 📁 C:\\XNOWPost-data\\output\\2026-12-21\\am_0410';
  assert.equal(isBalanceFailure(real), false, '旧日志形态里没有欠费字样，别误判收手');
  assert.equal(isBalanceFailure('退出码 1：模型接口余额不足（HTTP 402 Insufficient Balance）'), true);
  assert.equal(isBalanceFailure('402 Insufficient Balance (request_id: abc)'), true);
  assert.equal(isBalanceFailure(''), false);
  assert.equal(isBalanceFailure(null), false);
});
