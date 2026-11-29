/**
 * 到期日判定的单测（2026-11-28）。
 *
 * 守的东西只有两类，但都是"错了会让用户错过续费"的：
 *   ① 日期解析不许猜：认不出的必须返回空串，不能静默变成别的日期；
 *   ② 剩余天数按**本地日历日**算，今天到期归最紧急一档。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs-extra';
import os from 'node:os';
import path from 'node:path';
import {
  EXPIRY_SOON_DAYS,
  normalizeExpiry,
  localDate,
  daysLeft,
  expiryState,
  summarizeExpiry,
} from '../../src/proxy/expiry.js';
import { applyUpdateNode, setExpiry, applySetExpiry } from '../../src/proxy/node-edit.js';
import { saveNodes, readNodes, status } from '../../src/proxy/engine.js';

test('normalizeExpiry：常见写法都能认', () => {
  assert.equal(normalizeExpiry('2026-12-10'), '2026-12-10');
  assert.equal(normalizeExpiry('2026/12/10'), '2026-12-10');
  assert.equal(normalizeExpiry('2026.12.10'), '2026-12-10');
  assert.equal(normalizeExpiry('20261210'), '2026-12-10');
  assert.equal(normalizeExpiry('2026-1-5'), '2026-01-05');
  assert.equal(normalizeExpiry('2026-12-10T08:30:00Z'), '2026-12-10');
  assert.equal(normalizeExpiry('  2026-12-10  '), '2026-12-10');
});

test('normalizeExpiry：清空/未设置一律空串', () => {
  assert.equal(normalizeExpiry(''), '');
  assert.equal(normalizeExpiry(null), '');
  assert.equal(normalizeExpiry(undefined), '');
});

test('normalizeExpiry：认不出就返回空串，绝不猜', () => {
  assert.equal(normalizeExpiry('明年这时候'), '');
  assert.equal(normalizeExpiry('2026-13-01'), '', '13 月不能静默变成次年 1 月');
  assert.equal(normalizeExpiry('2026-02-30'), '', '2 月 30 日不能被 Date 挪成 3 月 2 日');
  assert.equal(normalizeExpiry('abc'), '');
});

test('Date 对象 → 本地日期（不能用 UTC，否则会差一天）', () => {
  // 本地时间 2026-12-10 00:30，UTC 可能是 12-09，这里必须拿到 12-10
  const d = new Date(2026, 11, 10, 0, 30);
  assert.equal(normalizeExpiry(d), '2026-12-10');
  assert.equal(localDate(d), '2026-12-10');
});

test('daysLeft：今天 0、明天 1、昨天 -1', () => {
  const now = new Date(2026, 11, 10, 15, 0);
  assert.equal(daysLeft('2026-12-10', now), 0);
  assert.equal(daysLeft('2026-12-11', now), 1);
  assert.equal(daysLeft('2026-12-09', now), -1);
  assert.equal(daysLeft('', now), null);
});

test('daysLeft：跨月跨年按日历日算', () => {
  assert.equal(daysLeft('2027-01-01', new Date(2026, 11, 31, 23, 50)), 1);
  assert.equal(daysLeft('2027-01-01', new Date(2026, 11, 30, 0, 10)), 2);
});

test('expiryState：四档边界', () => {
  const now = new Date(2026, 11, 10, 12, 0);
  assert.equal(expiryState('', now).state, 'none');
  assert.equal(expiryState('2026-12-10', now).state, 'expired', '今天到期必须是最紧急档');
  assert.equal(expiryState('2026-12-10', now).text, '今天到期');
  assert.equal(expiryState('2026-12-09', now).state, 'expired');
  assert.match(expiryState('2026-12-09', now).text, /已过期 1 天/);
  assert.equal(expiryState('2026-12-11', now).state, 'soon');
  assert.equal(expiryState('2026-12-17', now).state, 'soon', `第 ${EXPIRY_SOON_DAYS} 天仍在提醒内`);
  assert.equal(expiryState('2026-12-18', now).state, 'ok');
});

test('summarizeExpiry：分组计数与「未设置」', () => {
  const now = new Date(2026, 11, 10, 12, 0);
  const nodes = [
    { index: 0, expiresAt: '2026-12-01' }, // 过期
    { index: 1, expiresAt: '2026-12-10' }, // 今天到期
    { index: 2, expiresAt: '2026-12-14' }, // 快到期
    { index: 3, expiresAt: '2027-03-01' }, // 正常
    { index: 4, expiresAt: '' }, // 未设置
    { index: 5 }, // 未设置（字段缺失）
  ];
  const s = summarizeExpiry(nodes, now);
  assert.equal(s.total, 6);
  assert.equal(s.expired.length, 2);
  assert.deepEqual(s.expired.map((x) => x.node.index), [0, 1]);
  assert.equal(s.soon.length, 1);
  assert.equal(s.unset, 2);
});

test('summarizeExpiry：空清单不炸', () => {
  const s = summarizeExpiry([], new Date());
  assert.equal(s.total, 0);
  assert.equal(s.expired.length, 0);
  assert.equal(summarizeExpiry(null, new Date()).total, 0);
});

// ── 落盘链路：这才是最容易翻车的地方 ──
// engine.saveNodes 是**白名单式重建**（只挑它列出的字段），漏一个字段就等于
// 「界面设了日期、保存成功、一刷新又变回未设置」，而日志里一切正常。

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'xnowpost-expiry-'));
}

test('saveNodes 必须保留 expiresAt（白名单漏字段会导致设置静默丢失）', () => {
  const dir = tmpDir();
  try {
    saveNodes(dir, {
      nodes: [
        { host: '1.2.3.4', port: 1080, user: '', pass: '', expiresAt: '2026-12-10' },
        { host: '5.6.7.8', port: 1081, user: 'u', pass: 'p' },
      ],
    });
    const after = readNodes(dir).nodes;
    assert.equal(after[0].expiresAt, '2026-12-10');
    assert.equal(after[1].expiresAt, '', '没设过的节点落盘成空串，不是 undefined');
  } finally {
    fs.removeSync(dir);
  }
});

test('applyUpdateNode：传日期就写入，传空串就清空', () => {
  const dir = tmpDir();
  try {
    saveNodes(dir, { nodes: [{ host: '1.2.3.4', port: 1080, user: '', pass: '' }] });

    const set = applyUpdateNode({
      dataDir: dir,
      index: 0,
      patch: { host: '1.2.3.4', port: 1080, user: '', expiresAt: '2026-12-31' },
    });
    assert.equal(set.ok, true, set.message);
    assert.equal(readNodes(dir).nodes[0].expiresAt, '2026-12-31');

    const cleared = applyUpdateNode({
      dataDir: dir,
      index: 0,
      patch: { host: '1.2.3.4', port: 1080, user: '', expiresAt: '' },
    });
    assert.equal(cleared.ok, true, cleared.message);
    assert.equal(readNodes(dir).nodes[0].expiresAt, '');
  } finally {
    fs.removeSync(dir);
  }
});

test('applyUpdateNode：不传 expiresAt 时沿用原值（改地址不该顺手清掉到期日）', () => {
  const dir = tmpDir();
  try {
    saveNodes(dir, { nodes: [{ host: '1.2.3.4', port: 1080, user: '', pass: '', expiresAt: '2027-01-15' }] });
    const r = applyUpdateNode({ dataDir: dir, index: 0, patch: { host: '9.9.9.9', port: 2080, user: '' } });
    assert.equal(r.ok, true, r.message);
    const n = readNodes(dir).nodes[0];
    assert.equal(n.host, '9.9.9.9');
    assert.equal(n.expiresAt, '2027-01-15');
  } finally {
    fs.removeSync(dir);
  }
});

test('applyUpdateNode：日期乱七八糟时拒绝保存，盘上一个字节都不动', () => {
  const dir = tmpDir();
  try {
    saveNodes(dir, { nodes: [{ host: '1.2.3.4', port: 1080, user: '', pass: '', expiresAt: '2026-12-01' }] });
    const r = applyUpdateNode({
      dataDir: dir,
      index: 0,
      patch: { host: '1.2.3.4', port: 1080, user: '', expiresAt: '2026-02-30' },
    });
    assert.equal(r.ok, false);
    assert.match(r.message, /到期日/);
    assert.equal(readNodes(dir).nodes[0].expiresAt, '2026-12-01', '拒绝时原值必须留着');
  } finally {
    fs.removeSync(dir);
  }
});

/**
 * 这条守的是「读回来也要带」——
 * 落盘对了但 status() 的字段清单没写，界面就永远显示"未设置"，
 * 而日志/提示都说保存成功（2026-11-28 实机踩到的就是这一层）。
 */
