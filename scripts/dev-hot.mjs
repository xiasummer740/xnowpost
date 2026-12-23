/**
 * 开发热更新一键启动（改完存盘，界面 1 秒内就是新效果）
 *
 * 用法：npm run dev:hot
 *
 * 它做三件事：
 *   1. 起 Vite 开发服务器（127.0.0.1:5173）
 *   2. 等它就绪后起 Electron（未打包时 main.js 会自动连 5173，见 electron/main.js:690）
 *   3. 盯着主进程代码，一改就整棵进程树杀掉重起
 *
 * 两类改动分别怎么生效：
 *   - 界面（src/renderer/**）：Vite HMR 直接热替换，约 0.3 秒，连刷新都不用，Electron 不重启
 *   - 主进程 / 引擎（electron/**、src 其他目录）：自动重启 Electron，约 2 秒
 *
 * 为什么不用 concurrently + nodemon（全网最常见的写法）：
 *   Electron 会 spawn 子进程（调度器 node、xray、FoxProfile 等）。nodemon 只 kill
 *   它自己的直接子进程，残留子进程会继续握着单实例锁的句柄，新实例
 *   app.requestSingleInstanceLock() 返回 false → 静默 app.quit()，退出码 0、无任何
 *   日志，看起来就是「点了没反应」。2026-12-01 25 分钟排查实际踩过这个坑。
 *   这里一律 taskkill /F /T 杀整棵树，保证锁一定释放。
 */
import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NODE = process.execPath;
const VITE_PORT = 5173;

/**
 * 开发版专属的 Chromium profile 目录。
 *
 * 为什么要单独一份：Electron 的单实例锁挂在这份 userData 上，而安装版用的也是
 * %APPDATA%/xnowpost。两者共用一份 → 谁先起谁独占，另一个报
 * `Lock file can not be created! Error code: 5` 然后退出。
 *
 * 分开放之后，安装版可以一直开着跑定时任务，开发版同屏看效果，互不打扰。
 *
 * 注意这不影响业务数据：electron/main.js:9008 只在 app.isPackaged 时才把
 * DATA_DIR 指到 userData，开发版一律读项目根目录（config/user.json、output 等
 * 都还在原位）。
 */
const DEV_PROFILE = path.join(ROOT, '.dev-profile');

const C = {
  reset: '\x1b[0m', dim: '\x1b[2m', bold: '\x1b[1m',
  red: '\x1b[31m', green: '\x1b[32m', yellow: '\x1b[33m', cyan: '\x1b[36m',
};
const ts = () => new Date().toTimeString().slice(0, 8);
const log = (tag, msg, color = C.cyan) =>
  console.log(`${C.dim}${ts()}${C.reset} ${color}${tag}${C.reset} ${msg}`);

let viteProc = null;
let electronProc = null;
let restarting = false;
let watchers = [];
let restartTimer = null;
let electronStartedAt = 0;

/* ------------------------------------------------------------------ */
/* 1. 前置检查：安装版开着的话必须先关，否则单实例锁会把 dev 版挡掉      */
/* ------------------------------------------------------------------ */
function installedRunning() {
  const r = spawnSync('tasklist', ['/FI', 'IMAGENAME eq XNOWPost.exe', '/NH'], {
    encoding: 'utf8', windowsHide: true,
  });
  return /XNOWPost\.exe/i.test(r.stdout || '');
}

/* ------------------------------------------------------------------ */
/* 2. 杀整棵进程树                                                     */
/* ------------------------------------------------------------------ */
function killTree(pid) {
  if (!pid) return;
  // /T 连子孙进程一起杀，/F 强制。不加 /T 就会留下握着锁的子进程。
  spawnSync('taskkill', ['/F', '/T', '/PID', String(pid)], { windowsHide: true });
}

/* ------------------------------------------------------------------ */
/* 3. 等端口起来                                                       */
/* ------------------------------------------------------------------ */
// 复用端口前的校验：抓首页看有没有 Vite 客户端的标记
async function isOurVite(port) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(1500) });
    if (!r.ok) return false;
    return (await r.text()).includes('/@vite/client');
  } catch { return false; }
}

