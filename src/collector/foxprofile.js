/**
 * 浏览器内核浏览器桥接
 *
 * 浏览器内核是 Firefox（Camoufox）内核，没有 CDP 端口，Playwright 的
 * connectOverCDP() 用不上。但采集器实际只用到 page 的三个方法
 * （goto / waitForTimeout / evaluate），所以这里做一个"假 page"，
 * 把调用翻译成浏览器内核的 HTTP 接口，采集器代码一行都不用改。
 *
 * 接口对照：
 *   page.goto(url)        → POST /browser/{name}/page/navigate
 *   page.evaluate(fn)     → POST /browser/{name}/page/evaluate
 *   page.waitForTimeout() → 本地 sleep（无需请求浏览器）
 */
import axios from 'axios';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { captureLaunchFailure, truncateValue } from './launch-diagnostics.js';
import { ensureOcclusionPrefs } from './fox-prefs.js';
// 内核数据目录 / API 根地址统一解析（2026-12-01 审查 P0-1：不再写死 E:/software）
import { resolveFoxDataDir, resolveFoxApiBase } from '../paths.js';

const DEFAULT_BASE = resolveFoxApiBase();
const NAME_SEG = (name) => encodeURIComponent(String(name || ''));

/** 浏览器内核的 camoufox_data 目录（每个环境一个子目录） */
function foxDataDir() {
  return resolveFoxDataDir();
}

/** 接口地址（配置里可覆盖，默认本机 8000 端口） */
export function foxBase(base) {
  return String(base || process.env.FOXPROFILE_API || DEFAULT_BASE).replace(/\/+$/, '');
}

async function call(base, path, { method = 'GET', body, timeout = 60000 } = {}) {
  const url = `${foxBase(base)}${path}`;
  try {
    const resp = await axios.request({
      url,
      method,
      data: body,
      timeout,
      headers: { 'Content-Type': 'application/json' },
      validateStatus: () => true,
    });
    return resp.data;
  } catch (e) {
    // 2026-12-05 修正：以前 ECONNREFUSED 和 ECONNABORTED（请求超时）共用一句
    // 「浏览器内核没启动，去点启动服务」—— 内核明明在跑、只是这次请求超时，也这么报，
    // 结果把人指去点一个已经在跑的服务（当天 02/03/05 号就被这么误诊了）。
    if (e.code === 'ECONNREFUSED') {
      throw new Error('浏览器内核没启动（本机 8000 端口连不上），请到「环境」页点「启动服务」');
    }
    if (e.code === 'ECONNABORTED' || e.code === 'ETIMEDOUT') {
      throw new Error(`浏览器内核 ${Math.round((timeout || 60000) / 1000)} 秒没响应（内核在跑，是这次请求超时）：${path}`);
    }
    throw new Error(`浏览器内核接口失败 ${path}: ${e.message}`);
  }
}

/**
 * 确保浏览器内核在跑：探不通就自己把服务拉起来，然后等它就绪。
 *
 * 为什么要有它（2026-10-24 真实事故）：浏览器内核没有托盘，夜里自己退出/被关掉之后，
 * 02:00 那轮养号 0/10、早上 08:30–09:15 十轮发布全部「浏览器内核未运行」，
 * 10:00 采集也全废 —— 而引擎那边已经把视频生成完了（钱花了，东西没发出去）。
 * 调度器是独立进程，应用启动时的守护管不到它，所以每个"要开环境"的入口都得自己兜住。
 *
 * 返回 true = API 可用（原本就在跑，或刚被拉起来）。
 */
let _lastAutoStart = 0;
export async function ensureFoxProfile(base, { waitSeconds = 90 } = {}) {
  const alive = async () => {
    try {
      await call(base, '/browser', { timeout: 3000 });
      return true;
    } catch (_) {
      return false;
    }
  };

  if (await alive()) return true;

  // 多个账号/多轮任务会连着调，60 秒内只拉起一次，别把界面开成一堆
  if (Date.now() - _lastAutoStart > 60000) {
    _lastAutoStart = Date.now();
    try {
      const { spawn, execFileSync } = await import('node:child_process');
      const path = await import('node:path');
      const { resolveCodeRoot } = await import('../paths.js');
      const script = path.join(resolveCodeRoot(), 'scripts', 'foxprofile-guard.ps1');
      if (fs.existsSync(script)) {
        console.log('  🧩 浏览器内核没在运行 → 自动拉起（约 10 秒）');
        const child = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script], {
          windowsHide: true,
          detached: false,
          stdio: 'ignore',
        });
        child.unref?.();
      } else {
        console.warn('  ⚠️ 找不到 scripts/foxprofile-guard.ps1，无法自动拉起浏览器内核');
      }
    } catch (e) {
      console.warn(`  ⚠️ 自动拉起浏览器内核失败: ${e.message}`);
    }
  }

  const rounds = Math.max(1, Math.ceil(waitSeconds / 2));
  for (let i = 0; i < rounds; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    if (await alive()) {
      console.log('  ✅ 浏览器内核已就绪（自动拉起）');
      return true;
    }
  }
  return false;
}

/** 健康检查 */
export async function foxHealth(base) {
  return call(base, '/health', { timeout: 5000 });
}

/** 环境列表 */
export async function listFoxProfiles(base) {
  const d = await call(base, '/profiles', { timeout: 10000 });
  return d?.profiles || [];
}

/** 当前正在运行的环境名列表 */
export async function foxRunning(base) {
  const d = await call(base, '/browser', { timeout: 10000 });
  return d?.running || [];
}

