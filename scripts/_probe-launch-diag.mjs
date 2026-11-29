/**
 * 排查工具：手动抓一次「启动失败现场」（不启动浏览器，只发 GET 探针）
 *
 *   $env:XNOWPOST_DATA_DIR = "$env:APPDATA\xnowpost"
 *   node scripts/_probe-launch-diag.mjs TK02
 *
 * 用来验证 launch-diagnostics 这条证据链在真机上可用：
 * 探针通不通、camoufox 进程查不查得到、FoxProfile 日志尾部读不读得到、写到哪。
 */
import { captureLaunchFailure } from '../src/collector/launch-diagnostics.js';

const env = process.argv[2] || 'TK02';
const r = await captureLaunchFailure(env, undefined, {
  waitedMs: 150000,
  readySeconds: 150,
  phase: 'manual-probe',
});
if (r.error) {
  console.log(`❌ 落盘失败: ${r.error}`);
  process.exit(1);
}
console.log(r.summary);
console.log(`📄 ${r.file}`);
const p = r.record.probes.map((x) => `${x.path} → ${x.status ?? x.error}`);
console.log(`🔍 探针: ${p.join(' | ')}`);
console.log(`🧩 进程: ${r.record.processes.length} 个`);
console.log(`📝 服务端日志: ${r.record.foxLog?.file || '(没找到)'}`
  + `${r.record.foxLog?.staleMinutes !== undefined ? `（${r.record.foxLog.staleMinutes} 分钟前写过）` : ''}`
  + ` | 尾部 ${r.record.foxLog?.tail?.length || 0} 行`);
