/**
 * 读账号主页每条视频的播放数 —— 用来判断「播放量全 0」是内容问题还是账号被限流。
 *
 * 为什么必须看这个：analytics.db 里的 `views` 是「近 7 天播放」，窗口一滑就归零，
 * 分不清「新视频真没人看」和「老视频滑出窗口」。主页列表是逐条的、累计的，能定性。
 *
 * 用法：
 *   node scripts\_content-views.mjs --only TK01
 *   node scripts\_content-views.mjs --only TK01,TK03 --limit 12
 */
import fs from 'node:fs';
import path from 'node:path';
import { openFoxPage, closeFoxPage } from '../src/collector/foxpw.js';

const DATA = process.env.XNOWPOST_DATA_DIR || path.join(process.env.APPDATA || '.', 'xnowpost');
const argv = process.argv.slice(2);
const val = (k, d = '') => { const i = argv.indexOf(k); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const ONLY = val('--only', '').toUpperCase();
const LIMIT = Number(val('--limit', '12')) || 12;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const state = JSON.parse(fs.readFileSync(path.join(DATA, 'data', 'env-accounts.json'), 'utf8'));
const targets = ONLY ? ONLY.split(',').map((s) => s.trim()).filter(Boolean) : Object.keys(state);

const EXTRACT = () => {
  const items = [...document.querySelectorAll('[data-e2e="user-post-item"], div[class*="DivItemContainer"]')];
  const out = [];
  for (const it of items) {
    const v = it.querySelector('[data-e2e="video-views"], strong[class*="VideoCount"], span[class*="VideoCount"]');
    const link = it.querySelector('a[href*="/video/"]');
    const img = it.querySelector('img');
    out.push({
      views: v ? v.textContent.trim() : null,
      href: link ? link.getAttribute('href') : null,
      title: img ? (img.getAttribute('alt') || '') : '',
    });
  }
  return { count: items.length, items: out, url: location.href, bodyHead: document.body.innerText.slice(0, 200) };
};

for (const env of targets) {
  const rec = state[env];
  if (!rec || !rec.username) { console.log(`\n=== ${env}: 没有 username，跳过`); continue; }
  console.log(`\n=== ${env}  @${rec.username} ===`);
  let page;
  try {
    const r0 = await openFoxPage(env, undefined, { minimize: true });
    page = r0.page;
    await page.goto(`https://www.tiktok.com/@${rec.username}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await sleep(6000);
    // 往下滚两屏，触发懒加载
    for (let i = 0; i < 2; i++) {
      await page.evaluate(() => window.scrollBy(0, window.innerHeight * 1.5));
      await sleep(2000);
    }
    const r = await page.evaluate(EXTRACT);
    console.log(`  页面: ${r.url}`);
    console.log(`  抓到条目: ${r.count}`);
    const shown = r.items.slice(0, LIMIT);
    for (const [i, it] of shown.entries()) {
      console.log(`   ${String(i + 1).padStart(2)}. views=${String(it.views).padEnd(8)} ${(it.href || '').split('/video/')[1]?.slice(0, 20) || '?'}  ${(it.title || '').slice(0, 40)}`);
    }
    const numeric = shown.map((x) => {
      const s = String(x.views || '').toUpperCase();
      if (!s) return null;
      if (s.endsWith('K')) return Math.round(parseFloat(s) * 1000);
      if (s.endsWith('M')) return Math.round(parseFloat(s) * 1e6);
      return parseInt(s.replace(/[^\d]/g, ''), 10) || 0;
    }).filter((x) => x !== null);
    if (numeric.length) {
      const zeros = numeric.filter((n) => n === 0).length;
      console.log(`  解析到 ${numeric.length} 条播放数，其中 0 播放 ${zeros} 条，最大 ${Math.max(...numeric)}`);
    } else {
      console.log(`  ⚠️ 没解析到播放数，页面正文开头：${String(r.bodyHead || '').replace(/\s+/g, ' ').slice(0, 120)}`);
    }

    // ── 重复内容统计：TikTok 对同一条内容重复上传会判 spam，直接不给播放
    const titles = r.items.map((x) => (x.title || '').trim()).filter(Boolean);
    const uniq = [...new Set(titles)];
    console.log(`  标题去重：${titles.length} 条 → ${uniq.length} 个不同标题（重复 ${titles.length - uniq.length} 条）`);
    if (titles.length > uniq.length) {
      const dup = titles.filter((t) => titles.filter((x) => x === t).length > 1);
      const uniqDup = [...new Set(dup)];
      console.log(`  ⚠️ 重复标题 ${uniqDup.length} 组：`);
      for (const t of uniqDup.slice(0, 6)) {
        const n = titles.filter((x) => x === t).length;
        console.log(`     ×${n}  ${t.slice(0, 55)}`);
      }
    }
  } catch (e) {
    console.log(`  ❌ ${e.message}`);
  } finally {
    try { await closeFoxPage(env); } catch (_) { /* ignore */ }
  }
}
