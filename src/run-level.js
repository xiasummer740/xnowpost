/**
 * 一轮任务到底算「成功 / 部分成功 / 失败」—— 全项目只有这一处判级。
 *
 * 为什么需要它（2026-12-04）：同一个 run 文件，首页看逐号结论判成「部分成功」（黄），
 * 日报文字只读记录里的 `result`（进程退出码）判成「失败」（红）。老板看到的是
 * 「14 条已发布」被一句失败盖住，接着页首冒出「连续失败 3 轮」。
 *
 * 两个层次别混：
 *   - `classifyRunLevel()` 是**记录层**：只回答「这个结果码要不要按逐号比例降级」，
 *     其余结果码（ok / partial / insufficient / skipped）原样返回，各自的专属话术不丢。
 *   - `runLevelClass()` 是**视图层**：把记录层结论映射成三色（ok 绿 / warn 黄 / bad 红），
 *     并保留「结果码 ok 但有个别号出错」的旧口径。
 */

/** 这几种结果码本身就表示「有号没成」，要拿逐号比例复核 */
export const BAD_RESULTS = ['failed', 'timeout', 'unconfirmed'];

/**
 * @param {string} result        记录里的结果码（RUN_RESULTS 之一）
 * @param {Array<{level:string}>} accounts 逐号结论，level 取 `ok` / `warn` / `error`
 * @returns {string} 记录层结果码（可能被降级成 `partial`）
 */
export function classifyRunLevel(result, accounts = []) {
  const accs = Array.isArray(accounts) ? accounts : [];
  const okN = accs.filter((a) => a && a.level === 'ok').length;

  // 应用被关/重启把这一轮打断了（2026-11-15）：既不是成功也不是任务失败，
  // 不该染成红色吓人 —— 归部分成功，文案单独说清楚。
  if (result === 'interrupted') return 'partial';

  // 整轮判了失败/超时/未确认，但逐号过半跑成（16 个号 14 成功）：给黄不给红。
  // 没过半时保持原判 —— 超时和未确认各有各的处理话术，不能一律降成「失败」。
  if (BAD_RESULTS.includes(result) && accs.length >= 3 && okN >= Math.ceil(accs.length / 2)) {
    return 'partial';
  }

  return result || 'ok';
}

/**
 * 视图层三色：`ok`（绿）/ `partial`（黄）/ `bad`（红）。
 * 注意返回值沿用界面既有契约（`ok` / `partial` / `bad`），调用方 `runTagClass` / `runTagText`
 * 都按这三个值分支 —— 换成 `warn` 会让「部分完成」掉进「失败」的兜底文案。
 * @param {string} result
 * @param {Array<{level:string}>} accounts
 */
export function runLevelClass(result, accounts = []) {
  const level = classifyRunLevel(result, accounts);
  const accs = Array.isArray(accounts) ? accounts : [];
  const bad = accs.filter((a) => a && a.level === 'error').length;
  const warn = accs.filter((a) => a && a.level === 'warn').length;

  // 结果码正常，但逐号里有错：一个号错就是红，多个里错一部分是黄
  if (level === 'ok' || level === 'skipped') {
    if (bad) return accs.length > bad ? 'partial' : 'bad';
    if (warn) return 'partial';
    return 'ok';
  }
  if (level === 'partial' || level === 'insufficient') return 'partial';
  return 'bad';
}
