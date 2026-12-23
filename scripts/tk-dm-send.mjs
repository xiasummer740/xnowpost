/**
 * TikTok 私信（DM）发送 / 探针
 *
 * 用法：
 *   node scripts/tk-dm-send.mjs --env TK01 --to '@duolingo' --probe
 *   node scripts/tk-dm-send.mjs --env TK01 --to '@duolingo' --probe --open-messages
 *   node scripts/tk-dm-send.mjs --env TK01 --to '@xxx' --text "你好" --dry-run   # 填完不点发送
 *   node scripts/tk-dm-send.mjs --env TK01 --to '@xxx' --text "你好"             # 真发（P2 后面才开）
 *
 * 探针产出：<DATA_DIR>/data/dm-probe/<ENV>-<to>-<时间>.json
 *   { env, to, at, profile, buttons[], hasMessage, messageBtn, composer[], inbox, errors[] }
 *
 * ⚠️ 2026-11-21 本脚本刚建，桌面端 DM 入口尚未实测。跑 --probe 先看真相：
 *   ① 桌面网页版个人主页有没有「Message / 发消息」按钮
 *   ② 有的话点开是什么（弹层 / 跳 /messages / 直接开聊）
 *   ③ 聊天框是什么元素（contenteditable / textarea / [data-e2e="message-input"]）
 *   ④ /messages 收件箱页能不能直接开
 * 这些答案决定强私能不能走桌面端；四个问题全否定 → 转 affiliate 邀约或真机农场。
 *
 * 退出码：0 成功；1 登录态失效；2 网络问题；3 页面结构变了（找不到任何可判定的入口）
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { openFoxPage, closeFoxPage } from '../src/collector/foxpw.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const API = process.env.FOXPROFILE_API || 'http://127.0.0.1:8000/api/v1';
/**
 * 2026-12-06 修（True bug，和 2026-12-02 在 tk-login-batch.mjs 修的是同一个坑，这里漏改了）：
 * 数据目录由主进程用 XNOWPOST_DATA_DIR 传下来（生产是 C:\XNOWPost-data），
 * 硬编码 %APPDATA%\xnowpost 会读到另一套**旧的空数据** ——
 * 表现就是：点「抓资料」打印「目标 0 个环境」，登录也记不进账号库。
 * 命令行手跑（没这个变量）时仍回退 %APPDATA%，方便临时调试。
 */
const APP_DATA = process.env.XNOWPOST_DATA_DIR
  ? path.resolve(String(process.env.XNOWPOST_DATA_DIR || "").trim())
  : (process.env.APPDATA ? path.join(process.env.APPDATA, 'xnowpost') : path.join(ROOT, 'runtime'));
const OUT_DIR = path.join(APP_DATA, 'data', 'dm-probe');

const argv = process.argv.slice(2);
const has = (k) => argv.includes(k);
const val = (k, d = '') => {
  const i = argv.indexOf(k);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};

const ENV = (val('--env', 'TK01') || 'TK01').toUpperCase();
/** PowerShell 会把裸 @xxx 当 splat 吃掉（tk-followers-scrape 踩过），必须写成 --to '@xxx' */
const RAW_TO = val('--to', '');
const TO = (() => {
  if (!RAW_TO || RAW_TO.startsWith('--')) return '';
  return RAW_TO.replace(/^@?/, '@');
})();
const TEXT = val('--text', '');
const PROBE = has('--probe');
const DRY = has('--dry-run') || PROBE;
const OPEN_MESSAGES = has('--open-messages');
const PROFILE_URL = TO ? `https://www.tiktok.com/${TO}` : '';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rnd = (a, b) => a + Math.round(Math.random() * (b - a));
const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();

/* ───────────────────────── 页面内函数（自包含，不能引用外层） ───────────────────────── */

