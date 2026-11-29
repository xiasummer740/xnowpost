/**
 * 一次性探针：在 Shorts 页真点一次「点赞」，把点击前后的按钮状态打出来。
 * 2026-11-15 第二次养号实测：找到了点赞按钮，但点了之后 aria-pressed 没翻成 true。
 *
 * 用法：$env:XNOWPOST_DATA_DIR="$env:APPDATA\xnowpost"; node scripts\_probe-yt-like-click.mjs YT01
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

const READ = () => {
  const vis = (el) => {
    const r = el.getBoundingClientRect();
    const cx = r.x + r.width / 2;
    const cy = r.y + r.height / 2;
    return { ok: cx > 0 && cx < innerWidth && cy > 0 && cy < innerHeight && r.width > 8, cx: Math.round(cx), cy: Math.round(cy), w: Math.round(r.width), h: Math.round(r.height) };
  };
  const out = { pressed: [], like: null, hit: '', video: null };
  for (const el of document.querySelectorAll('button[aria-pressed]')) {
    const p = vis(el);
    if (!p.ok) continue;
    out.pressed.push({ aria: String(el.getAttribute('aria-label') || '').slice(0, 50), pressed: el.getAttribute('aria-pressed'), cx: p.cx, cy: p.cy });
  }
  const el = [...document.querySelectorAll('button[aria-pressed]')].find((x) => /顶|like/i.test(String(x.getAttribute('aria-label') || '')));
  if (el) {
    const p = vis(el);
    out.like = { cx: p.cx, cy: p.cy, pressed: el.getAttribute('aria-pressed'), aria: String(el.getAttribute('aria-label') || '') };
    const hit = document.elementFromPoint(p.cx, p.cy);
    out.hit = hit ? `${hit.tagName.toLowerCase()}#${hit.id || ''}.${String(hit.className || '').slice(0, 30)}` : '';
  }
  const v = document.querySelector('video');
  out.video = v ? { paused: v.paused, t: Math.round(v.currentTime * 10) / 10 } : null;
  return out;
};

try {
  await page.goto('https://www.youtube.com/shorts/', { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => {});
  await page.waitForTimeout(8000);
  /**
   * 先翻到一条**真在播**的 Short 再试点赞。
   * 2026-11-15 实测：刚进 /shorts 的第一条经常 `paused=true / t=0`（可能还是广告），
   * 这种状态下点赞按钮点了完全没反应 —— 所以先 ↓ 到能播的那条。
   */
  for (let i = 0; i < 4; i++) {
    const st = await page.evaluate(READ).catch(() => null);
    if (st?.video && !st.video.paused && st.video.t > 0 && st.like) {
      log(`第 ${i + 1} 条已在播（t=${st.video.t}），开始试点赞`);
      break;
    }
    log(`第 ${i + 1} 条没在播（video=${JSON.stringify(st?.video)}），按 ↓ 换下一条`);
    await page.keyboard.press('ArrowDown').catch(() => {});
    await page.waitForTimeout(3500);
  }

  const before = await page.evaluate(READ).catch(() => null);
  log(`点前: like=${JSON.stringify(before?.like)} hit=${before?.hit} video=${JSON.stringify(before?.video)}`);

  if (before?.like) {
    // ① 直接 DOM click
    const domClicked = await page.evaluate(() => {
      const el = [...document.querySelectorAll('button[aria-pressed]')].find((x) => /顶|like/i.test(String(x.getAttribute('aria-label') || '')));
      if (!el) return false;
      el.click();
      return true;
    }).catch(() => false);
    await page.waitForTimeout(2000);
    const afterDom = await page.evaluate(READ).catch(() => null);
    log(`DOM click(${domClicked}) 后: like=${JSON.stringify(afterDom?.like)}`);

    // ② 真实鼠标坐标
    const target = afterDom?.like || before.like;
    await page.mouse.move(target.cx, target.cy).catch(() => {});
    await page.waitForTimeout(200);
    await page.mouse.click(target.cx, target.cy).catch(() => {});
    await page.waitForTimeout(2200);
    const afterMouse = await page.evaluate(READ).catch(() => null);
    log(`鼠标 click 后: like=${JSON.stringify(afterMouse?.like)} video=${JSON.stringify(afterMouse?.video)}`);
    for (const p of afterMouse?.pressed || []) log(`   pressed aria=${p.aria} val=${p.pressed}`);

    // ③ Playwright 元素级 click（locator.first().click()，FoxProfile 的 /page/pw 链）
    const loc = page.locator('button[aria-pressed]').first();
    const locOk = await loc.click({ timeout: 6000 }).then(() => true).catch((e) => { log(`   locator click 失败: ${String(e.message || e).slice(0, 80)}`); return false; });
    await page.waitForTimeout(2500);
    const afterLoc = await page.evaluate(READ).catch(() => null);
    log(`locator click(${locOk}) 后: like=${JSON.stringify(afterLoc?.like)} video=${JSON.stringify(afterLoc?.video)}`);

    // ④ 先按 Tab 把焦点交给页面，再用鼠标坐标点一次
    await page.keyboard.press('Tab').catch(() => {});
    await page.mouse.click(target.cx, target.cy).catch(() => {});
    await page.waitForTimeout(2200);
    const afterTab = await page.evaluate(READ).catch(() => null);
    log(`Tab+鼠标 click 后: like=${JSON.stringify(afterTab?.like)}`);
  }

  await page.screenshot({ path: path.join(OUT, 'yt-like-click.png') }).catch(() => {});
} finally {
  try { await closeFoxPage(ENV, API); } catch { /* ignore */ }
  process.exit(0);
}
