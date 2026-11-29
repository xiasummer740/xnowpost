/**
 * `withOneRetry()` 的单测（养号"环境抖动重跑一次"）。
 *
 * 边界很重要：只重试**抛异常**的整号失败；返回"看了 0 条"这种业务结论不重试
 * （否则等于对同一个账号重复操作一遍，可能被判异常）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { withOneRetry } from '../../src/warmup-retry.js';

const noSleep = () => Promise.resolve();

test('第一次就成功 → 只跑一次', async () => {
  let n = 0;
  const r = await withOneRetry(async () => { n += 1; return 'ok'; }, { sleep: noSleep });
  assert.deepEqual(r, { value: 'ok', attempts: 1, lastError: null });
  assert.equal(n, 1);
});

test('第一次抛错、第二次成功 → 重试一次并返回成功', async () => {
  let n = 0;
  const retries = [];
  const r = await withOneRetry(async () => {
    n += 1;
    if (n === 1) throw new Error('Browser is still starting');
    return 'second';
  }, { sleep: noSleep, onBeforeRetry: (e, attempt) => retries.push(`${attempt}:${e.message}`) });
  assert.equal(r.value, 'second');
  assert.equal(r.attempts, 2);
  assert.deepEqual(retries, ['1:Browser is still starting']);
});

test('两次都失败 → 返回 lastError（不抛，调用方自己决定怎么记）', async () => {
  const r = await withOneRetry(async () => { throw new Error('boom'); }, { sleep: noSleep });
  assert.equal(r.value, null);
  assert.equal(r.attempts, 2);
  assert.equal(r.lastError.message, 'boom');
});

test('非 Error 抛出也包成 Error（日志里不能出现 undefined）', async () => {
  const r = await withOneRetry(async () => { throw '字符串错误'; }, { sleep: noSleep });
  assert.equal(r.attempts, 2);
  assert.equal(r.lastError.message, '字符串错误');
});

test('重试前会等待（gapMs 走 sleep）', async () => {
  const slept = [];
  await withOneRetry(async () => { throw new Error('x'); }, { gapMs: 1234, sleep: (ms) => { slept.push(ms); return Promise.resolve(); } });
  assert.deepEqual(slept, [1234]);
});
