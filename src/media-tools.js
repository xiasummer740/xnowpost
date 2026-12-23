// 外部工具（ffmpeg / ffprobe / edge-tts / python）的定位与体检 —— 纯逻辑，不 spawn。
//
// 背景：客户机器上没装 FFmpeg 时，旧实现要跑到「视频转码」第 40 秒才炸。
// 本模块只做「找得到吗」，把「跑得起来吗」留给调用方拿 versionArgs() 去试。
//
// 查找优先级（硬要求，别调换）：
//   1. 安装包自带：<resources>/bin/<name>.exe（打包后 <resources> = process.resourcesPath）
//   2. PATH
//   3. 常见安装位置：winget（Links / Packages）、Python3xx\Scripts、Program Files
//
// 安全约束：
//   - 任何一步找不到都返回 null，绝不抛异常（没有 ffmpeg 的机器也要能安全调用）
//   - 文件系统全部来自注入（exists / isFile / readdir），单测不碰真实磁盘
//   - Windows 大小写不敏感这件事交给 exists 实现，本模块自己不做大小写归一
//   - 路径一律走 node:path
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 平台常量：只在 Windows 概念（.exe、盘符、分号分隔的 PATH）成立时才用
const WIN32 = 'win32';

// Windows 可执行后缀；PATH 里 pip / npm 装出来的可能是 .cmd / .bat
const EXE_EXTS = ['.exe', '.cmd', '.bat', '.com'];

// 三种来源标记，调用方按它决定「要不要提示用户去装」
const SOURCE = Object.freeze({ BUNDLED: 'bundled', PATH: 'path', COMMON: 'common' });

// winget 目录结构：<LOCALAPPDATA>\Microsoft\WinGet\{Links,Packages}
const WINGET_SEGMENTS = ['Microsoft', 'WinGet'];

// Python 安装目录名：Python311 / Python3.12 / Python 都认
const PYTHON_DIR_RE = /^python/i;

// 开发态默认应用根（打包后由调用方传 resourcesPath，不会走到这里）
const DEFAULT_APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// 四个工具的体检口径：required 只用于人话提示分组，ok 的判定见 probeMediaTools
const TOOL_DEFS = Object.freeze([
  {
    key: 'ffmpeg',
    name: 'ffmpeg',
    label: 'FFmpeg',
    required: true,
    hint: { cmd: 'winget install Gyan.FFmpeg', why: '视频转码、拼接、生成静音片段全靠它' },
  },
  {
    key: 'ffprobe',
    name: 'ffprobe',
    label: 'FFprobe',
    required: true,
    hint: { cmd: 'winget install Gyan.FFmpeg', why: '读音频/视频时长靠它；和 FFmpeg 同一个包，装一次两个都有' },
  },
  {
    key: 'edgeTts',
    name: 'edge-tts',
    label: 'edge-tts',
    required: false,
    hint: { cmd: 'pip install edge-tts', why: 'AI 配音；没装就只能出默片（字幕照常）' },
  },
  {
    key: 'python',
    name: 'python',
    label: 'Python',
    required: false,
    hint: { cmd: 'winget install Python.Python.3.12', why: 'edge-tts 是 Python 包，pip 安装前得先有 Python' },
  },
]);

// 版本探针的固定参数（本模块不执行，交给调用方 spawn）
const VERSION_ARGS = Object.freeze({
  ffmpeg: Object.freeze(['-version']),
  ffprobe: Object.freeze(['-version']),
  edgeTts: Object.freeze(['--version']),
  python: Object.freeze(['--version']),
});

/** 真实磁盘探针（失败一律当「不存在」） */
const realExists = (target) => {
  try {
    return fs.existsSync(target);
  } catch {
    return false;
  }
};
const realIsFile = (target) => {
  try {
    return fs.statSync(target).isFile();
  } catch {
    return false;
  }
};
const realReaddir = (dir) => {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
};

/** 主目录兜底（不注入 homedir / 环境变量时才会用到） */
function systemHomedir() {
  try {
    return os.homedir();
  } catch {
    return '';
  }
}

/** 读环境变量；Windows 下键名大小写不敏感（Path / PATH 都可能出现） */
function envValue(env, name) {
  if (!env || typeof env !== 'object') return undefined;
  const wanted = name.toLowerCase();
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() !== wanted) continue;
    const value = env[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return undefined;
}

/**
 * 统一取文件系统探针。
 * 只要调用方注入过 exists / isFile，就**不再**触碰真实磁盘（连 readdir 也退回空实现），
 * 保证单测结果与「这台机器装没装 ffmpeg」完全无关。
 */
