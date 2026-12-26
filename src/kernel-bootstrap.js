/**
 * 浏览器内核（FoxProfile）的探测、定位、拉起 —— 纯逻辑，不碰 Electron。
 *
 * 抽成独立模块的原因：主进程、界面「体检」和单测要的是同一套判断。
 * 以前散在 collector/foxprofile.js 与 electron/main.js 里的结果是
 * 三处各写一遍「内核在哪 / 通不通」，客户机上端口改了或者装在别处，
 * 界面说「正常」而采集说「连不上」。这里只保留一份口径。
 *
 * 本模块的硬约定：
 *   - 任何函数都不抛异常（失败一律用返回值表达），调用方不用包 try；
 *   - 不打日志（主进程有自己的日志通道，界面要的是能显示的字符串）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn as nodeSpawn } from 'node:child_process';

import { resolveFoxApiBase, resolveFoxDataDir, resolveFoxHome, resolveKernelDataRoot } from './paths.js';

/** 内核健康接口的默认根地址；装了别处或改了端口由 FOXPROFILE_API 覆盖 */
const DEFAULT_BASE = 'http://127.0.0.1:8000/api/v1';
/** 探测单次 HTTP 超时。内核在启动时端口会 listen 但不回包，所以不能等太久 */
const PROBE_TIMEOUT_MS = 3000;
/** 拉起后的轮询间隔。内核冷启动实测 3~15 秒，1.5 秒一次既不迟滞也不打满 CPU */
const POLL_MS = 1500;
/** 默认最长等待。启动脚本里 playwright 的逻辑最多能磨到 90 秒 */
const DEFAULT_BOOT_TIMEOUT_MS = 90000;
/** 老开发机的内核安装位置；仅当目录真的存在才会被选中 */
const LEGACY_HOME = 'E:/software/FoxProfile';

/** 取一个安全的文本值：环境变量 / 入参可能是 null、对象、带空白的串 */
function text(value) {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

/** 异常转一行中文可读文本（多行 stderr 只留第一行，界面放不下） */
function errText(err) {
  const raw = err && (err.message || err.code) ? (err.message || err.code) : String(err || '未知错误');
  return String(raw).split('\n')[0].trim() || '未知错误';
}

/** 存在性判断，路径非法（null / 含非法字符）时当不存在，而不是抛 */
function exists(target) {
  const p = text(target);
  if (!p) return false;
  try {
    return fs.existsSync(p);
  } catch (_) {
    return false;
  }
}

/** 存在且是目录 */
function isDir(target) {
  if (!exists(target)) return false;
  try {
    return fs.statSync(target).isDirectory();
  } catch (_) {
    return false;
  }
}

/** 请求超时信号；老 Node 没有 AbortSignal.timeout 时不带信号，功能不因此中断 */
function timeoutSignal(ms) {
  try {
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      return AbortSignal.timeout(ms);
    }
  } catch (_) { /* 落回无信号 */ }
  return undefined;
}

/** base 归一化：空值走默认，去掉尾部斜杠（否则会拼出 //browser） */
function normalizeBase(base) {
  const raw = text(base) || DEFAULT_BASE;
  return raw.replace(/\/+$/, '') || DEFAULT_BASE;
}

/** timeoutMs 归一化：非正数、NaN、字符串一律回到默认值 */
function normalizeTimeout(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/**
 * 探测内核服务通不通。
 *
 * 只看 `/browser` 的 `running` 数组：这个接口的 200 也代表 FastAPI 活着，
 * 而内核装上没起、端口被别的程序占着时，200 之外什么都不说明。
 * 所以「HTTP 通了但返回体没有 running」也算不健康 —— 那种状态下的
 * `/launch` 必然 404，界面报「内核正常」只会误导人。
 */
export async function probeKernel(options = {}) {
  // 收成 options 再解构：IPC / 配置文件传过来的可能是 null，解构 null 会直接崩，
  // 而探测函数恰恰是「拿不到参数也要能回答」的角色。
  const opts = options && typeof options === 'object' ? options : {};
  const target = normalizeBase(opts.base);
  const ms = normalizeTimeout(opts.timeoutMs, PROBE_TIMEOUT_MS);
  const failed = (error) => ({ ok: false, base: target, running: [], error });

  try {
    const res = await fetch(`${target}/browser`, {
      method: 'GET',
      headers: { accept: 'application/json' },
      signal: timeoutSignal(ms),
    });
    if (!res || !res.ok) return failed(`HTTP ${res && res.status ? res.status : '无响应'}`);

    let body = null;
    try {
      body = await res.json();
    } catch (_) {
      return failed('内核返回的不是 JSON（端口可能被别的程序占了）');
    }

    const list = body && Array.isArray(body.running) ? body.running : null;
    if (!list) return failed('内核返回体里没有 running 数组');
    // 不同内核版本里 running 里放的是字符串或 { name }，两种都收下
    const running = list
      .map((item) => (typeof item === 'string' ? item.trim() : text(item && (item.name || item.id))))
      .filter(Boolean);
    return { ok: true, base: target, running, error: '' };
  } catch (e) {
    if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) {
      return failed(`探测超时（${ms}ms）`);
    }
    return failed(errText(e));
  }
}

