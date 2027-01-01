/**
 * 登录态判定（定时任务发布前预检用）
 *
 * 为什么要有这个：2026-10-18 08:35 那轮定时，账号其实已经掉登录了，
 * 任务照样启动引擎、跑满 5 分钟、到「上传视频」那一步才发现页面上是
 * 「Log in to TikTok」，留下一个 FAILED 目录 —— 时间、API 费用全白花。
 *
 * 判定方式：直接读浏览器内核环境的 cookies.sqlite（moz_cookies 表），
 * 毫秒级、不拉起浏览器、不调 /profiles/{env}/cookies（那个接口一次 4 秒）。
 *
 * 三态而不是两态：拿不准（库不存在/被占用/Node 没有 node:sqlite）时返回
 * `unknown`，调用方**不能**据此拦任务 —— 预检只拦「确定没登录」的情况，
 * 宁可放过也不误杀。
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
// 内核数据目录统一解析（2026-12-01 审查 P0-1：不再写死 E:/software）
import { resolveFoxDataDir } from './paths.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * 代表登录态的 cookie 名（TikTok 网页端，任一存在即视为已登录）
 * —— 保留这个导出是为了兼容老代码；多平台请看 `PLATFORM_COOKIES`。
 */
export const SESSION_COOKIES = ['sessionid', 'sessionid_ss', 'sid_tt', 'sid_guard'];

/**
 * 各平台的「域名 + 登录 cookie 名」（2026-11-15 加 YouTube 时补的）。
 *
 * 为什么必须分平台：以前只有 `%tiktok%` 和 `%instagram%` 两条路，其它平台一律落到
 * `%tiktok%` → YT01 明明登录好了，预检却报「没有任何 TikTok cookie」，定时发布整轮被跳过。
 * YouTube 的登录 cookie 在 `.youtube.com` / `.google.com` 上，名字是 SID / __Secure-1PSID 这一套，
 * 跟 TikTok 的 sessionid 完全不是一回事。
 */
export const PLATFORM_COOKIES = {
  tiktok: { label: 'TikTok', hosts: ['%tiktok%'], session: SESSION_COOKIES },
  instagram: { label: 'Ins', hosts: ['%instagram%'], session: ['sessionid', 'ds_user_id'] },
  youtube: {
    label: 'YouTube',
    hosts: ['%youtube%', '%google%'],
    session: ['SID', '__Secure-1PSID', '__Secure-3PSID', 'SSID', 'SAPISID', 'LOGIN_INFO'],
  },
  facebook: { label: 'Facebook', hosts: ['%facebook%'], session: ['c_user', 'xs'] },
  x: { label: 'X', hosts: ['%x.com%', '%twitter%'], session: ['auth_token', 'ct0'] },
  xiaohongshu: { label: '小红书', hosts: ['%xiaohongshu%'], session: ['web_session', 'a1'] },
};

/** 按环境名前缀猜平台（TK01/01 → tiktok，YT01 → youtube …） */
export function platformFromEnvName(env) {
  const e = String(env || '').trim().toUpperCase();
  if (/^(INS|IG)/.test(e)) return 'instagram';
  if (/^YT/.test(e)) return 'youtube';
  if (/^FB/.test(e)) return 'facebook';
  if (/^XHS/.test(e)) return 'xiaohongshu';
  if (/^X\d/.test(e)) return 'x';
  return 'tiktok';
}

/** 浏览器内核的 camoufox_data 目录（每个环境一个子目录） */
export function foxDataDir() {
  return resolveFoxDataDir();
}

/** 某环境的 cookie 库路径 */
export function cookieDbFor(env, dir) {
  return path.join(dir || path.join(foxDataDir(), String(env || '')), 'cookies.sqlite');
}

let sqliteMod;
async function getSqlite() {
  if (sqliteMod !== undefined) return sqliteMod;
  try {
    sqliteMod = await import('node:sqlite'); // Node 22.5+ / Electron 43 自带
  } catch (_) {
    sqliteMod = null;
  }
  return sqliteMod;
}

