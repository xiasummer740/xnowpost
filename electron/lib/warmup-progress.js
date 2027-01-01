/**
 * 养号任务「现在养到第几个号、还剩多久」（2027-01-01 加）。
 *
 * 老板的原话：「看不到当前执行哪个账号」。养号的逐号进度只写在调度日志里
 * （`🏃 TK01 开始养号（9 分钟…）`、`▶️ 第 21 条 …（还剩约 2 分钟）`），
 * 而首页运行卡只认批量行（`批量 · 账号 05（5/11）`）—— 养号永远不显示。
 *
 * 这里从调度日志尾部解析出：当前账号 / 第几个号 / 一共几个号 / 已经跑完几个 /
 * 进度百分比 / 当前号还剩多少 / 整轮预计几点结束。纯函数，不读文件、不看时钟以外的状态。
 *
 * 支持的三种日志形态（字段位置见各处脚本）：
 *   TikTok  scripts/tk-warmup.mjs: `账号 56 个（串行，同一时刻只开一个环境）：TK01 → …` + `🏃 TK01 开始养号（9 分钟，…）`
 *   YouTube scripts/yt-warmup.mjs: 同上（`🏃 YT01 开始养号（8 分钟，…）`）
 *   Instagram scripts/ins-warmup.mjs: `Instagram 养号：2 个号` + `──── INS04 @xx 养号 8 分钟（预算…）`
 *
 * @param {string[]} lines 调度日志行（带 `[YYYY-MM-DD HH:MM:SS]` 前缀）
 * @param {number} [now] 现在（毫秒），默认 Date.now()
 * @returns {null|{account:string,index:number,total:number,doneCount:number,percent:number,
 *   plannedSec:number,elapsedSec:number,curElapsedSec:number,curFinished:boolean,
 *   perAccountSec:number,etaSec:number,etaText:string,stopped:boolean,label:string}}
 */
export function parseWarmupProgress(lines, now = Date.now()) {
  // ⚠️ 是 U+26A0 + U+FE0F：变体选择符不是空白，不清掉会把后面的账号吃进捕获组
  const all = (Array.isArray(lines) ? lines : []).map((l) => String(l == null ? '' : l).replace(/\uFE0F/g, ''));
  if (!all.length) return null;

  // 只认最后一轮：上一条 `🚀 … 任务开始` 之前都是上一轮（或别的任务）的残留
  let startIdx = -1;
  for (let i = all.length - 1; i >= 0; i--) {
    if (START_RE.test(all[i])) { startIdx = i; break; }
  }
  if (startIdx < 0) return null;
  const body = all.slice(startIdx);
  const label = (all[startIdx].match(START_RE) || [])[1] || '';

  // 不是养号（批量/发布没有这几行）→ 交给批量解析
  if (!body.some((l) => SERIAL_RE.test(l) || QUEUE_RE.test(l) || INS_TOTAL_RE.test(l))) return null;

  const total = firstNumber(body, SERIAL_RE) || firstNumber(body, QUEUE_RE) || firstNumber(body, INS_TOTAL_RE);
  const list = accountList(body);

  // 逐行扫一遍：谁开始了、谁结束了
  let curAccount = '';
  let curStartLine = '';
  let curPlannedMin = 0;
  let started = 0;
  let stopped = false;
  const finished = new Set();
  for (const line of body) {
    if (STOPPED_RE.test(line)) stopped = true;
    const s = line.match(CUR_START_RE) || line.match(CUR_START_INS_RE);
    if (s) {
      curAccount = normAccount(s[1]);
      curStartLine = line;
      curPlannedMin = Number(s[2]) || 0;
      started += 1;
    }
    const e = line.match(END_OK_RE) || line.match(END_FAIL_RE);
    if (e) finished.add(normAccount(e[1]));
  }
  if (!curAccount) return null;

  const totalN = Math.max(1, Number(total) || list.length || started || 1);
  const idxInList = list.indexOf(curAccount);
  const index = Math.min(
    totalN,
    Math.max(1, idxInList >= 0 ? idxInList + 1 : finished.has(curAccount) ? finished.size : finished.size + 1),
  );
  const doneCount = Math.min(index, finished.size);
  const curFinished = finished.has(curAccount);

  // 当前号还剩多久：脚本自己报的「还剩约 N 分钟」最准；没有就按计划时长减已用
  const curStartMs = tsOf(curStartLine);
  const curElapsedSec = curStartMs ? Math.max(0, Math.round((now - curStartMs) / 1000)) : 0;
  const plannedSec = Math.max(0, curPlannedMin * 60);
  const leftMin = lastNumber(body, REMAIN_RE);
  const curRemainSec = curFinished
    ? 0
    : (leftMin != null ? Math.max(0, leftMin) * 60 : Math.max(0, plannedSec - curElapsedSec));

  // 后面每个号估多久：`每号随机 8~15 分钟` 取中值 + `节奏：号之间歇 45~120 秒` 取中值
  const rand = lastRange(body, RANDOM_RE);
  const perAccountSec = Math.round(((rand ? (rand[0] + rand[1]) / 2 : curPlannedMin || 10) * 60));
  const gapRange = lastRange(body, GAP_RE);
  const gapSec = Math.round(gapRange ? (gapRange[0] + gapRange[1]) / 2 : 60);

  const inCur = curFinished ? 1 : (plannedSec > 0 ? Math.min(1, curElapsedSec / plannedSec) : 0);
  const percent = Math.max(0, Math.min(100, Math.round(((index - 1 + inCur) / totalN) * 100)));

  const etaSec = Math.round(curRemainSec + Math.max(0, totalN - index) * (perAccountSec + gapSec));
  const startMs = tsOf(body[0]);
  const startedAt = (String(body[0] || '').match(TS_RE) || [])[1] || '';
  // 最后一行的时间：日志停更说明这一轮其实已经死了/被杀了，界面不该继续显示「正在养」
  let lastAtMs = 0;
  for (let i = body.length - 1; i >= 0; i--) {
    const t = tsOf(body[i]);
    if (t) { lastAtMs = t; break; }
  }
  return {
    account: curAccount,
    label: String(label).trim(),
    index,
    total: totalN,
    doneCount,
    percent,
    plannedSec,
    elapsedSec: startMs ? Math.max(0, Math.round((now - startMs) / 1000)) : 0,
    curElapsedSec,
    curFinished,
    perAccountSec,
    etaSec,
    etaText: etaText(etaSec, now),
    stopped,
    startedAt,
    lastAtMs,
  };
}