test('engine.status 的 sk5.nodes 必须带 expiresAt（界面读的就是它）', async () => {
  const dir = tmpDir();
  try {
    saveNodes(dir, {
      nodes: [
        { host: '1.2.3.4', port: 1080, user: '', pass: '', expiresAt: '2026-12-10' },
        { host: '5.6.7.8', port: 1081, user: 'u', pass: 'secret', expiresAt: '' },
      ],
    });
    const s = await status({ dataDir: dir, bin: 'xray.exe' });
    assert.equal(s.sk5.nodes.length, 2);
    assert.equal(s.sk5.nodes[0].expiresAt, '2026-12-10');
    assert.equal(s.sk5.nodes[1].expiresAt, '');
    // 密码依然不许出现在给界面的数据里
    assert.equal(s.sk5.nodes[1].pass, undefined);
    assert.equal(s.sk5.nodes[1].hasAuth, true);
  } finally {
    fs.removeSync(dir);
  }
});

// ── 批量设置到期日（十几个一起买的）──

test('setExpiry：只改选中的，其它字段与未选中的节点一个字节不动', () => {
  const nodes = [
    { index: 0, host: '1.1.1.1', port: 1080, user: 'a', pass: 'p1', raw: 'r1' },
    { index: 1, host: '2.2.2.2', port: 1081, user: 'b', pass: 'p2', raw: 'r2', expiresAt: '2026-01-01' },
    { index: 2, host: '3.3.3.3', port: 1082, user: '', pass: '', raw: 'r3' },
  ];
  const r = setExpiry(nodes, [0, 2], '2027-06-30');
  assert.equal(r.ok, true, r.message);
  assert.equal(r.changed, 2);
  assert.equal(r.expiresAt, '2027-06-30');

  assert.equal(r.nodes[0].expiresAt, '2027-06-30');
  assert.equal(r.nodes[2].expiresAt, '2027-06-30');
  assert.equal(r.nodes[1].expiresAt, '2026-01-01', '没选中的不能被顺手改');
  // 其它字段原样
  assert.equal(r.nodes[0].pass, 'p1');
  assert.equal(r.nodes[0].raw, 'r1');
  assert.equal(r.nodes[2].host, '3.3.3.3');
  assert.deepEqual(r.nodes.map((n) => n.index), [0, 1, 2]);
});

