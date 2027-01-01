/**
 * 懒人设定（任务组）——纯函数层，不碰文件、不碰进程，方便单测。
 *
 * 一句话：一组 = 多平台 × 多任务 × 执行策略。组**只在调度入口展开**成与
 * `config/schedule.json` 里完全同形的普通闹钟（platform 单值、mode 单值），
 * 于是执行端（runJob / 串行队列 / run-lock / 去重 / 补跑 / 轮次落盘）一行都不用改。
 *
 * 2026-12-12 老板要的东西：「一个闹钟里能设发布、养号，一个平台或多个平台，
 * 可以跑一次，可以循环跑，24 小时不用人守」。老闹钟只能一个时间点 + 一个任务 + 一个平台，
 * 要一天跑 8 次就得建 8 条（他机器上已经铺了 22 条）。
 *
 * 两个必须守住的硬约束（都是这套代码踩过的坑）：
 *   1. 一槽一 id：去重键是 `<日期>-<jobId>`（`src/run-dedupe.js:22-26`），同一个 id 配多个槽
 *      会让同一天第二槽被 `checkRun` 判成「今天已跑过」—— 懒人模式上线第一天就只跑第一槽。
 *      所以 `synthJobId(groupId, slotIdx, taskIdx)` 必须是**正整数**、**跨天稳定**、
 *      且 `data/runs/<date>-<HHMM>-<jobId>.json` 的文件名正则（`run-dedupe.js:59`）能认。
 *   2. 抖动必须**当天可复现**：`loadSchedule()` 里「时间变了就解除今天已跑登记」
 *      （`src/scheduler.js:1267-1279`）会在热重载时把每个槽都当成「改了时间」而解锁，
 *      直接导致重复发布（2026-11-18 那次事故）。所以这里用**确定性哈希**算抖动，
 *      同一天同一槽永远得同一个分钟，不依赖任何落盘状态、也不会因为重启而漂移。
 */

/** 组展开出来的 jobId 底座，和老闹钟的 id（历史数据里是几百以内的小整数）完全错开 */
export const GROUP_ID_BASE = 900000;

/** 每个组最多占用 1000 个 id 空间（100 槽 × 10 任务），超过会撞车，validate 里挡 */
const SLOT_SPACE = 10;
const TASK_SPACE = 10;

export const MODE_TEXT = {
  batch: '批量生成+发布',
  video: '仅视频',
  publish: '只发布',
  warmup: '养号',
  collect: '采集',
  auto: '视频+图文',
  post: '仅图文',
};

const VALID_MODES = ['batch', 'video', 'publish', 'warmup', 'collect'];
/** 这批任务都要账号名单 */
const NEED_ACCOUNTS = ['batch', 'video', 'publish', 'warmup', 'collect'];

const pad2 = (n) => String(n).padStart(2, '0');

/** 'HH:mm' → 当天分钟数；非法返回 null */
export function toMinutes(hhmm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim());
  if (!m) return null;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  if (h < 0 || h > 23 || mi < 0 || mi > 59) return null;
  return h * 60 + mi;
}

/** 当天分钟数 → 'HH:mm'，跨出 0..1439 返回 null（不跨天，跨天的一律丢弃） */
export function fromMinutes(min) {
  if (!Number.isFinite(min) || min < 0 || min > 1439) return null;
  return `${pad2(Math.floor(min / 60))}:${pad2(min % 60)}`;
}

/** 在 'HH:mm' 上加分钟，越界返回 null */
export function addMinutes(hhmm, delta) {
  const base = toMinutes(hhmm);
  if (base == null) return null;
  return fromMinutes(base + Math.round(Number(delta) || 0));
}

/**
 * 确定性抖动：同一天、同一组、同一槽 → 永远同一个分钟偏移。
 * 用 FNV-1a 一类的整数哈希，纯整数运算，跨平台一致。
 */
export function jitterFor(day, groupId, slotIdx, jitterMin) {
  const span = Math.max(0, Math.min(120, Math.round(Number(jitterMin) || 0)));
  if (!span) return 0;
  const seed = `${day || ''}#${groupId || 0}#${slotIdx || 0}`;
  let h = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  // 映射到 [-span, +span]
  return (h % (span * 2 + 1)) - span;
}

/**
 * 策略理论上能排多少个槽（未截断）。用来在保存/展开时提示「一天最多 10 趟，多的不跑了」，
 * 而不是悄悄少跑几趟。
 */
