import test from 'node:test';
import assert from 'node:assert/strict';
import { planAssignments, describeEnvProxy } from '../../src/proxy/assign.js';

const PORTS = Array.from({ length: 30 }, (_, i) => 1080 + i);
const profilesOf = (list) => list.map(([name, proxy]) => ({ name, proxy }));

test('N 条节点分给 N 个环境：一条一个端口、顺序对得上', () => {
  const envs = ['ENV001', 'ENV002', 'ENV003'];
  const r = planAssignments({ envs, profiles: profilesOf([['ENV001', ''], ['ENV002', ''], ['ENV003', '']]), nodeCount: 3, ports: PORTS });
  assert.equal(r.ok, true);
  assert.deepEqual(r.slots.map((s) => [s.env, s.nodeIndex]), [['ENV001', 0], ['ENV002', 1], ['ENV003', 2]]);
  assert.deepEqual(r.slots.map((s) => s.port), [1080, 1081, 1082]);
  assert.equal(new Set(r.slots.map((s) => s.port)).size, 3, '端口不许共用');
});

test('沿用环境现在用的本地端口（少改一处）', () => {
  const envs = ['ENV001', 'ENV002'];
  const r = planAssignments({
    envs,
    profiles: profilesOf([['ENV001', 'socks5://127.0.0.1:1090'], ['ENV002', '']]),
    nodeCount: 2,
    ports: PORTS,
  });
  assert.equal(r.ok, true);
  assert.equal(r.slots[0].port, 1090);
  assert.equal(r.slots[0].reused, true);
  assert.equal(r.slots[1].port, 1080, '没现成端口的取最小空号');
  assert.equal(r.slots[1].reused, false);
});

test('两个环境现在指向同一端口 → 后一个换空号，不共用', () => {
  const r = planAssignments({
    envs: ['ENV001', 'ENV002'],
    profiles: profilesOf([['ENV001', 'socks5://127.0.0.1:1080'], ['ENV002', 'socks5://127.0.0.1:1080']]),
    nodeCount: 2,
    ports: PORTS,
  });
  assert.equal(r.ok, true);
  assert.deepEqual(r.slots.map((s) => s.port), [1080, 1081]);
});

test('keep 里别的环境占着的端口不抢', () => {
  const r = planAssignments({
    envs: ['ENV003'],
    profiles: profilesOf([['ENV003', '']]),
    nodeCount: 5,
    ports: [1080, 1081],
    keep: [{ env: 'ENV001', port: 1080 }, { env: 'ENV002', port: 1081 }],
  });
  assert.equal(r.ok, false, '端口池被占满就该报错');
  assert.match(r.message, /端口池用满/);

  const r2 = planAssignments({
    envs: ['ENV003'],
    profiles: profilesOf([['ENV003', '']]),
    nodeCount: 5,
    ports: [1080, 1081, 1082],
    keep: [{ env: 'ENV001', port: 1080 }],
  });
  assert.equal(r2.ok, true);
  assert.equal(r2.slots[0].port, 1081);
});

test('环境比节点多：明确报错，不给半套分配', () => {
  const r = planAssignments({
    envs: ['A', 'B', 'C'],
    profiles: profilesOf([['A', ''], ['B', ''], ['C', '']]),
    nodeCount: 2,
    ports: PORTS,
  });
  assert.equal(r.ok, false);
  assert.equal(r.slots.length, 0);
  assert.match(r.message, /SK5 只有 2 条/);
  assert.match(r.message, /选中了 3 个环境/);
});

test('没有节点 / 没有环境 都返回 ok:false', () => {
  assert.equal(planAssignments({ envs: ['A'], nodeCount: 0, ports: PORTS }).ok, false);
  const none = planAssignments({ envs: [], nodeCount: 3, ports: PORTS });
  assert.equal(none.ok, false);
  assert.match(none.message, /没有选中/);
});

