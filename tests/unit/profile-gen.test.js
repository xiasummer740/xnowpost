import test from 'node:test';
import assert from 'node:assert/strict';
import { fillProfiles, validateBio, normalizeUsername, classifyIndustry, BIO_MIN, BIO_MAX } from '../../src/profile-gen.js';

// 这些用例一律不联网：不传 apiKey 时 generateProfiles 直接走内置词库（presetProfiles）。

test('fillProfiles：三样都填好的号，一个字都不许改', async () => {
  const r = await fillProfiles(
    [{ env: 'A', name: 'David Chen', username: 'david.chen', bio: '我自己写的签名，谁也别改，一个字都别动。' }],
    { business: '帮工厂做出海网站' }
  );
  assert.equal(r.slots[0].name, 'David Chen');
  assert.equal(r.slots[0].username, 'david.chen');
  assert.equal(r.slots[0].bio, '我自己写的签名，谁也别改，一个字都别动。');
  assert.deepEqual(r.filled, { name: 0, username: 0, bio: 0 });
});

test('fillProfiles：只填了名字 → 补签名，名字保持原样', async () => {
  const r = await fillProfiles([{ env: 'A', name: 'Lisa Wong', bio: '' }], { business: '帮工厂做出海网站' });
  assert.equal(r.slots[0].name, 'Lisa Wong');
  assert.ok(r.slots[0].bio.length >= BIO_MIN, `签名太短：${r.slots[0].bio}`);
  assert.equal(r.filled.bio, 1);
  assert.equal(r.filled.name, 0);
});

test('fillProfiles：用户名跟着用户给的名字走，不用人设自带的名字', async () => {
  const r = await fillProfiles([{ env: 'A', name: 'Lisa Wong', bio: '' }], { business: '帮工厂做出海网站' });
  assert.equal(r.slots[0].username, 'lisawong');
});

test('fillProfiles：只填了签名 → 补名字，签名保持原样', async () => {
  const r = await fillProfiles([{ env: 'A', bio: '我自己写的这句话，生成器不许动。' }], { business: '德国留学代办' });
  assert.equal(r.slots[0].bio, '我自己写的这句话，生成器不许动。');
  assert.ok(r.slots[0].name.length > 0);
  assert.equal(r.filled.name, 1);
});

test('fillProfiles：全空的号三样都补上', async () => {
  const r = await fillProfiles([{ env: 'A' }], { business: '手工皮具小店' });
  const s = r.slots[0];
  assert.ok(s.name && s.username && s.bio);
  assert.deepEqual(r.filled, { name: 1, username: 1, bio: 1 });
});

test('fillProfiles：两个人名字撞了，用户名不会撞', async () => {
  const r = await fillProfiles(
    [{ env: 'A', name: 'Kevin Zhao' }, { env: 'B', name: 'Kevin Zhao' }],
    { business: '帮工厂做出海网站' }
  );
  const [a, b] = r.slots.map((s) => s.username);
  assert.ok(a && b);
  assert.notEqual(a, b);
});

test('fillProfiles：已有的用户名先占位，生成的不许撞上去', async () => {
  const r = await fillProfiles(
    [{ env: 'A', name: 'Kevin Zhao', username: 'kevinzhao' }, { env: 'B', name: 'Kevin Zhao' }],
    { business: '帮工厂做出海网站' }
  );
  assert.equal(r.slots[0].username, 'kevinzhao');
  assert.notEqual(r.slots[1].username, 'kevinzhao');
});

test('fillProfiles：空数组返回 ok=false，不抛错', async () => {
  const r = await fillProfiles([], { business: 'x' });
  assert.equal(r.ok, false);
});

test('validateBio：太短、过长、禁用词、多个 emoji 都要报出来', () => {
  assert.ok(validateBio('太短').length > 0);
  assert.ok(validateBio('字'.repeat(BIO_MAX + 5)).length > 0);
  assert.ok(validateBio(`${'我'.repeat(BIO_MIN)} 专业团队`).length > 0);
  assert.equal(validateBio(`${'我'.repeat(BIO_MIN)}😀`).length, 0);
  assert.ok(validateBio(`${'我'.repeat(BIO_MIN)}😀😀`).length > 0);
});

test('normalizeUsername：小写、只留 a-z0-9._、去首尾符号、截 24 位', () => {
  assert.equal(normalizeUsername('David Chen'), 'davidchen');
  assert.equal(normalizeUsername('  __Kevin!!Zhao__  '), 'kevinzhao');
  assert.equal(normalizeUsername('a'.repeat(40)).length, 24);
  assert.equal(normalizeUsername('!!!'), '');
});

test('classifyIndustry：没命中任何行业时落到通用，不抛错', () => {
  const r = classifyIndustry('随便写点啥');
  assert.ok(r && typeof r.label === 'string' && r.label.length > 0);
});

test('fillProfiles：名字满 24 字符也不会把用户名生成卡死（复审 P0-1）', async () => {
  // 修之前：claim() 里 `${base}${n}`.slice(0,24) 在 base 已满 24 字符时恒等于 base，
  // while 条件永远成立 → 死循环把主进程卡死。这条用例在旧代码上会直接挂住跑不完。
  const long = 'a'.repeat(24);
  const slots = Array.from({ length: 5 }, (_, i) => ({ env: `E${i}`, name: long }));
  const r = await fillProfiles(slots, { business: '帮工厂做出海网站' });
  const unames = r.slots.map((s) => s.username);
  assert.equal(new Set(unames).size, unames.length, `用户名重复了：${unames.join(',')}`);
  for (const u of unames) {
    assert.ok(u.length > 0 && u.length <= 24, `用户名长度不对：${u}`);
  }
});

test('fillProfiles：占位符 Key 不会拿去请求（复审 P1-3）', async () => {
  // 16 位占位符必须被当「没配」处理，直接请求只会拿到看不懂的 401
  const r = await fillProfiles([{ env: 'A' }], { business: '帮工厂做出海网站', apiKey: 'sk-1234567890abc' });
  assert.ok(r.slots[0].name && r.slots[0].bio);
});