function waitPort(port, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve) => {
    const tryOnce = () => {
      const sock = net.connect({ host: '127.0.0.1', port });
      sock.setTimeout(600);
      sock.once('connect', () => { sock.destroy(); resolve(true); });
      const fail = () => { sock.destroy(); Date.now() > deadline ? resolve(false) : setTimeout(tryOnce, 250); };
      sock.once('error', fail);
      sock.once('timeout', fail);
    };
    tryOnce();
  });
}

/* ------------------------------------------------------------------ */
/* 4. 起 Electron                                                      */
/* ------------------------------------------------------------------ */
function startElectron() {
  // ⚠️ 必须清掉 ELECTRON_RUN_AS_NODE：
  //    该变量为 1 时，electron.exe 会以纯 Node.js 模式运行，require('electron')
  //    只返回可执行文件路径字符串，于是 `app` 是 undefined，main.js 顶层
  //    app.requestSingleInstanceLock() 直接抛 TypeError → 静默退出、退出码 0、
  //    没有任何日志，看起来完全像「点了没反应」。
  //    2026-12-01 排查 25 分钟才定位：外部终端（DSH / WorkBuddy）会把该变量
  //    注入子进程，双击启动则不会，所以症状时有时无。
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_NO_ATTACH_CONSOLE;
  // 让 main.js 连 Vite（否则它在 dist/index.html 存在时永远加载旧产物，HMR 白等）
  env.XNOW_DEV_SERVER = '1';

  // 未打包时 main.js 走 loadURL('http://localhost:5173')
  // --remote-debugging-port：给自动化验收用（Playwright connectOverCDP 连 9222）。
  // 浏览器直连 5173 只会看到「需要桌面版」——界面检测 window.xnowpost 不存在就锁，
  // 必须连真实的 Electron 渲染进程才能看到带数据的界面。2026-12-01 加。
  electronProc = spawn(
    NODE,
    [
      './node_modules/electron/cli.js', '.',
      `--user-data-dir=${DEV_PROFILE}`,
      '--remote-debugging-port=' + (process.env.CDP_PORT || '9222'),
      '--use-gl=swiftshader', '--no-sandbox',
    ],
    { cwd: ROOT, stdio: 'inherit', windowsHide: true, env },
  );
  electronProc.on('exit', (code, signal) => {
    if (restarting) return;              // 我们自己杀的，不算意外
    if (code === 0 && !signal) {
      log('electron', '已退出（正常关闭窗口）', C.yellow);
    } else {
      log('electron', `已退出 code=${code} signal=${signal}`, C.red);
    }
    shutdown(0);
  });
  log('electron', `已启动（${C.bold}窗口标题会是「XNOWPost (开发版)」${C.reset}以便和安装版区分）`, C.green);
  electronStartedAt = Date.now();
}

/* ------------------------------------------------------------------ */
/* 5. 主进程改动 → 重启 Electron（前端改动走 HMR，不重启）              */
/* ------------------------------------------------------------------ */
function restartElectron(reason) {
  // 刚启动的 2.5 秒内忽略文件事件：Electron 起来时会碰到自己的 preload/main，
  // fs.watch 会误报一次，导致「刚开就重启」的死循环。
  if (Date.now() - electronStartedAt < 2500) return;
  if (restartTimer) clearTimeout(restartTimer);
  // 300ms 防抖：一次保存常触发多个 fs 事件
  restartTimer = setTimeout(() => {
    if (!electronProc || restarting) return;
    log('watch', `${reason} → 重启 Electron`, C.yellow);
    restarting = true;
    const pid = electronProc.pid;
    killTree(pid);
    setTimeout(() => {
      restarting = false;
      startElectron();
    }, 700);
  }, 300);
}

