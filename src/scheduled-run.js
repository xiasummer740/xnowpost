/**
 * 「定时轮次结果」记录：**调度器写 → 主进程读 → 主动说进 AI 助手对话**。
 *
 * 为什么要有这个东西：
 *   `src/scheduler.js` 是独立长驻进程，`electron/main.js` 里的 `reportEngineRun()` 只覆盖
 *   「界面按钮点的 / 助手叫的」那几轮。00:30 / 08:30 那些闹钟跑完，结果只留在
 *   `logs/scheduler-<日期>.log` 里 —— 用户不问就永远不知道那一轮成没成
 *   （PROGRESS 里挂着的「调度器跑的轮次回报不进来」就是这个缺口）。
 *
 * 三条口径（和项目其它地方一致，改之前先看一眼）：
 *   1. **只写已经发生的事**：谁（job/模式/账号）、几点开始结束、结果码、退出原因。
 *      不发散、不猜、不写「应该」。
 *   2. **结果码来自代码返回值**（`runWithRetry()` 的 `ok/insufficient/unconfirmed/timeout`），
 *      不靠搜索日志文字 —— 日志措辞会改，返回值是契约。
 *   3. **汇报文案只看落盘证据**（`.published` / FAILED / 账本 / `cost.json` / `collect-*.json`），
 *      「进程正常退出」绝不写成「已发布」（CLAUDE.md 的「日志不许说谎」）。
 *
 * 为什么用「每轮一个小 JSON」而不是直接盯日志文本：
 *   日志是给人看的，格式随时会改；JSON 字段是给程序读的，还能带 startedAt/finishedAt
 *   去和账本时间窗对齐（否则 publish 模式发的是旧会话，看日志根本分不清哪条是这一轮发的）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { writeJsonAtomicSync } from './fs-atomic.js';
import { classifyRunLevel } from './run-level.js';
import { normalizeJobTime } from './run-dedupe.js';

/**
 * 轮次结果码（也是 `describeScheduledRun()` 的分支集合）。
 *
 * `interrupted`（2026-11-15 加）：调度器是应用的子进程，应用被关/重启时正在跑的那一轮
 * 连收尾都没有 —— 启动时由 main.js 补一条 interrupted 记录（electron/lib/interrupted-run.js），
 * 免得首页只显示"今天没跑过"，用户分不清"我关了应用"和"任务失败了"。
 */
export const RUN_RESULTS = ['ok', 'partial', 'unconfirmed', 'insufficient', 'timeout', 'failed', 'skipped', 'interrupted'];

/** 模式 → 人话（和 `electron/lib/assistant-tools.js` 的 SCHEDULE_MODE_LABEL 同口径） */
export const RUN_MODE_LABEL = {
  video: '仅视频',
  post: '仅图文',
  auto: '视频+图文',
  batch: '批量生成+发布',
  warmup: '养号',
  collect: '数据采集',
  text: '仅文案',
};

/** 记录目录（相对数据目录） */
export const RUNS_REL = path.join('data', 'runs');

/** 记录保留天数：只用来「别把两个月前的轮次灌进对话」，不是交付物 */
export const RUN_KEEP_DAYS = 7;

const SESSION_LINE = /📅\s*(.*?)\s*\|\s*模式:\s*([^\s|]+)/;

function pad2(n) {
  return String(n).padStart(2, '0');
}

