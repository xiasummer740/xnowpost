/**
 * 探针 #5：用**正确选择器**（`like-button-view-model button`，aria「赞一下此视频」）
 * 在 Shorts 里真点一次赞，读回 aria-pressed / aria-label / 计数。
 *
 * 用法：$env:XNOWPOST_DATA_DIR="$env:APPDATA\xnowpost"; node scripts\_probe-yt-like-final.mjs YT01
 */
import { openFoxPage, closeFoxPage } from '../src/collector/foxpw.js';

const ENV = process.argv[2] || 'YT01';
const API = process.env.FOXPROFILE_API || '';
const page = (await openFoxPage(ENV, API, { visible: true })).page;
const log = (m) => console.log(m);

const READ = () => {
  const vids = [...document.querySelectorAll('video')].map((v) => {
    const r = v.getBoundingClientRect();
    const cx = r.x + r.width / 2;
    const cy = r.y + r.height / 2;
    return { inView: cx > 0 && cx < innerWidth && cy > 0 && cy < innerHeight && r.width > 100, paused: v.paused, t: Math.round(v.currentTime * 10) / 10, cx: Math.round(cx), cy: Math.round(cy) };
  });
  const v = vids.find((x) => x.inView) || vids[0] || null;
  const btn = document.querySelector('like-button-view-model button');
  let like = null;
  if (btn) {
    const r = btn.getBoundingClientRect();
    like = {
      aria: String(btn.getAttribute('aria-label') || ''),
      pressed: btn.getAttribute('aria-pressed'),
      cx: Math.round(r.x + r.width / 2),
      cy: Math.round(r.y + r.height / 2),
      disabled: btn.disabled === true,
      ariaDisabled: btn.getAttribute('aria-disabled'),
    };
  }
  return { video: v, like, url: location.href };
};

try {
  await page.goto('https://www.youtube.com/shorts/', { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => {});
  await page.waitForTimeout(8000);
  for (let i = 0; i < 4; i++) {
    const st = await page.evaluate(READ).catch(() => null);
    if (st?.video && !st.video.paused && st.video.t > 0) break;
    if (st?.video) await page.mouse.click(st.video.cx, st.video.cy).catch(() => {});
    await page.waitForTimeout(2500);
  }
  const before = await page.evaluate(READ).catch(() => null);
  log(`点前: video=${JSON.stringify(before?.video)} like=${JSON.stringify(before?.like)}`);

  if (before?.like) {
    await page.mouse.move(before.like.cx, before.like.cy).catch(() => {});
    await page.waitForTimeout(150);
    await page.mouse.click(before.like.cx, before.like.cy).catch(() => {});
    await page.waitForTimeout(2500);
    const after = await page.evaluate(READ).catch(() => null);
    log(`鼠标 click 后: like=${JSON.stringify(after?.like)} video=${JSON.stringify(after?.video)}`);
  }
  await page.screenshot({ path: 'output/_diag/yt-like-final.png' }).catch(() => {});
} finally {
  try { await closeFoxPage(ENV, API); } catch { /* ignore */ }
  process.exit(0);
}
