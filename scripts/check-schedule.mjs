#!/usr/bin/env node
/**
 * 调度配置体检（只读巡检脚本）
 *
 * 背景：运行时 `config/schedule.json` 里的任务全部 enabled=false 时，调度器只会写一行
 * 「没有启用的定时任务」就返回，界面上却看不出「引用了一个不存在的账号」这类问题。
 * 这个脚本把三类问题一次性摊开：账号引用孤儿、启用状态、平台不一致。
 *
 * 硬约束：**只读**。本脚本不写任何配置文件，唯一输出是 stdout。
 *
 * 用法：
 *   node scripts/check-schedule.mjs
 *   XNOWPOST_DATA_DIR=E:\software\XNOWPost-data node scripts/check-schedule.mjs   (PowerShell:
 *   $env:XNOWPOST_DATA_DIR = "E:\software\XNOWPost-data"; node scripts/check-schedule.mjs)
 *
 * 退出码：0 = 全绿；1 = 有问题（孤儿引用 / 平台不一致 / 全部停用 / 读配置失败）
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

// ---------- 定位数据目录 ----------

/** 候选数据目录（按优先级）：环境变量 → user.json 里的 dataDir → Electron 默认目录 */
function resolveDataDir() {
  const tried = [];
  const push = (p) => { if (p && !tried.includes(p)) tried.push(p); };

  push(process.env.XNOWPOST_DATA_DIR);

  // Electron userData 默认位置（各平台）
  const appNames = ['XNOWPost', 'xnowpost', 'XNOWPost-data'];
  for (const n of appNames) {
    if (process.platform === 'win32') push(path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), n));
    else if (process.platform === 'darwin') push(path.join(os.homedir(), 'Library', 'Application Support', n));
    else push(path.join(os.homedir(), '.config', n));
  }

  // 仓库内 data/（仅当确实是 Electron userData 布局）
  push(path.join(process.cwd(), 'data'));

  for (const dir of tried) {
    if (fs.existsSync(path.join(dir, 'config', 'schedule.json'))
      || fs.existsSync(path.join(dir, 'config', 'user.json'))) {
      return { dir, tried };
    }
  }
  return { dir: null, tried };
}

// ---------- 小工具 ----------

const C = process.stdout.isTTY
  ? { red: '\x1b[31m', green: '\x1b[32m', yellow: '\x1b[33m', dim: '\x1b[2m', bold: '\x1b[1m', off: '\x1b[0m' }
  : { red: '', green: '', yellow: '', dim: '', bold: '', off: '' };

function readJson(file, label) {
  if (!fs.existsSync(file)) {
    return { ok: false, error: `${label} 不存在：${file}` };
  }
  try {
    const raw = fs.readFileSync(file, 'utf8');
    return { ok: true, value: JSON.parse(raw), raw };
  } catch (e) {
    return { ok: false, error: `${label} 解析失败（${file}）：${e.message}` };
  }
}

function statMtime(file) {
  try { return fs.statSync(file).mtime.toLocaleString('sv-SE'); } catch { return '?'; }
}

