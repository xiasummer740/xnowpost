/**
 * 探测 Ins 专业账号后台 / Insights 页的真实结构。
 * 目标：把"只有主页三项"扩成"有触达/互动/粉丝增长"。
 *
 * 用法: node scripts\_probe-ins-insights.mjs --env INS02
 * 只读：只打开页面读数、截图，不点任何会改状态的按钮。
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
const outDir = path.join(DATA, 'output', 'ins-insights-probe');
fs.ensureDirSync(outDir);

const READ = () => {
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none';
  };
  const buttons = [];
  for (const el of document.querySelectorAll('button,[role="button"],a')) {
    if (!visible(el)) continue;
    const t = norm(el.innerText);
    if (!t || t.length > 30) continue;
    if (!buttons.includes(t)) buttons.push(t);
    if (buttons.length > 25) break;
  }
  const svgLabels = [...new Set(
    Array.from(document.querySelectorAll('svg[aria-label]')).map((s) => s.getAttribute('aria-label')),
  )].slice(0, 30);
  return {
    url: location.href,
    title: document.title,
    body: norm(document.body?.innerText || '').slice(0, 1600),
    buttons,
    svgLabels,
  };
};

const PAGES = [
  { name: 'insights', url: 'https://www.instagram.com/account/insights/' },
  { name: 'dashboard', url: 'https://www.instagram.com/professional_dashboard/' },
  { name: 'profile-insights', url: 'https://www.instagram.com/accounts/insights/' },
];

let page = null;
try {
  const opened = await openFoxPage(env, process.env.FOXPROFILE_API || '', { minimize: false });
  page = opened.page;

  for (const p of PAGES) {
    console.log(`\n════ ${p.name}: ${p.url} ════`);
    try {
      await page.goto(p.url, { waitUntil: 'domcontentloaded' });
    } catch (e) {
      console.log(`  ⚠️ 打不开: ${e.message}`);
      continue;
    }
    await page.waitForTimeout(6000);

    const d = await page.evaluate(READ).catch((e) => ({ error: String(e.message || e) }));
    console.log(`  URL: ${d.url}`);
    console.log(`  标题: ${d.title}`);
    console.log(`  按钮: ${(d.buttons || []).join(' | ') || '(无)'}`);
    console.log(`  svg: ${(d.svgLabels || []).join(' | ') || '(无)'}`);
    console.log(`  正文前 700:\n    ${String(d.body || '').slice(0, 700).replace(/\n/g, '\n    ')}`);

    try {
      fs.writeFileSync(path.join(outDir, `${env}-${p.name}.png`), await page.screenshot());
      console.log(`  截图: ${env}-${p.name}.png`);
    } catch { /* ignore */ }
  }
  console.log(`\n输出目录: ${outDir}`);
} catch (e) {
  console.error(`❌ ${e.message}`);
  process.exitCode = 1;
} finally {
  if (page) { try { await closeFoxPage(env, process.env.FOXPROFILE_API || ''); } catch { /* ignore */ } }
}
