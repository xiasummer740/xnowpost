/**
 * 「跑一次，失败了再跑一次」—— 养号脚本每个号用。
 *
 * 为什么值得单独抽（2026-11-15 审计）：近 469 次养号里 86 次没成，其中 **20 次**是
 * `FoxProfile 未运行` / `Browser is still starting`、6 次是「页面 150 秒没就绪」——
 * 这些都是**环境抖动**，不是账号或脚本的问题，再跑一次往往就过了。
 * 以前整轮一个号失败就直接记 ❌ 并跳到下一个号，白白浪费一个号的时间片。
 *
 * 注意：**只重试"整个号跑完是异常"的情况**（warmOne 抛错），不重试"看了 0 条"这种
 * 业务结论 —— 后者重跑等于对同一个账号又来一遍，可能被判异常。
 *
 * @param {() => Promise<any>} fn
 * @param {{gapMs?:number, onBeforeRetry?:(e:Error, n:number)=>void, sleep?:(ms:number)=>Promise<void>}} [opts]
 */
export async function withOneRetry(fn, opts = {}) {
  const gapMs = Number.isFinite(opts.gapMs) ? Math.max(0, opts.gapMs) : 20_000;
  const sleep = typeof opts.sleep === 'function' ? opts.sleep : (ms) => new Promise((r) => setTimeout(r, ms));
  const onBeforeRetry = typeof opts.onBeforeRetry === 'function' ? opts.onBeforeRetry : () => {};

  let attempts = 0;
  let lastError = null;
  while (attempts < 2) {
    attempts += 1;
    try {
      // eslint-disable-next-line no-await-in-loop
      const value = await fn();
      return { value, attempts, lastError };
    } catch (e) {
      lastError = e instanceof Error ? e : new Error(String(e));
      if (attempts >= 2) break;
      onBeforeRetry(lastError, attempts);
      // eslint-disable-next-line no-await-in-loop
      if (gapMs > 0) await sleep(gapMs);
    }
  }
  return { value: null, attempts, lastError };
}