export function countSlots(strategy = {}) {
  const type = String(strategy.type || 'daily');
  const startAt = toMinutes(strategy.startAt || strategy.time || '08:00');
  if (startAt == null) return 0;
  // loop = 老板的「一直循环」：每小时接一轮，一天最多 SLOT_SPACE 轮（跑完不停，靠暂停收手）
  const loop = type === 'loop';
  if (type !== 'interval' && !loop) return 1;
  const every = loop ? 1 : Math.round(Number(strategy.everyHours) || 0);
  if (every <= 0) return 0;
  const endAt = loop ? 23 * 60 + 59 : (toMinutes(strategy.endAt) ?? 23 * 60 + 59);
  if (endAt < startAt) return 0;
  const maxRounds = loop
    ? SLOT_SPACE
    : Math.max(1, Math.min(48, Math.round(Number(strategy.dailyRoundsMax) || 12)));
  return Math.min(Math.floor((endAt - startAt) / (every * 60)) + 1, maxRounds);
}

/**
 * 策略 → 槽时间表。返回 [{ slotIdx, time, base }]：`time` 已含抖动，`base` 是策略原时间。
 *
 * - daily（默认）：每天 startAt 一次
 * - interval：从 startAt 起每 everyHours 小时一个槽，直到超过 endAt；不超过 dailyRoundsMax
 * - once：同 daily，但执行一轮后组自动停用（由执行端读 `_group.once` 处理）
 *
 * 槽数硬上限 SLOT_SPACE（10）：id 空间是 `groupId*1000 + slotIdx*10 + taskIdx`，
 * 槽位超过 10 会撞上任务位。超出部分不跑，由 `countSlots()` + 调用方告警说清。
 */
export function slotTimes(strategy = {}, ctx = {}) {
  const type = String(strategy.type || 'daily');
  const startAt = toMinutes(strategy.startAt || strategy.time || '08:00');
  const day = ctx.day || '';
  const gid = ctx.groupId || 0;
  const jitterMin = strategy.jitterMin;
  const out = [];
  if (startAt == null) return out;

  if (type === 'interval' || type === 'loop') {
    const loop = type === 'loop';
    const every = loop ? 1 : Math.round(Number(strategy.everyHours) || 0);
    if (every <= 0) return out;
    const endAt = loop ? 23 * 60 + 59 : (toMinutes(strategy.endAt) ?? 23 * 60 + 59);
    const maxRounds = loop
      ? SLOT_SPACE
      : Math.max(1, Math.min(48, Math.round(Number(strategy.dailyRoundsMax) || 12)));
    let cursor = startAt;
    let slotIdx = 0;
    while (cursor <= endAt && slotIdx < maxRounds && slotIdx < SLOT_SPACE) {
      const base = fromMinutes(cursor);
      const jt = jitterFor(day, gid, slotIdx, jitterMin);
      const shifted = fromMinutes(cursor + jt);
      // 抖出边界（比如 23:59 + 10 分）就退回原时间，宁可准点也不丢槽
      out.push({ slotIdx, time: shifted || base, base });
      slotIdx += 1;
      cursor += every * 60;
    }
    return out;
  }

  // daily / once（以及任何未知 type：按 daily 处理，不静默丢任务）
  const base = fromMinutes(startAt);
  const jt = jitterFor(day, gid, 0, jitterMin);
  out.push({ slotIdx: 0, time: fromMinutes(startAt + jt) || base, base });
  return out;
}

/** 组内任务展开后的 jobId：正整数、跨天稳定、按槽和任务递增 */
export function synthJobId(groupId, slotIdx, taskIdx) {
  const g = Math.max(1, Math.min(999, Math.round(Number(groupId) || 1)));
  const s = Math.max(0, Math.min(SLOT_SPACE - 1, Math.round(Number(slotIdx) || 0)));
  const t = Math.max(0, Math.min(TASK_SPACE - 1, Math.round(Number(taskIdx) || 0)));
  return GROUP_ID_BASE + g * 1000 + s * 10 + t;
}

/** synthJobId 的反解，用于崩溃恢复 / 计划表回显 */
export function parseJobId(jobId) {
  const n = Math.round(Number(jobId));
  if (!Number.isFinite(n) || n < GROUP_ID_BASE) return null;
  const rest = n - GROUP_ID_BASE;
  const groupId = Math.floor(rest / 1000);
  const slotIdx = Math.floor((rest % 1000) / 10);
  const taskIdx = rest % 10;
  if (groupId <= 0) return null;
  return { groupId, slotIdx, taskIdx };
}

/** 组状态键：`<day>/<groupId>/<slotIdx>` —— 落 `data/group-state.json` 用 */
export function groupSlotKey(day, groupId, slotIdx) {
  return `${day || ''}/${groupId || 0}/${slotIdx || 0}`;
}