test('重复环境名去重，空白项丢掉', () => {
  const r = planAssignments({
    envs: ['A', ' A ', '', 'B'],
    profiles: profilesOf([['A', ''], ['B', '']]),
    nodeCount: 2,
    ports: PORTS,
  });
  assert.equal(r.ok, true);
  assert.deepEqual(r.slots.map((s) => s.env), ['A', 'B']);
});

test('端口池默认 1080–1109，空池报错不炸', () => {
  const r = planAssignments({ envs: ['A'], profiles: [], nodeCount: 1 });
  assert.equal(r.ok, true);
  assert.equal(r.slots[0].port, 1080);
  const empty = planAssignments({ envs: ['A'], profiles: [], nodeCount: 1, ports: [] });
  assert.equal(empty.ok, true, '空 ports 退回默认池');
});

test('describeEnvProxy：本地端口 / 其它地址 / 没配', () => {
  assert.equal(describeEnvProxy({ proxy: 'socks5://127.0.0.1:1085' }), '本地 1085');
  assert.equal(describeEnvProxy({ proxy: 'vless://abc@x:443' }), 'vless://abc@x:443');
  assert.equal(describeEnvProxy({}), '没配代理');
  assert.equal(describeEnvProxy(null), '没配代理');
});

test('明天再分配：已占用的节点不再复用，新环境自动拿闲置的', () => {
  // 昨天 15 条里的前 3 条已经分给 ENV001/002/003，今天给新环境 ENV004/005 分 → 拿 #3/#4
  const r = planAssignments({
    envs: ['ENV004', 'ENV005'],
    profiles: profilesOf([['ENV004', ''], ['ENV005', '']]),
    nodeCount: 20,
    ports: PORTS,
    usedNodeIndexes: [0, 1, 2],
  });
  assert.equal(r.ok, true);
  assert.deepEqual(r.slots.map((s) => s.nodeIndex), [3, 4]);
});

test('重排已绑定的环境：保留原节点，不换 IP', () => {
  const r = planAssignments({
    envs: ['ENV001', 'ENV002', 'ENV006'],
    profiles: profilesOf([['ENV001', ''], ['ENV002', ''], ['ENV006', '']]),
    nodeCount: 20,
    ports: PORTS,
    usedNodeIndexes: [5], // 别的环境占了 #5
    currentSlots: [
      { env: 'ENV001', nodeIndex: 0 },
      { env: 'ENV002', nodeIndex: 1 },
    ],
  });
  assert.equal(r.ok, true);
  // ENV001/002 保留 #0/#1，新环境 ENV006 拿 #2（跳过已占用的 #5？#2 空闲，直接拿 #2）
  assert.deepEqual(r.slots.map((s) => s.nodeIndex), [0, 1, 2]);
});

test('闲置不够：明确报错，不给复用节点', () => {
  // 只有 5 条，其中 4 条已占用，闲置 1 条，却要分 2 个新环境
  const r = planAssignments({
    envs: ['ENV004', 'ENV005'],
    profiles: profilesOf([['ENV004', ''], ['ENV005', '']]),
    nodeCount: 5,
    ports: PORTS,
    usedNodeIndexes: [0, 1, 2, 3],
  });
  assert.equal(r.ok, false);
  assert.match(r.message, /闲置 SK5 只有 1 条/);
});

test('usedNodeIndexes 未传：行为保持旧版（顺序 0..N）', () => {
  const r = planAssignments({
    envs: ['ENV001', 'ENV002', 'ENV003'],
    profiles: profilesOf([['ENV001', ''], ['ENV002', ''], ['ENV003', '']]),
    nodeCount: 3,
    ports: PORTS,
  });
  assert.equal(r.ok, true);
  assert.deepEqual(r.slots.map((s) => s.nodeIndex), [0, 1, 2]);
});

