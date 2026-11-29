/**
 * 清掉校准期间在 YouTube 频道里留下的私享草稿（`yt probe` / `XNOW calibration…`）。
 *
 * 为什么需要：`_probe-yt-upload.mjs` 和 `_verify-yt-publish-dryrun.mjs` 都会把测试片
 * 传进 Studio（不点发布），Studio 会把它们存成**私享视频草稿**。不清理的话，
 * 「内容」页里永远躺着两条 `XNOW calibration — not published`，看数据时会被当成真内容。
 *
 * 默认只**列出**（安全）；加 `--yes` 才真删。
 *   node scripts/_yt-cleanup-drafts.mjs YT01            # 只列
 *   node scripts/_yt-cleanup-drafts.mjs YT01 --yes      # 真删（永久删除）
 */
import fs from 'node:fs';
import path from 'node:path';
import { openFoxPage, closeFoxPage } from '../src/collector/foxpw.js';

const ENV = process.argv[2] || 'YT01';
const YES = process.argv.includes('--yes');
const API = process.env.FOXPROFILE_API || '';
const CHANNEL_ID = process.env.YT_CHANNEL_ID || 'UCe1laEkVoKl3KWJ0amn8V9Q';
const OUT = path.resolve('output/_diag');
fs.mkdirSync(OUT, { recursive: true });
const MATCH = /yt probe|XNOW calibration/i;

const page = (await openFoxPage(ENV, API, { visible: true })).page;
const log = (m) => console.log(m);

const readRows = () => page.evaluate(() => {
  const rows = Array.from(document.querySelectorAll('ytcp-video-row, ytr-video-row'));
  return rows.map((r, i) => ({
    i,
    title: String(r.querySelector('#video-title, a#video-title, .video-title')?.innerText || '').replace(/\s+/g, ' ').trim(),
    status: String(r.querySelector('#visibility, .visibility, ytcp-video-row-status')?.innerText || '').replace(/\s+/g, ' ').trim(),
    menuBtn: !!r.querySelector('#menu, ytcp-icon-button#menu, [aria-label="选项"], ytcp-icon-button[aria-label="选项"]'),
  }));
});

try {
  await page.goto(`https://studio.youtube.com/channel/${CHANNEL_ID}/videos/upload?hl=zh-CN`, {
    waitUntil: 'domcontentloaded', timeout: 60_000,
  }).catch((e) => log(`  ⚠️ 内容页加载超时: ${String(e.message || e).slice(0, 80)}`));
  await page.waitForTimeout(10_000);
  try { await page.screenshot({ path: path.join(OUT, 'yt-content-before.png') }); } catch { /* ignore */ }

  let rows = await readRows();
  log(`内容页共 ${rows.length} 行：`);
  for (const r of rows) log(`  [${r.i}] ${r.status || '—'} | ${r.title || '(无标题)'} | 菜单=${r.menuBtn}`);

  const targets = rows.filter((r) => MATCH.test(r.title));
  if (!targets.length) { log('\n✅ 没有需要清理的测试草稿'); }
  else if (!YES) { log(`\n（演练）会删 ${targets.length} 条：${targets.map((t) => t.title).join(' / ')} —— 加 --yes 真删`); }
  else {
    for (const t of targets) {
      log(`\n🗑️ 删除 [${t.i}] ${t.title}`);
      // 行内「选项」菜单 → 永久删除 → 确认
      const clickedMenu = await page.evaluate((idx) => {
        const rows2 = Array.from(document.querySelectorAll('ytcp-video-row, ytr-video-row'));
        const row = rows2[idx];
        if (!row) return false;
        const btn = row.querySelector('#menu, ytcp-icon-button#menu, [aria-label="选项"], ytcp-icon-button[aria-label="选项"]')
          || Array.from(row.querySelectorAll('ytcp-icon-button, button')).pop();
        if (!btn) return false;
        const r = btn.getBoundingClientRect();
        btn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2 }));
        btn.click();
        return true;
      }, t.i).catch(() => false);
      if (!clickedMenu) { log('  ⚠️ 点不到行内菜单，跳过'); continue; }
      await page.waitForTimeout(1200);

      const clickedDelete = await page.evaluate(() => {
        const items = Array.from(document.querySelectorAll('tp-yt-paper-item, ytcp-ve, [role="menuitem"]'));
        const hit = items.find((el) => /永久删除|Delete forever|删除/.test(String(el.innerText || '')));
        if (!hit) return '';
        hit.click();
        return String(hit.innerText || '').replace(/\s+/g, ' ').trim();
      }).catch(() => '');
      log(`  菜单项: ${clickedDelete || '没找到「永久删除」'}`);
      await page.waitForTimeout(1200);

      const confirmed = await page.evaluate(() => {
        const btns = Array.from(document.querySelectorAll('ytcp-button, button'));
        const hit = btns.find((b) => /永久删除|DELETE FOREVER|删除/i.test(String(b.innerText || ''))
          && !b.hasAttribute('disabled'));
        if (!hit) return false;
        hit.click();
        return true;
      }).catch(() => false);
      log(`  确认框：${confirmed ? '已点确认' : '没找到确认按钮'}`);
      await page.waitForTimeout(2500);
    }
    rows = await readRows();
    log(`\n删除后剩 ${rows.length} 行：`);
    for (const r of rows) log(`  [${r.i}] ${r.status || '—'} | ${r.title || '(无标题)'}`);
    try { await page.screenshot({ path: path.join(OUT, 'yt-content-after.png') }); } catch { /* ignore */ }
  }
} finally {
  try { await closeFoxPage(ENV, API); } catch { /* ignore */ }
  process.exit(0);
}
