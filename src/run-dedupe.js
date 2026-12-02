/**
 * 「一个闹钟一天只跑一次」的守卫（2026-11-18 事故后补的）。
 *
 * 事故现场：批量生成+发布（#27，17:37）在 17:37:00 起跑，18:21:08 收尾（11 个号 / 发了 10 条），
 * **同一秒**又起了一轮 01 → 11。若没及时 taskkill，11 条视频会被原样再发一遍。
 * 日志里留下两条入队证据：
 *   17:42:00 ⏳ 上一轮还没跑完，「批量生成+发布」已排队（前面还有 1 个）
 *   → 说明这个 job 当天被触发了两次；RUN_QUEUE 只挡「同时并发」，挡不住「跑完再来一次」。
 *
 * 所以去重必须落在**入队之前**，且按「本地日期 + job.id」判：
 * 同一 job 一天跑过一轮，后续触发一律跳过（可用 XNOWPOST_ALLOW_RERUN=1 临时解除）。
 * 失败/未确认也不许自动重跑 —— 发布类任务重跑 = 重复上传、重复计费，
 * 补跑失败号要靠「单号」手动跑（node src\index.js --video-only --account 09 --auto-publish）。
 */

/** 本地日期键（用 toLocaleDateString('sv-SE') 拿 YYYY-MM-DD；toISOString 是 UTC，北京时间 0–8 点会错一天） */
export function localDay(now = new Date()) {
  return now.toLocaleDateString('sv-SE');
}

/** 去重键：`<日期>-<jobId>`；没有 id 的脏配置退回「时间+标签」，绝不返回 null 放过重复 */
export function runKey(job, day) {
  const id = job && job.id != null ? String(job.id) : '';
  const fallback = `${(job && job.time) || '??:??'}|${(job && job.label) || ''}`;
  return `${day}-${id || fallback}`;
}

/**
 * 该不该跳过这一轮。
 * @param {object} p
 * @param {object} p.job 闹钟配置
 * @param {string} p.day 本地日期 YYYY-MM-DD
 * @param {Set<string>} p.fired 当天已入队/已跑过的键
 * @param {boolean} [p.allowRerun] true = 显式解除守卫（XNOWPOST_ALLOW_RERUN=1）
 * @returns {{skip: boolean, key: string, reason: string}}
 */
export function checkRun({ job, day, fired, allowRerun = false }) {
  const key = runKey(job, day);
  if (allowRerun) return { skip: false, key, reason: '' };
  if (fired && fired.has(key)) {
    const name = (job && (job.label || job.time)) || '任务';
    return {
      skip: true,
      key,
      reason: `「${name}」(#${job && job.id}) 今天已经跑过一轮，跳过这次重复触发（防重复发布）`,
    };
  }
  return { skip: false, key, reason: '' };
}

/**
 * 轮次记录文件名 → jobId。
 * 调度器写的是 `<日期>-<HHMM>-<jobId>.json`（见 src/scheduled-run.js#writeRunRecord），
 * 例如 `2026-11-18-1737-27.json` → 27。解析不出来返回 null（老文件/手写文件不参与去重）。
 */
export function jobIdFromRunFile(fileName) {
  // 2026-12-02 审查 P2-18：原来是 `(\d{1,3})`，jobId 到 1000 以上（或者配置里拿时间戳当 id）
  // 就解析失败 → seedFiredToday 还原不出来 → 重启后同一闹钟当天能再跑一轮，发布类 = 重复上传。
  const m = /^\d{4}-\d{2}-\d{2}-\d{4}-(\d+)\.json$/.exec(String(fileName || ''));
  if (!m) return null;
  const id = Number(m[1]);
  return Number.isInteger(id) && id > 0 ? id : null;
}

/**
 * 从「今天的轮次记录文件名列表」还原出已跑过的键集合。
 * 调度器重启后靠它恢复守卫状态 —— 否则重启一次就能再整轮重发一遍。
 */
export function firedKeysFromRuns(fileNames, day) {
  const keys = new Set();
  for (const f of fileNames || []) {
    if (!String(f).startsWith(`${day}-`)) continue;
    const id = jobIdFromRunFile(f);
    if (id != null) keys.add(`${day}-${id}`);
  }
  return keys;
}