/** 扫 profile 页：登录态 + 所有像按钮的元素 + Message 候选 + Follow 状态 */
const PROFILE_PROBE = () => {
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const body = norm(document.body?.innerText || '').toLowerCase();
  const vis = (el) => {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return r.width > 2 && r.height > 2 && cs.visibility !== 'hidden' && cs.display !== 'none' && r.y > -50 && r.y < innerHeight + 200;
  };
  const rectOf = (el) => {
    const r = el.getBoundingClientRect();
    return {
      cx: Math.round(r.x + r.width / 2),
      cy: Math.round(r.y + r.height / 2),
      w: Math.round(r.width),
      h: Math.round(r.height),
      inView: r.x >= 0 && r.y >= 0 && r.right <= innerWidth + 2 && r.bottom <= innerHeight + 2,
    };
  };
  const desc = (el) => ({
    tag: el.tagName.toLowerCase(),
    e2e: el.getAttribute('data-e2e') || '',
    cls: String(el.className || '').slice(0, 90),
    text: norm(el.innerText).slice(0, 60),
    aria: el.getAttribute('aria-label') || '',
    href: el.getAttribute('href') || '',
    rect: rectOf(el),
  });

  // 所有可能承载按钮的元素（button / a / [role=button] / [data-e2e*=button]）
  const cands = [...document.querySelectorAll('button, a, [role="button"], [data-e2e*="button" i]')]
    .filter(vis)
    .map(desc);

  // 优先 profile 页专用的 message 入口；排除侧栏导航（nav-messages 坐标 120,400，会误命中）
  const inNav = (el) => !!el.closest('header, nav, [data-e2e="nav-messages"], [data-e2e^="nav-"], [class*="NavBar" i], [class*="TUXTooltip-reference"]');
  const MSG_RE = /^(message|messages|发消息|私信|send message)$/i;
  const primary = [...document.querySelectorAll('[data-e2e="message-button"], a[href*="/messages/@"]')].filter(vis);
  const msgEls = (primary.length ? primary : [...document.querySelectorAll('button, a, [role="button"], div, span')]
    .filter((el) => (MSG_RE.test(norm(el.innerText)) || /message/i.test(el.getAttribute('data-e2e') || '')) && !inNav(el)))
    .filter(vis);
  const hasMessageButton = document.querySelector('[data-e2e="message-button"]') !== null;
  // 取最内层（面积最小）那个，避免点到外层容器
  const msgPick = msgEls
    .map((el) => ({ el, r: el.getBoundingClientRect() }))
    .sort((a, b) => a.r.width * a.r.height - b.r.width * b.r.height)[0];

  const followBtn = document.querySelector('[data-e2e="follow-button"]');

  return {
    url: location.href,
    title: document.title,
    loggedIn: !/log in to (continue|tiktok)|sign up to (continue|watch)|登录后|登入后/i.test(body) && !/\/login/.test(location.href),
    captcha: /captcha|verify you are human|security check|验证码/i.test(body),
    countText_sample: (() => {
      const fc = document.querySelector('[data-e2e="followers-count"]');
      return fc ? norm(fc.innerText) : '';
    })(),
    follow: followBtn ? { text: norm(followBtn.innerText), e2e: followBtn.getAttribute('data-e2e') || '', rect: rectOf(followBtn) } : null,
    hasMessage: !!msgPick,
    hasMessageButton,
    // 渲染完成信号：TikTok 侧栏和内容区先后到，只读一次会拿到半渲染状态
    hasNavMessages: !!document.querySelector('[data-e2e="nav-messages"]'),
    hasPosts: !!document.querySelector('[data-e2e="user-post-item"]'),
    notFound: /couldn't find this account|无法找到该账号/i.test(body),
    messageBtn: msgPick ? desc(msgPick.el) : null,
    messageCandidates: msgEls.slice(0, 6).map(desc),
    buttons: cands.slice(0, 40),
    e2eAll: [...new Set([...document.querySelectorAll('[data-e2e]')].map((e) => e.getAttribute('data-e2e')))].slice(0, 60),
  };
};