/** 时间戳 → 本地 HH:MM（不许用 toISOString 切片，那是 UTC，北京时间少 8 小时） */
export function localHHMM(ms) {
  const d = new Date(Number(ms) || 0);
  if (!Number.isFinite(d.getTime())) return '';
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/**
 * 从引擎的会话行里取会话目录：
 *   `📅 F:\...\output\2026-10-19\am_0830 | 模式: video`
 * 返回 `{ date, session, mode }`；不是会话行返回 null。
 */
export function parseSessionLine(line) {
  const m = String(line || '').match(SESSION_LINE);
  if (!m) return null;
  const p = m[1].trim().replace(/\\/g, '/');
  const sess = p.match(/((?:am|pm)_\d{4})/);
  if (!sess) return null;
  const date = p.match(/(\d{4}-\d{2}-\d{2})/);
  return { date: date ? date[1] : '', session: sess[1], mode: m[2].trim() };
}

/** 一轮里可能有多条会话行（重试），取**最后一条**：那才是这一轮真正落地的产物 */
export function pickSession(lines) {
  let found = null;
  for (const line of Array.isArray(lines) ? lines : []) {
    const s = parseSessionLine(line);
    if (s) found = s;
  }
  return found;
}

/** `runWithRetry()` 的返回值 → 结果码（唯一映射，别在别处再写一份） */
export function resultFromRunWithRetry(r) {
  if (!r) return 'failed';
  if (r.stopped) return 'interrupted';
  if (r.ok) return r.partial ? 'partial' : 'ok';
  if (r.insufficient) return 'insufficient';
  if (r.unconfirmed) return 'unconfirmed';
  if (r.timeout) return 'timeout';
  return 'failed';
}

/** 耗时的人话：<90 秒说秒（11 秒别写成「1 分钟」），否则「N 分 M 秒」 */
export function fmtDuration(ms) {
  const total = Math.round((Number(ms) || 0) / 1000);
  if (!(total > 0)) return '';
  if (total < 90) return `${total} 秒`;
  const m = Math.floor(total / 60);
  const s = total % 60;
  return s ? `${m} 分 ${s} 秒` : `${m} 分钟`;
}

/** 花费：<¥0.1 保留三位（¥0.004 别写成 ¥0.00） */
export function fmtCost(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return '';
  return `¥${v.toFixed(v < 0.1 ? 3 : 2)}`;
}

/**
 * 组装一条轮次记录（纯函数，不碰磁盘）。
 * 字段名就是主进程要读的名字，改字段先改 `tests/unit/scheduled-run.test.js`。
 *
 * `accounts`（2026-11-01 加）：这一轮**逐号**的结论，形如
 *   `[{ env: 'TK05', level: 'warn', text: '⚠️ TK05 看了 4 条…' }]`
 * 由 `src/run-accounts.js` 从子进程输出解析而来（不是靠搜日志文字判成败）。
 * 首页「已完成任务」表就是读它，所以只存结论，不存整段日志。
 *
 * `planned`（2026-11-03 加）：这一轮**计划**覆盖哪些环境（`['TK01','TK02',…]`）。
 * 光有 `accounts` 看不出「01/02/03 是没跑，还是跑了但记录丢了」——用户 2026-11-03 就是
 * 盯着「养号 8 个号」问「其它账号呢，什么状态也没说呀」。有了 planned，界面就能把缺的号
 * 灰着列出来（`mergePlannedAccounts()`）。
 *
 * `dropped`（2026-12-13 加）：计划里有、但**预检判死没让它跑**的号 + 原因
 * （`[{env:'TK05', reason:'未登录'}]`）。界面把「跳过」和「缺」分开说，
 * 跳过的不计入缺号、也不进 `accounts`（进了就会被判成「部分完成」）。
 */
export function buildRunRecord({
  job = {},
  startedAtMs = Date.now(),
  finishedAtMs = Date.now(),
  result = 'ok',
  reason = '',
  date = '',
  session = '',
  logFile = '',
  accounts = [],
  planned = [],
  // 2026-12-13：预检判死（未登录 / 平台侧封禁 / 要验证）而**这一轮没让跑**的号。
  // 必须和 accounts 分开存：塞进 accounts 会让 run-level.js 把整轮判成「部分完成」，
  // 27 个号全养满也变黄；不存又在界面上彻底看不见（只剩调度器日志里有一行）。
  dropped = [],
  // 2026-12-02 审查 P1-8：这一轮是「等锁超时被放弃」的（没真跑）。
  // 落进 runs 记录，catch-up 见到它就当作「今天还没跑」，当天还能补。
  deferred = false,
} = {}) {
  const startedAt = Number(startedAtMs) || Date.now();
  const finishedAt = Number(finishedAtMs) || startedAt;
  // 只留三样：环境名 / 级别 / 一句人话。行数（11 个号）和长度都收着点，别让记录文件变日志副本。
  // 上限沿革：30（初版）→ 60（2026-12-13 早，老板已配到 28 个号，涨过 30 就截断，
  // 界面按截断后的 planned 算「缺 N」，显示的是假缺号）→ **200**（同日，老板拍「抬」）。
  // 一个记录 ≤ 200 行 × 3 字段，文件还是几十 KB 量级，不值当再省。
  const MAX_ROWS = 200;
  const accs = (Array.isArray(accounts) ? accounts : [])
    .filter((a) => a && a.env)
    .slice(0, MAX_ROWS)
    .map((a) => ({
      env: String(a.env).slice(0, 12),
      level: ['ok', 'warn', 'error'].includes(a.level) ? a.level : 'ok',
      text: String(a.text || '').slice(0, 120),
    }));
  const plan = [...new Set((Array.isArray(planned) ? planned : [])
    .map((e) => String(e || '').trim().slice(0, 12))
    .filter(Boolean))]
    .slice(0, MAX_ROWS);
  const dropList = (Array.isArray(dropped) ? dropped : [])
    .map((d) => (typeof d === 'string' ? { env: d, reason: '' } : d))
    .filter((d) => d && d.env)
    .slice(0, MAX_ROWS)
    .map((d) => ({ env: String(d.env).slice(0, 12), reason: String(d.reason || '').slice(0, 40) }));
  return {
    v: 1,
    jobId: Number.isFinite(Number(job.id)) ? Number(job.id) : null,
    label: String(job.label || ''),
    mode: String(job.mode || 'auto'),
    // 2026-12-24：这一轮跑的是几点那一版（HH:MM）。重启后解锁「改了时间却没重跑」靠它比对；
    // 脏时间不写这个键，老记录结构保持一致。
    ...(normalizeJobTime(job.time) ? { time: normalizeJobTime(job.time) } : {}),
    account: String(job.account || '').trim(),
    startedAt: new Date(startedAt).toISOString(),
    startedAtMs: startedAt,
    finishedAt: new Date(finishedAt).toISOString(),
    finishedAtMs: finishedAt,
    durationMs: Math.max(0, finishedAt - startedAt),
    result: RUN_RESULTS.includes(result) ? result : 'failed',
    reason: String(reason || '').slice(0, 300),
    date: String(date || ''),
    session: String(session || ''),
    logFile: String(logFile || ''),
    accounts: accs,
    planned: plan,
    // 只有 true 才写盘：老的记录文件没有这个键，别让它们凭空多个 false 字段
    ...(deferred === true ? { deferred: true } : {}),
    // 同理：一个都没跳过就不写这个键，老记录和新记录结构保持一致
    ...(dropList.length ? { dropped: dropList } : {}),
  };
}

/**
 * 记录文件名：`<日期>-<HHMM>-<jobId>.json`。
 * 带时间前缀是为了「按名字排序 = 按时间排序」，出问题时直接看目录就知道今晚跑了哪些轮次。
 */
export function runRecordFileName(record) {
  const r = record || {};
  const startMs = Number(r.startedAtMs) || 0;
  const d = new Date(startMs);
  // 2026-12-02 审查 P2-19：日期必须以 startedAtMs 为准，r.date 只做兜底。
  // r.date 是引擎 📅 那行解析出来的「会话日期」（scheduler.js 的 pickSession），
  // 跨午夜时它可能是新的一天：23:50 起跑、0:20 结束的批量文件名会落到 12-01，
  // 而 startedAtMs 是 11-30 → seedFiredToday('2026-12-01') 把 #27 登记成「今天跑过」，
  // 12-01 当天那一轮就被静默跳过。会话日期仍保留在记录的 date/session 字段里备查。
  const date = startMs > 0 ? d.toLocaleDateString('sv-SE') : (r.date || 'nodate');
  const hm = localHHMM(r.startedAtMs).replace(':', '') || '0000';
  const id = r.jobId === null || r.jobId === undefined ? 'x' : String(r.jobId);
  return `${date}-${hm}-${id}.json`;
}

/**
 * 合并「这一轮发出去的」证据。
 *
 * 为什么必须合并：同一次发布有两个来源 —— 会话里的 `.published` 标记和
 * `data/publish-ledger.jsonl` 的账本行，**时间戳各写各的**
 * （实测 2026-10-19 pm_2257：标记 `14:59:12.421Z` / 账本 `14:59:12.422Z`，差 1 毫秒），
 * 直接拼起来会把「发了 1 条」说成「已发布 2 条」—— 这正是"日志不许说谎"要防的那类错。
 * 去重口径：**环境 + 会话**（同一环境同一会话只可能是一条作品）；
 * 缺字段就互补（标记里没标题、账本里有，反之亦然）。
 *
 * @param {Array<{env?:string,session?:string,at?:string,title?:string}>} items
 * @returns {Array<{env:string,session:string,at:string,title:string}>}
 */
export function mergePublishedEvidence(items) {
  const map = new Map();
  for (const it of Array.isArray(items) ? items : []) {
    if (!it) continue;
    const env = String(it.env || '').trim();
    const session = String(it.session || '').trim();
    const at = String(it.at || '');
    const title = String(it.title || '');
    const key = `${env}|${session}`;
    const prev = map.get(key);
    if (!prev) {
      map.set(key, { env, session, at, title });
      continue;
    }
    if (!prev.at && at) prev.at = at;
    if (!prev.title && title) prev.title = title;
  }
  return [...map.values()];
}

function titlesOf(list) {
  return list.map((x) => (x && x.title ? `《${String(x.title).slice(0, 40)}》` : '')).filter(Boolean);
}

/** 「已发布 → TK01《标题》」/「已发布 3 条 → TK01、TK05」 */
export function publishedText(list) {
  const items = (Array.isArray(list) ? list : []).filter(Boolean);
  if (!items.length) return '';
  const envs = [...new Set(items.map((x) => String(x.env || '').trim()).filter(Boolean))];
  const where = envs.length ? ` → ${envs.join('、')}` : '';
  const titles = titlesOf(items);
  if (items.length === 1) return `已发布${where}${titles[0] || ''}`;
  return `已发布 ${items.length} 条${where}${titles.length ? `（含${titles[0]}）` : ''}`;
}

function headOf(record) {
  const r = record || {};
  const bits = [];
  const t = localHHMM(r.startedAtMs);
  if (t) bits.push(t);
  const mode = RUN_MODE_LABEL[r.mode] || r.label || r.mode || '';
  if (mode) bits.push(mode);
  if (r.account) bits.push(`账号 ${r.account}`);
  return bits.join(' · ');
}

/**
 * 一轮定时任务 → 一句给人看的话。
 *
 * @param {object} record   `buildRunRecord()` 的产物
 * @param {object} ev       落盘证据：`{ published:[{env,title,at}], unconfirmedPublish, failed:{stage,reason},
 *                          hasVideo, hasText, cost, collect:{ok,total,collected,insufficient} }`
 * @returns {string} 一行中文（末尾带句号，不带换行）
 */
export function describeScheduledRun(record, ev = {}) {
  const r = record || {};
  const evidence = ev || {};
  const where = `（${headOf(r)}）`;
  const took = fmtDuration(r.durationMs);
  const cost = fmtCost(evidence.cost);
  const logName = r.logFile ? path.basename(String(r.logFile)) : '';
  const withTook = (extra = []) => {
    const bits = [took ? `用时 ${took}` : '', cost, ...extra].filter(Boolean);
    return bits.length ? `（${bits.join(' · ')}）` : '';
  };
  const sessionPrefix = r.session ? `${r.session} ` : '';

  // 预检判死的号（未登录 / 已封禁 / 要验证）—— `planned` 里有它，但它**从来没让它跑**。
  // 2026-12-24：口径必须是「实际下发 = planned - dropped」，否则分母虚高，把「跳过」说成「没跑」。
  // 去重 + 与 planned 求交（复审 2026-12-24 指出）：dropped 若带重复项或计划外的 env，
  // 直接相减会把分母扣穿（sentN 被夹到 0，甚至报出比计划还多的「跳过数」）。
  const plannedList = (Array.isArray(r.planned) ? r.planned : [])
    .map((e) => String(e || '').trim())
    .filter(Boolean);
  const plannedSet = new Set(plannedList);
  const dropList = [...new Set(
    (Array.isArray(r.dropped) ? r.dropped : [])
      .map((d) => String((d && d.env) || (typeof d === 'string' ? d : '') || '').trim())
      .filter((env) => env && (!plannedSet.size || plannedSet.has(env))),
  )];
  const sentN = plannedList.length > 0 ? Math.max(0, plannedList.length - dropList.length) : 0;
  const dropNote = dropList.length
    ? `，另有 ${dropList.length} 个号预检跳过（${dropList.slice(0, 3).join('、')}${dropList.length > 3 ? ' 等' : ''}，不算没跑）`
    : '';

  // 逐号结论（复审 2026-12-24 补全口径）：`error` = 没成，`warn` = 跑了但动作出问题
  // （`run-accounts.js` 里卡住多次就是 warn）。两种都不能算「其余正常」——视图层碰到
  // warn 也判黄牌，AI 回报却打绿勾，等于两个地方各说一套。
  const accs = Array.isArray(r.accounts) ? r.accounts : [];
  const envOf = (a) => String((a && a.env) || '').trim();
  const errEnvs = accs.filter((a) => a && a.level === 'error').map(envOf).filter(Boolean);
  const warnEnvs = accs.filter((a) => a && a.level === 'warn').map(envOf).filter(Boolean);
  const badEnvs = [...new Set([...errEnvs, ...warnEnvs])];
  // 实发 sentN 个号，却只记到 accs.length 条结论 → 有号压根没跑到 / 没记下来。
  // ok 分支以前不比这个数：56 个号实发 53、只记了 6 条，也照样说「✅ 养号跑完了」。
  // 采集轮例外（复审 2026-12-24 第二轮）：采集器的逐号信息走 `evidence.collect`，
  // `accounts` 本来就不记，拿 sentN 去减会把「数据不足」的号误报成「没跑到」，还会三重报。
  const missingN = r.mode !== 'collect' && sentN > accs.length ? sentN - accs.length : 0;
  const namedOf = (list) => `${list.slice(0, 5).join('、')}${list.length > 5 ? ' 等' : ''}`;
  const badBits = [];
  if (errEnvs.length) badBits.push(`${errEnvs.length} 个号没成（${namedOf(errEnvs)}）`);
  if (warnEnvs.length) badBits.push(`${warnEnvs.length} 个号有异常（${namedOf(warnEnvs)}）`);
  if (missingN) badBits.push(`${missingN} 个号没跑到（没记到结论）`);
  const restOkN = accs.length - badEnvs.length;
  const badNote = badBits.length ? `，${badBits.join('，')}` : '';
  const mark = badBits.length ? '⚠️' : '✅';

  // 2026-12-04：判级只看 `src/run-level.js` 一处 —— 记录里的 result 是进程退出码，
  // 16 个号发出 14 条时它仍写 failed，直接拿来说话会把已发布的事实说成「整轮失败」。
  switch (classifyRunLevel(r.result, r.accounts || [])) {
    case 'ok': {
      // 2026-12-24：进程退出码 0 不代表每个号都成。脚本对个别号失败照样退出 0（result='ok'），
      // 旧话术照说「✅ 完成 · 养号跑完了」/「✅ 已发布 → X」—— 16 个号里 5 个没养成也一个字不提，
      // 而界面那边早就是黄牌了（run-level.js 的视图层判 partial）。AI 回报必须跟界面同一口径。
      const pub = publishedText(evidence.published);
      // 有号没成 / 有异常 / 有号没跑到 → 括号里的数字由 badNote 说，正文不再自夸。
      if (pub) return `${mark} 定时轮次完成${where}：${pub}${badNote}${dropNote}${withTook()}。`;
      if (evidence.unconfirmedPublish) {
        return `⚠️ 定时轮次结束${where}：点了发布按钮但没确认到公开（不重发，请到 TikTok 后台核对）${badNote}${dropNote}${withTook()}。`;
      }
      if (r.mode === 'collect' && evidence.collect) {
        const c = evidence.collect;
        const total = Number(c.total) || 0;
        const collected = Number(c.collected) || 0;
        const short = Number(c.insufficient) || 0;
        const bits = [`采集到 ${collected}/${total} 个账号的数据`];
        if (short) bits.push(`${short} 个数据不足（分析页只有「--」占位）`);
        // `evidence.collect.failures` 的真实形状是 `{account, platform, reason, insufficient?, unrendered?}`
        // （`src/collector/index.js:305-319`），**没有 env 字段**，跟记录里的 `accounts[].env` 不是一套主键
        // —— 按 env 求差永远对不上，按个数相减又会漏报（复审 2026-12-24 第三轮）。
        // 所以这里只按**条目自带的标记**分类，不做跨表对齐：
        //   insufficient（分析页全是「--」）→ 已由上面「N 个数据不足」说过，不重复算失败；
        //   unrendered（只出导航条）→ 单列，也不算失败；
        //   其余才是真失败。
        const failList = Array.isArray(c.failures) ? c.failures : [];
        const insufficientN = failList.filter((d) => d && d.insufficient).length;
        const unrenderedN = failList.filter((d) => d && d.unrendered).length;
        const realFailN = failList.length - insufficientN - unrenderedN;
        if (unrenderedN) bits.push(`${unrenderedN} 个只出导航条（指标区没渲染）`);
        if (realFailN > 0) bits.push(`${realFailN} 个失败`);
        // 采集轮不拼 badNote：逐号结论本来就稀，往上叠「N 个号没成」会把同一件事说三遍。
        // 但黄牌不能没原因（第三轮复审 C）：逐号真有 error/warn 时，用「逐号另有」轻描一句。
        const collMark = realFailN > 0 ? '⚠️' : mark;
        return `${collMark} 定时轮次完成${where}：${bits.join('，')}${badBits.length ? `；逐号另有 ${badBits.join('，')}` : ''}${dropNote}${withTook()}。`;
      }
      // 养号这轮本来就不产成片、不发布：落到下面「没看到成片」的兜底话术就是假警报
      // （2026-12-01 05:56 实测踩到：11 个号全养成，却回报「没看到成片」）。
      if (r.mode === 'warmup') {
        const done = badBits.length ? '养号流程跑完了' : '养号跑完了';
        return `${mark} 定时轮次完成${where}：${done}，看视频/点赞都是真做的${sessionPrefix ? `（最后一个是 ${sessionPrefix.trim()}）` : ''}${badNote}${dropNote}${withTook()}。`;
      }
      if (evidence.hasVideo) return `📦 定时轮次完成${where}：${sessionPrefix}成片好了（video.mp4），这次没发布${badNote}${dropNote}${withTook()}。`;
      if (evidence.hasText) return `📝 定时轮次完成${where}：${sessionPrefix}只出了文案，没有成片${badNote}${dropNote}${withTook()}。`;
      return `⚠️ 定时轮次完成${where}：进程正常退出，但${sessionPrefix || '这一轮 '}没看到成片也没看到发布记录${badNote}${dropNote}${withTook()} —— 要我查日志就说「看日志」。`;
    }
    case 'unconfirmed':
      return `⚠️ 定时轮次未确认${where}：已点发布按钮但没能证明已公开（不重试、不重发），请到 TikTok 后台核对${badNote}${dropNote}${withTook(logName ? [`日志 ${logName}`] : [])}。`;
    case 'insufficient':
      return `ℹ️ 定时轮次结束${where}：数据不足（TikTok 分析页只返回「--」占位，本轮不重试，账号有数据后会自己恢复）${withTook()}。`;
    case 'partial': {
      // accounts 只装「跑完的号」，planned 才是这一轮的全量。2026-12-23 22:17 实测：组「通宵养号 1221」
      // 56 个号手动停在 TK06，旧话术却说「其余账号已正常养完」—— 直接骗老板。
      // 2026-12-24 复审补：超时强杀 / 失败早退是**同一个口子**（accounts 同样只覆盖已跑号），
      // 所以判据不能只看 result 码，要看「计划里的号跑全了没有」。
      const doneN = accs.length;
      // 分母用函数头部算好的 sentN（planned - dropped = 实际下发），见那里的注释。
      const restN = sentN > doneN ? sentN - doneN : 0;
      const rawNote =
        r.result === 'timeout'
          ? '（子进程超时被强制结束，产物状态未定）'
          : r.result === 'unconfirmed'
            ? '（有号点了发布但没证明已公开）'
            : '';
      const warm = r.mode === 'warmup';
      const why = r.reason || (warm ? '部分账号没养成' : '部分账号没成');
      // 没跑全（被停 / 超时 / 早退）→ 只报实数，绝不替没跑的号下结论。
      if (r.result === 'interrupted' || restN > 0) {
        const prog = sentN ? `已跑 ${doneN}/${sentN} 个号` : `已跑 ${doneN} 个号`;
        const rest = restN
          ? `，剩下 ${restN} 个没跑${r.result === 'interrupted' ? '（不自动补跑，下次到点照常跑）' : '（不自动补跑）'}`
          : '（不自动补跑，下次到点照常跑）';
        const head = r.result === 'interrupted' ? '⏸️ 定时轮次被打断' : '⚠️ 定时轮次提前收尾';
        // reason 里已经说了「超时」就别再把超时标注拼一遍（2026-12-24 B 机实测出现过
        // 「子进程超时被强制结束（子进程超时被强制结束，产物状态未定）」这种重话）。
        const note = /超时/.test(why) ? '' : rawNote;
        return `${head}${where}：${why}${note}，${prog}${rest}${dropNote}${withTook(logName ? [`日志 ${logName}`] : [])}。`;
      }
      // 号全跑完了、只是个别号没成：这才轮到「其余账号已正常…」这句话。
      // 但「其余」得是实数（复审 2026-12-24 Q4）：以前写死「其余账号已正常」，16 个号全 error
      // 也说「其余正常」。现在按 accs 里真正正常收尾的个数算。
      const okPart = restOkN > 0
        ? `，其余 ${restOkN} 个号已正常${warm ? '养完' : '跑完'}（不重试，避免重复${warm ? '点赞' : '发布'}）`
        : `，没有一个号正常收尾（不重试，避免重复${warm ? '点赞' : '发布'}）`;
      return `⚠️ 定时轮次部分完成${where}：${why}${rawNote}${badNote}${okPart}${dropNote}${withTook(logName ? [`日志 ${logName}`] : [])}。`;
    }
    case 'timeout':
      return `⏱️ 定时轮次超时${where}：子进程被强制结束，产物/发布状态未知，本轮没重试 —— 请人工确认${withTook(logName ? [`日志 ${logName}`] : [])}。`;
    case 'skipped':
      return `⏭️ 定时轮次跳过${where}：${r.reason || '本轮没有执行'}${withTook()}。`;
    case 'interrupted':
      // 应用被关/重启导致这一轮被杀：**不是任务本身失败**，必须说清楚，
      // 否则用户会当成"跑了但失败"，或者更糟——以为根本没安排这一轮。
      return `⏸️ 定时轮次被中断${where}：应用在这一轮跑的过程中被关闭/重启，没有收尾记录（不是任务失败）。到点会照常再跑${withTook(logName ? [`日志 ${logName}`] : [])}。`;
    case 'failed':
    default: {
      const stage = evidence.failed && evidence.failed.stage ? ` · 卡在「${evidence.failed.stage}」` : '';
      const why = r.reason || (evidence.failed && evidence.failed.reason) || '退出码非 0';
      return `❌ 定时轮次失败${where}：${why}${stage}${withTook(logName ? [`日志 ${logName}`] : [])}。`;
    }
  }
}

// ───────────────────────── 落盘：写 / 读未回报的 / 标记已回报 / 清理 ─────────────────────────

/** 写一条记录（原子写：调度器被杀也不会留半截 JSON） */
export function writeRunRecord(dir, record) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, runRecordFileName(record));
  writeJsonAtomicSync(file, record);
  return file;
}

