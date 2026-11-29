import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import {
  parseNodeInput,
  updateNode,
  removeNode,
  applyUpdateNode,
  applyDeleteNode,
} from '../../src/proxy/node-edit.js';
import {
  saveNodes,
  saveAssign,
  readNodes,
  readAssign,
  nodesFile,
  assignFile,
  backupDir,
} from '../../src/proxy/engine.js';

// 一份带 index 的清单（= 落盘后的形状）
const nodes4 = () =>
  ['1.1.1.1', '2.2.2.2', '3.3.3.3', '4.4.4.4'].map((h, i) => ({
    index: i,
    protocol: 'socks5',
    host: h,
    port: 1080 + i,
    user: 'u',
    pass: 'p',
    raw: `${h}:${1080 + i}:u:p`,
  }));

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xnowpost-sk5-edit-'));
  t.after(() => {
    try {
      fs.removeSync(dir);
    } catch (_) {
      /* 忽略 */
    }
  });
  return dir;
}

test('删除中间一条：后面所有节点 index 各减 1（保持连续）', () => {
  const r = removeNode(nodes4(), [], 1);
  assert.equal(r.ok, true);
  assert.deepEqual(r.nodes.map((n) => n.host), ['1.1.1.1', '3.3.3.3', '4.4.4.4']);
  assert.deepEqual(r.nodes.map((n) => n.index), [0, 1, 2]);
  assert.equal(r.removed.host, '2.2.2.2');
  assert.equal(r.shifted, 0); // 没有台账条目，谈不上前移
});

test('删除最后一条：前面节点 index 不动，也不需要对台账做任何事', () => {
  const r = removeNode(nodes4(), [], 3);
  assert.equal(r.ok, true);
  assert.equal(r.nodes.length, 3);
  assert.deepEqual(r.nodes.map((n) => n.index), [0, 1, 2]);
  assert.equal(r.shifted, 0);
});

test('删除被占用的节点：拒绝，并明确说第几条被谁用了', () => {
  const nodes = nodes4();
  const slots = [{ env: 'INS01', port: 1080, nodeIndex: 1 }];
  const r = removeNode(nodes, slots, 1);
  assert.equal(r.ok, false);
  assert.equal(r.code, 'in-use');
  assert.deepEqual(r.envs, ['INS01']);
  assert.equal(r.message, '第 2 条已被 INS01 使用，先到「分到环境」里解绑再删');
  // 纯函数不许偷偷产出新数据，更不许改入参
  assert.equal(r.nodes, undefined);
  assert.equal(r.slots, undefined);
  assert.equal(nodes[1].host, '2.2.2.2');
});

test('台账里 nodeIndex 大于被删原 index 的同步减 1，小于的不动', () => {
  const slots = [
    { env: 'INS01', port: 1080, nodeIndex: 0 },
    { env: 'INS02', port: 1081, nodeIndex: 3 },
  ];
  const r = removeNode(nodes4(), slots, 1);
  assert.equal(r.ok, true);
  assert.deepEqual(r.slots, [
    { env: 'INS01', port: 1080, nodeIndex: 0 },
    { env: 'INS02', port: 1081, nodeIndex: 2 },
  ]);
  assert.equal(r.shifted, 1);
  assert.notEqual(r.slots, slots); // 返回新数组，别原地改
  assert.equal(slots[1].nodeIndex, 3);
});

test('删除到最后一条：清单空、台账空，不炸', () => {
  const one = [{ index: 0, host: '1.1.1.1', port: 1080, user: '', pass: '' }];
  const r = removeNode(one, [], 0);
  assert.equal(r.ok, true);
  assert.deepEqual(r.nodes, []);
  assert.deepEqual(r.slots, []);
});

test('编辑保持 index 不变，其它节点一个字都不动', () => {
  const r = updateNode(nodes4(), 1, { host: '9.9.9.9', port: '2080', user: 'new', pass: 'np' });
  assert.equal(r.ok, true);
  assert.deepEqual(r.nodes.map((n) => n.index), [0, 1, 2, 3]);
  assert.deepEqual(r.nodes.map((n) => n.host), ['1.1.1.1', '9.9.9.9', '3.3.3.3', '4.4.4.4']);
  assert.equal(r.nodes[1].index, 1);
  assert.equal(r.nodes[1].port, 2080);
  assert.equal(r.nodes[1].user, 'new');
  assert.equal(r.nodes[1].pass, 'np');
  assert.equal(r.passKept, false);
  assert.equal(r.nodes[0].host, '1.1.1.1');
  assert.equal(r.nodes[2].port, 1082);
});

test('编辑：密码框留空 = 沿用原密码；账号留空 = 免认证并把密码清掉', () => {
  const keep = updateNode(nodes4(), 1, { host: '2.2.2.2', port: 1081, user: 'u' });
  assert.equal(keep.ok, true);
  assert.equal(keep.nodes[1].pass, 'p');
  assert.equal(keep.passKept, true);

  const noAuth = updateNode(nodes4(), 1, { host: '2.2.2.2', port: 1081, user: '' });
  assert.equal(noAuth.ok, true);
  assert.equal(noAuth.nodes[1].user, '');
  assert.equal(noAuth.nodes[1].pass, '');
  assert.equal(noAuth.passKept, false);
});

