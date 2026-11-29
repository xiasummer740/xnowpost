import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describeTakeover, saveNodes, saveAssign, nodesFile, assignFile } from '../../src/proxy/engine.js';

// 2026-11-20：SK5 清单非空时内核走多节点（startEngine 的 useMulti），
// 配置页那张「网络节点」单节点卡片存进去根本不生效 —— 界面必须据此显示黄条。
// describeTakeover() 就是这条判据的唯一实现，别在界面另算一套。

function tmpDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xnowpost-takeover-'));
  return dir;
}

const node = (i) => ({
  index: i,
  protocol: 'socks5',
  host: `10.0.0.${i + 1}`,
  port: 8000 + i,
  user: `u${i}`,
  pass: `p${i}`,
  raw: `10.0.0.${i + 1}:${8000 + i}:u${i}:p${i}`,
});

test('没有 SK5 清单 → 不是接管（单节点正常生效）', () => {
  const dir = tmpDir();
  const r = describeTakeover(dir);
  assert.equal(r.active, false);
  assert.equal(r.count, 0);
  assert.equal(r.message, '', '没接管就不要有提示文案');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('只有单节点、没有 SK5 清单 → 仍然不是接管', () => {
  const dir = tmpDir();
  fs.writeFileSync(
    path.join(dir, 'proxy-node.json'),
    JSON.stringify({ url: 'vless://x@h:1', outbound: { protocol: 'vless' } }),
    'utf8',
  );
  assert.equal(nodesFile(dir).endsWith('proxy-nodes.json'), true);
  const r = describeTakeover(dir);
  assert.equal(r.active, false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('有 SK5 清单 → 接管，条数/已分配数都要报出来', () => {
  const dir = tmpDir();
  saveNodes(dir, { raw: 'x', nodes: [node(0), node(1), node(2)] });
  saveAssign(dir, {
    slots: [
      { env: 'TK01', port: 1080, nodeIndex: 0 },
      { env: 'TK02', port: 1081, nodeIndex: 1 },
    ],
  });
  assert.equal(assignFile(dir).endsWith('proxy-assign.json'), true);
  const r = describeTakeover(dir);
  assert.equal(r.active, true);
  assert.equal(r.count, 3);
  assert.equal(r.assigned, 2);
  assert.match(r.message, /3 条 SK5/);
  assert.match(r.message, /2 个环境/);
  assert.match(r.message, /没有生效/, '必须明说这条单节点没生效');
  assert.match(r.message, /清空清单与台账/, '必须给出切回单节点的做法');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('清单在但一条都没分配 → 依然是接管（内核照样按多节点起）', () => {
  const dir = tmpDir();
  saveNodes(dir, { raw: 'x', nodes: [node(0)] });
  const r = describeTakeover(dir);
  assert.equal(r.active, true);
  assert.equal(r.assigned, 0);
  assert.match(r.message, /0 个环境/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('坏文件不抛异常，按没接管处理', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'proxy-nodes.json'), '{ 这不是 JSON', 'utf8');
  const r = describeTakeover(dir);
  assert.equal(r.active, false);
  fs.rmSync(dir, { recursive: true, force: true });
});
