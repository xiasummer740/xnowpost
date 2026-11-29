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
