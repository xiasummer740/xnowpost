/**
 * 一次清掉所有残留的 FoxProfile 指纹环境窗口。
 *
 * 用途：某个跑发布/采集的 node 进程被强杀（比如管道 SIGPIPE、Ctrl+C）时，
 * `publishAll()` 的 finally 不会执行 → camoufox 窗口留在那儿占内存、占着 cookie 库。
 * 这个脚本走的是正规关闭接口（和程序内部同一个 closeAllFoxProfiles），不是硬杀进程。
 *
 * 用法：node scripts\_close-fox.mjs
 */
import { closeAllFoxProfiles, foxRunning } from '../src/collector/foxprofile.js';

const before = await foxRunning().catch(() => []);
console.log(`关闭前在跑的环境: ${before.length ? before.join(', ') : '（无）'}`);
if (before.length) {
  await closeAllFoxProfiles();
}
const after = await foxRunning().catch(() => []);
console.log(`关闭后仍在跑: ${after.length ? after.join(', ') : '（无）'}`);
process.exit(after.length ? 1 : 0);