/** 点开 Message 之后：找聊天输入框（contenteditable / textarea / [data-e2e*=message]） */
const COMPOSER_PROBE = () => {
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const vis = (el) => {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return r.width > 2 && r.height > 2 && cs.visibility !== 'hidden' && cs.display !== 'none';
  };
  const rectOf = (el) => {
    const r = el.getBoundingClientRect();
    return { cx: Math.round(r.x + r.width / 2), cy: Math.round(r.y + r.height / 2), w: Math.round(r.width), h: Math.round(r.height) };
  };
  const inputs = [...document.querySelectorAll('textarea, input[type="text"], [contenteditable="true"], [role="textbox"]')]
    .filter(vis)
    .map((el) => ({
      tag: el.tagName.toLowerCase(),
      e2e: el.getAttribute('data-e2e') || '',
      cls: String(el.className || '').slice(0, 90),
      placeholder: el.getAttribute('placeholder') || el.getAttribute('aria-label') || el.getAttribute('data-placeholder') || '',
      ce: !!el.isContentEditable,
      rect: rectOf(el),
    }));
  // 发送按钮：桌面端大概率是图标按钮（文本为空），所以不能只按文字匹配
  const sendBtns = [...document.querySelectorAll('[data-e2e*="send" i], button, [role="button"]')]
    .filter(vis)
    .map((el) => ({
      tag: el.tagName.toLowerCase(),
      e2e: el.getAttribute('data-e2e') || '',
      text: norm(el.innerText),
      aria: el.getAttribute('aria-label') || el.getAttribute('title') || '',
      hasSvg: !!el.querySelector('svg'),
      disabled: el.getAttribute('aria-disabled') === 'true' || el.hasAttribute('disabled'),
      rect: rectOf(el),
    }))
    .filter((b) => /send|发送/i.test(b.e2e + b.aria + b.text) || (b.hasSvg && !b.text && b.rect.w <= 60 && b.rect.h <= 60))
    .slice(0, 8);

  // 聊天底部区域结构：发送按钮长什么样只能看这个
  const bottom = document.querySelector('[data-e2e="dm-new-chat-bottom"]')
    || document.querySelector('[data-e2e="message-input-area"]')?.parentElement;
  const chatboxHtml = bottom ? String(bottom.outerHTML || '').replace(/\s+/g, ' ').slice(0, 3000) : '';

  // 聊天面板判定：只认真正的聊天区，别把 message-button 自己算进去（踩过）
  const panel = !!document.querySelector('[data-e2e="dm-new-chatbox"], [data-e2e="message-input-area"], [data-e2e="dm-new-message-list"]') || inputs.length > 0;
  const bodyText = norm(document.body?.innerText || '').slice(0, 400);

  return {
    url: location.href,
    panel,
    inputs,
    sendButtons: sendBtns.slice(0, 5),
    bodyHead: bodyText,
    e2eMsg: [...new Set([...document.querySelectorAll('[data-e2e]')].map((e) => e.getAttribute('data-e2e')).filter((x) => /message|chat|send|conversation/i.test(x)))].slice(0, 30),
  };
};

/** /messages 收件箱页探测 */
const INBOX_PROBE = () => {
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 2 && r.height > 2; };
  return {
    url: location.href,
    isInbox: /\/messages/.test(location.href),
    hasEditor: !!document.querySelector('[contenteditable="true"], textarea'),
    convs: [...document.querySelectorAll('[data-e2e*="conversation" i], a[href*="/messages/"]')].filter(vis).length,
    bodyHead: norm(document.body?.innerText || '').slice(0, 500),
    e2eAll: [...new Set([...document.querySelectorAll('[data-e2e]')].map((e) => e.getAttribute('data-e2e')))].slice(0, 60),
  };
};

/* ───────────────────────── 驱动 ───────────────────────── */

class Fail extends Error {
  constructor(code, msg) { super(msg); this.code = code; }
}

async function gotoRetry(page, url, tag = '', tries = 3) {
  let last = null;
  for (let i = 0; i < tries; i++) {
    try {
      await page.goto(url, { waitUntil: i === 0 ? 'domcontentloaded' : 'commit' });
      return;
    } catch (e) {
      const msg = String(e?.message || e);
      if (/interrupted by another navigation|NS_BINDING_ABORTED|navigation aborted/i.test(msg)) return;
      last = e;
      const transient = /ECONNRESET|ECONNREFUSED|socket hang up|ETIMEDOUT|EPIPE|NS_ERROR_ABORT|ERR_ABORTED|NS_ERROR_NET/i.test(msg);
      if (!transient) break;
      console.log(`     ⚠️ ${tag} 第 ${i + 1}/${tries} 次失败：${msg.slice(0, 90)}（重试）`);
      await sleep(2500);
    }
  }
  throw new Fail(2, `${tag} 打不开：${last ? last.message : '未知'}`);
}

