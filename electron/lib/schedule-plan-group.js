/**
 * 组任务在首页任务表里合并成一行（纯函数，不碰文件、不碰进程）。
 *
 * 为什么要有这一层：一个「组」= 多平台 × 多任务，`src/lazy-groups.js` 的 `expandGroups()`
 * 在调度入口把它展开成与老闹钟完全同形的普通 job（id = 900000 + 组*1000 + 槽*10 + 任务序号）。
 * 执行端因此一行都不用改，但**首页任务表是逐 job 一行的** —— 老板配了一个任务
 * （组 1「通宵养号 1221」：tiktok 56 号 + instagram 2 号 + youtube 1 号），
 * 表上就出现 3 行：时间一样、任务名一样、只有账号列不同，看着像发了 3 个任务
 * （2026-12-23 老板：「我发布一个任务，为什么任务表要显示3个，这个很容易让人看错」）。
 *
 * 合并只发生在**展示数据**上：调度器、去重键、轮次落盘、补跑队列一律不认这一层，
 * 所以合并错了最多是表难看，绝不会少跑或多跑一轮。
 *
 * 合并口径：
 *   · 同一个组（group.id）+ 同一个槽（group.slotIdx）+ 同一天 → 一行；
 *   · 账号列改成按平台汇总：「59 个号 · TikTok 56 / Instagram 2 / YouTube 1」；
 *   · `groupBatch` = 这一行代表几批，`groupTotal` = 这个槽一共几批（界面写「N/M 批」）；
 *   · 有任一批在跑 → 整行算 running（谁跑着就先说谁）；
 *   · 「今天已跑完」用 worstStatus：有一批没成，这一行就不许显示成功。
 *
 * 键里**不能带 time**：`expandGroups()` 对同一槽里的第 N 个任务会按 `addMinutes(slot.time, taskIdx*staggerMin)`
 * 错开（src/lazy-groups.js:236），老板一旦设了错峰，同组同槽的三批就变成 20:47/20:52/20:57 三个时间 ——
 * 键里带 time 会当场退回「一个任务显示三行」（复审实测）。所以时间只用来显示，取最早那一批（taskIdx=0，
 * 也就是他设的原始时间），不参与定键。
 */

const PLATFORM_TEXT = {
  tiktok: 'TikTok',
  instagram: 'Instagram',
  youtube: 'YouTube',
  facebook: 'Facebook',
  x: 'X',
  xiaohongshu: '小红书',
  twitter: 'X',
};

/** 结果码的坏程度，越大越坏。用于合并「今天已跑完」那几批 */
const STATUS_RANK = {
  ok: 0,
  partial: 1,
  skipped: 2,
  insufficient: 3,
  interrupted: 4,
  unconfirmed: 5,
  timeout: 6,
  failed: 7,
};

function statusRank(s) {
  const n = STATUS_RANK[String(s || '')];
  return Number.isFinite(n) ? n : 1;
}

function partOf(row) {
  return {
    platform: String((row && row.platform) || '').toLowerCase(),
    count: Array.isArray(row && row.accounts) ? row.accounts.length : 0,
  };
}

/** 合并后的账号列文案：`59 个号 · TikTok 56 / Instagram 2 / YouTube 1` */
export function groupAccountsText(parts, shownAccounts) {
  const total = Array.isArray(shownAccounts) ? shownAccounts.length : 0;
  const byPlat = new Map();
  for (const p of Array.isArray(parts) ? parts : []) {
    if (!p || !p.count) continue;
    byPlat.set(p.platform, (byPlat.get(p.platform) || 0) + p.count);
  }
  if (!total) return '没勾账号';
  const dist = [...byPlat.entries()]
    .filter(([, n]) => n > 0)
    .map(([k, n]) => `${PLATFORM_TEXT[k] || k || '其它'} ${n}`)
    .join(' / ');
  return dist ? `${total} 个号 · ${dist}` : `${total} 个号`;
}

/**
 * @param {Array} rows schedule:plan 的 upcoming / done 行
 * @returns {Array} 合并后的行（原数组不改；非组任务原样保留）
 */
export function mergeGroupRows(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const out = [];
  const seat = new Map();

  for (const row of list) {
    if (!row) continue;
    const gid = Math.round(Number(row.group && row.group.id) || 0);
    if (!gid) {
      // 老闹钟（id 1~999）本来就是一个任务一行，不参与合并
      out.push(row);
      continue;
    }
    const slotIdx = Math.round(Number(row.group.slotIdx) || 0);
    const key = `${gid}|${slotIdx}|${String(row.day || '')}`;
    const hit = seat.get(key);

    if (!hit) {
      const copy = {
        ...row,
        groupBatch: 1,
        groupTotal: Math.max(1, Math.round(Number(row.group.tasks) || 0) || 1),
        groupParts: [partOf(row)],
        accounts: Array.isArray(row.accounts) ? [...row.accounts] : [],
        shownAccounts: Array.isArray(row.shownAccounts) ? [...row.shownAccounts] : [],
      };
      seat.set(key, copy);
      out.push(copy);
      continue;
    }

    hit.groupBatch += 1;
    // 行里的 time 保留第一条（错峰时最早的 taskIdx=0 就是老板设的原时间），这里只补总数上界
    hit.groupTotal = Math.max(hit.groupTotal, Math.round(Number(row.group.tasks) || 0) || 0);
    hit.groupParts.push(partOf(row));
    if (Array.isArray(row.accounts)) hit.accounts.push(...row.accounts);
    if (Array.isArray(row.shownAccounts)) hit.shownAccounts.push(...row.shownAccounts);
    if (row.status === 'running') {
      // 不管 running 那批排在前还是后，整行都是「执行中」，倒计时必须归零
      hit.status = 'running';
      hit.minsFromNow = 0;
      if (row.startedAt) hit.startedAt = row.startedAt;
    } else if (hit.status !== 'running' && statusRank(row.status) > statusRank(hit.status)) {
      hit.status = row.status;
    }
    if (row.finishedAt && !hit.finishedAt) hit.finishedAt = row.finishedAt;
    if (row.reason && !hit.reason) hit.reason = row.reason;
    if (!hit.streak && row.streak) hit.streak = row.streak;
  }

  for (const row of out) {
    if (!row || !(row.groupBatch > 1)) continue;
    row.accountsText = groupAccountsText(row.groupParts, row.shownAccounts);
  }
  // 防御性归一：running 行在主进程本来就带 minsFromNow:0（main.js:3202），这里对调用方传入的
  // 非零分钟数再兜一次；只动合并出来的副本（带 groupBatch），老闹钟原对象不碰。
  for (const row of out) {
    if (row && row.groupBatch > 0 && row.status === 'running') row.minsFromNow = 0;
  }
  return out;
}

