/**
 * `output/` 保留策略（纯函数，单测在 tests/unit/output-retention.test.js）
 *
 * 用户口径（2026-10-19）：**保留 15 天**，超出只清「中间件 + 调试产物」，
 * `video.mp4` / `封面.png` / 文案 / `.published` / 各种 JSON 证据**一律保留**（它们是交付物/凭证）。
 *
 * 只清这两类（2026-10-19 实测 22 个 15 天前的目录里：expanded_debug.html 221 个 51.9 MB、
 * `_video/` 84.1 MB）：
 *   ① `<会话>/expanded_debug.html`   —— 每次发布都写一份，纯调试用
 *   ② `<会话>/_video/**`             —— 配音/分镜/切片等中间件
 * 明确**不碰**：video.mp4、封面.png、scene_*.png、文案.txt/描述.txt、.published、
 * browser-trace.json、cost.json、publish.log、page-events.log、eye-*.png 等证据。
 */

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** 15 天前那天的日期串（本地日期口径，和日志一致） */
export function cutoffDate({ today, days = 15 }) {
  if (!DATE_RE.test(String(today || ''))) return '';
  if (!Number.isFinite(days) || days <= 0) return '';   // 0/负数 = 不清理
  const t = new Date(`${today}T00:00:00Z`);
  if (Number.isNaN(t.getTime())) return '';
  return new Date(t.getTime() - days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

/**
 * @param {string[]} names output 下的目录名
 * @param {{today:string, days?:number}} opts
 * @returns {string[]} 需要清理的日期目录名（早于 cutoff）
 */
export function pickOldDateDirs(names, { today, days = 15 } = {}) {
  const cut = cutoffDate({ today, days });
  if (!cut) return [];
  return (Array.isArray(names) ? names : [])
    .filter((n) => DATE_RE.test(String(n || '')) && String(n) < cut);
}

/**
 * 这条路径该不该删（相对会话目录，统一用 / 分隔）。
 * 只认中间件和调试产物；其它一律 false（保守，宁可不删）。
 */
export function isCleanable(relPath) {
  const p = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!p) return false;
  const parts = p.split('/');
  if (parts.includes('_video')) return true;                       // _video 目录连同内容
  if (p === 'expanded_debug.html' || p.endsWith('/expanded_debug.html')) return true;
  return false;
}

/**
 * 交付物（video.mp4 / 封面.png）的**长期**保留策略（2026-11-15 审计 P1-7）。
 *
 * 背景：`output` 30 天已经 4.71 GB，而 `video.mp4`/`封面.png` 按上面的规则"永不删"
 * → 磁盘只增不减，一年就是 50+ GB。
 *
 * 但交付物也不能随便删：它可能是**唯一成片**。所以只删同时满足三条的：
 *   ① 目录早于 `days` 天（默认 45 天，比调试产物的 15 天宽松得多）；
 *   ② 这条内容**至少在某一个平台发过**（有 `.published` / `.published-*.json` 标记）；
 *   ③ 只删 `video.mp4` 和 `封面.png`，文案/描述/标记/证据全留。
 * 没发过的内容永远不删（可能还要发）—— 宁可占磁盘。
 */

/** 交付物默认保留天数（可用 `XNOWPOST_KEEP_DELIVERABLE_DAYS` 覆盖） */
export const DELIVERABLE_KEEP_DAYS = 45;

/** 这两个文件是"体积大头"，且有发布标记时属于可重建/已交付 */
export const DELIVERABLE_FILES = ['video.mp4', '封面.png'];

/**
 * @param {{date:string, hasPublished:boolean, files:string[]}[]} sessions
 * @param {{today:string, days?:number}} opts
 * @returns {{date:string, files:string[]}[]} 每个会话要删的文件名（不含路径）
 */
export function pickDeletableDeliverables(sessions, { today, days = DELIVERABLE_KEEP_DAYS } = {}) {
  const cut = cutoffDate({ today, days });
  if (!cut) return [];
  const out = [];
  for (const s of (Array.isArray(sessions) ? sessions : [])) {
    const date = String((s && s.date) || '');
    if (!DATE_RE.test(date) || date >= cut) continue;
    if (!s || s.hasPublished !== true) continue;   // 没发过：绝不删
    const files = (Array.isArray(s.files) ? s.files : []).filter((f) => DELIVERABLE_FILES.includes(f));
    if (files.length) out.push({ date, files });
  }
  return out;
}

/* ────────────────────────────────────────────────────────────────
 * 「发布完了直接清除」（2026-11-29 老板口径）
 *
 * 原话：「发布完了，直接清除」。所以不再按 45 天一刀切，而是**按发布状态分三档**：
 *
 *   `confirmed`      确认发成功（标记里 `confirmed: true`）→ 留 `PUBLISHED_GRACE_DAYS` 天（默认 3）
 *   `unconfirmed`    点了发布但没确认（`confirmed: false`）→ 留 45 天
 *                    ⚠️ 这种**不能马上删**：它可能压根没发出去，删了就不知道该不该重发
 *   `never`          从没发布过 → 留 60 天（可能还要发），之后删成片
 *
 * 只删 `video.mp4` 和 `封面.png` 两个大文件；文案/描述/`.published` 标记/
 * cost.json / publish.log 等证据一个都不动（它们是几百字节到几 KB，删了毫无收益，
 * 但一旦删掉就再也说不清"这条发没发过"）。
 *
 * 实测口径（2026-11-29 现网 505 个标记）：477 个 confirmed（成片 4672 MB）、
 * 28 个 unconfirmed（244 MB）、120 个从没发过（1020 MB）。
 * ──────────────────────────────────────────────────────────────── */

/** 确认发布后保留几天成片（0 = 当天就能删；改这个值前先想清楚，删了不可恢复）
 *  2026-12-06 老板：虚拟机空间有限，「所有生成过的视频发布完都自动清除」
 *  → 0 = 确认发布（confirmed:true）后当天就删成片和调试产物。
 *  注意：只有真正确认发布的才删；unconfirmed 留 45 天、never 留 60 天，
 *  今天 09:00 那批「点了发布但没确认」的 10 条就不会被误删。 */
export const PUBLISHED_GRACE_DAYS = 0;
/** 点了发布但未确认的成片留多久 */
export const UNCONFIRMED_KEEP_DAYS = 45;
/** 从没发布过的成片留多久 */
export const NEVER_PUBLISHED_KEEP_DAYS = 60;

/**
 * 按发布状态清理时，各档删什么（2026-11-29 老板口径：已发布「都清除」）。
 *
 *  `confirmed`（确认发成功，超 graceDays）→ 除 `SESSION_KEEP_FILES` 白名单外**全部删掉**：
 *     video.mp4、封面.png、eye-*.png（发布时的 3 张截图）、expanded_debug.html、
 *     browser-trace.json、page-events.log、publish.log、scene_*.png、`_video/` …
 *     实测每条会话这些加起来 10~14 MB，留着没有任何日常用途。
 *  `unconfirmed` / `never` → 只删 `video.mp4`（这种还可能重发，证据要留全）。
 *
 * 白名单里的东西都是 KB 级，作用只有一个：**证明这条发过、发的是什么**。
 * 删了它们就再也说不清账，而省下的空间接近于零 —— 所以永远不删。
 */
export const SESSION_KEEP_FILES = ['.published', '文案.txt', '描述.txt', 'cost.json'];

/** 白名单判定（`.published-instagram.json` 这类平台标记也算） */
export function isSessionKeeper(name) {
  const n = String(name || '');
  if (!n) return false;
  if (n.startsWith('.published')) return true;
  return SESSION_KEEP_FILES.includes(n);
}

/** 非确认发布档只删视频 */
export const HEAVY_VIDEO_FILES = ['video.mp4'];

/**
 * @param {{date:string, dir?:string, publishState:'confirmed'|'unconfirmed'|'never', files:string[]}[]} sessions
 * @param {{today:string, graceDays?:number, unconfirmedDays?:number, neverPublishedDays?:number}} opts
 * @returns {{date:string, dir:string, files:string[], reason:string}[]}
 */
export function pickByPublishState(sessions, opts = {}) {
  const {
    today,
    graceDays = PUBLISHED_GRACE_DAYS,
    unconfirmedDays = UNCONFIRMED_KEEP_DAYS,
    neverPublishedDays = NEVER_PUBLISHED_KEEP_DAYS,
  } = opts;
  if (!DATE_RE.test(String(today || ''))) return [];
  const cuts = {
    // graceDays=0 → 当天也删，用 today 当"截止日"并把比较改成 <=
    confirmed: Number(graceDays) <= 0 ? today : cutoffDate({ today, days: graceDays }),
    unconfirmed: cutoffDate({ today, days: unconfirmedDays }),
    never: cutoffDate({ today, days: neverPublishedDays }),
  };
  const out = [];
  for (const s of (Array.isArray(sessions) ? sessions : [])) {
    const date = String((s && s.date) || '');
    if (!DATE_RE.test(date)) continue;
    const state = s && s.publishState;
    const key = state === 'confirmed' ? 'confirmed' : state === 'unconfirmed' ? 'unconfirmed' : 'never';
    const cut = cuts[key];
    if (!cut) continue;
    // 到期判定：正常是「早于截止日」；graceDays=0 时当天也要删 → 用 <=
    const expired = key === 'confirmed' && Number(graceDays) <= 0 ? date <= cut : date < cut;
    if (!expired) continue;
    const all = (Array.isArray(s && s.files) ? s.files : []);
    // 确认发布：白名单外全清；其余两档：只删视频（还要重发，证据留全）
    const files = key === 'confirmed'
      ? all.filter((f) => !isSessionKeeper(f))
      : all.filter((f) => HEAVY_VIDEO_FILES.includes(f));
    if (files.length) out.push({ date, dir: s.dir || '', files, reason: key });
  }
  return out;
}
