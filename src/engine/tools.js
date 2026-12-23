// 自动查找系统工具路径（换电脑不需要改代码）
//
// 设计要点：
//  1. 查找顺序：winget 包目录 → 常见安装目录 → ffmpeg 同目录 → PATH
//  2. findFFprobe 不再用正则从 ffmpeg 路径推导（那条路径在回退时会静默失效，
//     导致每段配音都被当成 5 秒、字幕与画面错位且不报错）
//  3. 找不到时返回裸命令名，由 verifyMediaTools() 统一报错，
//     避免在 import 阶段直接抛异常导致堆栈难读
import fs from 'fs-extra';
import { spawnSync, execSync } from 'child_process';
import path from 'path';
import os from 'os';

function wingetPackagesDir() {
  return path.join(os.homedir(), 'AppData/Local/Microsoft/WinGet/Packages');
}

/** 在 winget 包目录里枚举 <pkg>/<ver>/bin/<exe> 之类的候选路径 */
function wingetExeCandidates(exeName) {
  const out = [];
  try {
    const base = wingetPackagesDir();
    if (!fs.existsSync(base)) return out;
    for (const d of fs.readdirSync(base)) {
      // ffmpeg 与 ffprobe 同属 ffmpeg 包，包名里含 "ffmpeg"
      if (!/ffmpeg/i.test(d) && !/ffprobe/i.test(d)) continue;
      const full = path.join(base, d);
      let subs = [];
      try {
        subs = fs.readdirSync(full);
      } catch (_) {
        continue;
      }
      for (const s of subs) {
        out.push(path.join(full, s, 'bin', exeName));
        out.push(path.join(full, s, exeName));
        out.push(path.join(full, exeName));
      }
      out.push(path.join(full, 'bin', exeName));
    }
  } catch (_) {
    /* ignore */
  }
  return out;
}

function firstExisting(candidates) {
  for (const c of candidates) {
    try {
      if (c && fs.existsSync(c)) return c.replace(/\\/g, '/');
    } catch (_) {
      /* ignore */
    }
  }
  return null;
}

/** PATH 查找；找不到时返回裸命令名（由 verifyMediaTools 负责报错） */
function fromPath(name) {
  try {
    const r = execSync(`where ${name}`, {
      encoding: 'utf-8',
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
    });
    const line = r.trim().split(/\r?\n/)[0];
    if (line && fs.existsSync(line.trim())) return line.trim().replace(/\\/g, '/');
  } catch (_) {
    /* ignore */
  }
  return name;
}

export function findFFmpeg() {
  const hit = firstExisting([
    ...wingetExeCandidates('ffmpeg.exe'),
    'C:/Program Files/ffmpeg/bin/ffmpeg.exe',
    'C:/ffmpeg/bin/ffmpeg.exe',
  ]);
  return hit || fromPath('ffmpeg');
}

export function findFFprobe() {
  // 1) 优先取 ffmpeg 同目录（winget / 手动解压都是这个布局）
  const ff = findFFmpeg();
  if (ff && path.isAbsolute(ff)) {
    const sibling = path.join(path.dirname(ff), 'ffprobe.exe');
    if (fs.existsSync(sibling)) return sibling.replace(/\\/g, '/');
  }

  // 2) winget / 常见安装目录
  const hit = firstExisting([
    ...wingetExeCandidates('ffprobe.exe'),
    'C:/Program Files/ffmpeg/bin/ffprobe.exe',
    'C:/ffmpeg/bin/ffprobe.exe',
  ]);
  if (hit) return hit;

  // 3) PATH
  return fromPath('ffprobe');
}

export function findEdgeTTS() {
  const home = os.homedir();
  // 1. 扫描 Python Scripts 目录
  //    注意：Windows 版 Python 官方安装器默认装在 %LOCALAPPDATA%\Python3xx（**没有 Programs 段**），
  //    旧实现只认 Programs/Python，实际路径漏扫，只能退回 PATH 裸名；
  //    裸名靠 CreateProcess 补 .exe 解析，冷启动要 8 秒以上，撞上 10 秒版本检查就 ETIMEDOUT。
  const pythonDirs = [
    path.join(home, 'AppData/Local/Programs/Python'),
    path.join(home, 'AppData/Local'),
    path.join(home, 'AppData/Roaming/Python'),
    path.join(home, 'AppData/Local/Programs/Python/Launcher'),
    'C:/Python',
  ];

  const candidates = [];
  try {
    for (const base of pythonDirs) {
      if (!fs.existsSync(base)) continue;
      const versions = fs.readdirSync(base);
      for (const v of versions) {
        // AppData/Local 目录下混着几十个无关目录，只认 Python3xx / Python 形状
        if (base === path.join(home, 'AppData/Local') && !/^Python\d/i.test(v)) continue;
        candidates.push(path.join(base, v, 'Scripts', 'edge-tts.exe'));
      }
    }
  } catch (_) {
    /* ignore */
  }

  // 2. 项目内 venv（camoufox 环境等）—— 用绝对路径直接跑 python -m edge_tts 兜底时也会用到
  candidates.push(path.join(home, 'AppData/Local/FoxProfile/.venv/Scripts/edge-tts.exe'));

  const hit = firstExisting(candidates);
  if (hit) return hit;

  // 3. PATH 查找
  return fromPath('edge-tts');
}