/**
 * 一个组槽的收尾记账（纯函数）：把某一轮的结果并进它**开始那天**的槽状态。
 *
 * 2026-12-24 事故（问题②）：原来调度器收尾块用完成时刻的 `todayStr()` 选槽键。
 * 一次性组三件套 23:26 起跑，前两件过了零点才收尾，被记进了「第二天」的槽；
 * 第二天自己那轮只跑了 2 件，槽里却已经躺着昨天补进来的 1 个 id → 凑满 3 → 判 done
 * → `disableGroupOnce` 把组自动停用。所以日期必须由调用方钉住（触发那一刻的 `job._runDay`）。
 *
 * 同时修「只报任务结束」：被去重挡下的一件不再直接 return，而是记进 `skippedIds`；
 * done + skipped 凑齐件数才算这一槽收尾。全跑完是 `done`，有跳过是 `partial`，
 * 两者都停用「只跑一次」的组，但口径分开写明。
 *
 * @param {object} state group-state.json 整张表（就地修改）
 * @param {object} p
 * @param {object} p.job 展开出来的 job（带 `_group`）
 * @param {string} p.runDay 这一轮开始那天的本地日期 `YYYY-MM-DD`
 * @param {number} p.tasks 这一槽要跑几件
 * @param {boolean} [p.once] 是否「只跑一次」的组（只用于 summary 文案）
 * @param {object} [p.outcome] `{ result, reason, deferred }`
 * @param {string} [p.now] ISO 时间（测试注入）
 * @returns {{key:string,status:string,done:number,skipped:number,finished:boolean,summary:string}}
 */
