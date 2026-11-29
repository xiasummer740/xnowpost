// TK09 账号状态诊断：内容页 + 上传页，抓限制/验证/横幅提示
import path from 'node:path';
import fs from 'node:fs';
import { openFoxProfile, foxBase, closeFoxProfile, foxHardReset } from '../src/collector/foxprofile.js';
import { attachFoxPage, closeFoxPage } from '../src/collector/foxpw.js';

const env = 'TK09';
const dataRoot = process.env.XNOWPOST_DATA_DIR || path.join(process.env.APPDATA || '', 'xnowpost');
const cfg = JSON.parse(fs.readFileSync(path.join(dataRoot, 'config', 'user.json'), 'utf8'));
const base = foxBase(cfg.foxprofileBase);
const outDir = path.join(dataRoot, 'output', '2026-11-20', 'pm_1423');

const EXTRACT = `(() => {
  const txt = (document.body.innerText || '').replace(/\\n{2,}/g, '\\n').trim();
  const banners = [...document.querySelectorAll('[role="alert"], [class*="banner"], [class*="Banner"], [class*="notice"], [class*="Notice"], [class*="warning"], [class*="Warning"], [class*="restrict"]')]
    .map((el) => (el.innerText || '').replace(/\\s+/g, ' ').trim())
    .filter((s) => s && s.length > 5)
    .slice(0, 10);
  return { url: location.href, title: document.title, banners, text: txt.slice(0, 3000) };
})()`;

console.log(`打开 ${env} …`);
try {
  await foxHardReset(env, base, { waitMs: 4000 }).catch(() => null);
  await openFoxProfile(env, base, { focus: false });
} catch (e) {
  console.log('❌ 启动失败:', String(e.message || e));
  process.exit(1);
}
let page = null;
try {
  page = (await attachFoxPage(env, base)).page;
  for (const [name, url] of [
    ['content', 'https://www.tiktok.com/tiktokstudio/content'],
    ['upload', 'https://www.tiktok.com/tiktokstudio/upload'],
  ]) {
    await page.goto(url, { waitUntil: 'commit', timeout: 35000 }).catch(() => null);
    let snap = null;
    for (let i = 0; i < 10; i++) {
      await page.waitForTimeout(2500);
      snap = await page.evaluate(EXTRACT).catch(() => null);
      if (snap && snap.text && snap.text.length > 60) break;
    }
    console.log(`\n=== TK09 ${name} 页 ===`);
    console.log(JSON.stringify(snap, null, 1).slice(0, 3500));
    await page.screenshot({ path: path.join(outDir, `tk09-${name}-${Date.now()}.png`) }).catch(() => null);
  }
} catch (e) {
  console.log('❌ 页面操作失败:', String(e.message || e));
} finally {
  try { if (page) await closeFoxPage(env, base); } catch (_) {}
  try { await closeFoxProfile(env, base); } catch (_) {}
  console.log('\n已关闭环境。');
}
