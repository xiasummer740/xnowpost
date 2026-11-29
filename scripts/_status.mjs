/**
 * 多日运行状况总览 —— 回答一个问题：这台机器上的定时任务，最近 N 天到底跑成什么样。
 *
 * 为什么需要独立脚本：目标里"连续多天正常运行"没法靠单轮核对（`_check-run.mjs`）回答。
 * 这里只做聚合，不做判定：按天列出每轮的时间/结果/发布条数/确认条数，
 * 以及每天"有轮次的时间段"跨度 —— 应用离线导致漏跑时，跨度会立刻露出来。
 *
 * 用法：
 *   node scripts\_status.mjs               # 最近 10 天
 *   node scripts\_status.mjs --days 20
 *   node scripts\_status.mjs --date 2026-11-21   # 只看某天
 */
import fs from 'node:fs';
import path from 'node:path';

const dataDir = process.env.XNOWPOST_DATA_DIR || path.join(process.env.APPDATA || '', 'xnowpost');
const args = process.argv.slice(2);
const daysArg = args.indexOf('--days');
const onlyDateArg = args.indexOf('--date');
const days = daysArg >= 0 ? Number(args[daysArg + 1]) || 10 : 10;
const onlyDate = onlyDateArg >= 0 ? args[onlyDateArg + 1] : '';

const runsDir = path.join(dataDir, 'data', 'runs');
const ledgerPath = path.join(dataDir, 'data', 'publish-ledger.jsonl');

if (!fs.existsSync(runsDir)) {
  console.error(`❌ 找不到轮次目录: ${runsDir}`);
  process.exit(1);
}

// ---------- 轮次记录 ----------
const runs = [];
for (const f of fs.readdirSync(runsDir)) {
  if (!f.endsWith('.json')) continue;
  const m = f.match(/^(\d{4}-\d{2}-\d{2})-(\d{4})-(.+)\.json$/);
  if (!m) continue;
  const raw = JSON.parse(fs.readFileSync(path.join(runsDir, f), 'utf8'));
  runs.push({
    file: f,
    date: m[1],
    hhmm: m[2],
    jobId: m[3],
    result: raw.result || '?',
    reason: (raw.reason || '').slice(0, 60),
    durationMs: raw.durationMs || 0,
    startedAtMs: raw.startedAtMs || 0,
    accounts: Array.isArray(raw.accounts) ? raw.accounts.length : 0,
  });
}
runs.sort((a, b) => (a.date + a.hhmm).localeCompare(b.date + b.hhmm));

// ---------- 发布账本 ----------
const ledger = [];
if (fs.existsSync(ledgerPath)) {
  for (const line of fs.readFileSync(ledgerPath, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { ledger.push(JSON.parse(line)); } catch (_) { /* 跳过坏行 */ }
  }
}

const byDate = new Map();
for (const r of runs) {
  if (onlyDate && r.date !== onlyDate) continue;
  if (!byDate.has(r.date)) byDate.set(r.date, []);
  byDate.get(r.date).push(r);
}
const dates = [...byDate.keys()].sort().slice(-days);

const icon = (r) => ({ ok: '✅', failed: '❌', partial: '🟡', skipped: '⏭️', interrupted: '⛔', timeout: '⏰', unconfirmed: '❓' }[r] || '·');
const fmtDur = (ms) => (ms ? `${Math.round(ms / 60000)}m` : '—');

console.log(`📊 XNOWPost 运行总览（${dataDir}）`);
console.log(`   最近 ${dates.length} 天，共 ${runs.length} 轮记录\n`);

for (const d of dates) {
  const list = byDate.get(d);
  const dayLedger = ledger.filter((x) => String(x.at || '').slice(0, 10) === d);
  const okCount = list.filter((r) => r.result === 'ok').length;
  const failCount = list.filter((r) => r.result === 'failed').length;
  const confirmed = dayLedger.filter((x) => x.confirmed === true).length;
  const span = list.length ? `${list[0].hhmm}–${list[list.length - 1].hhmm}` : '—';

  console.log(`${d}  轮次 ${String(list.length).padStart(2)}（✅${okCount} ❌${failCount}）  时段 ${span}  账本 ${dayLedger.length} 条 / 确认 ${confirmed}`);
  for (const r of list) {
    console.log(`    ${icon(r.result)} ${r.hhmm}  #${r.jobId.padEnd(4)} ${r.result.padEnd(11)} ${fmtDur(r.durationMs).padStart(4)}  账号 ${String(r.accounts).padStart(2)}  ${r.reason}`);
  }
}

// ---------- 连续性判定 ----------
const today = new Date();
const lastN = [];
for (let i = 0; i < days; i++) {
  const d = new Date(today.getTime() - i * 86400000);
  const s = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  lastN.push(s);
}
const missing = lastN.filter((d) => !byDate.has(d));
const failedDays = lastN.filter((d) => (byDate.get(d) || []).some((r) => r.result === 'failed'));

console.log('\n—— 连续性 ——');
if (onlyDate) {
  // 指定单日时不判连续性：byDate 已被 --date 过滤掉其它日期，
  // 拿它跟"最近 N 天"比会得出"只有 1 天有记录"这种误导结论
  console.log(`（--date ${onlyDate} 模式，不判连续性）`);
} else {
  console.log(`最近 ${days} 天里有轮次记录: ${days - missing.length} 天`);
  if (missing.length) console.log(`  完全没有轮次: ${missing.join(', ')}  （应用离线或当天无任务）`);
  if (failedDays.length) console.log(`  有失败轮次: ${failedDays.join(', ')}`);
  if (!missing.length && !failedDays.length) console.log('  ✅ 每天都有轮次且无失败');
}
