/**
 * 探测 TikTok 粉丝列表页（/@user/followers）的真实 DOM 结构。
 *
 * 2026-11-21 实测（TK01 已登录）：
 *   ① 直连 `https://www.tiktok.com/@tiktok/followers` 会被跳回 `/foryou`（桌面端不接受直连）；
 *   ② 主页能打开，`[data-e2e="followers-count"]`（标题 title="Followers"）存在；
 *   ③ 主页上 55 个用户链接来自「建议关注」横向卡片，**不是**粉丝列表 —— 判据必须收紧。
 *
 * 所以本探针：打开主页 → dump 粉丝入口的祖先链 → 精确点数字本身 → 检查是否出现
 * 粉丝列表（URL 变化 / dialog / 列表行）。拿到列表后做滚动测试。
 *
 * 只读：读 DOM、改 scrollTop、截图。不点关注、不发写请求。
 *
 * 用法：
 *   node scripts/_probe-tiktok-followers.mjs
 *   node scripts/_probe-tiktok-followers.mjs --env TK02 --target @duolingo --scrolls 4
 */
import fs from 'fs-extra';
import path from 'path';
import { fileURLToPath } from 'url';
import { openFoxPage, closeFoxPage } from '../src/collector/foxpw.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const API = process.env.FOXPROFILE_API || 'http://127.0.0.1:8000/api/v1';

const argv = process.argv.slice(2);
const val = (k, d = '') => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 && argv[i + 1] ? String(argv[i + 1]) : d;
};
const ENV = val('env', 'TK01').toUpperCase();
const TARGET = (val('target', '@tiktok') || '@tiktok').replace(/^@?/, '@');
const PROFILE_URL = `https://www.tiktok.com/${TARGET}`;
const FOLLOWERS_URL = `${PROFILE_URL}/followers`;
const SCROLLS = Math.max(1, Number(val('scrolls', '3')) || 3);
const OUT_DIR = path.join(ROOT, 'output');
fs.ensureDirSync(OUT_DIR);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ────────────────────────── 页面内函数 ────────────────────────── */

