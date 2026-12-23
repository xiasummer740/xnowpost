/**
 * TikTok 账号台账体检（军工级）—— 一条命令查完全部环节，出错就红。
 *
 * 用法：
 *   node scripts/tk-ledger-audit.mjs                        # 用默认数据目录
 *   node scripts/tk-ledger-audit.mjs --data C:\XNOWPost-data
 *   node scripts/tk-ledger-audit.mjs --json                 # 只输出 JSON（给界面/定时任务用）
 *   node scripts/tk-ledger-audit.mjs --fox C:\Users\yg\AppData\Local\FoxProfile\camoufox_data
 *
 * 查什么（七项，缺一项就不算「每个环节都查过」）：
 *   ① 台账里同一平台的**用户名重复** —— 界面「重复绑定」的直接来源
 *   ② 台账里**邮箱重复** —— 同一个号占了两个环境
 *   ③ 配置 `config/user.json` 与台账**对不上** —— 界面上有号、台账没记录（或反过来）
 *   ④ 每个环境的 **cookie 库**：在不在、TikTok 登录四件套（sessionid/sessionid_ss/sid_tt/sid_guard）齐不齐
 *   ⑤ **uid_tt 撞车** —— 两个环境其实是同一个 TikTok 账号（最严重的串号）
 *   ⑥ **已删除/已封**的号还留在配置里（归档表 `account-archive.json` 交叉比对）
 *   ⑦ 浏览器**环境目录**在不在（FoxProfile 的 camoufox_data/<env>）
 *
 * 退出码：0 = 全绿；2 = 有 ERROR（必须处理）；1 = 脚本本身跑不动。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { findUsernameConflicts, findEmailConflicts, normUsername } from '../src/account-ledger.js';

const argv = process.argv.slice(2);
const val = (k, d = '') => {
  const i = argv.indexOf(k);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const JSON_ONLY = argv.includes('--json');
const DATA = path.resolve(
  val('--data', '') ||
    process.env.XNOWPOST_DATA_DIR ||
    (process.env.APPDATA ? path.join(process.env.APPDATA, 'xnowpost') : path.join(os.homedir(), 'AppData', 'Roaming', 'xnowpost')),
);
const FOX = path.resolve(
  val('--fox', '') ||
    process.env.FOXPROFILE_DATA ||
    path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'FoxProfile', 'camoufox_data'),
);
const TIKTOK_SESSION = ['sessionid', 'sessionid_ss', 'sid_tt', 'sid_guard'];
/**
 * cookie 库位置：生产是 `camoufox_data/<env>/cookies.sqlite`；
 * 从虚拟机拷出来体检时是平铺的 `<env>.sqlite` —— 两种都认，避免误报「cookie 库不存在」。
 */
const cookiePathOf = (env) => {
  const a = path.join(FOX, env, 'cookies.sqlite');
  if (fs.existsSync(a)) return a;
  const b = path.join(FOX, `${env}.sqlite`);
  return fs.existsSync(b) ? b : a;
};

const readJson = (p, d = null) => {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return d;
  }
};

const findings = [];
const add = (level, code, subject, detail) => findings.push({ level, code, subject, detail });

// ---------- 读数据 ----------
const ledgerPath = path.join(DATA, 'data', 'env-accounts.json');
const cfgPath = path.join(DATA, 'config', 'user.json');
const archivePath = path.join(DATA, 'data', 'account-archive.json');
const failPath = path.join(DATA, 'data', 'login-failures.json');
const ledger = readJson(ledgerPath, {}) || {};
const cfg = readJson(cfgPath, {}) || {};
const archive = readJson(archivePath, { records: {} }) || { records: {} };
const failures = readJson(failPath, {}) || {};
if (!fs.existsSync(ledgerPath)) add('ERROR', 'DATA', 'env-accounts.json', `不存在：${ledgerPath}`);
if (!fs.existsSync(cfgPath)) add('ERROR', 'DATA', 'user.json', `不存在：${cfgPath}`);

const cfgAccounts = Array.isArray(cfg.accounts) ? cfg.accounts : [];
const cfgTk = cfgAccounts.filter((a) => String(a.platform || '').toLowerCase() === 'tiktok');
/**
 * 环境名归一化：`17` / `tk17` / `TK17` 都收敛成 `TK17`。
 * 归档表里历史记录的环境名三种写法都有，不统一就会整片漏报（2026-12-13 复审第 1 条）。
 */