export function applyGroupOutcome(state, { job, runDay, tasks, once = false, outcome = {}, now = new Date().toISOString() } = {}) {
  const g = job && job._group;
  const st = state && typeof state === 'object' ? state : {};
  const out = { key: '', status: 'skipped', done: 0, skipped: 0, finished: false, summary: '' };
  if (!g || !g.id || !runDay) return out;
  const key = groupSlotKey(runDay, g.id, g.slotIdx);
  // 只清 runDay 之前的键：跨日收尾写回昨天，不能顺手把今天的槽删了；这个文件也不该无限长大
  for (const k of Object.keys(st)) {
    const d = String(k).split('/')[0];
    if (/^\d{4}-\d{2}-\d{2}$/.test(d) && d < runDay) delete st[k];
  }
  const cur = st[key] || {
    groupId: g.id, label: g.label, slotIdx: g.slotIdx, slotTime: g.slotTime,
    status: 'pending', jobIds: [], doneIds: [], skippedIds: [], failedIds: [], startedAt: '', finishedAt: '', reason: '',
  };
  if (!Array.isArray(cur.doneIds)) cur.doneIds = [];
  if (!Array.isArray(cur.skippedIds)) cur.skippedIds = [];   // 老状态文件没这个字段
  if (!Array.isArray(cur.jobIds)) cur.jobIds = [];
  if (!Array.isArray(cur.failedIds)) cur.failedIds = [];      // 2026-12-25 新增：失败件单记一栏
  if (!Array.isArray(cur.failedAccounts)) cur.failedAccounts = [];   // 2026-12-28 新增：账号级失败
  if (!cur.jobIds.includes(job.id)) cur.jobIds.push(job.id);
  st[key] = cur;
  const line = () => `完成 ${cur.doneIds.length}、跳过 ${cur.skippedIds.length}`
    + (cur.failedIds.length ? `、失败 ${cur.failedIds.length}` : '')
    + (cur.failedAccounts.length ? `、账号没养成 ${cur.failedAccounts.length}（${cur.failedAccounts.slice(0, 8).join(' ')}${cur.failedAccounts.length > 8 ? ' …' : ''}）` : '');

  if (outcome.result === 'interrupted') {
    // 手动停的组不自动禁用（老板可能还要接着跑），也不凑数
    cur.status = 'interrupted';
    cur.reason = outcome.reason || '手动停止';
    cur.finishedAt = now;
    cur.updatedAt = now;
    return { ...out, key, status: 'interrupted', done: cur.doneIds.length, skipped: cur.skippedIds.length, summary: `完成 ${cur.doneIds.length}、跳过 ${cur.skippedIds.length}、中断` };
  }
  if (outcome.deferred === true) {
    cur.status = 'deferred';
    cur.reason = outcome.reason || '等补';
    cur.updatedAt = now;
    return { ...out, key, status: 'deferred', done: cur.doneIds.length, skipped: cur.skippedIds.length, summary: `完成 ${cur.doneIds.length}、跳过 ${cur.skippedIds.length}、等补` };
  }

  const isSkip = outcome.result === 'skipped';
  // 2026-12-25 修 P1-d：失败件原来和成功一起塞进 doneIds —— 槽写「完成 56」里混着没养成的号。
  // 现在单记 failedIds：凑数口径不变（三件齐了照样收尾，失败号不会把组卡在 running），
  // 但完成数从此可信，槽状态至少是 partial。
  const isFail = outcome.result === 'failed';
  /**
   * 2026-12-28：件级 ok 不等于号级养成。
   *
   * 12-27 那轮 56 个 TK 号里 8 个没养起来（`okCount=48 / plannedCount=56`），
   * 但那一件 job 自己判的是 `partial`（退出码 4），到这一层只判 `=== 'failed'`，
   * 于是它落进下面的 else 分支 → 进 `doneIds` → 槽状态 `done`、`failedIds: []`。
   * 界面上那一格写着「完成 1、跳过 0」，8 个白跑的号一个字都没有。
   *
   * 现在把 job 带回来的逐号结论（`outcome.accounts`，结构 `{env, level, text}`，
   * level 取 ok/warn/error；来源同一份 `parseAccountResults`，和「已完成任务」表同口径）
   * 里的 error 号单独记进 `failedAccounts`。**不改 doneIds 的口径** —— 那一件确实跑过了、
   * 不该被重跑，只是结果得看得见。所以：
   *   · 凑数照旧（不让一个部分失败的 job 把组卡在 running）；
   *   · failedAccounts 非空 → 状态至少 partial，摘要带上号名。
   */
  const accs = Array.isArray(outcome.accounts) ? outcome.accounts : [];
  /**
   * ⚠️ 这里必须连 `warn` 一起算，不能只挑 `error`（2026-12-28 复审抓出来的阻断级）。
   *
   * 养号脚本的收尾行是 `${verdict.ok ? '✅' : '⚠️'} …`（scripts/tk-warmup.mjs:1365），
   * 而 `parseAccountLine` 把 ⚠️ 映射成 `warn`、只有**抛异常**那条 catch 才打 `❌` → `error`
   * （src/run-accounts.js:17-21、tk-warmup.mjs:1507）。
   * 12-27 那 8 个号（TK23/25/26/27/35 掉登录、TK08/TK32/TK37 播放与按钮异常）
   * 全是"跑完了但判定没过"，落到的都是 `warn` —— 只挑 error 等于一个都抓不到，
   * 槽上照样只写「完成 1」，这次修的白修。
   *
   * 为什么 warn 就该算：`warn` 的定义就是「这个号 ok=false」（`run-level.js:111-112`
   * 也靠它给整轮染黄牌）。真相在 `text` 里那句「掉登录 / N 条读不到动作按钮 / 提前退场」。
   */
  const badAccs = accs
    .filter((a) => a && (a.level === 'error' || a.level === 'warn') && String(a.env || '').trim())
    .map((a) => String(a.env).trim().toUpperCase());
  if (badAccs.length) {
    for (const env of badAccs) {
      if (!cur.failedAccounts.includes(env)) cur.failedAccounts.push(env);
    }
  }
  const accountFail = cur.failedAccounts.length > 0;
  let added = false;
  if (isSkip) {
    if (!cur.skippedIds.includes(job.id) && !cur.doneIds.includes(job.id)) {
      cur.skippedIds.push(job.id);
      added = true;
    }
  } else if (isFail) {
    if (!cur.failedIds.includes(job.id) && !cur.doneIds.includes(job.id)) {
      cur.failedIds.push(job.id);
      added = true;
    }
  } else {
    // 先当跳过、后来真跑成了（等补回来）：从跳过名单挪进完成名单，别一件记两笔
    const wasSkipped = cur.skippedIds.indexOf(job.id);
    if (wasSkipped >= 0) cur.skippedIds.splice(wasSkipped, 1);
    const wasFailed = cur.failedIds.indexOf(job.id);
    if (wasFailed >= 0) cur.failedIds.splice(wasFailed, 1);
    if (!cur.doneIds.includes(job.id)) {
      cur.doneIds.push(job.id);
      added = true;
    }
  }
  const need = Math.max(1, Number(tasks) || 1);
  const accounted = cur.doneIds.length + cur.skippedIds.length + cur.failedIds.length;
  // 只有「这一件真的让槽凑齐」才算收尾：同一件重复到账不再二次收尾/二次停用组
  const finished = added && accounted >= need;
  // 2026-12-28：账号级失败也算「这一槽没全成」—— 否则 8 个号白跑的一轮，槽照样报 done。
  cur.status = !finished
    ? 'running'
    : (cur.skippedIds.length > 0 || cur.failedIds.length > 0 || accountFail || outcome.result === 'partial'
      ? 'partial'
      : 'done');
  cur.reason = outcome.result === 'ok' ? '' : String(outcome.reason || outcome.result || '');
  cur.updatedAt = now;
  if (finished) cur.finishedAt = now;
  return {
    ...out,
    key,
    status: cur.status,
    done: cur.doneIds.length,
    skipped: cur.skippedIds.length,
    failed: cur.failedIds.length,
    failedAccounts: cur.failedAccounts.slice(),
    finished,
    summary: `${line()}${once ? '（只跑一次）' : ''}`,
  };
}