/** 完整结构 dump（自包含） */
const DUMP = () => {
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const vis = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0.05;
  };
  const rect = (el) => {
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height),
      cx: Math.round(r.x + r.width / 2), cy: Math.round(r.y + r.height / 2),
      inView: r.x >= 0 && r.y >= 0 && r.right <= innerWidth + 2 && r.bottom <= innerHeight + 2 };
  };
  const isUserHref = (h) => /^\/@[A-Za-z0-9._]{1,40}\/?(\?.*)?$/.test(String(h || ''));
  // 排除：侧栏收件箱 / 建议关注横滑卡片（那些也是 /@user 链接，但不是粉丝列表）
  const excluded = (a) => !!a.closest('[data-e2e="inbox-list"],[data-e2e="inbox-list-item"],[class*="DivUserCardListContainer"]');
  const userAnchors = () => [...document.querySelectorAll('a[href^="/@"]')]
    .filter((a) => isUserHref(a.getAttribute('href')) && !excluded(a));
  const countIn = (el) => (el ? [...el.querySelectorAll('a[href^="/@"]')].filter((a) => isUserHref(a.getAttribute('href')) && !excluded(a)).length : 0);

  const e2e = [...new Set(
    [...document.querySelectorAll('[data-e2e]')].map((el) => el.getAttribute('data-e2e')).filter(Boolean),
  )].sort();

  // 粉丝数入口：元素自身 + 6 层祖先链（判断该点哪个节点）
  const chainOf = (el) => {
    const out = [];
    let c = el;
    for (let i = 0; i < 8 && c; i++) {
      out.push({
        tag: c.tagName, depth: i,
        cls: String(c.className || '').slice(0, 70),
        e2e: c.getAttribute('data-e2e') || '',
        role: c.getAttribute('role') || '',
        href: c.getAttribute('href') || '',
        tabindex: c.getAttribute('tabindex'),
        text: norm(c.innerText).slice(0, 40),
        ...rect(c),
      });
      c = c.parentElement; if (c === document.body) break;
    }
    return out;
  };
  const fc = document.querySelector('[data-e2e="followers-count"]');
  const stats = fc ? { text: norm(fc.innerText), title: fc.getAttribute('title') || '', rect: rect(fc), chain: chainOf(fc) } : null;
  const followLinks = [...document.querySelectorAll('a[href*="/followers"]')].map((a) => ({
    href: a.getAttribute('href'), text: norm(a.innerText).slice(0, 30), ...rect(a),
  }));
  const followerClickables = [...document.querySelectorAll('[role="link"],[role="button"],button')]
    .filter((el) => /follower/i.test(`${el.innerText} ${el.getAttribute('aria-label') || ''}`))
    .map((el) => ({ tag: el.tagName, text: norm(el.innerText).slice(0, 30), aria: el.getAttribute('aria-label') || '', ...rect(el) }))
    .slice(0, 6);

  // 行：只认可见、有高度、非排除区的用户链接
  const rows = [];
  for (const a of userAnchors()) {
    if (a.getBoundingClientRect().height < 24) continue;
    let el = a;
    while (el.parentElement && el.parentElement !== document.body) {
      const p = el.parentElement;
      if (countIn(p) > 1) break;
      if (el.getBoundingClientRect().height > 220) break;
      el = p;
    }
    if (!rows.includes(el)) rows.push(el);
  }
  const rowEls = rows.filter((el) => !rows.some((o) => o !== el && o.contains(el)) && vis(el));

  const uniqTexts = (row) => {
    const out = [];
    for (const el of row.querySelectorAll('div,span,strong,p,h3,h4')) {
      const t = norm(el.innerText);
      if (!t || t.length > 80) continue;
      if (!out.includes(t)) out.push(t);
    }
    return out;
  };

  const dumpRow = (row, i) => {
    const r = row.getBoundingClientRect();
    const hrefs = [...row.querySelectorAll('a')].map((a) => a.getAttribute('href')).filter(Boolean);
    const uname = (hrefs.find(isUserHref) || '').replace(/^\/@/, '').split('?')[0].replace(/\/$/, '');
    const imgs = [...row.querySelectorAll('img')].map((im) => ({
      src: String(im.currentSrc || im.src || '').slice(0, 260),
      w: Math.round(im.getBoundingClientRect().width),
      h: Math.round(im.getBoundingClientRect().height),
      cls: String(im.className || '').slice(0, 60),
    }));
    const ctrl = [...row.querySelectorAll('button,[role="button"],[data-e2e]')].map((b) => ({
      tag: b.tagName,
      e2e: b.getAttribute('data-e2e') || '',
      text: norm(b.innerText).slice(0, 30),
      aria: b.getAttribute('aria-label') || '',
      cls: String(b.className || '').slice(0, 70),
      visible: vis(b),
    }));
    const texts = uniqTexts(row);
    // 昵称精确位置：行内 <a href="/@user"> 的子 div（第一层是昵称，第二层通常是 @username）
    const infoLink = row.querySelector('a[href^="/@"]');
    const nickDivs = infoLink
      ? [...infoLink.querySelectorAll('div')].map((d) => norm(d.innerText)).filter(Boolean).slice(0, 4)
      : [];
    const btn = row.querySelector('[data-e2e="follow-button"]');
    const followsYouEl = [...row.querySelectorAll('*')].find((el) => el.children.length === 0 && /follows you|互相关注/i.test(el.textContent || ''));
    return {
      idx: i, username: uname,
      profileUrl: uname ? `https://www.tiktok.com/@${uname}` : '',
      top: Math.round(r.top), h: Math.round(r.height), w: Math.round(r.width),
      texts: texts.slice(0, 14),
      nickDivs,
      followBtnText: btn ? norm(btn.innerText) : '',
      followBtnAria: btn ? (btn.getAttribute('aria-label') || '') : '',
      followsYouNode: !!followsYouEl,
      guessNickname: texts.find((t) => t && t !== `@${uname}` && !/^(Follow|Following|Friends|Follows you|互相关注)$/i.test(t)) || '',
      followsYou: /follows you|互相关注/i.test(row.innerText),
      hasFollowBtn: ctrl.some((c) => /^(follow|following|friends|关注|已关注)$/i.test(c.text)),
      imgs, ctrl: ctrl.slice(0, 8),
      rowE2e: [...new Set([...row.querySelectorAll('[data-e2e]')].map((el) => el.getAttribute('data-e2e')))],
      html: String(row.outerHTML || '').slice(0, 800),
    };
  };

  const containers = [];
  for (const el of document.querySelectorAll('div,main,section,ul')) {
    const n = countIn(el);
    if (n < 2) continue;
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    containers.push({
      tag: el.tagName, cls: String(el.className || '').slice(0, 90),
      e2e: el.getAttribute('data-e2e') || '', role: el.getAttribute('role') || '',
      userLinks: n, directKids: el.children.length,
      h: Math.round(r.height), w: Math.round(r.width),
      overflowY: cs.overflowY, sh: el.scrollHeight, ch: el.clientHeight,
      scrollable: el.scrollHeight > el.clientHeight + 40,
    });
  }
  containers.sort((a, b) => (b.userLinks - a.userLinks) || (a.h * a.w - b.h * b.w));

  // 弹层顶部 tab（Following / Followers / Suggested），判断当前看的是哪一组
  const tabs = [...document.querySelectorAll('[role="tab"],[aria-selected]')].map((el) => ({
    text: norm(el.innerText).slice(0, 24),
    ariaSelected: el.getAttribute('aria-selected'),
    role: el.getAttribute('role') || '',
    e2e: el.getAttribute('data-e2e') || '',
    cls: String(el.className || '').slice(0, 70),
  })).slice(0, 12);

  const dialogs = [...document.querySelectorAll('[role="dialog"],div[class*="Modal" i]')]
    .filter((el) => vis(el) && el.getBoundingClientRect().height > 120)
    .map((el) => {
      // 弹层内的列表行（粉丝列表本体在弹层里，背景页的行不算）
      const inner = [];
      for (const a of [...el.querySelectorAll('a[href^="/@"]')].filter((a) => isUserHref(a.getAttribute('href')))) {
        if (a.getBoundingClientRect().height < 20) continue;
        let r = a;
        while (r.parentElement && r.parentElement !== el && countIn(r.parentElement) <= 1 && r.getBoundingClientRect().height < 200) r = r.parentElement;
        if (!inner.includes(r)) inner.push(r);
      }
      const innerRows = inner.filter((x) => !inner.some((o) => o !== x && o.contains(x)));
      const scrollers = [...el.querySelectorAll('div')].filter((d) => {
        const cs = getComputedStyle(d);
        return /(auto|scroll)/.test(cs.overflowY) && d.scrollHeight > d.clientHeight + 40;
      }).sort((a, b) => (b.scrollHeight - b.clientHeight) - (a.scrollHeight - a.clientHeight));
      const sc = scrollers[0];
      // 弹层顶部的 tab（Following / Followers / Suggested）—— 决定列表内容属于哪一组
      const tabCands = [];
      for (const t of el.querySelectorAll('div,span,button,h2,h3')) {
        if (t.children.length > 0) continue;
        const tx = norm(t.textContent);
        if (!/^(Following|Followers|Suggested|互关|粉丝|推荐)$/i.test(tx)) continue;
        let c = t, hops = 0;
        while (c && hops < 4) {
          if (c.tagName === 'BUTTON' || c.getAttribute('role') === 'button' || c.hasAttribute('tabindex') || c.tagName === 'A') break;
          c = c.parentElement; hops++;
        }
        const tgt = c || t;
        tabCands.push({ text: tx, tag: tgt.tagName, cls: String(tgt.className || '').slice(0, 60), ...rect(tgt) });
      }
      return {
        aria: el.getAttribute('aria-label') || '',
        cls: String(el.className || '').slice(0, 80),
        ...rect(el),
        textHead: norm(el.innerText).slice(0, 240),
        userLinks: countIn(el),
        innerRowCount: innerRows.length,
        scroller: sc ? { cls: String(sc.className || '').slice(0, 70), e2e: sc.getAttribute('data-e2e') || '', sh: sc.scrollHeight, ch: sc.clientHeight, ...rect(sc) } : null,
        tabCands,
        e2e: [...new Set([...el.querySelectorAll('[data-e2e]')].map((x) => x.getAttribute('data-e2e')))].slice(0, 30),
        rows: innerRows.slice(0, 12).map(dumpRow),
      };
    });

  const bodyText = norm(document.body?.innerText || '');
  return {
    url: location.href, title: document.title, readyState: document.readyState,
    blocked: {
      loginWallText: /log in to|log in to continue|sign up to|create an account|登入|登录后/i.test(bodyText),
      captcha: /captcha|verify you are human|security check|验证码/i.test(bodyText.toLowerCase()),
      emptyList: /no followers|还没有粉丝|暂无粉丝|no results/i.test(bodyText),
    },
    e2e, stats, followLinks, followerClickables, tabs,
    containers: containers.slice(0, 6),
    rowCount: rowEls.length, userAnchorCount: userAnchors().length,
    rows: rowEls.slice(0, 30).map(dumpRow),
    dialogs,
    endMarkers: {
      noMore: /(no more|you'?ve reached the end|that'?s all|没有更多|到底了|全部加载)/i.test(bodyText),
      loadMoreBtn: [...document.querySelectorAll('button,[role="button"]')].some((b) => /^(load more|加载更多|see more|show more)$/i.test(norm(b.innerText))),
    },
    bodyHead: bodyText.slice(0, 400), bodyTail: bodyText.slice(-300),
  };
};

