/**
 * 闹钟名单 ↔ 账号表的对账（纯函数，单测在 tests/unit/schedule-accounts.test.js）
 *
 * 背景（2026-12-06 祥哥报的问题）：
 *   「封禁的账号已经手动删除了，但打开闹钟里面的之前选择的账号信息状态怎么没变」
 *
 * 现场数据没错 —— 那几个死号从来就没被勾进闹钟（上一版已经把死号灰掉不让勾）。
 * 但底下有个真窟窿：`schedule.json` 里存的是号名串（`warmupAccounts: "02,05,07"`），
 * `accounts:remove` 只清账号表，**从来没碰过这串**。所以哪天删掉一个在名单里的号，
 * 它就会以幽灵形式留在配置里：选号器看不到它（列表按账号表渲染），
 * 但「已选 N 个」还算着它，任务跑到那一格才炸。
 *
 * 这里只放三个纯函数，不读盘不写盘，主进程和界面各自按需要调用：
 *   · `pruneAccountFromJobs`  —— 删账号时，把该号从所有闹钟名单里摘掉（主进程落盘用）
 *   · `findGhostAccounts`     —— 界面打开时兜底，找出配置里已经不存在的号（只改内存）
 *   · `namesByPlatform`       —— 把账号表整理成 `{ tiktok: ['02','05'], ... }`
 *
 * 「号名」的口径和调度器一致：`src/scheduler.js#safeAccountList` 直接拿名字去
 * `user.json` 里找 `accounts[].name`，所以这里比的也是 `name`，不是 `TK02` 这种环境名。
 */

/** 闹钟里可能存账号名串的字段（历史上有三种写法，都认） */
export const JOB_ACCOUNT_FIELDS = ['warmupAccounts', 'account', 'collectAccounts'];

/**
 * 归一化号名：去 @、去空格、转大写。
 *
 * 为什么转大写：同一份配置里既有 `02`（TikTok 数字名）也有 `INS01` / `TK02` 这种带字母的，
 * 用户手改配置时大小写随便写，比较时不统一就会漏。
 */
export function normName(v) {
  return String(v == null ? '' : v).trim().replace(/^@/, '').trim().toUpperCase();
}

/** 把 "02, 05,,07" 拆成 ['02','05','07'] */
export function splitNames(v) {
  return String(v == null ? '' : v)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * 把被删账号的名字从所有闹钟的名单里摘掉。
 *
 * @param {Array} jobs         schedule.json 的顶层数组
 * @param {string[]|string} names 要摘掉的号名（原始写法即可，内部会归一化）
 * @returns {{ jobs: Array, changed: number, hits: Array<{id,time,mode,platform,removed:string[]}> }}
 *   `jobs` 是**新数组**，命中的 job 是浅拷贝（没命中的原样返回，方便上层判等）；
 *   `changed` 是实际移除的条目数；`hits` 每条命中的闹钟一行，用来给用户报
 *   「已从 N 个闹钟移除」。
 */
export function pruneAccountFromJobs(jobs, names) {
  const list = Array.isArray(jobs) ? jobs : [];
  const rawList = Array.isArray(names) ? names : [names];
  const victims = new Set(rawList.map(normName).filter(Boolean));
  if (!victims.size) return { jobs: list, changed: 0, hits: [] };

  let changed = 0;
  const hits = [];
  const next = list.map((job) => {
    if (!job || typeof job !== 'object') return job;
    let removed = null;
    let copy = null;
    for (const field of JOB_ACCOUNT_FIELDS) {
      const parts = splitNames(job[field]);
      if (!parts.length) continue;
      const kept = parts.filter((n) => !victims.has(normName(n)));
      if (kept.length === parts.length) continue;
      copy = copy || { ...job };
      copy[field] = kept.join(',');
      removed = removed || [];
      for (const n of parts) if (victims.has(normName(n))) removed.push(n);
      changed += parts.length - kept.length;
    }
    if (!removed) return job;
    hits.push({
      id: job.id,
      time: job.time || '',
      mode: job.mode || '',
      platform: job.platform || '',
      removed,
    });
    return copy;
  });

  return { jobs: next, changed, hits };
}

/**
 * 把账号表整理成 `{ tiktok: ['02','05'], instagram: ['INS01'], ... }`。
 * 只取 `name` —— 调度器就是拿它去匹配的。
 */
export function namesByPlatform(accounts) {
  const out = {};
  for (const a of Array.isArray(accounts) ? accounts : []) {
    if (!a || !a.platform) continue;
    const p = String(a.platform).toLowerCase();
    const n = String(a.name == null ? '' : a.name).trim();
    if (!n) continue;
    (out[p] = out[p] || []).push(n);
  }
  return out;
}

/**
 * 找出闹钟名单里「账号表已经没有了」的号（界面打开时兜底用，只改内存）。
 *
 * 和 `pruneAccountFromJobs` 的区别：那个是「我知道删了谁」，这个是「我也不知道，
 * 拿账号表整个对一遍」—— 配置被手改、旧版本遗留、别的机器同步过来都能兜住。
 *
 * **平台没有账号时一律跳过**：账号表可能还没加载完，这时候把名单清空等于毁配置。
 *
 * @param {Array} jobs
 * @param {Record<string,string[]>} index `namesByPlatform()` 的结果
 * @returns {{ jobs: Array, changed: number, ghosts: Array<{id,time,mode,platform,ghosts:string[]}> }}
 */
export function findGhostAccounts(jobs, index) {
  const list = Array.isArray(jobs) ? jobs : [];
  const known = {};
  for (const [p, ns] of Object.entries(index || {})) {
    const set = new Set((Array.isArray(ns) ? ns : []).map(normName).filter(Boolean));
    if (set.size) known[String(p).toLowerCase()] = set;
  }

  let changed = 0;
  const ghosts = [];
  const next = list.map((job) => {
    if (!job || typeof job !== 'object') return job;
    const table = known[String(job.platform || '').toLowerCase()];
    if (!table) return job; // 这个平台一个号都没有（或任务没写平台）→ 不动，宁可不清理也不能清空
    let removed = null;
    let copy = null;
    for (const field of JOB_ACCOUNT_FIELDS) {
      const parts = splitNames(job[field]);
      if (!parts.length) continue;
      const kept = parts.filter((n) => table.has(normName(n)));
      if (kept.length === parts.length) continue;
      copy = copy || { ...job };
      copy[field] = kept.join(',');
      removed = removed || [];
      for (const n of parts) if (!table.has(normName(n))) removed.push(n);
      changed += parts.length - kept.length;
    }
    if (!removed) return job;
    ghosts.push({
      id: job.id,
      time: job.time || '',
      mode: job.mode || '',
      platform: String(job.platform || ''),
      ghosts: removed,
    });
    return copy;
  });

  return { jobs: next, changed, ghosts };
}
