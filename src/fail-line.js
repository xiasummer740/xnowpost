/**
 * 从子进程的一行输出里挑出「失败主因」。
 *
 * 为什么需要：调度器只能拿到子进程的**退出码**，退出码 1 对用户零信息量 ——
 * 真实原因（`无法打开浏览器环境 TK12：页面 150 秒都没就绪`）是子进程打在
 * stdout 里的，以前路过就被扔了，日志和界面只剩「退出码 1」。
 * 2026-12-09 祥哥：「失败原因只写退出码 1，我看不懂」。
 *
 * 取**最后一条有细节的** `❌` 行：
 * - 一个子进程通常只处理一个账号（`--account TK12`），最后一条就是它；
 * - 但收尾常跟一句没有细节的汇总（`❌ 重试 3 次后仍失败`），它不许盖掉真因。
 *
 * @param {string} line 子进程的一行输出（可带 `[2026-12-09 12:00:00]` 之类前缀）
 * @param {string} prev 之前记下的主因
 * @returns {string} 新的主因；这一行不是失败行就原样返回 prev
 */

/** 能定位问题的词：有这些才算「说清了是什么事」 */
// 2026-12-17：补「文案/填准/标题/描述/填入」—— 文案填不准的报错原来不算「说清了是什么事」，
// 收尾那句空话（`❌ 重试 3 次后仍失败`）会把它盖掉，调度器的文案刹车判据直接失效（复审 P1）。
// 2026-12-21 04:08 真机：欠费那轮的三行是
//   ① ❌ 视频流程失败: 402 Insufficient Balance (request_id: …)
//   ② ❌ 视频流程失败，跳过自动发布（没有可发布的 mp4）
//   ③ ❌ 结束但不完整：失败环节 视频 📁 …\am_0408
// 三条都不含旧白名单里的词，于是②③把①顶掉，reason 只剩「退出码 1：结束但不完整」——
// 上层 isBalanceFailure 认不出欠费，44 个号照样逐个重撞。欠费字样必须算「说清了是什么事」。
const CONCRETE = /环境|页面|浏览器|内核|代理|账号|端口|链接|文件|超时|没就绪|登录|验证|封禁|素材|接口|文案|填准|填不|填入|标题|描述|network|timeout|proxy|ECONN|EPIPE|ENOENT|Insufficient|insufficient_quota|quota|余额|欠费|HTTP 40[123]/i;

export function pickFailLine(line, prev = '') {
  const t = String(line || '').trim();
  const m = t.match(/^\[[^\]]*\]\s*❌\s*(.*)$/) || t.match(/^❌\s*(.*)$/);
  if (!m) return prev;
  const why = (m[1] || '').trim();
  // 太短的（`❌ 失败`）不如不给，用户看了还是什么都不知道
  if (why.length < 4) return prev;
  // 太长会带路径/堆栈，把日志和 Telegram 那一行糊掉
  const cut = why.length > 160 ? `${why.slice(0, 160)}…` : why;
  /**
   * 无细节的汇总行不许盖掉具体原因。
   * 2026-12-09 真机原文（scheduler 日志 1134 → 1135）：
   *   1134 ❌ 自动发布失败: 无法打开浏览器环境 TK16: …页面 150 秒都没就绪
   *   1135 ❌ 重试 3 次后仍失败
   * 取最后一条会把 1134 的真因换成 1135 的空话 —— 复审抓到的正是这里。
   */
  if (!CONCRETE.test(cut) && CONCRETE.test(prev)) return prev;
  return cut;
}

/**
 * 退出码非 0 时给用户看的那句话。
 * 有主因就用主因，没有才退回「退出码 N」（至少说明是脚本自己退的）。
 */
export function describeExit(code, failLine) {
  return failLine ? `退出码 ${code}：${failLine}` : `退出码 ${code}`;
}