/** 快速状态：是否已进入粉丝列表 */
const SIGNAL = () => {
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const isUserHref = (h) => /^\/@[A-Za-z0-9._]{1,40}\/?(\?.*)?$/.test(String(h || ''));
  const excluded = (a) => !!a.closest('[data-e2e="inbox-list"],[data-e2e="inbox-list-item"],[class*="DivUserCardListContainer"]');
  const vis = (el) => {
    const r = el.getBoundingClientRect();
    return r.width > 4 && r.height > 4 && getComputedStyle(el).visibility !== 'hidden';
  };
  const dlgs = [...document.querySelectorAll('[role="dialog"],div[class*="Modal" i]')].filter((el) => vis(el) && el.getBoundingClientRect().height > 120);
  const rows = [...document.querySelectorAll('a[href^="/@"]')]
    .filter((a) => isUserHref(a.getAttribute('href')) && !excluded(a) && a.getBoundingClientRect().height >= 24);
  const countIn = (el) => [...el.querySelectorAll('a[href^="/@"]')].filter((a) => isUserHref(a.getAttribute('href'))).length;
  const bt = norm(document.body?.innerText || '');
  return {
    url: location.href,
    rowAnchors: rows.length,
    dialogs: dlgs.map((d) => ({
      aria: d.getAttribute('aria-label') || '',
      w: Math.round(d.getBoundingClientRect().width),
      h: Math.round(d.getBoundingClientRect().height),
      textHead: norm(d.innerText).slice(0, 160),
      userLinks: countIn(d),
      e2e: [...new Set([...d.querySelectorAll('[data-e2e]')].map((x) => x.getAttribute('data-e2e')))].slice(0, 15),
    })),
    hasFollowersTitle: /followers/i.test(bt),
    bodyHead: bt.slice(0, 160),
  };
};