const normEnv = (v) => {
  const s = String(v == null ? '' : v).trim().toUpperCase();
  if (/^\d+$/.test(s)) return `TK${s.padStart(2, '0')}`;
  const m = /^TK(\d+)$/.exec(s);
  if (m) return `TK${m[1].padStart(2, '0')}`;
  return s;
};
const envOfCfg = (a) => {
  const raw = String(a.bitEnvId || a.browserEnv || a.name || '').trim();
  const m = /^TK(\d+)$/i.exec(raw);
  if (m) return `TK${m[1].padStart(2, '0')}`;
  if (/^\d+$/.test(raw)) return `TK${raw.padStart(2, '0')}`;
  return raw.toUpperCase();
};

// ---------- ① 用户名重复 ----------
for (const c of findUsernameConflicts(ledger, { platform: 'tiktok' })) {
  add('ERROR', 'DUP_USERNAME', c.username, `被这些环境同时占用：${c.envs.join('、')}`);
}

// ---------- ② 邮箱重复 ----------
for (const c of findEmailConflicts(ledger, { platform: 'tiktok' })) {
  add('ERROR', 'DUP_EMAIL', c.email, `被这些环境同时占用：${c.envs.join('、')}`);
}

// ---------- ③ 配置 ↔ 台账 ----------
const cfgEnvs = new Set();
for (const a of cfgTk) {
  const env = envOfCfg(a);
  cfgEnvs.add(env);
  const rec = ledger[env];
  const cfgUser = normUsername(a.username);
  if (!rec) {
    add('ERROR', 'CFG_ONLY', env, `界面里有这个号（${a.username || '用户名空'}），台账没有 → 登录/养号都认不出凭据`);
    continue;
  }
  const ledUser = normUsername(rec.username);
  if (!cfgUser && ledUser) add('WARN', 'CFG_EMPTY_USER', env, `界面用户名为空，台账是「${rec.username}」`);
  if (cfgUser && ledUser && cfgUser !== ledUser) {
    add('ERROR', 'CFG_LEDGER_MISMATCH', env, `界面「${a.username}」≠ 台账「${rec.username}」`);
  }
  if (!cfgUser && !ledUser) add('WARN', 'NO_USERNAME', env, '两边都没有用户名（空壳环境？）');
}
for (const env of Object.keys(ledger)) {
  if (!/^TK/.test(env)) continue;
  if (!cfgEnvs.has(env)) add('WARN', 'LEDGER_ONLY', env, '台账有记录，界面里没有这个号（已删但没清台账？）');
}

// ---------- ⑥ 归档交叉：已删/已封还在配置里 ----------
/**
 * 判据必须带上用户名（2026-12-13 修）：
 * 归档是按**环境名**记的，而同一个环境名后来可能换过号 ——
 * TK01 原来是 demo_old_handle（已封），现在的 TK01 是 demo_new_handle（活号）。
 * 只看「环境名出现在归档里」会把这类正常复用全判成错，等于狼来了。
 */
const archived = new Map();
for (const r of Object.values(archive.records || {})) {
  if (!r || !r.env) continue;
  const st = String(r.state || '');
  if (!['deleted', 'suspended', 'login-failed', 'challenge'].includes(st)) continue;
  const key = `${normEnv(r.env)}|${normUsername(r.username)}`;
  if (!archived.has(key)) archived.set(key, []);
  archived.get(key).push(st);
}
for (const env of cfgEnvs) {
  const rec = ledger[env] || {};
  const user = normUsername(rec.username || (cfgTk.find((a) => envOfCfg(a) === env) || {}).username);
  if (!user) continue; // 没有用户名说明这是空壳环境，另由 NO_USERNAME / CFG_ONLY 报
  const st = archived.get(`${normEnv(env)}|${user}`);
  if (st) add('ERROR', 'ARCHIVED_IN_CFG', env, `同一个号（${user}）归档里已标记 ${[...new Set(st)].join('/')}，配置里却还在用`);
}

