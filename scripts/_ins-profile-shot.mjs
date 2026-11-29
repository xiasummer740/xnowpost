/**
 * 打开某个 Ins 环境的主页并截图 —— 用来确认"发布标记说成功了，线上到底有没有"。
 * 用法: node scripts\_ins-profile-shot.mjs --env INS02 [--user ht7vhj]
 */
import fs from 'fs-extra';
import path from 'path';
import { openFoxPage, closeFoxPage } from '../src/collector/foxpw.js';
import { resolveDataDir } from '../src/paths.js';

const argv = process.argv.slice(2);
const val = (k, d = '') => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 && argv[i + 1] ? String(argv[i + 1]) : d;
};
const env = val('env');
const DATA = resolveDataDir();

if (!env) { console.error('--env INS02 必填'); process.exit(1); }

const cfg = JSON.parse(fs.readFileSync(path.join(DATA, 'config', 'user.json'), 'utf8'));
const acc = (cfg.accounts || []).find((a) => String(a.bitEnvId || a.browserEnv || '') === env);
const user = val('user') || (acc && acc.username) || '';
if (!user) { console.error('配置里找不到这个环境的 username'); process.exit(1); }

const outDir = path.join(DATA, 'output', 'ins-verify');
fs.ensureDirSync(outDir);
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

let page = null;
try {
  const opened = await openFoxPage(env, process.env.FOXPROFILE_API || '', { minimize: false });
  page = opened.page;
  const url = `https://www.instagram.com/${user}/`;
  console.log(`打开主页: ${url}`);
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(6000);

  // 读一下主页上的关键信息：帖子数 / 最新帖子的链接
  const info = await page.evaluate(() => {
    const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
    const txt = norm(document.body?.innerText || '').slice(0, 1200);
    const links = Array.from(document.querySelectorAll('a[href*="/p/"], a[href*="/reel/"]'))
      .map((a) => a.getAttribute('href'))
      .filter(Boolean);
    return { url: location.href, txt, firstLinks: [...new Set(links)].slice(0, 5) };
  }).catch(() => ({}));

  console.log(`当前 URL: ${info.url}`);
  console.log(`主页正文（前 500）: ${String(info.txt || '').slice(0, 500).replace(/ ⏎ /g, '\n')}`);
  if (info.firstLinks?.length) {
    console.log(`最新内容链接:`);
    for (const l of info.firstLinks) console.log(`  ${l}`);
  } else {
    console.log('（主页上没读到 /p/ 或 /reel/ 链接）');
  }

  const shot = path.join(outDir, `${env}-profile-${stamp}.png`);
  fs.writeFileSync(shot, await page.screenshot());
  console.log(`截图: ${shot}`);
} catch (e) {
  console.error(`❌ ${e.message}`);
  process.exitCode = 1;
} finally {
  if (page) { try { await closeFoxPage(env, process.env.FOXPROFILE_API || ''); } catch { /* ignore */ } }
}