/**
 * 列出「还没回报过」的记录（按结束时间正序，主进程照这个顺序说进对话）。
 * 已 `reportedAt` 的跳过；`maxAgeMs` 之外的也跳过（重装/迁移后别把老记录全灌一遍）。
 */
export function listPendingRunRecords(dir, { maxAgeMs = 6 * 3600 * 1000, now = Date.now() } = {}) {
  const out = [];
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')); } catch { return out; }
  for (const f of files) {
    const full = path.join(dir, f);
    let rec = null;
    try { rec = JSON.parse(fs.readFileSync(full, 'utf8')); } catch { continue; }   // 坏文件跳过
    if (!rec || rec.reportedAt) continue;
    const at = Number(rec.finishedAtMs);
    if (!Number.isFinite(at) || at <= 0) continue;
    if (maxAgeMs > 0 && now - at > maxAgeMs) continue;
    out.push({ file: f, full, record: rec });
  }
  out.sort((a, b) => Number(a.record.finishedAtMs) - Number(b.record.finishedAtMs));
  return out;
}

/** 标记已回报（读-改-写原子落盘；失败不抛，最多下次重复说一遍） */
export function markRunReported(item, at = new Date().toISOString()) {
  try {
    const rec = { ...(item.record || {}), reportedAt: at };
    writeJsonAtomicSync(item.full, rec);
    return true;
  } catch {
    return false;
  }
}

