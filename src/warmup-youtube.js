/**
 * YouTube 养号的**纯逻辑**（能单测的那部分）。
 *
 * 为什么单独一层：YouTube 和 TikTok 的按钮判据完全不一样 ——
 *   · TikTok 点赞看 `aria-pressed`，YouTube Shorts 的点赞按钮也是 `aria-pressed`，但
 *   · 订阅按钮**没有 aria-pressed**：`aria-label="订阅“@xxx”。"`，点完之后按钮文字变成
 *     「已订阅」/「退订」，或者整个按钮被换掉。用 TikTok 那套 `actionRegistered('follow')`
 *     会永远判失败（它只认 label 里带 following）。
 *
 * 所以判据单独写一份，脚本里不再各写一套；单测在 tests/unit/warmup-youtube.test.js。
 */

/**
 * 「搜索关键词 → 看普通视频」这条养号路径的两个纯函数（2026-11-15 审计 P2-12）。
 *
 * 为什么除了刷 Shorts 还要搜索：Shorts 只说明"这个号在看短视频"，
 * 而真实用户会搜索、点进普通视频、看几十秒再返回 —— 搜索行为本身也是账号画像的一部分。
 */
export function buildSearchUrl(keyword) {
  const kw = String(keyword || '').trim();
  if (!kw) return 'https://www.youtube.com/results?search_query=';
  return `https://www.youtube.com/results?hl=zh-CN&search_query=${encodeURIComponent(kw)}`;
}

/** 结果列表里下一个要看第几条（循环取，跳过刚看过的） */
export function nextSearchIndex(cur, total) {
  const n = Math.max(1, Math.floor(Number(total) || 0));
  const i = Math.floor(Number(cur) || 0);
  const next = (i + 1) % n;
  return { index: next, wrapped: next <= i };
}

/**
 * 从 URL 取当前 Short / 视频的 id（用来判断"翻页到底有没有换内容"）。
 *   https://www.youtube.com/shorts/EbAEhR-K040   → EbAEhR-K040
 *   https://www.youtube.com/watch?v=abc123&t=3s  → abc123
 * @param {string} url
 * @returns {string}
 */
export function shortIdFromUrl(url) {
  const u = String(url || '');
  const shorts = u.match(/\/shorts\/([\w-]{6,})/);
  if (shorts) return shorts[1];
  const watch = u.match(/[?&]v=([\w-]{6,})/);
  if (watch) return watch[1];
  return '';
}

/**
 * 点完之后怎么算「真的生效了」。
 * @param {'like'|'subscribe'} kind
 * @param {{pressed?:string,label?:string,text?:string}|null} before
 * @param {{pressed?:string,label?:string,text?:string}|null} after  null = 按钮已经消失
 * @returns {{ok:boolean, why:string}}
 */
export function ytActionRegistered(kind, before, after) {
  const b = before || {};
  const a = after || null;

  if (kind === 'like') {
    if (a && String(a.pressed) === 'true') return { ok: true, why: 'aria-pressed=true' };
    // 有些版本点赞只换 aria-label / 文案（顶 → 已顶）
    if (a && b.label && a.label && a.label !== b.label) return { ok: true, why: 'aria-label 变了' };
    return { ok: false, why: '没读到点赞状态变化' };
  }

  if (kind === 'subscribe') {
    // 按钮消失（页面重渲染）也算订阅成功
    if (!a) return { ok: true, why: '订阅按钮消失' };
    const t = String(a.text || '');
    if (/已订阅|退订|subscribed|unsubscribe/i.test(t)) return { ok: true, why: `按钮变成「${t.slice(0, 12)}」` };
    if (b.text && t && t !== b.text) return { ok: true, why: `按钮文案 ${String(b.text).slice(0, 8)}→${t.slice(0, 8)}` };
    return { ok: false, why: '没读到订阅状态变化' };
  }

  return { ok: false, why: `未知动作 ${kind}` };
}

/**
 * 判断一帧页面状态里"视频是不是真的在播"。
 * 只看两个事实：`paused === false` 且 `currentTime` 在前进（由调用方比较前后两帧）。
 * @param {{paused?:boolean, t?:number, dur?:number|null}|null} v
 * @returns {{playing:boolean, why:string}}
 */
export function judgePlaying(v) {
  if (!v) return { playing: false, why: '页面上没有 video 元素' };
  if (v.paused) return { playing: false, why: '暂停中' };
  if (!(Number(v.t) > 0)) return { playing: false, why: '还在 0 秒（没起播）' };
  return { playing: true, why: '' };
}

/**
 * 从养号证据文件里取"每个号跑了几次"（给账号页健康体检用）。
 *
 * 2026-11-15 发现的字段不一致：`ins-warmup` 写 `results`（main.js 读的就是它），
 * 而 `tk-warmup` 写 `sessions` → 健康体检里 TikTok 的养号次数一直是 0。
 * 这里两种都认，取不到就返回空数组（不抛异常）。
 * @param {object} json
 * @returns {{env:string, ok:boolean}[]}
 */
export function warmupRunsFromEvidence(json) {
  const j = json || {};
  const list = Array.isArray(j.results) ? j.results : (Array.isArray(j.sessions) ? j.sessions : []);
  return list
    .map((r) => ({ env: String(r?.env || '').toUpperCase(), ok: r?.ok === true }))
    .filter((r) => r.env);
}