/** 内核入口是否就位。不同版本结构不同：src/main.py、src/main/__init__.py、src/main.js */
function hasKernelSrc(home) {
  const dir = text(home);
  if (!dir) return false;
  const entries = [
    path.join(dir, 'src', 'main.py'),
    path.join(dir, 'src', 'main', '__init__.py'),
    path.join(dir, 'src', 'main.js'),
  ];
  return entries.some((p) => exists(p));
}

/** 内核自带 venv 的解释器。优先 pythonw：它不弹控制台窗口，也不持有父进程的 stdout */
function findVenvPython(home) {
  const dir = text(home);
  if (!dir) return null;
  const candidates = [
    // 自带内核（A' 方案）：embeddable Python 装在 kernel\python\ 下，自带 dll 与标准库，
    // 不依赖用户机器上的任何 Python（venv 做不到这点 —— 断基座实测退出码 103）
    path.join(dir, 'python', 'pythonw.exe'),
    path.join(dir, 'python', 'python.exe'),
    path.join(dir, '.venv', 'Scripts', 'pythonw.exe'),
    path.join(dir, '.venv', 'Scripts', 'python.exe'),
    path.join(dir, '.venv', 'bin', 'python3'),
    path.join(dir, '.venv', 'bin', 'python'),
  ];
  return candidates.find((p) => exists(p)) || null;
}

/**
 * 安装包自带的内核目录（`<resources>\kernel`）。
 *
 * 只认「有 src/main 入口」的目录：`resources` 下还挂着别的 extraResources
 * （xray、node-runtime），误把一个空目录当内核会让启动报一个看不懂的错。
 *
 * 只在生产环境（有 `process.resourcesPath`）自动生效；开发/自测要改用仓库里的
 * `build\kernel` 时，设 `XNOWPOST_KERNEL_BUNDLED=1` 显式打开 —— 否则单测在项目根
 * 跑一遍就会因为磁盘上碰巧有个 build\kernel 而整体改变 resolveKernel 的结果。
 */
/**
 * 包内内核的 Python 入口（`<kernel>\python\pythonw.exe`，退python.exe）。
 *
 * 只验 src/main.py 是不够的：杀软删掉 pythonw、或者解压到一半断了，目录还在、
 * 入口没了，bundled 仍然排第一候选 → resolveKernel 返回 pythonExe:null →
 * 明明机器上还有一份能跑的老内核也不会往下试（2026-12-22 复审 P1-1）。
 */
function bundledPythonExe(dir) {
  const base = text(dir);
  if (!base) return null;
  for (const name of ['pythonw.exe', 'python.exe']) {
    const p = path.join(base, 'python', name);
    if (exists(p)) return p;
  }
  return null;
}

function bundledKernelHome() {
  const resPath = text(process.resourcesPath);
  if (resPath) {
    const prod = path.join(resPath, 'kernel');
    if (isDir(prod) && hasKernelSrc(prod) && bundledPythonExe(prod)) return prod;
  }
  if (text(process.env.XNOWPOST_KERNEL_BUNDLED) === '1') {
    try {
      const dev = path.join(process.cwd(), 'build', 'kernel');
      if (isDir(dev) && hasKernelSrc(dev) && bundledPythonExe(dev)) return dev;
    } catch (_) { /* cwd 都没了就算了 */ }
  }
  return null;
}