/** 实际执行一次版本命令，确认「找得到」且「跑得起来」 */
export function verifyTool(exePath, versionFlag = '-version', timeoutMs = 20000) {
  try {
    // 用 spawnSync + argv 数组，不再拼 shell 字符串（P1-7）：
    // 路径里带 & 或空格时，拼字符串会被 cmd 当成命令分隔符
    // 超时给 20s 不是 10s：edge-tts.exe 是 pip 生成的启动器，冷启动要现 import
    // Python 与一堆依赖，实测宿主机 8.5s、虚拟机空闲 0.9s —— 10s 在负载高时必然误判。
    const r = spawnSync(exePath, [versionFlag], {
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: timeoutMs,
      encoding: 'utf-8',
      windowsHide: true,
    });
    if (r.error) throw r.error;
    if (r.status !== 0) throw new Error(`退出码 ${r.status}`);
    return { ok: true, version: String(r.stdout || '').split('\n')[0].trim() };
  } catch (e) {
    const timedOut = e && (e.code === 'ETIMEDOUT' || /ETIMEDOUT/.test(e.message || ''));
    const msg = timedOut
      ? `启动超时（${timeoutMs}ms）— 机器负载高或该程序冷启动慢，不代表工具损坏`
      : (e.message || String(e)).split('\n')[0];
    return { ok: false, error: msg, timedOut: Boolean(timedOut) };
  }
}

/**
 * 真实合成一句话，验证 edge-tts **到底能不能用**。
 *
 * 只查 `--version` 等于没查：微软轮换语音接口令牌后，旧客户端版本号照常打印，
 * 真去合成却直接 403（实测 edge-tts 7.2.7，升到 7.3.1 才恢复）。
 * 这个探测只花几百毫秒、完全免费，但能挡住"烧完 9 张图才发现配音坏了"。
 */
export function probeEdgeTTS(exePath, timeoutMs = 60000) {
  // 单次真实合成：实测 3.7s（虚拟机空闲）/ 8.5s（宿主机冷启动）。
  // 默认给 60s 而不是 25s：25s 在批量任务并发、磁盘/网络抖动时会被顶掉，
  // 而这里一旦超时，index.js 会整轮中止，等于白等一场。
  // 超时后再重试一次（2 倍预算）——超时是"没测出结果"，不是"工具坏了"。
  const attempt = (budget) => {
    const probeFile = path.join(os.tmpdir(), `xnowpost-tts-probe-${process.pid}.mp3`);
    try {
      const r = spawnSync(exePath, [
        '--voice', 'zh-CN-XiaoxiaoNeural',
        '--text', '测试',
        '--write-media', probeFile,
      ], {
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: budget,
        encoding: 'utf-8',
        windowsHide: true,
      });
      if (r.error) throw r.error;
      const size = fs.existsSync(probeFile) ? fs.statSync(probeFile).size : 0;
      if (size <= 0) {
        const detail = String(r.stderr || '')
          .split('\n').map(l => l.trim()).filter(Boolean).pop() || `退出码 ${r.status}`;
        throw new Error(`无法合成语音（${detail.substring(0, 160)}）`);
      }
      return { ok: true, bytes: size };
    } catch (e) {
      const code = e && e.code;
      const timedOut = code === 'ETIMEDOUT' || /ETIMEDOUT/.test(e.message || '');
      return { ok: false, timedOut, error: (e.message || String(e)).split('\n')[0] };
    } finally {
      try { fs.removeSync(probeFile); } catch (_) { /* 清理失败不影响结果 */ }
    }
  };

  const first = attempt(timeoutMs);
  if (first.ok || !first.timedOut) return first;
  const second = attempt(timeoutMs * 2);
  // 第二次只要不是超时，就必须原样返回它的真实原因（403 / 0 字节 / 退出码）——
  // 无条件改写成"都超时"会把「客户端过期要 pip 升级」这条唯一有用的提示吞掉。
  if (second.ok || !second.timedOut) return second;
  return {
    ok: false,
    timedOut: true,
    error: `两次合成探测都超时（${timeoutMs}ms / ${timeoutMs * 2}ms）— 机器负载过高，未证明工具损坏`,
  };
}

/**
 * 三项外部依赖的整体体检结果（供启动预检 / 环境检查复用）
 *
 * 全部是 **spawnSync 同步调用**，会占满调用线程。所以超时必须可调：
 * 引擎侧（子进程，随便等）用默认的 20s/60s+重试；
 * Electron 主进程（`electron/main.js` 环境检查）跑在 UI 线程上，必须传短预算，
 * 否则 edge-tts 冷启动慢的时候主窗口会冻住几分钟。
 *
 * @param {{verifyTimeoutMs?: number, probeTimeoutMs?: number}} [opts]
 */
export function verifyMediaTools(opts = {}) {
  const verifyMs = Number(opts.verifyTimeoutMs) > 0 ? Number(opts.verifyTimeoutMs) : 20000;
  const probeMs = Number(opts.probeTimeoutMs) > 0 ? Number(opts.probeTimeoutMs) : 60000;
  const ffmpeg = findFFmpeg();
  const ffprobe = findFFprobe();
  const edgeTts = findEdgeTTS();
  const edgeTtsInfo = { path: edgeTts, ...verifyTool(edgeTts, '--version', verifyMs) };
  return {
    ffmpeg: { path: ffmpeg, ...verifyTool(ffmpeg, '-version', verifyMs) },
    ffprobe: { path: ffprobe, ...verifyTool(ffprobe, '-version', verifyMs) },
    edgeTts: edgeTtsInfo,
    // 版本对 ≠ 能用：再加一次真实合成探测
    edgeTtsSpeech: edgeTtsInfo.ok
      ? { path: edgeTts, ...probeEdgeTTS(edgeTts, probeMs) }
      : {
        ok: false,
        path: edgeTts,
        timedOut: Boolean(edgeTtsInfo.timedOut),
        error: edgeTtsInfo.timedOut
          ? `edge-tts 版本检查超时（未证明损坏）：${edgeTtsInfo.error}`
          : 'edge-tts 本身不可用，跳过合成探测',
      },
  };
}