/**
 * 这一轮该不该由**养号脚本自己**写「已完成任务」记录。
 *
 * 2026-12-13：老板在虚拟机里看到同一天 01:00 有两条养号轮次 ——
 *   `2026-12-13-0100-38.json`（调度器写，label「养号」，planned 28）
 *   `2026-12-13-0100-0.json`（脚本写，label「养号 TK 27 个号（命令行）」，planned 27）
 * 两条 finishedAtMs 一模一样（08:19:22），是**同一轮被记了两遍**。
 * 原因：调度器 spawn 脚本时设了 `XNOWPOST_FROM_SCHEDULER=1`（scheduler.js 养号分支），
 * 但 tk-warmup.mjs 写记录那段没看这个标记，无条件又写一条「命令行轮次」。
 *
 * 口径：定时任务发起的轮次 → 记录由调度器写（带 jobId / 闹钟名）；
 *       主进程发起的轮次（助手 run_warmup）→ 记录由主进程 writeManualRunRecord 写；
 *       人从命令行起的轮次 → 脚本自己写（那时候没人替它写，不写界面上就没有这一轮）。
 *
 * 两个标记都认，是因为**发起方有两处**（复审判出：只认调度器标记时，助手叫的
 * TikTok 养号仍然双写 —— main.js 的 run_warmup 自己写一条，脚本又写一条）：
 *   `XNOWPOST_FROM_SCHEDULER=1`      ← src/scheduler.js 养号分支
 *   `XNOWPOST_PARENT_RECORDS_RUN=1`  ← electron/main.js 助手 run_warmup
 * 新增第三个发起方时，**必须在这里同时加标记**，否则会再冒出同样的双写。
 */
