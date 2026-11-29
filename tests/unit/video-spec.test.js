/**
 * 视频规格判据守卫（2026-11-13 加「内容生成适配」时立的）
 *
 * 守的是：**不合规的视频不许发出去**。
 * 真实基线：2026-11-13 那条视频 1080×1920 / 24.2s / h264+aac —— 正好合规（碰巧，
 * 因为 TikTok 也是竖屏）。但生成链路一旦换成 1:1 或 16:9，发到 Ins 就是被裁，
 * 而发布器的报错只会说「点了 Share 没确认」，根本看不出是视频本身的问题。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { judgeVideoSpec, VIDEO_RULES } from '../../src/publisher/video-spec.js';

function probe({ w = 1080, h = 1920, dur = 24.2, vcodec = 'h264', acodec = 'aac', size = 9_300_000 } = {}) {
  const streams = [{ codec_type: 'video', width: w, height: h, codec_name: vcodec, r_frame_rate: '25/1' }];
  if (acodec) streams.push({ codec_type: 'audio', codec_name: acodec, sample_rate: '48000' });
  return { streams, format: { duration: String(dur), size: String(size) } };
}

test('基线那条视频（1080×1920 / 24s / h264+aac）合规且零警告', () => {
  const r = judgeVideoSpec(probe(), 'instagram');
  assert.equal(r.ok, true);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.warnings, []);
  assert.equal(r.spec.width, 1080);
  assert.equal(r.spec.height, 1920);
  assert.equal(r.spec.aspect, 0.5625);
});

test('横屏视频必须拦（1920×1080）—— 发上去会被裁成中间一条', () => {
  const r = judgeVideoSpec(probe({ w: 1920, h: 1080 }), 'instagram');
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => /横屏/.test(e)));
});

test('方图（1:1）不是错误但必须警告（会加黑边/裁切）', () => {
  const r = judgeVideoSpec(probe({ w: 1080, h: 1080 }), 'instagram');
  assert.equal(r.ok, true, '1:1 能发，只是观感差');
  assert.ok(r.warnings.some((w) => /宽高比/.test(w)));
});

test('时长太短 / 太长都要拦', () => {
  assert.equal(judgeVideoSpec(probe({ dur: 1.2 }), 'instagram').ok, false);
  assert.ok(judgeVideoSpec(probe({ dur: 1.2 }), 'instagram').errors.some((e) => /至少/.test(e)));
  assert.equal(judgeVideoSpec(probe({ dur: 16 * 60 }), 'instagram').ok, false);
  assert.ok(judgeVideoSpec(probe({ dur: 16 * 60 }), 'instagram').errors.some((e) => /上限/.test(e)));
});

test('TikTok 的上限比 Ins 短（10 分钟 vs 15 分钟）—— 同一条视频判据不能一样', () => {
  const twelveMin = probe({ dur: 12 * 60 });
  assert.equal(judgeVideoSpec(twelveMin, 'instagram').ok, true, '12 分钟 Ins 可以');
  assert.equal(judgeVideoSpec(twelveMin, 'tiktok').ok, false, '12 分钟 TikTok 不行');
  assert.ok(VIDEO_RULES.tiktok.maxSec < VIDEO_RULES.instagram.maxSec);
});

test('没有视频流要判失败（不是"能发"）', () => {
  const r = judgeVideoSpec({ streams: [{ codec_type: 'audio', codec_name: 'aac' }] }, 'instagram');
  assert.equal(r.ok, false);
  assert.ok(r.errors[0].includes('没有视频流'));
});

test('无音轨只警告不拦（能发，但说清观感差）', () => {
  const r = judgeVideoSpec(probe({ acodec: '' }), 'instagram');
  assert.equal(r.ok, true);
  assert.ok(r.warnings.some((w) => /没有音轨/.test(w)));
});

test('非 h264/aac 编码要警告（转码可能失败）', () => {
  const r = judgeVideoSpec(probe({ vcodec: 'hevc', acodec: 'opus' }), 'instagram');
  assert.ok(r.warnings.some((w) => /hevc/.test(w)));
  assert.ok(r.warnings.some((w) => /opus/.test(w)));
  assert.equal(r.ok, true, '编码不合只是风险，不硬拦');
});

test('读不到时长要警告（别默默当合规）', () => {
  const p = probe();
  delete p.format.duration;
  const r = judgeVideoSpec(p, 'instagram');
  assert.ok(r.warnings.some((w) => /时长/.test(w)));
});

test('未知平台回退到 Instagram 规则（不会因为拼错就放行一切）', () => {
  const r = judgeVideoSpec(probe({ w: 1920, h: 1080 }), 'myspace');
  assert.equal(r.ok, false);
});
