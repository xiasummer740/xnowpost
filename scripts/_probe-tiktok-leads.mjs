/**
 * 探测 TikTok 桌面端另外两条「线索渠道」的真实 DOM 结构与无限滚动能力：
 *
 *   探针 A：视频评论区（/@tiktok → 第一条视频 → 右侧评论面板）
 *   探针 B：用户搜索结果页（/search/user?q=makeup）
 *
 * 目的：确认它们能不能作为「大量线索」来源（粉丝列表桌面端固定 30 条已证伪）。
 *
 * 选择器推导方式（不许猜）：
 *   以页面里真实存在的 data-e2e 锚点（comment-level-1 / comment-username-1 / follow-back …）为起点，
 *   逐层向上找「每个锚恰好对应一个、含关键子元素、高度合理」的最近公共层 → 那一层就是条目容器；
 *   再用 buildSel 生成选择器并 querySelectorAll 回验（必须选中同一批元素），选不出就写 null。
 *   所有层级候选 + 锚点祖先链原样落盘到 debug，便于人工复核。
 *
 * 只读：读 DOM、真滚轮、截图。不点赞、不关注、不发任何写请求。
 *
 * 用法：
 *   node scripts/_probe-tiktok-leads.mjs
 *   node scripts/_probe-tiktok-leads.mjs --env TK01 --kw makeup --a 10 --b 8
 */
import fs from 'fs-extra';
import path from 'path';
import { fileURLToPath } from 'url';
import { openFoxPage, closeFoxPage } from '../src/collector/foxpw.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const API = process.env.FOXPROFILE_API || 'http://127.0.0.1:8000/api/v1';
const OUT_DIR = path.join(ROOT, 'output');
fs.ensureDirSync(OUT_DIR);

const argv = process.argv.slice(2);
const val = (k, d = '') => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 && argv[i + 1] ? String(argv[i + 1]) : d;
};
const ENV = (val('env', 'TK01') || 'TK01').toUpperCase();
const TARGET = (val('target', '@tiktok') || '@tiktok').replace(/^@?/, '@');
const PROFILE_URL = `https://www.tiktok.com/${TARGET}`;
const KW = val('kw', 'makeup') || 'makeup';
const SEARCH_URL = `https://www.tiktok.com/search/user?q=${encodeURIComponent(KW)}`;
const A_SCROLLS = Math.max(1, Math.min(10, Number(val('a', '10')) || 10));
const B_SCROLLS = Math.max(1, Math.min(10, Number(val('b', '8')) || 8));
const DEADLINE_MS = Number(val('budget', '8')) * 60 * 1000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const T0 = Date.now();
const left = () => DEADLINE_MS - (Date.now() - T0);
const log = (...a) => console.log(...a);

/* ═══════════════════════════ 页面内函数 ═══════════════════════════ */

/**
 * 主探测：锚点 → 条目容器 → 选择器回验 → 条目字段。
 * mode: 'comments' | 'search'
 */
