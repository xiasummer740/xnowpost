/**
 * 「每天到点自动把日报推到 Telegram」—— 判断与渲染，全是纯逻辑。
 *
 * 现状（2026-12-01）：日报只能进「日报」页面手点一下，`electron/main.js:7849`
 * 的 `report:push` 从 analytics.db 里把统计捞出来拼成消息发出去。
 * 老板一天不点，那天就没有日报；点了两次，群里就两条一样的。
 *
 * 这份模块只回答三个问题，**不碰数据库、不碰网络、不写盘**（写盘由主进程做）：
 *   1. 现在这一刻该不该推？（`shouldPush`）
 *   2. 统计数据怎么变成老板看得懂的一段话？（`renderReportText`）
 *   3. 防重复推送的状态记成什么样？（`pushStateFile`）
 *
 * 口径（宁可少推，不能乱推）：
 *   · 没开就一条都不推；
 *   · 按**本机日历日**算「今天到点没有」—— 用 `new Date(y, m, d, h, min)` 构造目标
 *     时刻再比大小，而不是拿 `getHours()` 跟配置里的小时硬比：后者在跨月、
 *     夏令时、23:30 这种边界上会算错一天；
 *   · 今天这个点之后成功推过 → 不再推（防重复）；
 *   · 刚失败过、还没到重试间隔（默认 30 分钟）→ 不推，免得 Telegram 挂了时候
 *     每分钟 tick 一次就 hammer 一次接口；
 *   · 时区一律跟着本机走，不写死 Asia/Shanghai（老板的机器在哪就用哪的时区）。
 */

/** 每条文案最多这么长，超了从尾部截断（Telegram 单条 4096 上限，留余量） */
const MAX_TEXT = 3500;
/** 截断标记，放末尾让老板知道还有没说完的 */
const TRUNC_MARK = '…已截断';
/**
 * 单条问题/备注最多这么长，太长的异常堆栈在手机上看是噪音。
 * 200 是刻意留大的：单条先粗剪，总量超 3500 再靠 renderReportText 的尾部截断收拾，
 * 剪得太狠（比如 80）会让 3500 那条截断路径永远走不到，等于白写。
 */
const MAX_ITEM = 200;
/** 连续两条之间续行的缩进 */
const INDENT = '  ';

/** "HH:mm" / "H:mm" → 当天第几分钟；非法返回 -1 */
export function parseHHMM(time) {
  const m = String(time === null || time === undefined ? '' : time).trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return -1;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return -1;
  return h * 60 + min;
}

/** 两位补零 */
function pad2(n) {
  return String(Math.trunc(Math.abs(Number(n) || 0))).padStart(2, '0');
}

