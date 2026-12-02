/**
 * Kolors 尺寸映射的回归测试
 *
 * 背景（2026-12-01）：硅基流动把 image_size 白名单收紧了，原来的 576x1024（9:16）
 * 和 1024x576（16:9）都被踢出，调用直接返回
 *   400 code 20015 Invalid image_size "576x1024"
 * 结果是 12-01 12:26 之后三个号的封面全部退回 Canvas 占位图
 * （11-02～11-30 整整 29 天零报错，属于服务商单方面变更）。
 *
 * 修法不是"把 576x1024 换成 720x1280"就完事，而是让映射**从白名单里按比例挑**，
 * 这样画布比例变化（9:16 / 4:5 / 3:4 / 1:1 / 16:9）都不会再撞墙。
 * 下面的 REMOTE_ALLOWED 是接口报错原文里列出的清单，服务商再改时这条会先炸。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toKolorsSizeForTest as toKolorsSize, KOLORS_SIZES } from '../../src/engine/image.js';

// 本地白名单
const LOCAL_ALLOWED = new Set(KOLORS_SIZES.map((c) => c.size));

// 服务商 2026-12-01 报错原文里给出的清单，一字不改
const REMOTE_ALLOWED = new Set(['1024x1024', '960x1280', '768x1024', '720x1440', '720x1280']);

test('9:16 竖屏（1080x1920，现有成片口径）→ 720x1280，比例完全一致', () => {
  // 1080/1920 = 0.5625，720/1280 = 0.5625，放大 1.5 倍正好铺满，不裁不补边
  assert.equal(toKolorsSize(1080, 1920), '720x1280');
});

test('3:4 竖屏（1080x1440）→ 960x1280，同为 3:4 时取面积大的', () => {
  assert.equal(toKolorsSize(1080, 1440), '960x1280');
});

test('IG 4:5（1080x1350）→ 960x1280，比 768x1024 画质好', () => {
  assert.equal(toKolorsSize(1080, 1350), '960x1280');
});

test('1:1（1080x1080）→ 1024x1024', () => {
  assert.equal(toKolorsSize(1080, 1080), '1024x1024');
});

test('16:9 横屏（1920x1080）→ 1024x1024：白名单没有横屏，退正方形再居中裁', () => {
  assert.equal(toKolorsSize(1920, 1080), '1024x1024');
});

test('再也不会返回被服务商踢掉的两个尺寸', () => {
  const canvasList = [[1080, 1920], [576, 1024], [1024, 576], [750, 1334], [1920, 1080]];
  for (const [w, h] of canvasList) {
    const size = toKolorsSize(w, h);
    assert.notEqual(size, '576x1024', `${w}x${h} 仍在返回已失效的 576x1024`);
    assert.notEqual(size, '1024x576', `${w}x${h} 仍在返回已失效的 1024x576`);
  }
});

test('任何画布比例都必须落在两家白名单的交集里（服务商再收紧时这条先炸）', () => {
  const canvasList = [
    [1080, 1920],  // 9:16 成片
    [1080, 1350],  // IG 4:5
    [1080, 1440],  // 3:4
    [1080, 1080],  // 1:1
    [1920, 1080],  // 16:9
    [1080, 2160],  // 1:2
    [540, 960],    // 9:16 小尺寸
    [1, 1],        // 极端
    [0, 0],        // 非法输入不许崩
    [-1, 100],     // 非法输入不许崩
    [NaN, NaN],    // 非法输入不许崩
  ];
  for (const [w, h] of canvasList) {
    const size = toKolorsSize(w, h);
    assert.ok(LOCAL_ALLOWED.has(size), `${w}x${h} → ${size} 不在本地白名单`);
    assert.ok(REMOTE_ALLOWED.has(size), `${w}x${h} → ${size} 不在服务商白名单`);
  }
});
