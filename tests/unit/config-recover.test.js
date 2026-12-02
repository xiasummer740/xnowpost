import test from 'node:test';
import assert from 'node:assert/strict';
import { extractAccountsFromBrokenText, reconcileAccountsOnSave } from '../../electron/lib/config-recover.js';

// 2026-12-02 审查 P0-A3：配置写坏时不能把账号库清零。
// 这些用例锁死「从坏文本里抢救 accounts」的行为。

const ACCOUNTS = [
  { id: 'TK01', platform: 'tiktok', env: 'TK01', username: 'a1' },
  { id: 'INS01', platform: 'instagram', env: 'INS01', username: 'a2' },
];

test('正常 JSON：能抠出 accounts', () => {
  const text = JSON.stringify({ deepseekApiKey: 'sk-x', accounts: ACCOUNTS }, null, 2);
  assert.deepEqual(extractAccountsFromBrokenText(text), ACCOUNTS);
});

test('尾部被截断（最常见：写一半断电）：仍能抠出完整 accounts', () => {
  const full = JSON.stringify({ accounts: ACCOUNTS, tgChannelId: '@x', deepseekApiKey: 'sk-y' }, null, 2);
  const broken = full.slice(0, full.length - 40); // 砍掉结尾，整份不再是合法 JSON
  assert.throws(() => JSON.parse(broken)); // 前提：确实坏了
  assert.deepEqual(extractAccountsFromBrokenText(broken), ACCOUNTS);
});

test('账号字段里含 ] 和引号：不截断、不乱码', () => {
  const tricky = [
    { id: 'X1', note: 'a]b', pwd: 'he said "hi"', username: 'u]1' },
    { id: 'X2', note: 'c[d', pwd: 'back\\slash', username: 'u2' },
  ];
  const full = JSON.stringify({ accounts: tricky, tail: 1 });
  const broken = `${full.slice(0, full.length - 5)}`; // 尾部砍坏
  assert.deepEqual(extractAccountsFromBrokenText(broken), tricky);
});

test('没有 accounts 键：返回 null（不瞎猜）', () => {
  assert.equal(extractAccountsFromBrokenText('{"a":1,"b":'), null);
  assert.equal(extractAccountsFromBrokenText(''), null);
  assert.equal(extractAccountsFromBrokenText(null), null);
});

test('accounts 数组没闭合：返回 null（绝不拿半个数组覆盖）', () => {
  assert.equal(extractAccountsFromBrokenText('{"accounts":[{"id":"A"},{"id":"B"'), null);
});

test('抢救口径：本次写空的 → 用抢救的，账号不丢', () => {
  const r = reconcileAccountsOnSave([], ACCOUNTS);
  assert.equal(r.recovered, true);
  assert.deepEqual(r.accounts, ACCOUNTS);
});

test('抢救口径：本次写空的、抢救也没捞到 → 保持空（原文备份仍在）', () => {
  assert.deepEqual(reconcileAccountsOnSave([], null), { accounts: [], recovered: false });
  assert.deepEqual(reconcileAccountsOnSave([], []), { accounts: [], recovered: false });
});

test('抢救口径：本次有内容 → 用本次的（用户确实在动账号）', () => {
  const mine = [{ id: 'NEW' }];
  const r = reconcileAccountsOnSave(mine, ACCOUNTS);
  assert.equal(r.recovered, false);
  assert.deepEqual(r.accounts, mine);
});

test('抢救口径：入参不是数组也不炸', () => {
  assert.deepEqual(reconcileAccountsOnSave(undefined, ACCOUNTS).accounts, ACCOUNTS);
  assert.deepEqual(reconcileAccountsOnSave('x', null).accounts, []);
});
