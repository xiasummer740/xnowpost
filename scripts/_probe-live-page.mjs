/**
 * 一次性探针：**不动浏览器**，读当前已打开环境里的页面状态。
 * 用途：养号跑到一半「翻页后内容没变」时，看页面到底停在哪、滚动容器是什么样。
 * 用法：node scripts/_probe-live-page.mjs INS01
 */
const ENV = process.argv[2] || 'INS01';
const BASE = process.env.FOXPROFILE_API || 'http://127.0.0.1:8000/api/v1';

const SCRIPT = `(() => {
  const norm = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
  const vids = [...document.querySelectorAll('video')].map((v) => {
    const r = v.getBoundingClientRect();
    return {
      x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height),
      src: String(v.currentSrc || v.src || '').slice(-40),
      paused: v.paused, t: Math.round(v.currentTime * 10) / 10, dur: Math.round(v.duration || 0),
    };
  }).filter((v) => v.w > 20 && v.h > 20);
  const scrolls = [];
  for (const el of document.querySelectorAll('div, main, section')) {
    const cs = getComputedStyle(el);
    if (!/(auto|scroll)/.test(cs.overflowY)) continue;
    if (el.scrollHeight <= el.clientHeight + 20) continue;
    const r = el.getBoundingClientRect();
    scrolls.push({
      tag: el.tagName, cls: String(el.className || '').slice(0, 40),
      top: Math.round(el.scrollTop), h: el.clientHeight, sh: el.scrollHeight,
      y: Math.round(r.y), w: Math.round(r.width), hh: Math.round(r.height),
    });
    if (scrolls.length >= 6) break;
  }
  const btns = [...document.querySelectorAll('button,[role="button"]')].map((b) => {
    const r = b.getBoundingClientRect();
    return { lbl: norm(b.getAttribute('aria-label') || b.innerText).slice(0, 24), x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), w: Math.round(r.width), h: Math.round(r.height) };
  }).filter((b) => b.w > 8 && b.h > 8 && b.x > 0 && b.y > 0).slice(0, 14);
  return {
    url: location.href, title: document.title,
    inner: [window.innerWidth, window.innerHeight],
    loginWall: /log in|登录|sign up|注册/i.test(norm(document.body.innerText).slice(0, 400)),
    bodyHead: norm(document.body.innerText).slice(0, 120),
    vids, scrolls, btns,
  };
})()`;

const res = await fetch(`${BASE}/browser/${encodeURIComponent(ENV)}/page/pw`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ chain: [{ m: 'evaluate', a: [SCRIPT] }] }),
});
const json = await res.json().catch(() => ({}));
console.log(JSON.stringify(json, null, 2).slice(0, 4000));