const PAGE_ITEMS = (p) => {
  const mode = (p && p.mode) || 'comments';
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const vis = (el) => {
    if (!el || !el.isConnected) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0.05;
  };
  const rect = (el) => {
    const r = el.getBoundingClientRect();
    return {
      x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height),
      cx: Math.round(r.x + r.width / 2), cy: Math.round(r.y + r.height / 2),
      inView: r.x >= -2 && r.y >= -2 && r.right <= innerWidth + 2 && r.bottom <= innerHeight + 2,
    };
  };
  const isUserHref = (h) => /^\/@[A-Za-z0-9._]{1,40}\/?(\?.*)?$/.test(String(h || ''));
  const EXCL_SEL = '[data-e2e="inbox-list"],[data-e2e="inbox-list-item"],[class*="DivUserCardListContainer"],[class*="DivSideNav"],[class*="SideNav"],[class*="DivSideBar"],header,nav';
  const userLinkOf = (el) => {
    // 元素自身就是 <a href="/@user">（搜索页卡片本体是 a）
    if (isUserHref(el.getAttribute && el.getAttribute('href')) && !el.closest(EXCL_SEL)) return el;
    const a = [...el.querySelectorAll('a[href^="/@"]')].find((x) => isUserHref(x.getAttribute('href')) && !x.closest(EXCL_SEL));
    return a || null;
  };

  const buildSel = (el, expect) => {
    const cands = [];
    if (el.id) cands.push('#' + CSS.escape(el.id));
    const e2e = el.getAttribute('data-e2e');
    if (e2e) cands.push(`[data-e2e="${e2e}"]`);
    const cls = [...el.classList].filter((c) => c && !/^[0-9a-f]{8,}$/i.test(c));
    for (const c of cls.slice(0, 6)) {
      cands.push(`${el.tagName.toLowerCase()}.${CSS.escape(c)}`);
      cands.push(`${el.tagName.toLowerCase()}[class*="${c}"]`);
    }
    for (const sel of cands) {
      let list = [];
      try { list = [...document.querySelectorAll(sel)]; } catch { continue; }
      if (!list.includes(el)) continue;
      if (expect && expect.length) {
        const hit = expect.filter((x) => list.includes(x)).length;
        if (hit === expect.length) return { sel, matched: list.length, hit, verified: true };
      } else if (list.length === 1) {
        return { sel, matched: 1, hit: 1, verified: true };
      }
    }
    return { sel: null, matched: 0, hit: 0, verified: false };
  };

  // ── 锚点选择：先限定 scope（评论区 / 搜索结果列表），再取第一个有 ≥2 个可见实例的锚 ──
  const SCOPE_SEL = mode === 'comments'
    ? '[class*="DivCommentListContainer"]'
    : '[data-e2e="search-user-results"]';
  const scopeEl = document.querySelector(SCOPE_SEL);
  const scope = scopeEl || document;
  const ANCHORS = mode === 'comments'
    ? ['[data-e2e="comment-level-1"]', '[data-e2e="comment-text"]', '[data-e2e="comment-username-1"]', '[class*="DivCommentItemContainer"]']
    : ['a[href^="/@"]', '[data-e2e="follow-button"]', '[data-e2e="follow-back"]'];
  let anchorSel = null;
  let anchors = [];
  const anchorTries = [{ sel: `scope=${SCOPE_SEL}`, count: scopeEl ? 1 : 0 }];
  for (const s of ANCHORS) {
    const l = [...scope.querySelectorAll(s)]
      .filter(vis)
      .filter((el) => !el.closest(EXCL_SEL));
    anchorTries.push({ sel: `${scopeEl ? 'scope>' : ''}${s}`, count: l.length });
    if (!anchorSel && l.length >= 2) { anchorSel = s; anchors = l; }
  }

  // 关键子元素（判断某层是不是"一条评论 / 一张卡"）
  const hasKey = (el) => {
    if (mode === 'comments') {
      return !!el.querySelector('[data-e2e="comment-level-1"],[data-e2e="comment-text"]')
        && !!el.querySelector('[data-e2e^="comment-avatar"]');
    }
    return !!userLinkOf(el) && /(follower|follow|粉丝)/i.test(norm(el.textContent));
  };

  // ── 逐层上升，找条目层 ──
  const levels = [];
  if (anchors.length) {
    for (let k = 1; k <= 9; k++) {
      const set = [];
      for (const a of anchors) {
        let c = a;
        for (let i = 0; i < k && c; i++) c = c.parentElement;
        if (!c || c === document.body || c === document.documentElement) continue;
        if (!set.includes(c)) set.push(c);
      }
      if (!set.length) break;
      const hs = set.map((el) => el.getBoundingClientRect().height);
      levels.push({
        k, n: set.length, els: set,
        keyAll: set.every((el) => hasKey(el)),
        minH: Math.round(Math.min(...hs)), maxH: Math.round(Math.max(...hs)),
        first: {
          tag: set[0].tagName, cls: String(set[0].className || '').slice(0, 90),
          e2e: set[0].getAttribute('data-e2e') || '', ...rect(set[0]),
        },
      });
      if (set.length === 1) break;
    }
  }
  // 条目层：n≥2、全部含关键子元素、高度 ≥40；取 n 最大（最接近「一条/一张卡」）→ 并列取更深
  // 排除虚拟滚动 / 骨架 / 占位层（DivVirtualItemContainer 之类），优先真实条目容器
  const eligible = levels.filter((l) => l.n >= 2 && l.keyAll && l.minH >= 40);
  const clean = eligible.filter((l) => !/virtual|placeholder|skeleton|empty/i.test(String(l.first.cls)));
  const pool = (clean.length ? clean : eligible).slice()
    .sort((a, b) => (b.n - a.n) || (b.k - a.k));
  const pickLv = pool[0] || null;
  let items = pickLv ? pickLv.els : [];
  let itemSource = pickLv ? `level k=${pickLv.k}` : null;
  // 兜底：锚点自身就是「一条/一张卡」（搜索页的卡片就是一个 a[href^="/@"]，10 个平铺同父）
  if (!items.length && anchors.length >= 4 && anchors.every((a) => hasKey(a))) {
    items = anchors;
    itemSource = 'anchor-self';
  }

  let itemSel = items.length ? buildSel(items[0], items) : { sel: null, verified: false };
  if (itemSource === 'anchor-self' && anchors.length) {
    const combo = `${SCOPE_SEL} ${anchorSel}`;
    let n2 = 0;
    try { n2 = document.querySelectorAll(combo).length; } catch { n2 = 0; }
    if (n2 > 0) itemSel = { sel: combo, matched: n2, hit: anchors.length, verified: n2 === anchors.length, combo: true };
  }
  let boxSel = items.length && items[0].parentElement ? buildSel(items[0].parentElement, null) : { sel: null, verified: false };
  if (!boxSel.sel) {
    const nScope = document.querySelectorAll(SCOPE_SEL).length;
    if (nScope >= 1) boxSel = { sel: SCOPE_SEL, matched: nScope, hit: 1, verified: true, byScope: true };
  }

  // ── 字段抽取 ──
  const q = (el, sel) => { try { return el.querySelector(sel); } catch { return null; } };
  const txt = (el, sel) => { const n = q(el, sel); return n ? norm(n.textContent) : null; };
  const leafTexts = (el, max = 30) => {
    const out = [];
    for (const d of el.querySelectorAll('*')) {
      if (d.children.length) continue;
      const t = norm(d.textContent);
      if (!t || t.length > 140) continue;
      if (!out.includes(t)) out.push(t);
      if (out.length >= max) break;
    }
    return out;
  };

  const dumpComment = (el, i) => {
    const ua = userLinkOf(el);
    const av = q(el, '[data-e2e^="comment-avatar"] img') || q(el, 'img');
    const r = el.getBoundingClientRect();
    return {
      idx: i,
      usernameHref: ua ? String(ua.getAttribute('href')).replace(/^\/@/, '').split(/[/?]/)[0] : null,
      usernameText: (txt(el, '[data-e2e^="comment-username"]') || (ua ? norm(ua.textContent) : null)),
      text: txt(el, '[data-e2e="comment-level-1"]') || txt(el, '[data-e2e="comment-text"]'),
      timeText: txt(el, '[data-e2e^="comment-time"]'),
      likeCount: txt(el, '[data-e2e^="comment-like-count"]'),
      replyText: txt(el, '[data-e2e^="comment-reply"]'),
      avatar: av ? String(av.currentSrc || av.src || '').slice(0, 240) : null,
      hasMoreIcon: !!q(el, '[data-e2e^="comment-more-icon"]'),
      size: { w: Math.round(r.width), h: Math.round(r.height) },
      e2eIn: [...new Set([...el.querySelectorAll('[data-e2e]')].map((x) => x.getAttribute('data-e2e')))].slice(0, 14),
      leafTexts: leafTexts(el, 14),
      html: String(el.outerHTML || '').slice(0, 700),
    };
  };

  const dumpCard = (el, i) => {
    const ua = userLinkOf(el) || el;
    const av = q(el, 'img');
    const leaves = leafTexts(el, 40);
    const uname = ua ? String(ua.getAttribute('href')).replace(/^\/@/, '').split(/[/?]/)[0] : null;
    const NUM = /^\d[\d.,]*\s?[KMB]?$/;
    // "3.4M" + "Followers" 两个叶子配对成 "3.4M Followers"
    const joined = (kw) => {
      const re = new RegExp(`^${kw}$`, 'i');
      const k = leaves.findIndex((t) => re.test(t));
      if (k < 0) return null;
      if (k > 0 && NUM.test(leaves[k - 1])) return `${leaves[k - 1]} ${leaves[k]}`;
      return leaves[k];
    };
    const followers = joined('followers?');
    const likes = joined('likes?');
    const nick = leaves.find((t) => t !== uname && t !== `@${uname}` && !NUM.test(t)
      && !/^(followers?|likes?|follow|following|follow back|互关|·|•)$/i.test(t)
      && t.length >= 2 && t.length <= 40) || null;
    const verNodes = [...el.querySelectorAll('[data-e2e*="verified"],svg[aria-label],[title*="Verified"],[aria-label*="Verified"]')]
      .map((x) => ({ tag: x.tagName, e2e: x.getAttribute('data-e2e') || '', aria: x.getAttribute('aria-label') || '', title: x.getAttribute('title') || '' }))
      .filter((x) => /verified/i.test(`${x.e2e}${x.aria}${x.title}`));
    const r = el.getBoundingClientRect();
    // bio：桌面搜索卡通常只有 昵称/handle/粉丝/赞，没有简介 → 就是 null
    const bio = leaves.find((t) => t !== nick && t !== uname && t !== `@${uname}` && t !== followers && t !== likes
      && !NUM.test(t) && !/^(follow|following|follow back|followers?|likes?|·|•)$/i.test(t) && t.length >= 3) || null;
    return {
      idx: i,
      username: uname,
      profileUrl: uname ? `https://www.tiktok.com/@${uname}` : null,
      nickname: nick,
      followersText: followers,
      likesText: likes,
      bio,
      verified: verNodes.length > 0,
      verifiedNodes: verNodes.slice(0, 2),
      avatar: av ? String(av.currentSrc || av.src || '').slice(0, 240) : null,
      hasFollowBtn: !!q(el, '[data-e2e="follow-back"],[data-e2e="follow-button"],button'),
      size: { w: Math.round(r.width), h: Math.round(r.height) },
      e2eIn: [...new Set([...el.querySelectorAll('[data-e2e]')].map((x) => x.getAttribute('data-e2e')))].slice(0, 14),
      leafTexts: leaves.slice(0, 12),
      html: String(el.outerHTML || '').slice(0, 700),
    };
  };

  const bodyText = norm(document.body?.innerText || '');
  const e2eAll = [...new Set([...document.querySelectorAll('[data-e2e]')].map((x) => x.getAttribute('data-e2e')).filter(Boolean))].sort();

  // 滚动容器候选
  const scrollers = [...document.querySelectorAll('div,main,section')].filter((el) => {
    const cs = getComputedStyle(el);
    return /(auto|scroll)/.test(cs.overflowY) && el.scrollHeight > el.clientHeight + 40 && el.clientHeight >= 120;
  }).map((el) => ({
    el,
    cls: String(el.className || '').slice(0, 90), e2e: el.getAttribute('data-e2e') || '',
    sh: el.scrollHeight, ch: el.clientHeight, top: Math.round(el.scrollTop),
    gap: el.scrollHeight - el.clientHeight,
    userLinks: [...el.querySelectorAll('a[href^="/@"]')].filter((a) => isUserHref(a.getAttribute('href')) && !a.closest(EXCL_SEL)).length,
    rect: rect(el),
  })).sort((a, b) => (b.userLinks - a.userLinks) || (b.gap - a.gap));

  return {
    mode,
    url: location.href, title: document.title, readyState: document.readyState,
    viewport: { w: innerWidth, h: innerHeight, scrollY: Math.round(scrollY) },
    bodyHead: bodyText.slice(0, 400), bodyTail: bodyText.slice(-260),
    signals: {
      loginWall: /(log in to continue|sign up to continue|log in to tiktok|登录后继续|登录以继续)/i.test(bodyText),
      captcha: /(verify you are human|captcha|security check|too many requests|请完成验证)/i.test(bodyText),
      noResults: /(no results|no users found|couldn'?t find|没有找到)/i.test(bodyText),
      noMore: /(no more|you'?ve reached the end|that'?s all|no more results|没有更多|到底了|全部加载)/i.test(bodyText),
    },
    e2e: e2eAll.slice(0, 140),
    anchorTries, anchorSel: anchorSel || null, anchorCount: anchors.length,
    levels: levels.map((l) => ({ k: l.k, n: l.n, keyAll: l.keyAll, minH: l.minH, maxH: l.maxH, first: l.first })),
    pickedLevelK: pickLv ? pickLv.k : null,
    itemSource,
    boxSel, itemSel,
    itemCount: items.length,
    items: items.slice(0, 5).map(mode === 'comments' ? dumpComment : dumpCard),
    allUsernames: items.map((it) => {
      const ua = userLinkOf(it);
      return ua ? String(ua.getAttribute('href')).replace(/^\/@/, '').split(/[/?]/)[0] : '';
    }).filter(Boolean).slice(0, 300),
    scrollers: scrollers.slice(0, 6).map((s) => ({ cls: s.cls, e2e: s.e2e, sh: s.sh, ch: s.ch, top: s.top, gap: s.gap, userLinks: s.userLinks, rect: s.rect })),
  };
};

