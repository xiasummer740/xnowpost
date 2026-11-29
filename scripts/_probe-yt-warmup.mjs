/**
 * 一次性探针：把 YouTube 首页 / Shorts 播放页的真实结构打出来，给 `yt-warmup.mjs` 定选择器。
 *
 * 只看不点（除了"点开第一条"和"按一下 ↓"），不点赞、不订阅。
 *
 * 用法：$env:XNOWPOST_DATA_DIR="$env:APPDATA\xnowpost"; node scripts\_probe-yt-warmup.mjs YT01
 * 产物：output/_diag/yt-warmup-probe.json + yt-warmup-home.png / yt-warmup-shorts.png
 */
import fs from 'node:fs';
import path from 'node:path';
import { openFoxPage, closeFoxPage } from '../src/collector/foxpw.js';

const ENV = process.argv[2] || 'YT01';
const API = process.env.FOXPROFILE_API || '';
const OUT = path.resolve('output', '_diag');
fs.mkdirSync(OUT, { recursive: true });
const page = (await openFoxPage(ENV, API, { minimize: true })).page;
const log = (m) => console.log(m);
const report = { env: ENV, at: new Date().toISOString() };
const shot = async (n) => { try { await page.screenshot({ path: path.join(OUT, n) }); } catch { /* ignore */ } };

/** 读当前视口里那条视频（真播的那条） */
const READ_VIDEO = () => {
  const list = [...document.querySelectorAll('video')].map((v) => {
    const r = v.getBoundingClientRect();
    const cx = r.x + r.width / 2;
    const cy = r.y + r.height / 2;
    return {
      inView: cx > 0 && cx < innerWidth && cy > 0 && cy < innerHeight && r.width > 100,
      paused: v.paused,
      t: Math.round(v.currentTime * 10) / 10,
      dur: Number.isFinite(v.duration) ? Math.round(v.duration) : null,
      muted: v.muted,
      cx: Math.round(cx), cy: Math.round(cy),
      src: String(v.currentSrc || v.src || '').slice(0, 120),
    };
  });
  const v = list.find((x) => x.inView) || list[0] || null;
  return { video: v, count: list.length, url: location.href, title: document.title };
};

try {
  // ── ① 首页
  await page.goto('https://www.youtube.com/?hl=zh-CN&gl=US', { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => {});
  await page.waitForTimeout(9000);
  report.home = await page.evaluate(() => {
    const items = [...document.querySelectorAll('ytd-rich-item-renderer')].map((el) => {
      const a = el.querySelector('a#thumbnail, a#video-title-link, a[href*="/watch?v="], a[href*="/shorts/"]');
      return {
        title: String(el.querySelector('#video-title, #video-title-link, yt-formatted-string#video-title')?.innerText || el.innerText || '')
          .replace(/\s+/g, ' ').trim().slice(0, 80),
        href: a ? String(a.getAttribute('href') || '') : '',
      };
    }).filter((x) => x.href);
    return {
      url: location.href,
      title: document.title,
      count: items.length,
      items: items.slice(0, 8),
      hasConsent: /Before you continue|接受所有|同意/.test(document.body.innerText || ''),
      head: String(document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 400),
    };
  }).catch((e) => ({ error: String(e.message || e) }));
  log(`首页: ${report.home?.count ?? '?'} 个可点条目；consent=${report.home?.hasConsent}`);
  for (const it of (report.home?.items || [])) log(`  · ${it.href}  ${it.title}`);
  await shot('yt-warmup-home.png');

  // ── ② 点开第一条 **普通视频**（watch 页）
  const watchHref = (report.home?.items || []).find((x) => /\/watch\?v=/.test(x.href))?.href || '';
  if (watchHref) {
    await page.goto(`https://www.youtube.com${watchHref}`, { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => {});
    await page.waitForTimeout(9000);
    report.watch = await page.evaluate(READ_VIDEO).catch(() => ({}));
    report.watchButtons = await page.evaluate(() => {
      const pick = (sel) => {
        const el = document.querySelector(sel);
        return el ? { aria: el.getAttribute('aria-label') || '', pressed: el.getAttribute('aria-pressed'), text: String(el.innerText || '').replace(/\s+/g, ' ').slice(0, 30) } : null;
      };
      return { like: pick('#like-button, ytd-toggle-button-renderer#like-button'), subscribe: pick('#subscribe-button, ytd-subscribe-button-renderer'), menu: pick('#menu') };
    }).catch(() => ({}));
    log(`watch: paused=${report.watch?.video?.paused} t=${report.watch?.video?.t} dur=${report.watch?.video?.dur}`);
    log(`  like=${JSON.stringify(report.watchButtons?.like)} subscribe=${JSON.stringify(report.watchButtons?.subscribe)}`);
  } else {
    log('⚠️ 首页没有普通视频（watch?v=），只看到 Shorts');
  }

  // ── ③ Shorts 播放页
  const shortsHref = (report.home?.items || []).find((x) => /\/shorts\//.test(x.href))?.href || '';
  const shortsUrl = shortsHref ? `https://www.youtube.com${shortsHref}` : 'https://www.youtube.com/shorts';
  await page.goto(shortsUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => {});
  await page.waitForTimeout(8000);
  report.shorts = await page.evaluate(READ_VIDEO).catch(() => ({}));
  report.shortsDom = await page.evaluate(() => {
    const btns = [...document.querySelectorAll('ytd-reel-video-renderer button, #navigation-button-down, #navigation-button-up, #like-button, #dislike-button, #subscribe-button, ytd-shorts button')]
      .slice(0, 24)
      .map((el) => ({ id: el.id || '', aria: el.getAttribute('aria-label') || '', text: String(el.innerText || '').replace(/\s+/g, ' ').slice(0, 20) }));
    const reels = document.querySelectorAll('ytd-reel-video-renderer').length;
    return { reels, buttons: btns, url: location.href, title: document.title };
  }).catch((e) => ({ error: String(e.message || e) }));
  log(`shorts: reels=${report.shortsDom?.reels} paused=${report.shorts?.video?.paused} t=${report.shorts?.video?.t} dur=${report.shorts?.video?.dur}`);
  log(`  url=${report.shortsDom?.url}`);
  for (const b of (report.shortsDom?.buttons || [])) log(`  btn ${b.id || '-'} aria=${b.aria} text=${b.text}`);
  await shot('yt-warmup-shorts.png');

  // ── ④ 按 ↓ 看能不能翻到下一条 Short
  const before = report.shorts?.video ? { url: report.shortsDom?.url, src: report.shorts.video.src } : {};
  await page.keyboard.press('ArrowDown').catch(() => {});
  await page.waitForTimeout(3000);
  report.afterArrowDown = await page.evaluate(READ_VIDEO).catch(() => ({}));
  log(`按 ↓ 之后: url=${report.afterArrowDown?.url} paused=${report.afterArrowDown?.video?.paused} t=${report.afterArrowDown?.video?.t}`);
  log(`  src 变化: ${before.src !== report.afterArrowDown?.video?.src}`);
} catch (e) {
  report.fatal = String(e.stack || e.message || e);
} finally {
  fs.writeFileSync(path.join(OUT, 'yt-warmup-probe.json'), JSON.stringify(report, null, 2), 'utf-8');
  log(`\n报告: ${path.join(OUT, 'yt-warmup-probe.json')}`);
  try { await closeFoxPage(ENV, API); } catch { /* ignore */ }
  process.exit(0);
}