function fsProbe(opts = {}) {
  const injected = typeof opts.exists === 'function' || typeof opts.isFile === 'function';
  return {
    exists: typeof opts.exists === 'function' ? opts.exists : realExists,
    isFile: typeof opts.isFile === 'function' ? opts.isFile : (injected ? null : realIsFile),
    readdir: typeof opts.readdir === 'function' ? opts.readdir : (injected ? () => [] : realReaddir),
  };
}

/** 单个候选路径是否命中；注入的实现抛异常时按「没命中」处理，不能中断整个解析 */
function probeHit(target, probe) {
  try {
    if (typeof probe.isFile === 'function') return Boolean(probe.isFile(target));
    return Boolean(probe.exists(target));
  } catch {
    return false;
  }
}

/** 目录条目允许写成字符串（共用兜底 source）或 { dir, source } */
function normalizeDirs(dirs, fallbackSource) {
  const list = Array.isArray(dirs) ? dirs : (dirs ? [dirs] : []);
  const out = [];
  for (const entry of list) {
    if (!entry) continue;
    if (typeof entry === 'string') {
      if (entry.trim()) out.push({ dir: entry.trim(), source: fallbackSource || SOURCE.COMMON });
      continue;
    }
    if (typeof entry === 'object' && typeof entry.dir === 'string' && entry.dir.trim()) {
      out.push({ dir: entry.dir.trim(), source: entry.source || fallbackSource || SOURCE.COMMON });
    }
  }
  return out;
}

/** 可执行文件候选名：Windows 下 pip / winget 装出来是 .exe，也兼容 .cmd / .bat */
function executableNames(name, platform) {
  const base = String(name == null ? '' : name).trim();
  if (!base) return [];
  if (platform !== WIN32) return [base];
  if (EXE_EXTS.some((ext) => base.toLowerCase().endsWith(ext))) return [base];
  return [...EXE_EXTS.map((ext) => base + ext), base];
}

/** 去掉目录尾斜杠；盘符根（C:\）不能去，否则 C:\ 会变成 C: 的相对路径 */
function stripTrailingSep(dir) {
  const stripped = dir.replace(/[\\/]+$/, '');
  return /^[A-Za-z]:$/.test(stripped) ? dir : stripped;
}

/** 拆 PATH；去掉包在路径外面的引号和尾斜杠 */
function splitPathValue(value, platform) {
  const sep = platform === WIN32 ? ';' : path.delimiter;
  return String(value || '')
    .split(sep)
    .map((part) => part.trim().replace(/^"(.*)"$/, '$1').trim())
    .filter((part) => part.length > 0)
    .map(stripTrailingSep)
    .filter((part) => part.length > 0);
}

/**
 * 在给定候选目录里找可执行文件。
 *
 * @param {string[]} fileNames 依次尝试的文件名（如 ['ffmpeg.exe']）
 * @param {Array<string|{dir:string,source:string}>} dirs 按优先级排列
 * @param {{exists?:Function,isFile?:Function,readdir?:Function,source?:string}} opts
 *        source：目录写成字符串时的来源标记，缺省 'common'
 * @returns {{path:string, source:'bundled'|'path'|'common'}|null}
 */
export function findInDirs(fileNames, dirs, opts = {}) {
  try {
    const names = (Array.isArray(fileNames) ? fileNames : [fileNames])
      .filter((name) => typeof name === 'string' && name.trim().length > 0);
    if (names.length === 0) return null;
    const probe = fsProbe(opts);
    // 外层遍历目录（目录优先级更高），内层才是文件名
    for (const entry of normalizeDirs(dirs, opts.source)) {
      for (const name of names) {
        const target = path.normalize(path.join(entry.dir, name));
        if (probeHit(target, probe)) return { path: target, source: entry.source };
      }
    }
    return null;
  } catch {
    return null;
  }
}

/** 安装包自带目录：<resources>/bin */
function bundledBinDirs(opts) {
  const out = [];
  const res = typeof opts.resourcesPath === 'string' && opts.resourcesPath.trim()
    ? opts.resourcesPath.trim()
    : (typeof process.resourcesPath === 'string' && process.resourcesPath ? process.resourcesPath : '');
  if (res) out.push(path.join(res, 'bin'));
  const root = typeof opts.appRoot === 'string' && opts.appRoot.trim() ? opts.appRoot.trim() : DEFAULT_APP_ROOT;
  if (root) out.push(path.join(root, 'resources', 'bin'));
  return out;
}

