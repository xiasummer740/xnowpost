/**
 * 定时任务健康巡检：一条命令回答「今天该跑的闹钟跑了吗、缺哪个、为什么」。
 *
 * 为什么需要它：判断「连续多天正常运行」现在要人肉翻四处 ——
 *   config/schedule.json（该跑什么）、data/runs/*.json（跑过什么）、
 *   data/publish-ledger.jsonl（真发出几条）、logs/scheduler-<日期>.log（为什么没跑）。
 * 这四处任何一处看漏就会把「应用没开」误判成「代码坏了」，2026-11-19 就是这么白丢一整天的。
 *
 * 用法：
 *   node scripts\_health.mjs            今天
 *   node scripts\_health.mjs 2026-11-19 指定日期
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = process.env.XNOWPOST_DATA_DIR || path.join(
  process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'xnowpost'
);

const argDay = process.argv[2];
const day = argDay || new Date().toLocaleDateString('sv-SE'); // YYYY-MM-DD

const now = new Date();
const isToday = day === now.toLocaleDateString('sv-SE');
const nowHm = now.toTimeString().slice(0, 5);

const p = (...a) => console.log(...a);
const readJson = (f, fb) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return fb; } };

p(`═══ ${day} 定时任务巡检 ${isToday ? `（现在 ${nowHm}）` : ''} ═══`);

// ── 1. 该跑什么
const schedFile = path.join(DATA, 'config', 'schedule.json');
const jobs = readJson(schedFile, []);
const arr = Array.isArray(jobs) ? jobs : (jobs.jobs || []);
const enabled = arr.filter((j) => j && j.enabled).sort((a, b) => String(a.time).localeCompare(String(b.time)));

p(`\n【1】应跑清单  文件 mtime=${fs.existsSync(schedFile) ? fs.statSync(schedFile).mtime.toLocaleString('sv-SE') : '缺失'}`);
if (!enabled.length) {
  p('  ⚠️ 一个启用的闹钟都没有 —— 今天不会有任何定时任务执行');
  p('     （scheduler.js 的 DEFAULT_JOBS 模板本身全是 enabled:false，读坏配置会静默落到这个状态）');
} else {
  for (const j of enabled) p(`  #${String(j.id).padEnd(3)} ${j.time}  ${String(j.mode).padEnd(8)} ${j.label || ''}`);
}

// ── 2. 跑过什么
const runsDir = path.join(DATA, 'data', 'runs');
const runs = fs.existsSync(runsDir)
  ? fs.readdirSync(runsDir).filter((f) => f.startsWith(day) && f.endsWith('.json'))
  : [];
const byJob = new Map();
for (const f of runs) {
  const r = readJson(path.join(runsDir, f), null);
  if (!r) continue;
  const id = String(r.jobId);
  if (!byJob.has(id)) byJob.set(id, []);
  byJob.get(id).push({ file: f, ...r });
}

/**
 * startedAt 存的是 **UTC**（`2026-11-21T04:10:00.000Z` 其实是本地 12:10）。
 * 直接 slice 出来的 HH:MM 会被当成本地时间，导致「01:10 那轮」被认成「19:00 那轮已跑」。
 * 文件名里的 HHMM 才是本地时间，优先用它。
 */
function localHmOf(r, file) {
  const m = /^\d{4}-\d{2}-\d{2}-(\d{2})(\d{2})-/.exec(file);
  if (m) return `${m[1]}:${m[2]}`;
  const d = new Date(r.startedAt || '');
  return Number.isNaN(d.getTime()) ? '??:??' : d.toLocaleTimeString('sv-SE').slice(0, 5);
}

p(`\n【2】实际轮次  ${runs.length} 个（data/runs）`);
for (const [id, list] of [...byJob.entries()].sort()) {
  list.sort((a, b) => a.file.localeCompare(b.file));
  for (const r of list) {
    const t = localHmOf(r, r.file);
    p(`  #${id.padEnd(3)} ${t}  ${String(r.mode).padEnd(8)} result=${String(r.result).padEnd(12)} ${(r.reason || '').slice(0, 70)}`);
  }
}