/**
 * 启动指定环境（wait=true 等到浏览器真正可用）
 *
 * focus=false：程序自动启动的浏览器不抢前台焦点，免得定时任务半夜把窗口弹到最前面。
 * 想看着它跑就传 focus=true（或直接在浏览器内核界面里点「启动」）。
 */
export async function foxLaunch(name, base, { focus = false } = {}) {
  if (!name) throw new Error('未指定浏览器环境名');
  /**
   * 每次启动前补一次遮挡 pref（幂等、几毫秒）。
   * 2026-12-09 实测 22 个环境里 15 个没配这两行 —— 窗口被别的程序挡住时
   * 页面就停住不动（老板原话：「没有在最上层的时候页面是没有动，没有打开的」）。
   * 挂在 launch 前而不是靠一次性脚本，新建的环境也自动带上。
   */
  try {
    const r = ensureOcclusionPrefs(foxDataDir(), name);
    if (r.added) console.log(`  🪟 ${name}：已补遮挡 pref（窗口被挡住也继续跑）`);
  } catch (_) {
    /* user.js 写不进去不该挡住启动，浏览器照样能开 */
  }
  const q = `wait=true${focus ? '&focus=true' : '&focus=false'}`;
  const res = await call(base, `/browser/${NAME_SEG(name)}/launch?${q}`, {
    method: 'POST',
    timeout: 180000,
  });
  return res;
}

/** 关闭指定环境 */
export async function foxStop(name, base) {
  if (!name) return { success: false };
  return call(base, `/browser/${NAME_SEG(name)}/stop`, { method: 'POST', timeout: 90000 });
}

/**
 * 页面通道真的就绪了吗？—— **这是"能不能用"的唯一判据**。
 *
 * ⚠️ 2026-10-29 事故（14:00 那轮养号 6/11 全废）：
 * `/browser` 返回的 running 只代表**进程还活着**。浏览器内核内部还要等浏览器把
 * 控制通道登记上（`self._controls[name] = (port, token)`），这之前任何页面动作都返回
 * `503 {"detail":"Browser is still starting"}`。
 * 旧版 launchAndWait 一看 running 里有它就当成功 → 第一个页面动作立刻 503
 * → TK06–TK11 六个号整轮被判「养号失败：Browser is still starting」，
 * 而浏览器其实 20 秒后就完全可用了。
 *
 * 探针用 `GET /page/tabs`：它必须走控制通道，通得回来才算真就绪（不打开新页、不改状态）。
 */
export async function foxPageReady(name, base) {
  try {
    const d = await call(base, `/browser/${NAME_SEG(name)}/page/tabs`, { timeout: 5000 });
    if (!d) return false;
    const bad = String(d.detail || d.message || '');
    if (/still starting|not running|未运行|启动中/i.test(bad)) return false;
    if (d.success === false) return false;
    return Array.isArray(d.tabs);
  } catch (_) {
    return false;
  }
}

/**
 * 硬重置一个"卡住的启动"：停环境 → （还在 running 就）按 profile 路径杀残留 camoufox
 * → 删掉 Firefox 的 `parent.lock` → 让调用方重新 launch。
 *
 * ⚠️ 2026-10-30 实测（这功能就是为它写的）：12:23 / 12:26 / 12:30 连续三次启动 TK02
 * 都卡在 `BrowserType.launch_persistent_context: Timeout 180000ms exceeded` ——
 * 窗口开出来了、`/browser` 说 running，但控制通道 150 秒都不登记，任何页面动作都是
 * 503 `Browser is still starting`。原因是前一次失败留下的 camoufox / runner.py 进程
 * 还在占着这个 profile（`parent.lock` 也在），新的 Firefox 起不来。
 * 手工清掉残留进程 + 删 lock 之后，同样的 launch **10.1 秒**就绪。
 *
 * 只在"等了很久还不就绪"这条路上调用，正常启动完全不受影响。
 */
export async function foxHardReset(name, base, { waitMs = 6000 } = {}) {
  const out = { stopped: false, killed: 0, lockRemoved: false };
  if (!name) return out;
  try {
    await foxStop(name, base);
    out.stopped = true;
  } catch (_) { /* 停不掉也继续往下清 */ }
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 500));
    let running = [];
    try {
      running = await foxRunning(base);
    } catch (_) {
      break;
    }
    if (!running.includes(name)) break;
  }
  let stillRunning = false;
  try {
    stillRunning = (await foxRunning(base)).includes(name);
  } catch (_) { /* 查不到就当没在跑 */ }
  if (stillRunning) out.killed = await killCamoufoxFor(name);
  // Firefox 的 profile 锁：进程被强杀后不会自己清，留着会让下一次启动永远等不到握手
  try {
    const lock = path.join(foxDataDir(), String(name), 'parent.lock');
    if (fs.existsSync(lock)) {
      fs.rmSync(lock, { force: true });
      out.lockRemoved = true;
    }
  } catch (_) { /* 删不掉就交给下一次尝试 */ }
  return out;
}

