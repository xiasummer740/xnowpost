/**
 * secure-store 单测 —— 守的口径：
 *   ① 密文格式（XNOWENC1: + iv/tag/ct）与随机 IV；
 *   ② 密钥落在数据目录**之外**（同级 .xnow-key），keyId 不能穿目录；
 *   ③ 向后兼容：旧明文照常读，写一次就变密文，数据不丢；
 *   ④ 所有坏输入（空文件 / 二进制 / 密钥缺失 / 密钥 0 字节 / 密文改一字节）
 *      都只能降级成 fallback / false / []，不许把上层带崩；
 *   ⑤ 口令包往返 + 各种坏包返回 []。
 * 全程只碰 os.tmpdir() 下的临时目录，测完删干净，不接触真实数据目录。
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  ENC_PREFIX,
  isEncrypted,
  keyFile,
  ensureKey,
  encryptText,
  decryptText,
  readSecureJson,
  writeSecureJson,
  exportPlainBundle,
  importPlainBundle,
  describeFile,
} from '../../src/secure-store.js';

const created = [];

/** 造一个独立的临时根目录：<root>/data 当数据目录，密钥落在 <root>/.xnow-key */
function makeRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'xnow-secure-store-'));
  created.push(root);
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  return { root, dataDir };
}

after(() => {
  for (const dir of created) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* 清理失败不影响结论 */ }
  }
});

test('isEncrypted 只认 ENC_PREFIX 前缀，非字符串一律 false', () => {
  assert.equal(ENC_PREFIX, 'XNOWENC1:');
  assert.equal(isEncrypted(ENC_PREFIX + 'AAAA'), true);
  assert.equal(isEncrypted('{"TK01":{}}'), false);
  assert.equal(isEncrypted(''), false);
  assert.equal(isEncrypted(null), false);
  assert.equal(isEncrypted(Buffer.from(ENC_PREFIX)), false);
  assert.equal(isEncrypted(' ' + ENC_PREFIX + 'AAAA'), false);
});

test('keyFile：密钥在数据目录同级 .xnow-key 下，keyId 可切换且挡住穿目录', () => {
  const { root, dataDir } = makeRoot();
  assert.equal(keyFile(dataDir, 'default'), path.join(root, '.xnow-key', 'default.bin'));
  assert.equal(keyFile(dataDir, 'client-a'), path.join(root, '.xnow-key', 'client-a.bin'));
  // 脏 keyId 不许逃出 .xnow-key 目录
  const evil = keyFile(dataDir, '../../evil');
  assert.equal(path.dirname(evil), path.join(root, '.xnow-key'));
  // 空 / 点的 keyId 回落到 default
  assert.equal(keyFile(dataDir, ''), keyFile(dataDir, 'default'));
  assert.equal(keyFile(dataDir, '..'), keyFile(dataDir, 'default'));
});

test('ensureKey 生成 32 字节密钥并落盘，二次调用读出同一把', () => {
  const { dataDir } = makeRoot();
  const file = keyFile(dataDir, 'default');
  assert.equal(fs.existsSync(file), false);

  const k1 = ensureKey(dataDir, 'default');
  assert.ok(Buffer.isBuffer(k1));
  assert.equal(k1.length, 32);
  assert.deepEqual(fs.readFileSync(file), k1);

  const k2 = ensureKey(dataDir, 'default');
  assert.deepEqual(k2, k1);

  // 0600 只在 POSIX 上有意义（Windows 的 mode 是模拟值，不做断言）
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  }
});

test('encryptText 产出带前缀的密文，不含明文，随机 IV 让两次结果不同', () => {
  const { dataDir } = makeRoot();
  const plain = '{"TK01":{"password":"S3cret!","totpSecret":"JBSWY3DPEHPK3PXP"}}';
  const a = encryptText(plain, dataDir, 'default');
  const b = encryptText(plain, dataDir, 'default');
  assert.ok(a.startsWith(ENC_PREFIX));
  assert.ok(!a.includes('S3cret!'));
  assert.ok(!a.includes('JBSWY3DPEHPK3PXP'));
  assert.notEqual(a, b);
  // 解出来必须一字不差
  assert.equal(decryptText(a, dataDir, 'default'), plain);
});

