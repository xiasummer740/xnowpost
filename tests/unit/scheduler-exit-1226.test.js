/**
 * 调度器退出判定守门（2026-12-26 A 机装 1.13.179 时暴露）。
 *
 * 事实：19:59:26 日志里「⬆️ 安装器已启动，应用即将退出」的下一行就是
 * `[WARNING] ⚠️ 调度器异常退出 (code: 1)，10s 后重启...`。
 * 机理：electron/updater.js 的 quitAndInstall → app.quit() → before-quit 置 isQuitting=true
 *       → 调度器子进程被连带结束，Windows 上 code 同样是 1。
 *       原判定只看 code !== 0 && code !== null，于是把「正常装更新」写成崩溃 + 排一个必然落空的 10 秒重启。
 *
 * 钉法：剥注释后断源码结构。注释里就写着 `!isQuitting`，不剥会永远假绿。
 *       不钉文案：改措辞不红；删掉 isQuitting 判定 / before-quit 里不置位 → 一定红。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
/** 反向验证用：XNOW_MAIN_JS 指到任一版 main.js（例如改动前的快照），确认这套断言真能红。 */
const SRC = fs.readFileSync(process.env.XNOW_MAIN_JS || path.join(ROOT, 'electron/main.js'), 'utf-8');

/** 把注释替换成等长空白（保留换行与下标），避免注释里的示例代码被当成真代码。 */
function stripComments(s) {
  return s
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/^[ \t]*\/\/[^\n]*/gm, (m) => m.replace(/[^\n]/g, ' '));
}

const CODE = stripComments(SRC);

test('调度器 exit 判定必须排除主动退出（isQuitting），否则装更新时误报「异常退出」', () => {
  const iExit = CODE.indexOf("schedulerProcess.on('exit'");
  assert.notEqual(iExit, -1, '找不到调度器 exit 处理器（schedulerProcess.on(\'exit\')）');
  const seg = CODE.slice(iExit, iExit + 2000);
  assert.match(seg, /code\s*!==\s*0/, 'exit 处理器里应保留 code 判定');
  assert.match(
    seg,
    /code\s*!==\s*0\s*&&\s*code\s*!==\s*null\s*&&\s*!isQuitting/,
    'exit 判定缺 !isQuitting —— 应用主动退出（装更新、托盘退出）时又会被写成「调度器异常退出」，并排一个必然落空的 10 秒重启（2026-12-26 A 机 19:59:26）',
  );
});

test('before-quit 必须先置 isQuitting，上一条判定才有意义', () => {
  const i = CODE.indexOf("app.on('before-quit'");
  assert.notEqual(i, -1, '找不到 app.on(\'before-quit\') 钩子');
  assert.match(
    CODE.slice(i, i + 300),
    /isQuitting\s*=\s*true/,
    'before-quit 里没置 isQuitting=true —— 上面的退出判定会永远看得到 false，误报照旧',
  );
});

test('应用退出时不许再排调度器重启（重启必然落空，还会多拉一个子进程）', () => {
  const iExit = CODE.indexOf("schedulerProcess.on('exit'");
  const seg = CODE.slice(iExit, iExit + 2000);
  const iGuard = seg.indexOf('!isQuitting');
  const iRestart = seg.indexOf('scheduleSchedulerRestart()');
  assert.ok(iGuard > 0 && iRestart > iGuard, 'scheduleSchedulerRestart 必须排在 !isQuitting 判定之内');
});
