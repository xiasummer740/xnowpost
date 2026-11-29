/**
 * 一次性探针：把 YouTube Studio 首页的 innerText **按行**打出来。
 *
 * 为什么需要（2026-11-15）：`yt-profile-sync` 能读到「当前订阅人数 0」，但「观看次数」读不到
 * （落盘是 `views: null`）。日志里我把换行压成空格了，看不出真实分行 —— 只能靠这个探针。
 *
 * 用法：$env:XNOWPOST_DATA_DIR="$env:APPDATA\xnowpost"; node scripts/_probe-yt-text.mjs YT01
 * 产物：output/_diag/yt-studio-text.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { openFoxPage, closeFoxPage } from '../src/collector/foxpw.js';

const ENV = process.argv[2] || 'YT01';
const API = process.env.FOXPROFILE_API || '';
const OUT = path.resolve('output/_diag');
fs.mkdirSync(OUT, { recursive: true });

const page = (await openFoxPage(ENV, API, { minimize: true })).page;
try {
  await page.goto('https://studio.youtube.com/?hl=zh-CN', { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => {});
  await page.waitForTimeout(10_000);
  const data = await page.evaluate(() => {
    const lines = String(document.body.innerText || '').split('\n');
    // 频道分析卡片里那几个数的原始结构（含所在的 DOM 层级）
    const cards = Array.from(document.querySelectorAll('ytcp-analytics-overview-card, ytcp-ve, #analytics-overview, ytcd-analytics-card'))
      .slice(0, 12)
      .map((el) => ({
        tag: el.tagName.toLowerCase(),
        id: el.id || '',
        lines: String(el.innerText || '').split('\n').slice(0, 12),
      }));
    return { url: location.href, lines, cards };
  }).catch((e) => ({ error: String(e.message || e) }));
  fs.writeFileSync(path.join(OUT, 'yt-studio-text.json'), JSON.stringify(data, null, 2), 'utf-8');
  const idx = (data.lines || []).findIndex((l) => /订阅|观看/.test(l));
  console.log(`url=${data.url}`);
  console.log('lines 前 40 行（从第一个指标附近开始）:');
  console.log(JSON.stringify((data.lines || []).slice(Math.max(0, idx), Math.max(0, idx) + 40), null, 1));
  console.log(`cards=${(data.cards || []).length}`);
} finally {
  try { await closeFoxPage(ENV, API); } catch { /* ignore */ }
  process.exit(0);
}
