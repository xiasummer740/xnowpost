/**
 * 检查 YT01 频道「内容」页 + 公开频道页：确认 am_0736 那条到底发出去没有、状态是什么。
 *
 * 为什么要有它（2026-11-15 真发复盘）：发布器 verify() 只认「视频已发布」这句文案，
 * 而 2026 版 Studio 发布成功给的是「正在处理视频」弹窗 → 真实发出去了却被记成未确认。
 * 这条脚本独立取证（Studio 内容页 + 公开频道页），不依赖发布器的判断。
 *
 * 用法：$env:XNOWPOST_DATA_DIR="$env:APPDATA\xnowpost"; node scripts\_yt-check-published.mjs YT01 "关键词"
 */
import fs from 'node:fs';
import path from 'node:path';
import { openFoxPage, closeFoxPage } from '../src/collector/foxpw.js';

const ENV = process.argv[2] || 'YT01';
const NEEDLE = process.argv[3] || '';
const API = process.env.FOXPROFILE_API || '';
const OUT = path.resolve('output', '_diag');
fs.mkdirSync(OUT, { recursive: true });
const CHANNEL_ID = process.env.YT_CHANNEL_ID || 'UCe1laEkVoKl3KWJ0amn8V9Q';

const page = (await openFoxPage(ENV, API, { visible: true })).page;
const log = (m) => console.log(m);
const report = {};

try {
  // ── ① Studio 内容页
  await page.goto(`https://studio.youtube.com/channel/${CHANNEL_ID}/videos/upload?hl=zh-CN`, {
    waitUntil: 'domcontentloaded', timeout: 60_000,
  }).catch((e) => log(`⚠️ 内容页加载超时: ${String(e.message || e).slice(0, 80)}`));
  await page.waitForTimeout(12_000);
  report.rows = await page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll('ytcp-video-row, ytr-video-row'));
    return rows.map((r) => {
      const q = (s) => r.querySelector(s);
      const a = q('#video-title, a#video-title') || Array.from(r.querySelectorAll('a')).find((x) => /watch|shorts/.test(x.href || ''));
      const cells = Array.from(r.querySelectorAll('td, .tablecell')).map((c) => String(c.innerText || '').replace(/\s+/g, ' ').trim()).filter(Boolean);
      return {
        title: String(q('#video-title, .video-title')?.innerText || '').replace(/\s+/g, ' ').trim(),
        href: a ? String(a.getAttribute('href') || a.href || '') : '',
        cells: cells.slice(0, 8),
      };
    });
  }).catch((e) => ({ error: String(e.message || e).slice(0, 100) }));
  log(`Studio 内容页 ${Array.isArray(report.rows) ? report.rows.length : 0} 行`);
  for (const r of (Array.isArray(report.rows) ? report.rows : [])) log(`  · ${r.title} | ${r.cells.join(' / ')}`);
  try { await page.screenshot({ path: path.join(OUT, 'yt-content-check.png') }); } catch { /* ignore */ }

  // ── ② 公开频道页（Shorts 标签 + 视频标签）
  report.public = {};
  for (const tab of ['videos', 'shorts']) {
    const url = `https://www.youtube.com/channel/${CHANNEL_ID}/${tab}?hl=zh-CN`;
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => {});
    await page.waitForTimeout(7000);
    report.public[tab] = await page.evaluate(() => {
      const items = Array.from(document.querySelectorAll('ytd-rich-item-renderer, ytd-grid-video-renderer, ytd-video-renderer'))
        .map((el) => String(el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 120))
        .filter(Boolean);
      const canonical = document.querySelector('link[rel="canonical"]')?.href || '';
      return { url: location.href, canonical, count: items.length, items: items.slice(0, 10), head: String(document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 300) };
    }).catch((e) => ({ error: String(e.message || e).slice(0, 100) }));
    log(`公开页 /${tab}: ${report.public[tab].count ?? '?'} 个条目`);
    for (const it of (report.public[tab].items || [])) log(`  · ${it}`);
    try { await page.screenshot({ path: path.join(OUT, `yt-public-${tab}.png`) }); } catch { /* ignore */ }
  }

  if (NEEDLE) {
    const hit = (report.public.videos?.items || []).concat(report.public.shorts?.items || [])
      .find((t) => t.includes(NEEDLE));
    report.foundPublic = !!hit;
    log(`\n公开页命中关键词「${NEEDLE}」: ${hit ? '✅ 是' : '❌ 否'}`);
  }
} catch (e) {
  report.fatal = String(e.stack || e.message || e);
} finally {
  fs.writeFileSync(path.join(OUT, 'yt-published-check.json'), JSON.stringify(report, null, 2), 'utf-8');
  log(`\n报告: ${path.join(OUT, 'yt-published-check.json')}`);
  try { await closeFoxPage(ENV, API); } catch { /* ignore */ }
  process.exit(0);
}