/** 按命令行里的 profile 路径杀掉某个环境残留的 camoufox（只杀这一个环境，别误伤） */
async function killCamoufoxFor(name) {
  if (process.platform !== 'win32') return 0;
  const seg = String(name).replace(/['"]/g, '');
  const ps = [
    `$n='${seg}';`,
    "$p = Get-CimInstance Win32_Process -Filter \"Name='camoufox.exe'\" |",
    "  Where-Object { $_.CommandLine -and $_.CommandLine -match [regex]::Escape(\"camoufox_data\\\" + $n) };",
    'foreach ($x in $p) { try { Stop-Process -Id $x.ProcessId -Force -ErrorAction Stop; $c++ } catch {} }',
    'if ($c) { Write-Output $c }',
  ].join(' ');
  return await new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps],
      { windowsHide: true, timeout: 20000 },
      (err, stdout) => resolve(err ? 0 : (Number(String(stdout).trim()) || 0)));
  });
}

/**
 * 这次的失败是不是"启动超时"这一类（卡住的 profile）？
 *
 * 只认超时/还在启动 —— 别把 `Launch failed: cannot start browser`（配置/环境问题）
 * 也算进来：那种清理一百遍也没用，应该立刻把错误抛给调用方。
 */
function isLaunchTimeout(d) {
  if (!d || d.success !== false) return false;
  const m = String(d.message || d.detail || '');
  return /timeout|timed out|still starting|starting up/i.test(m);
}

