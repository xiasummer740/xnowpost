/**
 * 账号台账写入守卫的单测（`src/account-ledger.js`）。
 *
 * 为什么必须锁这些用例：同一个「两个环境写成同名」的事故在 2026-10-24 / 12-09 / 12-13
 * 各复发一次，每次都是「先修数据、没人守写入点」。这组用例就是那道守门线。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normUsername,
  platformOfEnv,
  findUsernameOwners,
  findUsernameConflicts,
  findEmailConflicts,
  guardUsernameWrite,
  applyUsernameWrite,
} from '../../src/account-ledger.js';

const LEDGER = {
  TK01: { username: 'demo_handle_a', email: 'demo_handle_a@example.invalid' },
  TK13: { username: 'demo_handle_b', email: 'demo_handle_b@example.invalid' },
  TK04: { username: 'demo_handle_c', email: 'demo_handle_c@example.invalid' },
  INS01: { username: 'demo_handle_a', email: 'same-name-on-other-platform@x.com', platform: 'instagram' },
};

test('normUsername：去空白、去前导 @、转小写', () => {
  assert.equal(normUsername('  @@demo_legacy_handle '), 'demo_legacy_handle');
  assert.equal(normUsername(null), '');
  assert.equal(normUsername('@a'), 'a');
});

test('platformOfEnv：纯数字和 TK 前缀都算 tiktok，INS 算 instagram', () => {
  assert.equal(platformOfEnv('TK01'), 'tiktok');
  assert.equal(platformOfEnv('01'), 'tiktok');
  assert.equal(platformOfEnv('INS01'), 'instagram');
  assert.equal(platformOfEnv('TK01', { platform: 'youtube' }), 'youtube');
});

test('findUsernameConflicts：同平台同名才算冲突，跨平台不算', () => {
  assert.deepEqual(findUsernameConflicts(LEDGER, { platform: 'tiktok' }), []);
  const dirty = { ...LEDGER, TK14: { username: '@demo_handle_a', email: 'x@y.com' } };
  const c = findUsernameConflicts(dirty, { platform: 'tiktok' });
  assert.equal(c.length, 1);
  assert.equal(c[0].username, 'demo_handle_a');
  assert.deepEqual(c[0].envs, ['TK01', 'TK14']);
});

test('findEmailConflicts：同一邮箱占两个环境 = 同一个号', () => {
  const dirty = { TK01: { email: 'a@b.com' }, TK02: { email: 'A@B.com' } };
  const c = findEmailConflicts(dirty, { platform: 'tiktok' });
  assert.equal(c.length, 1);
  assert.deepEqual(c[0].envs, ['TK01', 'TK02']);
});

test('guardUsernameWrite：名字已被别的环境占用 → 拒绝（dup）', () => {
  const g = guardUsernameWrite(LEDGER, 'TK13', 'demo_handle_a');
  assert.equal(g.write, false);
  assert.equal(g.reason, 'dup');
  assert.deepEqual(g.conflictWith, ['TK01']);
});

test('判重按平台隔离：TikTok 里叫 X 的号，不会把 Instagram 里同名的号算成冲突', () => {
  // LEDGER 里 INS01 也用了 demo_handle_a 这串字，但那是 Instagram 的号
  assert.deepEqual(findUsernameOwners(LEDGER, { platform: 'tiktok' }).get('demo_handle_a'), ['TK01']);
  assert.deepEqual(findUsernameOwners(LEDGER, { platform: 'instagram' }).get('demo_handle_a'), ['INS01']);
  // 往 Instagram 环境写一个只在 TikTok 出现过的名字：放行（TK04 占用不影响 INS02）
  const g = guardUsernameWrite(LEDGER, 'INS02', 'demo_handle_c', { platform: 'instagram' });
  assert.equal(g.write, true, 'TK 平台的重名不该拦住 Instagram 的新环境');
});

test('guardUsernameWrite：值没变返回 same，不写盘', () => {
  const g = guardUsernameWrite(LEDGER, 'TK01', '@demo_handle_a');
  assert.equal(g.write, false);
  assert.equal(g.reason, 'same');
});

test('guardUsernameWrite：默认不覆盖已有真名，force 才改', () => {
  const no = guardUsernameWrite(LEDGER, 'TK13', 'newhandle', { source: 'config' });
  assert.equal(no.write, false);
  assert.equal(no.reason, 'would-overwrite');
  assert.equal(no.previous, 'demo_handle_b');
  const yes = guardUsernameWrite(LEDGER, 'TK13', 'newhandle', { source: 'page', force: true });
  assert.equal(yes.write, true);
  assert.equal(yes.username, 'newhandle');
});

test('guardUsernameWrite：空名字一律不写', () => {
  for (const v of ['', '   ', '@', null, undefined]) {
    const g = guardUsernameWrite(LEDGER, 'TK17', v);
    assert.equal(g.write, false);
    assert.equal(g.reason, 'empty');
  }
});

test('applyUsernameWrite：写入成功且改名留痕，原台账不被改动', () => {
  const { ledger, result } = applyUsernameWrite(LEDGER, 'TK13', 'demo_handle_b_new', { source: 'page', force: true });
  assert.equal(result.write, true);
  assert.equal(ledger.TK13.username, 'demo_handle_b_new');
  assert.equal(ledger.TK13.usernameHistory.length, 1);
  assert.equal(ledger.TK13.usernameHistory[0].from, 'demo_handle_b');
  assert.equal(LEDGER.TK13.username, 'demo_handle_b', '原对象必须原样不动');
});

test('applyUsernameWrite：被拒绝时台账引用原样返回', () => {
  const { ledger, result } = applyUsernameWrite(LEDGER, 'TK13', 'demo_handle_a');
  assert.equal(result.reason, 'dup');
  assert.equal(ledger.TK13.username, 'demo_handle_b');
});

test('回归：2026-12-13 的三组重名能被一次判出来', () => {
  const dirty = {
    TK01: { username: 'demo_handle_a', email: 'demo_handle_a@example.invalid' },
    TK13: { username: 'demo_handle_a', email: 'demo_handle_b@example.invalid' },
    TK03: { username: 'demo_handle_d', email: 'demo_handle_d@example.invalid' },
    TK14: { username: 'demo_handle_d', email: 'demo_handle_e@example.invalid' },
    TK04: { username: 'demo_handle_c', email: 'demo_handle_c@example.invalid' },
    TK12: { username: 'demo_handle_c', email: 'demo_handle_f@example.invalid' },
  };
  const c = findUsernameConflicts(dirty, { platform: 'tiktok' });
  assert.equal(c.length, 3);
  assert.deepEqual(c.map((x) => x.envs).sort(), [
    ['TK01', 'TK13'],
    ['TK03', 'TK14'],
    ['TK04', 'TK12'],
  ]);
  // 真名修回去之后必须一条不剩
  const fixed = JSON.parse(JSON.stringify(dirty));
  fixed.TK13.username = 'demo_handle_b';
  fixed.TK14.username = 'demo_handle_e';
  fixed.TK12.username = 'demo_handle_f';
  assert.deepEqual(findUsernameConflicts(fixed, { platform: 'tiktok' }), []);
});

test('守门线：force:true 也拦不住「名字已被另一个环境占用」', () => {
  // 2026-12-13 复审第 2 条：tk-login-batch 的 writeState 恒传 force:true，
  // 这条 dup 判定是唯一拦截线 —— 一旦有人把 dup 检查挪到 force 之后，重名就会重现，必须被这条用例挡住。
  const g = guardUsernameWrite(LEDGER, 'TK13', 'demo_handle_a', { force: true, source: 'login' });
  assert.equal(g.write, false);
  assert.equal(g.reason, 'dup');
  assert.deepEqual(g.conflictWith, ['TK01']);
  // force 只能绕开「覆盖已有真名」，绕不开「撞别人的名字」
  const g2 = guardUsernameWrite(LEDGER, 'TK13', 'brandnew', { force: true, source: 'login' });
  assert.equal(g2.write, true);
});

test('applyUsernameWrite：被拒绝时返回的是新对象，不是调用方传进来的那个', () => {
  const { ledger } = applyUsernameWrite(LEDGER, 'TK13', 'demo_handle_a');
  assert.notEqual(ledger, LEDGER, '拒绝时也必须返回浅拷贝，避免调用方误改原台账');
  assert.equal(ledger.TK13.username, 'demo_handle_b');
});
