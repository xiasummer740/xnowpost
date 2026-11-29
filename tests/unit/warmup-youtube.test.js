/**
 * YouTube 养号的纯逻辑（src/warmup-youtube.js）测试。
 *
 * 为什么值得单独测：
 *   · 点赞/订阅的"成功判据"如果写错，就会出现"点了但永远判失败 → 额度不减 → 反复点"，
 *     那是最容易被平台判成机器人的行为；
 *   · 翻页判据靠 URL 里的 id，取错了会把"换了一条"当成"没换"，直接误报"翻页没生效"；
 *   · 养号证据的字段名（results / sessions）直接决定账号页「今天养了几次」准不准。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  shortIdFromUrl, ytActionRegistered, judgePlaying, warmupRunsFromEvidence, buildSearchUrl, nextSearchIndex,
} from '../../src/warmup-youtube.js';

test('shortIdFromUrl：Shorts / watch / 空值', () => {
  assert.equal(shortIdFromUrl('https://www.youtube.com/shorts/EbAEhR-K040'), 'EbAEhR-K040');
  assert.equal(shortIdFromUrl('https://youtube.com/shorts/lpOw7tfCBTc?feature=share'), 'lpOw7tfCBTc');
  assert.equal(shortIdFromUrl('https://www.youtube.com/watch?v=v_y6YLFv1MI&t=3s'), 'v_y6YLFv1MI');
  assert.equal(shortIdFromUrl('https://www.youtube.com/'), '');
  assert.equal(shortIdFromUrl(''), '');
  assert.equal(shortIdFromUrl(null), '');
});

test('ytActionRegistered(like)：aria-pressed 翻成 true 才算成功', () => {
  assert.equal(ytActionRegistered('like', { pressed: 'false' }, { pressed: 'true' }).ok, true);
  assert.equal(ytActionRegistered('like', { pressed: 'false' }, { pressed: 'false' }).ok, false);
  assert.equal(ytActionRegistered('like', { pressed: 'false' }, null).ok, false);
});

test('ytActionRegistered(like)：改版只换 aria-label 也要认（否则会反复点赞）', () => {
  const r = ytActionRegistered('like', { pressed: null, label: '顶这个视频' }, { pressed: null, label: '取消顶这个视频' });
  assert.equal(r.ok, true);
});

test('ytActionRegistered(subscribe)：按钮文字变「已订阅」/「退订」= 成功', () => {
  assert.equal(ytActionRegistered('subscribe', { text: '订阅' }, { text: '已订阅' }).ok, true);
  assert.equal(ytActionRegistered('subscribe', { text: '订阅' }, { text: '退订' }).ok, true);
  assert.equal(ytActionRegistered('subscribe', { text: '订阅' }, { text: '订阅' }).ok, false);
});

test('ytActionRegistered(subscribe)：按钮消失（页面重渲染）也算成功', () => {
  assert.equal(ytActionRegistered('subscribe', { text: '订阅' }, null).ok, true);
});

test('judgePlaying：只有 paused=false 且 currentTime>0 才算真在播', () => {
  assert.equal(judgePlaying({ paused: false, t: 1.2 }).playing, true);
  assert.equal(judgePlaying({ paused: true, t: 3 }).playing, false);
  assert.equal(judgePlaying({ paused: false, t: 0 }).playing, false);
  assert.equal(judgePlaying(null).playing, false);
});

test('warmupRunsFromEvidence：results（ins/youtube 写法）和 sessions（tk 老写法）都认', () => {
  assert.deepEqual(
    warmupRunsFromEvidence({ results: [{ env: 'YT01', ok: true }, { env: 'yt02', ok: false }] }),
    [{ env: 'YT01', ok: true }, { env: 'YT02', ok: false }],
  );
  assert.deepEqual(
    warmupRunsFromEvidence({ sessions: [{ env: 'TK01', ok: true }] }),
    [{ env: 'TK01', ok: true }],
  );
  assert.deepEqual(warmupRunsFromEvidence({}), []);
  assert.deepEqual(warmupRunsFromEvidence(null), []);
});

// 「搜索 → 看普通视频」养号路径（2026-11-15 审计 P2-12）的两个纯函数
test('buildSearchUrl：关键词要 URL 编码，空关键词也不炸', () => {
  assert.equal(buildSearchUrl('tiktok growth'), 'https://www.youtube.com/results?hl=zh-CN&search_query=tiktok%20growth');
  assert.equal(buildSearchUrl('涨粉'), 'https://www.youtube.com/results?hl=zh-CN&search_query=%E6%B6%A8%E7%B2%89');
  assert.match(buildSearchUrl(''), /search_query=$/);
});

test('nextSearchIndex：循环取结果，跳过刚看过的那条', () => {
  assert.deepEqual(nextSearchIndex(0, 3), { index: 1, wrapped: false });
  assert.deepEqual(nextSearchIndex(2, 3), { index: 0, wrapped: true });
  assert.deepEqual(nextSearchIndex(0, 1), { index: 0, wrapped: true }, '只有一条时原地循环');
  assert.deepEqual(nextSearchIndex(9, 0), { index: 0, wrapped: true }, 'total 非法也回到 0');
});