/** 自带内核的数据落点：内核目录只读，三个可写路径全部用绝对路径指到 AppData */
function kernelDataEnv() {
  const root = resolveKernelDataRoot();
  return {
    FOXPROFILE_DATA_DIR: path.join(root, 'camoufox_data'),
    FOXPROFILE_PROFILES_FILE: path.join(root, 'profiles.json'),
    FOXPROFILE_LOG_DIR: path.join(root, 'logs'),
  };
}

/**
 * 按优先级列出候选家目录。
 *
 * 顺序：① FOXPROFILE_HOME（FOXPROFILE_DATA 的上一级也算）② 调用方显式传入
 * ③ %LOCALAPPDATA%\FoxProfile ④ 老开发机路径。
 * 只有目录真的存在才会被选中 —— 环境变量指向一个已卸载的旧位置时，
 * 继续往下找比直接报错更有用（客户机常见）。
 */
function candidateHomes(explicitHome) {
  const list = [];
  const seen = new Set();

  const push = (home, source) => {
    const raw = text(home);
    if (!raw) return;
    let abs = raw;
    try {
      abs = path.resolve(raw);
    } catch (_) {
      return;
    }
    // Windows 路径大小写不敏感，去重必须按小写比较，否则同一个目录会出现两次
    const key = abs.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    list.push({ home: abs, source });
  };

  // 自带内核排第一：安装包里带着，开箱就能起，不需要用户另装 FoxProfile。
  // 它跑起来之后 probe 通过，后面的候选都不会被用到。
  push(bundledKernelHome(), 'bundled');

  // resolveFoxHome() 在环境变量没设时会自己回落到 LOCALAPPDATA，那样就分不清
  // 「用户指定」和「猜的路径」，所以先确认环境变量真的设了才用它。
  const envGiven = text(process.env.FOXPROFILE_HOME) || text(process.env.FOXPROFILE_DATA);
  if (envGiven) push(resolveFoxHome(), 'env');

  push(explicitHome, 'explicit');

  const localApp = text(process.env.LOCALAPPDATA);
  if (localApp) push(path.join(localApp, 'FoxProfile'), 'localappdata');

  push(LEGACY_HOME, 'legacy');

  // 非 Windows / 没有 LOCALAPPDATA 的机器上，用内核数据目录的上一级兜底；
  // 有 LOCALAPPDATA 时上面那条已经覆盖，不再重复。
  if (!localApp) {
    let dataDir = '';
    try {
      dataDir = path.dirname(resolveFoxDataDir());
    } catch (_) { /* 兜底也失败就走 missing */ }
    push(dataDir, 'localappdata');
  }

  return list;
}

/**
 * 定位内核家目录与可执行文件。不抛异常。
 *
 * hasSrc 单独返回而不是并进 home：目录在、但版本结构不认识时，
 * 界面要能说「找到目录却没有启动入口」，而不是笼统的「没装」。
 */
export function resolveKernel(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  try {
    const found = candidateHomes(opts.explicitHome).find((c) => isDir(c.home));
    if (!found) return { home: null, pythonExe: null, source: 'missing', hasSrc: false, bundled: false, env: null };
    const bundled = found.source === 'bundled';
    return {
      home: found.home,
      pythonExe: findVenvPython(found.home),
      source: found.source,
      hasSrc: hasKernelSrc(found.home),
      bundled,
      env: bundled ? kernelDataEnv() : null,
    };
  } catch (_) {
    // 任何意外（权限、坏盘符、非法字符）都收敛成「没找到」，由界面给提示
    return { home: null, pythonExe: null, source: 'missing', hasSrc: false, bundled: false, env: null };
  }
}

/** 真 sleep（单测通过 opts.sleep 注入假的，才能不花 90 秒跑超时分支） */
function realSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 拉起内核并等它开始响应。
 *
 * detached + unref：内核是长驻服务，Electron 主进程退出后它还要继续活着，
 * 否则用户关掉窗口再打开，正在跑的浏览器环境会全部断掉。
 * stdio 全忽略：pythonw 的管道没人消费时写日志会阻塞，Windows 上表现为「起不来」。
 * 失败时不杀子进程：内核只是慢（首次解压 camoufox 能到 40 秒），
 * 杀了它反而让下一次启动更慢，交由调用方决定。
 */