/** 滚一次列表容器（优先 dialog 内可滚容器，其次整页） */
const SCROLL_ONCE = () => {
  const isUserHref = (h) => /^\/@[A-Za-z0-9._]{1,40}\/?(\?.*)?$/.test(String(h || ''));
  const excluded = (a) => !!a.closest('[data-e2e="inbox-list"],[data-e2e="inbox-list-item"],[class*="DivUserCardListContainer"]');
  const count = () => [...document.querySelectorAll('a[href^="/@"]')].filter((a) => isUserHref(a.getAttribute('href')) && !excluded(a)).length;
  const dlgScope = [...document.querySelectorAll('[role="dialog"] div, div[class*="Modal" i] div')].filter((el) => {
    const cs = getComputedStyle(el);
    return /(auto|scroll)/.test(cs.overflowY) && el.scrollHeight > el.clientHeight + 60 && el.clientHeight >= 150;
  });
  const pageScope = [...document.querySelectorAll('main div, div, section')].filter((el) => {
    const cs = getComputedStyle(el);
    return /(auto|scroll)/.test(cs.overflowY) && el.scrollHeight > el.clientHeight + 60 && el.clientHeight >= 150;
  });
  const sortSc = (arr) => arr.sort((a, b) => (b.scrollHeight - b.clientHeight) - (a.scrollHeight - a.clientHeight));
  const cands = dlgScope.length ? sortSc(dlgScope) : sortSc(pageScope);
  const el = cands[0];
  const before = { count: count(), scrollTop: el ? Math.round(el.scrollTop) : -1, target: el ? `${el.tagName}.${String(el.className || '').slice(0, 40)} e2e=${el.getAttribute('data-e2e') || ''}` : 'window' };
  if (!el) {
    window.scrollBy({ top: window.innerHeight, behavior: 'instant' });
    return { ok: false, reason: '没有可滚容器，整页滚动', before, after: { count: count(), scrollTop: Math.round(window.scrollY) } };
  }
  const step = Math.round(el.clientHeight * 0.9) || 600;
  el.scrollTop = el.scrollTop + step;
  el.dispatchEvent(new Event('scroll', { bubbles: true }));
  return {
    ok: true, target: before.target,
    sh: el.scrollHeight, ch: el.clientHeight, step,
    before, after: { count: count(), scrollTop: Math.round(el.scrollTop) },
  };
};

/** 列表状态：虚拟列表里"条目数不变但 username 会换"，所以记 username 序列而不是数量 */
const COUNT_ONLY = () => {
  const isUserHref = (h) => /^\/@[A-Za-z0-9._]{1,40}\/?(\?.*)?$/.test(String(h || ''));
  const dlgs = [...document.querySelectorAll('[role="dialog"]')];
  // 取链接最多的那个 dialog（弹层套了好几层，外层是空壳）
  let scope = null;
  let best = 0;
  for (const d of dlgs) {
    const n = [...d.querySelectorAll('a[href^="/@"]')].filter((a) => isUserHref(a.getAttribute('href'))).length;
    if (n > best) { best = n; scope = d; }
  }
  if (!scope) scope = document;
  const list = [...scope.querySelectorAll('a[href^="/@"]')]
    .filter((a) => isUserHref(a.getAttribute('href')))
    .map((a) => a.getAttribute('href').replace(/^\/@/, '').split('?')[0].replace(/\/$/, ''));
  const uniq = [...new Set(list)];
  const sc = [...scope.querySelectorAll('div')].filter((d) => {
    const cs = getComputedStyle(d);
    return /(auto|scroll)/.test(cs.overflowY) && d.scrollHeight > d.clientHeight + 40;
  }).sort((a, b) => (b.scrollHeight - b.clientHeight) - (a.scrollHeight - a.clientHeight))[0] || null;
  const bt = String((scope || document.body)?.innerText || '').replace(/\s+/g, ' ');
  let rect = null;
  let visible = [];
  if (sc) {
    const r = sc.getBoundingClientRect();
    rect = { cx: Math.round(r.x + r.width / 2), cy: Math.round(r.y + r.height / 2), w: Math.round(r.width), h: Math.round(r.height) };
    visible = [...scope.querySelectorAll('a[href^="/@"]')]
      .filter((a) => isUserHref(a.getAttribute('href')))
      .filter((a) => { const ar = a.getBoundingClientRect(); return ar.bottom > r.top + 2 && ar.top < r.bottom - 2; })
      .map((a) => a.getAttribute('href').replace(/^\/@/, '').split('?')[0]);
  }
  return {
    count: uniq.length,
    visible: [...new Set(visible)].slice(0, 12),
    first: uniq.slice(0, 5),
    last: uniq.slice(-5),
    rect,
    scrollTop: sc ? Math.round(sc.scrollTop) : -1,
    sh: sc ? sc.scrollHeight : -1,
    ch: sc ? sc.clientHeight : -1,
    atBottom: sc ? sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 8 : false,
    endText: /(no more|you'?ve reached the end|that'?s all|没有更多|到底了)/i.test(bt),
    tail: bt.slice(-160),
  };
};

