/**
 * 余额不足熔断：给「逐条串行生成」的界面入口用。
 *
 * 为什么单独一个文件、而不是写在 Dashboard.vue 里：
 * `src/scheduler.js:1300` 的账号级熔断跑在调度进程内，首页「批量生成」（`Dashboard.vue`
 * 的 `runBatch`）是**每个选题开一个独立 node 子进程**，熔断跨不过进程边界 ——
 * 2026-12-21 真机：一次性点 45 条选题，每条各吃一个 402，6 分 42 秒刷出 45 个红叉，
 * 界面上完全看不出是欠费，用户只会以为软件坏了。
 *
 * 判据复用 `src/engine/api-errors.js#isBalanceFailure`，不在这里另写正则：
 * 同一类错误一旦两处口径分叉，就会重演 image.js / vision.js / text.js 各说各话的老路。
 */
import { isBalanceFailure } from '../../engine/api-errors.js';

const TEXT_FIELDS = ['reason', 'stderr', 'stdout', 'message', 'error', 'output'];

/**
 * 从一次生成结果判断是否「因为余额不足而失败」。
 *
 * @param {object|null|undefined} result 生成结果（IPC 回包或 runEngine 返回值）
 * @returns {boolean} true = 欠费，调用方应立刻中止整批
 *
 * 两条前置条件缺一不可：
 * 1. `ok === false` —— 成功的运行哪怕日志里带个 402 字样（比如文案里提到）也不许误熔断；
 * 2. 拼接文本命中 `isBalanceFailure` —— 字段列表兜底，主进程回包键名变了也不会悄悄失效。
 */
export function isBalanceFail(result) {
  if (!result || result.ok !== false) return false;
  const text = TEXT_FIELDS
    .map((k) => result[k])
    .filter((v) => typeof v === 'string' && v)
    .join(' ');
  if (!text) return false;
  return isBalanceFailure(text);
}

/**
 * 熔断时给用户的第二行提示：说清「怎么做」而不是「出了什么错」。
 *
 * @param {number} left 还没跑的选题条数
 * @returns {string}
 */
export function balanceStopHint(left) {
  const n = Math.max(0, Number(left) || 0);
  return `充值后把同样这些选题再点一次「批量生成」即可 —— 剩下 ${n} 条会重新排队，已成功的不受影响（各自独立目录）`;
}
