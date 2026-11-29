import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyPostToast } from '../../src/publisher/tiktok.js';

/**
 * 2026-11-21 事故：pm_1226（TK05）12:28:51 页面弹出「Video published」，
 * 12:28:56 同一个 Toast 容器里还能读到「Upload failed」（历史/排队条目）——
 * 旧实现只遍历失败词，成功词根本不在候选里 → 判「拒绝」→ 撤销 .published →
 * 12 分钟预算内重试 3 次 → 内容页 4 条重复作品。
 *
 * 这组用例钉的就是「成功词优先」这一条。
 */

test('只有成功提示 → ok', () => {
  const r = classifyPostToast('Video published');
  assert.equal(r.kind, 'ok');
});

test('只有失败提示 → reject', () => {
  const r = classifyPostToast('Something went wrong, please try again');
  assert.equal(r.kind, 'reject');
});

test('成功词与失败词同时存在 → 判成功（不能因为历史条目把成功判成拒绝）', () => {
  const r = classifyPostToast('Upload failed Video published');
  assert.equal(r.kind, 'ok');
});

test('真实事故原文：Toast 队列里混着两条 → 仍是成功', () => {
  const text = 'Video published | Upload failed | Try again';
  assert.equal(classifyPostToast(text).kind, 'ok');
});

test('大小写不敏感', () => {
  assert.equal(classifyPostToast('VIDEO PUBLISHED').kind, 'ok');
  assert.equal(classifyPostToast('upload failed').kind, 'reject');
});

test('中文成功提示', () => {
  assert.equal(classifyPostToast('发布成功').kind, 'ok');
});

test('中文失败提示', () => {
  assert.equal(classifyPostToast('上传失败，请重试').kind, 'reject');
});

test('空文本 / null / undefined → 没有线索', () => {
  assert.equal(classifyPostToast('').kind, '');
  assert.equal(classifyPostToast(null).kind, '');
  assert.equal(classifyPostToast(undefined).kind, '');
});

test('无关文本 → 没有线索（不能凭空空报成功或失败）', () => {
  assert.equal(classifyPostToast('Videos Photos').kind, '');
  assert.equal(classifyPostToast('公开范围：公开').kind, '');
});

test('「未发布」不含「已发布」，不能被判成成功', () => {
  // 「未发布」是 未+发布，不包含子串「已发布」；这里防的是以后有人把成功词放宽到「发布」两字
  assert.equal(classifyPostToast('视频未发布').kind, '');
});
