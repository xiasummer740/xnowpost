/**
 * 批量改资料：全库去重三档策略（strict / standard / loose）与本地头像生成。
 *
 * 一律不联网：fillProfiles 不传 apiKey 时走内置词库；generateLocalAvatars 纯本地画图。
 * 头像写到系统临时目录，用完即删，不碰用户数据目录。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fillProfiles, bioFingerprint, bioSentences, normalizeDedupeLevel } from '../../src/profile-gen.js';
import { generateLocalAvatars } from '../../src/avatar-local.js';

// 认不出行业 → 走万能词库：结果确定、无随机、不依赖外部 Key
const BUSINESS = '帮工厂做出海网站';
// 判成「服务 / 咨询」，跟 2026-12-18 真机 TK05 / TK11 撞句的那批号同一个行业
const SERVICE_BUSINESS = '帮人做代运营和投放';

function tmpDir(prefix = 'xnow-avatar-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

// ─────────────────────────── fillProfiles 三档去重 ───────────────────────────

test('strict 档：exclude.names 里已有的名字不会被再生成', async () => {
  const first = await fillProfiles([{ env: 'A' }], { business: BUSINESS, level: 'strict' });
  const taken = first.slots[0].name;
  assert.ok(taken, '第一次都没生成出名字');

  const again = await fillProfiles([{ env: 'B' }], {
    business: BUSINESS,
    level: 'strict',
    exclude: { names: [taken], usernames: [], bios: [] },
  });
  const next = again.slots[0].name;
  assert.ok(next, '撞了名字之后没有换到下一个候选');
  assert.notEqual(next.toLowerCase(), taken.toLowerCase(), `又生成了 exclude.names 里的名字：${next}`);
  assert.equal(again.shortage, 0);
});

test('strict 档：exclude.bios 撞了签名指纹也会换下一个候选', async () => {
  const first = await fillProfiles([{ env: 'A' }], { business: BUSINESS, level: 'strict' });
  const takenBio = first.slots[0].bio;
  assert.ok(takenBio && takenBio.length >= 30, `兜底签名太短：${takenBio}`);

  const again = await fillProfiles([{ env: 'B' }], {
    business: BUSINESS,
    level: 'strict',
    // 传完整签名：指纹是顺序无关的整句集合，截半句会被当成另一条；句子也同样被占住
    exclude: { names: [], usernames: [], bios: [takenBio] },
  });
  const bio = again.slots[0].bio;
  assert.ok(bio, '撞了签名之后没有换到下一个候选');
  assert.notEqual(bioFingerprint(bio), bioFingerprint(takenBio));
  assert.equal(again.shortage, 0);
});

test('strict 档：连点两次，两条签名不许共用任何 ≥8 字句子', async () => {
  // 真机 TK05 / TK11 的漏网情形：两条签名指纹不同，但「接单为生，做不完的会推掉，不硬接」同一句都用了。
  const first = await fillProfiles([{ env: 'TK05' }], { business: SERVICE_BUSINESS, level: 'strict' });
  const bioA = first.slots[0].bio;
  assert.ok(bioA, '第一次没生成出签名');

  const second = await fillProfiles([{ env: 'TK11' }], {
    business: SERVICE_BUSINESS,
    level: 'strict',
    exclude: { names: [], usernames: [], bios: [bioA] },
  });
  const bioB = second.slots[0].bio;
  assert.ok(bioB, `撞了句子之后没有换到下一个候选\nA: ${bioA}`);

  const sa = bioSentences(bioA);
  const sb = bioSentences(bioB);
  const shared = sa.filter((x) => sb.includes(x));
  assert.equal(
    shared.length,
    0,
    `两条签名共用了 ${shared.length} 句：${shared.join(' / ')}\nA: ${bioA}\nB: ${bioB}`
  );
  assert.equal(second.shortage, 0, `换了候选之后没补齐\nA: ${bioA}\nB: ${bioB}`);
});

test('strict 档：同一批里两个格子也不许共用句子', async () => {
  const r = await fillProfiles([{ env: 'TK05' }, { env: 'TK11' }], {
    business: SERVICE_BUSINESS,
    level: 'strict',
  });
  const [bioA, bioB] = r.slots.map((s) => s.bio);
  assert.ok(bioA && bioB, `有两个格子没填上：${JSON.stringify([bioA, bioB])}`);
  const shared = bioSentences(bioA).filter((x) => bioSentences(bioB).includes(x));
  assert.equal(shared.length, 0, `批内共用了 ${shared.length} 句：${shared.join(' / ')}\nA: ${bioA}\nB: ${bioB}`);
});

test('bioSentences：按 。！？；换行切句，短句丢掉，小写归一', () => {
  assert.deepEqual(bioSentences('接单为生，做不完的会推掉，不硬接。只做一件事，做熟了就开始挑客户'), [
    '接单为生，做不完的会推掉，不硬接',
    '只做一件事，做熟了就开始挑客户',
  ]);
  // 问号 / 感叹号 / 分号 / 换行都当句末；不足 8 字的句子（「有问题直接问」这类口头语）不算
  assert.deepEqual(bioSentences('Hello there!\nSECOND line here;短句。第三条也够长了呀？'), [
    'hello there',
    'second line here',
    '第三条也够长了呀',
  ]);
  // 「|」后面是联系方式 / 网址尾缀，不是正文
  assert.deepEqual(bioSentences('只做一件事，做熟了就开始挑客户 | xnow.example.com'), [
    '只做一件事，做熟了就开始挑客户',
  ]);
  // 空值 / 纯标点不会被当成句子
  assert.deepEqual(bioSentences(''), []);
  assert.deepEqual(bioSentences('。。。\n | '), []);
});

test('bioSentences：尾缀粘在共用句上时也认得出是同一句', () => {
  // 真机漏网就是这个形状：尾缀接在最后一句后面，不切掉的话
  // 「…不硬接 | xnow.top」和「…不硬接」按字符串比就永远不相等，句子去重直接失效
  const withTail = '前期沟通免费，方案不合适我自己会说。接单为生，做不完的会推掉，不硬接 | xnow.example.com';
  const plain = '只做一件事，做熟了就开始挑客户。接单为生，做不完的会推掉，不硬接';
  const shared = bioSentences(withTail).filter((x) => bioSentences(plain).includes(x));
  assert.deepEqual(
    shared,
    ['接单为生，做不完的会推掉，不硬接'],
    `带尾缀的共用句没认出来：${JSON.stringify(bioSentences(withTail))}`
  );
});

test('签名指纹顺序无关：两句换先后仍算同一条', () => {
  const a = '接单为生，做不完的会推掉，不硬接。只做一件事，做熟了就开始挑客户。';
  const b = '只做一件事，做熟了就开始挑客户。接单为生，做不完的会推掉，不硬接。';
  assert.equal(bioFingerprint(a), bioFingerprint(b));
  assert.notEqual(bioFingerprint(a), bioFingerprint(`${a}另外还做别的。`));
});

test('strict 档：exclude 只给整条 bios（界面路径）时也不许共用句子', async () => {
  // 界面 IPC（collectProfileExclude）历史上只传 names/usernames/bios，不传 sentences。
  // 生成侧只认 exclude.sentences 的话就等于没做句子去重：白造候选，再被逐条拒掉，批量时堆成 shortage。
  const first = await fillProfiles([{ env: 'A' }], { business: SERVICE_BUSINESS, level: 'strict' });
  const takenBio = String(first.slots[0].bio || '');
  assert.ok(takenBio.length > 20, `第一次没出签名：${takenBio}`);

  const second = await fillProfiles([{ env: 'B' }], {
    business: SERVICE_BUSINESS,
    level: 'strict',
    exclude: { names: [], usernames: [], bios: [takenBio] },
  });
  const bioB = String(second.slots[0].bio || '');
  assert.ok(bioB.length > 20, `第二次没出签名：${bioB}`);

  const takenSentences = bioSentences(takenBio);
  const shared = bioSentences(bioB).filter((x) => takenSentences.includes(x));
  assert.deepEqual(shared, [], `新签名跟旧签名共用了句子：${JSON.stringify(shared)}`);
});

test('strict 档：exclude 只给句子（不给整条 bios）时也不许再用', async () => {
  // 复审 2026-12-18 P1：usedSentences 原来只读 biosRaw，exclude.sentences 这条通道等于没接。
  // 这条测试就是为了锁住「只传句子」的路径 —— 去掉 profile-gen.js 里那句 ...exclude.sentences 会红。
  const first = await fillProfiles([{ env: 'A' }], { business: SERVICE_BUSINESS, level: 'strict' });
  const takenBio = String(first.slots[0].bio || '');
  const takenSentences = bioSentences(takenBio);
  assert.ok(takenSentences.length >= 1, `第一次没出可切句的签名：${takenBio}`);

  const second = await fillProfiles([{ env: 'B' }], {
    business: SERVICE_BUSINESS,
    level: 'strict',
    exclude: { names: [], usernames: [], bios: [], sentences: takenSentences },
  });
  const bioB = String(second.slots[0].bio || '');
  const shared = bioSentences(bioB).filter((x) => takenSentences.includes(x));
  assert.deepEqual(shared, [], `只给句子时没挡住：${JSON.stringify(shared)}`);
});

test('username 在 exclude.usernames 里时自动换后缀，且全批互不相同', async () => {
  const r = await fillProfiles(
    [{ env: 'A', name: 'Kevin Zhao' }, { env: 'B', name: 'Kevin Zhao' }],
    { business: BUSINESS, level: 'standard', exclude: { usernames: ['KevinZhao'] } }
  );
  const us = r.slots.map((s) => s.username);
  assert.ok(us.every(Boolean), `有用户名没填上：${JSON.stringify(us)}`);
  assert.ok(us.every((u) => u !== 'kevinzhao'), `撞上了全库已有用户名：${us.join(',')}`);
  assert.equal(new Set(us).size, us.length, `批内用户名重复：${us.join(',')}`);
  // 已有名字不因为去重被改掉
  assert.deepEqual(r.slots.map((s) => s.name), ['Kevin Zhao', 'Kevin Zhao']);
});

test('standard 档：避开 exclude.names，且本批名字不重复', async () => {
  const probe = await fillProfiles([{ env: 'P' }], { business: BUSINESS, level: 'strict' });
  const taken = probe.slots[0].name;
  const r = await fillProfiles(
    [{ env: 'A' }, { env: 'B' }, { env: 'C' }],
    { business: BUSINESS, level: 'standard', exclude: { names: [taken] } }
  );
  const names = r.slots.map((s) => String(s.name || '').toLowerCase());
  assert.ok(names.every(Boolean), `有名字没填上：${JSON.stringify(names)}`);
  assert.ok(!names.includes(taken.toLowerCase()), `没避开 exclude.names：${names.join(',')}`);
  assert.equal(new Set(names).size, names.length, `批内名字重复：${names.join(',')}`);
  assert.equal(r.shortage, 0);
});

test('loose 档：允许重名，但 username 仍全批+全库唯一', async () => {
  const r = await fillProfiles(
    [{ env: 'A', name: 'Kevin Zhao' }, { env: 'B', name: 'Kevin Zhao' }],
    { business: BUSINESS, level: 'loose', exclude: { usernames: ['kevinzhao'] } }
  );
  assert.deepEqual(r.slots.map((s) => s.name), ['Kevin Zhao', 'Kevin Zhao'], '已有重名应原样保留');
  const us = r.slots.map((s) => s.username);
  assert.ok(us.every((u) => u && u !== 'kevinzhao'), `撞上了 exclude.usernames：${us.join(',')}`);
  assert.equal(new Set(us).size, us.length, `批内用户名重复：${us.join(',')}`);
});

test('loose 档不避让 exclude.names / exclude.bios（只保用户名，老行为）', async () => {
  const probe = await fillProfiles([{ env: 'P' }], { business: BUSINESS, level: 'strict' });
  const blockedName = probe.slots[0].name;
  const blockedBio = probe.slots[0].bio;

  const loose = await fillProfiles([{ env: 'A' }], {
    business: BUSINESS,
    level: 'loose',
    exclude: { names: [blockedName], bios: [blockedBio] },
  });
  assert.equal(loose.slots[0].name, blockedName);
  assert.equal(bioFingerprint(loose.slots[0].bio), bioFingerprint(blockedBio));

  const strict = await fillProfiles([{ env: 'B' }], {
    business: BUSINESS,
    level: 'strict',
    exclude: { names: [blockedName], bios: [blockedBio] },
  });
  assert.notEqual(strict.slots[0].name, blockedName);
  assert.notEqual(bioFingerprint(strict.slots[0].bio), bioFingerprint(blockedBio));
});

test('fillProfiles 不改已有非空字段（三档都一样）', async () => {
  const name = 'David Chen';
  const username = 'david.chen';
  const bio = '我自己写的签名，谁也别改，一个字都别动。';
  for (const level of ['loose', 'standard', 'strict']) {
    const r = await fillProfiles(
      [{ env: 'A', name, username, bio }],
      {
        business: BUSINESS,
        level,
        // 就算用户填的值和全库已占用的一致，也不许动它（非空 = 用户定的）
        exclude: { names: [name], usernames: [username], bios: [bio] },
      }
    );
    assert.equal(r.slots[0].name, name, `${level} 档改了 name`);
    assert.equal(r.slots[0].username, username, `${level} 档改了 username`);
    assert.equal(r.slots[0].bio, bio, `${level} 档改了 bio`);
    assert.deepEqual(r.filled, { name: 0, username: 0, bio: 0 });
  }
});

test('只补空格子：用户给的名字保留，补出来的用户名/签名仍满足去重', async () => {
  const r = await fillProfiles(
    [{ env: 'A', name: 'Lisa Wong' }, { env: 'B', name: 'Lisa Wong' }],
    { business: BUSINESS, level: 'strict', exclude: { usernames: ['lisawong'] } }
  );
  assert.deepEqual(r.slots.map((s) => s.name), ['Lisa Wong', 'Lisa Wong']);
  const us = r.slots.map((s) => s.username);
  assert.ok(us.every((u) => u && u !== 'lisawong'));
  assert.equal(new Set(us).size, us.length);
  const fps = r.slots.map((s) => bioFingerprint(s.bio));
  assert.ok(fps.every(Boolean), '签名没补上');
  assert.equal(new Set(fps).size, fps.length, '批内签名指纹重复');
});

test('normalizeDedupeLevel：缺省/写错回落 strict', () => {
  assert.equal(normalizeDedupeLevel(undefined), 'strict');
  assert.equal(normalizeDedupeLevel(''), 'strict');
  assert.equal(normalizeDedupeLevel('bogus'), 'strict');
  assert.equal(normalizeDedupeLevel('loose'), 'loose');
  assert.equal(normalizeDedupeLevel('Standard'), 'standard');
});

// ─────────────────────────── generateLocalAvatars ───────────────────────────

test('generateLocalAvatars：3 个 persona 产出 3 个 sha 互不相同的 512 PNG', async () => {
  const dir = tmpDir();
  try {
    const personas = [
      { name: 'Kevin Zhao', username: 'kevinzhao', env: 'TK01' },
      { name: 'Lisa Wong', username: 'lisawong', env: 'TK02' },
      { name: '王小明', username: 'wangxiaoming', env: 'TK03' },
    ];
    const r = await generateLocalAvatars(personas, { outDir: dir });
    assert.equal(r.ok, true);
    assert.equal(r.dir, dir);
    assert.equal(r.files.length, 3);
    assert.equal(r.failed.length, 0);
    assert.equal(r.skipped.length, 0);

    const shas = r.files.map((f) => f.sha);
    assert.equal(new Set(shas).size, 3, `sha 撞了：${shas.join(',')}`);
    for (const f of r.files) {
      assert.ok(fs.existsSync(f.file), `文件没写出来：${f.file}`);
      const buf = fs.readFileSync(f.file);
      assert.equal(crypto.createHash('sha256').update(buf).digest('hex'), f.sha, 'sha 与文件内容不符');
      assert.equal(buf.slice(0, 8).toString('hex'), '89504e470d0a1a0a', '不是 PNG');
      assert.equal(buf.readUInt32BE(16), 512, '宽不是 512');
      assert.equal(buf.readUInt32BE(20), 512, '高不是 512');
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('generateLocalAvatars：同一账号重跑可复现（同种子同图）', async () => {
  const dir = tmpDir();
  try {
    const persona = { name: 'Kevin Zhao', username: 'kevinzhao', env: 'TK01' };
    const a = await generateLocalAvatars([persona], { outDir: path.join(dir, 'a') });
    const b = await generateLocalAvatars([persona], { outDir: path.join(dir, 'b') });
    assert.equal(a.files.length, 1);
    assert.equal(b.files.length, 1);
    assert.equal(a.files[0].sha, b.files[0].sha);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('generateLocalAvatars：existingShas 撞上会换种子重画（返回 sha 不在 existingShas 里）', async () => {
  const dir = tmpDir();
  try {
    const persona = { name: 'Kevin Zhao', username: 'kevinzhao', env: 'TK01' };
    const first = await generateLocalAvatars([persona], { outDir: path.join(dir, 'a') });
    const sha0 = first.files[0].sha;
    assert.ok(sha0);

    // 大小写混写也要认成同一个 sha
    const again = await generateLocalAvatars([persona], {
      outDir: path.join(dir, 'b'),
      existingShas: [sha0.toUpperCase()],
    });
    assert.equal(again.ok, true);
    assert.equal(again.files.length, 1);
    assert.notEqual(again.files[0].sha, sha0, '撞了 existingShas 却没重画');
    assert.ok(![sha0, sha0.toUpperCase()].includes(again.files[0].sha));

    // 同一账号 + 同一 existingShas 重跑：换出来的种子也是确定的
    const repeat = await generateLocalAvatars([persona], {
      outDir: path.join(dir, 'c'),
      existingShas: [sha0],
    });
    assert.equal(repeat.files[0].sha, again.files[0].sha);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('generateLocalAvatars：同批里重复的 persona 不会画出同一张图', async () => {
  const dir = tmpDir();
  try {
    const p = { name: 'Kevin Zhao', username: 'kevinzhao', env: 'TK01' };
    const r = await generateLocalAvatars([p, p], { outDir: dir });
    assert.equal(r.files.length, 2);
    assert.notEqual(r.files[0].sha, r.files[1].sha);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('generateLocalAvatars：空数组返回 ok=false，不抛错', async () => {
  const r = await generateLocalAvatars([]);
  assert.equal(r.ok, false);
  assert.deepEqual(r.files, []);
  assert.deepEqual(r.failed, []);
});
