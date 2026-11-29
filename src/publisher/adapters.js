/**
 * 发布适配器注册表 —— **所有平台的适配器只在这里注册一次**。
 *
 * 为什么要单独一个文件（2026-11-15 加 YouTube 时发现）：注册动作原来写在
 * `src/publisher/index.js` 的模块顶层（CLI 入口）。于是：
 *   · CLI（定时任务）走 publisher/index.js → YouTube 适配器是注册好的 ✅
 *   · 应用界面点「发布」走 `electron/main.js` 的 `publishOne()` → **从来没导入过注册表**
 *     → `getAdapter('youtube')` 返回 null → 一路回退到"else 就走 publishToTikTok"
 *     → **拿 YT01 去跑 TikTok 发布器**。
 * 两个入口必须看到同一份注册表，所以把"谁注册了"这件事从 CLI 文件里搬出来。
 */
import { registerAdapter, getAdapter } from './base.js';
import { youtubeAdapter } from './youtube.js';

/** 新抽象层接入的平台（老实现 tiktok / instagram 不在这里，调用方要回退） */
export const REGISTERED_ADAPTERS = [youtubeAdapter];

for (const a of REGISTERED_ADAPTERS) registerAdapter(a);

export { getAdapter };

/** 这个平台走的是不是新抽象层 */
export function hasAdapter(platform) {
  return !!getAdapter(platform);
}
