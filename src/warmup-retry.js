/**
 * 「跑一次，失败了再跑一次」—— 养号脚本每个号用。
 *
 * 为什么值得单独抽（2026-11-15 审计）：近 469 次养号里 86 次没成，其中 **20 次**是
 * `浏览器内核未运行` / `Browser is still starting`、6 次是「页面 150 秒没就绪」——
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
  // 2026-12-04：默认仍是 2 次（老行为不变），但允许调用方指定更多次。
  // 起因：12-04 凌晨养号 8 个号 read ECONNRESET（内核控制通道断连），只重试 1 次救不回来，
  // TK05 就是第二次救回来的 —— 说明重试有效，只是次数不够。
  const maxAttempts = Number.isFinite(opts.maxAttempts)
    ? Math.max(1, Math.floor(opts.maxAttempts))
    : 2;
  const gapMs = Number.isFinite(opts.gapMs) ? Math.max(0, opts.gapMs) : 20_000;
  const sleep = typeof opts.sleep === 'function' ? opts.sleep : (ms) => new Promise((r) => setTimeout(r, ms));
  const onBeforeRetry = typeof opts.onBeforeRetry === 'function' ? opts.onBeforeRetry : () => {};
  // 递增等待：第一次等 gapMs，第二次等 2×gapMs……避免和同一条内核掉线的窗口死磕
  const backoff = opts.backoff !== false;

  let attempts = 0;
  let lastError = null;
  while (attempts < maxAttempts) {
    attempts += 1;
    try {
      // eslint-disable-next-line no-await-in-loop
      const value = await fn();
      return { value, attempts, lastError };
    } catch (e) {
      lastError = e instanceof Error ? e : new Error(String(e));
      if (attempts >= maxAttempts) break;
      // eslint-disable-next-line no-await-in-loop
      await onBeforeRetry(lastError, attempts);
      const wait = backoff ? gapMs * attempts : gapMs;
      // eslint-disable-next-line no-await-in-loop
      if (wait > 0) await sleep(wait);
    }
  }
  return { value: null, attempts, lastError };
}