// ---------- ④⑤ cookie 库 ----------
let db = null;
try {
  // node:sqlite 是 Node 22 内置的，老版本没有 —— 没有就退化成「只看文件在不在」
  ({ DatabaseSync: db } = await import('node:sqlite'));
} catch {
  db = null;
}
const uidOwner = new Map();
if (db && fs.existsSync(FOX)) {
  for (const env of Object.keys(ledger)) {
    if (!/^TK/.test(env)) continue;
    const f = cookiePathOf(env);
    if (!fs.existsSync(f)) {
      add('ERROR', 'NO_COOKIE_DB', env, `cookie 库不存在：${f}`);
      continue;
    }
    try {
      const want = [...TIKTOK_SESSION, 'uid_tt'];
      const d = new db(f, { readOnly: true });
      const rows = d
        .prepare(`SELECT name, value FROM moz_cookies WHERE host LIKE '%tiktok%' AND name IN (${want.map(() => '?').join(',')})`)
        .all(...want);
      d.close();
      const have = new Set(rows.map((r) => r.name));
      const miss = TIKTOK_SESSION.filter((n) => !have.has(n));
      if (miss.length) add('ERROR', 'SESSION_INCOMPLETE', env, `cookie 里缺 ${miss.join('、')}（登录态不完整）`);
      const uid = (rows.find((r) => r.name === 'uid_tt') || {}).value || '';
      if (uid) {
        if (!uidOwner.has(uid)) uidOwner.set(uid, []);
        uidOwner.get(uid).push(env);
      } else {
        add('WARN', 'NO_UID', env, 'cookie 里没有 uid_tt，没法做「同号为两环境」的终极判重');
      }
    } catch (e) {
      add('WARN', 'COOKIE_READ_FAIL', env, String(e.message || e).slice(0, 80));
    }
  }
  for (const [uid, envs] of uidOwner) {
    if (envs.length > 1) add('ERROR', 'SAME_TIKTOK_ACCOUNT', uid.slice(0, 12), `同一 TikTok 账号占着多个环境：${envs.join('、')}`);
  }
} else if (!db) {
  add('WARN', 'NO_SQLITE', '-', '当前 Node 没有 node:sqlite，跳过 cookie 内容检查（只查文件在不在）');
  for (const env of Object.keys(ledger)) {
    if (!/^TK/.test(env)) continue;
    if (!fs.existsSync(cookiePathOf(env))) add('ERROR', 'NO_COOKIE_DB', env, 'cookie 库不存在');
  }
}

// ---------- ⑦ 环境目录 ----------
if (fs.existsSync(FOX)) {
  for (const env of Object.keys(ledger)) {
    if (!/^TK/.test(env)) continue;
    // 平铺的离线副本（`<env>.sqlite`）没有 `TKxx/` 目录，不算缺 —— 只在两者都没有时才报
    if (!fs.existsSync(path.join(FOX, env)) && !fs.existsSync(cookiePathOf(env))) {
      add('ERROR', 'NO_ENV_DIR', env, `环境目录不存在：${path.join(FOX, env)}`);
    }
  }
} else {
  add('WARN', 'NO_FOX_DIR', FOX, 'FoxProfile 数据目录不存在，跳过环境目录检查（用 --fox 指定）');
}

// ---------- 登录失败台账 ----------
for (const [k, v] of Object.entries(failures)) {
  if (!k.startsWith('tiktok:')) continue;
  const n = Number(v && v.count) || 0;
  if (n >= 2) add('WARN', 'LOGIN_FAILURES', k.slice(8), `连续失败 ${n} 次（上次：${(v && v.last) || '-'}）`);
}

// ---------- 输出 ----------
const errs = findings.filter((f) => f.level === 'ERROR');
const warns = findings.filter((f) => f.level === 'WARN');
const summary = {
  at: new Date().toISOString(),
  dataDir: DATA,
  foxDir: FOX,
  accounts: { config: cfgTk.length, ledger: Object.keys(ledger).filter((e) => /^TK/.test(e)).length },
  errors: errs.length,
  warnings: warns.length,
  findings,
};
if (JSON_ONLY) {
  console.log(JSON.stringify(summary, null, 2));
} else {
  console.log(`\n  TikTok 台账体检  ${new Date().toLocaleString('zh-CN')}`);
  console.log(`  数据目录：${DATA}`);
  console.log(`  环境目录：${FOX}`);
  console.log(`  账号数量：界面 ${cfgTk.length} 个 / 台账 ${summary.accounts.ledger} 个`);
  console.log('');
  if (!findings.length) {
    console.log('  ✅ 七项全绿：没有重名、没有串号、cookie 和目录都在。');
  } else {
    const icon = { ERROR: '❌', WARN: '⚠️ ' };
    const order = { ERROR: 0, WARN: 1 };
    findings
      .slice()
      .sort((a, b) => order[a.level] - order[b.level] || a.code.localeCompare(b.code) || a.subject.localeCompare(b.subject))
      .forEach((f) => console.log(`  ${icon[f.level] || '·'} [${f.code}] ${f.subject} —— ${f.detail}`));
  }
  console.log('');
  console.log(`  合计：ERROR ${errs.length} 条 / WARN ${warns.length} 条`);
}
process.exit(errs.length ? 2 : 0);