/** 毫秒时间戳 → 本机时区的 "HH:MM" */
function hhmmOf(ms) {
  const d = new Date(ms);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** 毫秒时间戳 → 本机日历日 "YYYY-MM-DD" */
function localDateOf(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** ISO 字符串 / 毫秒数 / Date → 毫秒；认不出来返回 null（不能变成 0，否则等于"1970 年推过"） */
function toMs(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (v instanceof Date) {
    const t = v.getTime();
    return Number.isNaN(t) ? null : t;
  }
  const t = Date.parse(String(v));
  return Number.isNaN(t) ? null : t;
}

/**
 * 现在这一刻该不该推日报。
 *
 * @param {object} [opts]
 * @param {Date|number} [opts.now]            现在（必须可注入，测试与补跑都靠它）
 * @param {{enabled?:boolean, time?:string, retryGapMin?:number}} [opts.cfg] 设置页里配的三项
 * @param {string|number|null} [opts.lastPushAt] 上次**成功**推送时间
 * @param {string|number|null} [opts.lastFailAt] 上次**失败**时间
 * @returns {{push:boolean, reason:string, dueAt:string|null}} reason 是给人看的一句话
 */
export function shouldPush({ now = new Date(), cfg = {}, lastPushAt = null, lastFailAt = null } = {}) {
  const c = cfg && typeof cfg === 'object' ? cfg : {};
  const nowDate = now instanceof Date ? now : typeof now === 'number' ? new Date(now) : null;
  if (!nowDate || Number.isNaN(nowDate.getTime())) {
    return { push: false, reason: '现在时间不对，判断不了', dueAt: null };
  }

  // enabled 只认真正的"开"：字符串 "false" 是前端手滑，不能当成开
  const enabled = c.enabled === true || c.enabled === 1 || c.enabled === 'true';
  if (!enabled) return { push: false, reason: '没开', dueAt: null };

  const at = parseHHMM(c.time);
  if (at < 0) {
    return { push: false, reason: `推送时间没设好（${c.time ? c.time : '空'}），要写成 22:30 这样`, dueAt: null };
  }
  const h = Math.floor(at / 60);
  const min = at % 60;
  const hhmm = `${pad2(h)}:${pad2(min)}`;

  // 关键：按本机日历日构造「今天这个点」，跨月/夏令时都安全
  const due = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate(), h, min, 0, 0);
  const dueAt = due.toISOString();

  // 还没到点：告诉老板还差多少分钟（往上取整，"还差 1 分钟"不能显示成 0）
  if (nowDate.getTime() < due.getTime()) {
    const leftMin = Math.ceil((due.getTime() - nowDate.getTime()) / 60000);
    return { push: false, reason: `还没到点，还差 ${leftMin} 分钟（${hhmm}）`, dueAt };
  }

  // 今天这个点之后已经成功推过 → 不重复推
  const pushedMs = toMs(lastPushAt);
  if (pushedMs !== null && pushedMs >= due.getTime()) {
    return { push: false, reason: `今天已推过 ${hhmmOf(pushedMs)}`, dueAt };
  }

  // 刚失败过：等够重试间隔再说（失败比成功旧的不算，那是上一轮的残留）
  const failMs = toMs(lastFailAt);
  if (failMs !== null && failMs >= due.getTime() && (pushedMs === null || failMs > pushedMs)) {
    const gapMin = Number.isFinite(Number(c.retryGapMin)) ? Math.max(0, Number(c.retryGapMin)) : 30;
    const leftMs = failMs + gapMin * 60000 - nowDate.getTime();
    if (leftMs > 0) {
      return {
        push: false,
        reason: `刚推失败过（${hhmmOf(failMs)}），等 ${Math.ceil(leftMs / 60000)} 分钟后再试`,
        dueAt,
      };
    }
  }

  return { push: true, reason: `到点了，该推 ${hhmm} 的日报`, dueAt };
}

/** 数字字段转文案：没有就写「—」，绝不出现 undefined */
function count(v) {
  if (v === null || v === undefined || v === '') return '—';
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  return String(Number.isInteger(n) ? n : Math.round(n * 10) / 10);
}

/** 文本太长就截一下（异常堆栈塞进手机通知里没人看） */
function clip(s) {
  const t = String(s === null || s === undefined ? '' : s).replace(/\s+/g, ' ').trim();
  return t.length > MAX_ITEM ? `${t.slice(0, MAX_ITEM - 1)}…` : t;
}

/** 对象兜底：传进来的可能是 null/数组/字符串，一律当空对象用 */
function safeObj(v) {
  return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
}

/** "2026-12-01" → "12-01"；认不出来写「—」 */
function shortDate(v) {
  const s = String(v === null || v === undefined ? '' : v).trim();
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[2]}-${m[3]}` : '—';
}

/**
 * 把统计拼成若干行。problems / exitIps 由外面传进来，好按长度从尾部丢。
 * @param {object} stats
 * @param {string[]} probs  已经过滤成字符串的问题条目
 * @param {object[]} ips    出口体检条目
 * @param {boolean} truncated 是否已经截断（末尾要补标记）
 */
function composeLines(stats, probs, ips, truncated, brand = 'XNOW') {
  const s = safeObj(stats);
  const accounts = safeObj(s.accounts);
  const publish = safeObj(s.publish);
  const warmup = safeObj(s.warmup);
  const collect = safeObj(s.collect);

  const lines = [];
  lines.push(`📊 ${brand} 日报 ${shortDate(s.date)}`);
  lines.push(`账号 ${count(accounts.total)} 个（在跑 ${count(accounts.active)} / 休息 ${count(accounts.rest)}）`);
  lines.push(`发布 成功 ${count(publish.ok)} 失败 ${count(publish.fail)} 跳过 ${count(publish.skipped)}`);

  // 采集的「失败」有才写，0 的时候不占地方（老板只关心出了多少活）
  const collectFail = Number(collect.fail);
  const collectPart = Number.isFinite(collectFail) && collectFail > 0
    ? `采集 成功 ${count(collect.ok)} 失败 ${count(collectFail)} 新增 ${count(collect.newItems)} 条`
    : `采集 成功 ${count(collect.ok)} 新增 ${count(collect.newItems)} 条`;
  lines.push(`养号 成功 ${count(warmup.ok)} 失败 ${count(warmup.fail)} ｜ ${collectPart}`);

  // 最活跃账号：最多 5 条，第一条带图标，后面的缩进对齐
  const tops = (Array.isArray(s.topAccounts) ? s.topAccounts : [])
    .filter((a) => a && typeof a === 'object')
    .slice(0, 5);
  tops.forEach((a, i) => {
    const name = clip(a.name || '—');
    const note = a.note ? `（${clip(a.note)}）` : '';
    const body = `${name} 发了 ${count(a.published)} 条${note}`;
    lines.push(i === 0 ? `🏆 最活跃：${body}` : `${INDENT}${body}`);
  });

  // 异常：没有就报个平安，让老板知道"看过了、没事"
  if (probs.length) {
    probs.forEach((p, i) => {
      lines.push(i === 0 ? `⚠️ 问题：${p}` : `${INDENT}${p}`);
    });
  } else {
    lines.push('✅ 今天没有异常');
  }

  // 出口体检：只有配了才出现
  ips.forEach((raw, i) => {
    const ip = safeObj(raw);
    const parts = [ip.env, ip.ip].map((v) => clip(v === null || v === undefined ? '' : v)).filter(Boolean);
    const country = String(ip.country === null || ip.country === undefined ? '' : ip.country).trim();
    const body = `${parts.length ? parts.join(' ') : '—'}${country ? `（${clip(country)}）` : ''}`;
    lines.push(i === 0 ? `🌍 出口：${body}` : `${INDENT}${body}`);
  });

  if (truncated) lines.push(TRUNC_MARK);
  return lines.join('\n');
}

/**
 * 统计数据 → Telegram 用的纯文本（不用 Markdown：少一个 `*` 就整条发不出去）。
 *
 * 例：
 * ```
 * 📊 XNOW 日报 12-01
 * 账号 12 个（在跑 8 / 休息 4）
 * 发布 成功 6 失败 1 跳过 2
 * 养号 成功 5 失败 0 ｜ 采集 成功 3 新增 27 条
 * 🏆 最活跃：TK01 发了 3 条
 * ⚠️ 问题：TK03 登录失效
 * ```
 * 数据缺了写「—」；总长超 3500 从 problems / exitIps 尾部截断并标「…已截断」。
 *
 * @param {object} [stats]
 * @returns {string}
 */
export function renderReportText(stats = {}, brand = 'XNOW') {
  const s = safeObj(stats);
  const probs = (Array.isArray(s.problems) ? s.problems : [])
    .slice(0, 5)
    .map((p) => (p && typeof p === 'object' ? clip(p.text || p.message || p.reason || '') : clip(p)))
    .filter((p) => p);
  const ips = (Array.isArray(s.exitIps) ? s.exitIps : [])
    .filter((x) => x && typeof x === 'object')
    .slice(0, 10);

  // 超长了就从尾部一条条丢：先丢出口体检（它是背景信息），再丢异常条目
  let p = probs;
  let e = ips;
  for (;;) {
    const truncated = p.length < probs.length || e.length < ips.length;
    const text = composeLines(s, p, e, truncated, brand);
    if (text.length <= MAX_TEXT) return text;
    if (e.length) {
      e = e.slice(0, -1);
      continue;
    }
    if (p.length) {
      p = p.slice(0, -1);
      continue;
    }
    // 兜底：连骨架都超了（异常字段被塞了巨型字符串），硬切
    return `${text.slice(0, MAX_TEXT - TRUNC_MARK.length)}${TRUNC_MARK}`;
  }
}

/**
 * 推送目标：cfg 里可能配多个群/人，逗号（中英文都认）、分号、空格分隔。
 * 返回去重后的数组，顺序按配置里的顺序。
 *
 * @param {{chatIds?:string|string[], chatId?:string, chat_ids?:string}} [cfg]
 * @returns {string[]}
 */
export function resolveTargets(cfg = {}) {
  const c = cfg && typeof cfg === 'object' ? cfg : {};
  const raw = [];
  const push = (v) => {
    if (v === null || v === undefined || v === '') return;
    if (Array.isArray(v)) {
      v.forEach(push);
      return;
    }
    raw.push(String(v));
  };
  push(c.chatIds);
  push(c.chat_ids);
  push(c.chatId);

  const out = [];
  const seen = new Set();
  for (const chunk of raw) {
    for (const piece of chunk.split(/[,，;；\s]+/)) {
      const id = piece.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

/**
 * 防重复推送的状态文件内容（**文件名和内容由这里定，写盘是主进程的事**）。
 *
 * 为什么单独存一份：`config/user.json` 是用户手改的文件，程序每分钟往里面写时间戳
 * 会跟用户改配置打架；这份是纯运行时状态，坏了删掉最多多发一条日报。
 *
 * @param {object|null} [prev]  上一次的内容（读不到就传 null）
 * @param {object} [patch]
 * @param {boolean} [patch.ok]        true=刚推成功，false=刚推失败
 * @param {number|string} [patch.at]  这次发生的时刻（毫秒或 ISO；不给就沿用 prev）
 * @param {string} [patch.lastDate]   这次推的是哪一天（不给就按 at 的本机日历日算）
 * @returns {{rel:string, obj:{lastPushAt:number|null, lastFailAt:number|null, lastDate:string|null, failCount:number}}}
 */
export function pushStateFile(prev = null, patch = {}) {
  const p = safeObj(prev);
  const q = safeObj(patch);
  const prevFail = Number(p.failCount);

  const obj = {
    lastPushAt: toMs(p.lastPushAt),
    lastFailAt: toMs(p.lastFailAt),
    lastDate: typeof p.lastDate === 'string' && p.lastDate ? p.lastDate : null,
    failCount: Number.isFinite(prevFail) ? Math.max(0, Math.trunc(prevFail)) : 0,
  };

  const at = toMs(q.at);

  if (q.ok === true) {
    // 成功：记时刻、清失败痕迹（否则下次会被"刚失败过"挡住）
    if (at !== null) obj.lastPushAt = at;
    obj.lastFailAt = null;
    obj.failCount = 0;
    obj.lastDate = typeof q.lastDate === 'string' && q.lastDate
      ? q.lastDate
      : (obj.lastPushAt === null ? obj.lastDate : localDateOf(obj.lastPushAt));
  } else if (q.ok === false) {
    // 失败：只记失败，不动上次成功时间（不然会以为今天没推过，反复重推）
    if (at !== null) obj.lastFailAt = at;
    obj.failCount += 1;
  }

  // 不带 ok 的调用就是在改单个字段（比如用户改了设置想重置今天）
  if (q.ok === undefined) {
    if (q.lastPushAt !== undefined) obj.lastPushAt = toMs(q.lastPushAt);
    if (q.lastFailAt !== undefined) obj.lastFailAt = toMs(q.lastFailAt);
    if (q.lastDate !== undefined) obj.lastDate = typeof q.lastDate === 'string' && q.lastDate ? q.lastDate : null;
    if (q.failCount !== undefined) {
      const n = Number(q.failCount);
      obj.failCount = Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : 0;
    }
  }

  return { rel: 'data/daily-report-push.json', obj };
}