const START_RE = /🚀\s*(.+?)\s*任务开始/;
// `账号 56 个（串行，同一时刻只开一个环境）：TK01 → …`
const SERIAL_RE = /账号\s*(\d+)\s*个（串行/;
// `👥 养号排队 56 个号：TK01 → …`
const QUEUE_RE = /养号排队\s*(\d+)\s*个号：/;
// `Instagram 养号：2 个号`
const INS_TOTAL_RE = /Instagram 养号：(\d+)\s*个号/;
const CUR_START_RE = /🏃\s*([A-Za-z0-9_.\-]+)\s*开始养号（(\d+)\s*分钟/;
const CUR_START_INS_RE = /────\s*([A-Za-z0-9_.\-]+)(?:\s+@\S+)?\s*养号\s*(\d+)\s*分钟/;
// `✅ TK01 看了 173 条（真播 170 条，共 2531 秒）· 赞2 藏1`
const END_OK_RE = /[✅⚠]\s*([A-Za-z0-9_.\-]+)\s*看了\s*\d+\s*条/;
// `❌ TK05 养号失败：…`
const END_FAIL_RE = /❌\s*([A-Za-z0-9_.\-]+)\s*养号失败/;
const REMAIN_RE = /还剩约\s*(\d+)\s*分钟/;
const RANDOM_RE = /每号随机\s*(\d+)\s*[~～]\s*(\d+)\s*分钟/;
const GAP_RE = /之间歇\s*(\d+)\s*[~～]\s*(\d+)\s*秒/;
const TS_RE = /^\[(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2})\]/;
/**
 * 只认「真停了」：硬停（`⏹️ 已停止（PID …）` / `⏹️ … 被手动停止` / `⏹️ 收到「立刻停止」…`）
 * 和软停的收尾（`⏹️ 收到停止：当前号已养完…` / `⏹️ … 当前号跑完后按停止收尾`）。
 *
 * 不算停的：`⏹️ 收到「停止这一轮」：…（PID …）—— 当前这个号跑完就停` 只是**请求**，
 * 当前号还在跑（复审 S1）；`⏹️ 「…」还在排队就被停止清掉了` 是清别的排队项，与在跑的轮无关。
 */
const STOPPED_RE = /⏹.*(已停止|被手动停止|收到停止：|按停止收尾|已按要求停止|立刻停止)/;

function normAccount(s) {
  return String(s || '').trim().toUpperCase();
}

function tsOf(line) {
  const m = String(line || '').match(TS_RE);
  if (!m) return 0;
  const ms = new Date(m[1].replace(' ', 'T')).getTime();
  return Number.isFinite(ms) ? ms : 0;
}

function firstNumber(lines, re) {
  for (const l of lines) {
    const m = l.match(re);
    if (m) return Number(m[1]);
  }
  return 0;
}

function lastNumber(lines, re) {
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = lines[i].match(re);
    if (m) return Number(m[1]);
  }
  return null;
}

function lastRange(lines, re) {
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = lines[i].match(re);
    if (m) return [Number(m[1]), Number(m[2])];
  }
  return null;
}

/** `账号 …（串行…）：TK01 → TK02 → …` 或 `养号排队 N 个号：TK01 → …` 里的账号顺序 */
function accountList(lines) {
  for (const re of [SERIAL_RE, QUEUE_RE]) {
    for (const l of lines) {
      if (!re.test(l)) continue;
      const tail = l.slice(l.indexOf('：') + 1);
      const arr = tail.split('→').map((x) => normAccount(x.replace(/[\s,，]/g, ''))).filter(Boolean);
      if (arr.length) return arr;
    }
  }
  return [];
}

function etaText(etaSec, now) {
  if (!etaSec || etaSec <= 0) return '即将结束';
  const m = Math.max(1, Math.round(etaSec / 60));
  const at = new Date(now + etaSec * 1000);
  const hhmm = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
  const span = m < 90 ? `${m} 分钟` : `${(m / 60).toFixed(1)} 小时`;
  return `约 ${span} · ${hhmm} 左右`;
}