async function main() {
  if (!PROBE && (!TO || !TEXT)) {
    console.log('用法：node scripts/tk-dm-send.mjs --env TK01 --to \'@user\' --probe');
    console.log('      node scripts/tk-dm-send.mjs --env TK01 --to \'@user\' --text "..." --dry-run');
    process.exitCode = 1;
    return;
  }
  if (!TO) { console.log('缺少 --to'); process.exitCode = 1; return; }

  const out = {
    env: ENV, to: TO, at: new Date().toISOString(), probe: PROBE, dryRun: DRY,
    profile: null, messageClick: null, composer: null, inbox: null, errors: [],
  };
  const log = (m) => console.log(`     ${m}`);
  let opened = null;
  let code = 0;

  try {
    console.log('');
    console.log('  ═══ TikTok DM 探针 ═══');
    console.log(`  环境: ${ENV}   目标: ${TO}   模式: ${PROBE ? 'probe（只探测）' : DRY ? 'dry-run（填充不发送）' : '真发送'}`);
    console.log('');

    opened = await openFoxPage(ENV, API);
    const page = opened.page;

    // ── 1. profile 页 ──
    await gotoRetry(page, PROFILE_URL, 'profile');
    // 等渲染完：TikTok 侧栏和内容区先后到，只读一次会拿到半渲染状态（踩过：40 个帖子按钮但没侧栏）
    let p = null;
    for (let i = 0; i < 14; i++) {
      await sleep(rnd(1100, 1600));
      p = await page.evaluate(PROFILE_PROBE).catch((e) => ({ __err: String(e?.message || e) }));
      if (!p || p.__err) continue;
      if (p.notFound || p.hasMessageButton) break;
      if (p.hasPosts && p.hasNavMessages) break;
    }
    out.profile = p;
    if (!p) throw new Fail(2, '页面读取为空');
    if (p.__err) throw new Fail(2, `页面读取为空：${p.__err}`);

    log(`URL: ${p.url}`);
    log(`登录: ${p.loggedIn ? '✅' : '❌'}   关注按钮: ${p.follow ? p.follow.text : '—'}   Message 入口: ${p.hasMessage ? '✅' : '❌'}（message-button ${p.hasMessageButton ? '存在' : '不存在 → 该号对这人没有私信权限'}）`);
    if (!p.loggedIn) throw new Fail(1, `登录态失效（${p.url}）`);
    if (p.captcha) throw new Fail(1, `被人机验证拦住（${p.url}）`);

    if (p.buttons.length) {
      log(`可见按钮 ${p.buttons.length} 个：${p.buttons.map((b) => `${b.tag}${b.e2e ? `[${b.e2e}]` : ''}="${b.text.slice(0, 14)}"`).join(' · ')}`);
    }
    if (p.messageCandidates?.length) {
      log(`Message 候选 ${p.messageCandidates.length} 个，取最小：${p.messageBtn.tag} e2e=${p.messageBtn.e2e || '—'} cls=${p.messageBtn.cls.slice(0, 40)}`);
    }

    // ── 1.5 可选：先关注对方（验证"互关后能否送达"）──
    if (has('--follow') && p.follow && /^follow$/i.test(p.follow.text)) {
      const fr = p.follow.rect;
      log(`先关注对方 (${fr.cx},${fr.cy}) ${fr.w}x${fr.h}`);
      await page.mouse.move(fr.cx, fr.cy).catch(() => {});
      await sleep(rnd(180, 320));
      await page.mouse.click(fr.cx, fr.cy).catch(() => {});
      await sleep(rnd(2400, 3400));
      const after = await page.evaluate(PROFILE_PROBE).catch(() => null);
      log(`关注后按钮：${after?.follow?.text || '—'}`);
      if (after?.follow) p.follow = after.follow;
    }

    // ── 2. 点 Message → 看 composer ──
    if (p.hasMessage && p.messageBtn?.rect?.inView) {
      const r = p.messageBtn.rect;
      let c = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        if (attempt > 0) {
          log(`没打开聊天框，重试点击（第 ${attempt + 1} 次）`);
          await sleep(rnd(1600, 2400));
          const again = await page.evaluate(PROFILE_PROBE).catch(() => null);
          const rr = again?.messageBtn?.rect;
          if (!rr?.inView) { log('Message 按钮不在视口，放弃重点'); break; }
          log(`再点 Message (${rr.cx},${rr.cy}) ${rr.w}x${rr.h}`);
          await page.mouse.move(rr.cx, rr.cy).catch(() => {});
          await sleep(rnd(180, 320));
          await page.mouse.click(rr.cx, rr.cy).catch(() => {});
        } else {
          log(`点击 Message (${r.cx},${r.cy}) ${r.w}x${r.h}`);
          await page.mouse.move(r.cx, r.cy).catch(() => {});
          await sleep(rnd(180, 320));
          await page.mouse.click(r.cx, r.cy).catch(() => {});
        }
        await sleep(attempt === 0 ? 4200 : 3200);
        c = await page.evaluate(COMPOSER_PROBE).catch((e) => ({ __err: String(e?.message || e) }));
        if (c && !c.__err && c.panel && c.inputs.length) break;
        log(`第 ${attempt + 1} 次点击后：panel=${c?.panel ? '✅' : '❌'} 输入框=${c?.inputs?.length ?? '?'} URL=${c?.url || '?'}`);
      }
      out.composer = c;
      if (c.__err) log(`⚠️ 点完读页面失败：${c.__err}`);
      else {
        log(`点完 URL: ${c.url}`);
        log(`聊天面板: ${c.panel ? '✅' : '❌'}   输入框 ${c.inputs.length} 个   发送按钮 ${c.sendButtons.length} 个`);
        if (c.inputs.length) log(`输入框：${c.inputs.map((i) => `${i.tag}${i.e2e ? `[${i.e2e}]` : ''}(${i.placeholder || '无占位'})`).join(' · ')}`);
        if (c.e2eMsg.length) log(`message 相关 data-e2e：${c.e2eMsg.join(', ')}`);
        if (!c.panel) log(`页面开头：${c.bodyHead.slice(0, 160)}`);
      }
    } else if (!p.hasMessage) {
      log('⚠️ profile 页没有 Message 入口 —— 可能是对方设了「谁可以发私信」，或桌面端根本没这个按钮');
    } else {
      log(`⚠️ Message 按钮不在视口内（${JSON.stringify(p.messageBtn.rect)}），不点`);
    }

    // ── 3. 可选：直接开 /messages 收件箱 ──
    if (OPEN_MESSAGES) {
      log('打开 /messages 收件箱…');
      await gotoRetry(page, 'https://www.tiktok.com/messages', 'inbox');
      await sleep(rnd(3500, 5000));
      const ib = await page.evaluate(INBOX_PROBE).catch((e) => ({ __err: String(e?.message || e) }));
      out.inbox = ib;
      if (ib.__err) log(`⚠️ 收件箱读取失败：${ib.__err}`);
      else log(`收件箱: ${ib.isInbox ? '✅' : '❌'} URL=${ib.url}  编辑器=${ib.hasEditor ? '有' : '无'}  会话=${ib.convs}`);
    }

    // ── 4. dry-run：填充但不发送（PROBE 不填）──
    if (!PROBE && DRY && TEXT) {
      const c = out.composer;
      const input = c?.inputs?.find((i) => i.ce || i.tag === 'textarea');
      if (input) {
        log(`填入文案 ${TEXT.length} 字（不点发送）`);
        await page.mouse.click(input.rect.cx, input.rect.cy).catch(() => {});
        await sleep(400);
        await page.keyboard.insertText(TEXT).catch(async () => {
          await page.evaluate((t) => {
            const el = document.activeElement;
            if (el && (el.isContentEditable || el.tagName === 'TEXTAREA')) el.textContent = el.value = t;
          }, TEXT);
        });
        await sleep(800);
        const back = await page.evaluate(() => {
          const el = document.querySelector('[contenteditable="true"], textarea');
          return el ? (el.isContentEditable ? el.innerText : el.value) : '';
        }).catch(() => '');
        log(`回读：${String(back).slice(0, 80)}  ${norm(back) === norm(TEXT) ? '✅ 一致' : '⚠️ 不一致'}`);
      } else {
        log('⚠️ 没找到输入框，dry-run 跳过');
      }
    }

    // ── 5. 真发送（不带 --dry-run / --probe 时）──
    if (!PROBE && !DRY && TEXT) {
      const c = out.composer;
      const input = c?.inputs?.find((i) => i.ce || i.tag === 'textarea');
      if (!input) throw new Fail(3, '没找到聊天输入框，无法发送');
      log(`点输入框 (${input.rect.cx},${input.rect.cy}) 后插入 ${TEXT.length} 字`);
      await page.mouse.click(input.rect.cx, input.rect.cy).catch(() => {});
      await sleep(450);
      await page.keyboard.insertText(TEXT).catch(async () => {
        await page.evaluate((t) => {
          const el = document.activeElement;
          if (el && el.isContentEditable) el.textContent = t;
          else if (el && el.tagName === 'TEXTAREA') el.value = t;
        }, TEXT);
      });
      await sleep(900);
      const back = await page.evaluate(() => {
        const el = document.querySelector('[contenteditable="true"], textarea');
        return el ? (el.isContentEditable ? el.innerText : el.value) : '';
      }).catch(() => '');
      log(`回读：${String(back).slice(0, 70)}`);
      if (norm(back) !== norm(TEXT)) throw new Fail(3, `回读不一致（期望「${TEXT.slice(0, 40)}」实际「${String(back).slice(0, 40)}」），不敢点发送`);

      const btn = await page.evaluate(() => {
        const box = document.querySelector('[data-e2e="dm-new-chat-bottom"]') || document.body;
        const cands = [...box.querySelectorAll('[data-e2e*="send" i], button, [role="button"]')]
          .filter((el) => {
            const r = el.getBoundingClientRect();
            const cs = getComputedStyle(el);
            return r.width > 8 && r.height > 8 && cs.visibility !== 'hidden' && cs.display !== 'none';
          });
        // 发送按钮：优先 e2e 带 send，其次 bottom 区最后一个（最右）
        const hit = cands.find((el) => /send/i.test(el.getAttribute('data-e2e') || ''))
          || cands.sort((a, b) => b.getBoundingClientRect().x - a.getBoundingClientRect().x)[0];
        if (!hit) return null;
        const r = hit.getBoundingClientRect();
        return { cx: Math.round(r.x + r.width / 2), cy: Math.round(r.y + r.height / 2), w: Math.round(r.width), h: Math.round(r.height), e2e: hit.getAttribute('data-e2e') || '', text: String(hit.innerText || '').trim().slice(0, 20) };
      }).catch(() => null);
      if (!btn) throw new Fail(3, '找不到发送按钮');
      log(`点发送 (${btn.cx},${btn.cy}) ${btn.w}x${btn.h} e2e=${btn.e2e || '—'} text=${btn.text || '空'}`);
      await page.mouse.click(btn.cx, btn.cy).catch(() => {});
      await sleep(2500);

      const sent = await page.evaluate((t) => {
        const list = document.querySelector('[data-e2e="dm-new-message-list"]') || document.body;
        const txt = String(list.innerText || '');
        const all = String(document.body.innerText || '');
        const box = document.querySelector('[contenteditable="true"], textarea');
        const residual = box ? String(box.isContentEditable ? box.innerText : box.value).trim() : '';
        return {
          inList: txt.includes(t),
          blocked: /may be in violation|has not been sent|not been sent to protect/i.test(all),
          blockText: (all.match(/This message[^.]*\.[^.]*\./) || [''])[0].slice(0, 220),
          listHead: txt.replace(/\s+/g, ' ').slice(-200),
          inputEmpty: !residual,
        };
      }, TEXT).catch(() => null);
      out.sent = sent;
      if (has('--shot')) {
        const sf = path.join(ROOT, 'output', 'dm', `${ENV}-send-${Date.now()}.png`);
        fs.mkdirSync(path.dirname(sf), { recursive: true });
        await page.screenshot({ path: sf }).catch(() => {});
        out.shot = sf;
        log(`📸 ${sf}`);
      }
      if (sent?.blocked) log(`🚫 被判违规拦截、未送达：${sent.blockText}`);
      else if (sent?.inList) log(`✅ 消息已出现在对话列表（输入框${sent.inputEmpty ? '已清空' : '仍有残留'}）`);
      else log(`⚠️ 点了发送但对话列表里没看到这条（列表尾部：${sent?.listHead || '读不到'}）`);
    }

    // 落盘
    fs.mkdirSync(OUT_DIR, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const f = path.join(OUT_DIR, `${ENV}-${TO.replace(/[^\w@.-]/g, '')}-${stamp}.json`);
    fs.writeFileSync(f, JSON.stringify(out, null, 2));
    log(`📄 探针结果 → ${f}`);
  } catch (e) {
    code = e instanceof Fail ? e.code : 2;
    out.errors.push(String(e?.message || e));
    console.log(`❌ ${ENV} → ${TO}：${e?.message || e}`);
    try {
      fs.mkdirSync(OUT_DIR, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      fs.writeFileSync(path.join(OUT_DIR, `ERR-${ENV}-${stamp}.json`), JSON.stringify(out, null, 2));
    } catch { /* ignore */ }
  } finally {
    if (opened) {
      try { await closeFoxPage(ENV, API); console.log(`     🧹 已关闭 ${ENV}`); }
      catch (e) { console.log(`     关闭环境失败: ${e.message}`); }
    }
  }
  process.exitCode = code;
}

main().catch((e) => {
  console.error(`❌ 顶层异常: ${e && e.stack ? e.stack : e}`);
  process.exitCode = 2;
});
