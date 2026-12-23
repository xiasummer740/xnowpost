import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import { purgeNodes, applyPurgeNodes } from '../../src/proxy/node-edit.js';
import { saveNodes, saveAssign, readNodes, readAssign } from '../../src/proxy/engine.js';

// 落盘后的形状：host 递增好认，index 就是位置
const nodes6 = () =>
  ['1.1.1.1', '2.2.2.2', '3.3.3.3', '4.4.4.4', '5.5.5.5', '6.6.6.6'].map((h, i) => ({
    index: i,
    protocol: 'socks5',
    host: h,
    port: 1080 + i,
    user: 'u',
    pass: 'p',
    raw: `${h}:${1080 + i}:u:p`,
  }));

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xnowpost-sk5-purge-'));
  t.after(() => {
    try {
      fs.removeSync(dir);
    } catch (_) {
      /* 忽略 */
    }
  });
  return dir;
}

test('删掉两条不通的：剩下的 index 从 0 连续重排，被删的那两条不在清单里', () => {
  const r = purgeNodes(nodes6(), [], [1, 4]);
  assert.equal(r.ok, true);
  assert.deepEqual(r.nodes.map((n) => n.host), ['1.1.1.1', '3.3.3.3', '4.4.4.4', '6.6.6.6']);
  assert.deepEqual(r.nodes.map((n) => n.index), [0, 1, 2, 3]);
  assert.equal(r.removed, 2);
  assert.equal(r.kept, 4);
});

test('被删节点占着的环境解绑，其他环境按新下标重排、仍指向原来那条节点', () => {
  const slots = [
    { env: 'TK01', port: 21001, nodeIndex: 0 }, // 1.1.1.1 通，留着
    { env: 'TK27', port: 21027, nodeIndex: 1 }, // 2.2.2.2 死，解绑
    { env: 'TK28', port: 21028, nodeIndex: 4 }, // 5.5.5.5 死，解绑
    { env: 'TK30', port: 21030, nodeIndex: 5 }, // 6.6.6.6 通，下标 5 → 3
  ];
  const r = purgeNodes(nodes6(), slots, [1, 4]);
  assert.equal(r.ok, true);
  assert.deepEqual(r.unbound, ['TK27', 'TK28']);
  assert.equal(r.slots.length, 2);
  // 关键：env 名字不变，nodeIndex 跟着自己那条节点走
  assert.deepEqual(
    r.slots.map((s) => [s.env, s.nodeIndex]),
    [['TK01', 0], ['TK30', 3]],
  );
  assert.equal(r.nodes[r.slots[1].nodeIndex].host, '6.6.6.6');
  assert.equal(r.slots[1].port, 21030); // 端口是运行期参数，一个字节都不动
});

test('同一个环境被删节点占着也不会报错，就当解绑（清单删完它自然没得挂）', () => {
  const r = purgeNodes(nodes6(), [{ env: 'TK09', port: 21009, nodeIndex: 2 }], [2]);
  assert.equal(r.ok, true);
  assert.deepEqual(r.unbound, ['TK09']);
  assert.deepEqual(r.slots, []);
});

test('越界 / 非整数 / 负数 index 一律忽略，不误删别的条', () => {
  const r = purgeNodes(nodes6(), [], [-1, 0.5, 'x', 99, null, 2]);
  assert.equal(r.ok, true);
  assert.equal(r.removed, 1);
  assert.deepEqual(r.nodes.map((n) => n.host), ['1.1.1.1', '2.2.2.2', '4.4.4.4', '5.5.5.5', '6.6.6.6']);
});

test('一条都没指定 → 拒绝，什么都不动', () => {
  const r = purgeNodes(nodes6(), [], []);
  assert.equal(r.ok, false);
  assert.equal(r.code, 'nothing');
  assert.equal(purgeNodes(nodes6(), [], null).ok, false);
});

test('要删的是全部 → 也算可行（清单清空、台账清空、占用环境全解绑）', () => {
  const r = purgeNodes(nodes6(), [{ env: 'TK01', port: 21001, nodeIndex: 0 }], [0, 1, 2, 3, 4, 5]);
  assert.equal(r.ok, true);
  assert.deepEqual(r.nodes, []);
  assert.deepEqual(r.slots, []);
  assert.deepEqual(r.unbound, ['TK01']);
  assert.equal(r.removed, 6);
  assert.equal(r.kept, 0);
});

test('空清单 → 拒绝（不是崩）', () => {
  const r = purgeNodes([], [], [0]);
  assert.equal(r.ok, false);
  assert.equal(r.code, 'empty');
});

test('写盘：清单与台账一起落，读回来和算出来的一模一样', (t) => {
  const dir = tempDir(t);
  saveNodes(dir, { nodes: nodes6(), raw: '' });
  saveAssign(dir, { slots: [{ env: 'TK27', port: 21027, nodeIndex: 1 }, { env: 'TK30', port: 21030, nodeIndex: 5 }] });

  const r = applyPurgeNodes({ dataDir: dir, indexes: [1] });
  assert.equal(r.ok, true);
  assert.equal(r.removed, 1);

  const afterNodes = readNodes(dir).nodes;
  const afterSlots = readAssign(dir).slots;
  assert.equal(afterNodes.length, 5);
  assert.deepEqual(afterNodes.map((n) => n.index), [0, 1, 2, 3, 4]);
  assert.deepEqual(afterSlots.map((s) => [s.env, s.nodeIndex]), [['TK30', 4]]);
  assert.equal(afterNodes[4].host, '6.6.6.6');
});

test('全删写盘：磁盘上清单与台账都清空，读回不报错', (t) => {
  const dir = tempDir(t);
  saveNodes(dir, { nodes: nodes6(), raw: '' });
  saveAssign(dir, { slots: [{ env: 'TK01', port: 21001, nodeIndex: 0 }] });

  const r = applyPurgeNodes({ dataDir: dir, indexes: [0, 1, 2, 3, 4, 5] });
  assert.equal(r.ok, true);
  assert.equal(r.kept, 0);
  assert.deepEqual(readNodes(dir).nodes, []);
  assert.deepEqual(readAssign(dir).slots, []);
});
