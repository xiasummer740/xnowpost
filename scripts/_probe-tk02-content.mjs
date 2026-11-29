// 一次性探针：TK02 的 TikTok Studio「内容」页到底有没有作品 / 有没有违规提示
// 用法：$env:XNOWPOST_DATA_DIR="$env:APPDATA\xnowpost"; node scripts/_probe-tk02-content.mjs TK02
import path from 'node:path';
import fs from 'node:fs';
import { openFoxProfile, foxBase, closeFoxProfile, foxHardReset } from '../src/collector/foxprofile.js';
import { attachFoxPage, closeFoxPage } from '../src/collector/foxpw.js';

const env = process.argv[2] || 'TK02';
const dataRoot = process.env.XNOWPOST_DATA_DIR || path.join(process.env.APPDATA || '', 'xnowpost');
const cfg = JSON.parse(fs.readFileSync(path.join(dataRoot, 'config', 'user.json'), 'utf8'));
const base = foxBase(cfg.foxprofileBase);

const EXTRACT = `(() => {
  const txt = (document.body.innerText || '').replace(/\\n{2,}/g, '\\n').trim();
  const rows = [...document.querySelectorAll('tr, [data-e2e*="content"], [class*="content-row"]')]
    .map((el) => (el.innerText || '').replace(/\\s+/g, ' ').trim())
    .filter((s) => s && s.length > 8)
    .slice(0, 15);
  return { url: location.href, title: document.title, text: txt.slice(0, 2500), rows };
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
  await page.goto('https://www.tiktok.com/tiktokstudio/content', { waitUntil: 'commit', timeout: 35000 });
  let snap = null;
  for (let i = 0; i < 12; i++) {
    await page.waitForTimeout(2500);
    snap = await page.evaluate(EXTRACT).catch(() => null);
    if (snap && snap.text && snap.text.length > 60) break;
  }
  console.log('\n=== Studio 内容页 ===');
  console.log(JSON.stringify(snap, null, 1));
  const shot = await page.screenshot({ path: path.join(dataRoot, '..', 'xnowpost', 'output', `tk02-content-${Date.now()}.png`) }).catch(() => null);
  if (shot) console.log('\n截图:', shot);
} catch (e) {
  console.log('❌ 页面操作失败:', String(e.message || e));
} finally {
  try { if (page) await closeFoxPage(env, base); } catch (_) {}
  try { await closeFoxProfile(env, base); } catch (_) {}
  console.log('\n已关闭环境。');
}