/* ────────────────────────── 驱动逻辑 ────────────────────────── */

async function gotoWithRetry(page, url, tag = '', tries = 3) {
  let lastErr = null;
  for (let i = 0; i < tries; i++) {
    try {
      await page.goto(url, { waitUntil: i === 0 ? 'domcontentloaded' : 'commit' });
      return true;
    } catch (e) {
      const msg = String(e?.message || e);
      if (/interrupted by another navigation|NS_BINDING_ABORTED|navigation aborted/i.test(msg)) {
        console.log(`  ↪️ ${tag} 页面自己跳转，继续`);
        return true;
      }
      lastErr = e;
      const transient = /ECONNRESET|ECONNREFUSED|socket hang up|ETIMEDOUT|EPIPE|NS_ERROR_ABORT|NS_BINDING_ABORTED|net::ERR_ABORTED/i.test(msg);
      console.log(`  ⚠️ ${tag} goto 第 ${i + 1}/${tries} 次失败：${msg.slice(0, 110)}${transient ? '（重试）' : ''}`);
      if (!transient) break;
      await sleep(3000);
    }
  }
  throw lastErr || new Error(`${tag} goto 失败`);
}

async function dumpOnce(page, tag) {
  let d = await page.evaluate(DUMP).catch((e) => ({ error: String(e.message || e) }));
  for (let i = 0; i < 2 && !d; i++) {
    console.log(`  ⏳ ${tag} dump 为空，1.5 秒后重试 (${i + 1}/2)`);
    await sleep(1500);
    d = await page.evaluate(DUMP).catch((e) => ({ error: String(e.message || e) }));
  }
  return d;
}

function summarize(tag, d) {
  console.log(`\n── ${tag} ──`);
  if (!d) { console.log('  ❌ dump 为空'); return; }
  console.log(`  URL: ${d.url}`);
  console.log(`  title=${d.title} readyState=${d.readyState} 行数=${d.rowCount} 用户链接=${d.userAnchorCount}`);
  console.log(`  拦截: ${JSON.stringify(d.blocked)}`);
  if (d.stats) {
    console.log(`  followers-count: text=${d.stats.text} title=${d.stats.title} rect=${d.stats.rect.w}x${d.stats.rect.h} @(${d.stats.rect.cx},${d.stats.rect.cy})`);
    for (const c of d.stats.chain) {
      console.log(`    ↳[${c.depth}] <${c.tag}> e2e=${c.e2e} role=${c.role} href=${c.href} ${c.w}x${c.h} @(${c.cx},${c.cy}) inView=${c.inView} text="${c.text.slice(0, 20)}" cls=${c.cls.slice(0, 40)}`);
    }
  }
  console.log(`  tabs: ${JSON.stringify(d.tabs)}`);
  console.log(`  a[href*=followers]: ${JSON.stringify(d.followLinks)}`);
  console.log(`  follower clickables: ${JSON.stringify(d.followerClickables)}`);
  if (d.dialogs?.length) {
    for (const g of d.dialogs) {
      console.log(`  dialog: ${g.w}x${g.h} aria="${g.aria}" links=${g.userLinks} innerRows=${g.innerRowCount} scroller=${JSON.stringify(g.scroller)} e2e=${JSON.stringify(g.e2e)} text="${String(g.textHead).slice(0, 100)}"`);
      for (const r of (g.rows || []).slice(0, 5)) {
        console.log(`     行 @${r.username} ${r.w}x${r.h} texts=${JSON.stringify(r.texts.slice(0, 4))} ctrl=${JSON.stringify(r.ctrl.slice(0, 3))}`);
      }
    }
  }
  console.log(`  data-e2e(${d.e2e.length}): ${d.e2e.join(' | ').slice(0, 600)}`);
  for (const c of (d.containers || []).slice(0, 4)) {
    console.log(`  容器 <${c.tag}> e2e="${c.e2e}" links=${c.userLinks} kids=${c.directKids} ${c.w}x${c.h} overflowY=${c.overflowY} scrollable=${c.scrollable} cls=${c.cls.slice(0, 40)}`);
  }
  for (const r of (d.rows || []).slice(0, 5)) {
    console.log(`  行#${r.idx} @${r.username} ${r.w}x${r.h} texts=${JSON.stringify(r.texts.slice(0, 5))}`);
    console.log(`     ctrl=${JSON.stringify(r.ctrl.slice(0, 4))}`);
  }
  console.log(`  正文头: ${d.bodyHead.slice(0, 180)}`);
}

