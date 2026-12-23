/**
 * 封禁档案（src/account-archive.js）单元测试 —— 2026-12-06。
 *
 * 重点验三件事：
 *   ① 删号一律留档：死号原样记状态，活号 / 空状态记 deleted（2026-12-12 改口径，
 *      老板删 TK17 时档案一条没有，他要「完整信息，万一哪天有用」）
 *   ② 用户名 / 邮箱 / 环境名 任一命中就算（老板记不清自己当初填的是哪个）
 *   ③ 只留身份不留凭据（凭据字段根本不在 entry 里）
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  archiveAccount,
  archiveFile,
  checkArchive,
  checkArchiveBatch,
  normEmail,
  normUsername,
  readArchive,
  removeArchiveAt,
} from '../../src/account-archive.js';

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'xn-archive-'));
}

test('死号停用 → 留档成功', () => {
  const dir = tmpDir();
  const r = archiveAccount(dir, {
    env: 'TK01',
    platform: 'tiktok',
    username: '@demo_legacy_handle',
    email: 'RCVn8cDdCzL7@outlook.com',
    state: 'suspended',
    stateReason: 'account-gone',
  });
  assert.equal(r.ok, true);
  assert.equal(r.added, true);

  const db = readArchive(dir);
  assert.equal(db.records.length, 1);
  assert.equal(db.records[0].env, 'TK01');
  // 归一化：去掉 @ 并转小写
  assert.equal(db.records[0].username, 'demo_legacy_handle');
  assert.equal(db.records[0].email, 'rcvn8cddczl7@outlook.com');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('活号（ok）删除 → 也留档，状态记 deleted（2026-12-12 改口径）', () => {
  const dir = tmpDir();
  const r = archiveAccount(dir, { env: 'TK07', username: 'someone', state: 'ok' });
  assert.equal(r.added, true);
  assert.equal(r.dead, false);
  assert.equal(r.state, 'deleted');
  const db = readArchive(dir);
  assert.equal(db.records.length, 1);
  assert.equal(db.records[0].state, 'deleted');
  assert.equal(db.records[0].username, 'someone');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('状态空（从没登上、也没失败记录）删除 → 也留档（TK17 那次漏记的根因）', () => {
  const dir = tmpDir();
  const r = archiveAccount(dir, { env: 'TK17', username: 'kiankaozzx', email: 'k@outlook.com', state: '' });
  assert.equal(r.added, true);
  assert.equal(r.dead, false);
  assert.equal(r.state, 'deleted');
  assert.equal(readArchive(dir).records[0].email, 'k@outlook.com');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('要验证（challenge）也算死号，留档', () => {
  const dir = tmpDir();
  const r = archiveAccount(dir, { env: 'INS03', username: 'ins.three', state: 'challenge' });
  assert.equal(r.added, true);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('一个环境反复删 → 全部历史都在，不覆盖', () => {
  const dir = tmpDir();
  archiveAccount(dir, { env: 'TK01', username: 'first', state: 'suspended' });
  archiveAccount(dir, { env: 'TK01', username: 'second', state: 'suspended' });
  const db = readArchive(dir);
  assert.equal(db.records.length, 2);
  assert.deepEqual(db.records.map((x) => x.username), ['first', 'second']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('查档：用户名忽略大小写和 @ 前缀', () => {
  const dir = tmpDir();
  archiveAccount(dir, { env: 'TK01', username: 'demo_legacy_handle', email: 'a@b.com', state: 'suspended' });
  assert.equal(checkArchive(dir, { username: '@demo_legacy_handle' }).length, 1);
  assert.equal(checkArchive(dir, { username: 'demo_legacy_handle' }).length, 1);
  assert.equal(checkArchive(dir, { username: 'xnow.other' }).length, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('查档：邮箱命中（大小写不敏感）', () => {
  const dir = tmpDir();
  archiveAccount(dir, { env: 'TK02', username: 'u2', email: 'AbC@Outlook.com', state: 'suspended' });
  const hits = checkArchive(dir, { email: 'abc@outlook.COM' });
  assert.equal(hits.length, 1);
  assert.deepEqual(hits[0].matchedBy, ['邮箱']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('查档：环境名命中（同一个 TK01 反复用同一个出口，风险一样）', () => {
  const dir = tmpDir();
  archiveAccount(dir, { env: 'TK01', username: 'old', state: 'suspended' });
  const hits = checkArchive(dir, { env: 'tk01' });
  assert.equal(hits.length, 1);
  assert.ok(hits[0].matchedBy.includes('环境'));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('查档：多个线索同时对上 → matchedBy 里都有', () => {
  const dir = tmpDir();
  archiveAccount(dir, { env: 'TK05', username: 'same', email: 'same@x.com', state: 'suspended' });
  const hits = checkArchive(dir, { env: 'TK05', username: 'same', email: 'same@x.com' });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].matchedBy.length, 3);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('查档：三条线索全空 → 不返回任何东西（不能默认命中）', () => {
  const dir = tmpDir();
  archiveAccount(dir, { env: 'TK01', username: 'a', state: 'suspended' });
  assert.deepEqual(checkArchive(dir, {}), []);
  assert.deepEqual(checkArchive(dir, { username: '', email: '', env: '' }), []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('批量查：只返回命中的行', () => {
  const dir = tmpDir();
  archiveAccount(dir, { env: 'TK01', username: 'dead1', state: 'suspended' });
  const out = checkArchiveBatch(dir, [
    { env: 'TK01', username: 'dead1', email: '' },
    { env: 'TK20', username: 'fresh', email: 'new@x.com' },
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].env, 'TK01');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('只留身份不留凭据：entry 里没有任何 credential 字段', () => {
  const dir = tmpDir();
  archiveAccount(dir, {
    env: 'TK01',
    username: 'u',
    state: 'suspended',
    // 就算调用方手滑把凭据传进来，也只认白名单字段
    password: 'HYT7188RWh#',
    emailPassword: 'secret',
    totpSecret: 'ABCDEF',
    cookie: 'sessionid=xxx',
  });
  const raw = fs.readFileSync(archiveFile(dir), 'utf-8');
  assert.ok(!raw.includes('HYT7188RWh#'), '密码不该落进档案');
  assert.ok(!raw.includes('sessionid'), 'cookie 不该落进档案');
  assert.ok(!raw.includes('ABCDEF'), '2FA 密钥不该落进档案');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('删一条档案', () => {
  const dir = tmpDir();
  archiveAccount(dir, { env: 'TK01', username: 'a', state: 'suspended' });
  archiveAccount(dir, { env: 'TK02', username: 'b', state: 'suspended' });
  const r = removeArchiveAt(dir, 0);
  assert.equal(r.ok, true);
  assert.equal(readArchive(dir).records.length, 1);
  assert.equal(readArchive(dir).records[0].env, 'TK02');
  assert.equal(removeArchiveAt(dir, 9).ok, false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('坏档案文件 → 当空档案，不抛异常', () => {
  const dir = tmpDir();
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  fs.writeFileSync(archiveFile(dir), '{ this is not json', 'utf-8');
  assert.deepEqual(readArchive(dir), {});
  assert.deepEqual(checkArchive(dir, { username: 'x' }), []);
  // 还能正常写入（重建）
  const r = archiveAccount(dir, { env: 'TK09', username: 'z', state: 'suspended' });
  assert.equal(r.ok, true);
  assert.equal(readArchive(dir).records.length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('归一化函数本身', () => {
  assert.equal(normUsername('  @@demo_legacy_handle '), 'demo_legacy_handle');
  assert.equal(normEmail(' A@B.COM '), 'a@b.com');
  assert.equal(normUsername(undefined), '');
});

test('没有任何身份信息 → 不写盘', () => {
  const dir = tmpDir();
  const r = archiveAccount(dir, { env: '', username: '', email: '', state: 'suspended' });
  assert.equal(r.ok, false);
  assert.equal(readArchive(dir).records, undefined);
  fs.rmSync(dir, { recursive: true, force: true });
});
