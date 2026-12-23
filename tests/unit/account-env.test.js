import test from 'node:test';
import assert from 'node:assert/strict';
import { allocateAccountEnvs } from '../../src/account-env.js';

const state10 = {};
for (let i = 1; i <= 10; i++) {
  state10[`TK${String(i).padStart(2, '0')}`] = { username: `user${String(i).padStart(2, '0')}` };
}

test('空状态：按顺序拿 TK01、TK02', () => {
  const out = allocateAccountEnvs([{ username: 'a' }, { username: 'b' }], {});
  assert.deepEqual(out.map((r) => r.env), ['TK01', 'TK02']);
});

test('已有 10 个号 + 只给 2 个新号 → TK11、TK12（绝不占用 TK01）', () => {
  const out = allocateAccountEnvs([{ username: 'new1' }, { username: 'new2' }], state10);
  assert.deepEqual(out.map((r) => r.env), ['TK11', 'TK12']);
});

test('已登记的用户名永远留在原环境（与文件行号无关）', () => {
  const out = allocateAccountEnvs([{ username: 'new1' }, { username: 'user03' }], state10);
  assert.deepEqual(out.map((r) => r.env), ['TK11', 'TK03']);
});

test('大小写不同也算同一个号', () => {
  const out = allocateAccountEnvs([{ username: 'USER03' }], state10);
  assert.equal(out[0].env, 'TK03');
});

test('同一份文件里重复的号：只分配一次，后面标记 duplicate', () => {
  const out = allocateAccountEnvs([{ username: 'dup' }, { username: 'DUP' }, { username: 'x' }], state10);
  assert.equal(out[0].env, 'TK11');
  assert.equal(out[1].duplicate, true);
  assert.equal(out[2].env, 'TK12');
});

test('改过用户名的号：邮箱对得上就认回原环境，不再分新号', () => {
  // 2026-10-24 真实事故：TK01 从 demo_old_handle 改名成 demo_legacy_handle 后，
  // 再导入那份老文件 → 旧用户名匹配不上 → 多出一条 TK12（同邮箱同密码），且没有对应环境。
  const state = {
    TK01: { username: 'demo_legacy_handle', email: 'RyloCora4271@example.invalid' },
    TK11: { username: 'tk.ins', email: '' },
  };
  const out = allocateAccountEnvs([{ username: 'demo_old_handle', email: 'rylocora4271@example.invalid' }], state);
  assert.equal(out[0].env, 'TK01', '应认回 TK01，而不是拿 TK12');
  assert.equal(out[0].duplicate, false);
});

test('邮箱匹配也要按大小写不敏感', () => {
  const state = { TK03: { username: 'old', email: 'A@B.com' } };
  const out = allocateAccountEnvs([{ username: 'renamed', email: 'a@b.COM' }], state);
  assert.equal(out[0].env, 'TK03');
});

test('邮箱撞了但用户名也撞了别的号：优先按用户名（不串号）', () => {
  const state = {
    TK03: { username: 'user03', email: 'a@b.com' },
    TK04: { username: 'user04', email: 'c@d.com' },
  };
  const out = allocateAccountEnvs([{ username: 'user03', email: 'c@d.com' }], state);
  assert.equal(out[0].env, 'TK03');
});

test('FoxProfile 里已有但状态没登记的环境也要避开（不撞号）', () => {
  const out = allocateAccountEnvs([{ username: 'n1' }], state10, ['TK11', 'TK12']);
  assert.equal(out[0].env, 'TK13');
});

test('中间空号优先复用（TK05 被删掉时）', () => {
  const holey = { ...state10 };
  delete holey.TK05;
  const out = allocateAccountEnvs([{ username: 'n1' }], holey);
  assert.equal(out[0].env, 'TK05');
});

test('空用户名行直接跳过', () => {
  const out = allocateAccountEnvs([{ username: '' }, { username: 'ok' }, {}], {});
  assert.equal(out.length, 1);
  assert.equal(out[0].username, 'ok');
  assert.equal(out[0].index, 2);
});

// ── 2026-12-03 加：导入必须能按平台分配环境号（原来写死 TK 号段） ──

test('prefix=INS：新号拿 INS01、INS02，不再塞 TK 号段', () => {
  const out = allocateAccountEnvs([{ username: 'i1' }, { username: 'i2' }], {}, [], { prefix: 'INS' });
  assert.deepEqual(out.map((r) => r.env), ['INS01', 'INS02']);
});

test('prefix=INS：TK 号段已满不影响 INS 号段（两套号段互不干扰）', () => {
  const out = allocateAccountEnvs([{ username: 'i1' }], state10, [], { prefix: 'INS' });
  assert.equal(out[0].env, 'INS01', 'TK01~TK10 不该占用 INS 号');
});

test('prefix=YT + 内核里已有 YT01 → 拿 YT02', () => {
  const out = allocateAccountEnvs([{ username: 'y1' }], {}, ['YT01'], { prefix: 'YT' });
  assert.equal(out[0].env, 'YT02');
});

test('配置里 TikTok 的纯数字环境名「01」要算进 TK 号段（不能让新号撞 TK01）', () => {
  // config/user.json 里 TikTok 的 name 是纯序号（定时任务靠它点名），不是 TK01 这种写法
  const out = allocateAccountEnvs([{ username: 'n1' }], {}, ['01', '02', '03'], { prefix: 'TK' });
  assert.equal(out[0].env, 'TK04');
});

// ── 2026-12-03 复审 G 加：认领必须按平台过滤，否则导入 Ins 文件会覆盖 TikTok 的凭据 ──

test('平台隔离：导入 Instagram 不会「认回」同名的 TikTok 环境', () => {
  const state = {
    TK01: { username: 'same_name', email: 'x@y.com' },
    INS01: { username: 'ins_user', email: 'i@y.com', platform: 'instagram' },
  };
  // 不传 platform = 老行为，仍认回 TK01（命令行批量登录走这条路，要留着）
  assert.equal(allocateAccountEnvs([{ username: 'same_name' }], state)[0].env, 'TK01');
  // 传 instagram：TK01 属于 TikTok，不能碰，新号拿 INS02
  const ins = allocateAccountEnvs([{ username: 'same_name' }], state, [], { prefix: 'INS', platform: 'instagram' });
  assert.equal(ins[0].env, 'INS02');
  // 同平台照旧认回原环境
  const back = allocateAccountEnvs([{ username: 'ins_user' }], state, [], { prefix: 'INS', platform: 'instagram' });
  assert.equal(back[0].env, 'INS01');
});

test('平台隔离：邮箱撞车也不能跨平台认领', () => {
  const state = { TK05: { username: 'tkuser', email: 'shared@x.com' } };
  const out = allocateAccountEnvs([{ username: 'ig_new', email: 'shared@x.com' }], state, [], { prefix: 'INS', platform: 'instagram' });
  assert.equal(out[0].env, 'INS01', 'TK05 的邮箱不该把 Ins 号认到 TikTok 号段');
});

test('平台隔离：老记录没有 platform 字段时按环境名前缀判断', () => {
  const state = { TK07: { username: 'legacy_tk' } };
  const out = allocateAccountEnvs([{ username: 'legacy_tk' }], state, [], { prefix: 'INS', platform: 'instagram' });
  assert.equal(out[0].env, 'INS01');
  const same = allocateAccountEnvs([{ username: 'legacy_tk' }], state, [], { prefix: 'TK', platform: 'tiktok' });
  assert.equal(same[0].env, 'TK07');
});