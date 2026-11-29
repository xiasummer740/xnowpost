/**
 * 「定时那一轮正在跑，别从命令行再起一个」—— 养号脚本的互斥闸门。
 *
 * 2026-11-16 19:54 真机事故（我自己的锅）：定时那轮 Instagram 养号刚好在 19:54 开跑，
 * 我又在命令行起了 `tk-warmup --only TK01`；tk-warmup 里有 `foxStopOthers()`
 * （同 IP 只允许一个环境），于是它把正在养号的 **INS08 的浏览器关掉了** ——
 * 那一轮花了 2 分半才靠"页面通道没就绪→补启动"救回来。
 *
 * 调度器自己 spawn 养号脚本时是**持有** run.lock 的（锁的持有者是调度器进程），
 * 所以脚本不能一律拒绝 —— 用环境变量 `XNOWPOST_FROM_SCHEDULER=1` 区分：
 *   · 调度器起的 → 放行（锁本来就是它拿的）；
 *   · 人/助手从命令行起的 → 锁被占就退出码 3，并说清是谁在跑。
 */
import { readLock, lockFile, isStale, describeHolder } from './run-lock.js';

/**
 * @param {string} dataDir
 * @param {{fromScheduler?:boolean, env?:object, nowMs?:number}} [opts]
 * @returns {{ok:boolean, holder?:object, message?:string}}
 */
export function checkScheduledRound(dataDir, opts = {}) {
  const fromScheduler = opts.fromScheduler !== undefined
    ? !!opts.fromScheduler
    : String((opts.env || process.env).XNOWPOST_FROM_SCHEDULER || '') === '1';
  if (fromScheduler) return { ok: true };
  let lock = null;
  try {
    lock = readLock(lockFile(dataDir));
  } catch {
    return { ok: true };   // 读不到锁就当没锁（不能因为守卫自己出错挡住养号）
  }
  if (!lock) return { ok: true };
  if (isStale(lock, opts.nowMs || Date.now())) return { ok: true };
  return {
    ok: false,
    holder: lock,
    message: `定时任务正在跑（${describeHolder(lock)}），先别从命令行起养号：会关掉它正在用的浏览器。等它跑完，或加 --from-scheduler 强制跑。`,
  };
}
