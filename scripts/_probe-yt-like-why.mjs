/**
 * 一次性探针 #3：点赞为什么点不动。
 * 已知：Shorts 的点赞按钮 = `button[aria-pressed]`（aria「与另外 N 人一起顶此视频」），
 * 但 DOM click / 鼠标坐标 click 之后计数与 aria-pressed 都不变。
 * 这次带上「先确保在播」「读 disabled」「DOM click 后等 6 秒」「派发 pointerdown/up」四组对照。
 *
 * 用法：$env:XNOWPOST_DATA_DIR="$env:APPDATA\xnowpost"; node scripts\_probe-yt-like-why.mjs YT01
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
  const v = vids.find((x) => x.inView) || null;
  const btn = [...document.querySelectorAll('button[aria-pressed]')].find((el) => /顶|like/i.test(String(el.getAttribute('aria-label') || '')));
  let like = null;
  if (btn) {
    const r = btn.getBoundingClientRect();
    like = {
      aria: String(btn.getAttribute('aria-label') || ''),
      pressed: btn.getAttribute('aria-pressed'),
      disabled: btn.disabled === true,
      ariaDisabled: btn.getAttribute('aria-disabled'),
      cx: Math.round(r.x + r.width / 2),
      cy: Math.round(r.y + r.height / 2),
      tag: btn.tagName.toLowerCase(),
      cls: String(btn.className || '').slice(0, 60),
    };
  }
  return { video: v, like, url: location.href };
};

try {
  await page.goto('https://www.youtube.com/shorts/', { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => {});
  await page.waitForTimeout(8000);

  // ① 起播：点视频中心一次，然后确认 currentTime 在走
  for (let i = 0; i < 4; i++) {
    const st = await page.evaluate(READ).catch(() => null);
    if (st?.video && !st.video.paused && st.video.t > 0) { log(`起播 OK: t=${st.video.t}`); break; }
    if (st?.video) { await page.mouse.click(st.video.cx, st.video.cy).catch(() => {}); }
    await page.waitForTimeout(2500);
    if (i === 3) {
      log('⚠️ 4 次点击都没起播（autoplay 被拦？）');
      await page.keyboard.press('ArrowDown').catch(() => {});
      await page.waitForTimeout(3000);
    }
  }

  const before = await page.evaluate(READ).catch(() => null);
  log(`点前: video=${JSON.stringify(before?.video)} like=${JSON.stringify(before?.like)}`);

  // ② DOM click，等 6 秒（异步提交）
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll('button[aria-pressed]')].find((el) => /顶|like/i.test(String(el.getAttribute('aria-label') || '')));
    if (btn) btn.click();
  }).catch(() => {});
  await page.waitForTimeout(6000);
  const afterDom = await page.evaluate(READ).catch(() => null);
  log(`DOM click +6s: like=${JSON.stringify(afterDom?.like)} video=${JSON.stringify(afterDom?.video)}`);

  // ③ 派发 pointerdown / pointerup / mouseup（真实输入事件的形状）
  const dispatched = await page.evaluate(() => {
    const btn = [...document.querySelectorAll('button[aria-pressed]')].find((el) => /顶|like/i.test(String(el.getAttribute('aria-label') || '')));
    if (!btn) return false;
    const r = btn.getBoundingClientRect();
    const opts = { bubbles: true, cancelable: true, composed: true, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2, pointerId: 1, pointerType: 'mouse', button: 0, buttons: 1 };
    btn.dispatchEvent(new PointerEvent('pointerdown', opts));
    btn.dispatchEvent(new MouseEvent('mousedown', opts));
    btn.dispatchEvent(new PointerEvent('pointerup', { ...opts, buttons: 0 }));
    btn.dispatchEvent(new MouseEvent('mouseup', { ...opts, buttons: 0 }));
    btn.dispatchEvent(new MouseEvent('click', { ...opts, buttons: 0 }));
    return true;
  }).catch(() => false);
  await page.waitForTimeout(5000);
  const afterDispatch = await page.evaluate(READ).catch(() => null);
  log(`派发 pointer 事件(${dispatched}) +5s: like=${JSON.stringify(afterDispatch?.like)}`);

  // ④ 键盘路径：Tab 聚焦 + Enter
  await page.mouse.click(640, 120).catch(() => {});   // 先把焦点从视频移开（点空白）
  await page.keyboard.press('Tab').catch(() => {});
  await page.waitForTimeout(400);
  await page.keyboard.press('Enter').catch(() => {});
  await page.waitForTimeout(3000);
  const afterKey = await page.evaluate(READ).catch(() => null);
  log(`Tab+Enter: like=${JSON.stringify(afterKey?.like)}`);
} finally {
  try { await closeFoxPage(ENV, API); } catch { /* ignore */ }
  process.exit(0);
}