/** 锚点祖先链 dump（诊断用，落盘给人看） */
const PAGE_CHAINS = (p) => {
  const mode = (p && p.mode) || 'comments';
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const sel = mode === 'comments' ? '[data-e2e="comment-level-1"]' : '[data-e2e="follow-back"]';
  const anchors = [...document.querySelectorAll(sel)].slice(0, 2);
  const chainOf = (el) => {
    const out = [];
    let c = el;
    for (let i = 0; i < 8 && c && c !== document.documentElement; i++) {
      const r = c.getBoundingClientRect();
      out.push({
        depth: i, tag: c.tagName, e2e: c.getAttribute('data-e2e') || '',
        cls: String(c.className || '').slice(0, 100),
        w: Math.round(r.width), h: Math.round(r.height),
        kids: c.children.length,
        kidTags: [...c.children].slice(0, 8).map((k) => `${k.tagName}${k.getAttribute('data-e2e') ? '[' + k.getAttribute('data-e2e') + ']' : ''}:${Math.round(k.getBoundingClientRect().height)}`),
        text: norm(c.textContent).slice(0, 60),
        hasUserLink: !!c.querySelector('a[href^="/@"]'),
      });
      c = c.parentElement;
    }
    return out;
  };
  return {
    sel,
    count: document.querySelectorAll(sel).length,
    chains: anchors.map((a) => ({ html: String(a.outerHTML || '').slice(0, 300), chain: chainOf(a) })),
  };
};