/**
 * 给待保存的组分配编号：原有合法且不撞的 id 原样保留；缺号/撞号/越界的重新发号。
 *
 * 2026-12-24 事故：原来重发号是「从 1 起找最小空号」，新建组又是「当前最大 + 1」——
 * 把最大的那个组删掉再新建，新组又拿到同一个编号，展开出的闹钟 id（synthJobId）
 * 和当天已跑过的旧组一模一样，去重键 `<日期>-<jobId>` 判成「今天已经跑过一轮」，
 * 整批 56 个 TikTok 号的养号被静默跳过（日志只有一行 ⏭️）。
 *
 * 所以编号只增不回退：发号从 `max(历史水位, 现有最大)` 之后开始，删组不降水位。
 *
 * @param {Array} incoming 待保存的组
 * @param {number} [floor] 历史水位（schedule-groups.json 里的 maxGroupId）
 * @returns {{groups:Array, idChanges:Array, maxGroupId:number, overflow:boolean}}
 */
export function assignGroupIds(incoming, floor = 0) {
  const arr = Array.isArray(incoming) ? incoming : [];
  const used = new Set();
  let water = Math.max(0, Math.round(Number(floor) || 0));
  let overflow = false;
  // 第一遍：先登记所有「原样保留」的合法编号（同号只留第一条）
  const keep = arr.map((g) => {
    const wanted = Math.round(Number(g && g.id) || 0);
    if (wanted >= 1 && wanted <= 999 && !used.has(wanted)) {
      used.add(wanted);
      return wanted;
    }
    return null;
  });
  // 第二遍：要重发的从水位往上找空位
  const idChanges = [];
  const ids = arr.map((g, i) => {
    const wanted = Math.round(Number(g && g.id) || 0);
    if (keep[i] != null) {
      water = Math.max(water, keep[i]);
      return keep[i];
    }
    let id = water + 1;
    while (id <= 999 && used.has(id)) id += 1;
    if (id > 999) {
      // 水位顶满（20 个组的上限走不到这里，只有手改文件把水位写成 999 才会）。
      // 回落复用旧号会重新踩「当天已跑过」的坑，所以只标记 overflow，由保存流程拒绝这次写入。
      overflow = true;
      id = 1;
      while (id <= 999 && used.has(id)) id += 1;
    }
    used.add(id);
    water = Math.max(water, id);
    idChanges.push({ from: wanted, to: id, label: (g && g.label) || '' });
    return id;
  });
  return {
    groups: arr.map((g, i) => ({ ...g, id: ids[i] })),
    idChanges,
    maxGroupId: water,
    overflow,
  };
}

/**
 * 计算组编号水位（floor）：`max(上次记下的 maxGroupId, 旧文件里现有最大编号, 0)`。
 * 抽出来是为了能单测 —— 删掉最后一个组再保存时，水位必须还留在旧值上，不能回落成 0。
 * @param {object|Array} prevDb 旧配置（`{groups, maxGroupId}`；老版本直接是数组也认）
 * @returns {number}
 */
export function groupIdFloor(prevDb) {
  const groups = Array.isArray(prevDb) ? prevDb : (prevDb && Array.isArray(prevDb.groups) ? prevDb.groups : []);
  const maxInFile = groups.reduce((m, g) => Math.max(m, Math.round(Number(g && g.id) || 0)), 0);
  const water = Math.round(Number(prevDb && prevDb.maxGroupId) || 0);
  return Math.max(0, water, maxInFile);
}

/** 按 mode 把账号名单放到老 job 读的那个字段上（runJob 的分支字段名各不相同） */
function accountsField(mode, accounts) {
  const list = String(accounts == null ? '' : accounts).trim();
  if (mode === 'collect') return { collectAccounts: list };
  if (mode === 'warmup' || mode === 'batch') return { warmupAccounts: list };
  return { account: list };
}

/**
 * 组 → 普通 job 数组。
 *
 * @param {Array} groups `config/schedule-groups.json` 里的 groups
 * @param {Object} ctx `{ day:'2026-12-12', platformOfEnv?:fn }`
 * @returns {{jobs:Array, warnings:string[]}}
 */
