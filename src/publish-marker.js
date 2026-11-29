/**
 * 「这条内容在这个平台上发过没有」—— 唯一实现。
 *
 * 2026-11-13 用户口径：「每个不同的平台是要分开的，不要混在一起」。
 *
 * 旧实现只有一个 `.published` 文件，而且 `classifySession` 只看它存不存在、**不看平台**。
 * 后果（这一轮真的踩到了）：
 *   TikTok 把这批内容发完 → 每个会话都写了 `.published` → Ins 扫描时全被当"已发布"跳过
 *   → **Ins 一条都发不出去**；反过来 Ins 先发，TikTok 也就发不了了。
 *   两个平台抢同一个"已发布"状态，本质上是把两个账号当成一个用。
 *
 * 现在的口径（平台隔离）：
 *   - TikTok 继续用 `.published`（历史数据不动，1314 行的 tiktok.js 里有 4 处写它）
 *   - 其它平台各用各的 `.published-<platform>.json`（如 `.published-instagram.json`）
 *   - 读的时候**只读自己平台那份** → 一条内容可以各平台各发一次，互不影响
 *   - 老会话没有平台标记时，`.published` 仍按 tiktok 解读（保持历史语义）
 */

import { platformKeys } from './platforms/index.js';

/** 该平台用哪个标记文件 */
export function markerFileFor(platform) {
  const p = String(platform || '').trim().toLowerCase();
  if (!p || p === 'tiktok') return '.published';
  return `.published-${p}.json`;
}

/**
 * 所有可能存在的标记文件名（给"这条内容发过哪些平台"用）。
 *
 * 2026-11-15：以前是字面量 `['tiktok','instagram']`，加 YouTube 时这里没跟着改 →
 * 会话里明明有 `.published-youtube.json`，历史页/账号页都读不到（都显示"没发过"）。
 * 现在从 `src/platforms/index.js` 的注册表取，加平台只改一处。
 */
export const KNOWN_PLATFORMS = platformKeys();

/**
 * 这条内容被哪些平台发过（读全部标记文件）。
 * @returns {{platform:string, data:object}[]}
 */
export function publishedPlatformsOf(sessionPath, readMarker, knownPlatforms = KNOWN_PLATFORMS) {
  const out = [];
  for (const plat of knownPlatforms) {
    const data = readMarker(sessionPath, markerFileFor(plat));
    if (data) out.push({ platform: plat, data });
  }
  return out;
}

/**
 * 判断"这个平台"能不能发这条内容。
 * @param {object} opts
 * @param {string} opts.platform 目标平台
 * @param {string} opts.sessionPath 会话目录
 * @param {Function} opts.readMarker (sessionPath, fileName) => object|null
 * @returns {{blocked:boolean, reason?:string, marker?:object}}
 */
export function blockedForPlatform({ platform, sessionPath, readMarker }) {
  const file = markerFileFor(platform);
  const own = readMarker(sessionPath, file);
  if (!own) return { blocked: false };
  if (own.__broken) return { blocked: true, reason: 'published-broken', marker: own };
  if (own.confirmed === false || own.note === 'post-clicked-unconfirmed' || own.note === 'share-clicked-unconfirmed') {
    return { blocked: true, reason: 'unconfirmed', marker: own };
  }
  if (own.note === 'dry-run') {
    // 演练写过的标记不算"发过" —— 否则演练一次这条内容就永远发不出去了
    return { blocked: false, marker: own };
  }
  return { blocked: true, reason: 'published', marker: own };
}
