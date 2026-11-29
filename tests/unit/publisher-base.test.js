/**
 * 发布器抽象层（src/publisher/base.js）的行为测试。
 *
 * 为什么要专门测：`runPublishPipeline()` 是**所有新平台共用的骨架**，
 * 它错了等于所有平台一起错。这里钉住四条最关键的契约：
 *   1. dry-run 必须在「点发布」**之前**停住（2026-11-15 因为这条漏了，误发 2 条）
 *   2. 缺方法的适配器要当场报错，不能等跑到一半才炸
 *   3. 标记文件名必须按平台区分（`.published` vs `.published-instagram.json`）
 *   4. 点过按钮但确认失败 → 返回 confirmed:false（绝不当成功）
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  assertAdapter, REQUIRED_METHODS, defineAdapter, registerAdapter, getAdapter,
  writePublishMarker, readPublishMarker, runPublishPipeline,
} from '../../src/publisher/base.js';
import { markerFileFor } from '../../src/publish-marker.js';

/** 造一个临时会话目录 */
function tmpSession() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'pub-base-'));
}

/** 假适配器：记录被调用了哪些步骤 */
function fakeAdapter(overrides = {}) {
  const calls = [];
  const base = {
    platform: 'fake',
    async open() { calls.push('open'); return { page: { fake: true } }; },
    async upload() { calls.push('upload'); return true; },
    async fillMeta() { calls.push('fillMeta'); },
    async post() { calls.push('post'); return new Date().toISOString(); },
    async verify() { calls.push('verify'); return { state: 'public', url: 'https://example.com/x' }; },
    async close() { calls.push('close'); },
  };
  return { adapter: { ...base, ...overrides }, calls };
}

test('assertAdapter：完整的适配器通过', () => {
  const { adapter } = fakeAdapter();
  const r = assertAdapter(adapter, 'fake');
  assert.equal(r.ok, true);
  assert.deepEqual(r.missing, []);
});

test('assertAdapter：缺任何必需方法都要报错并点名', () => {
  for (const m of REQUIRED_METHODS) {
    const { adapter } = fakeAdapter({ [m]: undefined });
    assert.throws(() => assertAdapter(adapter, 'fake'), new RegExp(m), `缺 ${m} 应该报错`);
  }
});

test('assertAdapter：平台名缺失也报错（defineAdapter）', () => {
  assert.throws(() => defineAdapter({ open() {} }), /platform/);
});

test('markerFileFor：TikTok 用 .published，其它平台各自带后缀', () => {
  assert.equal(markerFileFor('tiktok'), '.published');
  assert.equal(markerFileFor(''), '.published');
  assert.equal(markerFileFor('instagram'), '.published-instagram.json');
  assert.equal(markerFileFor('youtube'), '.published-youtube.json');
});

