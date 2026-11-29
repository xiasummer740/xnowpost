/**
 * 探针 #4：Shorts **播放中**那一屏，点赞按钮到底长什么样。
 * 已知：暂停状态能读到 `button[aria-pressed]`（aria 顶此视频），但播放中就找不到了。
 *
 * 用法：$env:XNOWPOST_DATA_DIR="$env:APPDATA\xnowpost"; node scripts\_probe-yt-shorts-dom.mjs YT01
 * 产物：output/_diag/yt-shorts-dom.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { openFoxPage, closeFoxPage } from '../src/collector/foxpw.js';

const ENV = process.argv[2] || 'YT01';
const API = process.env.FOXPROFILE_API || '';
const OUT = path.resolve('output', '_diag');
fs.mkdirSync(OUT, { recursive: true });
const page = (await openFoxPage(ENV, API, { visible: true })).page;
const log = (m) => console.log(m);

const DUMP = () => {
  const vids = [...document.querySelectorAll('video')].map((v) => {
    const r = v.getBoundingClientRect();
    const cx = r.x + r.width / 2;
    const cy = r.y + r.height / 2;
    return { inView: cx > 0 && cx < innerWidth && cy > 0 && cy < innerHeight && r.width > 100, paused: v.paused, t: Math.round(v.currentTime * 10) / 10, cx: Math.round(cx), cy: Math.round(cy) };
  });
  const info = (el) => {
    const r = el.getBoundingClientRect();
    return {
      tag: el.tagName.toLowerCase(),
      id: el.id || '',
      aria: String(el.getAttribute('aria-label') || '').slice(0, 44),
      pressed: el.getAttribute('aria-pressed'),
      role: el.getAttribute('role') || '',
      text: String(el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 16),
      cx: Math.round(r.x + r.width / 2),
      cy: Math.round(r.y + r.height / 2),
      w: Math.round(r.width),
    };
  };
  const cands = [...document.querySelectorAll('button, yt-icon-button, yt-button-view-model, [role="button"], [aria-pressed]')]
    .map(info)
    .filter((x) => (x.aria || x.id || x.pressed !== null) && x.w > 0);
  return {
    video: vids.find((x) => x.inView) || null,
    likeById: ['#like-button', '#dislike-button', 'like-button-view-model button', 'ytd-reel-player-overlay-renderer #like-button']
      .map((sel) => ({ sel, hit: [...document.querySelectorAll(sel)].map(info) })),
    pressedAll: [...document.querySelectorAll('[aria-pressed]')].map(info),
    cands: cands.slice(0, 40),
    url: location.href,
  };
};

try {
  await page.goto('https://www.youtube.com/shorts/', { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => {});
  await page.waitForTimeout(8000);
  // 让它播起来
  for (let i = 0; i < 4; i++) {
    const d = await page.evaluate(DUMP).catch(() => null);
    if (d?.video && !d.video.paused && d.video.t > 0) break;
    if (d?.video) await page.mouse.click(d.video.cx, d.video.cy).catch(() => {});
    await page.waitForTimeout(2500);
  }
  // 把鼠标移到画面中间偏上（真人看视频时鼠标常悬在画面上），模拟真实状态
  await page.mouse.move(640, 300).catch(() => {});
  await page.waitForTimeout(1500);

  const dump1 = await page.evaluate(DUMP).catch(() => null);
  fs.writeFileSync(path.join(OUT, 'yt-shorts-dom.json'), JSON.stringify(dump1, null, 2), 'utf-8');
  log(`video=${JSON.stringify(dump1?.video)}`);
  log(`pressedAll=${JSON.stringify((dump1?.pressedAll || []).map((x) => [x.tag, x.id, x.aria, x.pressed]))}`);
  for (const g of dump1?.likeById || []) log(`  sel ${g.sel}: ${g.hit.length} 个 ${JSON.stringify(g.hit.map((h) => [h.tag, h.id, h.aria, h.pressed, h.cx, h.cy]))}`);
  log('--- 可见按钮里 aria 含 顶/like 的 ---');
  for (const c of (dump1?.cands || []).filter((x) => /顶|like|喜欢/i.test(x.aria))) log(`  ${c.tag} id=${c.id} aria=${c.aria} pressed=${c.pressed} @${c.cx},${c.cy}`);
  log('--- 全部候选（前 20） ---');
  for (const c of (dump1?.cands || []).slice(0, 20)) log(`  ${c.tag} id=${c.id || '-'} aria=${c.aria || '-'} pressed=${c.pressed} @${c.cx},${c.cy}`);
  await page.screenshot({ path: path.join(OUT, 'yt-shorts-dom.png') }).catch(() => {});
} finally {
  try { await closeFoxPage(ENV, API); } catch { /* ignore */ }
  process.exit(0);
}
