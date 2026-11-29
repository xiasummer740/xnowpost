/**
 * 账本 vs 平台：把「账本说发了」和「平台内容页真有」对一遍。
 *
 * 为什么要有这个脚本（2026-11-21 真机事故）：
 * 12:10 那轮账本 7 个号写着 confirmed:true，平台内容页一条都没有 ——
 * 视频发布后 30 秒内被 TikTok 删掉了。只看账本会得出「发了 7 条」的错误结论，
 * 只有打开每个号的内容页逐条比对，才知道真实产出是 0。
 *
 * 用法：
 *   node scripts/_verify-ledger.mjs                    # 核对今天
 *   node scripts/_verify-ledger.mjs --date 2026-11-21
 *   node scripts/_verify-ledger.mjs --env TK01 --env TK05
 *   node scripts/_verify-ledger.mjs --json             # 只输出汇总 JSON
 *
 * 退出码：
 *   0  账本里的 confirmed 条目全部在平台上找到
 *   3  有 confirmed 条目在平台上找不到（发布后被删 / 账本假确认）
 *   1  账本读不到，或所有号都打不开（环境/登录问题）
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { execFileSync } from 'child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const APP_DATA = process.env.XNOWPOST_DATA_DIR
  || (process.env.APPDATA ? path.join(process.env.APPDATA, 'xnowpost') : path.join(ROOT, 'runtime'));
const LEDGER = path.join(APP_DATA, 'data', 'publish-ledger.jsonl');

const argv = process.argv.slice(2);
const has = (k) => argv.includes(k);
const val = (k, d = '') => {
  const i = argv.indexOf(k);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d;
};
const vals = (k) => argv.reduce((a, v, i) => (v === k && argv[i + 1] ? [...a, argv[i + 1]] : a), []);

/** 本地日期（和调度器日志/账本 date 字段同一口径） */
const localDate = (d = new Date()) => d.toLocaleDateString('sv-SE');
const DATE = val('--date', localDate());
const ONLY = vals('--env').map((s) => s.toUpperCase());
const JSON_OUT = has('--json');

