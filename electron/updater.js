let autoUpdater = null;
let mainWindow = null;
let initialized = false;

export function initUpdater(window) {
  if (initialized) return;
  mainWindow = window;
  initialized = true;

  // 延迟加载 electron-updater，避开 app 未就绪的问题
  import('electron-updater').then(mod => {
    const pkg = mod.default || mod;
    autoUpdater = pkg.autoUpdater;
    if (!autoUpdater) { console.error('electron-updater: autoUpdater not found'); return; }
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
      mainWindow?.webContents.send('update:available', {
        version: info.version,
        releaseDate: info.releaseDate,
      });
    });

    autoUpdater.on('update-not-available', () => {
      mainWindow?.webContents.send('update:not-available');
    });

    autoUpdater.on('download-progress', (progress) => {
      mainWindow?.webContents.send('update:progress', {
        percent: Math.round(progress.percent),
        bytesPerSecond: progress.bytesPerSecond,
        total: progress.total,
        transferred: progress.transferred,
      });
    });

    autoUpdater.on('update-downloaded', () => {
      mainWindow?.webContents.send('update:downloaded');
    });

    autoUpdater.on('error', (err) => {
      console.error('自动更新错误:', err.message);
      // 错误也传回前端，替代沉默的"已是最新版本"
      mainWindow?.webContents.send('update:error', err.message || '检查更新失败');
    });

    // 首次检查
    checkForUpdates();

    // 每 10 分钟自动检查一次（原 30 分钟，老板嫌等太久）；重启软件仍会立刻查一次
    setInterval(() => checkForUpdates(), 10 * 60 * 1000);
  }).catch(err => {
    console.error('electron-updater 加载失败:', err.message);
  });
}

export function downloadUpdate() {
  if (!autoUpdater) {
    console.warn('downloadUpdate: autoUpdater 未就绪');
    return;
  }
  autoUpdater.downloadUpdate();
}

export function quitAndInstall() {
  if (!autoUpdater) {
    console.warn('quitAndInstall: autoUpdater 未就绪');
    return;
  }
  /**
   * 2026-12-06 老板：「中间那个弹窗进度可以静默省掉，像大多数 app 一样，
   * 点了更新过一会直接自动打开已经安装好的新版」。
   *
   * 原来调的是 `quitAndInstall()`，两个参数都是默认 false ——
   * 于是 NSIS 会弹出「XNOWPost 安装 / 正在安装，请稍候…」那个进度窗口，
   * 老板要守在旁边看着它跑完。
   *
   * 第一个参数 isSilent=true：走 `/S` 静默安装，不显示安装界面；
   * 第二个参数 isForceRunAfter=true：装完自动把新版拉起来（不能依赖用户自己去找图标）。
   */
  autoUpdater.quitAndInstall(true, true);
}

export function checkForUpdates() {
  if (!autoUpdater) {
    console.warn('checkForUpdates: autoUpdater 未就绪，稍后重试');
    return;
  }
  autoUpdater.checkForUpdates().catch(err => {
    console.error('检查更新失败:', err.message);
    mainWindow?.webContents.send('update:error', err.message || '检查更新失败');
  });
}