/** 把"LAUNCH_FAILED: TimeoutError: … Timeout 180000ms exceeded"缩成一行好读的 */
function brief(msg, max = 60) {
  const s = String(msg || '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

/**
 * 这次失败是不是"代理不可达"？
 *
 * ⚠️ 2026-11-21 实测（12:10 那轮，TK03）：浏览器内核返回
 * `Launch failed: ProxyUnreachable: no internet connection through proxy 127.0.0.1:1082`
 * —— 代理内核抖了三十秒，浏览器就起不来。旧代码把它归进「其它真失败」立刻返回，
 * 一个号白丢（11 个号里 1 个 = 一轮少发 1 条，还占掉预算）。
 * 代理抖动是**暂时的**，等它就绪再重开基本都能成，所以单独认这一类。
 */
export function isProxyUnreachable(d) {
  if (!d || d.success !== false) return false;
  const m = String(d.message || d.detail || '');
  return /ProxyUnreachable|no internet connection through proxy|proxy.*not reachable/i.test(m);
}

/**
 * 从错误文本里抠出代理端口。
 * 实测格式：`no internet connection through proxy 127.0.0.1:1082`
 * 抠不到就用 `XNOWPOST_PROXY_PORT`，再不行用 1082（本机默认）。
 */
export function proxyPortFromMessage(msg, fallback = 1082) {
  const m = String(msg || '').match(/proxy\s+[\d.]*:(\d{2,5})/i);
  if (m) {
    const n = Number(m[1]);
    if (Number.isInteger(n) && n > 0 && n < 65536) return n;
  }
  const env = Number(process.env.XNOWPOST_PROXY_PORT);
  if (Number.isInteger(env) && env > 0 && env < 65536) return env;
  return fallback;
}

/** 代理端口开着没（TCP 连一下，不依赖 electron 的 net 模块） */
export function proxyPortOpen(port, { host = '127.0.0.1', timeoutMs = 1500 } = {}) {
  return new Promise((resolve) => {
    const sock = new net.Socket();
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      try { sock.destroy(); } catch (_) { /* 关不掉就算了 */ }
      resolve(ok);
    };
    sock.setTimeout(timeoutMs);
    sock.once('connect', () => finish(true));
    sock.once('timeout', () => finish(false));
    sock.once('error', () => finish(false));
    try { sock.connect(port, host); } catch (_) { finish(false); }
  });
}

/**
 * 等代理端口就绪。返回 { ok, waitedMs, probes }。
 *
 * 只探 TCP 端口（毫秒级），不在这里发真实 HTTP —— 拉环境本身会验证连通性，
 * 多打一次外网只是多花时间。
 */
export async function waitProxyReady(port, { maxMs = 120000, pollMs = 5000, host = '127.0.0.1' } = {}) {
  const t0 = Date.now();
  let probes = 0;
  for (;;) {
    probes += 1;
    if (await proxyPortOpen(port, { host })) {
      return { ok: true, waitedMs: Date.now() - t0, probes };
    }
    if (Date.now() - t0 >= maxMs) {
      return { ok: false, waitedMs: Date.now() - t0, probes };
    }
    await new Promise((r) => setTimeout(r, pollMs));
  }
}


/**
 * 启动环境，等它**真的能用**（不是"进程起来了"）。
 *
 * ⚠️ 2026-10-20 23:31 实测：`launch?wait=true` 仍可能立刻返回
 * `{"success":false,"message":"Browser is still starting"}`，或者等满
 * `FOXPROFILE_LAUNCH_TIMEOUT`（默认 90s）后返回 202 + `"Browser for 'X' is still starting"`
 * —— 上一步刚 stop 掉别的环境时，Camoufox 还在收尾，下一个环境就抢不到。
 * 旧代码把"进程在 running 列表里"当成就绪，于是第一个页面动作直接撞 503（见 foxPageReady）。
 * 现在统一等 `foxPageReady` 通过才返回，调用方拿到的一定是能点能读的浏览器。
 * 2026-10-22 起发布/采集/养号都走这一个函数，别再各写一份。
 *
 * @param {number} readySeconds 等页面通道就绪的上限（默认 150s：留够 11 个号串行的余量）
 * @param {number} pollMs 轮询间隔（单测里调小，别真等 2 秒）
 */
export async function launchAndWait(name, base, { focus = false, readySeconds = 150, pollMs = 2000, hardResetAfterMs = 60000 } = {}) {
  let d = await foxLaunch(name, base, { focus }).catch((e) => ({ success: false, message: e.message }));

  // 「启动超时」这一类失败 = 卡住的 profile（残留 camoufox / runner 占着，parent.lock 还在）。
  // ⚠️ 2026-10-30 20:18 实测：TK09/TK10 各自耗满浏览器内核的 180 秒超时后才报
  // `LAUNCH_FAILED: ... Timeout 180000ms exceeded` —— 这场等待把整个就绪窗口都吃掉了，
  // 而旧代码把这类失败当"真失败"直接返回，于是整轮判「没养成」。
  // 现在先清理（停环境 + 杀该环境残留 camoufox + 删 parent.lock）再重开**一次**。
  if (isLaunchTimeout(d)) {
    console.log(`  🔧 ${name} 启动超时（${brief(d && d.message)}）—— 清理残留进程和 profile 锁后重开一次`);
    const r = await foxHardReset(name, base).catch(() => null);
    console.log(`  🧹 已停环境${r && r.killed ? `、杀掉 ${r.killed} 个残留 camoufox` : ''}`
      + `${r && r.lockRemoved ? '、删掉 parent.lock' : ''}，重新启动`);
    d = await foxLaunch(name, base, { focus }).catch((e) => ({ success: false, message: e.message }));
  }
  // 「代理不可达」是暂时性的（代理内核抖了一下），别把它当环境坏了：
  // 先等端口就绪（最多 120 秒），通了再重开一次。2026-11-21 TK03 就是这么白丢的。
  if (isProxyUnreachable(d)) {
    const port = proxyPortFromMessage(d.message);
    const waitMs = Number(process.env.XNOWPOST_PROXY_WAIT_MS) || 120000;
    console.log(`  🔌 ${name} 启动失败：代理 ${port} 不通（${brief(d.message)}）`
      + ` —— 等代理就绪（最多 ${Math.round(waitMs / 1000)} 秒）后重开一次`);
    const w = await waitProxyReady(port, { maxMs: waitMs }).catch(() => ({ ok: false, waitedMs: 0, probes: 0 }));
    if (w.ok) {
      console.log(`  ✅ 代理 ${port} 已就绪（等了 ${Math.round(w.waitedMs / 1000)} 秒，探测 ${w.probes} 次），重新启动 ${name}`);
      d = await foxLaunch(name, base, { focus }).catch((e) => ({ success: false, message: e.message }));
    } else {
      return {
        success: false,
        message: `代理 ${port} 不通（等了 ${Math.round(w.waitedMs / 1000)} 秒仍未就绪）：${brief(d.message, 80)}`
          + ' —— 代理内核挂了，这一轮跳过它',
      };
    }
  }
  // 其它真失败（端口/配置/环境不存在）立刻报，别拿 150 秒去等一个起不来的东西
  if (d && d.success === false && !isLaunchTimeout(d) && !isProxyUnreachable(d)) return d;
  if (await foxPageReady(name, base)) return { success: true };

  // 就绪窗口从"启动动作返回之后"开始算：启动本身可能已经等了 180 秒
  const t0 = Date.now();
  console.log(`  ⏳ ${name} 进程已起、页面通道还没就绪，等它（最多 ${readySeconds} 秒）...`);
  let relaunched = 0;
  let hardResetDone = false;
  while (Date.now() - t0 < readySeconds * 1000) {
    await new Promise((r) => setTimeout(r, pollMs));
    if (await foxPageReady(name, base)) {
      console.log(`  ✅ ${name} 已就绪（等了 ${Math.round((Date.now() - t0) / 1000)} 秒）`);
      return { success: true };
    }
    // 「进程在、控制通道一直不上来」= 卡住的启动（残留进程占着 profile），清理后重开一次。
    // 只做一次，别把就绪窗口全花在反复清理上。
    if (!hardResetDone && Date.now() - t0 > hardResetAfterMs) {
      hardResetDone = true;
      console.log(`  🔧 ${name} 的页面通道 ${Math.round(hardResetAfterMs / 1000)} 秒没上来 —— 清理残留进程和 profile 锁后重开`);
      const r = await foxHardReset(name, base).catch(() => null);
      console.log(`  🧹 已停环境${r && r.killed ? `、杀掉 ${r.killed} 个残留 camoufox` : ''}`
        + `${r && r.lockRemoved ? '、删掉 parent.lock' : ''}，重新启动`);
      try {
        await foxLaunch(name, base, { focus });
      } catch (_) { /* 继续等到超时 */ }
      continue;
    }
    // 进程根本没在跑（被上一轮的 stop 挤掉了）→ 补一次 launch，最多 3 次
    if (relaunched < 3 && Date.now() - t0 > 8000) {
      let running = [];
      try {
        running = await foxRunning(base);
      } catch (_) { /* 查不到就继续等 */ }
      if (!running.includes(name)) {
        relaunched++;
        /**
         * 2026-12-09：补启动前先清残留。
         * `/browser` 里没有它 ≠ 进程死了 —— camoufox 主进程可能还在（没登记到 running，
         * 或者登记已摘但进程还没退）。这时直接再 launch 一份，桌面上就是两个窗口。
         */
        try {
          const pids = await countCamoufoxFor(name);
          if (pids) {
            const killed = await killCamoufoxFor(name);
            console.log(`  🧹 ${name} 不在运行列表里但还有 ${pids} 个浏览器进程 → 清掉 ${killed} 个再补启动`);
            await waitCamoufoxGone(name);
          }
        } catch (_) { /* 清理失败就照常补启动，别把这一轮拖死 */ }
        console.log(`  🔄 ${name} 不在运行列表里，补启动一次（第 ${relaunched} 次）`);
        try {
          await foxLaunch(name, base, { focus });
        } catch (_) { /* 继续等 */ }
      }
    }
  }
  // 2026-11-02 14:00 那轮 TK01/TK02 就死在这里，事后**一点证据都没有**（只有这一行文案）。
  // 现在超时那一刻把 HTTP 原始响应、camoufox 进程、profile 锁、服务端日志尾部一起落盘。
  const waitedMs = Date.now() - t0;
  const diag = await captureLaunchFailure(name, base, {
    waitedMs,
    readySeconds,
    phase: 'page-not-ready',
    extra: { relaunched, hardResetDone, launch: truncateValue(d) },
  });
  if (diag.file) console.log(`  🗂️ 失败现场已落盘：${diag.file}`);
  if (diag.summary) console.log(`  ${diag.summary}`);
  return {
    success: false,
    message: `环境 ${name} 的浏览器进程起来了，但页面 ${readySeconds} 秒都没就绪`
      + `（已清理残留进程并重开过一次；这一轮跳过它，下一轮会重新开）。`,
    evidence: diag.file || '',
  };
}

/**
 * 只保留一个环境在跑：把除 envName 之外还开着的环境全部关掉。
 *
 * 这 10 个环境共用同一个出口 IP，同 IP 上同时跑多个号容易被平台关联。
 * 设 XNOWPOST_KEEP_OTHER_ENVS=1 可以关掉这个保护（想同时开多个时用）。
 */
export async function foxStopOthers(envName, base) {
  if (process.env.XNOWPOST_KEEP_OTHER_ENVS === '1') return [];
  const keep = String(envName || '').trim().toLowerCase();
  let running = [];
  try {
    running = await foxRunning(base);
  } catch {
    return []; // 拿不到列表就别乱关
  }
  const others = running.filter((n) => String(n).trim().toLowerCase() !== keep);
  const stopped = [];
  for (const name of others) {
    try {
      await foxStop(name, base);
      stopped.push(name);
    } catch (_) { /* 关不掉不影响主流程 */ }
  }
  // 关完别立刻开下一个：Camoufox 进程还在收尾时 launch 会被挤掉，
  // 表现为"Browser is still starting"（2026-10-29 14:00 那轮 6/11 就是这么废的）。
  // 这里最多等 15 秒，等它真的从 running 列表里消失。
  if (stopped.length) {
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 1000));
      let still = [];
      try {
        still = await foxRunning(base);
      } catch (_) {
        break; // 查不到就别死等
      }
      if (!still.some((n) => stopped.some((s) => String(s).trim().toLowerCase() === String(n).trim().toLowerCase()))) break;
    }
  }
  return stopped;
}

