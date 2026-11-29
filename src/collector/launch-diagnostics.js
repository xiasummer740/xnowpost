/**
 * 启动失败现场落盘
 *
 * 为什么要有这个（2026-11-02 14:00 事故复盘）：
 * 那一轮养号 TK01/TK02 各报「环境 TKxx 的浏览器进程起来了，但页面 150 秒都没就绪」，
 * 事后想查却发现**什么证据都没有** —— 只有一行文案，FoxProfile 侧日志也没落当天文件
 * （10-31 那轮连 foxprofile 日志都缺）。于是「到底是 profile 锁、残留 camoufox、
 * 控制通道没登记，还是 FoxProfile 自己半死不活」永远只能猜。
 *
 * 口径：**启动超时那一刻**把现场原样抓下来（HTTP 原始响应 + 进程 + profile 锁 + 服务端日志尾部），
 * 写进 `output/<日期>/launch-fail-<HHMM>-<env>.json`，日志里打一行路径。
 * 这个模块永不抛错：诊断失败不能反过来把主流程搞挂。
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import axios from 'axios';
import { dataPath } from '../paths.js';

/** FoxProfile 的 camoufox_data 目录（每个环境一个子目录） */
function foxDataDir() {
  return process.env.FOXPROFILE_DATA || 'E:/software/FoxProfile/camoufox_data';
}

/** FoxProfile 自己的日志目录（服务端控制台 + 每日 log） */
function foxLogDir() {
  return process.env.FOXPROFILE_LOGS || 'E:/software/FoxProfile/logs';
}

/** 单个探针返回的 data 最多保留多少字符（tabs 列表可能很长） */
const MAX_VALUE_CHARS = 4000;
/** 服务端日志只留最后多少行 */
const LOG_TAIL_LINES = 120;
/** 每行日志最多保留多少字符 */
const LOG_LINE_CHARS = 300;

/** 本地日期（sv-SE = YYYY-MM-DD，和调度器/日志命名一致；不能用 toISOString，那是 UTC） */
export function localDate(d = new Date()) {
  return d.toLocaleDateString('sv-SE');
}

