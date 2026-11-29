/**
 * 窗口尺寸统一：**所有平台**的环境都要覆盖（2026-11-13 用户反馈「窗口大小老是变」）
 *
 * 现场：
 *   TK01..TK11 = avail 1292x994 ✓
 *   INS01      = avail 1920x1032 ❌（Camoufox 第一次启动重写指纹后的默认值）
 *   INS03      = avail 1536x912  ❌
 * 根因：`applyUniformScreenToAll` 只匹配 /^TK\d\d$/ —— 加 Ins 平台后新环境名是 INS01，
 * 批量统一对它完全不生效。用户看到的就是"有的号窗口大一圈"。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs-extra';
import os from 'node:os';
import path from 'node:path';
import { applyUniformScreenToAll, DEFAULT_SCREEN } from '../../src/collector/uniform-screen.js';

function makeRoot(envs) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'screen-'));
  for (const env of envs) {
    fs.ensureDirSync(path.join(root, env));
    fs.writeJsonSync(path.join(root, env, 'fingerprint.json'), {
      screen: { availWidth: 1920, availHeight: 1032, width: 1920, height: 1080 },
    });
  }
  // 内部目录不该被当成环境
  fs.ensureDirSync(path.join(root, '_screen-backup-2026'));
  return root;
}

test('批量统一要覆盖 Ins 环境（不能只认 TKxx）', () => {
  const root = makeRoot(['TK01', 'INS01', 'INS03']);
  const { results } = applyUniformScreenToAll({ root });
  const names = results.map((r) => r.env).sort();
  assert.deepEqual(names, ['INS01', 'INS03', 'TK01']);
});

test('统一后每个环境的 avail 都等于 1292x994', () => {
  const root = makeRoot(['INS01', 'INS03', 'TK01']);
  applyUniformScreenToAll({ root });
  for (const env of ['INS01', 'INS03', 'TK01']) {
    const j = fs.readJsonSync(path.join(root, env, 'fingerprint.json'));
    assert.equal(`${j.screen.availWidth}x${j.screen.availHeight}`, DEFAULT_SCREEN.avail, `${env} 没被统一`);
  }
});

test('以 _ 开头的内部目录不会被当成环境', () => {
  const root = makeRoot(['TK01']);
  const { results } = applyUniformScreenToAll({ root });
  assert.equal(results.some((r) => r.env.startsWith('_')), false);
});

test('--only 只改指定的那个（平台无关）', () => {
  const root = makeRoot(['TK01', 'INS01']);
  const { results } = applyUniformScreenToAll({ root, only: 'INS01' });
  assert.deepEqual(results.map((r) => r.env), ['INS01']);
});
