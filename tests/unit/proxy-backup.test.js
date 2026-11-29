import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs-extra';
import os from 'node:os';
import path from 'node:path';
import { saveNodes, readNodes, listNodeBackups, restoreNodeBackup } from '../../src/proxy/engine.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'xnp-bk-'));
const N = (h, p, u = 'u') => ({ host: h, port: p, user: u, pass: 'p', raw: `${h}:${p}` });

test('第一次保存没有备份；第二次保存会把上一份存下来', () => {
  const d = tmp();
  saveNodes(d, { nodes: [N('1.1.1.1', 1080)], raw: 'a' });
  assert.equal(listNodeBackups(d).length, 0, '第一次没有可备份的旧文件');

  saveNodes(d, { nodes: [N('2.2.2.2', 1080)], raw: 'b' });
  const bks = listNodeBackups(d);
  assert.equal(bks.length, 1);
  assert.equal(bks[0].count, 1, '备份里是上一次那 1 条');
  assert.equal(readNodes(d).nodes[0].host, '2.2.2.2', '当前是新的');
});

test('连点 12 次只留最近 10 份（同秒也不互相覆盖）', () => {
  const d = tmp();
  for (let i = 0; i < 13; i += 1) {
    saveNodes(d, { nodes: [N(`10.0.0.${i}`, 1080)], raw: `r${i}` });
  }
  const bks = listNodeBackups(d);
  assert.equal(bks.length, 10, `保留上限 10 份，实际 ${bks.length}`);
});

test('恢复：把旧清单换回来，且当前那份也先备份（不毁现场）', () => {
  const d = tmp();
  saveNodes(d, { nodes: [N('1.1.1.1', 1080), N('1.1.1.2', 1080)], raw: 'old' });
  saveNodes(d, { nodes: [N('9.9.9.9', 1080)], raw: 'new' });

  const target = listNodeBackups(d)[0];
  assert.equal(target.count, 2);

  const r = restoreNodeBackup(d, target.name);
  assert.equal(r.ok, true);
  assert.equal(r.count, 2);
  const now = readNodes(d);
  assert.equal(now.nodes.length, 2);
  assert.deepEqual(now.nodes.map((n) => n.host), ['1.1.1.1', '1.1.1.2']);

  // 恢复前那份（1 条）也被备份了
  const names = listNodeBackups(d).map((b) => b.count);
  assert.ok(names.includes(1), '恢复前的当前清单也要留在备份里');
});

test('坏名字 / 不存在的备份：明确拒绝，不动当前清单', () => {
  const d = tmp();
  saveNodes(d, { nodes: [N('1.1.1.1', 1080)] });
  assert.equal(restoreNodeBackup(d, '../../etc/passwd').ok, false);
  assert.equal(restoreNodeBackup(d, 'proxy-nodes-20260101-000000.json').ok, false, '不存在的备份要拒绝');
  assert.equal(readNodes(d).nodes.length, 1, '拒绝时当前清单不许动');
});

test('备份里没有节点：拒绝恢复（别把清单清空）', () => {
  const d = tmp();
  saveNodes(d, { nodes: [N('1.1.1.1', 1080)] });
  const bdir = path.join(d, 'data', 'backup');
  fs.ensureDirSync(bdir);
  fs.writeJsonSync(path.join(bdir, 'proxy-nodes-20260101-120000.json'), { nodes: [] });
  const r = restoreNodeBackup(d, 'proxy-nodes-20260101-120000.json');
  assert.equal(r.ok, false);
  assert.equal(readNodes(d).nodes.length, 1);
});
