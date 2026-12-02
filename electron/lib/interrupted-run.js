/**
 * 「上一轮是不是被应用关掉/重启打断的」—— 纯逻辑（主进程启动时用一次）。
 *
 * 2026-11-15 真机：02:00 的 TikTok 养号在 03:05 被杀（`退出码 4294967295`），
 * 调度器是应用的子进程，应用一关它就跟着死，**正在跑的那一轮连收尾记录都没有**。
 * 结果首页只显示"今天跑过 4 个号"，用户完全看不出"这一轮是被中断的"。
 *
 * 判据：启动时（还没拉起调度器）读今天的 scheduler 日志，如果最后一条 🚀 之后
 * **没有任何整轮收尾行**，说明那一轮没跑完 → 补一条 `result: 'interrupted'` 的记录。
 * 收尾行的判定复用 `schedule-plan-live.js#detectRunningRound`（11 条单测，批量/非批量都覆盖）。
 */
import { detectRunningRound, matchRunningJobId } from './schedule-plan-live.js';

/**
 * @param {object} opts
 * @param {string[]} opts.lines     今天的 scheduler 日志行
 * @param {object[]} opts.jobs      schedule.json
 * @param {object[]} opts.runsToday 今天已有的轮次记录（用于"已经有了就别重复写"）
 * @returns {{jobId:number|null, at:string, label:string}|null}
 */
export function detectInterruptedRun({ lines = [], jobs = [], runsToday = [] } = {}) {
  const running = detectRunningRound(lines);
  if (!running) return null;
  const jobId = matchRunningJobId(running, jobs);
  // 已经写进记录 = 那一轮其实收尾了（只是日志里没匹配到收尾行），不再重复写
  const already = (Array.isArray(runsToday) ? runsToday : []).some((r) => {
    const id = Number(r && r.jobId);
    return Number.isFinite(id) && id === Number(jobId) && r && r.finishedAt;
  });
  if (already) return null;
  return { jobId: Number(jobId) || null, at: running.at, label: running.label };
}

/**
 * 把「这一轮被应用重启打断」写成**调度器日志行**（2026-12-01 真机修的漏）。
 *
 * 事故：11:58 的批量跑到账号 07（7/11）时我关软件重打包，13:03:38 新实例启动，
 * `markInterruptedRuns()` 确实补了 runs 记录、也确实 `addLog` 了一条 ⏸️ —— 但
 * `addLog` 写的是 **app 日志**，而首页「任务表」判「执行中」用的是
 * `schedule-plan-live.js#detectRunningRound`，它读的是 **scheduler 日志**。
 * 两边错位 → 界面从 13:03 一直挂「执行中 · 11:58 开始」，14:57 重启、19:19 重载配置
 * 都还在挂，直到手写一行才收尾。所以中断行必须同时落进 scheduler 日志。
 *
 * 前缀格式要和调度器自己写的一致（`[2026-12-01 19:22:30] `），否则 `isRoundEndLine`
 * 的 `STATUS_HEAD` 认不出来；`sv-SE` 的 toLocaleString 正好是 `YYYY-MM-DD HH:mm:ss`。
 */
export function buildInterruptLine({ label, at, now = new Date() }) {
  const ts = now.toLocaleString('sv-SE');
  return `[${ts}] ⏸️ 上一轮「${label || ''}」（${at || ''} 开始）被中断（应用重启）—— 已记为 interrupted，不是任务失败`;
}
