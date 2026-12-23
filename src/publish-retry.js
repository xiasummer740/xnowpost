/**
 * 发布失败的「补偿判定」——这一轮要不要自动补发一次。
 *
 * ── 为什么单独一个文件 ────────────────────────────────────────────────
 * `src/scheduler.js` 的 publish 分支里，这个判断有 5 个出口（成功 / 停止 / 超时 /
 * 账本判"不补发" / 账本判"补发"），每个出口都要写清"为什么这么判"。
 * 全塞进分支里会把那段本来就在解释「发布为什么不重试」的大注释再翻一倍。
 * 这里的输入只有「账本 + 本轮时间窗 + 目标环境」，是纯函数，能单测。
 *
 * ── 判定规则（老板 2026-12-14 口径）──────────────────────────────────
 * 背景：失败不自动重试是对的（发布不可逆，点 Post 收不回来），
 *       但每轮都留人工尾巴（TK10 那轮就是）也不行 ——
 *       「环境坏了 / 选错号」这种**一条都没发出去**的失败，应该能自动补一次。
 *       硬约束：**只补发「确定没发出去」的内容，一条都不能重复发**。
 *
 *   本轮时间窗内账本 **0 行**                        → 允许补发 1 次
 *   本轮有 `confirmed === true`（确认发成功）         → 不补发
 *   本轮有 `confirmed === false`（点了 Post 未确认）   → 不补发
 *   本轮有 `confirmed === null`（老记录/字段缺失）     → 不补发
 *
 * 为什么 `confirmed === false` 也算「发过了」（这条最容易被后人改错）：
 *   `tiktok.js` 的 `markPublishedNow()` 是在 **btn.click() 之后**立刻写账本的
 *   （src/publisher/tiktok.js:436-456）。`confirmed:false` 的含义是
 *   「Post 已经点出去了，只是没等到确认公开」——这时候重发 = 同一批内容发第二遍，
 *   正是老板最怕的事。所以「不重复发」优先于「自动补一次」：宁可留人工尾巴。
 *
 * 为什么 `confirmed === null` 也不补：
 *   null = 老版本写的行，或者写的时候字段白名单还没加 `confirmed`
 *   （白名单见 src/publish-history.js:148-166），说不清到底发没发。
 *   发布场景下「说不清」一律按「发过了」算。
 *
 * ── 二次确认 ─────────────────────────────────────────────────────────
 * 判定到真正重试之间隔着一次子进程启动，中间可能有别的轮次/手动发布往账本里写
 * （账号页也能触发发布）。所以重试前再读一次账本：只要多出一行就放弃补发。
 * 见 `recheckBeforeRetry()`。
 */
import { readLedger } from './publish-history.js';

/** 补发上限：**只补一次**。改这个数字之前先想清楚「整批重复发」的后果 */
export const PUBLISH_RETRY_MAX = 1;

/**
 * 一条账本记录算不算「已经发出去过」的证据。
 * 三态口径与 `publish-history.js` 写账本的白名单一致（true / false / null）。
 * `ok === true` 是给将来/别处的写入方留的兼容：认成功就按成功算。
 *
 * @returns {'confirmed'|'clicked'|'unknown'}
 *   confirmed = 确认发出去了；clicked = 点了按钮但没确认；unknown = 说不清
 */
function evidenceOf(rec) {
  if (!rec || typeof rec !== 'object') return 'unknown';
  if (rec.ok === true || rec.confirmed === true) return 'confirmed';
  if (rec.confirmed === false) return 'clicked';
  return 'unknown';
}

/**
 * 拍一张账本快照。
 *
 * 为什么存「行数」而不只存时间：账本的 `at` 有两种来源，`confirmed:true` 那行写的是
 * **点击时间**（`prev.publishedAt || clickedAt`，src/publisher/tiktok.js:487），
 * 可能比本轮开始时间还早。只按时间切窗口会漏判 → 误以为没发过 → 重复发布。
 * 账本只追加不修改，所以「行数」是最可靠的口径；时间窗当兜底（防账本被还原/轮转）。
 *
 * @param {string} dataDir 数据目录（账本 = <数据目录>/data/publish-ledger.jsonl）
 * @returns {{rows:object[], count:number, lastAt:string}}
 */
