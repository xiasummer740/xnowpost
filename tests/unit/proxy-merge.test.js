import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeNodes, nodeKey } from '../../src/proxy/engine.js';

const N = (host, port, user = '', pass = '') => ({ host, port, user, pass, raw: `${host}:${port}` });

test('追加一条到已有 14 条：不清空，追加到末尾', () => {
  const prev = Array.from({ length: 14 }, (_, i) => N(`1.2.3.${i + 1}`, 1080 + i, 'u', 'p'));
  const incoming = [N('9.9.9.9', 9999, 'u', 'p')];
  const r = mergeNodes(prev, incoming);
  assert.equal(r.nodes.length, 15);
  assert.equal(r.added, 1);
  assert.equal(r.skipped, 0);
  // 原来的 14 条 index 不变（台账靠 index 定位，不能漂移）
  assert.equal(r.nodes[0].host, '1.2.3.1');
  assert.equal(r.nodes[13].host, '1.2.3.14');
  assert.equal(r.nodes[13].index, 13);
  assert.equal(r.nodes[14].host, '9.9.9.9');
  assert.equal(r.nodes[14].index, 14);
});

test('粘一条已存在的：跳过，不重复、不动 index', () => {
  const prev = [N('1.1.1.1', 1080, 'u', 'p'), N('2.2.2.2', 1080, 'u', 'p')];
  const incoming = [N('1.1.1.1', 1080, 'u', 'p')];
  const r = mergeNodes(prev, incoming);
  assert.equal(r.nodes.length, 2);
  assert.equal(r.added, 0);
  assert.equal(r.skipped, 1);
});

test('同地址不同账号 = 不同出口，同账号才去重', () => {
  assert.notEqual(nodeKey(N('1.1.1.1', 1080, 'a')), nodeKey(N('1.1.1.1', 1080, 'b')));
  assert.equal(nodeKey(N('1.1.1.1', 1080, 'A')), nodeKey(N('1.1.1.1', 1080, 'a')));
  assert.notEqual(nodeKey(N('1.1.1.1', 1080)), nodeKey(N('1.1.1.1', 1081)));
});

test('批量追加：新旧都有重复，只新增没见过的', () => {
  const prev = [N('1.1.1.1', 1080, 'u'), N('2.2.2.2', 1080, 'u')];
  const incoming = [
    N('1.1.1.1', 1080, 'u'), // 重复
    N('3.3.3.3', 1080, 'u'), // 新
    N('4.4.4.4', 1080, 'u'), // 新
    N('2.2.2.2', 1080, 'u'), // 重复
  ];
  const r = mergeNodes(prev, incoming);
  assert.equal(r.nodes.length, 4);
  assert.equal(r.added, 2);
  assert.equal(r.skipped, 2);
  assert.deepEqual(r.nodes.slice(2).map((n) => n.host), ['3.3.3.3', '4.4.4.4']);
});

test('空 prev / 空 incoming 都不炸', () => {
  assert.deepEqual(mergeNodes([], []).nodes, []);
  const r = mergeNodes([], [N('1.1.1.1', 1080)]);
  assert.equal(r.nodes.length, 1);
  assert.equal(r.added, 1);
});

/**
 * 到期日必须跟着节点走（2026-11-29）
 *
 * 真实缺陷：mergeNodes 只挑 host/port/user/pass/raw 五个字段重建节点，
 * 「粘一条新节点」= 整份清单重写 → 之前逐条设好的到期日全被抹掉，
 * 台账回到「未设置到期日」，续费提醒跟着失效。
 */
test('合并时保留原有节点的到期日', () => {
  const prev = [
    { ...N('1.1.1.1', 1080, 'u', 'p'), expiresAt: '2026-12-10' },
    { ...N('2.2.2.2', 1080, 'u', 'p'), expiresAt: '' },
  ];
  const r = mergeNodes(prev, [N('3.3.3.3', 1080, 'u', 'p')]);
  assert.equal(r.nodes[0].expiresAt, '2026-12-10');
  assert.equal(r.nodes[1].expiresAt, '');
  assert.equal(r.nodes[2].expiresAt, '');
  // index 不能因为多了个字段而漂移（台账靠 index 定位）
  assert.equal(r.nodes[0].index, 0);
  assert.equal(r.nodes[2].index, 2);
});

test('新粘进来的节点自带到期日也要带上', () => {
  const r = mergeNodes([], [{ ...N('9.9.9.9', 1080, 'u', 'p'), expiresAt: '2027-01-05' }]);
  assert.equal(r.nodes[0].expiresAt, '2027-01-05');
});

test('到期日格式统一成 YYYY-MM-DD（与 node-edit 写回口径一致）', () => {
  const r = mergeNodes([], [{ ...N('9.9.9.9', 1080), expiresAt: '2027/1/5' }]);
  assert.equal(r.nodes[0].expiresAt, '2027-01-05');
});

test('重复节点被跳过时，不会用新值覆盖原到期日', () => {
  const prev = [{ ...N('1.1.1.1', 1080, 'u', 'p'), expiresAt: '2026-12-10' }];
  const r = mergeNodes(prev, [{ ...N('1.1.1.1', 1080, 'u', 'p'), expiresAt: '2030-01-01' }]);
  assert.equal(r.skipped, 1);
  assert.equal(r.nodes[0].expiresAt, '2026-12-10');
});

/**
 * 粘贴区「这批到期日」（2026-12-12 老板要求）
 *
 * 老板加新节点时要能顺手把到期日定下来，不用加完再回清单逐条设。
 * 规矩：只落在本次新加的节点上，已有节点的到期日一个字不动。
 */
test('给这批新加的节点统一设到期日，老节点不动', () => {
  const prev = [
    { ...N('1.1.1.1', 1080, 'u', 'p'), expiresAt: '2026-12-10' },
    { ...N('2.2.2.2', 1080, 'u', 'p'), expiresAt: '' },
  ];
  const r = mergeNodes(prev, [N('3.3.3.3', 1080, 'u', 'p'), N('4.4.4.4', 1080, 'u', 'p')], {
    expiresAt: '2027-03-15',
  });
  assert.equal(r.added, 2);
  assert.equal(r.nodes[0].expiresAt, '2026-12-10');
  assert.equal(r.nodes[1].expiresAt, '');
  assert.equal(r.nodes[2].expiresAt, '2027-03-15');
  assert.equal(r.nodes[3].expiresAt, '2027-03-15');
});

test('节点自己带到期日时，以它自己的为准，不被「这批到期日」覆盖；格式也照旧归一', () => {
  const r = mergeNodes([], [
    { ...N('9.9.9.9', 1080, 'u', 'p'), expiresAt: '2027/1/5' },
    N('8.8.8.8', 1080, 'u', 'p'),
  ], { expiresAt: '2027-06-30' });
  assert.equal(r.nodes[0].expiresAt, '2027-01-05');
  assert.equal(r.nodes[1].expiresAt, '2027-06-30');
});

test('不传这批到期日时，新节点照旧是空（老行为不变）', () => {
  const r = mergeNodes([], [N('7.7.7.7', 1080)]);
  assert.equal(r.nodes[0].expiresAt, '');
});

test('这批到期日写了看不懂的写法时，不报错、不写脏值（主进程会先拦，兜底这里也不能存怪字符串）', () => {
  const r = mergeNodes([{ ...N('1.1.1.1', 1080, 'u', 'p'), expiresAt: '2026-12-10' }], [N('2.2.2.2', 1080)], {
    expiresAt: '明年三月',
  });
  assert.equal(r.nodes[1].expiresAt, '');
  assert.equal(r.nodes[0].expiresAt, '2026-12-10');
});