test('decryptText 能还原中文、换行与 emoji', () => {
  const { dataDir } = makeRoot();
  const plain = '账号 TK01\n密码：中文口令😀\t{"x":[1,2,3]}';
  const enc = encryptText(plain, dataDir, 'default');
  assert.equal(decryptText(enc, dataDir, 'default'), plain);
});

test('decryptText 遇到被改一字节的密文 → code=DECRYPT_FAILED', () => {
  const { dataDir } = makeRoot();
  const enc = encryptText('{"v":1}', dataDir, 'default');
  const raw = Buffer.from(enc.slice(ENC_PREFIX.length), 'base64');
  raw[raw.length - 1] ^= 0x01;                       // 动最后一个字节
  const broken = ENC_PREFIX + raw.toString('base64');
  assert.throws(() => decryptText(broken, dataDir, 'default'), (e) => e.code === 'DECRYPT_FAILED');
});

test('decryptText 在密钥文件缺失时抛 DECRYPT_FAILED，且不会偷偷造新密钥', () => {
  const { dataDir } = makeRoot();
  const enc = encryptText('{"v":1}', dataDir, 'default');
  const file = keyFile(dataDir, 'default');
  fs.unlinkSync(file);

  assert.throws(() => decryptText(enc, dataDir, 'default'), (e) => e.code === 'DECRYPT_FAILED');
  assert.equal(fs.existsSync(file), false, '读路径不许生成密钥');

  // 换个 keyId 同理
  assert.throws(() => decryptText(enc, dataDir, 'other'), (e) => e.code === 'DECRYPT_FAILED');
});

test('密钥文件被写成 0 字节 → 写路径报 KEY_INVALID，读路径回落到 fallback', () => {
  const { dataDir } = makeRoot();
  const abs = path.join(dataDir, 'env-accounts.json');
  writeSecureJson(abs, { TK01: { password: 'p' } }, { dataDir });
  const file = keyFile(dataDir, 'default');
  const goodKey = fs.readFileSync(file);
  fs.writeFileSync(file, '');

  assert.throws(() => ensureKey(dataDir, 'default'), (e) => e.code === 'KEY_INVALID');
  assert.throws(() => writeSecureJson(abs, { TK01: {} }, { dataDir }), (e) => e.code === 'KEY_INVALID');
  assert.deepEqual(readSecureJson(abs, { fallback: true }, { dataDir }), { fallback: true });

  // 长度不对的密钥也不许被自动覆盖（否则已加密文件全部报废）
  fs.writeFileSync(file, crypto.randomBytes(16));
  assert.throws(() => ensureKey(dataDir, 'default'), (e) => e.code === 'KEY_INVALID');
  assert.equal(fs.readFileSync(file).length, 16);
  assert.equal(goodKey.length, 32);
});

test('writeSecureJson：自动建目录、内容为密文、不残留 .tmp', () => {
  const { dataDir } = makeRoot();
  const abs = path.join(dataDir, 'nested', 'deep', 'proxy-nodes.json');
  writeSecureJson(abs, { nodes: [{ host: '1.1.1.1', password: 'sk5-pw' }] }, { dataDir });

  const text = fs.readFileSync(abs, 'utf8');
  assert.ok(text.startsWith(ENC_PREFIX));
  assert.ok(!text.includes('sk5-pw'));

  const leftovers = fs.readdirSync(path.dirname(abs)).filter((n) => n.endsWith('.tmp'));
  assert.deepEqual(leftovers, []);
  assert.deepEqual(readSecureJson(abs, null, { dataDir }), { nodes: [{ host: '1.1.1.1', password: 'sk5-pw' }] });
});

test('readSecureJson 读旧明文文件照常返回对象（向后兼容）', () => {
  const { dataDir } = makeRoot();
  const abs = path.join(dataDir, 'env-accounts.json');
  const legacy = { TK01: { username: 'u', password: 'p', totpSecret: 'ABC' } };
  fs.writeFileSync(abs, JSON.stringify(legacy, null, 2), 'utf8');

  assert.deepEqual(readSecureJson(abs, {}, { dataDir }), legacy);
  // 带 BOM 的旧文件（记事本另存）也要能读
  fs.writeFileSync(abs, '\uFEFF' + JSON.stringify(legacy), 'utf8');
  assert.deepEqual(readSecureJson(abs, {}, { dataDir }), legacy);
});

