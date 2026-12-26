/**
 * 「调度器现在正在跑哪一轮」—— 纯逻辑（从 scheduler 日志最后一条 🚀 往后看有没有收尾行）。
 *
 * 2026-11-15 真机事故（番茄钟 17:28 的批量任务）：
 *   首页「任务表」把**正在跑**的 17:28 批量任务显示成「明天 17:28 · 23 小时 54 分」，
 *   完全没有「执行中」。根因是这里的收尾判据太松：`✅\s*.+?完成` 会命中**引擎子进程**自己打的
 *   `✅ 配音完成: …` / `✅ 自动发布完成` —— 也就是说 🚀 行后面第一条引擎日志就把这一轮判成"已结束"。
 *
 * 正确口径：只认**调度器自己写的轮次收尾行**：
 *   · `✅ <任务名> 完成` / `❌ <任务名> 失败：…` / `⚠️ <任务名> 部分完成：…` / `⏱️ <任务名> …` / `⏭️ 跳过…`
 *   · `进程结束`
 *   · 批量模式：**只有 `批量任务跑完：…` 才算整轮结束**（`✅ 批量 · 账号 01（1/11） 完成` 是逐号，不是整轮）
 */

const START = /^\[(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})\]\s*🚀\s*(.+?)\s*任务开始/;
// 调度器写日志时每行都带 `[2026-11-15 06:00:05] ` 前缀，收尾行匹配要允许它
// `⛔` 必须在内：调度器跑完重试后的最终收尾写的是
//   `⛔ 定时任务失败 <b>养号 YouTube</b>`（src/scheduler.js:383）
// 2026-12-09 真机：17:13 的养号 YouTube 17:25 已经彻底失败收尾，
// 但 `⛔` 不在这个集合里 → 界面从 17:25 一直挂「执行中 · 09:48 开始」到现在。
const STATUS_HEAD = /^(?:\[[^\]]+\]\s*)?(✅|❌|⚠️|⏱️|⏭️|⛔)\s*(.*)$/;

/** 批量模式：🚀 行写的是「批量 · 账号 NN（i/M）」，不是任务名 */
export function isBatchStartLabel(label) {
  return /^批量\s*·\s*账号/.test(String(label || ''));
}

/**
 * 这一行是不是"整轮结束"。
 * @param {string} line 日志行（已 trim）
 * @param {string} startLabel 🚀 行里捕获的任务名
 */