/** 工具名归一：ffprobe 与 ffmpeg 找的是同一批目录，edge_tts 等同 edge-tts */
function toolKey(name) {
  const base = path.basename(String(name == null ? '' : name).trim()).toLowerCase()
    .replace(/\.(exe|cmd|bat|com)$/, '');
  if (base === 'ffmpeg' || base === 'ffprobe') return 'ffmpeg';
  if (base === 'edge-tts' || base === 'edge_tts') return 'edge-tts';
  if (base === 'python' || /^python\d+(\.\d+)?$/.test(base)) return 'python';
  return base;
}

/** 常见位置用到的路径事实（全部来自注入的 env / homedir，便于伪造） */
function toolContext(opts) {
  const env = (opts.env && typeof opts.env === 'object') ? opts.env : process.env;
  const platform = opts.platform || process.platform;
  const home = stripTrailingSep(
    opts.homedir || envValue(env, 'USERPROFILE') || envValue(env, 'HOME') || systemHomedir() || '',
  );
  const systemDrive = stripTrailingSep(envValue(env, 'SystemDrive') || 'C:');
  return {
    env,
    platform,
    home,
    systemDrive,
    localAppData: stripTrailingSep(envValue(env, 'LOCALAPPDATA') || path.join(home, 'AppData', 'Local')),
    appData: stripTrailingSep(envValue(env, 'APPDATA') || path.join(home, 'AppData', 'Roaming')),
    programFiles: stripTrailingSep(envValue(env, 'ProgramFiles') || path.join(systemDrive, 'Program Files')),
    probe: fsProbe(opts),
  };
}

/** winget Packages：<包>/<版本>/bin/<exe>、<包>/<版本>/<exe>、<包>/bin/<exe>、<包>/<exe> */
function wingetPackageDirs(keyword, ctx) {
  const out = [];
  const base = path.join(ctx.localAppData, ...WINGET_SEGMENTS, 'Packages');
  const escaped = String(keyword).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const matcher = new RegExp(escaped, 'i');
  for (const pkg of ctx.probe.readdir(base)) {
    if (typeof pkg !== 'string' || !matcher.test(pkg)) continue;
    const pkgDir = path.join(base, pkg);
    for (const inner of ctx.probe.readdir(pkgDir)) {
      if (typeof inner !== 'string') continue;
      out.push(path.join(pkgDir, inner, 'bin'));
      out.push(path.join(pkgDir, inner));
    }
    out.push(path.join(pkgDir, 'bin'));
    out.push(pkgDir);
  }
  return out;
}

/** Python 安装根目录候选（不含版本层） */
function pythonBases(ctx) {
  return [
    path.join(ctx.localAppData, 'Programs', 'Python'),
    path.join(ctx.appData, 'Python'),
    path.join(ctx.programFiles, 'Python'),
    path.join(ctx.systemDrive, 'Python'),
  ];
}

/**
 * 官方安装器（默认「用户级安装」）把版本目录直接放在 `%LOCALAPPDATA%\Python3xx`，
 * **没有** Programs 这一层。
 *
 * 2026-12-16 在 VM B 上实测：edge-tts 在 `C:\Users\yg\AppData\Local\Python311\Scripts\edge-tts.exe`，
 * 而这里原先只认 `<LOCALAPPDATA>\Programs\Python\Python311` → `probeMediaTools` 报「edge-tts 没有找到」，
 * 首页红着一条假警告；同一台机器启动日志里却写着「✅ 环境检查通过 / 🧰 edge-tts 7.4.2」——
 * 两套口径打架，因为 `src/engine/tools.js:108-125` 早就认这个形态了。
 */
function loosePythonDirs(ctx) {
  return ctx.probe.readdir(ctx.localAppData)
    .filter((dir) => typeof dir === 'string' && PYTHON_DIR_RE.test(dir))
    .map((dir) => path.join(ctx.localAppData, dir));
}

/** pip 的 Scripts 目录：<根>/Scripts、<根>/Python311/Scripts、%LOCALAPPDATA%\Python311\Scripts */
function pythonScriptsDirs(ctx) {
  const out = [];
  for (const base of pythonBases(ctx)) {
    out.push(path.join(base, 'Scripts'));
    for (const dir of ctx.probe.readdir(base)) {
      if (typeof dir !== 'string' || !PYTHON_DIR_RE.test(dir)) continue;
      out.push(path.join(base, dir, 'Scripts'));
    }
  }
  for (const dir of loosePythonDirs(ctx)) out.push(path.join(dir, 'Scripts'));
  return out;
}

