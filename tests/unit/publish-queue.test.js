/**
 * 待发队列平台过滤（electron/lib/publish-queue.js）单测。
 *
 * 真实背景（2026-11-15 审计）：配置里只有 tiktok 11 + instagram 7 + youtube 1，
 * 但队列页对 xiaohongshu / facebook / x 也显示"候选 22 条"（它们没有任何账号）。
 * 用户在 YouTube 上又看到 409 条积压 —— 数字对不上，第一反应是"系统坏了"。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { platformsWithAccounts, resolveQueuePlatforms } from '../../electron/lib/publish-queue.js';

const accounts = [
  { name: '01', platform: 'tiktok' },
  { name: '02', platform: 'tiktok' },
  { name: '03', platform: 'tiktok' },
  { name: 'INS01', platform: 'instagram' },
  { name: 'INS03', platform: 'instagram' },
  { name: 'YT01', platform: 'youtube' },
];

test('platformsWithAccounts：只统计真有账号的平台，按数量降序', () => {
  assert.deepEqual(platformsWithAccounts(accounts), [
    { platform: 'tiktok', count: 3 },
    { platform: 'instagram', count: 2 },
    { platform: 'youtube', count: 1 },
  ]);
});

test('platformsWithAccounts：老配置没有 platform 字段 → 按 tiktok 算（历史默认）', () => {
  assert.deepEqual(platformsWithAccounts([{ name: '01' }, { name: '02', platform: 'instagram' }]), [
    { platform: 'instagram', count: 1 },
    { platform: 'tiktok', count: 1 },
  ]);
});

test('resolveQueuePlatforms：没点名 → 只列有账号的平台（不含 xhs/fb/x）', () => {
  const list = resolveQueuePlatforms({ accounts });
  assert.deepEqual(list, ['tiktok', 'instagram', 'youtube']);
  assert.equal(list.includes('facebook'), false);
  assert.equal(list.includes('x'), false);
});

test('resolveQueuePlatforms：用户点名就看那个平台（哪怕没账号）', () => {
  assert.deepEqual(resolveQueuePlatforms({ requested: 'Facebook', accounts }), ['facebook']);
});

test('resolveQueuePlatforms：一个账号都没有 → 兜底 tiktok（历史行为）', () => {
  assert.deepEqual(resolveQueuePlatforms({ accounts: [] }), ['tiktok']);
  assert.deepEqual(resolveQueuePlatforms({ accounts: [], fallback: ['youtube'] }), ['youtube']);
});
