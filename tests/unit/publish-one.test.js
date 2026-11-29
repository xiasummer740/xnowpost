/**
 * `publishOneItem()` 的单测 —— 发布分派**唯一实现**（2026-11-15 审计 P1-6）。
 *
 * 这批断言守的是"界面和 CLI 走同一条路"的四条硬契约：
 *   1. 平台有适配器（YouTube）→ **必须先走适配器**，绝不能回落到 TikTok 发布器；
 *   2. dry-run 对适配器 = 不点、不写标记；
 *   3. 没 mp4 时：只有 Ins 且 ≥2 张图能走轮播，其它平台明确报错；
 *   4. 老实现（TikTok/Ins）返回了却没写标记 → 只能记"未确认"，不许记成功。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { publishOneItem, listSessionFiles } from '../../src/publisher/publish-one.js';

function tmpSession(files = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pub-one-'));
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), content);
  return dir;
}

test('listSessionFiles：挑 mp4、排除封面/调试截图、图片按名排序', () => {
  const dir = tmpSession({
    'video.mp4': 'v', '封面.png': 'c', 'p1_02.png': 'b', 'p1_01.png': 'a', 'ins-stuck.png': 'x',
  });
  try {
    const r = listSessionFiles(dir);
    assert.equal(r.videoFile, 'video.mp4');
    assert.deepEqual(r.imageFiles, ['p1_01.png', 'p1_02.png']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('有适配器的平台（youtube）：走适配器，绝不加载 TikTok 发布器', async () => {
  const dir = tmpSession({ 'video.mp4': 'v', '文案.txt': '标题\n正文' });
  let tiktokLoaded = false;
  let pipelineArgs = null;
  try {
    const r = await publishOneItem({
      item: { path: dir, title: '标题' },
      envId: 'YT01',
      platform: 'youtube',
      budgetMs: 1000,
      deps: {
        getAdapter: (p) => (p === 'youtube' ? { platform: 'youtube' } : null),
        runPublishPipeline: async (args) => { pipelineArgs = args; return { confirmed: true, url: 'https://youtu.be/x', reason: '' }; },
        loadTikTok: async () => { tiktokLoaded = true; return async () => 'oops'; },
      },
    });
    assert.deepEqual(r, { ok: true, url: 'https://youtu.be/x' });
    assert.equal(tiktokLoaded, false, '适配器命中时绝不能碰 TikTok 发布器');
    assert.equal(pipelineArgs.envId, 'YT01');
    assert.equal(pipelineArgs.meta.title, '标题');
    assert.match(pipelineArgs.meta.description, /正文/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('dry-run：适配器返回 reason=dry-run → ok:true / dryRun:true，不写标记', async () => {
  const dir = tmpSession({ 'video.mp4': 'v' });
  try {
    const r = await publishOneItem({
      item: { path: dir, title: 't' }, envId: 'YT01', platform: 'youtube', dryRun: true,
      deps: {
        getAdapter: () => ({ platform: 'youtube' }),
        runPublishPipeline: async () => ({ confirmed: false, url: '', reason: 'dry-run' }),
      },
    });
    assert.deepEqual(r, { ok: true, dryRun: true, url: '' });
    assert.equal(fs.existsSync(path.join(dir, '.published-youtube.json')), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('没有 mp4：TikTok 直接报错，不调发布器', async () => {
  const dir = tmpSession({ '文案.txt': 't' });
  let called = false;
  try {
    const r = await publishOneItem({
      item: { path: dir }, envId: 'TK01', platform: 'tiktok',
      deps: { getAdapter: () => null, loadTikTok: async () => { called = true; return async () => ''; } },
    });
    assert.equal(r.ok, false);
    assert.match(r.message, /没有可用于发布的 mp4/);
    assert.equal(called, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('没有 mp4 但 ≥2 张图：Ins 走轮播（老实现）', async () => {
  const dir = tmpSession({ 'p1_01.png': 'a', 'p1_02.png': 'b' });
  let got = null;
  try {
    await publishOneItem({
      item: { path: dir }, envId: 'INS01', platform: 'instagram',
      deps: {
        getAdapter: () => null,
        loadInstagram: async () => async (args) => { got = args; return 'https://instagram.com/p/x'; },
        exists: (p) => fs.existsSync(p),
        readFile: (p) => fs.readFileSync(p, 'utf-8'),
        writeJson: (p, obj) => fs.writeFileSync(p, JSON.stringify(obj), 'utf-8'),
      },
    });
    assert.equal(got.imageFiles.length, 2);
    assert.equal(got.videoFile, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('老实现返回了但没写标记 → 只能记未确认（不许当成功）', async () => {
  const dir = tmpSession({ 'video.mp4': 'v' });
  try {
    const r = await publishOneItem({
      item: { path: dir }, envId: 'TK01', platform: 'tiktok',
      deps: {
        getAdapter: () => null,
        loadTikTok: async () => async () => '',
        exists: (p) => fs.existsSync(p),
        readFile: (p) => fs.readFileSync(p, 'utf-8'),
        writeJson: (p, obj) => fs.writeFileSync(p, JSON.stringify(obj), 'utf-8'),
        now: () => '2026-11-15T00:00:00.000Z',
      },
    });
    assert.equal(r.ok, false);
    assert.equal(r.unconfirmed, true);
    const marker = JSON.parse(fs.readFileSync(path.join(dir, '.published'), 'utf-8'));
    assert.equal(marker.confirmed, false);
    assert.equal(marker.platform, 'tiktok');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('老实现写了 confirmed:true 的标记 → 算成功', async () => {
  const dir = tmpSession({ 'video.mp4': 'v' });
  try {
    const r = await publishOneItem({
      item: { path: dir }, envId: 'TK01', platform: 'tiktok',
      deps: {
        getAdapter: () => null,
        loadTikTok: async () => async () => {
          fs.writeFileSync(path.join(dir, '.published'), JSON.stringify({ confirmed: true, publishedAt: 'x' }), 'utf-8');
          return 'https://tiktok.com/@a/video/1';
        },
        exists: (p) => fs.existsSync(p),
        readFile: (p) => fs.readFileSync(p, 'utf-8'),
      },
    });
    assert.equal(r.ok, true);
    assert.match(r.url, /tiktok\.com/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