/**
 * 假 page：把 Playwright 的调用翻译成浏览器内核 HTTP 请求
 */
class FoxPage {
  constructor(name, base) {
    this.name = name;
    this.base = base;
    this._url = '';
    this._title = '';
  }

  async goto(url, opts = {}) {
    const waitUntil = ['load', 'domcontentloaded', 'networkidle'].includes(opts.waitUntil)
      ? opts.waitUntil
      : 'load';
    const d = await call(this.base, `/browser/${NAME_SEG(this.name)}/page/navigate`, {
      method: 'POST',
      body: { url: String(url), wait_until: waitUntil },
      timeout: opts.timeout || 60000,
    });
    if (d?.url) this._url = d.url;
    if (d?.title) this._title = d.title;
    return d;
  }

  async waitForTimeout(ms) {
    const wait = Math.max(0, Number(ms) || 0);
    await new Promise((r) => setTimeout(r, wait));
  }

  /**
   * 支持传函数（和 Playwright 一样）或直接传表达式字符串。
   * 函数会被序列化成 IIFE 交给浏览器执行。
   */
  async evaluate(fn, arg) {
    let script;
    if (typeof fn === 'function') {
      const src = fn.toString();
      script = arg === undefined ? `(${src})()` : `(${src})(${JSON.stringify(arg)})`;
    } else {
      script = String(fn);
    }
    const d = await call(this.base, `/browser/${NAME_SEG(this.name)}/page/evaluate`, {
      method: 'POST',
      body: { script },
      timeout: 60000,
    });
    return d?.result;
  }

  async text() {
    const d = await call(this.base, `/browser/${NAME_SEG(this.name)}/page/text`, { timeout: 30000 });
    return d?.text || '';
  }

  url() {
    return this._url;
  }

  async title() {
    return this._title;
  }

  /** 环境在采集结束后整体停止，这里不需要单独关页 */
  async close() {
    /* no-op */
  }
}

/**
 * 打开一个浏览器内核环境，返回与比特浏览器一致的 { context, page } 结构
 */