/** 轻量状态：锚点条目数 / 去重用户名 / 滚动位置 / 结束迹象 */
const PAGE_STATE = (p) => {
  const mode = (p && p.mode) || 'comments';
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const isUserHref = (h) => /^\/@[A-Za-z0-9._]{1,40}\/?(\?.*)?$/.test(String(h || ''));
  const EXCL_SEL = '[data-e2e="inbox-list"],[data-e2e="inbox-list-item"],[class*="DivUserCardListContainer"],[class*="DivSideNav"],[class*="SideNav"],[class*="DivSideBar"],header,nav';

  const SCOPE_SEL = mode === 'comments' ? '[class*="DivCommentListContainer"]' : '[data-e2e="search-user-results"]';
  const scopeEl = document.querySelector(SCOPE_SEL);
  const scope = scopeEl || document;
  const userAnchors = [...scope.querySelectorAll('a[href^="/@"]')].filter((a) => isUserHref(a.getAttribute('href')) && !a.closest(EXCL_SEL));
  const uniqUsers = [...new Set(userAnchors.map((a) => String(a.getAttribute('href')).replace(/^\/@/, '').split(/[/?]/)[0]))];

  // 条目数：评论区按一级评论文本锚点；搜索页按 scope 内去重用户链接（每张卡一个用户）
  const c1 = mode === 'comments'
    ? scope.querySelectorAll('[data-e2e="comment-level-1"]').length
    : uniqUsers.length;
  const c2 = mode === 'comments' ? scope.querySelectorAll('[data-e2e="comment-username-1"]').length : 0;

  const sc = [...document.querySelectorAll('div,main,section')].filter((el) => {
    const cs = getComputedStyle(el);
    return /(auto|scroll)/.test(cs.overflowY) && el.scrollHeight > el.clientHeight + 40 && el.clientHeight >= 120;
  }).map((el) => ({
    el, gap: el.scrollHeight - el.clientHeight,
    userLinks: [...el.querySelectorAll('a[href^="/@"]')].filter((a) => isUserHref(a.getAttribute('href')) && !a.closest(EXCL_SEL)).length,
  })).sort((a, b) => (b.userLinks - a.userLinks) || (b.gap - a.gap))[0] || null;

  const bt = norm(document.body?.innerText || '');
  const r = sc ? sc.el.getBoundingClientRect() : null;
  return {
    mode,
    url: location.href,
    items: c1,
    itemsAlt: c2,
    uniqueUsers: uniqUsers.length,
    users: uniqUsers.slice(0, 300),
    first: uniqUsers.slice(0, 5), last: uniqUsers.slice(-5),
    scroller: sc ? {
      cls: String(sc.el.className || '').slice(0, 80), e2e: sc.el.getAttribute('data-e2e') || '',
      sh: sc.el.scrollHeight, ch: sc.el.clientHeight, top: Math.round(sc.el.scrollTop),
      atBottom: sc.el.scrollTop + sc.el.clientHeight >= sc.el.scrollHeight - 12,
      cx: r ? Math.round(r.x + r.width / 2) : null, cy: r ? Math.round(r.y + r.height / 2) : null,
    } : null,
    windowScrollY: Math.round(scrollY),
    docHeight: document.documentElement.scrollHeight,
    signals: {
      noMore: /(no more|you'?ve reached the end|that'?s all|no more results|没有更多|到底了|全部加载)/i.test(bt),
      loading: /(loading|加载中)/i.test(bt.slice(-240)),
      loginWall: /(log in to continue|sign up to continue|登录后继续)/i.test(bt),
      captcha: /(verify you are human|captcha|too many requests)/i.test(bt),
    },
    tail: bt.slice(-180),
  };
};

/** JS 滚动退路（参数：{ dy }） */
const PAGE_SCROLL = (p) => {
  const dy = (p && p.dy) || 600;
  const isUserHref = (h) => /^\/@[A-Za-z0-9._]{1,40}\/?(\?.*)?$/.test(String(h || ''));
  const EXCL_SEL = '[data-e2e="inbox-list"],[data-e2e="inbox-list-item"],[class*="DivUserCardListContainer"],[class*="DivSideNav"],[class*="SideNav"],[class*="DivSideBar"],header,nav';
  const cnt = (el) => [...el.querySelectorAll('a[href^="/@"]')].filter((a) => isUserHref(a.getAttribute('href')) && !a.closest(EXCL_SEL)).length;
  const cands = [...document.querySelectorAll('div,main,section')].filter((el) => {
    const cs = getComputedStyle(el);
    return /(auto|scroll)/.test(cs.overflowY) && el.scrollHeight > el.clientHeight + 40 && el.clientHeight >= 120;
  }).sort((a, b) => (cnt(b) - cnt(a)) || ((b.scrollHeight - b.clientHeight) - (a.scrollHeight - a.clientHeight)));
  const el = cands[0];
  if (!el) {
    window.scrollBy({ top: dy, behavior: 'instant' });
    return { ok: false, why: '整页滚动', scrollY: Math.round(scrollY) };
  }
  el.scrollTop = el.scrollTop + dy;
  el.dispatchEvent(new Event('scroll', { bubbles: true }));
  return {
    ok: true, cls: String(el.className || '').slice(0, 70), e2e: el.getAttribute('data-e2e') || '',
    sh: el.scrollHeight, ch: el.clientHeight, top: Math.round(el.scrollTop), userLinks: cnt(el),
  };
};