// 2026-11-28 真事：15 个环境占了 0..14，第 16 个号 YT01 从没分配过。
// 勾全部环境重新分配时 keep=[] → usedNodeIndexes=[]，旧 pickNode 从 0 号线性扫，
// YT01 排在前面就会把 INS08 的 0 号抢走（两个号都换 IP，用户只想给 YT01 补一条）。
test('全选重排：新环境不许抢旧环境正在用的节点', () => {
  const currentSlots = [];
  for (let i = 0; i < 15; i += 1) currentSlots.push({ env: `ENV${String(i).padStart(3, '0')}`, port: 1080 + i, nodeIndex: i });
  const r = planAssignments({
    envs: ['YT01', ...currentSlots.map((s) => s.env)], // 新环境故意排第一
    profiles: profilesOf([['YT01', 'socks5://127.0.0.1:1104']]),
    nodeCount: 16,
    ports: PORTS,
    keep: [],
    usedNodeIndexes: [],
    currentSlots,
  });
  assert.equal(r.ok, true);
  const byEnv = new Map(r.slots.map((s) => [s.env, s.nodeIndex]));
  assert.equal(byEnv.get('YT01'), 15, '新环境只能拿从没被用过的 15 号');
  for (let i = 0; i < 15; i += 1) {
    assert.equal(byEnv.get(`ENV${String(i).padStart(3, '0')}`), i, `ENV00${i} 必须留在原节点`);
  }
});

/* ── 2026-12-12 老板：「账号和环境没问题，是 SK5 不通」→ 要能换掉死了的节点 ── */

test('force 换出口：currentSlots 传空就从闲置里重挑，不再保留旧节点（死节点换掉）', () => {
  const keep = [{ env: 'TK01', port: 1081, nodeIndex: 0 }];
  // 默认：已分配过的环境保留原节点（IP 不漂移）
  const keepOld = planAssignments({
    envs: ['TK27'],
    nodeCount: 5,
    keep,
    usedNodeIndexes: [0],
    currentSlots: [{ env: 'TK27', nodeIndex: 2 }],
  });
  assert.equal(keepOld.ok, true);
  assert.equal(keepOld.slots[0].nodeIndex, 2, '默认应保留旧节点 2');
  // force（forceSwap 勾上 = 传空 currentSlots）：换到闲置的 1 号
  const swapped = planAssignments({
    envs: ['TK27'],
    nodeCount: 5,
    keep,
    usedNodeIndexes: [0],
    currentSlots: [],
  });
  assert.equal(swapped.ok, true);
  assert.equal(swapped.slots[0].nodeIndex, 1, 'force 后应换到闲置节点 1');
  assert.notEqual(swapped.slots[0].port, 1081, '端口不能和人家撞');
});

test('force 换出口必须排除刚退回来的老节点：不许又扫回同一条死节点', () => {
  // 老板实况：54 条清单、34 条台账（0–30 + 33 被占），TK27=#31、TK28=#32 两条死节点
  const keep = [...Array.from({ length: 31 }, (_, i) => ({ env: `E${i}`, nodeIndex: i })), { env: 'TK22', nodeIndex: 33 }];
  const used = keep.map((s) => s.nodeIndex);
  const r = planAssignments({
    envs: ['TK27', 'TK28'],
    nodeCount: 54,
    keep,
    usedNodeIndexes: used,
    currentSlots: [],
    excludeNodeIndexes: [31, 32],
  });
  assert.equal(r.ok, true);
  assert.deepEqual(r.slots.map((s) => s.nodeIndex), [34, 35], '应换到 34/35 两条闲置，不是回到 31/32');
});

test('不传 exclude 时仍会挑到空出来的最小号（证明上面那条测试测的是 exclude 的作用）', () => {
  const keep = Array.from({ length: 31 }, (_, i) => ({ env: `E${i}`, nodeIndex: i }));
  const used = keep.map((s) => s.nodeIndex);
  const r = planAssignments({ envs: ['TK27'], nodeCount: 54, keep, usedNodeIndexes: used, currentSlots: [] });
  assert.equal(r.slots[0].nodeIndex, 31, '没有 exclude 就会扫回 31 —— 这就是「换 SK5 失败」的根因');
});