/** 本地时间 HHMM（失败文件名用） */
export function localHhmm(d = new Date()) {
  return `${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;
}

/** 读文本的最后 n 行（去掉空行，超长行截断） */
export function tailLines(text, n = LOG_TAIL_LINES, maxChars = LOG_LINE_CHARS) {
  const lines = String(text || '')
    .split(/\r?\n/)
    .map((s) => s.replace(/\s+$/, ''))
    .filter(Boolean);
  return lines.slice(-Math.max(1, n)).map((s) => (s.length > maxChars ? `${s.slice(0, maxChars)}…` : s));
}

/** 任意值 → 可落盘的短 JSON（超长截断，循环引用/不可序列化一律降级成字符串） */
export function truncateValue(value, max = MAX_VALUE_CHARS) {
  let text;
  try {
    text = typeof value === 'string' ? value : JSON.stringify(value);
  } catch (_) {
    text = String(value);
  }
  if (text === undefined) return null;
  if (text.length <= max) {
    try {
      return JSON.parse(text);
    } catch (_) {
      return text;
    }
  }
  return `${text.slice(0, max)}…（原长 ${text.length} 字符，已截断）`;
}

/** 一行摘要（写进日志用，别把整份 JSON 塞进日志） */
export function describeLaunchFailure(record = {}) {
  const env = record.env || '?';
  const waited = Number.isFinite(record.waitedMs) ? `${Math.round(record.waitedMs / 1000)}s` : '未知时长';
  const probes = Array.isArray(record.probes) ? record.probes : [];
  const tabs = probes.find((p) => /\/page\/tabs/.test(String(p.path || '')));
  let tabsState = '没抓到';
  if (tabs) {
    if (tabs.status !== undefined && tabs.status !== null) tabsState = `HTTP ${tabs.status}`;
    else if (tabs.error) tabsState = `请求失败（${tabs.error}）`;
    else tabsState = '无状态';
  }
  const running = (probes.find((p) => String(p.path || '') === '/browser')?.data?.running) || [];
  const procCount = Array.isArray(record.processes) ? record.processes.length : 0;
  const lock = record.profile?.parentLock ? 'parent.lock 还在' : '无 parent.lock';
  return `📋 ${env} 启动失败现场：等了 ${waited}，tabs=${tabsState}，/browser 里${running.includes(env) ? '有' : '没有'}它，`
    + `camoufox 进程 ${procCount} 个，${lock}`;
}

/** 带原始状态码的探针（`call()` 只回 data，拿不到 status，复盘时恰恰需要它） */
async function rawProbe(base, urlPath, { timeout = 8000 } = {}) {
  const root = String(base || process.env.FOXPROFILE_API || 'http://127.0.0.1:8000/api/v1').replace(/\/+$/, '');
  const url = `${root}${urlPath}`;
  try {
    const resp = await axios.request({
      url,
      method: 'GET',
      timeout,
      validateStatus: () => true,
      headers: { 'Content-Type': 'application/json' },
    });
    return { path: urlPath, status: resp.status, data: truncateValue(resp.data) };
  } catch (e) {
    return { path: urlPath, error: e.code || e.message || String(e) };
  }
}

/** 该环境残留的 camoufox 进程（命令行里带 camoufox_data\<env>） */
function listCamoufoxFor(name) {
  if (process.platform !== 'win32') return Promise.resolve([]);
  const seg = String(name || '').replace(/['"]/g, '');
  if (!seg) return Promise.resolve([]);
  const ps = [
    `$n='${seg}';`,
    "Get-CimInstance Win32_Process -Filter \"Name='camoufox.exe'\" |",
    "  Where-Object { $_.CommandLine -and $_.CommandLine -match [regex]::Escape(\"camoufox_data\\\" + $n) } |",
    '  ForEach-Object { "$($_.ProcessId) $($_.CreationDate) $($_.CommandLine)" }',
  ].join(' ');
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps],
      { windowsHide: true, timeout: 20000, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout) => {
        if (err) return resolve([]);
        const rows = String(stdout || '')
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean)
          .map((line) => {
            const [pid, created, ...rest] = line.split(' ');
            return { pid, created, cmd: rest.join(' ').slice(0, 400) };
          });
        resolve(rows);
      });
  });
}

/** FoxProfile 服务端日志尾部（按 mtime 取最新文件；日志可能早已停写，所以带上最后写入时间） */
function readFoxLogTail(dir = foxLogDir()) {
  try {
    if (!fs.existsSync(dir)) return { dir, found: false };
    const files = fs.readdirSync(dir)
      .filter((f) => /\.(log|txt)$/i.test(f))
      .map((f) => {
        const full = path.join(dir, f);
        const st = fs.statSync(full);
        return { file: full, size: st.size, mtime: st.mtime };
      })
      .sort((a, b) => b.mtime - a.mtime);
    if (!files.length) return { dir, found: false };
    const newest = files[0];
    // 只读尾部 256 KB，5.8 MB 的 console.log 不该整份读进内存
    const readFrom = Math.max(0, newest.size - 256 * 1024);
    const fd = fs.openSync(newest.file, 'r');
    let text = '';
    try {
      const buf = Buffer.alloc(newest.size - readFrom);
      fs.readSync(fd, buf, 0, buf.length, readFrom);
      text = buf.toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
    return {
      dir,
      found: true,
      file: newest.file,
      size: newest.size,
      lastWrite: newest.mtime.toISOString(),
      staleMinutes: Math.round((Date.now() - newest.mtime.getTime()) / 60000),
      others: files.slice(1, 5).map((f) => path.basename(f.file)),
      tail: tailLines(text, LOG_TAIL_LINES),
    };
  } catch (e) {
    return { dir, found: false, error: e.message };
  }
}

/** profile 目录状态：锁文件在不在（进程被强杀后它不会自己清）、cookie 库在不在 */
function readProfileState(name) {
  const dir = path.join(foxDataDir(), String(name || ''));
  const out = { dir };
  try { out.exists = fs.existsSync(dir); } catch (_) { out.exists = false; }
  for (const f of ['parent.lock', 'cookies.sqlite', 'tabs.json']) {
    try { out[f.replace('.', '_')] = fs.existsSync(path.join(dir, f)); } catch (_) { out[f.replace('.', '_')] = null; }
  }
  out.parentLock = out.parent_lock === true;
  return out;
}

/**
 * 收集现场（全部探针并行；任何一个失败都不影响其它）
 * @param {string} name 环境名
 * @param {string} base FoxProfile 接口地址
 */
export async function collectLaunchDiagnostics(name, base, { extra = {}, deps = {} } = {}) {
  const probe = deps.probe || rawProbe;
  const listProcs = deps.listProcs || listCamoufoxFor;
  const readLog = deps.readLog || readFoxLogTail;
  const seg = encodeURIComponent(String(name || ''));

  const [info, browser, tabs, processes] = await Promise.all([
    probe(base, '/info'),
    probe(base, '/browser'),
    probe(base, `/browser/${seg}/page/tabs`),
    Promise.resolve(listProcs(name)).catch(() => []),
  ]);

  // 日志读取允许注入同步实现（单测），也允许异步实现，这里统一成 Promise
  let foxLog;
  try {
    foxLog = await Promise.resolve(readLog());
  } catch (e) {
    foxLog = { found: false, error: e.message };
  }

  return {
    env: name,
    base: String(base || process.env.FOXPROFILE_API || 'http://127.0.0.1:8000/api/v1'),
    probes: [info, browser, tabs],
    processes,
    profile: readProfileState(name),
    foxLog,
    extra,
  };
}

/** 落盘（目录不存在就建；返回文件路径） */
export async function saveLaunchDiagnostics(record, { dir } = {}) {
  const when = new Date();
  const outDir = dir || dataPath('output', localDate(when));
  await fs.promises.mkdir(outDir, { recursive: true });
  const safeEnv = String(record.env || 'env').replace(/[^\w.-]/g, '_');
  const file = path.join(outDir, `launch-fail-${localHhmm(when)}-${safeEnv}.json`);
  const body = {
    capturedAt: when.toISOString(),
    capturedAtLocal: when.toLocaleString('sv-SE'),
    ...record,
  };
  await fs.promises.writeFile(file, JSON.stringify(body, null, 2), 'utf8');
  return file;
}

/**
 * 组合：收集 + 落盘，**永不抛错**
 * @returns {Promise<{file?:string, record?:object, summary?:string, error?:string}>}
 */
export async function captureLaunchFailure(name, base, opts = {}) {
  try {
    const record = await collectLaunchDiagnostics(name, base, opts);
    record.waitedMs = opts.waitedMs;
    record.readySeconds = opts.readySeconds;
    record.phase = opts.phase || 'page-not-ready';
    const file = await saveLaunchDiagnostics(record, { dir: opts.dir });
    return { file, record, summary: describeLaunchFailure(record) };
  } catch (e) {
    return { error: e.message || String(e) };
  }
}

export default { captureLaunchFailure, collectLaunchDiagnostics, saveLaunchDiagnostics, describeLaunchFailure, tailLines, truncateValue };