// ── 3. 逐条判定
// 「这个闹钟今天触发了没」的唯一硬证据是日志里的 `⏱️ 闹钟触发 #id HH:MM` ——
// 不能只看 runs 里有没有同 id 的轮次：id 会被复用/改时间（#23 从 12:10 挪到 18:00），
// 拿 id 匹配会把「上午那轮」当成「晚上这轮跑过了」（2026-11-19 的 01:10 轮一度被认成 19:00 轮）。
const schedLogPath = path.join(DATA, 'logs', `scheduler-${day}.log`);
const logText = fs.existsSync(schedLogPath) ? fs.readFileSync(schedLogPath, 'utf8') : '';
const fires = [...logText.matchAll(/闹钟触发 #(\d+) (\d{2}:\d{2})/g)].map((m) => ({ id: m[1], time: m[2] }));

// 每个闹钟是什么时候被注册进调度器的：日志里 `[日期 时刻]   ⏰ #id HH:MM → 模式`
// 注册时刻晚于它自己的触发时刻 → 到点那会儿它还不存在（改了配置/新加的任务），不是"应用没开"
const regs = [...logText.matchAll(/\[(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})\]\s+⏰ #(\d+) (\d{2}:\d{2}) →/g)]
  .map((m) => ({ at: m[2].slice(0, 5), id: m[3], time: m[4] }));
function registeredAfterTime(job) {
  const mine = regs.filter((r) => r.id === String(job.id) && r.time === String(job.time));
  if (!mine.length) return null;
  const earliest = mine.map((r) => r.at).sort()[0];
  return earliest > String(job.time) ? earliest : null;
}

p(`\n【3】逐条判定`);
let missing = 0;
const reasons = [];
for (const j of enabled) {
  const id = String(j.id);
  const fired = fires.filter((f) => f.id === id && f.time === String(j.time));
  const list = byJob.get(id) || [];
  const due = !isToday || String(j.time) <= nowHm;
  if (fired.length) {
    const ok = list.some((r) => r.result === 'ok');
    p(`  ✅ #${id} ${j.time} ${j.mode} — 已触发（${fired.map((f) => f.time).join(',')}），${list.length} 轮记录，${ok ? '有成功轮' : '无成功轮'}`);
  } else if (!due) {
    p(`  ⏳ #${id} ${j.time} ${j.mode} — 还没到时间`);
  } else {
    missing++;
    const late = registeredAfterTime(j);
    if (late) {
      p(`  ➖ #${id} ${j.time} ${j.mode} — 到点时这个闹钟还没注册（${late} 才载入），不算漏跑`);
      reasons.push('late-register');
    } else {
      const sameId = list.length ? `（同日同 id 有 ${list.map((r) => localHmOf(r, r.file)).join(',')} 的轮次，但不是这个时间点）` : '';
      p(`  ❌ #${id} ${j.time} ${j.mode} — 到点了但没触发${sameId}`);
      reasons.push('missed');
    }
  }
}

// ── 4. 真发出几条
const ledger = path.join(DATA, 'data', 'publish-ledger.jsonl');
if (fs.existsSync(ledger)) {
  const lines = fs.readFileSync(ledger, 'utf8').split('\n').filter(Boolean);
  const todays = [];
  for (const l of lines) {
    try {
      const r = JSON.parse(l);
      const at = String(r.at || r.publishedAt || '');
      // 账本时间是 UTC，转成本地日期再比
      const d = new Date(at.endsWith('Z') ? at : at.replace(' ', 'T') + 'Z');
      if (!Number.isNaN(d.getTime()) && d.toLocaleDateString('sv-SE') === day) todays.push(r);
    } catch { /* 跳过坏行 */ }
  }
  const conf = todays.filter((r) => r.confirmed === true).length;
  p(`\n【4】发布账本  当天 ${todays.length} 行，confirmed=${conf}，未确认=${todays.length - conf}`);
  const envCount = {};
  for (const r of todays) envCount[r.env] = (envCount[r.env] || 0) + 1;
  if (Object.keys(envCount).length) p(`     按环境：${Object.entries(envCount).map(([k, v]) => `${k}×${v}`).join(' ')}`);
} else {
  p('\n【4】发布账本  文件不存在');
}

// ── 5. 为什么没跑：日志里的异常行 + 调度器自报的状态文件
const schedLog = path.join(DATA, 'logs', `scheduler-${day}.log`);
let lastLogAt = '';
const statusFile = path.join(DATA, 'data', 'schedule-status.json');
const schedStatus = readJson(statusFile, null);
p(`\n【5】调度器日志  ${fs.existsSync(schedLog) ? `${(fs.statSync(schedLog).size / 1024).toFixed(0)} KB，最后写入 ${fs.statSync(schedLog).mtime.toLocaleTimeString('sv-SE')}` : '缺失'}`);
if (schedStatus && schedStatus.enabled === 0) {
  p(`  🚨 调度器自报：当前 0 个启用闹钟（自 ${schedStatus.since || schedStatus.at}）—— ${schedStatus.note || ''}`);
  p(`     ${schedStatus.hint || ''}`);
}
if (fs.existsSync(schedLog)) {
  const text = fs.readFileSync(schedLog, 'utf8');
  const PATTERNS = [
    ['没有启用的定时任务', '⚠️ 全部闹钟被禁用/配置读坏 → 一整天不会执行'],
    ['读取 schedule.json 失败', '⚠️ 配置读取失败 → 退回全禁用的 DEFAULT_JOBS'],
    ['schedule.json 格式不是数组', '⚠️ 配置文件格式坏了'],
    ['被关闭/重启', '⚠️ 应用中途退出'],
    ['闹钟触发', '⏱️ 触发记录'],
  ];
  for (const [pat, label] of PATTERNS) {
    const hits = text.split('\n').filter((l) => l.includes(pat));
    if (!hits.length) continue;
    p(`  ${label}：${hits.length} 次`);
    for (const h of hits.slice(0, 4)) p(`     ${h.trim().slice(0, 110)}`);
  }
  const first = text.split('\n')[0] || '';
  const lastLine = text.trim().split('\n').pop() || '';
  const lm = /\[(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}):\d{2}\]/.exec(lastLine);
  lastLogAt = lm ? lm[2] : '';
  p(`  首行：${first.trim().slice(0, 90)}`);
  p(`  末行：${lastLine.trim().slice(0, 90)}`);
}

// ── 6. 结论
p(`\n【6】结论`);
const disabledAll = /没有启用的定时任务/.test(logText);
const missed = reasons.filter((r) => r === 'missed').length;
if (missed) {
  p(`  ❌ ${missed} 个启用闹钟到点了但没触发`);
  if (disabledAll) {
    p('     直接原因：日志里有「没有启用的定时任务」→ 那一刻 schedule.json 里一个 enabled 都没有。');
    p('     要么用户全关了，要么配置被写坏后退回 DEFAULT_JOBS（scheduler.js:88 两个模板都是 enabled:false）。');
  } else if (lastLogAt && isToday && lastLogAt < nowHm) {
    p(`     直接原因：调度器日志停在前面的 ${lastLogAt}，之后没有任何输出 → 应用/调度器没在运行（应用退出=定时不执行，无补跑）。`);
  } else {
    p('     查【5】：没有「没有启用的定时任务」，也没有读到配置失败 → 看日志末行是什么时候，判断应用是否中途退出。');
  }
} else if (!enabled.length) {
  p('  ⚠️ 没有启用的闹钟，今天注定什么都不跑');
} else {
  const late = reasons.filter((r) => r === 'late-register').length;
  p(`  ✅ 所有到点的启用闹钟都已触发${late ? `（${late} 个是改配置后才注册的，不算漏跑）` : ''}`);
}
process.exit(missed ? 1 : 0);
