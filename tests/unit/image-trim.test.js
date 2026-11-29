/**
 * 生图底图去水印（2026-11-04 用户口径「不能有上游信息，自己生图」）
 *
 * 硅基流动 Kolors 返回的图右下角自带「AI 生成」水印。封面卡就是拿这张底图做的，
 * 于是成片第一秒右下角挂着三个字（实拍验收时截图里看得清清楚楚）。
 * 这里守的是：裁掉底部水印条、输出尺寸不变、底部不再残留白色水印。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createCanvas, loadImage } from '@napi-rs/canvas';

import { trimAiWatermarkForTest } from '../../src/engine/image.js';

async function buildFake() {
  const W = 120, H = 240;
  const c = createCanvas(W, H);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#336699';
  ctx.fillRect(0, 0, W, H);
  // 底部 6%（14px）画一条"水印白条"，模拟 Kolors 的「AI 生成」
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, H - 14, W, 14);
  return { W, H, buf: await c.encode('png') };
}

describe('trimAiWatermark', () => {
  test('尺寸不变（否则封面/分镜尺寸对不上）', async () => {
    const { W, H, buf } = await buildFake();
    const out = await trimAiWatermarkForTest(buf, W, H);
    const img = await loadImage(out);
    assert.equal(img.width, W);
    assert.equal(img.height, H);
  });

  test('底部水印条被裁掉（放大后底部是画面内容，不是白色）', async () => {
    const { W, H, buf } = await buildFake();
    const out = await trimAiWatermarkForTest(buf, W, H);
    const img = await loadImage(out);
    const c = createCanvas(W, H);
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0);
    // 取底部中间一行 + 右下角（水印实际位置）
    for (const [x, y] of [[W / 2, H - 3], [W - 8, H - 6], [W - 8, H - 20]]) {
      const d = ctx.getImageData(Math.round(x), Math.round(y), 1, 1).data;
      const white = d[0] > 250 && d[1] > 250 && d[2] > 250;
      assert.equal(white, false, `(${x},${y}) 仍是白色，水印没去干净`);
    }
  });

  test('画面主体（左上角）还是原来的颜色，没被裁没', async () => {
    const { W, H, buf } = await buildFake();
    const out = await trimAiWatermarkForTest(buf, W, H);
    const img = await loadImage(out);
    const c = createCanvas(W, H);
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(4, 4, 1, 1).data;
    assert.ok(d[2] > 100, `左上角应仍是原画面（蓝），实际 rgb=${d[0]},${d[1]},${d[2]}`);
  });
});