test('setExpiry：越界的 index 跳过并报数，不静默吞掉', () => {
  const nodes = [{ index: 0, host: '1.1.1.1', port: 1080 }];
  const r = setExpiry(nodes, [0, 5, -1, 'x'], '2027-01-01');
  assert.equal(r.ok, true);
  assert.equal(r.changed, 1);
  assert.equal(r.skipped, 3);
});

test('setExpiry：非法日期整批拒绝', () => {
  const nodes = [{ index: 0, host: '1.1.1.1', port: 1080 }];
  const r = setExpiry(nodes, [0], '2026-02-30');
  assert.equal(r.ok, false);
  assert.match(r.message, /到期日/);
  assert.equal(r.nodes, undefined, '拒绝时不许返回半成品');
});

test('setExpiry：空串就是清空；一条没选 / 空清单都拒绝', () => {
  const nodes = [{ index: 0, host: '1.1.1.1', port: 1080, expiresAt: '2026-12-01' }];
  const cleared = setExpiry(nodes, [0], '');
  assert.equal(cleared.ok, true);
  assert.equal(cleared.nodes[0].expiresAt, '');
  assert.equal(cleared.expiresAt, '');

  assert.equal(setExpiry(nodes, [], '2027-01-01').ok, false);
  assert.equal(setExpiry([], [0], '2027-01-01').ok, false);
});

test('applySetExpiry：整批写盘并读回校验', () => {
  const dir = tmpDir();
  try {
    saveNodes(dir, {
      nodes: [
        { host: '1.1.1.1', port: 1080, user: '', pass: '' },
        { host: '2.2.2.2', port: 1081, user: '', pass: '' },
        { host: '3.3.3.3', port: 1082, user: '', pass: '' },
      ],
    });
    const r = applySetExpiry({ dataDir: dir, indexes: [0, 1], expiresAt: '2027-03-15' });
    assert.equal(r.ok, true, r.message);
    assert.equal(r.changed, 2);
    const after = readNodes(dir).nodes;
    assert.equal(after[0].expiresAt, '2027-03-15');
    assert.equal(after[1].expiresAt, '2027-03-15');
    assert.equal(after[2].expiresAt, '', '第 3 条没选中，保持未设置');
  } finally {
    fs.removeSync(dir);
  }
});