/** 弹层顶部 tab 的精确结构（文本叶子 + 5 层祖先，含 cursor/颜色/尺寸） */
const TABS = () => {
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const dlg = [...document.querySelectorAll('[role="dialog"]')]
    .filter((d) => d.querySelectorAll('a[href^="/@"]').length > 0)
    .sort((a, b) => b.querySelectorAll('a[href^="/@"]').length - a.querySelectorAll('a[href^="/@"]').length)[0];
  if (!dlg) return { found: false, tabs: [] };
  const out = [];
  for (const el of dlg.querySelectorAll('*')) {
    if (el.children.length > 0) continue;
    const t = norm(el.textContent);
    if (!/^(Following|Followers|Suggested)$/i.test(t)) continue;
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const chain = [];
    let c = el;
    for (let i = 0; i < 5 && c && c !== dlg.parentElement; i++) {
      const cr = c.getBoundingClientRect();
      const ccs = getComputedStyle(c);
      chain.push({
        depth: i, tag: c.tagName, cls: String(c.className || '').slice(0, 55),
        w: Math.round(cr.width), h: Math.round(cr.height),
        cx: Math.round(cr.x + cr.width / 2), cy: Math.round(cr.y + cr.height / 2),
        cursor: ccs.cursor, color: ccs.color, fw: ccs.fontWeight, role: c.getAttribute('role') || '',
      });
      c = c.parentElement;
    }
    out.push({
      text: t,
      self: { w: Math.round(r.width), h: Math.round(r.height), cx: Math.round(r.x + r.width / 2), cy: Math.round(r.y + r.height / 2), color: cs.color, fw: cs.fontWeight },
      chain,
    });
  }
  return { found: true, tabs: out };
};

const isFollowersView = (d) => {
  if (!d) return false;
  if (/\/followers/.test(String(d.url || ''))) return true;
  return (d.dialogs || []).some((g) => (g.userLinks >= 3) || (/follower/i.test(String(g.textHead || '')) && g.h >= 200));
};

let page = null;
const started = Date.now();
const report = {
  env: ENV, target: TARGET, profileUrl: PROFILE_URL, followersUrl: FOLLOWERS_URL,
  startedAt: new Date().toISOString(), attempts: [], timings: {}, notes: [],
};

