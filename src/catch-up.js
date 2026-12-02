/**
 * 「今天错过的闹钟，要不要补跑」—— 纯逻辑（调度器启动时用）。
 *
 * 为什么要这个（2026-11-15 审计）：应用没开 = 调度器不在 = 那一轮**静默消失**。
 * 云端/笔记本断电重启、用户白天关掉应用，都会让 02:00 养号、07:00 批量直接没了，
 * 而首页只显示"今天没跑过"，用户分不清"我关了应用"和"任务失败了"。
 *
 * 口径（宁可少补，不要乱补）：
 *   · 只补**今天**、**已过点 >= minAgeMin 分钟**、**今天没有任何记录**的**已启用**任务；
 *   · 太老的（超过 maxAgeMin，默认 12 小时）不补 —— 半夜的任务拖到晚上跑没有意义，
 *     还会和别的任务抢环境；
 *   · 已经跑过的（哪怕结果是 skipped）不补；
 *   · 由调度器串行队列执行，一轮一轮来，绝不并发。
 *
 * 默认**关闭**（`config/user.json` 的 `catchUpMissed`），要用户明确打开才补。
 */

/** "HH:mm" → 当天分钟数；非法返回 -1 */
export function parseHHMM(time) {
  const m = String(time || '').trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return -1;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return -1;
  return h * 60 + min;
}

/**
 * @param {object} opts
 * @param {object[]} opts.jobs          schedule.json 的任务
 * @param {object[]} opts.runsToday     今天已有的轮次记录（含 jobId / result）
 * @param {number} opts.nowMin          现在（当天分钟数）
 * @param {number} [opts.minAgeMin=5]   刚过点的先让 cron 自己跑，别抢
 * @param {number} [opts.maxAgeMin=720] 超过 12 小时的不补
 * @returns {{job:object, at:number, lateMin:number}[]} 按时间升序
 */
export function pickCatchUpJobs({ jobs = [], runsToday = [], nowMin = 0, minAgeMin = 5, maxAgeMin = 720 } = {}) {
  const list = Array.isArray(jobs) ? jobs : [];
  const ran = new Set(
    (Array.isArray(runsToday) ? runsToday : [])
      // 2026-12-02 审查 P1-8：deferred:true = 「等锁超时被放弃」的那一轮，它**没跑**。
      // 原来这里不分青红皂白只要有记录就算跑过，于是当天 cron 被去重拦住、补跑也跳过，
      // 这条内容当天彻底没机会发。现在把它排除，让补跑真的补上。
      .filter((r) => !(r && r.deferred === true))
      .map((r) => Number(r && r.jobId))
      .filter((n) => Number.isFinite(n) && n > 0),
  );
  const out = [];
  for (const job of list) {
    if (!job || job.enabled === false) continue;
    const at = parseHHMM(job.time);
    if (at < 0) continue;
    const late = nowMin - at;
    if (late < minAgeMin) continue;      // 还没过点 / 刚过点：交给 cron
    if (late > maxAgeMin) continue;      // 太老：不补
    const id = Number(job.id);
    if (Number.isFinite(id) && id > 0 && ran.has(id)) continue;
    out.push({ job, at, lateMin: late });
  }
  return out.sort((a, b) => a.at - b.at);
}

/** 一句话说明（日志用）：`02:00 养号（晚 6 小时 12 分）` */
export function describeCatchUp(item) {
  const j = (item && item.job) || {};
  const late = Math.max(0, Math.round(Number(item && item.lateMin) || 0));
  const h = Math.floor(late / 60);
  const m = late % 60;
  const lateText = h ? `${h} 小时 ${m} 分` : `${m} 分钟`;
  return `${j.time || '?'} ${j.label || j.mode || '任务'}（晚 ${lateText}）`;
}