export async function openFoxProfile(name, base, opts = {}) {
  const envName = String(name || '').trim();
  if (!envName) throw new Error('未配置浏览器环境名');

  // 服务没在跑就先拉起来（夜里挂掉会让整轮任务白跑，见 ensureFoxProfile 注释）
  await ensureFoxProfile(base);

  // 先校验环境存在，避免"打开了但名字拼错"的沉默失败
  const profiles = await listFoxProfiles(base);
  if (!profiles.some((p) => p.name === envName)) {
    const names = profiles.slice(0, 10).map((p) => p.name).join(', ');
    throw new Error(`浏览器内核里没有名为「${envName}」的环境（现有: ${names || '无'}）`);
  }

  // 这 10 个环境共用一个出口 IP，同 IP 同时跑多个号容易被关联，先收掉其它环境
  const others = await foxStopOthers(envName, base);
  if (others.length) {
    console.log(`  🧹 已关闭其它还在运行的环境: ${others.join(', ')}（同 IP 只跑一个）`);
  }

  // 启动前清掉「上次没退干净」的实例：/browser 里没有它，但 camoufox 进程 / profile 锁还在。
  // 不清就一定撞：新实例和残留实例抢同一个 profile → juggler 通道不注册 → /page/* 全 503
  // → 白白等满 150 秒（2026-11-04 12:11–12:35 连续三次实测）。
  try {
    const runningNow = await foxRunning(base).catch(() => []);
    if (!runningNow.includes(envName)) {
      const stale = await countCamoufoxFor(envName);
      const lockFile = path.join(foxDataDir(), envName, 'parent.lock');
      const hasLock = fs.existsSync(lockFile);
      if (stale || hasLock) {
        console.log(`  🧹 ${envName} 有上次没退干净的残留（浏览器进程 ${stale} 个${hasLock ? '、profile 锁还在' : ''}），先清再启动`);
        const r = await foxHardReset(envName, base).catch(() => null);
        if (r && (r.killed || r.lockRemoved)) {
          console.log(`  🧹 已清理${r.killed ? `、杀掉 ${r.killed} 个残留进程` : ''}${r.lockRemoved ? '、删掉 parent.lock' : ''}`);
        }
      }
    }
  } catch (_) { /* 清理失败就照原样试一次，不阻断启动 */ }

  /**
   * 窗口处理（2026-12-10 老板：「窗口开到正常显示，但是浏览器还是没有出来」）。
   *
   * ⚠️ 老逻辑只有一句 `if (opts.minimize)` —— 一传就无条件缩到任务栏，
   *    哪怕「后台模式」开关是**关**的。而采集入口 `src/collector/index.js:209`
   *    又硬写了 `{ minimize: true }`，两处一叠加：开关显示"窗口正常显示"，
   *    采集时照样 `🗕 已把 YT01 的窗口缩到任务栏`（23:38:00 的真机日志就是这么来的）。
   *
   * 现在跟 `src/collector/foxpw.js:501-560`（养号那份早已修好的实现）保持同一口径：
   *   ① 后台模式关 → 窗口必须正常显示，而且要**主动 restore**
   *      （开关刚关，窗口可能还停在上一次 park 的屏幕外坐标上，只喊一句"保持显示"是骗自己）
   *   ② 后台模式开 + opts.minimize（只读任务）→ 缩到任务栏
   *   ③ 后台模式开 + 其它 → 留给上层处理（发布/养号自己会 park）
   *
   * 2026-12-11 老板：「怎么老是跳来跳去，先是在左边，后面再跳到中间。
   *   设置窗口正常显示就该直接在窗口正中打开，开了后台模式就该直接在屏幕外，不要跳」。
   * 跳的根因是时序：`launchAndWait` 走 `?wait=true`，要等浏览器完全就绪（实测 20~100 秒），
   * 但窗口启动后两三秒就画出来了 —— 等 launch 返回再去摆位，等于让用户先看它在左边
   * 冒出来、几秒后再"跳"到目标位置。改成 **launch 一发出去就并行盯窗口**：
   * 每 600ms 摸一次，窗口一建好立刻摆到位就停（`posHit`），全程只动一次。
   */
  let bgMode = true;
  try {
    const { readBackgroundMode } = await import('../background-mode.js');
    const { resolveDataDir } = await import('../paths.js');
    bgMode = readBackgroundMode(resolveDataDir());
  } catch { bgMode = true; }   // 读不到配置就按"后台"处理（老用户的默认期望）

  const action = decideWindowAction(bgMode, opts);

  let posHit = false;
  // 2026-12-11 真机逐帧实测（YT01 真实采集点击，每 60ms 采一次窗口矩形）：
  //   3028ms rect=18,0,1042,1040  ← 内核按 fingerprint.json 的 screen.avail 把窗口撑到超屏
  //   同一轮就被摆回 18,0,1006,728，之后整整 64 轮零变化。
  // 追得上的关键是**进程启动成本**：node 每起一个 powershell 要 1.5~2.5 秒
  // （Add-Type 编译 C# + CIM 查进程），而内核改尺寸只要几十毫秒。
  // 所以改成交给脚本自己循环（-Watch）：node 只起一次，脚本里 60ms 一轮盯着。
  let watcher = null;
  if (action === 'restore') {
    try {
      const { startEnvWindowWatch } = await import('./fox-window.js');
      // 90 秒：launchAndWait 最长等 150 秒，窗口晚出现时也得有人盯着
      watcher = startEnvWindowWatch(envName, 90);
      posHit = true;   // 跟随器已接管；真实结果由它自己打日志
    } catch (_) { watcher = null; }
  } else if (action === 'minimize') {
    try {
      const { minimizeEnvWindow } = await import('./fox-window.js');
      posHit = minimizeEnvWindow(envName);
    } catch (_) { posHit = false; }
  }

  let d;
  try {
    d = await launchAndWait(envName, base);
  } finally {
    // 别让跟随器拖住启动流程：窗口已经摆好了，直接结束它。
    try { if (watcher) watcher.stop(); } catch (_) { /* 已退出 */ }
  }
  if (d && d.success === false) {
    throw new Error(d.message || `环境 ${envName} 启动失败`);
  }

  console.log(`  ✅ 指纹环境 ${envName} 已启动`);
  if (action === 'restore') {
    if (posHit) {
      console.log(`  🪟 ${envName} 的窗口已摆到屏幕正中（后台模式已关闭）`);
    } else {
      // 兜底：定位循环没赶上（窗口比 150 秒还晚出现），这里再补一次
      try {
        const { ensureRestored } = await import('./fox-window.js');
        if (await ensureRestored(envName)) console.log(`  🪟 ${envName} 的窗口已拉到最前面（后台模式已关闭）`);
        else console.log(`  ⚠️ ${envName} 的窗口没能拉到最前（可能已被关闭或权限不足），任务继续`);
      } catch (_) {
        console.log(`  🪟 ${envName} 的窗口保持正常显示（后台模式已关闭）`);
      }
    }
  } else if (action === 'minimize' && !posHit) {
    try {
      const { minimizeEnvWindow } = await import('./fox-window.js');
      if (minimizeEnvWindow(envName)) console.log(`  🗕 已把 ${envName} 的窗口缩到任务栏`);
    } catch (_) { /* 缩不了不影响采集 */ }
  }
  const page = new FoxPage(envName, base);
  return { name: envName, page, context: { newPage: async () => page }, browser: null };
}