export function expandGroups(groups, ctx = {}) {
  const list = Array.isArray(groups) ? groups : [];
  const day = ctx.day || new Date().toLocaleDateString('sv-SE');
  const jobs = [];
  const warnings = [];

  for (const group of list) {
    // paused = 用户点了「暂停」：后面的槽不再排，但组还留着（明天/恢复后照旧）。
    // 和 enabled=false 的区别只是语义，展开时一样跳过。
    if (!group || group.enabled === false || group.paused === true) continue;
    const gid = Math.round(Number(group.id) || 0);
    if (gid <= 0) {
      warnings.push(`有一个组没有 id（${group.label || '未命名'}），已跳过`);
      continue;
    }
    const tasks = (Array.isArray(group.tasks) ? group.tasks : []).filter((t) => t && t.enabled !== false);
    if (!tasks.length) {
      warnings.push(`组「${group.label || gid}」里没有启用的任务，已跳过`);
      continue;
    }
    if (tasks.length > TASK_SPACE) {
      warnings.push(`组「${group.label || gid}」有 ${tasks.length} 个任务，超过 ${TASK_SPACE} 个的部分不会跑`);
    }
    const strategy = group.strategy || {};
    const staggerMin = Math.max(0, Math.min(120, Math.round(Number(group.staggerMin) || 0)));
    const policy = group.policy || {};
    const slots = slotTimes({ ...strategy }, { day, groupId: gid });
    // 槽被上限截断时必须说出来，否则用户以为一天 20 趟、实际只跑 10 趟
    const wantSlots = countSlots({ ...strategy });
    if (wantSlots > slots.length) {
      warnings.push(`组「${group.label || gid}」按策略能排 ${wantSlots} 趟，一天最多跑 ${SLOT_SPACE} 趟 —— 只排了 ${slots.length} 趟，剩下的不会跑`);
    }

    slots.forEach((slot) => {
      tasks.slice(0, TASK_SPACE).forEach((task, taskIdx) => {
        const mode = String(task.mode || '').trim();
        if (!VALID_MODES.includes(mode)) {
          warnings.push(`组「${group.label || gid}」第 ${taskIdx + 1} 个任务缺 mode 或 mode 不认识（${mode || '空'}），已跳过`);
          return;
        }
        // 同一槽里的多个任务按 staggerMin 依次错开，避免同一分钟抢浏览器环境
        const time = addMinutes(slot.time, taskIdx * staggerMin);
        if (!time) {
          warnings.push(`组「${group.label || gid}」第 ${taskIdx + 1} 个任务错峰后超出当天（${slot.time} + ${taskIdx * staggerMin} 分），已跳过`);
          return;
        }
        const platform = String(task.platform || '').trim().toLowerCase();
        if (!platform) {
          warnings.push(`组「${group.label || gid}」第 ${taskIdx + 1} 个任务（${MODE_TEXT[mode] || mode}）没选平台，已跳过`);
          return;
        }
        const accounts = task.accounts == null ? '' : task.accounts;
        const job = {
          id: synthJobId(gid, slot.slotIdx, taskIdx),
          time,
          mode,
          label: `${group.label || `组${gid}`}·${slot.base}·${MODE_TEXT[mode] || mode}`,
          enabled: true,
          platform,
          ...accountsField(mode, accounts),
        };
        // 养号时长 / 号间休息只有养号脚本认（scheduler warmup 分支读，batch 分支一处都不读，
        // 2026-12-15 复验：1170–1350 全文搜 warmup 只命中账号字段）→ 不给 batch 落这些字段，
        // 否则配置里留着「改了不生效」的设定，看着像能限速其实不会。
        if (mode === 'warmup') {
          // 有区间就用区间随机；只有老单值时也留随机空间（同 scheduler 的口径）
          if (task.warmupMinutesMin != null) job.warmupMinutesMin = Number(task.warmupMinutesMin);
          if (task.warmupMinutesMax != null) job.warmupMinutesMax = Number(task.warmupMinutesMax);
          if (task.gapMin != null) job.warmupGapMin = Number(task.gapMin);
          if (task.gapMax != null) job.warmupGapMax = Number(task.gapMax);
        }
        if (mode === 'warmup' || mode === 'batch') {
          if (task.autoPublish != null) job.autoPublish = task.autoPublish !== false;
        }
        if (task.publishMax != null) job.publishMax = Math.max(0, Math.round(Number(task.publishMax) || 0));
        // `_` 前缀不落盘（沿用 Schedule.vue:1292 的约定）；执行端靠它回写组状态
        job._group = {
          id: gid,
          label: group.label || `组${gid}`,
          slotIdx: slot.slotIdx,
          slotTime: slot.base,
          taskIdx,
          tasks: tasks.length,
          once: String(strategy.type || '') === 'once',
          onFailure: policy.onFailure === 'abort' ? 'abort' : 'next',
          deadlineMin: Math.max(0, Math.round(Number(policy.deadlineMin) || 0)),
          catchUp: policy.catchUp !== false,
        };
        jobs.push(job);
      });
    });
  }

  // 同一个 id 出现两次 = 必撞去重键，属于配置错误，宁可少跑也不能重复跑
  const seen = new Set();
  const dedup = [];
  for (const job of jobs) {
    if (seen.has(job.id)) {
      warnings.push(`组任务 id ${job.id} 重复，后一条已丢弃（避免同一天只跑一次被误判）`);
      continue;
    }
    seen.add(job.id);
    dedup.push(job);
  }
  return { jobs: dedup, warnings };
}

