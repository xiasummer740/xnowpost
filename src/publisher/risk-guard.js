/**
 * risk-guard —— 平台风控的「停手闸」
 *
 * 命中即**不可重试**：交给调度器熔断 / 人工处理，绝不能原地重试。
 *
 * 为什么必须停（不是保守，是实测的升级路径）：
 *   平台的风控是**阶梯式**的：第一次是「要验证」（verify / confirm it's you / 人机验证），
 *   这时停手 + 人工过一次验证，号还能用；但如果此时自动化还在按 10s/20s/40s 的节奏
 *   反复重开环境、反复上传、反复点发布，平台的判据就从「可疑」变成「确认是机器」——
 *   下一步直接是 rate-limit（限流）或 suspended（停用），这一步是不可逆的。
 *   也就是说：**继续重试 = 亲手把「要验证」推成「停用」**。
 *
 * 所以这里只做一件事：在「上传完成之后、点发布按钮之前」读一次页面正文，
 * 看到风控文案就抛 WindControlError。它 `retryable=false`，
 * 发布器的 isRetryable* 遇到它一律返回 false，直接跳出重试循环。
 */

/** 风控错误：`retryable=false` 是契约的一部分，别在调用方覆盖它 */
export class WindControlError extends Error {
  /**
   * @param {string} kind 风控类型（challenge / rate-limit / suspended）
   * @param {string} phrase 命中的那一小段文字（前后各 30 字符）
   * @param {string} pageText 当时的页面正文（用于日志/复盘，已截断）
   */
  constructor(kind, phrase, pageText) {
    super(`触发平台风控（${kind}）：${phrase}`);
    this.name = 'WindControlError';
    this.kind = kind;
    this.phrase = phrase;
    this.retryable = false;
    // 页面正文只留前 800 字：日志里塞整页会把有用的行挤没
    this.pageText = String(pageText || '').slice(0, 800);
  }
}

/**
 * 风控文案表。顺序有讲究：challenge 最常见、危害最小，先认它；
 * suspended 最后兜底（它的词（已被限制/账号异常）也可能出现在无关提示里）。
 *
 * ⚠️ 撇号必须是字符类 `['’‘]?`：真机文案是排版撇号 `Confirm it’s you`（U+2019），
 *    只写 ASCII `'` 会一条都匹配不到 —— 冒烟时实测漏判。
 */
export const RISK_PATTERNS = [
  { kind: 'challenge', re: /verify|confirm it['’‘]?s you|security check|人机验证|验证码/i },
  { kind: 'rate-limit', re: /too many requests|try again later|操作过于频繁|稍后再试/i },
  { kind: 'suspended', re: /account (has been )?(suspended|disabled|restricted)|已被限制|账号异常/i },
];

/**
 * 从一段页面文本里认风控。
 * @param {string} text
 * @returns {{kind:string, phrase:string}|null} 没命中返回 null
 */
export function detectRisk(text) {
  const raw = String(text || '');
  if (!raw) return null;
  for (const p of RISK_PATTERNS) {
    // 逐个新建（不带 g，test 不改 lastIndex），避免并发调用互相干扰
    const m = raw.match(p.re);
    if (!m) continue;
    const at = typeof m.index === 'number' ? m.index : raw.indexOf(m[0]);
    const start = Math.max(0, at - 30);
    const phrase = raw.slice(start, at + m[0].length + 30).replace(/\s+/g, ' ').trim();
    return { kind: p.kind, phrase };
  }
  return null;
}

/**
 * 读一次页面正文，命中风控就抛 WindControlError（故意不 try：让它抛出去）。
 * 读不到正文（页面已关、evaluate 不可用）按「没命中」处理 —— 不能因为读不到就误判成风控。
 * @param {object} page
 * @returns {Promise<true>} 没命中风控
 * @throws {WindControlError}
 */
export async function assertNoRisk(page) {
  let t = '';
  try {
    t = await page.evaluate(() => document.body.innerText);
  } catch {
    t = '';
  }
  const hit = detectRisk(t);
  if (hit) throw new WindControlError(hit.kind, hit.phrase, t);
  return true;
}