/**
 * 今天还有哪几个组槽「正在推进」（2027-01-01 加：同槽 3 批被拆成 3 行的根因）。
 *
 * 背景（A 机 2027-01-01 22:43 截图，组 1「养号 0101」22:36 那一槽）：
 *   · TikTok 批在跑 → 一行「今天 22:36 · 1/3 批」；
 *   · 同槽的 Instagram / YouTube 批已经排在队列里了，但 `at <= nowMin` 且不在跑 →
 *     被判成「明天 22:36」→ 和 running 行 day 不同、合并键（gid|slotIdx|day）对不上 →
 *     同一槽被拆成「今天 1/3 批」+「明天 2/3 批」两行；
 *   · 再加 loop 每小时一槽的第二槽 → 一共 3 行，看着像发了 3 个任务。
 *
 * 这里一次算清「这个组槽今天是不是还在进行」：
 *   · 槽里有一批正在跑 → 算；
 *   · 槽里今天已有批跑完、又有批没跑（队列里/间隙里）→ 算；
 *   · 全部批都已有今天的记录 → 这槽今天收工了，下一趟是明天 → 不算；
 *   · 一批都没跑过、点也过了 → 今天没跑 → 不算（维持原口径）。
 * 只影响首页任务表的展示口径（今天/明天），不碰调度器的触发与去重。
 *
 * @param {Array} jobs expandGroups() 展开后的普通 job（带 _group）
 * @param {{runningJobId?: number|null, runningAt?: string, hasRecord?: (id:number)=>boolean}} ctx
 * @returns {Set<string>} 槽键 `${gid}|${slotIdx}`
 */
export function activeGroupSlots(jobs, ctx = {}) {
  const runningJobId = ctx && ctx.runningJobId != null ? ctx.runningJobId : null;
  const runningAt = String((ctx && ctx.runningAt) || '');
  const hasRecord = typeof (ctx && ctx.hasRecord) === 'function' ? ctx.hasRecord : () => false;
  const total = new Map();
  const recd = new Map();
  const running = new Set();
  for (const j of Array.isArray(jobs) ? jobs : []) {
    if (!j || !/^\d{1,2}:\d{2}$/.test(String(j.time || ''))) continue;
    if (j.enabled === false) continue;
    const key = groupSlotKey(j);
    if (!key) continue;
    total.set(key, (total.get(key) || 0) + 1);
    const id = Number(j.id) || 0;
    const isRunning = runningJobId != null ? id === runningJobId : (!!runningAt && String(j.time) === runningAt);
    if (isRunning) running.add(key);
    if (hasRecord(id)) recd.set(key, (recd.get(key) || 0) + 1);
  }
  const active = new Set();
  for (const [key, n] of total) {
    if (running.has(key)) {
      active.add(key);
      continue;
    }
    const done = recd.get(key) || 0;
    if (done > 0 && done < n) active.add(key);
  }
  return active;
}

/** 组的槽键：老闹钟（无 _group）返回空串 */
export function groupSlotKey(job) {
  const g = job && job._group;
  const gid = Math.round(Number(g && g.id) || 0);
  if (!gid) return '';
  const slotIdx = Math.round(Number(g && g.slotIdx) || 0);
  return `${gid}|${slotIdx}`;
}

/**
 * 「接下来」那一行到底是今天还是明天（原 main.js schedule:plan 里的四分支，抽出来测）。
 *
 * 顺序：在跑 → 今天（running）；点还没到 → 今天（pending）；同槽还在推进（slotActive，见上）
 * → 今天（pending，分钟数归零：它就在队列里）；否则 → 明天同一时刻。
 */
export function upcomingRowFor({ base, at, nowMin, running = false, runningAt = '', slotActive = false }) {
  if (running) return { ...base, day: '今天', status: 'running', minsFromNow: 0, startedAt: runningAt };
  if (at > nowMin) return { ...base, day: '今天', status: 'pending', minsFromNow: at - nowMin };
  if (slotActive) return { ...base, day: '今天', status: 'pending', minsFromNow: 0 };
  return { ...base, day: '明天', status: 'pending', minsFromNow: 24 * 60 - nowMin + at };
}