/**
 * 读一个环境的登录态。
 * @param {object} [opts]
 * @param {string} [opts.dir] 覆盖 camoufox_data 目录
 * @param {string} [opts.hostLike='%tiktok%'] 按哪个域名过滤 cookie（Ins 传 '%instagram%'）
 * @param {string} [opts.label='TikTok'] 文案里显示的平台名
 * @returns {Promise<{env:string, state:'in'|'out'|'unknown', cookies:number, session:number,
 *                    note:string, dbFile:string, mtime:string}>}
 */
export async function checkLogin(env, opts = {}) {
  const name = String(env || '').toUpperCase();
  const dbFile = cookieDbFor(name, opts.dir);
  /**
   * 平台自动识别（2026-11-14 真机事故 + 2026-11-15 加 YouTube）：
   * 调度器的预检调的是 `checkLogins(list)`，**没传平台** → 老实现一律按 `%tiktok%` 查。
   * 于是 8 个 Ins 号全被判「未登录」→ 整轮批量任务全跳过；加 YouTube 后同样被误杀。
   *
   * 现在：
   *   · 显式传 platform / hostLike 就用传的（调用方最清楚）；
   *   · 没传就按环境名前缀猜（INS/IG、YT、FB、XHS、X）；
   *   · 猜的那个平台**一条 cookie 都没有**时，把其它平台的规则都试一遍
   *     （用户给环境起名不规范时也能认出来）；
   *   · 仍然拿不准就保持 unknown —— 预检只拦"确定没登录"。
   */
  const explicitHost = opts.hostLike ? String(opts.hostLike) : '';
  const explicitPlatform = String(opts.platform || '').toLowerCase();
  const guessed = explicitPlatform || platformFromEnvName(name);
  const ruleOf = (p) => PLATFORM_COOKIES[p] || PLATFORM_COOKIES.tiktok;
  const primaryRule = ruleOf(guessed);
  const primaryHosts = explicitHost
    ? (explicitHost.split('|').map((s) => s.trim()).filter(Boolean))
    : primaryRule.hosts;
  const label = String(opts.label || primaryRule.label);
  const out = { env: name, state: 'unknown', cookies: 0, session: 0, note: '', dbFile, mtime: '', platform: guessed };

  if (!name) {
    out.note = '环境名为空';
    return out;
  }
  if (!fs.existsSync(dbFile)) {
    // 环境从没启动过 / 换过数据目录 —— 不能断定「未登录」，交给任务自己判断
    out.note = '没有 cookie 库（环境可能从未启动）';
    return out;
  }
  try {
    out.mtime = fs.statSync(dbFile).mtime.toISOString();
  } catch (_) {
    /* 忽略 */
  }

  const sqlite = await getSqlite();
  if (!sqlite) {
    out.note = '当前 Node 没有 node:sqlite，跳过判定';
    return out;
  }

  /**
   * 按一组 host 查一次；返回 `{total, session, alive}`，读失败返回 null。
   *
   * 2026-12-28（老板问「账号都显示已登录，没看到掉登录」）：
   * 只判「cookie 存在」是不够的。TK23/25/26/27/35 五个号 12-27 凌晨 01:14 就掉了登录，
   * 本地 cookies.sqlite 里四条 session cookie 一条不少，界面从早到晚一路报
   * 「已登录（4 个 session cookie）」，直到晚上养号真打开页面撞上
   * `[data-e2e="login-modal"]` 才暴露 —— 等于这一整天的预检都在说假话。
   *
   * 加一列 `alive`：session cookie 里**还没过期**的条数。`expiry=0` 是会话 cookie
   * （关浏览器失效，浏览器持久化的库里通常不是 0），按「未过期」算。
   * 老库/假库没有 `expiry` 列时（单测的假表就两列）查询会抛，这里退回原查询并把
   * `alive` 记成 -1（= 没查出来），判定层照旧只看存在性 —— 不能因为读不到新列就误杀。
   */
  const probeHosts = (db, hosts, sessionNames = SESSION_COOKIES) => {
    const ph = sessionNames.map(() => '?').join(',');
    const hostClause = hosts.map(() => 'host LIKE ?').join(' OR ');
    try {
      const nowSec = Math.floor(Date.now() / 1000);
      const row = db
        .prepare(
          `SELECT COUNT(*) AS total,
                  SUM(CASE WHEN name IN (${ph}) THEN 1 ELSE 0 END) AS session,
                  SUM(CASE WHEN name IN (${ph}) AND (expiry = 0 OR expiry > ?) THEN 1 ELSE 0 END) AS alive
             FROM moz_cookies WHERE (${hostClause})`,
        )
        .get(...sessionNames, ...sessionNames, nowSec, ...hosts);
      return {
        total: Number(row?.total || 0),
        session: Number(row?.session || 0),
        alive: Number(row?.alive || 0),
      };
    } catch (_) {
      /* 没有 expiry 列 → 退回只判存在性 */
    }
    try {
      // host / cookie 名都用参数传（不拼字符串）：同一个函数要服务多个平台
      const row = db
        .prepare(
          `SELECT COUNT(*) AS total,
                  SUM(CASE WHEN name IN (${ph}) THEN 1 ELSE 0 END) AS session
             FROM moz_cookies WHERE (${hostClause})`,
        )
        .get(...sessionNames, ...hosts);
      return { total: Number(row?.total || 0), session: Number(row?.session || 0), alive: -1 };
    } catch (_) {
      return null;
    }
  };

  try {
    const db = new sqlite.DatabaseSync(dbFile, { readOnly: true });
    try {
      let hit = probeHosts(db, primaryHosts, primaryRule.session);
      let usedLabel = label;
      let usedPlatform = guessed;
      // 猜的平台一条 cookie 都没有、且调用方没显式指定 → 把其它平台都试一遍
      if (!explicitHost && !explicitPlatform && hit && hit.total === 0) {
        for (const [p, rule] of Object.entries(PLATFORM_COOKIES)) {
          if (p === guessed) continue;
          const alt = probeHosts(db, rule.hosts, rule.session);
          if (alt && alt.total > 0) {
            hit = alt;
            usedLabel = rule.label;
            usedPlatform = p;
            break;
          }
        }
      }
      /**
       * 查询本身失败（坏文件 / 不是 sqlite / 表结构不对）时 `probeHosts` 返回 null。
       * 这时必须保持 `unknown` —— 之前漏了这个判断，`hit ? ... : 0` 把 null 当成 0 条 cookie，
       * 于是"读不了"被说成"未登录"，任务会被白白跳过。
       * 单测 `login-state.test.js` 的「坏文件（不是 sqlite）→ unknown」正是守这条。
       */
      if (!hit) {
        out.note = 'cookie 库读取失败（可能是坏文件或表结构不对）';
        return out;
      }
      out.cookies = hit.total;
      out.session = hit.session;
      out.platform = usedPlatform;
      // 2026-12-28：session cookie 全过期 → 直接判「未登录」，不再说「已登录」。
      // alive 查不出来（-1）时不参与判定，保持老口径。
      const allExpired = hit.session > 0 && hit.alive === 0;
      out.state = allExpired ? 'out' : (hit.session > 0 ? 'in' : 'out');
      if (allExpired) {
        out.note = `${hit.session} 个 session cookie 全部已过期（本地记录，需要重新登录）`;
      } else if (out.state === 'out') {
        out.note = out.cookies
          ? `有 ${out.cookies} 条 ${usedLabel} cookie 但没有登录 session`
          : `没有任何 ${usedLabel} cookie`;
      }
    } finally {
      db.close();
    }
  } catch (e) {
    // 浏览器正开着时库可能被锁；这种情况一律「拿不准」，不要拦任务
    out.note = /locked|busy|EACCES|EBUSY/i.test(String(e.message || e)) ? 'cookie 库被占用' : `读取失败: ${e.message || e}`;
  }
  return out;
}

