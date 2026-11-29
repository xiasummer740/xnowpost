import fs from "node:fs";
import { createCanvas, loadImage } from "canvas";
const f = process.argv[2];
const img = await loadImage(fs.readFileSync(f));
const c = createCanvas(img.width, img.height);
const ctx = c.getContext("2d");
ctx.drawImage(img, 0, 0);
const { data } = ctx.getImageData(0, 0, img.width, img.height);
// 每 20px 一条横带，统计"很亮的白像素"占比（字幕是白字+黑描边）
const H = img.height, W = img.width;
const bands = [];
for (let y0 = 0; y0 < H; y0 += 20) {
  let bright = 0, total = 0;
  for (let y = y0; y < Math.min(y0 + 20, H); y += 2) {
    for (let x = 0; x < W; x += 4) {
      const i = (y * W + x) * 4;
      const r = data[i], g = data[i+1], b = data[i+2];
      total++;
      if (r > 235 && g > 235 && b > 235) bright++;
    }
  }
  const pct = bright / Math.max(1, total);
  if (pct > 0.004) bands.push({ y0, y1: y0 + 20, pct: +(pct * 100).toFixed(2) });
}
console.log("画面里检测到的高亮文字带（白色像素占比 > 0.4%）：");
for (const b of bands) console.log(`  y ${String(b.y0).padStart(4)}–${String(b.y1).padEnd(4)}  ${b.pct}%`);
const safeTop = 269, safeBottom = 1920 - 672;
console.log(`\nIns 安全区: y ${safeTop} ~ ${safeBottom}`);
const out = bands.filter(b => b.y1 > safeBottom || b.y0 < safeTop);
console.log(out.length ? `⚠️ 有 ${out.length} 条文字带超出安全区` : "✅ 所有文字带都在安全区内");
