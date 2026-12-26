import fs from 'node:fs';
import path from 'node:path';

import { pendingInstallWarning, parsePendingRecord } from '../src/updater-kernel.js';

let autoUpdater = null;
let mainWindow = null;
let initialized = false;
/** 下载完成但还没装上的版本信息（启动时从文件恢复，前端据此直接显示「立即安装」） */
let pendingDownloaded = null;

const deps = {
  /** (type, message) => void —— 主进程的 addLog，更新全过程必须落盘，否则失败后查不到任何线索 */
  log: () => {},
  /** () => Promise<number[]> —— 安装前结束安装目录内的内核进程 */
  killKernel: null,
  /** 记录「已下载待安装」的文件路径，跨重启恢复 */
  pendingFile: '',
};

function readPendingFile() {
  try {
    if (!deps.pendingFile || !fs.existsSync(deps.pendingFile)) return null;
    // 记录文件可能是 PowerShell（带 BOM）或老版本写的，解析统一交给纯函数兜住
    return parsePendingRecord(fs.readFileSync(deps.pendingFile, 'utf8'));
  } catch (_) {
    return null;
  }
}

function writePendingFile(obj) {
  try {
    if (!deps.pendingFile) return;
    fs.mkdirSync(path.dirname(deps.pendingFile), { recursive: true });
    fs.writeFileSync(deps.pendingFile, JSON.stringify(obj, null, 2), 'utf8');
  } catch (e) {
    deps.log('warning', `更新记录没写成：${e?.message || e}`);
  }
}

function clearPendingFile() {
  try {
    if (deps.pendingFile && fs.existsSync(deps.pendingFile)) fs.unlinkSync(deps.pendingFile);
  } catch (_) { /* 删不掉不影响下次安装 */ }
}

/** 页面可能还没 load 完，事件发早了收不到 */
function send(channel, payload) {
  const wc = mainWindow?.webContents;
  if (!wc || wc.isDestroyed()) return;
  const go = () => { try { wc.send(channel, payload); } catch (_) { /* 窗口已关 */ } };
  if (wc.isLoading()) wc.once('did-finish-load', go);
  else go();
}

export function initUpdater(window, opts = {}) {
  if (initialized) return;
  mainWindow = window;
  initialized = true;
  if (opts.log) deps.log = opts.log;
  if (opts.killKernel) deps.killKernel = opts.killKernel;
  if (opts.pendingFile) deps.pendingFile = opts.pendingFile;
  const log = deps.log;
  const currentVersion = opts.currentVersion || '';

  // 2026-12-25 A 机教训：装失败后没人知道。启动就先对一次账 ——
  // 「下载过 v176、现在还是 v166」= 上次安装回滚了，必须写进日志并在界面上说人话。
  const rec = readPendingFile();
  if (rec) {
    const msg = pendingInstallWarning(rec.version, currentVersion);
    if (msg) {
      log('warning', `⬆️ ${msg}`);
      pendingDownloaded = { version: rec.version, releaseDate: rec.at || '' };
    } else {
      clearPendingFile();
    }
  }

  // 延迟加载 electron-updater，避开 app 未就绪的问题
  import('electron-updater').then(mod => {
    const pkg = mod.default || mod;
    autoUpdater = pkg.autoUpdater;
    if (!autoUpdater) { log('error', 'electron-updater: autoUpdater not found'); return; }
    /**
     * 2026-12-15 老板：「静默更新最好」。
     *
     * 原来 autoDownload=false —— 查到新版只弹一句「有新版」，必须人点「下载」，
     * 下完还得再点「安装并重启」。客户装机后就再没人管了，等于永远停在首装那版。
     *
     * 现在：查到新版直接在后台下（不弹窗、不抢占），下完由 autoInstallOnAppQuit
     * 在客户关闭软件时静默装好，下次打开就是新版 —— 全程零点击。
     * 之所以不在这里直接 quitAndInstall：软件里有定时发布/养号任务在跑，
     * 下完立刻重启会把正在发的那一轮掐断。
     */
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;

    autoUpdater.on('update-available', (info) => {
      log('info', `⬆️ 发现新版本 v${info.version}（当前 v${currentVersion}），后台开始下载`);
      send('update:available', {
        version: info.version,
        releaseDate: info.releaseDate,
      });
    });

    autoUpdater.on('update-not-available', () => {
      log('info', `⬆️ 已是最新版本（v${currentVersion}）`);
      send('update:not-available');
    });

    autoUpdater.on('download-progress', (progress) => {
      const pct = Math.round(progress.percent);
      // 每 10% 记一条，239 MB 的包不至于把日志刷爆
      if (pct % 10 === 0) log('info', `⬆️ 下载更新 ${pct}%（${Math.round((progress.transferred || 0) / 1048576)}/${Math.round((progress.total || 0) / 1048576)} MB）`);
      send('update:progress', {
        percent: pct,
        bytesPerSecond: progress.bytesPerSecond,
        total: progress.total,
        transferred: progress.transferred,
      });
    });

    autoUpdater.on('update-downloaded', (info) => {
      pendingDownloaded = { version: info?.version || '', at: new Date().toISOString() };
      writePendingFile(pendingDownloaded);
      log('success', `⬆️ v${pendingDownloaded.version} 下载完成，下次退出应用时自动装（也可以现在点「立即安装」）`);
      send('update:downloaded');
    });

    autoUpdater.on('error', (err) => {
      log('error', `⬆️ 自动更新错误：${err?.message || err}`);
      // 错误也传回前端，替代沉默的"已是最新版本"
      send('update:error', err?.message || '检查更新失败');
    });

    // 上次下载的包还在 → 先把「可立即安装」告诉前端，别让用户再等一遍 239 MB
    if (pendingDownloaded) {
      send('update:available', { version: pendingDownloaded.version, releaseDate: pendingDownloaded.at });
      send('update:downloaded');
    }

    // 首次检查
    checkForUpdates();

    // 每 10 分钟自动检查一次（原 30 分钟，老板嫌等太久）；重启软件仍会立刻查一次
    const timer = setInterval(() => checkForUpdates(), 10 * 60 * 1000);
    if (timer.unref) timer.unref();
  }).catch(err => {
    log('error', `electron-updater 加载失败：${err?.message || err}`);
  });
}