/**
 * 窗口处理决策（纯函数，单测用）。
 *
 * 2026-12-10 事故：老板开着「窗口正常显示」，点重采时日志却是
 * `🗕 已把 YT01 的窗口缩到任务栏` —— 老实现只看 `opts.minimize`，
 * 完全不看「后台模式」开关，而采集入口又硬写了 `minimize: true`。
 * 把决策抽成纯函数，三条分支谁都改不歪。
 *
 * @param {boolean} bgMode 后台模式开关
 * @param {{minimize?: boolean}} opts 任务类型：只读任务传 minimize
 * @returns {'restore'|'minimize'|'none'}
 */
export function decideWindowAction(bgMode, opts = {}) {
  if (!bgMode) return 'restore';          // 开关关 = 窗口必须留在屏幕上
  if (opts && opts.minimize) return 'minimize';  // 开关开 + 只读任务 = 缩到任务栏
  return 'none';                          // 开关开 + 要点击的任务 = 交给上层 park
}

/** 关闭一个环境 */
/** 数一下这个环境还有几个 camoufox 进程（不动它们） */
async function countCamoufoxFor(name) {
  if (process.platform !== 'win32') return 0;
  const seg = String(name).replace(/['"]/g, '');
  const ps = [
    `$n='${seg}';`,
    "$p = @(Get-CimInstance Win32_Process -Filter \"Name='camoufox.exe'\" |",
    "  Where-Object { $_.CommandLine -and $_.CommandLine -match [regex]::Escape(\"camoufox_data\\\" + $n) });",
    'Write-Output $p.Count',
  ].join(' ');
  return await new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps],
      { windowsHide: true, timeout: 20000 },
      (err, stdout) => resolve(err ? 0 : (Number(String(stdout).trim()) || 0)));
  });
}

/**
 * 等这个环境的 camoufox 进程**真的消失**（不是"发出 kill 就算关了"）。
 *
 * 2026-12-06 老板实测：「为什么刚才看到两个一样的窗口，长时间并排」。
 * 根因就在关闭这一段：foxStop 回成功 → settle 只查一次 → 发强杀 → 立刻返回，
 * 而进程从桌面消失还要 0.5~3 秒。采集是串行 for 循环，下一个号马上启动，
 * 于是上一个号的窗口还没散、下一个已经起来，屏幕上就是两个。
 *
 * 每次查询起一个 powershell 约 0.5 秒，所以轮询间隔 400ms 实际约 0.9 秒一次。
 * 正常号 1~2 次就过；等满 10 秒还没退就告警放行（不能为了窗口把整轮卡死）。
 */
async function waitCamoufoxGone(name, maxMs = 10000, pollMs = 400) {
  if (process.platform !== 'win32') return true;
  const deadline = Date.now() + maxMs;
  let n = 0;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, pollMs));
    n = await countCamoufoxFor(name);
    if (!n) return true;
  }
  console.warn(`  ⚠️ ${name} 仍有 ${n} 个浏览器进程没退出（等满 ${Math.round(maxMs / 1000)} 秒），先继续`);
  return false;
}

/**
 * 关闭后的兜底清理（2026-11-04 实测出来的坑）
 *
 * `foxStop` 回成功 ≠ 进程真的退了：camoufox 主进程还要几秒。紧接着的下一次启动
 * 会和"正在退场的旧实例"抢同一个 profile → juggler 通道永远不注册 →
 * `/browser/<env>/page/*` 全 503、启动硬等 150 秒才判失败。
 * 11-01 / 11-02 那两次「养号页面 150 秒没就绪」就是这个形态；2026-11-04 12:11–12:35
 * 连续三次复现：每次都是"上一步刚关过 TK02"。
 *
 * 所以关闭动作必须做到位：等它从 `/browser` 里消失，仍有残留就强杀 + 清 profile 锁。
 */
