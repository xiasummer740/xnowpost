/**
 * 一次性探针：INS10 到底为什么"Reels 第一条没能播放"（是账号要验证，还是脚本/选择器问题）。
 *
 * 用法：$env:XNOWPOST_DATA_DIR="$env:APPDATA\xnowpost"; node scripts\_probe-ins10-reels.mjs INS10
 * 产物：output/_diag/ins10-reels.json + ins10-reels.png
 */
import fs from 'node:fs';
import path from 'node:path';
import { openFoxPage, closeFoxPage } from '../src/collector/foxpw.js';

const ENV = process.argv[2] || 'INS10';
const API = process.env.FOXPROFILE_API || '';
const OUT = path.resolve('output', '_diag');
fs.mkdirSync(OUT, { recursive: true });
const page = (await openFoxPage(ENV, API, { visible: true })).page;
const report = { env: ENV, at: new Date().toISOString() };
try {
  await page.goto('https://www.instagram.com/reels/', { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch((e) => { report.gotoError = String(e.message || e).slice(0, 120); });
  await page.waitForTimeout(9000);
  report.state = await page.evaluate(() => {
    const t = String(document.body.innerText || '').replace(/\s+/g, ' ');
    const vids = [...document.querySelectorAll('video')].map((v) => ({ paused: v.paused, t: Math.round(v.currentTime * 10) / 10, w: Math.round(v.getBoundingClientRect().width) }));
    return {
      url: location.href,
      title: document.title,
      videoCount: vids.length,
      videos: vids.slice(0, 5),
      challenge: /confirm you're human|are you human|请确认|验证|verify it'?s you|challenge/i.test(t),
      loginWall: /log in|登录|sign up|注册/i.test(t) && !/reels/i.test(t) ? true : false,
      head: t.slice(0, 500),
    };
  }).catch((e) => ({ error: String(e.message || e).slice(0, 120) }));

  // 试着点一下视频中心（和养号脚本一样的起播方式）
  const c = await page.evaluate(() => {
    const el = [...document.querySelectorAll('video')].find((x) => x.getBoundingClientRect().width > 100);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { cx: Math.round(r.x + r.width / 2), cy: Math.round(r.y + r.height / 2) };
  }).catch(() => null);
  if (c) {
    await page.mouse.click(c.cx, c.cy).catch(() => {});
    await page.waitForTimeout(3500);
  }
  report.afterClick = await page.evaluate(() => {
    const v = document.querySelector('video');
    return v ? { paused: v.paused, t: Math.round(v.currentTime * 10) / 10 } : null;
  }).catch(() => null);

  await page.screenshot({ path: path.join(OUT, 'ins10-reels.png') }).catch(() => {});
  console.log(JSON.stringify({ url: report.state?.url, challenge: report.state?.challenge, videoCount: report.state?.videoCount, afterClick: report.afterClick, head: report.state?.head?.slice(0, 240) }, null, 2));
} finally {
  fs.writeFileSync(path.join(OUT, 'ins10-reels.json'), JSON.stringify(report, null, 2), 'utf-8');
  try { await closeFoxPage(ENV, API); } catch { /* ignore */ }
  process.exit(0);
}
