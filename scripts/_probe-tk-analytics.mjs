// 一次性探针：查某个 TK 号的 Studio 分析页到底显示什么数字
// 目的：解释「daily_stats 说账号 01 曾有 2800 播放，但内容页 43 条作品 Views 全 0」的矛盾
// 用法：$env:XNOWPOST_DATA_DIR="$env:APPDATA\xnowpost"; node scripts/_probe-tk-analytics.mjs TK01
import path from 'node:path';
import fs from 'node:fs';
import { openFoxProfile, foxBase, closeFoxProfile, foxHardReset } from '../src/collector/foxprofile.js';
import { attachFoxPage, closeFoxPage } from '../src/collector/foxpw.js';

const env = process.argv[2] || 'TK01';
const dataRoot = process.env.XNOWPOST_DATA_DIR || path.join(process.env.APPDATA || '', 'xnowpost');
const cfg = JSON.parse(fs.readFileSync(path.join(dataRoot, 'config', 'user.json'), 'utf8'));
const base = foxBase(cfg.foxprofileBase);
const outDir = path.join(dataRoot, 'data', 'analytics-probe');
fs.mkdirSync(outDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');

const EXTRACT = `(() => {
  const txt = (document.body.innerText || '').replace(/\\n{2,}/g, '\\n').trim();
  // 抓所有"标签 + 数字"相邻对，看分析页到底给了哪些指标
  const pairs = [];
  const els = [...document.querySelectorAll('div,span,p,h1,h2,h3,h4')];
  for (const el of els) {
    if (el.children.length > 3) continue;
    const t = (el.innerText || '').trim();
    if (!t || t.length > 40) continue;
    pairs.push(t);
  }
  const uniq = [...new Set(pairs)];
  return {
    url: location.href,
    title: document.title,
    text: txt.slice(0, 4000),
    tokens: uniq.slice(0, 400),
  };
})()`;

console.log(`打开 ${env} …`);
try {
  await foxHardReset(env, base, { waitMs: 5000 }).catch(() => null);
  await openFoxProfile(env, base, { focus: false });
} catch (e) {
  console.log('❌ 启动失败:', String(e.message || e));
  process.exit(1);
}
let page = null;
try {
  page = (await attachFoxPage(env, base)).page;
  const urls = [
    'https://www.tiktok.com/tiktokstudio/analytics',
    'https://www.tiktok.com/creator-center/analytics',
  ];
  let snap = null;
  for (const u of urls) {
    console.log(`\n→ ${u}`);
    await page.goto(u, { waitUntil: 'commit', timeout: 40000 }).catch((e) => console.log('  goto 失败:', String(e.message || e)));
    for (let i = 0; i < 14; i++) {
      await page.waitForTimeout(2500);
      snap = await page.evaluate(EXTRACT).catch(() => null);
      if (snap && snap.text && snap.text.length > 120) break;
    }
    if (snap && snap.text && snap.text.length > 120) break;
  }
  const dump = path.join(outDir, `${env}-analytics-${stamp}.json`);
  fs.writeFileSync(dump, JSON.stringify(snap || {}, null, 1), 'utf8');
  console.log('\n=== 分析页文本（前 1800 字）===');
  console.log((snap?.text || '(空)').slice(0, 1800));
  console.log('\n=== 关键数字 token（含数字的短文本）===');
  const nums = (snap?.tokens || []).filter((t) => /\d/.test(t));
  console.log(nums.slice(0, 80).join(' | '));
  const shot = await page.screenshot({ path: path.join(outDir, `${env}-analytics-${stamp}.png`) }).catch(() => null);
  console.log('\n落盘:', dump, shot ? `+ ${shot}` : '');
} catch (e) {
  console.log('❌ 页面操作失败:', String(e.message || e));
} finally {
  try { if (page) await closeFoxPage(env, base); } catch (_) {}
  try { await closeFoxProfile(env, base); } catch (_) {}
  console.log('\n已关闭环境。');
}
