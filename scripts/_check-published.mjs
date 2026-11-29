/**
 * 核对某环境 TikTok 内容管理页最近发布的条目（只读，不发任何东西）
 *
 * 用途：发布器报「未确认 / 被拒」时，去平台侧亲眼看清到底发没发出去。
 * 典型场景（2026-11-21）：pm_1226 TK05 被判 Upload failed，但页面出现过 Video published，
 * 若其实已发出，下一轮重试就会重复发布。
 *
 * 用法：
 *   node scripts/_check-published.mjs --env TK05
 *   node scripts/_check-published.mjs --env TK05 --env TK08 --shot
 *
 * 产出：控制台表格 + <DATA_DIR>/data/publish-check/<ENV>-<stamp>.json + 可选截图
 * 退出码：0 读到内容页；1 登录失效/打不开；2 网络问题
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { openFoxPage, closeFoxPage } from '../src/collector/foxpw.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const API = process.env.FOXPROFILE_API || 'http://127.0.0.1:8000/api/v1';
const APP_DATA = process.env.APPDATA ? path.join(process.env.APPDATA, 'xnowpost') : path.join(ROOT, 'runtime');
const OUT_DIR = path.join(APP_DATA, 'data', 'publish-check');

const argv = process.argv.slice(2);
const has = (k) => argv.includes(k);
const vals = (k) => argv.reduce((a, v, i) => (v === k && argv[i + 1] ? [...a, argv[i + 1]] : a), []);
const envs = vals('--env').map((s) => s.toUpperCase());
const ENVS = envs.length ? envs : ['TK05'];
const SHOT = has('--shot');

const CONTENT_URL = 'https://www.tiktok.com/tiktokstudio/content';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rnd = (a, b) => a + Math.floor(Math.random() * (b - a));

const TIME_RE = /\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2},\s+\d{1,2}:\d{2}\s*(?:AM|PM)?|\b\d{1,2}\/\d{1,2}\/\d{2,4}|\b\d+\s*(?:分钟|小时|天|minute|hour|day)s?\s*(?:前|ago)/i;

const READ_LIST = () => {
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const timeRe = /\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2},\s+\d{1,2}:\d{2}\s*(?:AM|PM)?|\b\d{1,2}\/\d{1,2}\/\d{2,4}|\b\d+\s*(?:分钟|小时|天|minute|hour|day)s?\s*(?:前|ago)/i;
  const rows = [];
  const seen = new Set();
  const DUR_RE = /\b\d{1,2}:\d{2}\b/;             // 缩略图上的时长角标 00:24 —— 每行都有，包括「审核中」的行
  const PRIV_RE = /Everyone|Only me|Friends|Public|Private|仅自己|所有人/i;

  // 按「时长角标 + 可见性」定位行容器，并只取最内层。
  // ⚠️ 2026-11-23 实测坑：旧写法按 tr/[class*=row] 取元素，取到的是**跨多条作品的祖先容器**，
  //    于是一行文本里混着两条作品的标题/时间（TK07：行显示 Nov 23 2:24 AM Everyone，
  //    标题却是下一条「卖增长服务比做号更赚？」）；而「Only me + Content under review」
  //    的条目没有时间戳，整条被丢掉 → 核对结果直接错判「没发出去」。
  const cands = [];
  for (const el of document.querySelectorAll('div,li,tr,article,section')) {
    const t = norm(el.innerText);
    if (t.length < 12 || t.length > 800) continue;
    if (!DUR_RE.test(t) || !PRIV_RE.test(t)) continue;
    cands.push([el, t]);
  }
  const kept = cands.filter(([el]) => !cands.some(([o]) => o !== el && el.contains(o)));
  for (const [, t] of kept) {
    if (seen.has(t)) continue;
    seen.add(t);
    rows.push({ text: t.slice(0, 400) });
    if (rows.length >= 40) break;
  }

  // 兜底：整页文本按「时间戳」切块
  let bodyHead = '';
  if (!rows.length) {
    const body = norm(document.body.innerText);
    bodyHead = body.slice(0, 4000);
    // 用时间戳做切点，把每行作品切出来
    const parts = body.split(new RegExp(`(?=${timeRe.source})`, 'gi'));
    for (const p of parts) {
      const t = norm(p);
      if (t.length < 20) continue;
      if (!timeRe.test(t)) continue;
      if (seen.has(t)) continue;
      seen.add(t);
      rows.push({ text: t.slice(0, 400) });
      if (rows.length >= 40) break;
    }
  }
  return { url: location.href, rows, bodyHead };
};

// 从一行里抠出标题 + 时间 + 可见性。
// ⚠️ 时间戳可能在行首（按时间切块时）也可能在行尾（表格行），所以只能"剔除"不能"截断"——
//    第一版用 t.slice(0, t.indexOf(when)) 把行首时间的行全切成空标题，重复检测形同虚设。
function parseRow(raw) {
  const t = String(raw || '').replace(/\s+/g, ' ').trim();
  const m = t.match(TIME_RE);
  const when = m ? m[0] : '';
  const priv = (t.match(/Everyone|Only me|Friends|Public|Private|仅自己|所有人/) || [''])[0];
  const review = /Content under review|Under review|审核中/i.test(t);
  let rest = t
    .replace(new RegExp(TIME_RE.source, 'gi'), ' ')
    .replace(/Everyone|Only me|Friends|Public|Private|仅自己|所有人|Content under review|Under review/gi, ' ')
    .replace(/\b\d{1,2}:\d{2}\b/g, ' ')
    // 去掉独立数字令牌（播放 / 点赞 / 评论列）
    .replace(/(?:^|\s)\d+(?:\.\d+)?[KM]?(?=\s|$)/g, ' ');
  const title = rest.replace(/\s+/g, ' ').trim();
  return { title: title.slice(0, 120), when, priv, review };
}

async function checkOne(ENV) {
  const out = { env: ENV, at: new Date().toISOString(), rows: [], errors: [] };
  let opened = null;
  try {
    opened = await openFoxPage(ENV, API);
    const page = opened.page;
    if (!page) throw Object.assign(new Error('openFoxPage 没返回 page'), { code: 1 });

    // goto 会偶发 read ECONNRESET（2026-11-21 TK05 实测），重试 3 次
    let gErr = null;
    for (let i = 0; i < 3; i++) {
      try {
        await page.goto(CONTENT_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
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
    await sleep(rnd(4000, 5500));

    // 内容页是列表，等渲染出"可见性/时间"再读
    let data = null;
    for (let i = 0; i < 12; i++) {
      data = await page.evaluate(READ_LIST).catch(() => null);
      if (data && (data.rows?.length || data.empty)) break;
      await sleep(rnd(1200, 1800));
    }
    if (!data) throw Object.assign(new Error('页面读取为空'), { code: 2 });

    const body = await page.evaluate(() => (document.body.innerText || '').replace(/\s+/g, ' ')).catch(() => '');
    out.url = data.url;
    out.rows = data.rows || [];
    out.bodyHead = (data.bodyHead || body).slice(0, 1200);
    out.loginWall = /log in to tiktok|sign up to continue/i.test(body);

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
  const r = await checkOne(ENV);
  if (r.errors.length) {
    console.log(`❌ ${r.errors[0].slice(0, 120)}`);
    ALL.push(r);
    continue;
  }
  console.log(`✅ 读到 ${r.rows.length} 行${r.loginWall ? '（⚠️ 登录页）' : ''}`);
  const parsed = r.rows.map((x) => parseRow(x.text));
  r.parsed = parsed;
  const inReview = parsed.filter((p) => p.review);
  r.inReview = inReview.map((p) => ({ title: p.title, priv: p.priv }));
  // 重复发布检测：同一条标题出现 >1 次（审核中的条目也算——它随时会变成第二条公开作品）
  const byTitle = new Map();
  for (const p of parsed) {
    if (!p.title || p.title.length < 6) continue;
    if (!byTitle.has(p.title)) byTitle.set(p.title, []);
    byTitle.get(p.title).push(p.review ? `${p.when || '无时间'}·审核中` : p.when || '无时间');
  }
  const dups = [...byTitle.entries()].filter(([, w]) => w.length > 1);
  r.duplicates = dups.map(([title, whens]) => ({ title, count: whens.length, whens }));
  for (const p of parsed.slice(0, 12)) {
    console.log(`      · ${p.when || '(无时间)'} [${p.priv || '?'}]${p.review ? ' ⏳审核中' : ''} ${p.title.slice(0, 80)}`);
  }
  if (inReview.length) {
    console.log(`      ⏳ ${inReview.length} 条仍在审核中（隐私=Only me，未公开 → 不算发出，但**已创建**）：`);
    for (const p of inReview) console.log(`         ${p.when || '(无时间)'} ${p.title.slice(0, 70)}`);
  }
  if (dups.length) {
    console.log(`      🔴 发现 ${dups.length} 组重复：`);
    for (const [title, whens] of dups) console.log(`         x${whens.length} ${title.slice(0, 70)} → ${whens.join(' / ')}`);
  } else {
    console.log(`      ✅ 无重复`);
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

const anyOk = ALL.some((r) => !r.errors.length);
process.exit(anyOk ? 0 : 1);
