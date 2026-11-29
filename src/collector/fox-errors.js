/**
 * 「浏览器页面通道没响应」的判定（纯函数，单测 fox-errors.test.js）。
 *
 * 2026-11-15 真机：20:54 那轮 INS10 `Browser did not respond: timed out` ——
 * 窗口被停到屏幕外（后台模式）后，FoxProfile 的 /page/* 通道偶发 60 秒无响应，
 * 一整轮养号就这么废掉（用户手动点「启动」是可见窗口，所以他那边"正常"）。
 *
 * 这里只负责"认不认得出"，恢复动作（把窗口拉回屏幕再试一次）在 foxpw.js 里做。
 */
const UNRESPONSIVE_RE = /did not respond|timed out|timeout|Browser is not running|No such browser|browser (?:has )?closed|页面通道|无响应/i;

/** @param {unknown} err 错误或错误信息 */
export function isUnresponsiveError(err) {
  const msg = typeof err === 'string' ? err : String((err && (err.message || err.detail)) || '');
  if (!msg) return false;
  // 「连不上 FoxProfile」是服务没起，不是页面无响应 —— 交给上层按"环境没起来"处理
  if (/ECONNREFUSED|FoxProfile 未运行/.test(msg)) return false;
  return UNRESPONSIVE_RE.test(msg);
}

/** 给用户看的一句话（别把底层英文原文直接甩出去） */
export function describeUnresponsive(env) {
  return `${env} 的浏览器页面通道没响应（窗口停在屏幕外时偶发）—— 已把窗口拉回屏幕并重试一次`;
}
