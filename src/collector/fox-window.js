// 「程序自己开的浏览器」要不要最小化？
//
// 2026-10-23 真机 A/B 实测（TK01）：
//   - 最小化后视频**照样在播**（currentTime 一路前进，document.hidden=false）；
//   - 但**鼠标点击失效**：同样点「下一页」，可见时换片 ✅，最小化后不换 ❌。
//     （FoxProfile 的点击是真机鼠标事件，窗口不可见就点不动）
// 所以：
//   - 只读任务（拉资料、采集读页面）→ 可以最小化，免得开 10 个窗口挡屏幕；
//   - 要点击的任务（养号点赞/翻页、发布上传）→ **绝对不能最小化**，否则什么都点不动。
//
// 用法： minimizeEnvWindow('TK04')  →  true 表示已最小化
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// 开发：<repo>/src/collector → ../../scripts；打包：app.asar.unpacked/src/collector → ../../scripts
const SCRIPT = path.resolve(HERE, '..', '..', 'scripts', 'minimize-env.ps1');

export function minimizeEnvWindow(env) {
  const name = String(env || '').trim();
  if (!name) return false;
  try {
    const out = execFileSync(
      'powershell',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT, '-Env', name],
      { encoding: 'utf8', timeout: 15000, windowsHide: true },
    );
    return /minimized \d+/.test(String(out || '')) && !/minimized 0/.test(String(out || ''));
  } catch {
    // 最小化失败绝不能影响任务本身
    return false;
  }
}

/**
 * 把环境窗口"停"到屏幕外（后台模式的核心）。
 *
 * 2026-11-14 祥哥：「现在跑任务是要打开浏览器就会影响我正常操作电脑」。
 *
 * 为什么不用最小化：2026-10-23 真机 A/B 实测过，**最小化后鼠标点击不生效**
 * （养号点「下一条」换不了片），所以发布/养号这类要点要点击的任务一直没敢缩窗口，
 * 于是它们开窗口时就挡屏幕。
 *
 * 移到屏幕外就没这个矛盾：窗口仍是"正常显示"状态（IsIconic=false），
 * FoxProfile 的点击走的是**页面内坐标**（相对视口），跟窗口在屏幕哪儿无关。
 * 2026-11-14 实测：park 之后视频正常播、点「Like」按钮生效 ✅。
 * 顺带加 WS_EX_TOOLWINDOW，任务栏也不留按钮。
 *
 * @returns {boolean} 是否成功（找不到窗口/权限不足都返回 false，不抛）
 */
export function parkEnvWindow(env) {
  const name = String(env || '').trim();
  if (!name) return false;
  try {
    const out = execFileSync(
      'powershell',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT.replace('minimize-env.ps1', 'park-env.ps1'), '-Env', name],
      { encoding: 'utf-8', windowsHide: true, timeout: 15000 },
    );
    return /parked\s+[1-9]/.test(String(out || ''));
  } catch {
    return false;
  }
}

/**
 * 「一定要停在屏幕外」—— park 之后复查，必要就再停一次（2026-11-15 真机）。
 *
 * 现象：`parkEnvWindow()` 返回 true（脚本报 parked 1），但窗口随后自己回到 (120,120)
 * —— Firefox 启动过程里会把自己的窗口摆到默认位置，把刚 park 的位置盖掉。
 * 结果祥哥看到「后台模式开着，浏览器却在桌面上」。
 *
 * 做法：park 一次 → 等 1.2 秒 → 再 park（脚本只挑"在屏幕内"的窗口，幂等）→ 最多 3 次。
 * @returns {Promise<boolean>} 最后一次是否真的停到了屏幕外
 */
export async function ensureParked(env, { tries = 3, gapMs = 1200 } = {}) {
  let ok = false;
  for (let i = 0; i < Math.max(1, tries); i++) {
    ok = parkEnvWindow(env);
    // eslint-disable-next-line no-await-in-loop
    if (i < tries - 1) await new Promise((r) => setTimeout(r, gapMs));
  }
  return ok;
}

/** 把窗口找回屏幕（调试时用） */
export function restoreEnvWindow(env) {
  const name = String(env || '').trim();
  if (!name) return false;
  try {
    const out = execFileSync(
      'powershell',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT.replace('minimize-env.ps1', 'park-env.ps1'), '-Env', name, '-Restore'],
      { encoding: 'utf-8', windowsHide: true, timeout: 15000 },
    );
    return /restored\s+[1-9]/.test(String(out || ''));
  } catch {
    return false;
  }
}