/* ═══════════════════════════ 驱动 ═══════════════════════════ */

async function gotoWithRetry(page, url, tag = '', tries = 4) {
  let last = null;
  for (let i = 0; i < tries; i++) {
    try {
      await page.goto(url, { waitUntil: i === 0 ? 'domcontentloaded' : 'commit' });
      return true;
    } catch (e) {
      const msg = String(e?.message || e);
      if (/interrupted by another navigation|NS_BINDING_ABORTED|navigation aborted/i.test(msg)) {
        log(`  ↪️ ${tag} 页面自己跳转，继续`);
        return true;
      }
      last = e;
      const transient = /ECONNRESET|ECONNREFUSED|socket hang up|ETIMEDOUT|EPIPE|NS_ERROR_ABORT|net::ERR_ABORTED/i.test(msg);
      log(`  ⚠️ ${tag} goto ${i + 1}/${tries} 失败：${msg.slice(0, 110)}${transient ? '（重试）' : ''}`);
      if (!transient) break;
      await sleep(2500);
    }
  }
  throw last || new Error(`${tag} goto 失败`);
}

async function dumpItems(page, mode, tag) {
  let d = await page.evaluate(PAGE_ITEMS, { mode }).catch((e) => ({ error: String(e.message || e) }));
  for (let i = 0; i < 2 && (!d || d.error); i++) {
    log(`  ⏳ ${tag} dump ${d ? d.error : '为空'}，1.5s 后重试 (${i + 1}/2)`);
    await sleep(1500);
    d = await page.evaluate(PAGE_ITEMS, { mode }).catch((e) => ({ error: String(e.message || e) }));
  }
  return d;
}

async function state(page, mode) {
  return page.evaluate(PAGE_STATE, { mode }).catch(() => null);
}

async function scrollOnce(page, st, dy = 420) {
  let cx = st?.scroller?.cx;
  let cy = st?.scroller?.cy;
  if (!Number.isFinite(cx) || !Number.isFinite(cy)) {
    const vp = await page.evaluate(() => ({ w: innerWidth, h: innerHeight })).catch(() => null);
    cx = Math.round((Number(vp?.w) || 1280) / 2);
    cy = Math.round((Number(vp?.h) || 900) / 2);
  }
  try {
    await page.mouse.move(cx, cy);
    await sleep(150);
    await page._client.chain([{ m: 'mouse' }, { m: 'wheel', a: [0, dy] }]);
    return { how: 'wheel', cx, cy };
  } catch (e) {
    const r = await page.evaluate(PAGE_SCROLL, { dy }).catch((e2) => ({ ok: false, error: String(e2.message || e2) }));
    return { how: 'js', wheelErr: String(e.message || e).slice(0, 100), js: r };
  }
}

const shot = async (page, name) => {
  try { fs.writeFileSync(path.join(OUT_DIR, `_probe-leads-${name}.png`), await page.screenshot()); }
  catch (e) { log(`  ⚠️ 截图失败 ${name}: ${e.message}`); }
};

/* ═══════════════════════════ 主流程 ═══════════════════════════ */

const report = {
  env: ENV,
  startedAt: new Date().toISOString(),
  budgetMin: DEADLINE_MS / 60000,
  comments: {
    url: PROFILE_URL, panelSelector: null, itemSelector: null, fields: {},
    scrollRounds: [], growth: '不能', sampleItems: [], notes: [],
  },
  search: {
    url: SEARCH_URL, panelSelector: null, itemSelector: null, fields: {},
    scrollRounds: [], growth: '不能', sampleItems: [], notes: [],
  },
  debug: { steps: [] },
};

let page = null;