export function isRoundEndLine(line, startLabel) {
  const l = String(line || '');
  const label = String(startLabel || '');
  if (!l) return false;
  if (/进程结束/.test(l)) return true;
  if (/批量任务跑完/.test(l)) return true;
  /**
   * 2026-12-01 界面卡「执行中」的根因：应用重启打断这一轮时，调度器写的是
   *   `⏸️ 上一轮「批量 · 账号 07（7/11）」（02:20 开始）被中断（应用重启）—— 已记为 interrupted，不是任务失败`
   * `⏸️` 不在下面的 STATUS_HEAD 里 → 这行**不算收尾** → 界面从 13:03 起一直显示"执行中"，
   * 而且往下回溯整轮起点时把 02:20 养号那轮的 🚀 当成了本轮开始（用户看到的「02:20 开始」）。
   * 中断就是这一轮的终点，必须先于批量分支判掉。
   */
  if (/被中断|已记为\s*interrupted/.test(l)) return true;
  /**
   * 2026-12-23 真机（VM A，通宵养号 1221·20:47）：老板 22:16:59 在界面点「立刻停止」，
   * 调度器写了 4 行 ⏹️ 收尾，但 `⏹️` 不在 STATUS_HEAD 里 → 一行都不算整轮结束。
   * 结果 23:10 升级重启时 `markInterruptedRuns()` 判「上一轮还在跑」，补写了一条
   *   `jobId=0 / mode=auto / accounts=[]` 的孤儿记录，
   * 于是首页「已完成任务」里同一个 20:47 出现两条（一条 6 个号的 warmup、一条空壳）。
   * 复跑：`.tmp/vmA-watch/repro-interrupted.mjs`（改前 EXIT=1 复现，改后不补写）。
   *
   * 只认**真的停下来了**那几行。`⏹️` 家族里有两类不能算：
   *   `⏹️ 收到「停止这一轮」：… 当前这个号跑完就停，不再开下一个`  —— 软停，轮次还要继续跑
   *   `⏹️ 停止不完全（PID …）：… 这一轮会按超时自己收尾`          —— 没停掉，轮次还活着
   *   `⏹️ 收到「立刻停止」：… 正在结束进程树（当前号不发完）`        —— 中间态，后面紧跟「已停止」
   * 三者都不含「已停止 / 被手动停止」，用措辞锚住即可，别只认 emoji。
   */
  if (/^(?:\[[^\]]+\]\s*)?⏹️/.test(l) && /已被手动停止|被手动停止|已停止/.test(l)) return true;
  /**
   * 调度器自己写的**整轮终态**行，必须抢在批量分支和 label 检查之前判掉：
   *   `⛔ 定时任务失败 <b>任务名</b>`         —— 重试后仍失败（src/scheduler.js:383）
   *   `⏱️ 定时任务<b>未确认</b>（按失败处理）` —— 执行超时，同上
   * 这两个是 scheduler.js 唯一的最终收尾，批量/非批量通用。
   * 之前它们过不了下面两道闸：批量轮在 `isBatchStartLabel` 就 return false；
   * 非批量轮 label 是「养号 YouTube」而 `⏱️ 定时任务<b>未确认</b>` 那行不含任务名 → 也不算收尾。
   * 2026-12-09 真机：17:13 的养号 YouTube 17:25 已彻底失败，界面却一直挂「执行中 · 09:48 开始」。
   * 只认带「定时任务」字样的：`⛔ 这些号平台侧已封禁…`、`⛔ 触发风控…` 是引擎日志，不是轮次收尾。
   *
   * 2026-12-09 复审（deepseek-v4-pro）：`⛔ 定时任务` 后面必须继续锚定终态措辞，否则会吞掉
   *   `⛔ 定时任务（PID 1234，始于 …） 占着锁超过 20 分钟 —— 本轮跳过，不重复跑`（src/scheduler.js:1032
   *   + src/run-lock.js:219 describeHolder，kind=job 就是「定时任务（PID…）」）。
   *   那条锁日志会出现在**别的任务正在跑**的 🚀 之后，一吞就等于把正在跑的轮次判成"没在跑"。
   * 精确形态只有两种（src/scheduler.js:383 head）：
   *   `⛔ 定时任务失败 <b>label</b>`                —— 重试后仍失败
   *   `⏱️ 定时任务<b>未确认</b>（按失败处理） <b>label</b>` —— 执行超时
   */
  if (/^(?:\[[^\]]+\]\s*)?(?:⛔\s*定时任务失败|⏱️\s*定时任务\s*<b>\s*未确认)/.test(l)) return true;
  // 批量：逐号完成/失败都不算整轮结束（后面还有别的号）
  if (isBatchStartLabel(label)) return false;
  const m = l.match(STATUS_HEAD);
  if (!m) return false;
  const rest = m[2];
  /**
   * `❌ <任务名> 第1次失败: …` 是**重试提示**，不是整轮收尾 —— 后面还会再跑一轮。
   * 2026-11-15 审计：这行如果被当成收尾，「执行中」在重试间隙会闪没；更糟的是
   * 应用被杀在重试之间时，中断检测会以为这一轮已经结束（02:00 养号那次正是如此）。
   */
  if (/第\s*\d+\s*次/.test(rest)) return false;
  // 必须点名同一个任务，且是收尾类措辞（"✅ 配音完成: …" 不含任务名，天然被排除）
  if (label && !rest.includes(label)) return false;
  return /(完成|失败|部分完成|跳过|超时|未确认)/.test(rest);
}

