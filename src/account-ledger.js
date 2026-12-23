/**
 * 账号台账（`data/env-accounts.json`）写入守卫 —— 所有「回写用户名」的地方都必须走这里。
 *
 * 为什么要有这个文件（2026-12-13 老板第三次问「怎么又显示重名」）：
 *   同一个现象在 2026-10-24、2026-12-09、2026-12-13 各炸过一次，每次的写法都一样：
 *   某个脚本从页面/配置里拿到一个 handle，**不查重**就直接盖进台账，于是两个不同的号
 *   在台账里同名，界面把三个不同的号显示成「重复绑定」，老板信了、删过环境。
 *
 *   前两次都是「先修数据、再补一句日志」，写入点本身没设防 —— 所以一定复发。
 *   这次的做法：写入点统一走 `guardUsernameWrite()`，宁可**不写**，也不写脏。
 *
 * 判定口径（优先级从上到下）：
 *   1. 同一平台的台账里，一个用户名只能属于一个环境。被占用 → 拒绝写入。
 *   2. 环境已有用户名、且新值不同 → 默认拒绝（旧值是真名，新值多半是抄错/读错）；
 *      确认新值可靠时才用 `{ force: true }` 覆盖，并留 `usernameHistory`。
 *   3. 判重前统一小写 + 去掉前导 `@`，避免 `@demo_legacy_handle` 与 `demo_legacy_handle` 被当成两个号。
 */

/** 平台 ↔ 环境名前缀（与 `src/account-env.js` 同一份口径）。 */
const PREFIX_OF_PLATFORM = {
  tiktok: 'TK',
  instagram: 'INS',
  youtube: 'YT',
  facebook: 'FB',
  x: 'X',
  xiaohongshu: 'XHS',
};
const PLATFORM_OF_PREFIX = {};
for (const [p, pre] of Object.entries(PREFIX_OF_PLATFORM)) PLATFORM_OF_PREFIX[pre] = p;

/**
 * 某条台账记录属于哪个平台。
 * 优先 `platform` 字段；没有就按环境名前缀猜（纯数字 = 历史 TikTok 号段）。
 * @param {string} env
 * @param {{platform?:string}} [rec]
 * @returns {string} 小写平台名；认不出返回空串
 */
export function platformOfEnv(env, rec) {
  const p = String((rec && rec.platform) || '').trim().toLowerCase();
  if (p) return p;
  const s = String(env || '').trim().toUpperCase();
  if (/^\d+$/.test(s)) return 'tiktok';
  const m = /^([A-Z]+)/.exec(s);
  if (!m) return '';
  return PLATFORM_OF_PREFIX[m[1]] || '';
}

/** 用户名归一化：去空白、去前导 @、小写。 */
export function normUsername(v) {
  return String(v == null ? '' : v).trim().replace(/^@+/, '').toLowerCase();
}

/**
 * 台账里每个用户名 → 占用它的环境列表。
 * @param {Record<string,{username?:string, platform?:string}>} ledger
 * @param {{platform?:string}} [opts] 只统计某个平台；不传 = 全部
 * @returns {Map<string, string[]>} key 已归一化
 */
export function findUsernameOwners(ledger, opts = {}) {
  const want = String((opts && opts.platform) || '').trim().toLowerCase();
  const out = new Map();
  for (const [env, rec] of Object.entries(ledger || {})) {
    const plat = platformOfEnv(env, rec);
    if (want && plat && plat !== want) continue;
    const u = normUsername(rec && rec.username);
    if (!u) continue;
    if (!out.has(u)) out.set(u, []);
    out.get(u).push(String(env).toUpperCase());
  }
  return out;
}

/**
 * 台账里所有「同一用户名被多个环境占用」的情况。
 * @param {Record<string,{username?:string, platform?:string}>} ledger
 * @param {{platform?:string}} [opts]
 * @returns {Array<{username:string, envs:string[]}>}
 */
export function findUsernameConflicts(ledger, opts = {}) {
  const out = [];
  for (const [username, envs] of findUsernameOwners(ledger, opts)) {
    if (envs.length > 1) out.push({ username, envs: envs.slice().sort() });
  }
  return out.sort((a, b) => a.username.localeCompare(b.username));
}

