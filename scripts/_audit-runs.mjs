/**
 * 盘点：最近 N 天所有调度轮次的真实结果。
 * 只读 data/runs/*.json，不改任何东西。
 */
import fs from 'node:fs';
import path from 'node:path';

const DATA = process.env.XNOWPOST_DATA_DIR || path.join(process.env.APPDATA || '', 'xnowpost');
const RUNS = path.join(DATA, 'data', 'runs');
const DAYS = Number(process.argv[2] || 14);
const since = Date.now() - DAYS * 86400_000;

if (!fs.existsSync(RUNS)) {
  console.log('没有 runs 目录:', RUNS);
  process.exit(1);
}

const files = fs.readdirSync(RUNS).filter((f) => f.endsWith('.json')).sort();
const rows = [];
for (const f of files) {
  let j;
  try { j = JSON.parse(fs.readFileSync(path.join(RUNS, f), 'utf-8')); } catch { continue; }
  const ms = j.finishedAtMs || j.startedAtMs || 0;
  if (!ms || ms < since) continue;
  rows.push({
    file: f,
    mode: j.mode || j.jobMode || '?',
    platform: j.platform || '?',
    result: j.result || '?',
    reason: String(j.reason || '').slice(0, 90),
    accounts: Array.isArray(j.accounts) ? j.accounts : [],
    planned: Array.isArray(j.planned) ? j.planned : [],
    tookSec: j.tookSec || 0,
    ms,
  });
}

console.log(`=== 最近 ${DAYS} 天共 ${rows.length} 轮 ===\n`);

// 按 result 汇总
const byResult = {};
for (const r of rows) byResult[r.result] = (byResult[r.result] || 0) + 1;
console.log('按结果：');
for (const [k, v] of Object.entries(byResult).sort((a, b) => b[1] - a[1])) {
  console.log(`  ${String(k).padEnd(12)} ${String(v).padStart(3)} 轮  (${((v / rows.length) * 100).toFixed(0)}%)`);
}

// 按 mode 汇总
console.log('\n按任务类型：');
const byMode = {};
for (const r of rows) {
  const k = r.mode;
  byMode[k] = byMode[k] || { n: 0, ok: 0, bad: 0, plat: new Set() };
  byMode[k].n++;
  if (r.result === 'ok') byMode[k].ok++; else byMode[k].bad++;
  byMode[k].plat.add(r.platform);
}
for (const [k, v] of Object.entries(byMode).sort((a, b) => b[1].n - a[1].n)) {
  const rate = ((v.ok / v.n) * 100).toFixed(0);
  console.log(`  ${String(k).padEnd(10)} ${String(v.n).padStart(3)} 轮  全成功 ${String(v.ok).padStart(2)} / 有问题 ${String(v.bad).padStart(2)}  成功率 ${rate}%  [${[...v.plat].join(',')}]`);
}

// 按平台汇总
console.log('\n按平台：');
const byPlat = {};
for (const r of rows) {
  const k = r.platform;
  byPlat[k] = byPlat[k] || { n: 0, ok: 0 };
  byPlat[k].n++;
  if (r.result === 'ok') byPlat[k].ok++;
}
for (const [k, v] of Object.entries(byPlat).sort((a, b) => b[1].n - a[1].n)) {
  console.log(`  ${String(k).padEnd(12)} ${String(v.n).padStart(3)} 轮  全成功 ${String(v.ok).padStart(2)}  (${((v.ok / v.n) * 100).toFixed(0)}%)`);
}

// 逐号成功率（warmup/batch/collect 才有逐号结论）
console.log('\n逐号结论（只看有 accounts 的轮次）：');
const withAcc = rows.filter((r) => r.accounts.length);
let totalOk = 0;
let totalAll = 0;
for (const r of withAcc) {
  const ok = r.accounts.filter((a) => a.level === 'ok').length;
  totalOk += ok;
  totalAll += r.accounts.length;
  const miss = r.planned.length ? ` 计划${r.planned.length}` : '';
  const ms = new Date(r.ms).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  console.log(`  ${ms}  ${String(r.mode).padEnd(9)} ${r.result.padEnd(12)} 号 ${ok}/${r.accounts.length}${miss}  ${r.reason.slice(0, 60)}`);
}
if (totalAll) {
  console.log(`\n  → 所有轮次合计：成功 ${totalOk}/${totalAll} 个号次 = ${((totalOk / totalAll) * 100).toFixed(0)}%`);
}

// 失败原因 top
console.log('\n失败原因分布（非 ok 的轮次）：');
const reasons = {};
for (const r of rows) {
  if (r.result === 'ok') continue;
  const key = r.reason
    .replace(/\d+/g, 'N')
    .replace(/[（(].*?[)）]/g, '')
    .slice(0, 50);
  reasons[key] = (reasons[key] || 0) + 1;
}
for (const [k, v] of Object.entries(reasons).sort((a, b) => b[1] - a[1]).slice(0, 12)) {
  console.log(`  ${String(v).padStart(3)}×  ${k}`);
}
