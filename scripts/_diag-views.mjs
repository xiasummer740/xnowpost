/**
 * 诊断某环境主页的作品播放数（只读，不改任何东西）
 *
 * 用途：日报里「所有账号播放量都是 0」，要分清三种情况：
 *   ① 作品真 0 播放（内容/账号权重问题）
 *   ② 作品被限流/审核中（卡片上有 Under review / 不可推荐标记）
 *   ③ 采集器没读到（页面选择器失效）
 * 这个脚本从**平台主页**读，和采集器的分析页是两条独立路径，可以交叉验证。
 *
 * 用法：
 *   node scripts/_diag-views.mjs --env TK05
 *   node scripts/_diag-views.mjs --env TK05 --env TK01 --shot
 *
 * 产出：控制台表格 + <DATA_DIR>/data/views-diag/<ENV>-<stamp>.json + 可选主页截图
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { openFoxPage, closeFoxPage } from '../src/collector/foxpw.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const API = process.env.FOXPROFILE_API || 'http://127.0.0.1:8000/api/v1';
const APP_DATA = process.env.APPDATA ? path.join(process.env.APPDATA, 'xnowpost') : path.join(ROOT, 'runtime');
const OUT_DIR = path.join(APP_DATA, 'data', 'views-diag');
const ACC_FILE = path.join(APP_DATA, 'data', 'env-accounts.json');

const argv = process.argv.slice(2);
const has = (k) => argv.includes(k);
const vals = (k) => argv.reduce((a, v, i) => (v === k && argv[i + 1] ? [...a, argv[i + 1]] : a), []);
const ENVS = (vals('--env').length ? vals('--env') : ['TK05']).map((s) => s.toUpperCase());
const SHOT = has('--shot');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rnd = (a, b) => a + Math.floor(Math.random() * (b - a));

function usernameOf(env) {
  try {
    const j = JSON.parse(fs.readFileSync(ACC_FILE, 'utf8'));
    return j?.[env]?.username || '';
  } catch {
    return '';
  }
}

// 主页：账号头部三个数 + 每个作品卡的播放数 + 卡片上的审核标记
const READ_PROFILE = () => {
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const num = (el) => {
    if (!el) return null;
    const t = norm(el.textContent || el.getAttribute('title') || '');
    const m = t.match(/([\d.,]+)\s*([KMB万亿])?/i);
    if (!m) return null;
    let n = parseFloat(m[1].replace(/,/g, ''));
    const u = (m[2] || '').toUpperCase();
    if (u === 'K') n *= 1e3;
    else if (u === 'M') n *= 1e6;
    else if (u === 'B') n *= 1e9;
    else if (u === '万') n *= 1e4;
    else if (u === '亿') n *= 1e8;
    return Number.isFinite(n) ? Math.round(n) : null;
  };
  const head = {
    followers: num(document.querySelector('[data-e2e="followers-count"]')),
    following: num(document.querySelector('[data-e2e="following-count"]')),
    likes: num(document.querySelector('[data-e2e="likes-count"]')),
    videos: num(document.querySelector('[data-e2e="video-count"]')),
  };

  const items = [];
  const seen = new Set();
  // 视频卡：优先 data-e2e 容器，兜底所有 /video/ 链接
  const cards = [
    ...document.querySelectorAll('[data-e2e="user-post-item"], [data-e2e="user-post-item-desc"]'),
    ...[...document.querySelectorAll('a[href*="/video/"]')].map((a) => a.closest('div') || a),
  ];
  for (const c of cards) {
    const a = c.querySelector?.('a[href*="/video/"]') || (c.matches?.('a[href*="/video/"]') ? c : null);
    const href = a?.getAttribute('href') || '';
    if (!href || seen.has(href)) continue;
    seen.add(href);
    const vc =
      c.querySelector?.('strong[data-e2e="video-count"], [data-e2e="video-views"], strong[class*="VideoCount"]') || null;
    const txt = norm(c.innerText || '');
    items.push({
      href,
      views: num(vc),
      viewsRaw: vc ? norm(vc.textContent) : '',
      underReview: /under review|being reviewed|审核中/i.test(txt),
      restricted: /not eligible|cannot be recommended|无法推荐|不适宜推荐/i.test(txt),
      text: txt.slice(0, 120),
    });
    if (items.length >= 40) break;
  }
  return {
    url: location.href,
    loginWall: /log in to tiktok|sign up to continue/i.test(document.body.innerText || ''),
    head,
    items,
    bodyHead: norm(document.body.innerText).slice(0, 1500),
  };
};

async function diagOne(ENV) {
  const out = { env: ENV, username: usernameOf(ENV), at: new Date().toISOString(), errors: [] };
  let opened = null;
  try {
    if (!out.username) throw Object.assign(new Error(`${ENV} 没有 username（env-accounts.json 里查不到）`), { code: 1 });
    opened = await openFoxPage(ENV, API);
    const page = opened.page;
    if (!page) throw Object.assign(new Error('openFoxPage 没返回 page'), { code: 1 });

    const url = `https://www.tiktok.com/@${out.username}`;
    let gErr = null;
    for (let i = 0; i < 3; i++) {
      try {
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
        gErr = null;
        break;
      } catch (e) {
        gErr = e;
        const msg = String(e?.message || e);
        if (!/ECONNRESET|ECONNREFUSED|socket hang up|ETIMEDOUT|EPIPE|NS_BINDING_ABORTED|interrupted|aborted|ERR_ABORTED|NS_ERROR_NET/i.test(msg)) break;
        console.log(`(goto 第 ${i + 1} 次失败：${msg.slice(0, 60)}，重试)`);
        await sleep(rnd(1500, 2500));
      }
    }
    if (gErr) throw Object.assign(gErr, { code: 2 });
    await sleep(rnd(4000, 6000));

    // 作品卡是懒加载的，滚两屏把卡片逼出来
    for (let i = 0; i < 3; i++) {
      await page.evaluate(() => window.scrollBy(0, window.innerHeight)).catch(() => {});
      await sleep(rnd(900, 1500));
    }
    await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
    await sleep(800);

    let data = null;
    for (let i = 0; i < 8; i++) {
      data = await page.evaluate(READ_PROFILE).catch(() => null);
      if (data && data.items?.length) break;
      await sleep(rnd(1200, 1800));
    }
    if (!data) throw Object.assign(new Error('页面读取为空（evaluate 没返回）'), { code: 2 });

    out.url = data.url;
    out.loginWall = data.loginWall;
    out.head = data.head;
    out.items = data.items || [];
    out.bodyHead = data.bodyHead;

    if (SHOT) {
      fs.mkdirSync(OUT_DIR, { recursive: true });
      const p = path.join(OUT_DIR, `${ENV}-${Date.now()}.png`);
      await page.screenshot({ path: p }).catch(() => {});
      out.shot = p;
    }
    return out;
  } catch (e) {
    out.errors.push(String(e?.message || e));
    out.failCode = e?.code || 1;
    return out;
  } finally {
    if (opened) {
      try { await closeFoxPage(ENV, API); } catch (_) {}
    }
  }
}

const ALL = [];
for (const ENV of ENVS) {
  process.stdout.write(`\n  [${ENVS.indexOf(ENV) + 1}/${ENVS.length}] ${ENV} 开环境…  `);
  const r = await diagOne(ENV);
  if (r.errors.length) {
    console.log(`❌ ${r.errors[0].slice(0, 140)}`);
    ALL.push(r);
    continue;
  }
  console.log(`✅ @${r.username}${r.loginWall ? '（⚠️ 登录页）' : ''}`);
  const h = r.head || {};
  console.log(`      粉丝=${h.followers ?? '—'}  关注=${h.following ?? '—'}  获赞=${h.likes ?? '—'}  作品=${h.videos ?? '—'}`);
  if (!r.items.length) {
    console.log(`      ⚠️ 主页一个作品卡都没读到（可能页面结构变了，看 bodyHead）`);
    console.log(`      顶部文本：${String(r.bodyHead || '').slice(0, 200)}`);
  }
  for (const it of r.items.slice(0, 12)) {
    const v = it.views === null ? `?${it.viewsRaw || ''}` : it.views;
    const flag = it.underReview ? ' 🟡审核中' : it.restricted ? ' 🔴不可推荐' : '';
    console.log(`      · ${String(v).padStart(6)} 次播放  ${it.href.slice(0, 60)}${flag}`);
  }
  if (r.shot) console.log(`      📸 ${r.shot}`);
  ALL.push(r);
  await sleep(rnd(800, 1400));
}

fs.mkdirSync(OUT_DIR, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const file = path.join(OUT_DIR, `${stamp}.json`);
fs.writeFileSync(file, JSON.stringify(ALL, null, 2), 'utf8');
console.log(`\n  📄 ${file}`);

process.exit(ALL.some((r) => !r.errors.length) ? 0 : 1);