/**
 * 从日志行数组里判断"此刻有没有一轮在跑"。
 * @param {string[]} lines 调度器日志行（旧的在前）
 * @returns {{at:string,label:string}|null} at = 日志时间 HH:mm
 */
export function detectRunningRound(lines = []) {
  const list = Array.isArray(lines) ? lines : [];
  let idx = -1;
  for (let k = list.length - 1; k >= 0; k--) {
    if (START.test(list[k])) { idx = k; break; }
  }
  if (idx < 0) return null;
  const m = list[idx].match(START);
  if (!m) return null;
  const label = String(m[2] || '').trim();
  const batch = isBatchStartLabel(label);
  const after = list.slice(idx + 1);
  if (after.some((l) => isRoundEndLine(l, label))) return null;

  /**
   * `at` 要报**整轮的开始时间**，不是当前这个号开始的时间。
   * 批量模式一轮会打 11 次 🚀（每个号一次）—— 用户看到「执行中 · 17:33 开始」会以为
   * 17:28 那轮没跑；实际整轮从 17:28 就开始了（失败重试/多号串行时这个差别很大）。
   * 所以往前找：遇到"整轮结束"标记就停，沿途的 🚀 里最早那个就是整轮起点。
   */
  let startIdx = idx;
  for (let k = idx - 1; k >= 0; k--) {
    const l = list[k];
    if (/批量任务跑完|进程结束/.test(l)) break;
    // 上一轮的任何收尾（含「被中断」）都是边界 —— 原来只在 `!batch` 时才查，
    // 于是批量轮会一路往回跨过中断行，把 02:20 养号那轮的 🚀 当成本轮起点。
    if (isRoundEndLine(l, label)) break;
    if (!START.test(l)) continue;
    const pm = l.match(START);
    const plabel = String(pm ? pm[2] : '').trim();
    // 只沿同一类任务往前找：批量轮不该把养号那轮的 🚀 当成本轮起点
    if (isBatchStartLabel(plabel) !== batch) break;
    startIdx = k;
  }
  const sm = list[startIdx].match(START);
  const at = (sm ? sm[1] : m[1]).slice(11, 16);
  return { at, label };
}

/**
 * 这一轮属于哪个任务（批量模式的 🚀 名字和任务名不一样，要按 mode 兜）。
 * @param {{at:string,label:string}|null} running detectRunningRound 的结果
 * @param {object[]} jobs schedule.json 里的任务
 * @returns {number|null} 任务 id
 */
export function matchRunningJobId(running, jobs = []) {
  if (!running) return null;
  const list = Array.isArray(jobs) ? jobs : [];
  const byLabel = list.filter((x) => x && String(x.label || '') === running.label);
  if (byLabel.length) {
    const exact = byLabel.find((x) => String(x.time || '') === running.at);
    return Number((exact || byLabel[0]).id) || null;
  }
  // 批量：按「计划时间 == 日志开始时间」找 batch 任务
  if (isBatchStartLabel(running.label)) {
    const batch = list.filter((x) => x && String(x.mode || '') === 'batch');
    const exact = batch.find((x) => String(x.time || '') === running.at);
    if (exact) return Number(exact.id) || null;
    // 时间对不上（延迟/补跑）：取当天不晚于它的最近一条 batch
    const [hh, mm] = String(running.at || '').split(':').map(Number);
    const atMin = (hh || 0) * 60 + (mm || 0);
    const earlier = batch
      .map((x) => {
        const [h2, m2] = String(x.time || '').split(':').map(Number);
        return { id: Number(x.id) || null, at: (h2 || 0) * 60 + (m2 || 0) };
      })
      .filter((x) => x.id && x.at <= atMin)
      .sort((a, b) => b.at - a.at);
    return earlier.length ? earlier[0].id : null;
  }
  return null;
}
