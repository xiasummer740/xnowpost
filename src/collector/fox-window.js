// 「程序自己开的浏览器」要不要最小化？
//
// 2026-10-23 真机 A/B 实测（TK01）：
//   - 最小化后视频**照样在播**（currentTime 一路前进，document.hidden=false）；
//   - 但**鼠标点击失效**：同样点「下一页」，可见时换片 ✅，最小化后不换 ❌。
//     （浏览器内核的点击是真机鼠标事件，窗口不可见就点不动）
// 所以：
//   - 只读任务（拉资料、采集读页面）→ 可以最小化，免得开 10 个窗口挡屏幕；
//   - 要点击的任务（养号点赞/翻页、发布上传）→ **绝对不能最小化**，否则什么都点不动。
//
// 用法： minimizeEnvWindow('TK04')  →  true 表示已最小化
import { execFileSync, spawn } from 'node:child_process';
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
 * 浏览器内核的点击走的是**页面内坐标**（相对视口），跟窗口在屏幕哪儿无关。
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

/** 把窗口摆到屏幕正中（调试时用）
 *  `quiet` 供启动期的并行定位循环用：那时窗口还没建好，每 600ms 摸一次会刷满日志。
 */
export function restoreEnvWindow(env, { quiet = false, onText = null } = {}) {
  const name = String(env || '').trim();
  if (!name) return false;
  try {
    const out = execFileSync(
      'powershell',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT.replace('minimize-env.ps1', 'park-env.ps1'), '-Env', name, '-Restore'],
      { encoding: 'utf-8', windowsHide: true, timeout: 15000 },
    );
    const text = String(out || '').trim().replace(/\s+/g, ' ');
    // 2026-12-11 诊断：老板报「YT01 采集时窗口始终不出现」，
    // 光看 `🪟 已拉到最前面` 分不清是真拉到了还是脚本空转，这里把脚本原话打出来。
    if (!quiet) console.log(`  🔎 restore(${name}) → ${text.slice(0, 300)}`);
    // quiet 模式下把脚本原话交给调用方，由它决定要不要打（重试循环里每轮打一行会刷满日志）
    if (typeof onText === 'function') onText(text);
    return /restored\s+[1-9]/.test(String(out || ''));
  } catch (e) {
    if (!quiet) console.log(`  🔎 restore(${name}) 失败 → ${String(e && e.message || e).slice(0, 200)}`);
    return false;
  }
}

/**
 * 「一定要拉回屏幕且抢到前台」—— 2026-12-06 老板实测后新增。
 *
 * 现象：「刚才浏览器窗口没有前置吧，还是我手动点才到前面的」。
 *
 * 两处硬原因，都已修：
 *   ① park-env.ps1 原来无论 park 还是 restore 都带 SWP_NOZORDER + SWP_NOACTIVATE，
 *      窗口只是被挪回 (120,120)，Z 序一点没动 → 压在别的窗口后面；
 *   ② `restoreEnvWindow()` 只在 `openFoxPage` 里调**一次**，而那一刻浏览器进程
 *      可能刚 spawn 出来、主窗口还没建好（MainWindowHandle=0）→ 脚本报 no process found
 *      → 什么都不做，窗口后来自顾自出现在原位。
 *
 * 所以改成重试：窗口一出现就拉回并抢前台，最多试 6 次 / 共约 9 秒。
 * 一旦成功立刻返回，不浪费后面的等待。
 *
 * ⚠️ 老板同时明确：「我需要看其它窗口的时候点一下也还是可以看的」
 *    → 只抢**一次**前台，不是 TopMost 永久置顶。为此加 10 秒节流：
 *    同一个环境 10 秒内重复调用直接跳过，避免登录流程里多次 openFoxPage
 *    把老板正在打字的窗口反复顶掉。
 *
 * @returns {Promise<boolean>} 最终是否成功处理到窗口
 */
const RESTORE_LAST_AT = new Map();
const RESTORE_THROTTLE_MS = 10000;