/** 标题 → 用来比对的片段（对齐 publish-verify.js 的 titleKey 口径） */
function titleKey(title, { minLen = 4, maxLen = 20 } = {}) {
  const raw = String(title || '')
    .replace(/#[\p{L}\p{N}_]+/gu, ' ')
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  if (!raw) return '';
  const cjk = raw.match(/[\p{Script=Han}]{2,}/gu) || [];
  const latin = raw.match(/[A-Za-z0-9][A-Za-z0-9'-]{2,}/g) || [];
  const longest = (a) => a.reduce((x, y) => (y.length > x.length ? y : x), '');
  const head = cjk[0] || '';
  if (head.length >= minLen) return head.slice(0, maxLen);
  const best = longest(cjk);
  if (best.length >= minLen) return best.slice(0, maxLen);
  const bl = longest(latin);
  if (bl.length >= minLen) return bl.slice(0, maxLen);
  return '';
}

function readLedger(date) {
  if (!fs.existsSync(LEDGER)) return [];
  const rows = [];
  for (const line of fs.readFileSync(LEDGER, 'utf8').split('\n')) {
    const t = line.trim();
    if (!t) continue;
    let o;
    try { o = JSON.parse(t); } catch { continue; }
    if (String(o.date || '') !== date) continue;
    rows.push(o);
  }
  return rows;
}

/** 账本里每个号「最新一条 confirmed:true」 */
function confirmedByEnv(rows) {
  const map = new Map();
  for (const r of rows) {
    if (r.confirmed !== true) continue;
    const env = String(r.env || '').toUpperCase();
    if (!env) continue;
    if (ONLY.length && !ONLY.includes(env)) continue;
    const prev = map.get(env);
    const at = String(r.at || '');
    if (!prev || at > prev.at) map.set(env, { env, at, title: r.title || '', url: r.url || '' });
  }
  return [...map.values()].sort((a, b) => a.env.localeCompare(b.env));
}

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * ⚠️⚠️ TikTok Studio 的「Created on」列用的是**太平洋时间（UTC-8）**，
 * 不是本地时间，也不是 UTC。2026-11-21 实测吻合到分钟：
 *   账本 at=2026-11-21T04:12:21Z（北京 12:12:21）  →  平台显示 `Nov 20, 8:12 PM`
 * 北京时间减 16 小时 = 太平洋时间。所以「北京 11-21 全天」在平台上横跨
 * **Nov 20 08:00 → Nov 21 08:00**，只认 `Nov 21,` 会把一整天的作品全漏掉。
 *
 * 这个坑让我在 2026-11-21 得出过「11-21 平台 0 条 = 全是假成功」的错误结论，
 * 实际上 11 条都在，只是日期显示成 Nov 20 晚上。
 */
function platformDayMarks(dateStr) {
  const [y, m, d] = String(dateStr).split('-').map(Number);
  if (!y || !m || !d) return [];
  // 以本地正午为锚点最稳（避开时区边界），减 16 小时落到太平洋时间
  const anchor = Date.UTC(y, m - 1, d, 12, 0, 0) - 16 * 3600 * 1000;
  const la = new Date(anchor);
  const marks = new Set();
  for (const offset of [-24, 0, 24]) {          // 前后各一天，覆盖跨越的两个太平洋日期
    const t = new Date(la.getTime() + offset * 3600 * 1000);
    marks.add(`${MON[t.getUTCMonth()]} ${t.getUTCDate()},`);
  }
  return [...marks];
}

/** 平台列表行是不是「这一批」发的。
 *  ⚠️ 必须判日期：11 个号每天发几乎同标题的视频，历史同标题会命中 key 造成假阳性
 *  （2026-11-21 实测 TK02/TK06/TK07 都命中了 11-20 那一条同名作品）。 */
function isToday(line, date) {
  const marks = platformDayMarks(date);
  for (const en of marks) {
    if (line.includes(en)) return true;             // Nov 21, / Nov 20,
  }
  if (line.includes(date)) return true;             // 2026-11-21
  // 相对时间（刚刚 / N 分钟前 / N 小时前）一定就是这批
  if (/刚刚|just now|\b\d+\s*(?:分钟|小时|minute|hour)s?\s*(?:前|ago)/i.test(line)) return true;
  return false;
}

/** 跑 _check-published.mjs，拿它的列表行（每行含日期 + 可见性 + 标题） */
function readPlatform(env) {
  const script = path.join(ROOT, 'scripts', '_check-published.mjs');
  let out = '';
  try {
    out = execFileSync(process.execPath, [script, '--env', env], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 240000,
      windowsHide: true,   // CLAUDE.md 最高优先级：任何 spawn/exec 都必须带，否则闪 CMD 黑窗
      env: { ...process.env, XNOWPOST_DATA_DIR: APP_DATA },
    });
  } catch (e) {
    out = String((e && (e.stdout || e.message)) || '');
  }
  const lines = out.split('\n')
    .map((s) => s.trim())
    .filter((s) => s.startsWith('·') || /^\d+\.\s/.test(s));
  return { raw: out, lines };
}

const rows = readLedger(DATE);
if (!rows.length) {
  console.error(`❌ 账本里没有 ${DATE} 的记录：${LEDGER}`);
  process.exit(1);
}
const targets = confirmedByEnv(rows);
if (!targets.length) {
  console.error(`⚠️ ${DATE} 没有 confirmed:true 的条目（只有未确认/被拒），不需要比对`);
  process.exit(0);
}

const results = [];
let openedOk = 0;
for (const t of targets) {
  const key = titleKey(t.title);
  const { lines } = readPlatform(t.env);
  if (lines.length) openedOk += 1;
  const hit = key ? lines.filter((l) => l.includes(key)) : [];
  const hitToday = hit.filter((l) => isToday(l, DATE));
  const today = lines.filter((l) => isToday(l, DATE));
  results.push({
    env: t.env,
    at: t.at,
    title: t.title,
    key,
    platformRows: lines.length,
    found: hitToday.length > 0,
    sameTitleOlder: hit.length - hitToday.length,
    todayRows: today.length,
    sample: lines.slice(0, 2),
  });
  if (!JSON_OUT) {
    const mark = hitToday.length ? '✅' : '❌';
    console.log(`${mark} ${t.env}  账本 ${String(t.at).slice(11, 19)}  「${t.title.slice(0, 24)}」`);
    console.log(`      平台首屏 ${lines.length} 行，今天 ${today.length} 行，命中今天 ${hitToday.length} 行`
      + (hit.length > hitToday.length ? `（另有 ${hit.length - hitToday.length} 行是同标题的历史作品）` : ''));
    if (!hitToday.length && lines.length) console.log(`      首行: ${lines[0].slice(0, 110)}`);
    if (!key) console.log('      ⚠️ 标题太短，无法比对（只能人工看）');
  }
}

const lost = results.filter((r) => r.key && !r.found);
const summary = {
  date: DATE,
  ledgerConfirmed: targets.length,
  platformFound: results.filter((r) => r.found).length,
  platformMissing: lost.length,
  unverifiable: results.filter((r) => !r.key).length,
  envs: results,
};

if (JSON_OUT) {
  console.log(JSON.stringify(summary, null, 2));
} else {
  console.log('');
  console.log(`📊 ${DATE}：账本 confirmed ${summary.ledgerConfirmed} 条，`
    + `平台找到 ${summary.platformFound}，**缺失 ${summary.platformMissing}**`
    + (summary.unverifiable ? `，无法比对 ${summary.unverifiable}` : ''));
  if (summary.platformMissing) {
    console.log('   ⚠️ 缺失 = 账本说发了但内容页没有（发布后被平台删除，或账本假确认）');
  }
}

if (!openedOk) {
  console.error('❌ 所有环境都没读到内容页（环境打不开 / 登录失效），本次比对无效');
  process.exit(1);
}
process.exit(summary.platformMissing ? 3 : 0);