/**
 * 老闹钟 → 组。老板点按钮才走，默认不动。
 * 迁移后老条目**不删**，由调用方决定是否 `enabled:false`（回滚只需恢复启用）。
 */
export function migrateLegacyJobs(jobs, startGroupId = 1) {
  const list = Array.isArray(jobs) ? jobs : [];
  const groups = [];
  const leftOver = [];
  let nextId = Math.max(1, Math.round(Number(startGroupId) || 1));
  for (const job of list) {
    const mode = String((job && job.mode) || '').trim();
    const time = String((job && job.time) || '').trim();
    if (!job || !VALID_MODES.includes(mode) || toMinutes(time) == null) {
      leftOver.push(job);
      continue;
    }
    const accounts = job.collectAccounts || job.warmupAccounts || job.accounts || job.accountsList || job.account || '';
    // 只有养号搬时长：批量根本没读这几个字段（scheduler batch 分支 0 处引用），
    // 搬过去只会在配置里留一条「改了不生效」的设定（2026-12-15）。
    const warm = mode === 'warmup';
    groups.push({
      id: nextId,
      label: String(job.label || `${time} ${MODE_TEXT[mode] || mode}`).slice(0, 60),
      enabled: true,
      strategy: { type: 'daily', startAt: time },
      staggerMin: 0,
      tasks: [{
        mode,
        platform: String(job.platform || '').trim().toLowerCase(),
        accounts: String(accounts || ''),
        warmupMinutesMin: !warm ? undefined
          : (Number(job.warmupMinutesMin) > 0
            ? Number(job.warmupMinutesMin)
            : (Number(job.warmupMinutes) > 0 ? Number(job.warmupMinutes) : undefined)),
        warmupMinutesMax: !warm ? undefined
          : (Number(job.warmupMinutesMax) > 0
            ? Number(job.warmupMinutesMax)
            : (Number(job.warmupMinutes) > 0 ? Math.max(15, Math.round(Number(job.warmupMinutes) * 1.5)) : undefined)),
        gapMin: warm ? job.warmupGapMin : undefined,
        gapMax: warm ? job.warmupGapMax : undefined,
        autoPublish: job.autoPublish,
        publishMax: job.publishMax,
      }],
      _from: { legacyId: job.id, time },
    });
    nextId += 1;
  }
  return { groups, leftOver, nextId };
}

/**
 * 保存前校验：能提前拦下的错误绝不留到第二天早上。
 * @param {Object} group
 * @param {{ accounts?:Object, platformOfEnv?:Function }} opts
 */