export function ledgerSnapshot(dataDir) {
  const rows = readLedger(dataDir);
  return {
    rows,
    count: rows.length,
    lastAt: rows.length ? String(rows[rows.length - 1].at || '') : '',
  };
}

/** 这条记录是不是落在本轮窗口里（行位置 或 时间 任一命中即算 —— 保守优先） */
function inWindow(row, index, sinceMs, fromCount) {
  if (index >= fromCount) return true;   // 快照之后追加的行，一定是本轮的
  const t = new Date(String((row && row.at) || '')).getTime();
  return Number.isFinite(t) && t >= sinceMs;
}

/**
 * 判定「这一轮失败了，能不能自动补发一次」。
 *
 * @param {string} dataDir 数据目录
 * @param {object} opts
 * @param {number} opts.sinceMs   本轮开始时间（ms）。账本 `at` 是 ISO 串，这里转 ms 比较
 * @param {number} opts.fromCount 本轮开始前的账本行数（`ledgerSnapshot().count`）—— 主口径
 * @param {string} opts.env       目标环境（只用来把日志说清楚，不参与「能不能补」）
 * @param {string} opts.platform  目标平台（同上）
 * @returns {{retry:boolean, summary:string, total:number, confirmed:number,
 *            clicked:number, unknown:number, envRows:number, count:number, lastAt:string}}
 *   `retry === true` 当且仅当本轮窗口内**一行记录都没有**（= 确定什么都没发出去）
 *   `count` 是本次读到的行数，重试前的二次确认要拿它当基准
 */
export function judgePublishFailure(dataDir, { sinceMs = 0, fromCount = 0, env = '', platform = '' } = {}) {
  const snap = ledgerSnapshot(dataDir);
  const since = Number(sinceMs) || 0;
  const base = Number(fromCount) || 0;
  const wantEnv = String(env || '').trim().toUpperCase();

  const tally = { total: 0, confirmed: 0, clicked: 0, unknown: 0, envRows: 0 };
  snap.rows.forEach((row, i) => {
    if (!inWindow(row, i, since, base)) return;
    tally.total += 1;
    tally[evidenceOf(row)] += 1;
    if (wantEnv && String((row && row.env) || '').trim().toUpperCase() === wantEnv) tally.envRows += 1;
  });

  const retry = tally.total === 0;
  return {
    retry,
    ...tally,
    count: snap.count,
    lastAt: snap.lastAt,
    summary: describeVerdict({ ...tally, retry, env: wantEnv, platform: String(platform || '').toLowerCase() }),
  };
}

/** 把判定结果说成一句人话（写调度日志 / 告警用） */
function describeVerdict({ retry, total, confirmed, clicked, unknown, env, platform }) {
  const who = [platform, env].filter(Boolean).join(' ');
  if (retry) {
    return `本轮账本 0 条记录${who ? `（${who}）` : ''} —— 一条都没发出去（典型是环境坏了/选错号，不是内容问题）`;
  }
  const parts = [];
  if (confirmed) parts.push(`成功发出 ${confirmed} 条`);
  if (clicked) parts.push(`${clicked} 条点了 Post 但没确认公开`);
  if (unknown) parts.push(`${unknown} 条确认状态不明`);
  return `本轮账本 ${total} 条${who ? `（${who}）` : ''}：${parts.join('、') || '状态不明'}`;
}

/**
 * 补发前的二次确认：判定到真正重试之间，账本有没有多出新的行。
 *
 * 为什么必须有这一步：两次读账本之间隔着一次子进程启动（几秒到几十秒），
 * 这期间主进程的账号页、别的闹钟都可能刚发布成功。既然本轮的判定是
 * 「一条都没发出去才补」，那就必须保证**补的那一刻**依然成立。
 *
 * @param {string} dataDir 数据目录
 * @param {object} opts
 * @param {number} opts.fromCount 判定时读到的行数（`judgePublishFailure().count`）
 * @returns {{safe:boolean, added:number, count:number, reason:string}}
 */
export function recheckBeforeRetry(dataDir, { fromCount = 0 } = {}) {
  const snap = ledgerSnapshot(dataDir);
  const added = snap.count - (Number(fromCount) || 0);
  if (added > 0) {
    return { safe: false, added, count: snap.count, reason: `账本在判定后又多出 ${added} 行（别的轮次/手动发布刚发过）` };
  }
  return { safe: true, added: 0, count: snap.count, reason: '' };
}
