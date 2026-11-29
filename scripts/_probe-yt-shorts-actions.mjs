/**
 * 一次性探针：Shorts 播放页里「点赞 / 订阅」按钮的真实选择器。
 * 2026-11-15 第一次养号实测：`--likes 1` 一个赞都没点出去 —— 因为 READ_ACTIONS 找不到点赞按钮。
 *
 * 用法：$env:XNOWPOST_DATA_DIR="$env:APPDATA\xnowpost"; node scripts\_probe-yt-shorts-actions.mjs YT01
 * 产物：output/_diag/yt-shorts-actions.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { openFoxPage, closeFoxPage } from '../src/collector/foxpw.js';

const ENV = process.argv[2] || 'YT01';
const API = process.env.FOXPROFILE_API || '';
const OUT = path.resolve('output', '_diag');
fs.mkdirSync(OUT, { recursive: true });
const page = (await openFoxPage(ENV, API, { visible: true })).page;

try {
  await page.goto('https://www.youtube.com/?hl=zh-CN', { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => {});
  await page.waitForTimeout(6000);
  const href = await page.evaluate(() => {
    const a = [...document.querySelectorAll('a[href*="/shorts/"]')].find((x) => /\/shorts\/[\w-]{6,}/.test(x.getAttribute('href') || ''));
    return a ? a.getAttribute('href') : '';
  }).catch(() => '');
  await page.goto(href ? `https://www.youtube.com${href}` : 'https://www.youtube.com/shorts', {
    waitUntil: 'domcontentloaded', timeout: 60_000,
  }).catch(() => {});
  await page.waitForTimeout(8000);
  // 让它起播（和养号脚本一样：点一下视频本体）
  const v = await page.evaluate(() => {
    const el = [...document.querySelectorAll('video')].find((x) => {
      const r = x.getBoundingClientRect();
      return r.width > 100 && r.x + r.width / 2 > 0 && r.x + r.width / 2 < innerWidth;
    });
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { cx: Math.round(r.x + r.width / 2), cy: Math.round(r.y + r.height / 2) };
  }).catch(() => null);
  if (v) { await page.mouse.click(v.cx, v.cy).catch(() => {}); await page.waitForTimeout(2500); }

  const report = await page.evaluate(() => {
    const vis = (el) => {
      const r = el.getBoundingClientRect();
      const cx = r.x + r.width / 2;
      const cy = r.y + r.height / 2;
      return cx > 0 && cx < innerWidth && cy > 0 && cy < innerHeight && r.width > 8;
    };
    const info = (el) => ({
      tag: el.tagName.toLowerCase(),
      id: el.id || '',
      aria: String(el.getAttribute('aria-label') || '').slice(0, 50),
      pressed: el.getAttribute('aria-pressed'),
      text: String(el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 24),
      cls: String(el.className || '').slice(0, 50),
      cx: Math.round(el.getBoundingClientRect().x + el.getBoundingClientRect().width / 2),
      cy: Math.round(el.getBoundingClientRect().y + el.getBoundingClientRect().height / 2),
    });
    const pressed = [...document.querySelectorAll('[aria-pressed]')].filter(vis).map(info);
    const byId = ['#like-button', '#dislike-button', 'ytd-toggle-button-renderer', 'like-button-shape button',
      '#subscribe-button', 'ytd-subscribe-button-renderer', 'yt-subscribe-button-view-model button',
      'ytd-reel-player-overlay-renderer button'].flatMap((sel) => [...document.querySelectorAll(sel)].filter(vis).map((el) => ({ sel, ...info(el) })));
    const byAria = [...document.querySelectorAll('button')]
      .filter((el) => vis(el) && /顶|喜欢|like|订阅|subscribe/i.test(String(el.getAttribute('aria-label') || '') + ' ' + String(el.innerText || '')))
      .map(info);
    return {
      url: location.href,
      video: (() => { const el = document.querySelector('video'); return el ? { paused: el.paused, t: el.currentTime } : null; })(),
      pressed, byId, byAria,
    };
  }).catch((e) => ({ error: String(e.message || e) }));

  fs.writeFileSync(path.join(OUT, 'yt-shorts-actions.json'), JSON.stringify(report, null, 2), 'utf-8');
  console.log(`url=${report.url} video=${JSON.stringify(report.video)}`);
  console.log('--- aria-pressed ---');
  for (const p of report.pressed || []) console.log(`  ${p.tag} id=${p.id} aria=${p.aria} pressed=${p.pressed} text=${p.text}`);
  console.log('--- by id/selector ---');
  for (const p of report.byId || []) console.log(`  [${p.sel}] ${p.tag} id=${p.id} aria=${p.aria} pressed=${p.pressed} text=${p.text} @${p.cx},${p.cy}`);
  console.log('--- by aria ---');
  for (const p of report.byAria || []) console.log(`  ${p.tag} id=${p.id} aria=${p.aria} text=${p.text} @${p.cx},${p.cy}`);
  await page.screenshot({ path: path.join(OUT, 'yt-shorts-actions.png') }).catch(() => {});
} finally {
  try { await closeFoxPage(ENV, API); } catch { /* ignore */ }
  process.exit(0);
}