/** 把 "02,05, INS01" 这类字段拆成账号名数组（容忍中文逗号、顿号、空格、分号） */
function splitAccounts(value) {
  if (value === undefined || value === null) return [];
  if (Array.isArray(value)) return value.map((s) => String(s).trim()).filter(Boolean);
  return String(value)
    .split(/[,，、;；\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function padDisplay(s, width) {
  // 中文按 2 列宽对齐
  const w = [...String(s)].reduce((n, ch) => n + (/[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/u.test(ch) ? 2 : 1), 0);
  return String(s) + ' '.repeat(Math.max(0, width - w));
}

const PLATFORM_LABEL = {
  tiktok: 'tiktok',
  instagram: 'instagram',
  youtube: 'youtube',
  ins: 'instagram',
};

/** 从账号名猜平台（只认明确前缀：INS 开头=instagram、YT 开头=youtube、TT 开头=tiktok），猜不出返回 '' */
function guessPlatformByName(name) {
  const n = String(name || '').trim().toUpperCase();
  if (/^INS/.test(n)) return 'instagram';
  if (/^YT/.test(n)) return 'youtube';
  if (/^TT/.test(n)) return 'tiktok';
  return '';
}

// ---------- 主流程 ----------

const issues = [];   // { kind, text }
const orphans = [];   // { jobId, field, account, guessed }
const platformConflicts = []; // { jobId, account, accountPlatform, jobPlatform }
const allRefs = new Map(); // account -> { jobs:Set<id>, fields:Set }

function addIssue(kind, text) { issues.push({ kind, text }); }

function main() {
  console.log(`${C.bold}=== XNOWPOST 调度配置体检 ===${C.off}`);

  const { dir: DATA_DIR, tried } = resolveDataDir();
  if (!DATA_DIR) {
    console.log(`${C.red}✗ 找不到数据目录。${C.off}`);
    console.log(`  已尝试：`);
    for (const t of tried) console.log(`   - ${t}`);
    console.log(`  修法：设置环境变量 XNOWPOST_DATA_DIR 指向运行时数据目录，例如`);
    console.log(`        PowerShell: $env:XNOWPOST_DATA_DIR = "E:\\software\\XNOWPost-data"; node scripts/check-schedule.mjs`);
    process.exitCode = 1;
    return;
  }

  const SCHEDULE_FILE = path.join(DATA_DIR, 'config', 'schedule.json');
  const USER_FILE = path.join(DATA_DIR, 'config', 'user.json');
  const META_FILE = path.join(DATA_DIR, 'data', 'account-meta.json');
  const STATUS_FILE = path.join(DATA_DIR, 'data', 'schedule-status.json');

  console.log(`数据目录: ${DATA_DIR}`);
  console.log(`闹钟配置: ${SCHEDULE_FILE}  ${C.dim}(mtime ${statMtime(SCHEDULE_FILE)})${C.off}`);
  console.log(`账号配置: ${USER_FILE}  ${C.dim}(mtime ${statMtime(USER_FILE)})${C.off}`);
  console.log('');

  // ---- 读配置 ----
  const sched = readJson(SCHEDULE_FILE, 'schedule.json');
  if (!sched.ok) {
    console.log(`${C.red}✗ ${sched.error}${C.off}`);
    if (fs.existsSync(STATUS_FILE)) {
      const st = readJson(STATUS_FILE, 'schedule-status.json');
      if (st.ok) console.log(`  调度器状态文件：enabled=${st.value.enabled} total=${st.value.total} since=${st.value.since || '?'}`);
    }
    addIssue('config', sched.error);
    process.exitCode = 1;
    printSummary([]);
    return;
  }

  const user = readJson(USER_FILE, 'user.json');
  if (!user.ok) {
    console.log(`${C.red}✗ ${user.error}${C.off}`);
    addIssue('config', user.error);
    process.exitCode = 1;
  }

  // ---- 账号表 ----
  const accounts = (user.ok && Array.isArray(user.value.accounts)) ? user.value.accounts : [];
  const accountMap = new Map();  // name -> account object
  for (const a of accounts) {
    const name = String((a && a.name) || '').trim();
    if (name) accountMap.set(name, a);
  }

  // account-meta.json：证明「这个号登录过、抓过资料」，但没进 user.json 主配置表
  let metaNames = new Set();
  const meta = readJson(META_FILE, 'account-meta.json');
  if (meta.ok && meta.value) {
    if (Array.isArray(meta.value)) metaNames = new Set(meta.value.map((x) => String((x && (x.name || x.account)) || '').trim()).filter(Boolean));
    else if (typeof meta.value === 'object') metaNames = new Set(Object.keys(meta.value).map((s) => s.trim()).filter(Boolean));
  }

  if (user.ok) {
    console.log(`账号表：user.json 里 ${accounts.length} 个账号${meta.ok ? `（account-meta.json 里另有 ${metaNames.size} 条资料）` : ''}`);
    console.log('');
  }

  // ---- 任务 ----
  const jobs = Array.isArray(sched.value) ? sched.value : null;
  if (!jobs) {
    const msg = 'schedule.json 顶层不是数组（调度器只认数组，见 src/scheduler.js:1188）';
    console.log(`${C.red}✗ ${msg}${C.off}`);
    addIssue('config', msg);
    process.exitCode = 1;
    printSummary([]);
    return;
  }

  const rows = [];  // 汇总表原始行

  // ===== ① 引用完整性 + ③ 平台一致性（一次遍历收齐） =====
  for (const job of jobs) {
    const id = job && job.id != null ? job.id : '?';
    const time = String((job && job.time) || '?');
    const label = String((job && job.label) || '');
    const mode = String((job && job.mode) || '');
    const jobPlatform = String((job && job.platform) || '').trim().toLowerCase();

    const fields = ['account', 'warmupAccounts', 'collectAccounts'];
    const refs = [];  // { field, name }
    for (const f of fields) {
      for (const name of splitAccounts(job && job[f])) refs.push({ field: f, name });
    }

    let jobOrphan = 0;
    let jobConflict = 0;
    const seenPlatforms = new Set();

    for (const r of refs) {
      if (!allRefs.has(r.name)) allRefs.set(r.name, { jobs: new Set(), fields: new Set() });
      const rec = allRefs.get(r.name);
      rec.jobs.add(id);
      rec.fields.add(r.field);

      const acc = accountMap.get(r.name);
      const guessed = guessPlatformByName(r.name);

      if (!acc) {
        jobOrphan += 1;
        orphans.push({ jobId: id, field: r.field, account: r.name, guessed });
        let extra = '';
        if (metaNames.has(r.name)) extra = '；account-meta.json 里有它的资料 → 说明这个号登录过，只是没进 user.json 的 accounts 表';
        if (guessed) extra += `；按名字猜是 ${guessed}`;
        addIssue('orphan', `任务 #${id}（${time} ${label}）的 ${r.field} 引用了账号「${r.name}」，但 user.json 的 accounts[].name 里没有它${extra}`);
        // 孤儿也参与平台判定：用名字猜的平台跟任务平台比
        if (guessed) seenPlatforms.add(guessed);
        continue;
      }

      const accPlatform = String(acc.platform || '').trim().toLowerCase();
      if (accPlatform) seenPlatforms.add(accPlatform);

      if (jobPlatform && accPlatform && jobPlatform !== accPlatform) {
        jobConflict += 1;
        platformConflicts.push({ jobId: id, account: r.name, accountPlatform: accPlatform, jobPlatform });
        addIssue('platform', `任务 #${id}（${time} ${label}）platform=${jobPlatform}，却引用了 ${accPlatform} 账号「${r.name}」（${r.field}）`);
      }
    }

    // 隐性问题：跨平台混引（任务没写 platform 也没关系，照样会串）
    if (seenPlatforms.size > 1) {
      addIssue('platform', `任务 #${id}（${time} ${label}）引用的账号跨了 ${[...seenPlatforms].join(' / ')} 多个平台${jobPlatform ? '' : '（且任务没写 platform 字段）'}`);
    }
    // 任务写了 platform 但一个账号都没引用
    if (jobPlatform && refs.length === 0 && mode !== 'collect' && mode !== 'batch') {
      addIssue('platform', `任务 #${id}（${time} ${label}）platform=${jobPlatform}，但没有任何账号引用（到点会因缺账号跳过）`);
    }

    rows.push({
      id, time, mode, label,
      enabled: !!(job && job.enabled),
      platform: jobPlatform || '(空)',
      refCount: refs.length,
      orphan: jobOrphan,
      conflict: jobConflict,
    });
  }

  // ===== ① 输出孤儿引用 =====
  console.log(`${C.bold}【1】账号引用完整性（warmupAccounts / collectAccounts / account → user.json accounts[].name）${C.off}`);
  if (orphans.length === 0) {
    console.log(`  ${C.green}✓ 无孤儿引用${C.off}（共校验 ${allRefs.size} 个不同账号名）`);
  } else {
    const perJob = new Map();
    for (const o of orphans) {
      if (!perJob.has(o.jobId)) perJob.set(o.jobId, []);
      perJob.get(o.jobId).push(o);
    }
    for (const [id, list] of perJob) {
      const names = [...new Set(list.map((o) => o.account))];
      const fields = [...new Set(list.map((o) => o.field))].join(' + ');
      console.log(`  ${C.red}✗${C.off} 任务 #${id}：孤儿引用 ${names.length} 个 —— ${names.join(', ')}  ${C.dim}(${fields})${C.off}`);
      for (const n of names) {
        const o = list.find((x) => x.account === n);
        if (metaNames.has(n)) console.log(`      ${C.dim}└ ${n}：account-meta.json 里有资料（登录过），但没进 user.json 的 accounts 表${C.off}`);
      }
    }
    console.log(`  ${C.red}合计 ${orphans.length} 处孤儿引用，涉及 ${new Set(orphans.map((o) => o.account)).size} 个账号名${C.off}`);
  }
  console.log('');

  // ===== ② 启用状态 =====
  const enabledJobs = rows.filter((r) => r.enabled);
  console.log(`${C.bold}【2】启用状态${C.off}`);
  console.log(`  enabled: ${enabledJobs.length} / 总数 ${rows.length}`);
  if (enabledJobs.length) {
    for (const r of enabledJobs) {
      console.log(`  ${C.green}●${C.off} #${r.id}  ${r.time}  ${r.label}  ${C.dim}[${r.mode} / ${r.platform} / 引用 ${r.refCount} 个账号]${C.off}`);
    }
  } else if (rows.length) {
    console.log(`  ${C.red}${C.bold}⚠️ 全部 ${rows.length} 个任务 enabled=false —— 调度器今天不会执行任何任务${C.off}`);
    console.log(`  ${C.yellow}可能是老版本留下的出厂模板（2026-12-22 起 scheduler.js 不再预置，SEED_JOBS 是空列表）${C.off}`);
    console.log(`  ${C.dim}判据：schedule.json 里若出现 id=1/2、mode='auto'/'video'、label='视频+图文' 这类条目，就是旧版出厂模板（1.13.153 及之前首次启动自动写入的，整份模板都是 enabled:false）；${C.off}`);
    console.log(`  ${C.dim}      反过来，若条目还是你自己的 id/label，说明文件没被覆盖，是界面把开关关掉了。${C.off}`);
    const looksLikeDefault = jobs.some((j) => j && [1, 2].includes(Number(j.id)) && ['auto', 'video'].includes(String(j.mode)));
    console.log(`  ${C.dim}本文件实测：${looksLikeDefault ? '符合旧版出厂模板特征 → 是老版本写的示例，可以删' : '不符合出厂模板（id/label 是真任务）→ 是保存下来的开关状态'}${C.off}`);
    addIssue('disabled', `全部 ${rows.length} 个任务 enabled=false`);
  }
  // 与调度器自己写下的状态文件对照
  const st = readJson(STATUS_FILE, 'schedule-status.json');
  if (st.ok) {
    const v = st.value || {};
    console.log(`  ${C.dim}调度器状态文件：enabled=${v.enabled} total=${v.total} since=${v.since || '?'} at=${v.at || '?'}${C.off}`);
    if (v.note) console.log(`  ${C.dim}  note: ${v.note}${C.off}`);
  } else {
    console.log(`  ${C.dim}（没有 schedule-status.json：调度器可能没启动过，或本目录不是运行时目录）${C.off}`);
  }
  console.log('');

  // ===== ③ 平台一致性 =====
  console.log(`${C.bold}【3】平台一致性（任务 platform vs 引用账号的实际 platform）${C.off}`);
  if (platformConflicts.length === 0) {
    const multi = issues.filter((i) => i.kind === 'platform');
    if (multi.length === 0) console.log(`  ${C.green}✓ 无平台不一致${C.off}`);
    else for (const i of multi) console.log(`  ${C.yellow}!${C.off} ${i.text}`);
  } else {
    for (const c of platformConflicts) {
      console.log(`  ${C.red}✗${C.off} 任务 #${c.jobId}：platform=${c.jobPlatform} ↔ 账号「${c.account}」实际 platform=${c.accountPlatform}`);
    }
    const multi = issues.filter((i) => i.kind === 'platform' && !platformConflicts.some((c) => i.text.includes(`「${c.account}」`)));
    for (const i of multi) console.log(`  ${C.yellow}!${C.off} ${i.text}`);
    console.log(`  ${C.red}合计 ${platformConflicts.length} 处平台不一致${C.off}`);
  }
  console.log('');

  // ===== 汇总表 =====
  printSummary(rows);

  // ---- 退出码 ----
  const allDisabled = rows.length > 0 && enabledJobs.length === 0;
  const bad = orphans.length > 0 || platformConflicts.length > 0 || allDisabled;
  process.exitCode = bad ? 1 : 0;
}

function printSummary(rows) {
  console.log(`${C.bold}=== 汇总 ===${C.off}`);
  if (!rows.length) {
    console.log('（无任务行可汇总）');
    return;
  }
  const header = ['ID', '时间', '模式', '启用', '平台', '引用账号', '孤儿', '平台冲突', 'label'];
  const body = rows.map((r) => [
    String(r.id), r.time, r.mode, r.enabled ? 'YES' : 'no', r.platform,
    String(r.refCount), String(r.orphan), String(r.conflict), r.label,
  ]);
  const widths = header.map((h, i) => Math.max(
    [...String(h)].reduce((n, ch) => n + (/[^\x00-\xff]/.test(ch) ? 2 : 1), 0),
    ...body.map((b) => [...String(b[i])].reduce((n, ch) => n + (/[^\x00-\xff]/.test(ch) ? 2 : 1), 0)),
  ));

  const line = (cells) => cells.map((c, i) => padDisplay(c, widths[i])).join(' | ').replace(/\s+$/, '');
  console.log(line(header));
  console.log(widths.map((w) => '-'.repeat(w)).join('-+-'));
  for (const b of body) console.log(line(b));

  const totalOrphan = rows.reduce((n, r) => n + r.orphan, 0);
  const totalConflict = rows.reduce((n, r) => n + r.conflict, 0);
  const totalEnabled = rows.filter((r) => r.enabled).length;
  const totalRefs = rows.reduce((n, r) => n + r.refCount, 0);
  console.log('');
  console.log(`孤儿引用 ${totalOrphan} 处 ／ enabled ${totalEnabled} of ${rows.length} ／ 平台不一致 ${totalConflict} 处 ／ 账号引用总计 ${totalRefs} 处`);
  if (!totalOrphan && !totalConflict && totalEnabled > 0) {
    console.log(`${C.green}✓ 全绿${C.off}`);
  } else {
    const bits = [];
    if (totalOrphan) bits.push(`${totalOrphan} 处孤儿引用`);
    if (totalConflict) bits.push(`${totalConflict} 处平台不一致`);
    if (totalEnabled === 0) bits.push('0 个任务启用');
    console.log(`${C.red}✗ 有问题：${bits.join('、')}（退出码 1）${C.off}`);
  }
}

main();
