/**
 * 即时采集（2026-12-10 老板口径：「只要账号登陆启动了就即时采集」「不要专门采集」）。
 *
 * 思路：养号 / 发布**本来就要把这个号的窗口打开、把页面登录好**，那一瞬间顺手把数据抓一次入库，
 * 就不用再单开一个 06:10 的采集闹钟把 22 个号重新开一遍窗。
 *
 * 为什么不直接调 `collectAll()`：它进门第一句就是 `closeAllFoxProfiles()`
 * （`src/collector/index.js:127`），会把正在跑的这一轮窗口连带杀掉。
 * 所以这里**只吃调用方递进来的 page**：不开窗、不清窗、不关窗 ——
 * 关窗仍然是调用方 finally 的事，职责不重叠。
 *
 * 采集口径与全量采集完全相同：同一个 scraper → 同一个 normalizeResult → 同一张 daily_stats 表
 * （落库走 `store.js` 的唯一实现）。
 *
 * 唯一**不写**的是 `collect-meta.json`：那个戳的含义是「今天这一轮**全量**采了几个号」，
 * 被单号即时采集覆盖掉的话，日报页会把「采了 1 个号」当成今天全部的战果
 * （2026-11-07 踩过一次，见 index.js:357 附近的注释）。
 *
 * 但**要写自己的证据文件** `output/<日期>/collect-quick.json`（2026-12-10 晚补）。
 * 为什么：日报页头「采集完成 N/M 个账号」读的是 `output/*​/collect-*.json`，
 * 而全量采集器只在闹钟轮次写它。养号/发布/登录顺手采的数据进了库、表格看得见，
 * 页头却一直显示全量那轮的旧数字（老板 2026-12-10 19:33 截图：「1/22」而 22 个号全绿）。
 * 这份文件按「账号+平台」累加合并（同一天多次即时采集不覆盖成只剩最后一个号），
 * `readCollectEvidence` 会把它当一轮参与合并。
 */

import fs from 'fs-extra';
import path from 'node:path';
import { dataPath, resolveDataDir } from '../paths.js';
import { readSecureJson } from '../secure-store.js';
import { todayStr } from '../organizer.js';
import { normalizeResult } from './result.js';
import { markAccountState } from '../account-state.js';
import { openDB, ensureDB } from '../db.js';
import { saveStats } from './store.js';
import { scrapeTikTok } from './scrapers/tiktok.js';
import { scrapeInstagram } from './scrapers/instagram.js';
import { scrapeYouTube } from './scrapers/youtube.js';

const DB_PATH = dataPath('data', 'analytics.db');
const CONFIG_PATH = dataPath('config', 'user.json');
const PROFILES_PATH = dataPath('data', 'account-profiles.json');

/** 养号 / 发布只涉及这三家；其它平台没有即时采集挂载点，不引进来白白加载 */
const SCRAPERS = {
  tiktok: scrapeTikTok,
  instagram: scrapeInstagram,
  youtube: scrapeYouTube,
};

/**
 * 开关：`config/user.json` 里 `quickCollect: false` 可以关掉。
 * **默认开** —— 老板的要求是「登录启动了就采」，默认关等于没做。
 */
export function quickCollectEnabled() {
  try {
    if (!fs.existsSync(CONFIG_PATH)) return true;
    const cfg = fs.readJsonSync(CONFIG_PATH);
    return cfg.quickCollect !== false;
  } catch (_) {
    return true;   // 配置读坏不能变成"悄悄不采集"
  }
}

/** 环境名（TK01 / INS01 / YT01）→ 配置里的账号条目 */
export function resolveAccountByEnv(env) {
  const want = String(env || '').trim().toUpperCase();
  if (!want) return null;
  try {
    if (!fs.existsSync(CONFIG_PATH)) return null;
    const cfg = fs.readJsonSync(CONFIG_PATH);
    const list = Array.isArray(cfg.accounts) ? cfg.accounts : [];
    const hit = list.find((a) => {
      // 环境名优先，其次账号名：有的配置只写了 name（TK01）而没写 browserEnv，
      // 只认 browserEnv 会让那种号「查不到 → 静默不采集」（复审 reviewer3 指出的口径偏差）
      const envOf = String(a.browserEnv || a.bitEnvId || '').trim().toUpperCase();
      const nameOf = String(a.name || '').trim().toUpperCase();
      return envOf === want || nameOf === want;
    });
    if (!hit) return null;
    return {
      name: String(hit.name || want).trim(),
      platform: String(hit.platform || 'tiktok').trim().toLowerCase(),
      username: String(hit.username || '').trim(),
    };
  } catch (_) {
    return null;
  }
}

