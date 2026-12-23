/**
 * 主页外链的解析与过滤（TikTok / Instagram 共用）。
 *
 * 页面里只负责取 href 原文，解包与过滤全部走这里：
 * scripts/tk-profile-sync.mjs 抓取时用一份口径，scripts/tk-profile-edit.mjs 保存后读回校验用同一份，
 * 否则两处各写一套解析，判「改成功没」和判「抓到没」会慢慢跑偏。
 */

/** 跳转包装页所在的域名（外链先过平台自己的跳转页） */
const WRAP_HOST = /^(?:[\w-]+\.)*(?:tiktok\.com|tiktokv\.com|instagram\.com)$/i;

/** 相对跳转补站点用（/link/v2?target=… 只有路径） */
const BASE = 'https://www.tiktok.com';

/**
 * 容错解码：解到出现 http(s) 开头为止，最多 3 层。
 * 解不动（非法百分号序列）就把当前串原样交回去，交给后面的 http 校验判死。
 */
function decodeLoose(v) {
  let s = String(v || '');
  for (let i = 0; i < 3; i++) {
    if (/^https?:\/\//i.test(s)) return s;
    let d;
    try {
      d = decodeURIComponent(s);
    } catch (_) {
      return s;
    }
    if (d === s) return s;
    s = d;
  }
  return s;
}

/** 剥一层跳转包装；本来就不是包装就把原串返回 */
function unwrapOnce(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const abs = /^https?:\/\//i.test(s) ? s : `${BASE}${s.startsWith('/') ? '' : '/'}${s}`;
  let u;
  try {
    u = new URL(abs);
  } catch (_) {
    return s;
  }
  if (!WRAP_HOST.test(u.hostname)) return s;
  // TikTok = /link/v2?target=，Ins = /l.php?u= 与 l.instagram.com/?u=
  const key = /^\/link\/v2$/i.test(u.pathname)
    ? 'target'
    : /^\/l\.php$/i.test(u.pathname) || u.hostname.toLowerCase() === 'l.instagram.com'
      ? 'u'
      : '';
  if (!key) return s;
  // 直接从原串里取值，不走 searchParams（它已经解过一层，再解一次会把 %25 吃掉）
  const m = abs.match(new RegExp(`[?&]${key}=([^&#]*)`, 'i'));
  if (!m || !m[1]) return s;
  return decodeLoose(m[1]);
}

/** 还原被跳转页包住的真实网址；空串、非法、非 http(s) 一律返回 '' */
export function unwrapTkLink(href) {
  let s = String(href || '').trim();
  if (!s) return '';
  // 包装套包装（双重编码）最多剥 3 层
  for (let i = 0; i < 3; i++) {
    const next = unwrapOnce(s);
    if (next === s) break;
    s = next;
  }
  return /^https?:\/\//i.test(s) ? s : '';
}

/** 是不是一个能给访客点的站外网站：非 http(s)、站内域名（tiktok.com / tiktokv.com）都不算 */
export function isExternalLink(url) {
  const s = String(url || '').trim();
  if (!/^https?:\/\//i.test(s)) return false;
  let host = '';
  try {
    host = new URL(s).hostname.toLowerCase();
  } catch (_) {
    return false;
  }
  return !/(^|\.)(tiktok\.com|tiktokv\.com)$/.test(host);
}

/** 抓取/读回共用的口径：先解包，再过滤站内与非法；不合格返回 '' */
export function externalLinkOf(href) {
  const u = unwrapTkLink(href);
  return isExternalLink(u) ? u : '';
}