function watchMainProcess() {
  // 只盯主进程会 import 的地方。src/renderer 交给 Vite HMR，重启反而更慢。
  const targets = [
    path.join(ROOT, 'electron'),
    path.join(ROOT, 'src', 'engine'),
    path.join(ROOT, 'src', 'publisher'),
    path.join(ROOT, 'src', 'collector'),
    path.join(ROOT, 'src', 'platforms'),
    path.join(ROOT, 'src', 'proxy'),
    path.join(ROOT, 'src', 'analyzer'),
  ];
  // src 根目录下的 .js（scheduler.js / paths.js / db.js 等）
  const srcRoot = path.join(ROOT, 'src');

  const relevant = (file) => {
    if (!file) return false;
    if (/[\\/](dist|output|node_modules|\.snapshot|release)[\\/]/.test(file)) return false;
    if (file.endsWith('~') || file.endsWith('.tmp') || file.endsWith('.log')) return false;
    if (path.dirname(file) === srcRoot) return /\.(m?js|json)$/.test(file);
    return /\.(m?js|json)$/.test(file);
  };

  for (const dir of targets) {
    if (!fs.existsSync(dir)) continue;
    try {
      const w = fs.watch(dir, { recursive: true }, (_e, name) => {
        const full = name ? path.join(dir, name.toString()) : dir;
        if (relevant(full)) restartElectron(path.relative(ROOT, full));
      });
      watchers.push(w);
    } catch (e) {
      log('watch', `无法监听 ${path.relative(ROOT, dir)}：${e.message}`, C.red);
    }
  }
  // src 根目录单独盯（非递归）
  try {
    const w = fs.watch(srcRoot, (_e, name) => {
      if (!name) return;
      const full = path.join(srcRoot, name.toString());
      if (fs.statSync(full, { throwIfNoEntry: false })?.isDirectory()) return;
      if (relevant(full)) restartElectron(path.relative(ROOT, full));
    });
    watchers.push(w);
  } catch { /* 忽略 */ }

  log('watch', `已监听 ${watchers.length} 个目录（界面改动走 HMR，不重启）`, C.green);
}

/* ------------------------------------------------------------------ */
/* 6. 收尾                                                             */
/* ------------------------------------------------------------------ */
function shutdown(code = 0) {
  for (const w of watchers) { try { w.close(); } catch { /* 忽略 */ } }
  watchers = [];
  if (restartTimer) clearTimeout(restartTimer);
  if (electronProc) killTree(electronProc.pid);
  if (viteProc) killTree(viteProc.pid);
  process.exit(code);
}

process.on('SIGINT', () => { console.log(''); log('退出', '正在清理…', C.yellow); shutdown(0); });
process.on('SIGTERM', () => shutdown(0));

/* ------------------------------------------------------------------ */
/* 主流程                                                              */
/* ------------------------------------------------------------------ */
(async () => {
  console.log(`${C.bold}XNOWPost 开发热更新${C.reset}  ${C.dim}(Ctrl+C 退出)${C.reset}\n`);

  if (installedRunning()) {
    console.log(`${C.yellow}提示：安装版 XNOWPost.exe 正在运行。${C.reset}`);
    console.log(`  开发版用的是独立 profile（.dev-profile），两者可以同时开着，互不影响。`);
    console.log(`  只是两边数据目录不同：安装版读 %APPDATA%/xnowpost，开发版读项目根目录。\n`);
  }

  const viteReady = await (async () => {
    // 端口已被占（上次没退干净）就直接复用 —— 但必须先确认对面真是 Vite。
    // 只看端口通不通等于「谁占住就信谁」：任意本地进程抢注 5173 就能让开发版窗口
    // 加载它的页面，而那个窗口带着完整的 preload 桥（electron/main.js:811 想防的就是这个）。
    if (await isOurVite(VITE_PORT)) {
      log('vite', `:${VITE_PORT} 已是 Vite 服务，直接复用`, C.yellow);
      return true;
    }
    if (await waitPort(VITE_PORT, 300)) {
      log('vite', `:${VITE_PORT} 被别的进程占着（不是 Vite），中止：不把带 preload 的窗口交给不受控页面`, C.red);
      return false;
    }
    log('vite', `启动开发服务器 :${VITE_PORT} …`);
    viteProc = spawn(
      NODE,
      ['./node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(VITE_PORT), '--strictPort'],
      { cwd: ROOT, stdio: 'inherit', windowsHide: true },
    );
    return await waitPort(VITE_PORT, 30000);
  })();

  if (!viteReady) {
    log('vite', `:${VITE_PORT} 起不来，中止`, C.red);
    shutdown(1);
    return;
  }
  log('vite', `已就绪 → http://127.0.0.1:${VITE_PORT}`, C.green);

  startElectron();
  watchMainProcess();

  console.log(`\n${C.dim}──────── 改完直接存盘 ────────${C.reset}`);
  console.log(`${C.cyan}界面${C.reset}  src/renderer/**      热替换 ~0.3 秒，不用刷新`);
  console.log(`${C.cyan}逻辑${C.reset}  electron/**、src/**  自动重启 ~2 秒`);
  console.log(`${C.dim}──────────────────────────────${C.reset}\n`);
})();