/** 批量判定，返回 { [env]: 结果 } */
export async function checkLogins(envs, opts = {}) {
  const list = (Array.isArray(envs) ? envs : [envs]).map((e) => String(e || '').toUpperCase()).filter(Boolean);
  const map = {};
  for (const env of list) {
    map[env] = await checkLogin(env, opts);
  }
  return map;
}

/**
 * 把定时的 account 值（"01" / "1" / "TK01" / "01,TK02"）解析成环境名。
 * 配置里 accounts[].name 是 "01"…"10"，bitEnvId / browserEnv 是 "TK01"…"TK10"。
 */
export function resolveEnvs(accountValue, cfg) {
  const accounts = Array.isArray(cfg?.accounts) ? cfg.accounts : [];
  const raw = Array.isArray(accountValue) ? accountValue : String(accountValue || '').split(',');
  const asked = raw.map((s) => String(s || '').trim()).filter(Boolean);
  const envs = [];

  for (const a of asked) {
    const up = a.toUpperCase();
    const hit =
      accounts.find((x) => String(x.name || '').trim() === a) ||
      accounts.find((x) => String(x.bitEnvId || '').toUpperCase() === up) ||
      accounts.find((x) => String(x.browserEnv || '').toUpperCase() === up);
    if (hit) {
      const env = String(hit.bitEnvId || hit.browserEnv || hit.name || '').toUpperCase();
      if (env) envs.push(env);
      continue;
    }
    // 配置里没有这条（例如新加的环境还没写进配置）——只要能对上「前缀 + 序号」就照用。
    // 2026-11-15：以前只认 `TK\d+`，于是定时里写 YT01 / INS03 会被静默丢掉（任务"没执行"）。
    if (/^[A-Z]{1,5}\d+$/i.test(a)) envs.push(up);
    else if (/^\d+$/.test(a)) envs.push('TK' + a.padStart(2, '0'));
  }
  return [...new Set(envs)];
}

