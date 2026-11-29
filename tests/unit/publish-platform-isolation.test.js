/**
 * 平台隔离守卫（2026-11-13 用户口径「每个不同的平台是要分开的，不要混在一起」）
 *
 * 这一组守的是**最贵的一类错**：两个平台共用一份"已发布"状态。
 * 真实事故：TikTok 把当天内容发完 → 每个会话都写了 `.published` →
 * Ins 扫描时全被当"已发布"跳过 → **Ins 一条都发不出去**。
 * 反过来 Ins 先发，TikTok 也就发不出来了。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { markerFileFor, blockedForPlatform, publishedPlatformsOf } from '../../src/publish-marker.js';
import { scanUnpublished, readMarker } from '../../src/output-scan.js';

function tmpSession({ published = null, publishedIns = null, mp4 = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plat-'));
  const day = '2026-11-13';
  const sessionDir = path.join(dir, day, 'am_0800');
  fs.mkdirSync(sessionDir, { recursive: true });
  fs.writeFileSync(path.join(sessionDir, '文案.txt'), '标题\n#tag\n', 'utf-8');
  if (mp4) fs.writeFileSync(path.join(sessionDir, 'video.mp4'), 'x');
  if (published) fs.writeFileSync(path.join(sessionDir, '.published'), JSON.stringify(published), 'utf-8');
  if (publishedIns) {
    fs.writeFileSync(path.join(sessionDir, '.published-instagram.json'), JSON.stringify(publishedIns), 'utf-8');
  }
  return { root: dir, sessionDir, day };
}

test('标记文件名按平台分开：tiktok 用 .published（历史兼容），其它用 .published-<platform>.json', () => {
  assert.equal(markerFileFor('tiktok'), '.published');
  assert.equal(markerFileFor(''), '.published', '不传平台 = 老行为');
  assert.equal(markerFileFor('instagram'), '.published-instagram.json');
  assert.equal(markerFileFor('Instagram'), '.published-instagram.json', '大小写不敏感');
});

test('TikTok 发过 ≠ Ins 发过：Ins 仍然能发（这条就是当初的真凶）', () => {
  const { root, sessionDir, day } = tmpSession({
    published: { platform: 'tiktok', confirmed: true, publishedAt: '2026-11-13T00:00:00Z' },
  });
  try {
    // 站在 Ins 的角度扫描：应该看得见这条（TikTok 的标记与它无关）
    const ins = scanUnpublished({ outputDir: root, today: day, onlyToday: true, maxCount: 0, platform: 'instagram' });
    assert.equal(ins.items.length, 1, 'Ins 应该能发这条内容');
    assert.equal(ins.pending.length, 1, 'Ins 的待发布列表里要有它');

    // 站在 TikTok 的角度：已经被 tiktok 发过 → 不进候选
    const tk = scanUnpublished({ outputDir: root, today: day, onlyToday: true, maxCount: 0, platform: 'tiktok' });
    assert.equal(tk.items.length, 0, 'TikTok 已发过，不该再发一次');

    // 反向：Ins 发过之后，TikTok 也不受影响
    fs.writeFileSync(path.join(sessionDir, '.published-instagram.json'),
      JSON.stringify({ platform: 'instagram', confirmed: true }), 'utf-8');
    const ins2 = scanUnpublished({ outputDir: root, today: day, onlyToday: true, maxCount: 0, platform: 'instagram' });
    assert.equal(ins2.items.length, 0, 'Ins 自己发过了，不再重复发');
    const tk2 = scanUnpublished({ outputDir: root, today: day, onlyToday: true, maxCount: 0, platform: 'tiktok' });
    assert.equal(tk2.items.length, 0, 'TikTok 依旧按自己的标记判定');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('同一条内容两个平台各发一次是允许的（各自有标记）', () => {
  const { root, sessionDir, day } = tmpSession({
    published: { platform: 'tiktok', confirmed: true },
    publishedIns: { platform: 'instagram', confirmed: true },
  });
  try {
    for (const plat of ['tiktok', 'instagram']) {
      const r = scanUnpublished({ outputDir: root, today: day, onlyToday: true, maxCount: 0, platform: plat });
      assert.equal(r.items.length, 0, `${plat} 都发过了，不该再进候选`);
    }
    // 两个标记文件都还在，各说各的
    assert.ok(fs.existsSync(path.join(sessionDir, '.published')));
    assert.ok(fs.existsSync(path.join(sessionDir, '.published-instagram.json')));
    const plats = publishedPlatformsOf(sessionDir, readMarker);
    assert.deepEqual(plats.map((p) => p.platform).sort(), ['instagram', 'tiktok']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('演练标记不算发过（否则演练一次这条内容就永远发不出去）', () => {
  const { root, day } = tmpSession({ publishedIns: { platform: 'instagram', note: 'dry-run' } });
  try {
    const r = scanUnpublished({ outputDir: root, today: day, onlyToday: true, maxCount: 0, platform: 'instagram' });
    assert.equal(r.items.length, 1, '只有演练标记时，真发应该还能选到它');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('「点了但未确认」在这个平台上也照样拦住（不重试、不重复上传）', () => {
  const { root, day } = tmpSession({
    publishedIns: { platform: 'instagram', confirmed: false, note: 'share-clicked-unconfirmed' },
  });
  try {
    const r = scanUnpublished({ outputDir: root, today: day, onlyToday: true, maxCount: 0, platform: 'instagram' });
    assert.equal(r.items.length, 0, '未确认的不能自动重发');
    assert.ok(r.skipped.some((s) => s.reason === 'unconfirmed'));
    // 换成 TikTok 视角：那条未确认是 Ins 的事，TikTok 该能发
    const tk = scanUnpublished({ outputDir: root, today: day, onlyToday: true, maxCount: 0, platform: 'tiktok' });
    assert.equal(tk.items.length, 1, 'Ins 的未确认不阻塞 TikTok');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('不传平台 = 只看 .published（老调用方行为不变）', () => {
  const { root, day } = tmpSession({ published: { platform: 'tiktok', confirmed: true } });
  try {
    const r = scanUnpublished({ outputDir: root, today: day, onlyToday: true, maxCount: 0 });
    assert.equal(r.items.length, 0, '老行为：有 .published 就跳过');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('blockedForPlatform：三个平台各判各的', () => {
  const { sessionDir } = tmpSession({
    published: { platform: 'tiktok', confirmed: true },
  });
  try {
    assert.equal(blockedForPlatform({ platform: 'tiktok', sessionPath: sessionDir, readMarker }).blocked, true);
    assert.equal(blockedForPlatform({ platform: 'instagram', sessionPath: sessionDir, readMarker }).blocked, false);
    assert.equal(blockedForPlatform({ platform: 'youtube', sessionPath: sessionDir, readMarker }).blocked, false);
  } finally {
    fs.rmSync(path.dirname(path.dirname(sessionDir)), { recursive: true, force: true });
  }
});