export function validateGroup(group, opts = {}) {
  const errors = [];
  const warnings = [];
  const g = group || {};
  const strategy = g.strategy || {};
  const type = String(strategy.type || 'daily');
  if (!['daily', 'interval', 'once', 'loop'].includes(type)) errors.push(`策略类型不认识：${type}`);
  if (type === 'interval') {
    if (!(Number(strategy.everyHours) > 0)) errors.push('循环策略必须填「每几小时一次」');
    if (toMinutes(strategy.startAt) == null) errors.push('循环策略的起始时间不合法');
    if (strategy.endAt && toMinutes(strategy.endAt) == null) errors.push('循环策略的结束时间不合法');
    if (toMinutes(strategy.startAt) != null && strategy.endAt && toMinutes(strategy.endAt) < toMinutes(strategy.startAt)) {
      errors.push('结束时间早于起始时间');
    }
  } else if (toMinutes(strategy.startAt || strategy.time) == null) {
    errors.push('时间不合法（要 HH:mm）');
  }

  const tasks = Array.isArray(g.tasks) ? g.tasks.filter((t) => t && t.enabled !== false) : [];
  if (!tasks.length) errors.push('至少加一个任务');
  if (tasks.length > TASK_SPACE) errors.push(`一个组最多 ${TASK_SPACE} 个任务，现在 ${tasks.length} 个`);

  tasks.forEach((t, i) => {
    const mode = String(t.mode || '').trim();
    const n = i + 1;
    if (!VALID_MODES.includes(mode)) errors.push(`第 ${n} 个任务：任务类型不认识（${mode || '空'}）`);
    if (!String(t.platform || '').trim()) errors.push(`第 ${n} 个任务：必须选一个平台`);
    if (NEED_ACCOUNTS.includes(mode) && !String(t.accounts || '').trim()) {
      warnings.push(`第 ${n} 个任务（${MODE_TEXT[mode] || mode}）没勾账号，到点会按「全部账号」处理`);
    }
    // 「只发布 / 仅视频」在调度器里是单号任务（scheduler.js:596 只取 safeAccountList(job.account)[0]）：
    // 勾多个号时只有第一个会被执行，其余静默丢掉。这种「看着配了 3 个、实际只发 1 个」必须拦死，
    // 不能让用户第二天才发现内容没发。
    const picked = String(t.accounts || '').split(',').map((s) => s.trim()).filter(Boolean);
    if ((mode === 'publish' || mode === 'video') && picked.length > 1) {
      errors.push(`第 ${n} 个任务：${MODE_TEXT[mode] || mode} 只能勾一个账号（现在 ${picked.length} 个，多的不会跑），要多个号请加多个任务`);
    }
    // 图文 + 指定账号 = 整轮跳过（TikTok 没有相册发布通道，scheduler.js:949-958）
    if (mode === 'post' && String(t.platform || '').toLowerCase() === 'tiktok' && String(t.accounts || '').trim()) {
      errors.push(`第 ${n} 个任务：TikTok 只图文 + 指定账号跑不了（没有相册发布通道）`);
    }
    if (opts.platformOfEnv && String(t.accounts || '').trim()) {
      const plats = new Set();
      String(t.accounts).split(',').map((s) => s.trim()).filter(Boolean)
        .forEach((env) => { const p = String(opts.platformOfEnv(env) || '').toLowerCase(); if (p) plats.add(p); });
      if (plats.size > 1) {
        errors.push(`第 ${n} 个任务勾了跨平台账号（${[...plats].join('、')}）：一个任务只能管一个平台的号，请拆成两个任务`);
      }
      if (plats.size === 1 && !plats.has(String(t.platform || '').toLowerCase())) {
        errors.push(`第 ${n} 个任务选的平台是 ${t.platform}，但勾的号属于 ${[...plats][0]}`);
      }
    }
  });

  const slots = slotTimes(strategy, { day: '2000-01-01', groupId: g.id || 1 });
  if (!slots.length) errors.push('按这个策略一个槽都排不出来（看一下起始时间/间隔）');
  const wantSlots = countSlots(strategy);
  if (wantSlots > slots.length) {
    warnings.push(`按策略能排 ${wantSlots} 趟，一天最多 ${slots.length} 趟（上限 ${SLOT_SPACE}）—— 多的不会跑`);
  }
  if (slots.length && tasks.length && slots.length * tasks.length > 60) {
    warnings.push(`展开后共 ${slots.length * tasks.length} 个任务，一天跑这么多可能排不开`);
  }
  return { ok: errors.length === 0, errors, warnings };
}

/** 计划表 / 首页用的组摘要（不展开，只说这个组一天几次、几个任务） */
export function describeGroup(group) {
  const g = group || {};
  const strategy = g.strategy || {};
  const type = String(strategy.type || 'daily');
  const slots = slotTimes(strategy, { day: '2000-01-01', groupId: g.id || 1 });
  const tasks = (Array.isArray(g.tasks) ? g.tasks : []).filter((t) => t && t.enabled !== false);
  if (type === 'loop') {
    return `一直循环 · ${strategy.startAt || '?'} 起，跑完接着下一轮`
  }
  const strategyText = type === 'interval'
    ? `每 ${Number(strategy.everyHours) || 0} 小时 · ${strategy.startAt || '?'} 起，最多 ${Math.round(Number(strategy.dailyRoundsMax) || 3)} 趟（今天 ${slots.length} 趟）`
    : type === 'once'
      ? `只跑一次（${strategy.startAt || '?'}）`
      : `每天 ${strategy.startAt || '?'} 一次`;
  return {
    id: g.id,
    label: g.label || `组${g.id}`,
    enabled: g.enabled !== false,
    strategyText,
    slotCount: slots.length,
    taskCount: tasks.length,
    times: slots.map((s) => s.time),
    tasks: tasks.map((t) => ({ mode: t.mode, modeText: MODE_TEXT[t.mode] || t.mode, platform: t.platform, accounts: t.accounts || '' })),
  };
}