async function settleAfterClose(envName, base) {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    let running = [];
    try { running = await foxRunning(base); } catch (_) { break; }
    if (!running.includes(envName)) break;
    await new Promise((r) => setTimeout(r, 400));
  }
  let stillRunning = false;
  try { stillRunning = (await foxRunning(base)).includes(envName); } catch (_) { /* 查不到就当没在跑 */ }
  const pids = await countCamoufoxFor(envName);
  if (stillRunning || pids) {
    const killed = await killCamoufoxFor(envName);
    if (killed) console.log(`  🧹 ${envName} 关闭后仍有 ${killed} 个残留浏览器进程，已清理`);
  }
  // 2026-12-06（老板实测：「两个一样的窗口长时间并排」）：
  // 上面那段只是**发了 kill 信号**，进程从桌面真正消失还要 0.5~3 秒。
  // 以前这里发完就走，下一个号立刻启动 → 上一个窗口还挂在屏幕上，两个并存。
  // 必须等进程数真的归零再返回，否则窗口会一直堆。
  await waitCamoufoxGone(envName);
  try {
    const lock = path.join(foxDataDir(), envName, 'parent.lock');
    if (fs.existsSync(lock)) {
      fs.rmSync(lock, { force: true });
      console.log(`  🧹 ${envName} 的 profile 锁（parent.lock）已清`);
    }
  } catch (_) { /* 删不掉就交给下一次启动前清理 */ }
}

/** 关闭环境：stop → **等它真退干净**（否则下一次启动会撞上还在退场的旧实例） */
export async function closeFoxProfile(name, base) {
  const envName = String(name || '').trim();
  if (!envName) return;
  /**
   * 2026-12-11 老板：「老是跳来跳去，先是在左边，后面再跳到中间」。
   * 跳的另一个来源就在关闭这一步：后台模式开时窗口被 park 到 -32000（Windows 会夹回约 -908），
   * 内核在**退出时把当前位置写进 camoufox_data/<env>/xulstore.json**，
   * 下次启动直接从这个 -908 冒出来，再被摆正 → 用户眼里就是"先左边、后中间"。
   * 关闭前把窗口摆回正中（反正马上就要消失，挪一下对用户无感），
   * 让内核记下的是正常位置，下次启动就是一次到位。
   */
  try {
    const { restoreEnvWindow } = await import('./fox-window.js');
    restoreEnvWindow(envName, { quiet: true });
  } catch (_) { /* 窗口已经没了也没关系 */ }
  try {
    const ok = await foxStop(envName, base);
    if (ok && ok.success !== false) console.log(`  ✅ 指纹环境 ${envName} 已关闭`);
    else console.warn(`  ⚠️ 指纹环境 ${envName} 关闭未确认`);
  } catch (e) {
    console.warn(`  ⚠️ 关闭指纹环境 ${envName} 失败: ${e.message}`);
  }
  await settleAfterClose(envName, base);
}

/** 采集前清理所有残留窗口，防止累积占内存 */
export async function closeAllFoxProfiles(base) {
  try {
    const running = await foxRunning(base);
    if (!running.length) return;
    console.log(`  🧹 发现 ${running.length} 个残留窗口，正在关闭...`);
    /**
     * 2026-12-09：以前是 `Promise.allSettled(running.map(n => foxStop(n)))` —— 只发了 stop 就返回，
     * 紧接着的下一轮启动会和"还在退场的旧实例"并存（老板看到的两个浏览器窗口）。
     * 改用 closeFoxProfile（内含 settleAfterClose：等消失 → 强杀 → 等进程归零 → 清锁）。
     * 仍并行，但每个都等到真死；最坏 8 秒 + 进程归零的等待。
     */
    await Promise.allSettled(running.map((n) => closeFoxProfile(n, base)));
    console.log(`  ✅ 已关闭 ${running.length} 个残留窗口`);
  } catch (_) {
    /* 清理失败不阻断采集 */
  }
}

/**
 * 新建一个指纹环境（用于账号数多于现有环境时自动补齐）。
 * 代理/时区/语言一般照抄模板环境，保证新号和老号环境一致。
 */
export async function foxCreateProfile({ name, proxy, osType = 'windows', timezone, locale, engine = 'camoufox' }, base) {
  if (!name) throw new Error('新建环境需要名字');
  const body = { name, os_type: osType, engine };
  if (proxy) body.proxy = proxy;
  if (timezone) body.timezone = timezone;
  if (locale) body.locale = locale;
  const d = await call(base, '/profiles', { method: 'POST', body, timeout: 60000 });
  if (d && d.success === false) throw new Error(d.message || `新建环境 ${name} 失败`);
  return d;
}

/**
 * 导出环境的 cookie（要求该环境已停止）。
 * 返回纯文本：format=json → Cookie-Editor 格式；format=netscape → cookies.txt
 * 路由是 GET /profiles/{name}/cookies（不是 export-cookies）
 */
export async function foxExportCookies(name, base, format = 'json') {
  const f = format === 'netscape' ? 'netscape' : 'json';
  const d = await call(base, `/profiles/${NAME_SEG(name)}/cookies?format=${f}`, { timeout: 60000 });
  const text = typeof d === 'string' ? d : JSON.stringify(d);
  // 接口出错时后端会返回 {"detail":"Not Found"} 之类，别把错误内容当成 cookie 存下来
  if (!text || /^\s*\{\s*"detail"/.test(text) || /^\s*\{\s*"success"\s*:\s*false/.test(text)) {
    throw new Error(`导出 cookie 失败: ${text.slice(0, 120) || '空响应'}`);
  }
  if (typeof d === 'string') return d;
  if (d && typeof d === 'object') {
    if (d.success === false) throw new Error(d.message || '导出 cookie 失败');
    return JSON.stringify(d, null, 2);
  }
  return String(d ?? '');
}



