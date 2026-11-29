/**
 * 快速体检：每个 Ins 环境当前在 Ins 眼里是什么状态。
 *
 * 为什么需要：2026-11-13 演练发布时发现 INS01 打开 ins.com 直接跳到
 * /accounts/suspended/（账号被停用，按钮只有 Request review）。
 * 这不是选择器问题，是账号状态问题 —— 必须能一眼分清，否则会一直去改选择器。
 *
 * 用法: node scripts\_check-ins-status.mjs [--only INS01]
 */
import fs from 'fs-extra';
import path from 'path';
import { openFoxPage, closeFoxPage } from '../src/collector/foxpw.js';
import { resolveDataDir } from '../src/paths.js';
import { checkLogin } from '../src/login-state.js';

const argv = process.argv.slice(2);
const val = (k, d = '') => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 && argv[i + 1] ? String(argv[i + 1]) : d;
};
const ONLY = val('only').toUpperCase();
const DATA = resolveDataDir();
const OUT = path.join(DATA, 'output', 'login-shots');
fs.ensureDirSync(OUT);

const cfgPath = path.join(DATA, 'config', 'user.json');
const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
const envs = (cfg.accounts || [])
  .filter((a) => String(a.platform || '').toLowerCase() === 'instagram')
  .map((a) => String(a.bitEnvId || a.browserEnv || a.name).toUpperCase())
  .filter((e) => e && (!ONLY || e === ONLY));

if (!envs.length) {
  console.error('配置里没有 instagram 账号');
  process.exit(1);
}

/** 页面侧：判断当前是哪种状态 */
const PROBE = () => {
  const url = location.href;
  const body = String(document.body?.innerText || '');
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const buttons = [];
  for (const el of document.querySelectorAll('button,[role="button"],a')) {
    const t = norm(el.innerText);
    const r = el.getBoundingClientRect();
    if (!t || t.length > 30 || r.width < 4 || r.height < 4) continue;
    buttons.push(t);
  }
  const q = (sel) => !!document.querySelector(sel);
  const label = (s) => q(`svg[aria-label="${s}"]`) || q(`[aria-label="${s}"]`);
  return {
    url, body: body.slice(0, 600), buttons: [...new Set(buttons)].slice(0, 20),
    create: label('New post') || label('新帖子'),
    hasPass: q('input[name="password"]') || q('input[type="password"]'),
    suspended: /\/accounts\/suspended|We suspended your account|Your account has been suspended|account has been disabled/i.test(url + ' ' + body),
    challenge: /\/challenge|\/two_factor|confirm it'?s you|verify your account/i.test(url + ' ' + body),
    restriction: /We restrict certain activity|temporarily blocked|try again later/i.test(body),
  };
};

function classify(p) {
  if (p.suspended) return { state: '已停用（suspended）', tone: 'bad', advice: '点 Request review 申诉，或联系卖家换号；这个号发不了也养不了' };
  if (p.challenge) return { state: '要验证（challenge）', tone: 'warn', advice: '需要人工过验证：--keep 跑一次，在窗口里处理' };
  if (p.restriction) return { state: '被限流/临时封', tone: 'warn', advice: '隔几小时再试，别连续撞' };
  if (p.hasPass) return { state: '掉登录', tone: 'bad', advice: '重跑 ins-login-batch' };
  if (p.create) return { state: '正常（可用）', tone: 'ok', advice: '' };
  return { state: `页面异常（${p.url.replace(/^https:\/\/[^/]+/, '').slice(0, 50)}）`, tone: 'warn', advice: '看一眼截图' };
}

const results = [];
for (const env of envs) {
  console.log(`\n──── ${env} ────`);
  const ck = await checkLogin(env, { hostLike: '%instagram%', label: 'Instagram' });
  console.log(`  cookie: ${ck.state}（ins ${ck.cookies} 条 / sessionid ${ck.session} 条）`);

  let page = null;
  try {
    const opened = await openFoxPage(env, process.env.FOXPROFILE_API || '', { minimize: false });
    page = opened.page;
    await page.goto('https://www.instagram.com/', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(5000);
    const p = await page.evaluate(PROBE).catch(() => ({}));
    const v = classify(p);
    console.log(`  URL: ${p.url}`);
    console.log(`  状态: ${v.state}${v.advice ? ` —— ${v.advice}` : ''}`);
    if (p.buttons?.length) console.log(`  按钮: ${p.buttons.join(' | ')}`);
    if (v.tone !== 'ok' && p.body) console.log(`  正文: ${p.body.slice(0, 200).replace(/\n/g, ' ⏎ ')}`);

    const shot = path.join(OUT, `${env}-status-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.png`);
    try { fs.writeFileSync(shot, await page.screenshot()); console.log(`  截图: ${path.basename(shot)}`); } catch { /* ignore */ }

    results.push({ env, cookie: ck.state, ...v, url: p.url });
  } catch (e) {
    console.log(`  ❌ 打不开环境: ${e.message}`);
    results.push({ env, cookie: ck.state, state: `打不开环境: ${e.message}`, tone: 'bad', advice: '' });
  } finally {
    if (page) { try { await closeFoxPage(env, process.env.FOXPROFILE_API || ''); } catch { /* ignore */ } }
  }
}

console.log('\n════════ 汇总 ════════');
for (const r of results) {
  const icon = r.tone === 'ok' ? '✅' : r.tone === 'warn' ? '⚠️' : '❌';
  console.log(`${icon} ${r.env}  ${r.state}${r.advice ? ` —— ${r.advice}` : ''}`);
}
const okCount = results.filter((r) => r.tone === 'ok').length;
console.log(`\n可用 ${okCount}/${results.length}`);

fs.writeFileSync(
  path.join(DATA, 'output', 'ins-status.json'),
  JSON.stringify({ at: new Date().toISOString(), results }, null, 2),
  'utf8',
);
process.exit(okCount === results.length ? 0 : results.some((r) => r.tone === 'bad') ? 1 : 3);