/**
 * 用户名兜底：配置里没填就翻 `data/env-accounts.json`（采集器历史抓到的 handle）。
 *
 * 为什么非要这个兜底（复审 reviewer3 指出）：TikTok 的 Studio 分析页**不显示 @handle**，
 * 而分析页跑完还要顺路读主页资料卡（粉丝/关注/获赞）—— 主页地址就是靠这个 handle 拼的。
 * 拿不到 handle → 主页整段跳过 → 这个号只入库分析页 5 项，粉丝/关注/获赞全是「—」。
 * 全量采集（`index.js:248`）一直是这么兜的，即时采集不能少这一步。
 */
function knownUsername(env, fallback = '') {
  if (fallback) return String(fallback).trim();
  try {
    const p = dataPath('data', 'env-accounts.json');
    if (!fs.existsSync(p)) return '';
    const map = readSecureJson(p, {}, { dataDir: resolveDataDir() }) || {};
    const raw = String(env || '').trim();
    const v = map[raw] || map[raw.toUpperCase()] || '';
    return String(v || '').trim();
  } catch (_) {
    return '';
  }
}

/**
 * 数据库连接：**每轮用完就关，不跨调用复用**（2026-12-10 复审抓到的真问题）。
 *
 * 原实现让 `_db` 在整个进程生命周期里常驻，这在养号脚本里没问题（一个进程一个号），
 * 但**发布器是在 Electron 主进程里跑的**（`electron/main.js:9090 publishOne` 直接
 * `await publishOneItem()`，不是子进程）。于是：
 *   · 主进程一启动就 openDB，内存里是一份**当时的**全库快照；
 *   · 06:10 的采集器在子进程里写了新行；
 *   · 发布顺手采一次 → `db.persist()` 走 `src/db.js` 的「导出内存快照整库回写」
 *     → 子进程写的行被旧快照抹掉，日报当天数据静默缺失。
 *
 * 现在：每次采集自己开关连接。`openDB` 只多花几十毫秒，换来的是「persist 的一定是最新全库」。
 */
async function withDB(fn) {
  await ensureDB(DB_PATH);
  const db = await openDB(DB_PATH);
  try {
    return await fn(db);
  } finally {
    try { db.close(); } catch (_) { /* 关不掉不影响结果 */ }
  }
}

/**
 * 把这次顺手采到的结果并进今天的「即时采集证据」。
 *
 * 口径：同一账号+平台只留最后一条（后采的覆盖先采的，与 `readCollectEvidence`
 * 的 perAcc 合并规则一致）。文件不会长得很大：22 个号 × 一条 ~120 字节。
 *
 * 绝不抛错：证据写失败不能让已经入库的数据变成"采集失败"。
 */
function recordQuickEvidence({ date, account, platform, metrics, missing, ok, reason }) {
  try {
    const dir = dataPath('output', date);
    fs.ensureDirSync(dir);
    const file = path.join(dir, 'collect-quick.json');
    let doc = { date, quick: true, accounts: [], failures: [] };
    if (fs.existsSync(file)) {
      try {
        const prev = fs.readJsonSync(file);
        if (prev && Array.isArray(prev.accounts)) doc = { ...doc, ...prev, accounts: prev.accounts, failures: Array.isArray(prev.failures) ? prev.failures : [] };
      } catch (_) { /* 坏文件就重来，不阻断 */ }
    }
    const key = `${account}|${platform}`;
    doc.date = date;
    doc.at = new Date().toISOString();
    doc.atLocal = new Date().toLocaleString('zh-CN', { hour12: false });
    doc.accounts = (doc.accounts || []).filter((a) => `${a.account}|${a.platform}` !== key);
    doc.failures = (doc.failures || []).filter((f) => `${f.account}|${f.platform}` !== key);
    if (ok) {
      doc.accounts.push({
        account,
        platform,
        metrics: Number(metrics) || 0,
        missing: Array.isArray(missing) ? missing : [],
        at: doc.atLocal,
        quick: true,
      });
    } else {
      doc.failures.push({ account, platform, reason: String(reason || '').slice(0, 200), at: doc.atLocal, quick: true });
    }
    // 原子写：脚本进程随时可能 exit。tmp 名带 pid —— 两个进程同时采时
    // （登录脚本不持 run.lock，可与调度器任务并行）共用一个 .tmp 会互相把文件 rename 走，
    // 后一个 rename 抛 ENOENT → 那条记录整条丢（复审指出）。
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(doc, null, 2), 'utf-8');
    fs.renameSync(tmp, file);
  } catch (e) {
    // 只有真写不进磁盘时才会到这里，不该影响采集结果
    try { console.warn(`  ⚠️ 即时采集证据没写成（不影响已入库数据）: ${e.message}`); } catch (_) {}
  }
}

