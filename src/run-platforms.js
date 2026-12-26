/**
 * 「已完成任务」表的平台标识（2026-12-24，补 P1-c 那半个缺口）。
 *
 * 场景：同一个组「通宵养号」跑完，上面任务表已经合并成一行并写着
 * 「59 个号 · TikTok 56 / Instagram 2 / YouTube 1」，下面「已完成任务」表却是三行
 * 只有 label 的记录（`通宵养号 1221·20:47·养号`、`…1223·23:26·养号`）——
 * `src/lazy-groups.js:416` 拼 label 时不带平台，老板看不出哪行是 Instagram。
 *
 * 为什么不给 run 记录加平台字段：老记录里没有，补字段只对以后的轮次有效，
 * 已经落盘的记录仍然取不出来。而 `planned`（这一轮计划覆盖的环境名，2026-11-03 起写）
 * 环境名前缀能稳定反推平台（`platformOfEnv`，与账号台账同一份口径）。
 *
 * 这里只用 Node/Vite 都能跑的东西，**不许 import `./renderer/platforms.js`**：
 * `electron-builder.yml` 的 files 段只收 `src/*.js`，不收 `src/renderer/**`，
 * asarUnpack 也不会补漏 —— 一旦主进程侧 import 到这里，装出来的包就是
 * `ERR_MODULE_NOT_FOUND`（同类事故：提交 518db10 漏 src/publisher）。
 * 显示名与 `electron/lib/schedule-plan-group.js` 的 PLATFORM_TEXT 同款，改文案时两处一起改。
 *
 * 口径：
 *   - 单平台 → 只写平台名（`TikTok`），一行一个平台，扫一眼能把三批分开；
 *   - 多平台 → 带数量（`TikTok 56 / Instagram 2 / YouTube 1`），与任务表同款文案；
 *   - 认不出来（计划为空、环境名前缀不认识）→ 空串，调用方不显示，不猜。
 */

import { platformOfEnv } from './account-ledger.js';

const PLATFORM_TEXT = {
  tiktok: 'TikTok',
  instagram: 'Instagram',
  youtube: 'YouTube',
  facebook: 'Facebook',
  x: 'X',
  xiaohongshu: '小红书',
  twitter: 'X',
};

/**
 * @param {string[]} [planned] 这一轮计划覆盖的环境名（记录里已去重，纯数字按历史 TikTok 号段）
 * @param {Array<{env?:string}>} [accounts] 逐号结论（planned 为空时兜底取它的 env）
 * @returns {string} 平台文案；无法判定时为空串
 */
export function runPlatformText(planned, accounts = []) {
  const list = Array.isArray(planned) && planned.length
    ? planned
    : (Array.isArray(accounts) ? accounts : []).map((a) => (a && a.env) || '');
  const byPlat = new Map();
  for (const raw of list) {
    const env = String(raw || '').trim();
    if (!env) continue;
    const p = platformOfEnv(env);
    if (!p) continue;
    byPlat.set(p, (byPlat.get(p) || 0) + 1);
  }
  if (!byPlat.size) return '';
  const nameOf = (k) => PLATFORM_TEXT[k] || k;
  if (byPlat.size === 1) return nameOf([...byPlat.keys()][0]);
  return [...byPlat.entries()].map(([k, n]) => `${nameOf(k)} ${n}`).join(' / ');
}
