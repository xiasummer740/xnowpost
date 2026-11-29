#!/usr/bin/env node
// 一轮定时任务跑完后的一次性核对：runs 记录 / 发布账本 / 会话标记 三方对照。
//
// 用法：
//   node scripts\_check-run.mjs                    # 今天最新一轮
//   node scripts\_check-run.mjs --date 2026-11-21 --hhmm 1800
//
// 三方来源：
//   1. data/runs/<date>-<hhmm>-<jobId>.json   —— 调度器写的轮次记录（逐号结论）
//   2. data/publish-ledger.jsonl              —— 发布器写的账本（每号一条，带 confirmed）
//   3. output/<date>/pm_HHMM/.published       —— 会话标记（JSON，含 confirmed/publishedAt）
// 三者对不上就是问题，脚本只报告不判断（判断留给人和上层）。

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

process.env.XNOWPOST_DATA_DIR ??= join(process.env.APPDATA || '', 'xnowpost');
const DATA = process.env.XNOWPOST_DATA_DIR;

const argv = process.argv.slice(2);
const argOf = (name, dflt) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
};
const today = new Date().toLocaleDateString('sv-SE');
const date = argOf('date', today);

// ---- 1. runs 记录 ----
const runsDir = join(DATA, 'data', 'runs');
if (!existsSync(runsDir)) {
  console.error(`❌ 找不到 ${runsDir}`);
  process.exit(1);
}
const wantHhmm = argOf('hhmm', '');
const runFiles = readdirSync(runsDir)
  .filter((f) => f.startsWith(`${date}-`) && f.endsWith('.json'))
  .filter((f) => !wantHhmm || f.split('-')[3] === wantHhmm)
  .sort();
if (!runFiles.length) {
  console.error(`❌ ${date} ${wantHhmm || ''} 没有轮次记录`);
  process.exit(1);
}
const run = JSON.parse(readFileSync(join(runsDir, runFiles[runFiles.length - 1]), 'utf8'));

const fmtMs = (ms) => {
  if (!ms && ms !== 0) return '?';
  const m = Math.round(ms / 60000);
  return m >= 60 ? `${(m / 60).toFixed(1)} 小时` : `${m} 分钟`;
};
console.log(`\n轮次 ${run.date} ${runFiles[runFiles.length - 1].split('-')[3]} (#${run.jobId} ${run.label})`);
console.log(`结果 ${run.result}  —  ${run.reason || '（无 reason）'}`);
console.log(`耗时 ${fmtMs(run.durationMs)}   ${run.startedAt} → ${run.finishedAt}`);
if (run.session) console.log(`会话 ${run.session}`);

// ---- 2. 发布账本（时间窗内） ----
const lo = run.startedAtMs - 60000;
const hi = run.finishedAtMs + 60000;
const ledger = [];
const ledgerPath = join(DATA, 'data', 'publish-ledger.jsonl');
if (existsSync(ledgerPath)) {
  for (const line of readFileSync(ledgerPath, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    const t = Date.parse(row.at);
    if (row.date === run.date && t >= lo && t <= hi) ledger.push(row);
  }
}

// ---- 3. 会话标记（时间窗内新建/更新的 .published） ----
const outDir = join(DATA, 'output', run.date);
const marks = [];
if (existsSync(outDir)) {
  for (const name of readdirSync(outDir)) {
    const p = join(outDir, name, '.published');
    if (!existsSync(p)) continue;
    let m;
    try { m = JSON.parse(readFileSync(p, 'utf8')); } catch { m = {}; }
    const t = Date.parse(m.publishedAt || 0);
    if (Number.isFinite(t) && t >= lo && t <= hi) marks.push({ session: name, ...m });
  }
}

// ---- 4. 逐号对照 ----
const envs = (run.planned && run.planned.length ? run.planned : (run.accounts || []).map((a) => a.env));
const accByEnv = new Map((run.accounts || []).map((a) => [a.env, a]));
const rows = envs.map((env) => {
  const acc = accByEnv.get(env);
  const led = ledger.filter((r) => r.env === env);
  const mk = marks.filter((m) => (m.env || m.browserEnv) === env);
  const ledOk = led.filter((r) => r.confirmed === true).length;
  const ledBad = led.filter((r) => r.confirmed !== true).length;
  return {
    env,
    runLevel: acc ? (acc.level === 'ok' ? '✅' : acc.level === 'error' ? '❌' : `(${acc.level})`) : '—',
    runText: acc ? acc.text : '（无结论）',
    led: led.length,
    ledOk,
    ledBad,
    mark: mk.length,
    markOk: mk.filter((m) => m.confirmed === true).length,
  };
});

const pad = (s, n) => String(s).padEnd(n);
console.log(`\n${pad('环境', 7)}${pad('runs', 6)}${pad('账本', 6)}${pad('已确认', 8)}${pad('标记', 6)}${pad('标记确认', 9)}结论`);
console.log('─'.repeat(78));
let flag = 0;
for (const r of rows) {
  const notes = [];
  if (r.runLevel === '✅' && r.ledOk === 0) notes.push('runs 说成功但账本没记已确认');
  if (r.runLevel === '❌' && r.ledOk > 0) notes.push('runs 说失败但账本记了已确认');
  // 账本里同一号可能有多条（每次点 Post 记一条），只要有一条 confirmed 就不算问题
  if (r.ledBad > 0 && r.ledOk === 0) notes.push(`账本 ${r.ledBad} 条全未确认`);
  if (r.runLevel === '—') notes.push('记录里没这个号');
  if (notes.length) flag++;
  console.log(
    pad(r.env, 7) + pad(r.runLevel, 6) + pad(r.led, 6) + pad(r.ledOk, 8) +
    pad(r.mark, 6) + pad(r.markOk, 9) + (notes.length ? '⚠️ ' + notes.join('；') : '一致')
  );
}
console.log('─'.repeat(78));
console.log(`合计：${rows.length} 个号，账本 ${ledger.length} 条（已确认 ${ledger.filter((r) => r.confirmed === true).length}），标记 ${marks.length} 份，异常 ${flag} 个号`);

// 账本里有但不在 planned 的（多发的号）
const extra = [...new Set(ledger.map((r) => r.env))].filter((e) => !envs.includes(e));
if (extra.length) console.log(`⚠️ 账本里出现了计划外的环境：${extra.join(', ')}`);

// 未确认的明细（要人工去内容页核对的那几条）
const envsOk = new Set(ledger.filter((r) => r.confirmed === true).map((r) => r.env));
const unconfirmed = ledger.filter((r) => r.confirmed !== true && !envsOk.has(r.env));
if (unconfirmed.length) {
  console.log('\n未确认明细（点过 Post 但没证明公开）：');
  for (const r of unconfirmed) console.log(`  ${r.env}  ${r.session}  ${r.title}  ${r.url}`);
}
console.log('');