/**
 * 用**已经开着的页面**抓一次数据。
 *
 * @param {import('playwright').Page} page  养号/发布当前正在用的页面（调用方负责关它）
 * @param {{env?:string, account?:string, platform?:string, username?:string, dry?:boolean}} opts
 *        - `env`：环境名，给了就自动去配置里查账号/平台/用户名（推荐）
 *        - 也可直接给 account + platform
 * @returns {Promise<{ok:boolean, skipped?:boolean, stats?:object, missing?:string[], reason?:string}>}
 *          永远不抛：即时采集失败绝不能把养号那轮打成失败。
 */
export async function collectFromOpenPage(page, opts = {}) {
  try {
    if (opts.dry) return { ok: false, skipped: true, reason: '演练模式不采集' };
    if (!page) return { ok: false, reason: '没有可用的页面' };
    if (!quickCollectEnabled()) return { ok: false, skipped: true, reason: '即时采集开关关着' };

    const byEnv = opts.env ? resolveAccountByEnv(opts.env) : null;
    const account = String(opts.account || (byEnv && byEnv.name) || '').trim();
    const platform = String(opts.platform || (byEnv && byEnv.platform) || '').trim().toLowerCase();
    const username = knownUsername(opts.env, opts.username || (byEnv && byEnv.username) || '');

    if (!account) return { ok: false, reason: `查不到环境 ${opts.env || '(空)'} 对应的账号` };
    const fn = SCRAPERS[platform];
    if (!fn) return { ok: false, reason: `即时采集不支持平台 ${platform || '(空)'}` };

    const date = todayStr();
    const result = await fn(page, { account, username });
    const { stats, missing } = normalizeResult(result);
    if (!stats || !Object.keys(stats).length) {
      // 采不到也留证据：页头靠它说清「这个号今天试过但没数据」，否则界面上
      // 和「从来没采过」长得一样（老板 2026-12-10：「为什么最新的资料没同步」）
      recordQuickEvidence({ date, account, platform, ok: false, reason: '这次没抓到数（页面没渲染出指标或未登录）' });
      return { ok: false, reason: '这次没抓到数（页面没渲染出指标或未登录）' };
    }

    // 每次采集独立开关连接（理由见 withDB 上方注释：主进程里缓存会整库覆盖）
    await withDB(async (db) => {
      await saveStats(db, account, platform, date, stats);
      db.persist();   // 原子落盘：脚本进程随时可能 exit
    });

    // 采到数 = 这个号现在是好的，把之前记的「已停用 / 要验证」抹掉（与全量采集同口径）
    try { markAccountState(PROFILES_PATH, account, 'ok', { reason: 'recovered' }); } catch (_) {}

    // 日报页头「采集完成 N/M 个账号」要能看见这次顺手采的号
    recordQuickEvidence({
      date, account, platform, ok: true,
      metrics: Object.keys(stats).length,
      missing: Array.isArray(missing) ? missing : [],
    });

    return { ok: true, stats, missing: Array.isArray(missing) ? missing : [] };
  } catch (e) {
    return { ok: false, reason: String((e && e.message) || e).slice(0, 160) };
  }
}

/**
 * 脚本里一句话版：采集 + 打日志，调用方不用管返回值格式。
 * 失败只打一行 ⚠️，不抛错、不影响养号判定。
 */
export async function collectAndLog(page, log, opts = {}) {
  const r = await collectFromOpenPage(page, opts);
  const tag = opts.env || opts.account || '';
  if (r.ok) {
    const n = Object.keys(r.stats).length;
    const miss = r.missing && r.missing.length ? `（缺 ${r.missing.length} 项）` : '';
    log(`   📊 顺手采到 ${tag} 的数据：${n} 项${miss}`);
  } else if (r.skipped) {
    // 开关关着 / 演练模式：不刷日志，免得轮次噪音
  } else {
    log(`   ⚠️ 顺手采数没成：${tag} ${r.reason}`);
  }
  return r;
}
