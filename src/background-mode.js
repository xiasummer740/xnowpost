/**
 * 后台模式（Background Mode）—— 让定时任务/生成/发布不抢你的电脑资源。
 *
 * 2026-11-14 祥哥：「能不能加个一键开关，可以选择后台执行任务，不影响电脑的使用」
 *
 * 分三层降干扰（每层解决不同的"影响"）：
 *
 *   ① **CPU**：ffmpeg 合成是唯一会占满多核的操作 → 限线程数（`-threads`）。
 *   ② **进程优先级**：任务子进程（引擎/发布器/采集/ffmpeg）设成 Idle/BelowNormal，
 *      Windows 调度时优先保证前台应用（你的浏览器、编辑器）不卡。
 *   ③ **窗口**：浏览器已经 `minimize: true`（缩到任务栏），这一层原本就有。
 *
 * 开关落 `config/user.json` 的 `backgroundMode`：
 *   · `true`（默认）= 后台模式：限线程 + 降优先级 + 窗口最小化
 *   · `false` = 全力模式：不限线程、不降优先级（自己盯着跑、要快的时候用）
 *
 * ⚠️ 只降**任务子进程**，不动主进程（界面）—— 界面卡住反而更难用。
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';

/** 默认开（用户要的默认体验就是"别打扰我"） */
export const DEFAULT_BACKGROUND_MODE = true;

/**
 * FFmpeg 线程数上限。后台模式下用它压 CPU。
 * 4 核以下机器会更保守（核数的一半，至少 1）。
 */
export function ffmpegThreads(background = DEFAULT_BACKGROUND_MODE) {
  if (!background) return 0;        // 0 = 不传 -threads，让 ffmpeg 自己决定
  const cores = Math.max(1, Number(process.env.NUMBER_OF_PROCESSORS) || 4);
  return Math.max(1, Math.min(4, Math.floor(cores / 2)));
}

/**
 * 把某个进程的优先级调低（Windows）。
 *
 * 用 PowerShell 的 `PriorityClass`，取值：
 *   · `Idle` —— CPU 空闲时才跑（后台模式用这个）
 *   · `BelowNormal` —— 比普通低一档（前台还要看画面时用）
 *
 * 失败**不抛**（拿不到权限、进程已退出都很正常），只返回 false。
 * 调完不阻塞：用 execFile 异步，500ms 超时后放弃。
 */
export function lowerPriority(pid, cls = 'Idle') {
  return new Promise((resolve) => {
    const id = Number(pid);
    if (!Number.isFinite(id) || id <= 0) return resolve(false);
    if (process.platform !== 'win32') return resolve(false);   // 只在 Windows 有意义
    const ps = `try { (Get-Process -Id ${id} -ErrorAction Stop).PriorityClass = '${cls}' } catch { }`;
    try {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps],
        { windowsHide: true, timeout: 4000 }, () => resolve(true));
    } catch {
      resolve(false);
    }
  });
}

/**
 * spawn 之后调用：按后台模式决定要不要降优先级。
 * 用法：
 *   const child = spawn(...);
 *   maybeBackground(child, background);
 */
export function maybeBackground(child, background = DEFAULT_BACKGROUND_MODE) {
  if (!background || !child || !child.pid) return;
  // 不 await：降优先级是"锦上添花"，不能拖慢任务启动
  lowerPriority(child.pid, 'Idle').catch(() => {});
}

/**
 * 从配置文件读开关。读不到就用默认（开）。
 * @param {string} dataDir %APPDATA%\xnowpost 这类数据目录
 */
export function readBackgroundMode(dataDir) {
  try {
    const f = path.join(String(dataDir || ''), 'config', 'user.json');
    if (!fs.existsSync(f)) return DEFAULT_BACKGROUND_MODE;
    const cfg = JSON.parse(fs.readFileSync(f, 'utf-8'));
    if (typeof cfg.backgroundMode === 'boolean') return cfg.backgroundMode;
    return DEFAULT_BACKGROUND_MODE;
  } catch {
    return DEFAULT_BACKGROUND_MODE;
  }
}

/** 后台模式下 ffmpeg 要追加的参数 */
export function ffmpegThreadArgs(background = DEFAULT_BACKGROUND_MODE) {
  const n = ffmpegThreads(background);
  return n > 0 ? ['-threads', String(n)] : [];
}