export function downloadUpdate() {
  if (!autoUpdater) {
    deps.log('warning', '下载更新：更新模块还没就绪');
    return { ok: false, message: '更新模块还没就绪，稍后再点' };
  }
  autoUpdater.downloadUpdate().catch((e) => {
    deps.log('error', `⬆️ 下载更新失败：${e?.message || e}`);
    send('update:error', e?.message || '下载更新失败');
  });
  return { ok: true };
}

/**
 * 安装更新（2026-12-25 修 A 机「点了立即安装没反应、版本不变」）。
 *
 * 原来直接 quitAndInstall(true, true)：主进程退了，但 detached 起的内核
 * XNOWPostCore.exe 还占着 resources\kernel\python\ 里的文件，NSIS 静默安装
 * 覆盖不了就整包回滚 —— 界面无提示，用户只看到「重启后还是老版本」。
 * 现在：先结束安装目录内的内核进程，等 2 秒让文件句柄释放，再交给安装器。
 */
export async function quitAndInstall() {
  if (!autoUpdater) {
    deps.log('warning', '安装更新：更新模块还没就绪');
    return { ok: false, message: '更新模块还没就绪，稍后再点' };
  }
  const log = deps.log;
  log('info', '⬆️ 准备安装更新：先结束内核进程（内核占着安装目录里的 python 文件，不结束安装器会整包回滚）');
  let killed = [];
  try {
    if (deps.killKernel) killed = await deps.killKernel();
  } catch (e) {
    log('warning', `结束内核进程失败：${e?.message || e}（仍继续尝试安装）`);
  }
  if (killed?.length) log('info', `⬆️ 已结束 ${killed.length} 个内核进程（pid ${killed.join(', ')}），2 秒后启动安装器`);
  else log('info', '⬆️ 没发现占着安装目录的内核进程，直接启动安装器');
  await new Promise(r => setTimeout(r, 2000));
  try {
    // isSilent=true：走 /S 静默安装；isForceRunAfter=true：装完自动拉起新版
    autoUpdater.quitAndInstall(true, true);
    log('info', '⬆️ 安装器已启动，应用即将退出，装好后会自动打开新版');
    return { ok: true, message: '正在安装，应用会自动重启' };
  } catch (e) {
    log('error', `⬆️ 启动安装器失败：${e?.message || e}`);
    send('update:error', e?.message || '启动安装器失败');
    return { ok: false, message: e?.message || '启动安装器失败' };
  }
}

export function checkForUpdates() {
  if (!autoUpdater) {
    deps.log('warning', '检查更新：更新模块还没就绪，稍后重试');
    return { ok: false, message: '更新模块还没就绪，稍后再点' };
  }
  autoUpdater.checkForUpdates().catch(err => {
    deps.log('error', `⬆️ 检查更新失败：${err?.message || err}`);
    send('update:error', err?.message || '检查更新失败');
  });
  return { ok: true };
}

/** 给测试/诊断用：当前是否认为「有下载好待安装的包」 */
export function getPendingDownloaded() {
  return pendingDownloaded;
}