export async function startKernel(options = {}, injected = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const deps = injected && typeof injected === 'object' ? injected : {};
  const now = typeof deps.now === 'function' ? deps.now : Date.now;
  const sleep = typeof deps.sleep === 'function' ? deps.sleep : realSleep;
  const probe = typeof deps.probe === 'function' ? deps.probe : probeKernel;
  const spawn = typeof deps.spawn === 'function' ? deps.spawn : nodeSpawn;
  // 自带内核要把数据目录指到 AppData；显式合并 process.env，否则连 PATH 都丢了，
  // 内核再去调 camoufox 找浏览器时会找不到东西。
  const extraEnv = opts.env && typeof opts.env === 'object' ? opts.env : null;

  const homeText = text(opts.home);
  const exeText = text(opts.pythonExe);
  const budget = normalizeTimeout(opts.timeoutMs, DEFAULT_BOOT_TIMEOUT_MS);

  if (!homeText || !exeText) {
    return { ok: false, pid: null, waitedMs: 0, error: '不知道内核装在哪（家目录或 python 路径为空），没法拉起' };
  }

  let absHome = homeText;
  try {
    absHome = path.resolve(homeText);
  } catch (_) { /* 用原值，spawn 报错会带出来 */ }

  let child = null;
  let spawnError = '';
  try {
    child = spawn(exeText, ['-m', 'src.main'], {
      cwd: absHome,
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      ...(extraEnv ? { env: { ...process.env, ...extraEnv } } : {}),
    });
  } catch (e) {
    return { ok: false, pid: null, waitedMs: 0, error: `拉起内核失败：${errText(e)}` };
  }

  // ENOENT（venv 被删了、python.exe 不存在）是异步事件，不同步抛，必须监听
  if (child && typeof child.on === 'function') {
    child.on('error', (e) => { spawnError = `拉起内核失败：${errText(e)}`; });
  }
  if (child && typeof child.unref === 'function') {
    try {
      child.unref();
    } catch (_) { /* unref 失败不影响服务本身 */ }
  }

  const rawPid = child ? Number(child.pid) : NaN;
  const pid = Number.isFinite(rawPid) && rawPid > 0 ? rawPid : null;

  const startedAt = now();
  const elapsed = () => {
    const diff = Number(now()) - Number(startedAt);
    return Number.isFinite(diff) && diff > 0 ? Math.round(diff) : 0;
  };
  // 用重试次数兜底：注入的 now 不走动时，光靠 elapsed 判断会死循环
  const maxAttempts = Math.max(1, Math.ceil(budget / POLL_MS) + 1);
  let lastError = '';

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    await sleep(POLL_MS);
    if (spawnError) return { ok: false, pid, waitedMs: elapsed(), error: spawnError };

    let result = null;
    try {
      result = await probe({ base: resolveFoxApiBase(), timeoutMs: PROBE_TIMEOUT_MS });
    } catch (e) {
      lastError = errText(e);
    }
    if (result && result.ok) return { ok: true, pid, waitedMs: elapsed(), error: '' };
    if (result && text(result.error)) lastError = text(result.error);
    if (elapsed() >= budget) break;
  }

  return {
    ok: false,
    pid,
    waitedMs: elapsed(),
    error: lastError || `等了 ${Math.round(budget / 1000)} 秒内核还没响应（${resolveFoxApiBase()}）`,
  };
}

/**
 * 老用户升级不丢环境：把 `%LOCALAPPDATA%\FoxProfile` 的历史数据接入 kernel-data。
 *
 * 包内内核上线后，数据目录从 `%LOCALAPPDATA%\FoxProfile` 变成 `<DATA_DIR>\kernel-data`
 * （`resources` 是只读的，内核自己也写不进去）。老用户机器上那套环境还在原地，
 * 不迁移的话升级完界面就是「还没有账号」—— 等于让每个人重配一遍。
 *
 * 做法：
 *   - `profiles.json` 直接拷（几 KB）；
 *   - `camoufox_data` 用 **junction** 指回原处（秒级，不复制可能几 GB 的浏览器用户数据；
 *     Windows junction 不需要管理员权限）。
 * 目标已存在就一律不动 —— 用户在新版里新建的环境不能被老的顶掉。
 */
