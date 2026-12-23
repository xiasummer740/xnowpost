/**
 * 「重试也不会变好」的接口错误：余额不足（402）、Key 无效/无权限（401/403）。
 *
 * 2026-12-21 真机：批量 56 号跑到第 11 个号时 DeepSeek 欠费（402 Insufficient Balance），
 * text.js 仍在退避重试 2 次 —— 每号白等约 3 秒、白发 2 次请求，剩下 44 个号连撞 44 遍，
 * 日志最后只剩「退出码 1：结束但不完整：失败环节 视频」，隔一天没人看得出是欠费。
 * image.js:633、vision.js:96 早就对 402 说过人话，只有主模型链路没有 —— 同类错误三处口径不一。
 *
 * 这里收成一处判定：调用方按返回值决定「立刻抛人话」或「整轮收手」。
 */

/**
 * @param {any} err 接口抛出的错误（openai SDK 的 APIError 带 status；也可能只有 message）
 * @returns {{fatal: boolean, status: number, why: string}|null} 不是致命类错误返回 null
 */
export function fatalApiReason(err) {
  const status = Number((err && (err.status ?? err.code)) || 0);
  const msg = String((err && err.message) || err || '');
  const poor = status === 402 || /Insufficient Balance|insufficient_quota|余额不足/i.test(msg);
  if (poor) {
    return {
      fatal: true,
      status: status || 402,
      why: '模型接口余额不足（HTTP 402 Insufficient Balance）—— 给 DeepSeek 账户充值后重跑，本轮不重试',
    };
  }
  if (status === 401 || status === 403) {
    return {
      fatal: true,
      status,
      why: `模型接口拒绝（HTTP ${status}）—— 检查 API Key 是否有效/是否欠费，本轮不重试`,
    };
  }
  return null;
}

/**
 * 批量调度侧：失败原因里能认出「欠费」吗？认出就整轮收手，别把剩下几十个号逐个再撞一遍、
 * 更别把它们记成「失败」（那会让人以为号有问题）。
 * @param {string} text 逐号失败原因（runWithRetry 的 reason）
 */
export function isBalanceFailure(text) {
  return /余额不足|Insufficient Balance|insufficient_quota|HTTP 402/i.test(String(text || ''));
}
