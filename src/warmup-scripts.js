/**
 * 「这个平台的养号脚本是哪个」—— 唯一映射表。
 *
 * 为什么单独抽出来（2026-11-15）：调度器里原来是
 *   `platform === 'instagram' ? 'scripts/ins-warmup.mjs' : 'scripts/tk-warmup.mjs'`
 * —— 任何第三个平台（youtube / facebook / x）都会落到 **TikTok 养号**上，
 * 等于拿 YT01 去刷 TikTok 推荐页，跑完还不知道自己跑错了。
 *
 * 现在：表里没有的平台 = 养号未接，调度器明确跳过并写进日志（不猜）。
 * 单测 tests/unit/warmup-scripts.test.js 钉住"表里的脚本都真实存在"。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** 平台 → 养号脚本（相对仓库根） */
export const WARM_SCRIPTS = {
  tiktok: 'scripts/tk-warmup.mjs',
  instagram: 'scripts/ins-warmup.mjs',
  youtube: 'scripts/yt-warmup.mjs',
};

/** 取某平台的养号脚本；没接就返回空串（调用方据此明确跳过） */
export function warmScriptFor(platform) {
  return WARM_SCRIPTS[String(platform || '').toLowerCase()] || '';
}

/** 脚本文件是否真实存在（打包/迁移后自检用；参数为仓库根目录） */
export function warmScriptExists(script, root = path.join(__dirname, '..')) {
  return !!script && fs.existsSync(path.join(root, script));
}