test('明文迁移：读旧明文 → 写回即变密文，数据一字不差', () => {
  const { dataDir } = makeRoot();
  const abs = path.join(dataDir, 'env-accounts.json');
  const legacy = { TK01: { username: 'u', password: '密码', totpSecret: 'ABC' } };
  fs.writeFileSync(abs, JSON.stringify(legacy), 'utf8');

  const loaded = readSecureJson(abs, null, { dataDir });
  assert.deepEqual(loaded, legacy);
  writeSecureJson(abs, loaded, { dataDir });

  const onDisk = fs.readFileSync(abs, 'utf8');
  assert.ok(onDisk.startsWith(ENC_PREFIX));
  assert.ok(!onDisk.includes('密码'));
  assert.deepEqual(readSecureJson(abs, null, { dataDir }), legacy);
});

test('readSecureJson 对缺失/空文件/非 UTF8/坏 JSON/坏密文一律返回 fallback', () => {
  const { dataDir } = makeRoot();
  const fallback = { empty: true };
  const missing = path.join(dataDir, 'nope.json');
  assert.deepEqual(readSecureJson(missing, fallback, { dataDir }), fallback);

  const empty = path.join(dataDir, 'empty.json');
  fs.writeFileSync(empty, '');
  assert.deepEqual(readSecureJson(empty, fallback, { dataDir }), fallback);

  const binary = path.join(dataDir, 'binary.json');
  fs.writeFileSync(binary, crypto.randomBytes(64));
  assert.deepEqual(readSecureJson(binary, fallback, { dataDir }), fallback);

  const badJson = path.join(dataDir, 'bad.json');
  fs.writeFileSync(badJson, '{"a": ', 'utf8');
  assert.deepEqual(readSecureJson(badJson, fallback, { dataDir }), fallback);

  const truncated = path.join(dataDir, 'truncated.json');
  fs.writeFileSync(truncated, ENC_PREFIX + 'AAAA', 'utf8');
  assert.deepEqual(readSecureJson(truncated, fallback, { dataDir }), fallback);

  // fallback 也支持 null / 数组，别被强行转成对象
  assert.equal(readSecureJson(missing, null, { dataDir }), null);
  assert.deepEqual(readSecureJson(missing, [], { dataDir }), []);
});

test('readSecureJson 在密钥被换成另一把时返回 fallback（不抛）', () => {
  const a = makeRoot();
  const b = makeRoot();
  const absA = path.join(a.dataDir, 'env-accounts.json');
  writeSecureJson(absA, { TK01: { password: 'p' } }, { dataDir: a.dataDir });

  // 用 b 的密钥去解 a 的数据（模拟"换机只拷了数据目录"）
  const copy = path.join(b.dataDir, 'env-accounts.json');
  fs.copyFileSync(absA, copy);
  ensureKey(b.dataDir, 'default');
  assert.equal(readSecureJson(copy, null, { dataDir: b.dataDir }), null);
  // 原盘自己仍然读得出来
  assert.deepEqual(readSecureJson(absA, null, { dataDir: a.dataDir }), { TK01: { password: 'p' } });
});

test('口令包往返：导出 Buffer、导回原样，口令错则返回空数组', () => {
  const files = [
    { rel: 'data/env-accounts.json', content: '{"TK01":{"password":"p"}}' },
    { rel: 'data\\proxy-nodes.json', content: '{"nodes":[]}' },   // 反斜杠要被归一化
    { rel: '/etc/passwd', content: 'x' },                         // 绝对路径要被丢掉
    { rel: '../escape.json', content: 'x' },                      // 穿目录要被丢掉
    { rel: '', content: 'x' },
    null,
  ];
  const buf = exportPlainBundle(files, '口令 pass phrase');
  assert.ok(Buffer.isBuffer(buf));
  assert.ok(buf.toString('utf8').startsWith('XNOWBK1:'));
  assert.ok(!buf.toString('utf8').includes('TK01'));   // 包里不许出现明文

  const back = importPlainBundle(buf, '口令 pass phrase');
  assert.deepEqual(back, [
    { rel: 'data/env-accounts.json', content: '{"TK01":{"password":"p"}}' },
    { rel: 'data/proxy-nodes.json', content: '{"nodes":[]}' },
  ]);

  assert.deepEqual(importPlainBundle(buf, '错的'), []);
  assert.deepEqual(importPlainBundle(buf, ''), []);
  assert.deepEqual(importPlainBundle(buf), []);
});