try {
  console.log(`▶ ${ENV}  主页 ${PROFILE_URL}  粉丝页 ${FOLLOWERS_URL}`);
  const opened = await openFoxPage(ENV, API);   // 不传 minimize：park 模式
  page = opened.page;

  // ── ① 直连（记录真实跳转）──
  const t0 = Date.now();
  await gotoWithRetry(page, FOLLOWERS_URL, '直连');
  report.timings.gotoMs = Date.now() - t0;
  await sleep(5000);
  let d = await dumpOnce(page, '直连');
  summarize('① 直连 followers URL', d);
  report.attempts.push({ step: 1, via: 'direct', dump: d });
  fs.writeFileSync(path.join(OUT_DIR, `_probe-followers-${ENV}-1-direct.png`), await page.screenshot());
  console.log(`\n  直连结果：${isFollowersView(d) ? '✅ 进入粉丝列表' : '↪️ 落在 ' + String(d?.url || '?')}`);

  // ── ② 主页 → 精确点粉丝数 ──
  let clicked = null;
  if (!isFollowersView(d)) {
    await gotoWithRetry(page, PROFILE_URL, '主页');
    await sleep(6000);
    const p = await dumpOnce(page, '主页');
    summarize('② 主页', p);
    report.attempts.push({ step: 2, via: 'profile', dump: p });
    fs.writeFileSync(path.join(OUT_DIR, `_probe-followers-${ENV}-2-profile.png`), await page.screenshot());

    // 候选：① a[href*=followers] ② followers-count 祖先链里最小的可点节点 ③ 数字本身
    const cands = [];
    for (const a of p?.followLinks || []) if (a.inView && a.h <= 200) cands.push({ why: 'a[href*=followers]', ...a });
    if (p?.stats) {
      const r = p.stats.rect;
      if (r.inView) cands.push({ why: 'followers-count 本身', x: r.x, y: r.y, w: r.w, h: r.h, cx: r.cx, cy: r.cy });
      for (const c of p.stats.chain) {
        if (c.inView && c.h <= 120 && c.h >= 16 && (c.tag === 'A' || c.role === 'link' || c.role === 'button' || c.tag === 'BUTTON')) {
          cands.push({ why: `链[${c.depth}]<${c.tag}>`, cx: c.cx, cy: c.cy, w: c.w, h: c.h, x: c.x, y: c.y });
        }
      }
    }
    for (const f of p?.followerClickables || []) if (f.inView && f.h <= 120) cands.push({ why: 'clickable-text', ...f });
    // 去重
    const seen = new Set();
    const uniq = cands.filter((c) => {
      const k = `${c.cx},${c.cy}`;
      if (seen.has(k)) return false;
      seen.add(k); return true;
    });
    console.log(`\n  候选点击点 ${uniq.length} 个: ${uniq.map((c) => `${c.why}@(${c.cx},${c.cy})`).join(' • ')}`);

    for (const c of uniq.filter((x) => x.cx > 0 && x.cy > 0).slice(0, 2)) {
      if (isFollowersView({ url: '', dialogs: (await page.evaluate(SIGNAL).catch(() => null))?.dialogs })) break;
      console.log(`  🖱️ 点 ${c.why} (${c.cx},${c.cy})`);
      await page.mouse.move(c.cx, c.cy).catch(() => {});
      await sleep(200);
      await page.mouse.click(c.cx, c.cy).catch((e) => console.log(`     ⚠️ 点击抛错: ${e.message}`));
      await sleep(4000);
      const sig = await page.evaluate(SIGNAL).catch(() => null);
      console.log(`     信号: url=${sig?.url} 行=${sig?.rowAnchors} dialogs=${JSON.stringify((sig?.dialogs || []).map((g) => `${g.w}x${g.h} links=${g.userLinks} aria="${g.aria}" text="${String(g.textHead).slice(0, 60)}"`))}`);
      report.attempts.push({ step: `click-${c.why}`, via: 'click', click: c, signal: sig });
      clicked = c;
      if (isFollowersView({ url: sig?.url, dialogs: sig?.dialogs })) {
        console.log('     ✅ 粉丝列表已打开，停止继续点击');
        break;
      }
    }

    await sleep(2000);
    let d2 = await dumpOnce(page, '点后');
    summarize('② 点击后', d2);
    report.attempts.push({ step: 3, via: 'after-click', dump: d2 });
    fs.writeFileSync(path.join(OUT_DIR, `_probe-followers-${ENV}-3-clicked.png`), await page.screenshot());
    d = d2;
    if (!clicked) report.notes.push('主页上没找到可点的粉丝入口');

    // 弹层顶部三个 tab：Following / Followers / Suggested —— 必须先确认看的是哪一组
    const tabInfo = await page.evaluate(TABS).catch(() => null);
    report.popupTabs = tabInfo;
    console.log(`\n  弹层 tab 结构: ${JSON.stringify(tabInfo).slice(0, 1200)}`);
    const fTab = (tabInfo?.tabs || []).find((t) => /^followers$/i.test(t.text));
    if (fTab) {
      // 挑「最小且 cursor:pointer」的那层点，绝不点大容器中心（上一轮就点到 560x696 容器中心去了）
      const small = fTab.chain.filter((c) => c.h <= 60 && c.w <= 320).sort((a, b) => a.w * a.h - b.w * b.h)[0];
      const target = small || { cx: fTab.self.cx, cy: fTab.self.cy, w: fTab.self.w, h: fTab.self.h, tag: 'LEAF' };
      console.log(`  🖱️ 切到 Followers tab：<${target.tag}> ${target.w}x${target.h} @(${target.cx},${target.cy})`);
      await page.mouse.move(target.cx, target.cy).catch(() => {});
      await sleep(150);
      await page.mouse.click(target.cx, target.cy).catch((e) => console.log(`     ⚠️ 点击抛错: ${e.message}`));
      await sleep(4000);
      const d3 = await dumpOnce(page, '切tab后');
      summarize('② 切到 Followers tab 后', d3);
      report.attempts.push({ step: 'tab-followers', via: 'click', target, dump: d3 });
      d = d3;
      fs.writeFileSync(path.join(OUT_DIR, `_probe-followers-${ENV}-4-followers-tab.png`), await page.screenshot());
      // 对比切换前后的行是否换了（同一批 = 没切成功）
      const before = (d2.dialogs || []).find((g) => (g.innerRowCount || 0) > 0)?.rows?.map((r) => r.username) || [];
      const after = (d3.dialogs || []).find((g) => (g.innerRowCount || 0) > 0)?.rows?.map((r) => r.username) || [];
      report.tabSwitch = { before: before.slice(0, 5), after: after.slice(0, 5), changed: JSON.stringify(before.slice(0, 5)) !== JSON.stringify(after.slice(0, 5)) };
      console.log(`  tab 切换效果: changed=${report.tabSwitch.changed} 前=${JSON.stringify(report.tabSwitch.before)} 后=${JSON.stringify(report.tabSwitch.after)}`);
    }
  }

  report.page = d ? {
    url: d.url, title: d.title, readyState: d.readyState, blocked: d.blocked,
    bodyHead: d.bodyHead, bodyTail: d.bodyTail, endMarkers: d.endMarkers, dialogs: d.dialogs,
  } : null;
  report.e2e = d?.e2e || [];
  report.stats = d?.stats || null;
  report.containers = d?.containers || [];
  report.rowDetection = { userAnchorCount: d?.userAnchorCount || 0, rowCount: d?.rowCount || 0 };
  report.rows = d?.rows || [];
  report.followLinks = d?.followLinks || [];
  report.followerClickables = d?.followerClickables || [];
  report.dialogs = d?.dialogs || [];
  report.clicked = clicked;
  report.popupTabs = report.popupTabs || d?.dialogs?.find?.((g) => (g.innerRowCount || 0) > 0)?.tabCands || [];
  const dialogRows = (d?.dialogs || []).reduce((n, g) => n + (g.innerRowCount || 0), 0);

  if (!d || (d.rowCount < 3 && dialogRows < 3)) {
    report.notes.push(`没拿到粉丝列表：最后 URL=${d?.url || '?'}，行数=${d?.rowCount || 0}，弹层行数=${dialogRows}，dialog=${(d?.dialogs || []).length}`);
    console.log(`\n⚠️ 没拿到粉丝列表（URL=${d?.url || '?'}，行数 ${d?.rowCount || 0}，弹层行 ${dialogRows}）`);
  } else {
    report.scroll = [];
    for (let i = 0; i < SCROLLS; i++) {
      const pre = await page.evaluate(COUNT_ONLY).catch(() => null);
      let how = 'js';
      let wheelErr = '';
      let s = null;
      if (pre?.rect) {
        try {
          await page.mouse.move(pre.rect.cx, pre.rect.cy);
          // Playwright 的真滚轮：FoxProfile 的 pw 链是 getattr(mouse,'wheel')(0, 480)
          await page._client.chain([{ m: 'mouse' }, { m: 'wheel', a: [0, 480] }]);
          how = 'wheel';
        } catch (e) {
          wheelErr = String(e.message || e).slice(0, 90);
          how = 'js';
        }
      }
      if (how === 'js') s = await page.evaluate(SCROLL_ONCE).catch((e) => ({ error: String(e.message || e) }));
      await sleep(3000);
      const c = await page.evaluate(COUNT_ONLY).catch(() => null);
      report.scroll.push({ round: i + 1, how, wheelErr, pre, scroll: s, after: c });
      console.log(`\n滚 ${i + 1}: via=${how}${wheelErr ? `（滚轮失败: ${wheelErr}）` : ''} 容器=${s?.target || 'wheel@dialog'}`);
      console.log(`  前 count=${pre?.count} top=${pre?.scrollTop}/${Number(pre?.sh) - Number(pre?.ch)}`);
      if (s) console.log(`  JS 滚动 ok=${s?.ok} sh=${s?.sh}/${s?.ch} step=${s?.step} → top=${s?.after?.scrollTop}`);
      console.log(`  3 秒后 count=${c?.count} sh=${c?.sh} top=${c?.scrollTop}/${Number(c?.sh) - Number(c?.ch)} bottom=${c?.atBottom} end=${c?.endText}`);
      console.log(`    可视=${JSON.stringify(c?.visible)} 尾=${JSON.stringify(c?.last)}`);
    }

    const d2 = await dumpOnce(page, '滚完');
    if (d2) {
      report.pageAfterScroll = {
        url: d2.url, rowCount: d2.rowCount, userAnchorCount: d2.userAnchorCount,
        e2e: d2.e2e, endMarkers: d2.endMarkers, bodyTail: d2.bodyTail, dialogs: d2.dialogs,
      };
      report.rowsAfterScroll = (d2.rows || []).slice(0, 10);
      console.log(`\n滚完：行数 ${d2.rowCount} 链接数 ${d2.userAnchorCount}；到底迹象=${JSON.stringify(d2.endMarkers)}`);
      console.log(`  新增 data-e2e: ${(d2.e2e || []).filter((x) => !(d.e2e || []).includes(x)).join(', ') || '（无）'}`);
      fs.writeFileSync(path.join(OUT_DIR, `_probe-followers-${ENV}-after.png`), await page.screenshot());
    }
  }
  report.ok = true;
} catch (e) {
  report.ok = false;
  report.error = String(e && e.stack ? e.stack : e);
  console.error(`❌ 探测失败: ${e && e.message ? e.message : e}`);
  process.exitCode = 1;
} finally {
  report.timings.totalMs = Date.now() - started;
  report.finishedAt = new Date().toISOString();
  try {
    const f = path.join(OUT_DIR, '_probe-followers.json');
    fs.writeFileSync(f, JSON.stringify(report, null, 2));
    console.log(`\n📄 ${f}（${(fs.statSync(f).size / 1024).toFixed(1)} KB）`);
  } catch (e) {
    console.error(`写 dump 失败: ${e.message}`);
  }
  if (page) {
    try { await closeFoxPage(ENV, API); console.log(`🧹 已关闭 ${ENV}`); }
    catch (e) { console.error(`关闭环境失败: ${e.message}`); }
  }
}