export function migrateKernelData(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const actions = [];
  if (!opts.bundled) return { ok: false, migrated: false, actions: ['不是包内内核，无需迁移'] };

  const localApp = text(process.env.LOCALAPPDATA);
  if (!localApp) return { ok: false, migrated: false, actions: ['没有 LOCALAPPDATA，跳过迁移'] };

  const legacy = path.join(localApp, 'FoxProfile');
  if (!isDir(legacy)) return { ok: true, migrated: false, actions: ['老内核目录不存在，无需迁移'] };

  const target = text(opts.dataRoot) || resolveKernelDataRoot();
  const srcData = path.join(legacy, 'camoufox_data');
  const dstData = path.join(target, 'camoufox_data');

  // 先办 camoufox_data：它是 resolveFoxDataDir() 的唯一判据，这一步办不成就不许动
  // profiles.json —— 否则 node 侧切到一个不存在的目录，界面变成「账号环境全没了」，
  // 而日志写着「已接入」。2026-12-22 复审 P0-1 实测复现过（junction 抛 EPERM）。
  let dataReady = false;
  let dstExists = false;
  try { dstExists = isDir(dstData); } catch (_) { dstExists = false; }
  if (dstExists) {
    // 内核它自己建过目录 = 还没初始化（里面有东西才算用户在新位置真用过，一律不动）。
    // 只判「存在」会让老数据永远接不进来（复审 P1-2）。
    let empty = false;
    try { empty = fs.readdirSync(dstData).length === 0; } catch (_) { empty = false; }
    if (empty) {
      try { fs.rmdirSync(dstData); dstExists = false; actions.push('清掉 kernel-data 下未初始化的空 camoufox_data'); } catch (_) { /* 删不掉就当它有内容 */ }
    }
  }
  if (dstExists) {
    dataReady = true;
  } else if (isDir(srcData)) {
    try {
      fs.mkdirSync(target, { recursive: true });
      fs.symlinkSync(srcData, dstData, 'junction');
      dataReady = true;
      actions.push(`camoufox_data 已链接到 ${srcData}`);
    } catch (e) {
      actions.push(`camoufox_data 链接失败（${errText(e)}），本次不切换数据目录，仍用 ${legacy}`);
    }
  } else {
    // 老机器上压根没有浏览器数据（新装/清过）：没有要接的东西，等于迁移完成
    dataReady = true;
  }

  if (!dataReady) {
    return { ok: false, migrated: actions.length > 0, actions };
  }

  const srcProfiles = path.join(legacy, 'profiles.json');
  const dstProfiles = path.join(target, 'profiles.json');
  if (!exists(dstProfiles) && exists(srcProfiles)) {
    try {
      fs.mkdirSync(target, { recursive: true });
      fs.copyFileSync(srcProfiles, dstProfiles);
      const size = (() => {
        try { return fs.statSync(dstProfiles).size; } catch (_) { return 0; }
      })();
      actions.push(`profiles.json 已迁移（${size} B）`);
    } catch (e) {
      actions.push(`profiles.json 迁移失败：${errText(e)}`);
    }
  }

  return { ok: true, migrated: actions.length > 0, actions };
}