/** 台账里同一邮箱被多个环境占用的情况（同一邮箱 = 同一个号）。 */
export function findEmailConflicts(ledger, opts = {}) {
  const want = String((opts && opts.platform) || '').trim().toLowerCase();
  const by = new Map();
  for (const [env, rec] of Object.entries(ledger || {})) {
    const plat = platformOfEnv(env, rec);
    if (want && plat && plat !== want) continue;
    const m = String((rec && rec.email) || '').trim().toLowerCase();
    if (!m) continue;
    if (!by.has(m)) by.set(m, []);
    by.get(m).push(String(env).toUpperCase());
  }
  const out = [];
  for (const [email, envs] of by) if (envs.length > 1) out.push({ email, envs: envs.slice().sort() });
  return out.sort((a, b) => a.email.localeCompare(b.email));
}

/**
 * 能不能把 `username` 写进 `env` 这一条记录。
 *
 * @param {Record<string, any>} ledger      当前台账（不会被修改）
 * @param {string} env                      目标环境，如 `TK13`
 * @param {string} username                 想写入的用户名（可带 @）
 * @param {{platform?:string, force?:boolean, source?:string}} [opts]
 * @returns {{write:boolean, reason:string, username:string, conflictWith?:string[], previous?:string}}
 *   reason 取值：`ok` / `empty` / `same` / `dup` / `would-overwrite`
 */
export function guardUsernameWrite(ledger, env, username, opts = {}) {
  const target = String(env || '').trim().toUpperCase();
  const u = normUsername(username);
  const source = String((opts && opts.source) || '').trim();
  if (!target) return { write: false, reason: 'empty', username: u };
  if (!u) return { write: false, reason: 'empty', username: u };

  const rec = (ledger && ledger[target]) || {};
  const platform = String((opts && opts.platform) || '').trim().toLowerCase() || platformOfEnv(target, rec);
  const owners = findUsernameOwners(ledger, { platform });
  const holder = owners.get(u) || [];
  const others = holder.filter((e) => e !== target);

  // ① 同一个号被别的环境占着：绝不写（否则界面立刻报「重复绑定」）
  if (others.length) {
    return { write: false, reason: 'dup', username: u, conflictWith: others };
  }

  const previous = normUsername(rec.username);
  // ② 值没变：不用写，但要告诉调用方「已经是它了」
  if (previous && previous === u) {
    return { write: false, reason: 'same', username: u, previous: rec.username };
  }
  // ③ 环境已有别的名字：默认不覆盖（新值多半是读错/抄错）
  if (previous && !(opts && opts.force)) {
    return { write: false, reason: 'would-overwrite', username: u, previous: rec.username, source };
  }
  return { write: true, reason: 'ok', username: u, previous: rec.username || '' };
}

/**
 * 在内存台账上执行一次守卫写入（不改原对象，返回新台账）。
 * 写入成功时顺带把改名历史压进 `usernameHistory`（最多留 5 条），便于事后追是哪次操作改的。
 *
 * @returns {{ledger: Record<string, any>, result: ReturnType<typeof guardUsernameWrite>}}
 */
export function applyUsernameWrite(ledger, env, username, opts = {}) {
  const base = ledger && typeof ledger === 'object' ? ledger : {};
  const result = guardUsernameWrite(base, env, username, opts);
  // 拒绝时也返回一份浅拷贝：调用方拿到的永远是「新对象」，不会误改传进来的台账（2026-12-13 复审第 3 条）
  if (!result.write) return { ledger: { ...base }, result };
  const target = String(env).trim().toUpperCase();
  const rec = { ...(base[target] || {}) };
  const hist = Array.isArray(rec.usernameHistory) ? rec.usernameHistory.slice(-4) : [];
  if (rec.username && normUsername(rec.username) !== result.username) {
    hist.push({ from: rec.username, to: result.username, at: new Date().toISOString(), source: String((opts && opts.source) || '') });
  }
  rec.username = result.username;
  if (hist.length) rec.usernameHistory = hist;
  const next = { ...base, [target]: rec };
  return { ledger: next, result };
}
