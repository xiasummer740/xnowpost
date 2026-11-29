// 一次性探针：TK02 主页上到底有没有数字（视频级播放 / 资料卡），回答「为什么日报全是 0」
// 用法：$env:XNOWPOST_DATA_DIR="$env:APPDATA\xnowpost"; node scripts/_probe-tk02-page.mjs TK02 qirinkvpv7h
import path from 'node:path';
import fs from 'node:fs';
import { openFoxProfile, foxBase, closeFoxProfile, foxHardReset } from '../src/collector/foxprofile.js';
import { attachFoxPage, closeFoxPage } from '../src/collector/foxpw.js';

const env = process.argv[2] || 'TK02';
const handle = (process.argv[3] || 'qirinkvpv7h').replace(/^@/, '');
const dataRoot = process.env.XNOWPOST_DATA_DIR || path.join(process.env.APPDATA || '', 'xnowpost');
const userCfg = JSON.parse(fs.readFileSync(path.join(dataRoot, 'config', 'user.json'), 'utf8'));
const base = foxBase(userCfg.foxprofileBase);

const EXTRACT = `(() => {
  const num = (el) => (el ? (el.textContent || '').trim() : null);
  const cards = [...document.querySelectorAll('[data-e2e="user-post-item"]')].slice(0, 12).map((c) => {
    const v = c.querySelector('strong[data-e2e="video-views"], [data-e2e="video-views"]');
    const a = c.querySelector('a[href*="/video/"]');
    return { views: num(v), href: a ? a.getAttribute('href') : null };
  });
  return {
    url: location.href,
    title: document.title,
    followers: num(document.querySelector('[data-e2e="followers-count"]')),
    following: num(document.querySelector('[data-e2e="following-count"]')),
    likes: num(document.querySelector('[data-e2e="likes-count"]')),
    subtitle: num(document.querySelector('[data-e2e="user-subtitle"]')),
    cardCount: cards.length,
    cards,
    bodyHead: (document.body.innerText || '').replace(/\\s+/g, ' ').slice(0, 300),
  };
})()`;

console.log(`打开 ${env} …`);
try {
  // 上一次异常退出会留下 camoufox + parent.lock（实测会把下一次启动拖成 180 秒超时），先清干净
  await foxHardReset(env, base, { waitMs: 5000 }).catch(() => null);
  await openFoxProfile(env, base, { focus: false });
} catch (e) {
  console.log('❌ 启动失败:', String(e.message || e));
  process.exit(1);
}
let page = null;
try {
  page = (await attachFoxPage(env, base)).page;
  await page.goto(`https://www.tiktok.com/@${encodeURIComponent(handle)}`, { waitUntil: 'commit', timeout: 30000 });
  for (let i = 0; i < 15; i++) {
    await page.waitForTimeout(1500);
    const snap = await page.evaluate(EXTRACT).catch(() => null);
    if (snap && (snap.cardCount || snap.likes)) {
      console.log('\n=== 主页快照 ===');
      console.log(JSON.stringify(snap, null, 1));
      break;
    }
    if (i === 14) { console.log('\n⚠️ 15 次都没读到卡片，最后一次：'); console.log(JSON.stringify(snap, null, 1)); }
  }
} catch (e) {
  console.log('❌ 页面操作失败:', String(e.message || e));
} finally {
  try { if (page) await closeFoxPage(env, base); } catch (_) {}
  try { await closeFoxProfile(env, base); } catch (_) {}
  console.log('\n已关闭环境。');
}