test('口令包：同一批文件两次导出因随机 salt/IV 而不同，但都能导回', () => {
  const files = [{ rel: 'data/a.json', content: '{}' }];
  const a = exportPlainBundle(files, 'pw-1');
  const b = exportPlainBundle(files, 'pw-1');
  assert.notEqual(a.toString('utf8'), b.toString('utf8'));
  assert.deepEqual(importPlainBundle(a, 'pw-1'), [{ rel: 'data/a.json', content: '{}' }]);
  assert.deepEqual(importPlainBundle(b, 'pw-1'), [{ rel: 'data/a.json', content: '{}' }]);
});

test('口令包：坏输入（空/乱码/截断/无前缀）一律返回 []', () => {
  assert.deepEqual(importPlainBundle(Buffer.alloc(0), 'pw'), []);
  assert.deepEqual(importPlainBundle(null, 'pw'), []);
  assert.deepEqual(importPlainBundle('随便一段文字', 'pw'), []);
  assert.deepEqual(importPlainBundle(Buffer.from('XNOWBK1:', 'utf8'), 'pw'), []);

  const buf = exportPlainBundle([{ rel: 'data/a.json', content: '{}' }], 'pw');
  const text = buf.toString('utf8');
  const cut = text.slice(0, text.length - 12);
  assert.deepEqual(importPlainBundle(Buffer.from(cut, 'utf8'), 'pw'), []);

  // 改一个字节 → GCM 认证失败 → []
  const raw = Buffer.from(text.slice('XNOWBK1:'.length), 'base64');
  raw[raw.length - 1] ^= 0xff;
  assert.deepEqual(importPlainBundle(Buffer.from('XNOWBK1:' + raw.toString('base64'), 'utf8'), 'pw'), []);

  // files 不是数组 → 导出直接报错（写类必须明确）
  assert.throws(() => exportPlainBundle('nope', 'pw'), (e) => e.code === 'INVALID_FILES');
  assert.throws(() => exportPlainBundle([], ''), (e) => e.code === 'PASSWORD_REQUIRED');
});

test('describeFile：密文可读、密钥缺失不可读、空文件与不存在都安全', () => {
  const { dataDir } = makeRoot();
  const abs = path.join(dataDir, 'env-accounts.json');

  assert.deepEqual(describeFile(path.join(dataDir, 'none.json'), { dataDir }), { encrypted: false, bytes: 0, readable: false });

  const plain = path.join(dataDir, 'plain.json');
  fs.writeFileSync(plain, '{"a":1}', 'utf8');
  assert.deepEqual(describeFile(plain, { dataDir }), { encrypted: false, bytes: 7, readable: true });

  const empty = path.join(dataDir, 'empty.json');
  fs.writeFileSync(empty, '', 'utf8');
  assert.deepEqual(describeFile(empty, { dataDir }), { encrypted: false, bytes: 0, readable: false });

  writeSecureJson(abs, { TK01: { password: 'p' } }, { dataDir });
  const info = describeFile(abs, { dataDir });
  assert.equal(info.encrypted, true);
  assert.equal(info.readable, true);
  assert.ok(info.bytes > 28);

  // 换一把密钥（模拟"只拷了数据目录"）→ 仍能识别是密文，但读不出来
  const other = makeRoot();
  const copy = path.join(other.dataDir, 'env-accounts.json');
  fs.copyFileSync(abs, copy);
  ensureKey(other.dataDir, 'default');
  const bad = describeFile(copy, { dataDir: other.dataDir });
  assert.equal(bad.encrypted, true);
  assert.equal(bad.readable, false);

  // 二进制垃圾文件不抛
  const junk = path.join(dataDir, 'junk.bin');
  fs.writeFileSync(junk, crypto.randomBytes(32));
  assert.doesNotThrow(() => describeFile(junk, { dataDir }));
});