/**
 * 跟随摆位（**非阻塞**）：起一个常驻 `park-env.ps1 -Restore -Watch <秒>`，
 * 由脚本自己在里面每 150ms 盯一次窗口位置，被内核改回去就立刻摆回正中。
 *
 * 2026-12-11 真机逐帧实测（YT01 真实采集点击，每 300ms 采一次窗口矩形）：
 *   6389ms 18,0,1006,728   ← 窗口一出现就在正中
 *   7243ms 0,0,1024,738    ← **内核按 fingerprint.json 的 screen.avail 把窗口改回左上角满宽**
 *   11220ms 18,0,1006,728  ← 才被摆回来，中间 4 秒老板看得见"跳"
 * 追不上的原因不是策略错，是**进程启动成本**：每次 node 起一个 powershell 要 1.5~2.5 秒
 * （Add-Type 编译 C# + CIM 查进程），而内核改尺寸只要几十毫秒。
 * 所以改成脚本自己循环：一次启动，之后 150ms 一轮。
 *
 * ⚠️ 必须用 spawn 不能用 execFileSync —— 后者会把 Node 事件循环卡死几十秒，
 *    而 `launchAndWait` 正等着这边放行（真试过：卡死后启动流程整个停在原地）。
 *
 * @param {string} env 环境名
 * @param {number} seconds 盯多久（覆盖浏览器启动 + 首屏渲染）
 * @returns {{ done: Promise<boolean>, stop: () => void }}
 */
export function startEnvWindowWatch(env, seconds = 45) {
  const name = String(env || '').trim();
  const sec = Math.max(1, Math.min(180, Number(seconds) || 45));
  if (!name) return { done: Promise.resolve(false), stop: () => {} };
  let child = null;
  let stopped = false;
  let movedCount = 0;
  const done = new Promise((resolve) => {
    try {
      child = spawn(
        'powershell',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT.replace('minimize-env.ps1', 'park-env.ps1'),
          '-Env', name, '-Restore', '-Watch', String(sec)],
        { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
      );
      let buf = '';
      child.stdout.on('data', (d) => {
        buf += String(d);
        const m = buf.match(/moved (\d+)/g);
        if (m) movedCount = Math.max(movedCount, ...[...m].map((s) => Number(String(s).split(' ')[1])));
      });
      child.on('error', () => resolve(false));
      child.on('close', () => {
        if (movedCount > 0) console.log(`  🪟 ${name} 窗口已摆正 ${movedCount} 次（含启动期被内核改回后的纠正）`);
        resolve(movedCount > 0);
      });
    } catch (_) {
      resolve(false);
    }
  });
  const stop = () => {
    if (stopped) return;
    stopped = true;
    // 只通知脚本自己收工是不行的（它在 Start-Sleep 里），直接结束进程；
    // 窗口已经摆好了，杀掉不影响结果。
    try { if (child && child.pid) child.kill(); } catch (_) { /* 已退出 */ }
  };
  return { done, stop };
}

/**
 * 阻塞版：同步等它跑完（给「必须先确保窗口在正中再继续」的场景用）。
 * 跟随模式请用 startEnvWindowWatch，这个只适合小秒数。
 */
export function watchEnvWindow(env, seconds = 10) {
  const name = String(env || '').trim();
  if (!name) return false;
  const sec = Math.max(1, Math.min(60, Number(seconds) || 10));
  try {
    const out = execFileSync(
      'powershell',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT.replace('minimize-env.ps1', 'park-env.ps1'),
        '-Env', name, '-Restore', '-Watch', String(sec)],
      { encoding: 'utf-8', windowsHide: true, timeout: (sec + 25) * 1000 },
    );
    const text = String(out || '').trim().replace(/\s+/g, ' ');
    const moved = (text.match(/moved (\d+)/) || [])[1];
    console.log(`  🪟 ${name} 窗口跟随结束（摆正 ${moved || '0'} 次）`);
    return /restored\s+[1-9]/.test(String(out || ''));
  } catch (e) {
    console.log(`  🔎 watch(${name}) 失败 → ${String(e && e.message || e).slice(0, 200)}`);
    return false;
  }
}

export async function ensureRestored(env, { tries = 6, gapMs = 1500 } = {}) {
  const key = String(env || '').trim();
  if (!key) return false;
  const now = Date.now();
  const last = RESTORE_LAST_AT.get(key) || 0;
  if (now - last < RESTORE_THROTTLE_MS) return true;   // 刚抢过，当成功处理，不再打扰
  const n = Math.max(1, tries);
  let lastText = '';
  for (let i = 0; i < n; i++) {
    // 2026-12-17：重试期间一律 quiet —— 原来每轮打一行 🔎 restore(...)，6 轮就是 6 行噪音
    // （非交互会话里窗口永远拉不到前台，必然刷满屏），老板看到以为出故障。
    // 只留最后一次脚本原话，循环结束后合并成一行。
    if (restoreEnvWindow(key, { quiet: true, onText: (t) => { lastText = t; } })) {
      RESTORE_LAST_AT.set(key, Date.now());
      return true;
    }
    // eslint-disable-next-line no-await-in-loop
    if (i < n - 1) await new Promise((r) => setTimeout(r, gapMs));
  }
  if (lastText) console.log(`  🔎 restore(${key}) 试了 ${n} 次仍未拉到前台（${lastText.slice(0, 140)}）`);
  return false;
}