test('非法端口一律被拒（0 / 65536 / 小数 / 负数 / 科学计数 / 空）', () => {
  for (const bad of [0, 65536, 1.5, -1, 'abc', '', '1080.0', '1e3', '0x10', '  ']) {
    const r = updateNode(nodes4(), 0, { host: '1.1.1.1', port: bad });
    assert.equal(r.ok, false, `端口 ${JSON.stringify(bad)} 应该被拒`);
    assert.match(r.message, /端口/);
  }
  assert.equal(parseNodeInput({ host: '1.1.1.1', port: '65535' }).ok, true);
  assert.equal(parseNodeInput({ host: '1.1.1.1', port: '1' }).ok, true);
});

test('地址为空 / 带 socks5:// 前缀 / 带空格都被拒', () => {
  assert.equal(parseNodeInput({ host: '  ', port: 1080 }).ok, false);
  assert.equal(parseNodeInput({ host: 'socks5://1.1.1.1', port: 1080 }).ok, false);
  assert.equal(parseNodeInput({ host: '1.1.1.1 2', port: 1080 }).ok, false);
  assert.equal(parseNodeInput({ host: 'proxy.example.com', port: 1080 }).ok, true);
});

test('越界 index 的编辑 / 删除都被拒，不误伤别的条目', () => {
  assert.equal(updateNode(nodes4(), 9, { host: '1.1.1.1', port: 1080 }).ok, false);
  assert.equal(updateNode(nodes4(), -1, { host: '1.1.1.1', port: 1080 }).ok, false);
  const r = removeNode(nodes4(), [], 9);
  assert.equal(r.ok, false);
  assert.equal(r.code, 'missing');
});

test('磁盘：删除被占用的条目被拒，清单与台账一个字节都没变', (t) => {
  const dir = tempDir(t);
  saveNodes(dir, { nodes: nodes4(), raw: 'raw-before' });
  saveAssign(dir, { slots: [{ env: 'INS01', port: 1080, nodeIndex: 1 }] });
  const beforeNodes = fs.readFileSync(nodesFile(dir));
  const beforeAssign = fs.readFileSync(assignFile(dir));

  const r = applyDeleteNode({ dataDir: dir, index: 1 });

  assert.equal(r.ok, false);
  assert.equal(r.code, 'in-use');
  assert.deepEqual(fs.readFileSync(nodesFile(dir)), beforeNodes);
  assert.deepEqual(fs.readFileSync(assignFile(dir)), beforeAssign);
  // 被拒时连备份目录都不该出现（说明没有任何写盘动作）
  assert.equal(fs.existsSync(backupDir(dir)), false);
});

test('磁盘：删除成功后清单与台账一起更新，台账 nodeIndex 同步前移', (t) => {
  const dir = tempDir(t);
  saveNodes(dir, { nodes: nodes4(), raw: 'raw-before' });
  saveAssign(dir, {
    slots: [
      { env: 'INS01', port: 1080, nodeIndex: 0 },
      { env: 'INS02', port: 1082, nodeIndex: 2 },
    ],
  });

  const r = applyDeleteNode({ dataDir: dir, index: 1 });
  assert.equal(r.ok, true);

  const afterNodes = readNodes(dir).nodes;
  assert.deepEqual(afterNodes.map((n) => n.host), ['1.1.1.1', '3.3.3.3', '4.4.4.4']);
  assert.deepEqual(afterNodes.map((n) => n.index), [0, 1, 2]);

  const afterSlots = readAssign(dir).slots;
  assert.deepEqual(afterSlots, [
    { env: 'INS01', port: 1080, nodeIndex: 0 },
    { env: 'INS02', port: 1082, nodeIndex: 1 },
  ]);
  // 别的节点（INS01）指的仍然是同一条出口
  assert.equal(afterNodes[afterSlots[0].nodeIndex].host, '1.1.1.1');
  assert.equal(afterNodes[afterSlots[1].nodeIndex].host, '3.3.3.3');
});

test('磁盘：编辑写盘后 index 不变，台账原样（不重映射）', (t) => {
  const dir = tempDir(t);
  saveNodes(dir, { nodes: nodes4(), raw: 'raw-before' });
  saveAssign(dir, { slots: [{ env: 'INS01', port: 1082, nodeIndex: 2 }] });

  const r = applyUpdateNode({
    dataDir: dir,
    index: 1,
    patch: { host: '9.9.9.9', port: 2080, user: 'u', pass: 'np' },
  });
  assert.equal(r.ok, true);

  const afterNodes = readNodes(dir).nodes;
  assert.equal(afterNodes.length, 4);
  assert.deepEqual(afterNodes.map((n) => n.index), [0, 1, 2, 3]);
  assert.equal(afterNodes[1].host, '9.9.9.9');
  assert.equal(afterNodes[1].port, 2080);
  assert.deepEqual(readAssign(dir).slots, [{ env: 'INS01', port: 1082, nodeIndex: 2 }]);
});
