/**
 * SK5 节点的到期时间（2026-11-28 用户口径）：
 *   「可以设置到期时间，不然过期没续费我都不知道」
 *
 * 卖家用的是按天/按月续费的账号，过期那天节点不会报错，只会连不上 ——
 * 那时环境还在跑发布，失败原因看起来像"代理宕了"，很难联想到是没续费。
 * 所以清单里每条可以写一个到期日，界面按剩余天数分成四档。
 *
 * 口径（别自行放宽）：
 *   - 到期日只到「天」，不带时分 —— 卖家说的"12 号到期"就是一整天。
 *   - 用**本地日历日**做差，不用毫秒差（否则 23:50 到 00:10 会被算成"同一小时"）。
 *   - 今天到期算 0 天，显示「今天到期」，归入最紧急一档（当天就得续）。
 *   - 未设置 = null，不算过期，界面显示「未设置」而不是"永久有效"（不能替用户猜）。
 *
 * 纯函数，单测 tests/unit/proxy-expiry.test.js。
 */

/** 剩余多少天起进入「快到期」档（含当天） */
export const EXPIRY_SOON_DAYS = 7;

/**
 * 任意输入 → `YYYY-MM-DD`（本地日期）或空串。
 * 接受：`2026-12-10`、`2026/12/10`、`2026.12.10`、`20261210`、`Date`、时间戳。
 * 认不出来的**一律返回空串**（不猜，猜错等于替用户改了到期日）。
 */
export function normalizeExpiry(value) {
  if (value === null || value === undefined || value === '') return '';
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? localDate(value) : '';

  const s = String(value).trim();
  if (!s) return '';

  // 纯数字 8 位：20261210
  const compact = s.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (compact) return buildDate(Number(compact[1]), Number(compact[2]), Number(compact[3]));

  // 带分隔符：2026-12-10 / 2026/12/10 / 2026.12.10（也接受尾部带时间的写法，只取日期）
  const m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s].*)?$/);
  if (m) return buildDate(Number(m[1]), Number(m[2]), Number(m[3]));

  // 兜底：能被 Date 解析的就用本地日期（ISO 串等）
  const d = new Date(s);
  return Number.isFinite(d.getTime()) ? localDate(d) : '';
}

/** 月/日越界就返回空串（2 月 30 日、13 月这类不能静默变成别的日期） */
function buildDate(y, mo, d) {
  if (!(y >= 1970 && y <= 2999)) return '';
  if (!(mo >= 1 && mo <= 12)) return '';
  if (!(d >= 1 && d <= 31)) return '';
  const dt = new Date(y, mo - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return '';
  return localDate(dt);
}

/** Date → 本地日期 `YYYY-MM-DD`（不能用 toISOString：那是 UTC，会差一天） */
export function localDate(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** `YYYY-MM-DD` → 当天 00:00 的本地时间戳（认不出返回 NaN） */
function dayStart(dateStr) {
  const m = String(dateStr || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return NaN;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
}

/**
 * 距到期还有几天（按本地日历日）。
 * 今天到期 = 0；已过期 = 负数；未设置 = null。
 */
export function daysLeft(expiresAt, now = new Date()) {
  const iso = normalizeExpiry(expiresAt);
  if (!iso) return null;
  const target = dayStart(iso);
  const today = dayStart(localDate(now instanceof Date ? now : new Date(now)));
  if (!Number.isFinite(target) || !Number.isFinite(today)) return null;
  return Math.round((target - today) / 86400000);
}

/**
 * 界面用的一档结论。
 * @returns {{state:'none'|'ok'|'soon'|'expired', days:number|null, text:string, date:string}}
 *   none    未设置到期日
 *   ok      还剩 8 天以上
 *   soon    剩 1–7 天
 *   expired 今天到期或已过期（当天必须续费）
 */
export function expiryState(expiresAt, now = new Date()) {
  const iso = normalizeExpiry(expiresAt);
  const days = daysLeft(iso, now);
  if (days === null) return { state: 'none', days: null, text: '未设置', date: '' };
  if (days < 0) return { state: 'expired', days, text: `已过期 ${-days} 天`, date: iso };
  if (days === 0) return { state: 'expired', days, text: '今天到期', date: iso };
  if (days <= EXPIRY_SOON_DAYS) return { state: 'soon', days, text: `剩 ${days} 天`, date: iso };
  return { state: 'ok', days, text: `剩 ${days} 天`, date: iso };
}

/**
 * 整份清单的汇总（界面顶部提醒用）。
 * @returns {{expired:Array, soon:Array, unset:number, total:number}}
 */
export function summarizeExpiry(nodes, now = new Date()) {
  const list = Array.isArray(nodes) ? nodes : [];
  const expired = [];
  const soon = [];
  let unset = 0;
  for (const n of list) {
    const st = expiryState(n?.expiresAt, now);
    if (st.state === 'expired') expired.push({ node: n, ...st });
    else if (st.state === 'soon') soon.push({ node: n, ...st });
    else if (st.state === 'none') unset += 1;
  }
  return { expired, soon, unset, total: list.length };
}

export default { EXPIRY_SOON_DAYS, normalizeExpiry, localDate, daysLeft, expiryState, summarizeExpiry };
