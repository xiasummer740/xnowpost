/**
 * 一次性探针：把 `collectBlocksFn` 在**真实内容页**上采到的块打出来，
 * 逐块报告 freshDateRe 是否命中。
 *
 * 存在的理由（2026-11-21）：缺陷⑩ 的修法是「块里必须带今天的日期指纹」。
 * 这条判据成立的前提是 collectBlocksFn 采回来的 innerText **确实包含发布时间**。
 * 如果它采的是标题+可见性、不含日期，那 freshRe 会把所有块都滤掉 →
 * 闸 2 兜底（只接受非 public）→ 行为退化成"只认最前面那块"，也算能用，
 * 但**必须先用真页面确认到底是哪一种**，不能靠猜。
 *
 * 用法：
 *   node scripts/_probe-own-block.mjs --env TK01 --key 同样是100粉
 *   node scripts/_probe-own-block.mjs --env TK01 --key 同样是100粉 --shot
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { openFoxPage, closeFoxPage } from '../src/collector/foxpw.js';
import { collectBlocksFn, pickOwnBlock, visibilityOf, freshDateRe, titleKey } from '../src/publisher/publish-verify.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const APP_DATA = process.env.APPDATA ? path.join(process.env.APPDATA, 'xnowpost') : path.join(ROOT, 'runtime');
const OUT_DIR = path.join(APP_DATA, 'data', 'block-probe');

const argv = process.argv.slice(2);
const one = (k, d = '') => { const i = argv.indexOf(k); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const ENV = String(one('--env', 'TK01')).toUpperCase();
const KEY = one('--key', '同样是100粉');
const SHOT = argv.includes('--shot');
const CONTENT_URL = 'https://www.tiktok.com/tiktokstudio/content';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const main = async () => {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  console.log(`🔍 探针 ${ENV} · key=「${KEY}」 · titleKey=「${titleKey(KEY)}」`);
  const k = titleKey(KEY) || KEY;
  const fresh = freshDateRe();
  console.log(`📅 今天日期指纹: ${fresh}`);

  let page = null;
  let envId = ENV;
  try {
    const opened = await openFoxPage(envId);
    page = opened.page || opened;
    if (opened.envId) envId = opened.envId;
    console.log('🌐 已开环境，打开内容管理页…');
    await page.goto(CONTENT_URL, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
    await sleep(8000);

    const url = page.url();
    const wallText = await page.evaluate(() => document.body.innerText.slice(0, 400)).catch(() => '');
    console.log(`📍 当前 URL: ${url}`);
    if (/login|passport/i.test(url)) {
      console.log('❌ 登录页 —— 这个环境掉登录了，探针结束');
      return;
    }

    const blocks = await page.evaluate(collectBlocksFn, k).catch((e) => { console.log('evaluate 失败:', e.message); return []; });
    console.log(`\n采到 ${blocks.length} 块（按 DOM 顺序 = 新→旧）\n`);
    const freshHits = [];
    blocks.forEach((t, i) => {
      const isFresh = fresh.test(t);
      if (isFresh) freshHits.push(i);
      const head = String(t).replace(/\s+/g, ' ').slice(0, 150);
      console.log(`[${i}] fresh=${isFresh ? '✅' : '—'} state=${visibilityOf(t) || 'null'}`);
      console.log(`     ${head}`);
    });

    const pick = pickOwnBlock(blocks, k, { newestOnly: true, freshRe: fresh });
    console.log('\n=== 判定 ===');
    console.log(`  pickOwnBlock: found=${pick.found} index=${pick.index} state=${pick.state}`);
    console.log(`  带今天日期的块: ${freshHits.length ? freshHits.join(', ') : '（无）'}`);

    if (SHOT) {
      const shot = path.join(OUT_DIR, `${ENV}-${Date.now()}.png`);
      try { await page.screenshot({ path: shot, fullPage: false }); console.log(`📸 ${shot}`); } catch (e) { console.log('截图失败:', e.message); }
    }

    const out = path.join(OUT_DIR, `${ENV}-${Date.now()}.json`);
    fs.writeFileSync(out, JSON.stringify({
      env: ENV, key: k, at: new Date().toISOString(), url,
      freshRe: String(fresh), freshHits, pick, blocks, wallHead: wallText,
    }, null, 2), 'utf8');
    console.log(`💾 ${out}`);
  } finally {
    try { await closeFoxPage(envId); console.log('🧹 已关闭环境'); } catch { /* ignore */ }
  }
};

main().catch((e) => {
  console.error('❌ 探针失败:', e && e.message ? e.message : e);
  process.exit(1);
});