export function shouldWriteOwnRunRecord(env = process.env) {
  const e = env || {};
  if (String(e.XNOWPOST_FROM_SCHEDULER || '') === '1') return false;
  if (String(e.XNOWPOST_PARENT_RECORDS_RUN || '') === '1') return false;
  return true;
}

/**
 * 取走养号分支挂在 job 上的「本轮预检跳过的号 + 原因」（scheduler.js 养号分支写入 `_dropped`），
 * 取完立刻清空 —— 返回空数组表示这轮一个都没跳。
 *
 * 为什么必须清空（2026-12-13 复审判出）：cron 闭包长期持有**同一个 job 对象**
 * （scheduleLoop 的 next 回调传的就是它），挂在 job 上的东西会跨轮残留。下一轮若在
 * 养号分支赋值之前就早退（锁被占 / 被暂停 / 预检全灭），轮次记录里就会写进上一轮的跳过名单。
 *
 * 为什么不再有 `_runEnvs`（同日改）：planned 现在写**闹钟原本要养的那批号**，跳过的号单独
 * 记在 dropped 里，界面按 `planned - dropped` 推出实际下发，不需要再挂一份可变名单。
 */
export function takeDropped(job) {
  if (!job) return [];
  const list = Array.isArray(job._dropped) ? job._dropped : [];
  job._dropped = null;
  return list.slice();
}

/** 清理过期记录（按记录里的 finishedAtMs，不按 mtime —— 拷贝/解压会改 mtime） */
export function pruneRunRecords(dir, { days = RUN_KEEP_DAYS, now = Date.now() } = {}) {
  if (!(days > 0)) return 0;
  const cutoff = now - days * 24 * 3600 * 1000;
  let removed = 0;
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')); } catch { return 0; }
  for (const f of files) {
    const full = path.join(dir, f);
    let at = NaN;
    try { at = Number(JSON.parse(fs.readFileSync(full, 'utf8')).finishedAtMs); } catch { at = NaN; }
    if (!Number.isFinite(at)) {
      // 坏文件按 mtime 兜底，否则会永远留在目录里
      try { at = fs.statSync(full).mtimeMs; } catch { continue; }
    }
    if (at >= cutoff) continue;
    try { fs.unlinkSync(full); removed++; } catch { /* 被占用就下次再说 */ }
  }
  return removed;
}
