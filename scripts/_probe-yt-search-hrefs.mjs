/**
 * 一次性探针：搜索结果页里 `a#video-title` 的 href 到底是不是每条不同。
 * 2026-11-15 搜索养号首跑：3 条的 video id 全都是 FDoirvVEHMQ —— 要么 href 一样，要么 id 读错。
 * 用法：$env:XNOWPOST_DATA_DIR="$env:APPDATA\xnowpost"; node scripts\_probe-yt-search-hrefs.mjs YT01 "tiktok growth"
 */
import { openFoxPage, closeFoxPage } from '../src/collector/foxpw.js';

const ENV = process.argv[2] || 'YT01';
const KW = process.argv[3] || 'tiktok growth';
const page = (await openFoxPage(ENV, process.env.FOXPROFILE_API || '', { visible: true })).page;
try {
  const url = `https://www.youtube.com/results?hl=zh-CN&search_query=${encodeURIComponent(KW)}`;
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => {});
  await page.waitForTimeout(8000);
  const data = await page.evaluate(() => {
    const rows = [];
    for (const a of document.querySelectorAll('a#video-title, a#video-title-link, ytd-video-renderer a[href*="/watch?"]')) {
      rows.push({
        href: String(a.getAttribute('href') || '').slice(0, 90),
        id: (String(a.getAttribute('href') || '').match(/[?&]v=([\w-]+)/) || [])[1] || '',
        title: String(a.innerText || '').replace(/\s+/g, ' ').slice(0, 50),
      });
    }
    return { url: location.href, count: rows.length, uniq: new Set(rows.map((r) => r.id)).size, rows: rows.slice(0, 8) };
  }).catch((e) => ({ error: String(e.message || e) }));
  console.log(JSON.stringify(data, null, 2));
} finally {
  try { await closeFoxPage(ENV, process.env.FOXPROFILE_API || ''); } catch { /* ignore */ }
  process.exit(0);
}