/** 计数归一化：界面上不可能显示「-3 个」或「NaN 个」 */
function count(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/** 单个工具条目：ok 时 detail 给路径+版本，失败时给错误原文 */
function toolItem(id, label, info, hint) {
  const data = info && typeof info === 'object' ? info : {};
  const exePath0 = text(data.path);
  // 两个调用方形状不同：kernel-bootstrap 自己的 {ok, path, version}，
  // 和 media-tools 的 {path, source}（没有 ok 字段）。
  // 早先只认 data.ok，导致「media-tools 明明找到了 ffmpeg 却被首页判成没装」——
  // 2026-12-01 真机截图抓到的（界面红条 + 路径却写着 winget 装的 ffmpeg.exe）。
  // 口径：显式 ok:false 才算失败；否则有 path 就是装好了。
  const ok = data.ok === false ? false : (data.ok === true || Boolean(exePath0));
  const exePath = text(data.path);
  const version = text(data.version);
  const error = text(data.error);
  const detail = ok
    ? [exePath, version].filter(Boolean).join(' · ') || '已就绪'
    : error || exePath || '没有找到';
  return { id, label, ok, detail, hint: ok ? '' : hint };
}

/**
 * 体检清单：给界面看的人话条目。
 *
 * 条目 id 固定七个、顺序固定，界面可以按 id 定位（比如脚本里点「修复」按钮）；
 * 不用数组下标是因为以后加条目时下标会全错位。
 * ok 时 hint 是空串：界面不用判断「这句话现在该不该显示」。
 */
export function buildHealthItems(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const k = opts.kernel && typeof opts.kernel === 'object' ? opts.kernel : {};
  const m = opts.media && typeof opts.media === 'object' ? opts.media : {};

  const running = Array.isArray(k.running) ? k.running.filter(Boolean) : [];
  const kernelOk = Boolean(k.ok);
  const base = text(k.base) || resolveFoxApiBase();
  const home = text(k.home);
  const pythonExe = text(k.pythonExe);
  const hasSrc = Boolean(k.hasSrc);

  const pythonOk = Boolean(pythonExe) && hasSrc;
  const pythonDetail = pythonOk
    ? pythonExe
    : [
      home ? `内核目录 ${home}` : '没找到内核目录',
      hasSrc ? '' : '缺少 src/main 启动入口',
      pythonExe ? '' : '缺少 python\\pythonw.exe（包内内核）或 .venv\\Scripts\\pythonw.exe（老方案）',
    ].filter(Boolean).join('；');

  const sk5 = count(opts.sk5Count);
  const accounts = count(opts.accountCount);
  // 合成探测（edgeTtsSpeech）比 --version 更接近真相：版本对但令牌过期时
  // --version 照常打印，真去合成才 403。有合成结果就以它为准，只补 path。
  const tts = m.edgeTtsSpeech && typeof m.edgeTtsSpeech === 'object'
    ? { ...(m.edgeTts && typeof m.edgeTts === 'object' ? m.edgeTts : {}), ...m.edgeTtsSpeech }
    : m.edgeTts;

  return [
    {
      id: 'kernel',
      label: '浏览器内核',
      ok: kernelOk,
      detail: kernelOk
        ? `${base} 正常，${running.length} 个环境在跑`
        : text(k.error) || `${base} 没有响应`,
      // 2026-12-24：原来这句让新用户去 FoxProfile 目录双击 .bat —— 装包版根本没有那个目录。
      // 首屏只说一件事：点按钮。
      hint: kernelOk ? '' : '点下面的按钮就能启动；还是起不来就重装一遍本软件',
    },
    {
      id: 'python',
      label: '内核的 Python 环境',
      ok: pythonOk,
      detail: pythonDetail,
      // 包内内核的修法是「重装本软件」，不是「去装 FoxProfile」—— 后者对新用户根本不存在
      hint: pythonOk ? '' : (k.bundled
        ? '安装包自带的内核不完整（缺 python 入口或 src/main 入口），重装一遍本软件即可修复'
        : '重装一遍 FoxProfile（默认装在 %LOCALAPPDATA%\\FoxProfile），装好后重开本软件'),
    },
    toolItem('ffmpeg', '视频转码 ffmpeg', m.ffmpeg, '在命令行执行 winget install Gyan.FFmpeg，装完重开本软件'),
    toolItem('ffprobe', '视频信息 ffprobe', m.ffprobe, 'ffprobe 跟 ffmpeg 一起装：winget install Gyan.FFmpeg'),
    toolItem('edgeTts', '配音 edge-tts', tts, '在命令行执行 pip install -U edge-tts，装完重开本软件'),
    {
      id: 'sk5',
      label: 'SK5 代理',
      ok: sk5 > 0,
      detail: sk5 > 0 ? `${sk5} 个可用` : '一条都还没加',
      hint: sk5 > 0 ? '' : '到「SK5」页贴一条 socks5://用户:密码@主机:端口，加完回来重新体检',
    },
    {
      id: 'accounts',
      label: '账号',
      ok: accounts > 0,
      detail: accounts > 0 ? `${accounts} 个账号` : '还没有账号',
      hint: accounts > 0 ? '' : '到「账号」页点「导入账号」把要发内容的账号加进来',
    },
  ];
}