test('writePublishMarker：写到**本平台**的标记文件，不污染别的平台', () => {
  const dir = tmpSession();
  try {
    writePublishMarker({ sessionPath: dir, platform: 'youtube', env: 'YT01', title: 'T', confirmed: true, url: 'u' });
    const files = fs.readdirSync(dir).filter((f) => f.startsWith('.published'));
    assert.deepEqual(files, ['.published-youtube.json']);
    // TikTok 的标记不该被创建
    assert.equal(fs.existsSync(path.join(dir, '.published')), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('writePublishMarker：confirmed 非 true 一律写成 false（不许假装成功）', () => {
  const dir = tmpSession();
  try {
    writePublishMarker({ sessionPath: dir, platform: 'tiktok', title: 'T' });
    const m = readPublishMarker(dir, 'tiktok');
    assert.equal(m.data.confirmed, false);
    assert.equal(m.data.note, undefined); // 没有 confirmedAt/note
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('readPublishMarker：没有标记返回 null', () => {
  const dir = tmpSession();
  try {
    assert.equal(readPublishMarker(dir, 'youtube'), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('runPublishPipeline：dry-run 必须在 post **之前**停下', async () => {
  const dir = tmpSession();
  const { adapter, calls } = fakeAdapter();
  try {
    const r = await runPublishPipeline({
      adapter, sessionPath: dir, envId: 'X', meta: { title: 't' },
      budgetMs: 60_000, dryRun: true, log: () => {},
    });
    assert.equal(r.reason, 'dry-run');
    assert.equal(calls.includes('post'), false, 'dry-run 不能点发布');
    assert.equal(calls.includes('close'), true, 'finally 必须关环境');
    // 也不能写标记（否则内容被永久跳过）
    assert.deepEqual(fs.readdirSync(dir).filter((f) => f.startsWith('.published')), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * `prepare` 是 2026-11-15 加的可选钩子：让 dry-run 能走到"只差最后一个发布按钮"。
 * 这三条守着它的位置 —— **必须**在 fillMeta 之后、dry-run 检查点之前。
 */
test('runPublishPipeline：实现了 prepare 就先走 prepare，dry-run 停在发布之前', async () => {
  const dir = tmpSession();
  const { adapter, calls } = fakeAdapter({ async prepare() { calls.push('prepare'); } });
  try {
    const r = await runPublishPipeline({
      adapter, sessionPath: dir, envId: 'X', meta: { title: 't' },
      budgetMs: 60_000, dryRun: true, log: () => {},
    });
    assert.equal(r.reason, 'dry-run');
    assert.deepEqual(calls, ['open', 'upload', 'fillMeta', 'prepare', 'close']);
    assert.deepEqual(fs.readdirSync(dir).filter((f) => f.startsWith('.published')), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('runPublishPipeline：prepare 拿到 sessionPath（适配器要把发布前截图存会话里）', async () => {
  const dir = tmpSession();
  const seen = {};
  const { adapter } = fakeAdapter({ async prepare(a) { Object.assign(seen, a); } });
  try {
    await runPublishPipeline({
      adapter, sessionPath: dir, envId: 'X', meta: { title: 't' },
      budgetMs: 60_000, dryRun: true, log: () => {},
    });
    assert.equal(seen.sessionPath, dir);
    assert.equal(seen.meta.title, 't');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('runPublishPipeline：prepare 抛错 → 不点发布、仍然关环境', async () => {
  const dir = tmpSession();
  const { adapter, calls } = fakeAdapter({ async prepare() { calls.push('prepare'); throw new Error('向导走不动'); } });
  try {
    const r = await runPublishPipeline({
      adapter, sessionPath: dir, envId: 'X', meta: { title: 't' }, budgetMs: 60_000, log: () => {},
    });
    assert.equal(r.ok, false);
    assert.match(r.reason, /向导走不动/);
    assert.equal(calls.includes('post'), false, 'prepare 失败绝不能继续点发布');
    assert.equal(calls.includes('close'), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('runPublishPipeline：确认公开 → confirmed:true 且写标记', async () => {
  const dir = tmpSession();
  const { adapter, calls } = fakeAdapter();
  try {
    const r = await runPublishPipeline({
      adapter, sessionPath: dir, envId: 'X', meta: { title: 't' }, budgetMs: 60_000, log: () => {},
    });
    assert.equal(r.confirmed, true);
    assert.deepEqual(calls, ['open', 'upload', 'fillMeta', 'post', 'verify', 'close']);
    const m = readPublishMarker(dir, 'fake');
    assert.equal(m.data.confirmed, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('runPublishPipeline：点了按钮但确认不到 → confirmed:false（不算成功）', async () => {
  const dir = tmpSession();
  const { adapter } = fakeAdapter({ async verify() { return { state: 'unknown', url: '' }; } });
  try {
    const r = await runPublishPipeline({
      adapter, sessionPath: dir, envId: 'X', meta: { title: 't' }, budgetMs: 60_000, log: () => {},
    });
    assert.equal(r.confirmed, false);
    assert.equal(r.ok, false);
    assert.match(r.reason, /无法确认公开/);
    // 标记必须是"未确认"，绝不能是已确认
    const m = readPublishMarker(dir, 'fake');
    assert.equal(m.data.confirmed, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('runPublishPipeline：上传失败 → 不点发布、仍然关环境', async () => {
  const dir = tmpSession();
  const { adapter, calls } = fakeAdapter({ async upload() { calls.push('upload'); return false; } });
  try {
    const r = await runPublishPipeline({
      adapter, sessionPath: dir, envId: 'X', meta: { title: 't' }, budgetMs: 60_000, log: () => {},
    });
    assert.equal(r.ok, false);
    assert.equal(calls.includes('post'), false);
    assert.equal(calls.includes('close'), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('registerAdapter / getAdapter：注册后能按平台取到', () => {
  const { adapter } = fakeAdapter({ platform: 'unit-test-plat' });
  registerAdapter(adapter);
  assert.equal(getAdapter('unit-test-plat'), adapter);
  assert.equal(getAdapter('UNIT-TEST-PLAT'), adapter, '大小写不敏感');
  assert.equal(getAdapter('nope'), null);
});
