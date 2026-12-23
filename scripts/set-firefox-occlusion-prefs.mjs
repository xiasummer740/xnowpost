/**
 * 给所有 Camoufox 环境关掉 Firefox 的「窗口遮挡检测」（手动全量补一遍）。
 *
 * 为什么（2026-11-15 真机，INS10 反复失败的真因）：
 *   后台模式把浏览器窗口停到屏幕外后，Firefox 认为窗口"被遮挡"，会把内容进程降级/挂起；
 *   于是 FoxProfile 的 `/page/*` 通道 60 秒无响应 → 脚本报
 *   `Browser did not respond: timed out`，一个号白跑。
 *   2026-12-09 老板又撞到同一个病：窗口被别的程序挡住，页面就不动。
 *
 * 现在**运行时已经自愈**（`foxLaunch` 启动前自动补，见 src/collector/fox-prefs.js），
 * 这个脚本只用于"一次补齐全量"，或者排查时核对谁还缺。
 *
 * 用法：
 *   node scripts\set-firefox-occlusion-prefs.mjs                # 自动解析内核数据目录
 *   node scripts\set-firefox-occlusion-prefs.mjs --data D:\fox\camoufox_data
 *   node scripts\set-firefox-occlusion-prefs.mjs --dry-run
 *
 * 改了什么（2026-12-09）：
 *   - 数据目录改走 `resolveFoxDataDir()`，不再写死 `E:\software\FoxProfile`
 *     （客户机装在 %LOCALAPPDATA% 时原来会直接报「找不到数据目录」）；
 *   - 写入改成**只追加缺的行**，不再整文件覆盖 user.js（原来会把别的指纹设置冲掉）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { resolveFoxDataDir } from '../src/paths.js';
import { ensureOcclusionPrefs, OCCLUSION_PREFS } from '../src/collector/fox-prefs.js';

const argv = process.argv.slice(2);
const val = (k, d = '') => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 && argv[i + 1] ? String(argv[i + 1]) : d;
};
const DRY = argv.includes('--dry-run');
const DATA = path.resolve(val('data', resolveFoxDataDir()));

if (!fs.existsSync(DATA)) {
  console.error(`❌ 找不到数据目录：${DATA}`);
  process.exit(1);
}

const dirs = fs.readdirSync(DATA, { withFileTypes: true })
  .filter((e) => e.isDirectory() && !e.name.startsWith('_'))
  .map((e) => e.name);

let changed = 0;
let already = 0;
let skipped = 0;
const failed = [];
for (const name of dirs) {
  const dir = path.join(DATA, name);
  // 只处理真正的 profile：有 prefs.js 或 cookies.sqlite
  if (!fs.existsSync(path.join(dir, 'prefs.js')) && !fs.existsSync(path.join(dir, 'cookies.sqlite'))) {
    skipped += 1;
    continue;
  }
  if (DRY) {
    const file = path.join(dir, 'user.js');
    const old = fs.existsSync(file) ? fs.readFileSync(file, 'utf-8') : '';
    const missing = OCCLUSION_PREFS.filter((p) => !old.includes(p));
    if (missing.length) { console.log(`  · ${name}：缺 ${missing.length} 项`); changed += 1; }
    else { console.log(`  = ${name}：已有设置`); already += 1; }
    continue;
  }
  const r = ensureOcclusionPrefs(DATA, name);
  if (!r.ok) { failed.push(`${name}：${r.reason}`); continue; }
  if (r.added) { changed += 1; console.log(`  ✓ ${name}：已补 user.js`); }
  else { already += 1; console.log(`  = ${name}：已有设置`); }
}

console.log(`\n${DRY ? '（演练）' : ''}数据目录 ${DATA}`);
console.log(`处理 ${dirs.length} 个目录：写入 ${changed}、已有 ${already}、跳过 ${skipped}`);
if (failed.length) console.log(`失败 ${failed.length}：\n  ${failed.join('\n  ')}`);
if (changed && !DRY) console.log('生效方式：环境下次启动时自动读取（正在运行的浏览器要重启一次）。');
