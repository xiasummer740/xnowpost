/**
 * 平台内容规格（src/platform-spec.js）测试。
 *
 * 这批断言守的是 2026-11-15 定下的口径：
 *   · YouTube **默认走 Shorts**（竖屏 ≤60s）—— 现有 25–35s 竖屏内容直接能发，
 *     不用为了 YouTube 另开一条横屏产线
 *   · 想要横屏长视频必须显式 `format: 'long'`
 *   · 其它平台规格仍然从 config/platforms.json 读（TikTok 竖屏 / X 横屏）
 *   · 分类只用于告警，不拦发布（横屏视频上传 YouTube 也是合法操作）
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  resolveVideoSpec, classifyVideo, describeSpec, YOUTUBE_FORMATS,
} from '../../src/platform-spec.js';

test('YouTube 默认 = Shorts：竖屏 1080×1920，目标时长落在现有产线里', () => {
  const spec = resolveVideoSpec('youtube');
  assert.equal(spec.format, 'shorts');
  assert.equal(spec.width, 1080);
  assert.equal(spec.height, 1920);
  assert.equal(spec.aspect, '9:16');
  const [min, max] = spec.duration;
  assert.ok(min <= 25 && max >= 35, '现有 25–35s 的成片必须落进默认区间，否则等于要求重做产线');
});

test('YouTube 显式 long 才是横屏 1920×1080 / 60–90s', () => {
  const spec = resolveVideoSpec('youtube', { format: 'long' });
  assert.equal(spec.format, 'long');
  assert.equal(spec.width, 1920);
  assert.equal(spec.height, 1080);
  assert.deepEqual(spec.duration, [60, 90]);
});

test('YouTube 大小写/未知 format 都回落到 shorts（不许因为拼错就悄悄变横屏）', () => {
  assert.equal(resolveVideoSpec('YouTube', { format: 'LONG' }).format, 'long');
  assert.equal(resolveVideoSpec('youtube', { format: 'whatever' }).format, 'shorts');
  assert.equal(resolveVideoSpec('youtube', { format: '' }).format, 'shorts');
});

test('其它平台仍按 config/platforms.json 走（tiktok 竖屏 1080×1920，x 横屏 1920×1080）', () => {
  const tk = resolveVideoSpec('tiktok');
  assert.equal(tk.width, 1080);
  assert.equal(tk.height, 1920);
  const x = resolveVideoSpec('x');
  assert.equal(x.width, 1920);
  assert.equal(x.height, 1080);
});

test('未知平台给一个安全的竖屏默认值（不抛异常，界面别因为拼错白屏）', () => {
  const spec = resolveVideoSpec('nope');
  assert.equal(spec.width, 1080);
  assert.equal(spec.height, 1920);
  assert.deepEqual(spec.duration, [25, 35]);
});

test('classifyVideo：竖屏 30 秒 → Shorts，无告警', () => {
  const cls = classifyVideo({ width: 1080, height: 1920, durationSec: 30 }, resolveVideoSpec('youtube'));
  assert.equal(cls.verdict, 'shorts');
  assert.deepEqual(cls.warnings, []);
});

test('classifyVideo：横屏上传 YouTube → 告警说不会被当 Shorts（但不拦）', () => {
  const cls = classifyVideo({ width: 1920, height: 1080, durationSec: 70 }, resolveVideoSpec('youtube'));
  assert.equal(cls.verdict, 'long');
  assert.ok(cls.warnings.some((w) => w.includes('横屏')));
});

test('classifyVideo：竖屏但 4 分钟 → 超过 Shorts 上限要告警', () => {
  const cls = classifyVideo({ width: 1080, height: 1920, durationSec: 240 }, resolveVideoSpec('youtube'));
  assert.ok(cls.warnings.some((w) => w.includes('上限')));
});

test('classifyVideo：读不到分辨率 → unknown，给一条人话原因', () => {
  const cls = classifyVideo(null, resolveVideoSpec('youtube'));
  assert.equal(cls.verdict, 'unknown');
  assert.equal(cls.warnings.length, 1);
});

test('describeSpec：一行说清平台/形态/尺寸/时长', () => {
  assert.match(describeSpec(resolveVideoSpec('youtube')), /youtube\/shorts 1080×1920 9:16/);
  assert.match(describeSpec(resolveVideoSpec('tiktok')), /tiktok 1080×1920/);
});

test('YOUTUBE_FORMATS.shorts 的上限是 3 分钟（官方口径，别写成 60 秒把 90 秒的成片吓退）', () => {
  assert.equal(YOUTUBE_FORMATS.shorts.maxDurationSec, 180);
});