/** python.exe 所在目录：<根> 与 <根>/Python311 */
function pythonRootDirs(ctx) {
  const out = [];
  for (const base of pythonBases(ctx)) {
    out.push(base);
    for (const dir of ctx.probe.readdir(base)) {
      if (typeof dir !== 'string' || !PYTHON_DIR_RE.test(dir)) continue;
      out.push(path.join(base, dir));
    }
  }
  out.push(...loosePythonDirs(ctx));
  return out;
}

/** 常见安装位置（按工具分别列；winget Links 是四个工具共用的一站） */
function commonDirsFor(key, ctx) {
  const out = [path.join(ctx.localAppData, ...WINGET_SEGMENTS, 'Links')];
  if (key === 'ffmpeg') {
    out.push(...wingetPackageDirs('ffmpeg', ctx));
    out.push(path.join(ctx.programFiles, 'ffmpeg', 'bin'));
    out.push(path.join(ctx.systemDrive, 'ffmpeg', 'bin'));
    out.push(path.join(ctx.programFiles, 'ffmpeg'));
    out.push(path.join(ctx.systemDrive, 'ffmpeg'));
  } else if (key === 'edge-tts') {
    out.push(...pythonScriptsDirs(ctx));
  } else if (key === 'python') {
    out.push(...pythonRootDirs(ctx));
  }
  return out;
}

/**
 * 解析单个工具的绝对路径（不执行、不抛异常）。
 *
 * @param {string} name 如 'ffmpeg' / 'ffprobe' / 'edge-tts' / 'python'
 * @param {{appRoot?:string,resourcesPath?:string,env?:object,exists?:Function,isFile?:Function,
 *          readdir?:Function,homedir?:string,platform?:string}} opts
 * @returns {{path:string|null, source:'bundled'|'path'|'common'|null}}
 */
export function resolveTool(name, opts = {}) {
  try {
    const platform = opts.platform || process.platform;
    const names = executableNames(name, platform);
    if (names.length === 0) return { path: null, source: null };

    // 1) 安装包自带
    const bundled = bundledBinDirs(opts).map((dir) => ({ dir, source: SOURCE.BUNDLED }));
    const hitBundled = findInDirs(names, bundled, opts);
    if (hitBundled) return hitBundled;

    // 2) PATH
    const env = (opts.env && typeof opts.env === 'object') ? opts.env : process.env;
    const hitPath = findInDirs(names, splitPathValue(envValue(env, 'Path'), platform), {
      ...opts,
      source: SOURCE.PATH,
    });
    if (hitPath) return hitPath;

    // 3) 常见安装位置
    const ctx = toolContext(opts);
    const hitCommon = findInDirs(names, commonDirsFor(toolKey(name), ctx), {
      ...opts,
      source: SOURCE.COMMON,
    });
    if (hitCommon) return hitCommon;

    return { path: null, source: null };
  } catch {
    return { path: null, source: null };
  }
}

/**
 * 一次性体检四个工具（只定位，不执行）。
 *
 * ok 的口径：ffmpeg 与 ffprobe 都在就算 ok —— 配音可选（没有 edge-tts 只出默片）。
 * missing / hints 只列缺的那些，cmd 直接可复制粘贴。
 *
 * @param {object} opts 与 resolveTool 相同的注入参数
 * @returns {{ffmpeg:object,ffprobe:object,edgeTts:object,python:object,
 *            ok:boolean, missing:string[],
 *            hints:Array<{name:string,label:string,cmd:string,why:string}>}}
 */
export function probeMediaTools(opts = {}) {
  const found = {};
  const missing = [];
  const hints = [];

  for (const def of TOOL_DEFS) {
    const hit = resolveTool(def.name, opts);
    found[def.key] = { path: hit.path, source: hit.source };
    if (hit.path) continue;
    missing.push(def.label);
    hints.push({ name: def.key, label: def.label, cmd: def.hint.cmd, why: def.hint.why });
  }

  return {
    ffmpeg: found.ffmpeg,
    ffprobe: found.ffprobe,
    edgeTts: found.edgeTts,
    python: found.python,
    ok: Boolean(found.ffmpeg.path && found.ffprobe.path),
    missing,
    hints,
  };
}

/**
 * 版本探测要执行的参数（本模块不 spawn，调用方自己跑）。
 * 每次返回新数组，调用方改了也不影响下次。
 *
 * @returns {{ffmpeg:string[],ffprobe:string[],edgeTts:string[],python:string[]}}
 */
export function versionArgs() {
  return {
    ffmpeg: [...VERSION_ARGS.ffmpeg],
    ffprobe: [...VERSION_ARGS.ffprobe],
    edgeTts: [...VERSION_ARGS.edgeTts],
    python: [...VERSION_ARGS.python],
  };
}
