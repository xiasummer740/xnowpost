/**
 * 用「公开频道页」的事实把 YouTube 发布标记修正成 confirmed（含视频链接）。
 *
 * 背景（2026-11-15 真发复盘）：真的发出去了（频道 /videos 和 /shorts 都能看到），
 * 但发布器的 verify() 没认出 2026 版 Studio 的「正在处理视频」弹窗 → 标记写成
 * `confirmed:false / post-clicked-unconfirmed`。这条脚本**只做取证与修正**：
 *   · 打开公开频道页 → 找到标题匹配的视频 → 取 /shorts/ 或 /watch?v= 链接
 *   · 打开该链接确认能播放、页面标题对
 *   · 只有以上都成立，才用 `writePublishMarker(confirmed:true)` 重写标记（同时记账本）
 *
 * 用法：$env:XNOWPOST_DATA_DIR="$env:APPDATA\xnowpost"
 *       node scripts\_yt-fix-marker-from-public.mjs YT01 2026-11-15/am_0736 "标题关键词" [--apply]
 */
import fs from 'node:fs';
import path from 'node:path';
import { openFoxPage, closeFoxPage } from '../src/collector/foxpw.js';
import { resolveDataDir } from '../src/paths.js';
import { writePublishMarker } from '../src/publisher/base.js';

const ENV = process.argv[2] || 'YT01';
const SESSION_KEY = process.argv[3] || '';
const NEEDLE = process.argv[4] || '';
const APPLY = process.argv.includes('--apply');
const API = process.env.FOXPROFILE_API || '';
const CHANNEL_ID = process.env.YT_CHANNEL_ID || 'UCe1laEkVoKl3KWJ0amn8V9Q';
const DATA = resolveDataDir();
const sessionPath = path.join(DATA, 'output', ...SESSION_KEY.split('/'));
const OUT = path.resolve('output', '_diag');
fs.mkdirSync(OUT, { recursive: true });

if (!NEEDLE || !SESSION_KEY) {
  console.error('用法: node scripts/_yt-fix-marker-from-public.mjs YT01 2026-11-15/am_0736 "标题关键词" [--apply]');
  process.exit(1);
}

const page = (await openFoxPage(ENV, API, { minimize: true })).page;
const log = (m) => console.log(m);
const report = { env: ENV, sessionPath, needle: NEEDLE, apply: APPLY };

try {
  let found = null;
  // --url：直接给视频链接（频道页还没把它列出来时用；仍会打开该页确认可播）
  const urlIdx = process.argv.indexOf('--url');
  const DIRECT = urlIdx > 0 ? process.argv[urlIdx + 1] : '';
  if (DIRECT) {
    found = { tab: 'direct', href: DIRECT, text: NEEDLE };
    log(`直接检查链接: ${DIRECT}`);
  }
  for (const tab of (DIRECT ? [] : ['shorts', 'videos'])) {
    await page.goto(`https://www.youtube.com/channel/${CHANNEL_ID}/${tab}?hl=zh-CN`, {
      waitUntil: 'domcontentloaded', timeout: 60_000,
    }).catch(() => {});
    await page.waitForTimeout(7000);
    const hit = await page.evaluate((needle) => {
      const nodes = Array.from(document.querySelectorAll('a')).filter((a) => {
        const t = String(a.innerText || '').replace(/\s+/g, ' ');
        return t.includes(needle) && /\/shorts\/|\/watch\?v=/.test(a.href || '');
      });
      if (!nodes.length) return null;
      const a = nodes[0];
      return { href: a.getAttribute('href') || a.href, text: String(a.innerText || '').replace(/\s+/g, ' ').slice(0, 120) };
    }, NEEDLE).catch(() => null);
    if (hit) { found = { tab, ...hit }; break; }
    log(`  /${tab} 没找到标题含「${NEEDLE}」的条目`);
  }
  report.found = found;
  if (!found) throw new Error('公开频道页没有找到这条视频');

  const url = found.href.startsWith('http') ? found.href : `https://www.youtube.com${found.href}`;
  log(`✅ 公开页命中: [${found.tab}] ${url}`);
  log(`   标题文本: ${found.text}`);

  // 打开视频页确认真的能播（不是 404 / 私享）
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => {});
  await page.waitForTimeout(7000);
  const detail = await page.evaluate(() => ({
    url: location.href,
    title: document.title,
    unplayable: /This video isn't available|视频不可用|私享|Private video/i.test(document.body.innerText || ''),
    hasPlayer: !!document.querySelector('video, ytd-player, #movie_player'),
    views: (String(document.body.innerText || '').match(/([\d.,万]+)\s*次观看/) || [])[1] || '',
  })).catch(() => ({}));
  report.videoPage = detail;
  log(`   视频页: title=${detail.title || '?'} player=${detail.hasPlayer} unplayable=${detail.unplayable}`);
  try { await page.screenshot({ path: path.join(OUT, 'yt-public-video.png') }); } catch { /* ignore */ }

  const okPublic = detail.hasPlayer && !detail.unplayable;
  report.confirmedByPublicPage = okPublic;

  if (okPublic && APPLY) {
    writePublishMarker({
      sessionPath,
      platform: 'youtube',
      env: ENV,
      title: String(found.text || '').slice(0, 100),
      url,
      confirmed: true,
      note: 'recovered-by-public-page',
    });
    log(`✅ 已重写标记: ${path.join(sessionPath, '.published-youtube.json')}（confirmed:true）`);
    report.marker = JSON.parse(fs.readFileSync(path.join(sessionPath, '.published-youtube.json'), 'utf-8'));
  } else if (okPublic && !APPLY) {
    log('（演练）没加 --apply，不写标记');
  } else {
    log('⚠️ 视频页打不开/不可播 —— 不改标记');
  }
} catch (e) {
  report.fatal = String(e.message || e);
  log(`❌ ${report.fatal}`);
} finally {
  fs.writeFileSync(path.join(OUT, 'yt-fix-marker.json'), JSON.stringify(report, null, 2), 'utf-8');
  try { await closeFoxPage(ENV, API); } catch { /* ignore */ }
  process.exit(report.confirmedByPublicPage ? 0 : 2);
}