try {
  log(`▶ 打开 ${ENV}（不 minimize）`);
  const opened = await openFoxPage(ENV, API);
  page = opened.page;
  log(`  ✅ 环境已开，viewport=${JSON.stringify(await page.evaluate(() => ({ w: innerWidth, h: innerHeight })).catch(() => null))}`);

  /* ───────────── 探针 A：视频评论区 ───────────── */
  log(`\n════════ 探针 A：视频评论区 ════════`);
  log(`① 打开 ${PROFILE_URL}`);
  await gotoWithRetry(page, PROFILE_URL, 'A-主页');
  await sleep(6000);

  let d = await dumpItems(page, 'comments', 'A-主页');
  const vids = (d?.items || []).length ? [] : [];
  // 主页的视频链接单独抓
  const vidLinks = await page.evaluate(() => {
    const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
    return [...document.querySelectorAll('a[href*="/video/"]')].map((a) => {
      const r = a.getBoundingClientRect();
      return {
        href: a.getAttribute('href'), text: norm(a.innerText).slice(0, 50),
        e2e: a.getAttribute('data-e2e') || '',
        x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height),
        cx: Math.round(r.x + r.width / 2), cy: Math.round(r.y + r.height / 2),
        inView: r.x >= 0 && r.y >= 0 && r.right <= innerWidth + 2 && r.bottom <= innerHeight + 2,
      };
    }).filter((v) => v.w >= 80 && v.h >= 80);
  }).catch(() => []);
  const clickable = vidLinks.filter((v) => v.inView);
  log(`  URL=${d?.url}`);
  log(`  视频链接 ${vidLinks.length} 个，可点 ${clickable.length} 个：${clickable.slice(0, 3).map((v) => `${v.href}@(${v.cx},${v.cy})`).join(' • ')}`);
  report.debug.steps.push({ step: 'A-profile', url: d?.url, videos: vidLinks.length, clickable: clickable.length, signals: d?.signals });
  await shot(page, 'A1-profile');

  const v = clickable[0] || vidLinks[0];
  if (v) {
    if (v.inView) {
      log(`② 真鼠标点第一条视频 @(${v.cx},${v.cy}) ${v.href}`);
      await page.mouse.move(v.cx, v.cy).catch(() => {});
      await sleep(250);
      await page.mouse.click(v.cx, v.cy).catch((e) => log(`  ⚠️ 点击抛错: ${e.message}`));
      await sleep(6000);
    } else {
      log(`② 视频不在视口，直接 goto ${v.href}`);
      await gotoWithRetry(page, `https://www.tiktok.com${v.href}`, 'A-视频直连');
      await sleep(6000);
    }
  } else {
    report.comments.notes.push('主页上没有视频链接');
  }

  d = await dumpItems(page, 'comments', 'A-视频页');
  log(`  URL=${d?.url} title=${d?.title}`);
  log(`  锚点尝试: ${JSON.stringify(d?.anchorTries)}`);
  log(`  选中锚=${d?.anchorSel} (${d?.anchorCount}) 条目层 k=${d?.pickedLevelK} items=${d?.itemCount}`);
  log(`  itemSel=${d?.itemSel?.sel} verified=${d?.itemSel?.verified} matched=${d?.itemSel?.matched} | boxSel=${d?.boxSel?.sel}`);
  log(`  层级: ${(d?.levels || []).map((l) => `k${l.k}:n=${l.n}${l.keyAll ? '' : '✗key'} h=${l.minH}~${l.maxH} <${l.first.tag}.${String(l.first.cls).slice(0, 34)}>`).join(' | ')}`);
  report.debug.steps.push({
    step: 'A-video', url: d?.url, anchorTries: d?.anchorTries, anchorSel: d?.anchorSel,
    anchorCount: d?.anchorCount, levels: d?.levels, pickedLevelK: d?.pickedLevelK,
    itemSel: d?.itemSel, boxSel: d?.boxSel, itemCount: d?.itemCount,
    scrollers: d?.scrollers, signals: d?.signals, e2e: d?.e2e,
  });
  report.comments.url = d?.url || PROFILE_URL;
  await shot(page, 'A2-video');

  // 评论区完全没条目 → 尝试点底部的评论入口（browse-comment-icon 才是"点开评论面板"）
  if (!d?.itemCount) {
    const opener = await page.evaluate(() => {
      const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 4 && r.height > 4 && getComputedStyle(el).visibility !== 'hidden'; };
      const list = ['[data-e2e="browse-comment-icon"]', '[data-e2e="comments"]', '[data-e2e^="comment-icon"]']
        .flatMap((s) => [...document.querySelectorAll(s)])
        .filter(vis)
        .map((el) => {
          const r = el.getBoundingClientRect();
          return { e2e: el.getAttribute('data-e2e') || '', cls: String(el.className || '').slice(0, 60), tag: el.tagName, x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), cx: Math.round(r.x + r.width / 2), cy: Math.round(r.y + r.height / 2) };
        });
      return list;
    }).catch(() => []);
    const op = opener.find((o) => o.cy > 0);
    if (op) {
      log(`③ 评论条目为 0，点评论入口 e2e=${op.e2e} @(${op.cx},${op.cy})`);
      await page.mouse.move(op.cx, op.cy).catch(() => {});
      await sleep(200);
      await page.mouse.click(op.cx, op.cy).catch((e) => log(`  ⚠️ 点击抛错: ${e.message}`));
      await sleep(4500);
      d = await dumpItems(page, 'comments', 'A-点开后');
      log(`  点开后 items=${d?.itemCount} itemSel=${d?.itemSel?.sel} verified=${d?.itemSel?.verified}`);
      report.debug.steps.push({ step: 'A-click-comment', opener: op, itemCount: d?.itemCount, itemSel: d?.itemSel, levels: d?.levels });
      await shot(page, 'A3-opened');
    } else {
      report.comments.notes.push('没有可见评论入口（browse-comment-icon / comments 都不在 DOM 或不可见）');
    }
  }

  const chains = await page.evaluate(PAGE_CHAINS, { mode: 'comments' }).catch(() => null);
  report.debug.commentChains = chains;

  report.comments.panelSelector = d?.boxSel?.sel || null;
  report.comments.itemSelector = d?.itemSel?.sel || null;
  if (d?.items?.[0]) {
    const it = d.items[0];
    report.comments.fields = {
      username: it.usernameHref ? 'a[href^="/@"] 的 href（另 [data-e2e^="comment-username"] 有显示文本）' : null,
      nickname: it.usernameText ? '[data-e2e^="comment-username"]' : null,
      avatar: it.avatar ? '[data-e2e^="comment-avatar"] img' : null,
      text: it.text ? '[data-e2e="comment-level-1"]' : null,
      timeText: it.timeText ? '[data-e2e^="comment-time"]' : null,
      likeCount: it.likeCount ? '[data-e2e^="comment-like-count"]' : null,
      replyText: it.replyText ? '[data-e2e^="comment-reply"]' : null,
    };
  }
  report.comments.sampleItems = (d?.items || []).slice(0, 3).map((x) => ({
    username: x.usernameHref, usernameText: x.usernameText, text: x.text,
    timeText: x.timeText, likeCount: x.likeCount, avatar: x.avatar, html: x.html,
  }));

  if (!d?.itemCount) {
    report.comments.notes.push(`没拿到评论条目（anchorCount=${d?.anchorCount || 0}）；URL=${d?.url || '?'} e2e=${(d?.e2e || []).filter((x) => /comment/i.test(x)).join(',')}`);
    log('  ❌ 没拿到评论条目，跳过滚动测试');
  } else {
    let st = await state(page, 'comments');
    const cum = new Set(st?.users || []);
    log(`④ 初始：items=${st?.items} usernames=${st?.itemsAlt} uniqueUsers=${st?.uniqueUsers} 累计=${cum.size} scroller=${JSON.stringify(st?.scroller)}`);
    report.comments.scrollRounds.push({ n: 0, items: st?.items ?? d.itemCount, uniqueUsers: st?.uniqueUsers ?? 0, cumUsers: cum.size, sh: st?.scroller?.sh ?? null, note: '初始' });

    for (let i = 1; i <= A_SCROLLS; i++) {
      if (left() < 45000) { report.comments.notes.push(`时间预算不足，第 ${i} 轮前停止`); break; }
      const pre = await state(page, 'comments');
      const used = await scrollOnce(page, pre, 420);
      await sleep(2000);
      const post = await state(page, 'comments');
      (post?.users || []).forEach((u) => cum.add(u));
      report.comments.scrollRounds.push({
        n: i, items: post?.items ?? -1, uniqueUsers: post?.uniqueUsers ?? -1, cumUsers: cum.size,
        how: used.how, wheelErr: used.wheelErr || null,
        top: post?.scroller?.top ?? -1, sh: post?.scroller?.sh ?? null,
        gap: post?.scroller ? post.scroller.sh - post.scroller.ch : -1,
        atBottom: !!post?.scroller?.atBottom, noMore: !!post?.signals?.noMore, loading: !!post?.signals?.loading,
      });
      log(`  滚${i}: ${used.how} items ${pre?.items}→${post?.items} users ${pre?.uniqueUsers}→${post?.uniqueUsers} 累计=${cum.size} sh=${post?.scroller?.sh} top=${post?.scroller?.top} bottom=${post?.scroller?.atBottom} noMore=${post?.signals?.noMore}`);
      if (post?.signals?.captcha || post?.signals?.loginWall) { report.comments.notes.push(`第 ${i} 轮后出现拦截：${JSON.stringify(post.signals)}`); break; }
    }

    const done = report.comments.scrollRounds.length - 1;
    const peak = Math.max(...report.comments.scrollRounds.map((r) => r.items || 0));
    const shs = report.comments.scrollRounds.map((r) => r.sh).filter((x) => Number.isFinite(x));
    const shMin = shs.length ? Math.min(...shs) : null;
    const shMax = shs.length ? Math.max(...shs) : null;
    const shGrew = shMin !== null && shMax > shMin + 100;
    report.comments.peakItems = peak;
    report.comments.cumulativeUsers = cum.size;
    report.comments.scrollHeightTrace = report.comments.scrollRounds.map((r) => r.sh ?? null);
    report.comments.scrollHeightGrew = shGrew;
    report.comments.virtualList = !!(shGrew && peak < 100);
    report.comments.growth = cum.size >= 100 ? '能' : '不能';
    report.comments.notes.push(
      `真滚轮 ${done} 次：DOM 同时存在峰值 ${peak} 条（虚拟滚动只保留视口附近），累计不同评论者 ${cum.size} 个，`
      + `scrollHeight ${shMin}→${shMax}（${shGrew ? '仍在加载新内容' : '未再增长'}），`
      + `是否到底=${report.comments.scrollRounds.slice(-1)[0]?.atBottom}，noMore=${report.comments.scrollRounds.slice(-1)[0]?.noMore}；目标 ≥100 条`,
    );

    const dEnd = await dumpItems(page, 'comments', 'A-滚完');
    if (dEnd?.items?.length) {
      report.comments.panelSelector = dEnd.boxSel?.sel || report.comments.panelSelector;
      report.comments.itemSelector = dEnd.itemSel?.sel || report.comments.itemSelector;
      report.comments.sampleItems = dEnd.items.slice(0, 3).map((x) => ({
        username: x.usernameHref, usernameText: x.usernameText, text: x.text,
        timeText: x.timeText, likeCount: x.likeCount, avatar: x.avatar, html: x.html,
      }));
    }
    report.debug.commentsEnd = { url: dEnd?.url, itemCount: dEnd?.itemCount, itemSel: dEnd?.itemSel, levels: dEnd?.levels, scrollers: dEnd?.scrollers, bodyTail: dEnd?.bodyTail, e2e: dEnd?.e2e?.filter((x) => /comment/i.test(x)) };
    await shot(page, 'A4-scrolled');
  }

  /* ───────────── 探针 B：用户搜索结果页 ───────────── */
  log(`\n════════ 探针 B：用户搜索页 ════════`);
  log(`① 打开 ${SEARCH_URL}`);
  await gotoWithRetry(page, SEARCH_URL, 'B-搜索');
  await sleep(6000);

  let s = await dumpItems(page, 'search', 'B-搜索');
  log(`  URL=${s?.url} title=${s?.title}`);
  log(`  锚点尝试: ${JSON.stringify(s?.anchorTries)}`);
  log(`  选中锚=${s?.anchorSel} (${s?.anchorCount}) 条目层 k=${s?.pickedLevelK} items=${s?.itemCount}`);
  log(`  itemSel=${s?.itemSel?.sel} verified=${s?.itemSel?.verified} matched=${s?.itemSel?.matched} | boxSel=${s?.boxSel?.sel}`);
  log(`  层级: ${(s?.levels || []).map((l) => `k${l.k}:n=${l.n}${l.keyAll ? '' : '✗key'} h=${l.minH}~${l.maxH} <${l.first.tag}.${String(l.first.cls).slice(0, 34)}>`).join(' | ')}`);
  log(`  signals=${JSON.stringify(s?.signals)} viewport=${JSON.stringify(s?.viewport)}`);
  log(`  scrollers=${JSON.stringify((s?.scrollers || []).slice(0, 3))}`);
  report.debug.steps.push({
    step: 'B-search', url: s?.url, anchorTries: s?.anchorTries, anchorSel: s?.anchorSel,
    anchorCount: s?.anchorCount, levels: s?.levels, pickedLevelK: s?.pickedLevelK,
    itemSel: s?.itemSel, boxSel: s?.boxSel, itemCount: s?.itemCount,
    scrollers: s?.scrollers, signals: s?.signals, viewport: s?.viewport, e2e: s?.e2e,
  });
  report.search.url = s?.url || SEARCH_URL;
  await shot(page, 'B1-search');

  const schains = await page.evaluate(PAGE_CHAINS, { mode: 'search' }).catch(() => null);
  report.debug.searchChains = schains;

  report.search.panelSelector = s?.boxSel?.sel || null;
  report.search.itemSelector = s?.itemSel?.sel || null;
  if (s?.items?.[0]) {
    const c0 = s.items[0];
    report.search.fields = {
      username: c0.username ? 'a[href^="/@"] 的 href' : null,
      nickname: c0.nickname ? 'a[href^="/@"] 内第一层文本' : null,
      followersText: c0.followersText ? '文本叶子匹配 /followers$/i（含 Likes 的另算）' : null,
      likesText: c0.likesText ? '文本叶子匹配 /likes$/i' : null,
      bio: c0.bio,
      verified: c0.verified,
      avatar: c0.avatar ? 'img' : null,
    };
  }
  report.search.sampleItems = (s?.items || []).slice(0, 3).map((x) => ({
    username: x.username, nickname: x.nickname, followersText: x.followersText, likesText: x.likesText,
    bio: x.bio, verified: x.verified, avatar: x.avatar, leafTexts: x.leafTexts, html: x.html,
  }));

  if (!s?.itemCount) {
    report.search.notes.push(`没拿到搜索结果卡片（anchorCount=${s?.anchorCount || 0}）；URL=${s?.url || '?'} signals=${JSON.stringify(s?.signals)}`);
    log('  ❌ 没拿到搜索卡片，跳过滚动测试');
  } else {
    let st = await state(page, 'search');
    const cum = new Set(st?.users || []);
    log(`② 初始：items=${st?.items} uniqueUsers=${st?.uniqueUsers} 累计=${cum.size} winY=${st?.windowScrollY} docH=${st?.docHeight} scroller=${JSON.stringify(st?.scroller)}`);
    report.search.scrollRounds.push({ n: 0, items: st?.items ?? s.itemCount, uniqueUsers: st?.uniqueUsers ?? 0, cumUsers: cum.size, docH: st?.docHeight ?? null, note: '初始' });

    for (let i = 1; i <= B_SCROLLS; i++) {
      if (left() < 30000) { report.search.notes.push(`时间预算不足，第 ${i} 轮前停止`); break; }
      const pre = await state(page, 'search');
      const used = await scrollOnce(page, pre, 500);
      await sleep(2000);
      const post = await state(page, 'search');
      (post?.users || []).forEach((u) => cum.add(u));
      report.search.scrollRounds.push({
        n: i, items: post?.items ?? -1, uniqueUsers: post?.uniqueUsers ?? -1, cumUsers: cum.size,
        how: used.how, wheelErr: used.wheelErr || null,
        top: post?.scroller?.top ?? -1, gap: post?.scroller ? post.scroller.sh - post.scroller.ch : -1,
        windowY: post?.windowScrollY ?? -1, docH: post?.docHeight ?? -1,
        atBottom: !!post?.scroller?.atBottom, noMore: !!post?.signals?.noMore, loading: !!post?.signals?.loading,
      });
      log(`  滚${i}: ${used.how} items ${pre?.items}→${post?.items} users ${pre?.uniqueUsers}→${post?.uniqueUsers} 累计=${cum.size} top=${post?.scroller?.top} winY=${post?.windowScrollY} docH=${post?.docHeight} bottom=${post?.scroller?.atBottom} noMore=${post?.signals?.noMore}`);
      if (post?.signals?.captcha || post?.signals?.loginWall) { report.search.notes.push(`第 ${i} 轮后出现拦截：${JSON.stringify(post.signals)}`); break; }
    }

    const done = report.search.scrollRounds.length - 1;
    const peak = Math.max(...report.search.scrollRounds.map((r) => r.items || 0));
    const docs = report.search.scrollRounds.map((r) => r.docH).filter((x) => Number.isFinite(x) && x > 0);
    const docMin = docs.length ? Math.min(...docs) : null;
    const docMax = docs.length ? Math.max(...docs) : null;
    const docGrew = docMin !== null && docMax > docMin + 100;
    report.search.peakItems = peak;
    report.search.cumulativeUsers = cum.size;
    report.search.docHeightTrace = report.search.scrollRounds.map((r) => r.docH ?? null);
    report.search.docHeightGrew = docGrew;
    report.search.growth = cum.size >= 50 ? '能' : '不能';
    report.search.notes.push(
      `真滚轮 ${done} 次：DOM 同时存在峰值 ${peak} 张卡，累计不同用户 ${cum.size} 个；`
      + `滚动发生在内部容器（页面高度 ${docMin}，${docGrew ? '变高' : '不变'}），`
      + `是否到底=${report.search.scrollRounds.slice(-1)[0]?.atBottom}，noMore=${report.search.scrollRounds.slice(-1)[0]?.noMore}；目标 ≥50 张`,
    );

    const sEnd = await dumpItems(page, 'search', 'B-滚完');
    if (sEnd?.items?.length) {
      report.search.panelSelector = sEnd.boxSel?.sel || report.search.panelSelector;
      report.search.itemSelector = sEnd.itemSel?.sel || report.search.itemSelector;
      report.search.sampleItems = sEnd.items.slice(0, 3).map((x) => ({
        username: x.username, nickname: x.nickname, followersText: x.followersText, likesText: x.likesText,
        bio: x.bio, verified: x.verified, avatar: x.avatar, leafTexts: x.leafTexts, html: x.html,
      }));
    }
    report.debug.searchEnd = { url: sEnd?.url, itemCount: sEnd?.itemCount, itemSel: sEnd?.itemSel, levels: sEnd?.levels, scrollers: sEnd?.scrollers, bodyTail: sEnd?.bodyTail };
    await shot(page, 'B2-scrolled');
  }

  report.ok = true;
} catch (e) {
  report.ok = false;
  report.error = String(e && e.stack ? e.stack : e);
  console.error(`❌ 探测失败: ${e && e.message ? e.message : e}`);
  process.exitCode = 1;
} finally {
  report.timingsMs = Date.now() - T0;
  report.finishedAt = new Date().toISOString();
  try {
    const f = path.join(OUT_DIR, '_probe-leads.json');
    fs.writeFileSync(f, JSON.stringify(report, null, 2));
    log(`\n📄 ${f}（${(fs.statSync(f).size / 1024).toFixed(1)} KB）`);
  } catch (e) {
    console.error(`写 json 失败: ${e.message}`);
  }
  try { await closeFoxPage(ENV, API); log(`🧹 已关闭 ${ENV}`); }
  catch (e) { console.error(`关闭环境失败: ${e.message}`); }
}
