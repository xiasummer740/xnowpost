/**
 * 给所有 Camoufox 环境关掉 Firefox 的「窗口遮挡检测」。
 *
 * 为什么（2026-11-15 真机，INS10 反复失败的真因）：
 *   后台模式把浏览器窗口停到屏幕外后，Firefox 认为窗口"被遮挡"，会把内容进程降级/挂起；
 *   于是 FoxProfile 的 `/page/*` 通道 60 秒无响应 → 脚本报
 *   `Browser did not respond: timed out`，一个号白跑（用户手动点「启动」是可见窗口，所以他那边正常）。
 *   关掉遮挡检测后，窗口在屏幕外也保持页面正常运行。
 *
 * 用法：
 *   node scripts\set-firefox-occlusion-prefs.mjs                 # 默认 E:\software\FoxProfile\camoufox_data
 *   node scripts\set-firefox-occlusion-prefs.mjs --data D:\fox\camoufox_data
 *   node scripts\set-firefox-occlusion-prefs.mjs --dry-run
 *
 * 注意：这是**本机 FoxProfile 配置**，不在仓库里；重装 FoxProfile / 新建环境后要再跑一次
 * （脚本会跳过以 `_` 开头的备份目录）。
 */
import fs from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
const val = (k, d = '') => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 && argv[i + 1] ? String(argv[i + 1]) : d;
};
const DRY = argv.includes('--dry-run');
const DATA = val('data', 'E:\\software\\FoxProfile\\camoufox_data');

const PREFS = `// 2026-11-15 XNOWPost：屏幕外的窗口也要保持页面正常运行
// （Firefox 的窗口遮挡检测会把内容进程挂起 → FoxProfile /page/* 60 秒无响应）
user_pref("widget.windows.window_occlusion_tracking.enabled", false);
user_pref("widget.windows.window_occlusion_tracking.available", false);
`;

if (!fs.existsSync(DATA)) {
  console.error(`❌ 找不到数据目录：${DATA}`);
  process.exit(1);
}

const dirs = fs.readdirSync(DATA, { withFileTypes: true })
  .filter((e) => e.isDirectory() && !e.name.startsWith('_'))
  .map((e) => e.name);

let changed = 0;
for (const name of dirs) {
  const dir = path.join(DATA, name);
  // 只处理真正的 profile：有 prefs.js 或 cookies.sqlite
  if (!fs.existsSync(path.join(dir, 'prefs.js')) && !fs.existsSync(path.join(dir, 'cookies.sqlite'))) continue;
  const file = path.join(dir, 'user.js');
  const old = fs.existsSync(file) ? fs.readFileSync(file, 'utf-8') : '';
  if (old.includes('window_occlusion_tracking')) {
    console.log(`  = ${name}：已有设置`);
    continue;
  }
  if (DRY) {
    console.log(`  · ${name}：会写 user.js`);
    continue;
  }
  fs.writeFileSync(file, PREFS, 'utf-8');
  changed += 1;
  console.log(`  ✓ ${name}：已写 user.js`);
}

console.log(`\n${DRY ? '（演练）' : ''}处理 ${dirs.length} 个目录，写入 ${changed} 个`);
console.log('生效方式：环境下次启动时自动读取（正在运行的浏览器要重启一次）。');