/** 配置里所有已登记的环境（任何平台前缀，不只是 TK） */
export function allConfigEnvs(cfg) {
  const accounts = Array.isArray(cfg?.accounts) ? cfg.accounts : [];
  return [
    ...new Set(
      accounts
        .map((a) => String(a.bitEnvId || a.browserEnv || a.name || '').toUpperCase())
        .filter((e) => /^[A-Z]{1,5}\d+$/i.test(e)),
    ),
  ];
}

/**
 * 把定时任务里**已经被删掉的账号**剔出去（2026-11-15 真机）。
 *
 * 现象：祥哥在账号页删了 INS03/INS04/INS06（被平台要求验证），但定时里那条 18:10 养号
 * 仍然写着这三个号 → 下一轮会去开三个不存在环境，各失败一次、白耗几分钟。
 *
 * 口径：账号名/环境名任一在配置里存在就算保留；纯数字（TikTok 的 "01"）照旧保留。
 * 返回 `{ kept, dropped }`，调用方必须把 dropped 写进日志（不能静默忽略）。
 *
 * @param {string[]} list   定时里写的账号（`01` / `INS03` / `TK01`…）
 * @param {object} cfg      config/user.json
 */
export function dropMissingAccounts(list, cfg) {
  const accounts = Array.isArray(cfg?.accounts) ? cfg.accounts : [];
  const known = new Set();
  for (const a of accounts) {
    for (const k of [a.bitEnvId, a.browserEnv, a.name]) {
      const s = String(k || '').trim().toUpperCase();
      if (s) known.add(s);
    }
  }
  const kept = [];
  const dropped = [];
  for (const raw of (Array.isArray(list) ? list : [])) {
    const s = String(raw || '').trim();
    if (!s) continue;
    const up = /^\d+$/.test(s) ? `TK${s.padStart(2, '0')}` : s.toUpperCase();
    if (known.has(up) || known.has(s.toUpperCase())) kept.push(s);
    else dropped.push(s);
  }
  return { kept, dropped };
}

/** 结果对象 → 一行说明 */
export function describeLogin(one) {
  // 2026-12-28：加「本地」两个字。这句只说「本地库里有 N 条 session cookie」，
  // 不代表 TikTok 那边还认 —— TK23 那五个号就是本地四条齐全、页面是登录墙。
  // 真判据只在打开页面那一刻（tk-warmup 的 probeLogin），预检不能替它下结论。
  if (one.state === 'in') return `${one.env} 已登录（${one.session} 个 session cookie，本地预检）`;
  if (one.state === 'out') return `${one.env} 未登录（${one.note}）`;
  return `${one.env} 登录态未知（${one.note}）`;
}

export default { SESSION_COOKIES, PLATFORM_COOKIES, platformFromEnvName, foxDataDir, cookieDbFor, checkLogin, checkLogins, resolveEnvs, dropMissingAccounts, allConfigEnvs, describeLogin };
