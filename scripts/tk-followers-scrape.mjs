/**
 * TikTok 粉丝列表采集（桌面网页版「粉丝弹层」）
 *
 * 用法：
 *   node scripts/tk-followers-scrape.mjs --env TK01 --target @tiktok --limit 500
 *   node scripts/tk-followers-scrape.mjs --env TK01,TK02 --target @duolingo
 *   node scripts/tk-followers-scrape.mjs --all --target @tiktok --limit 500
 *   node scripts/tk-followers-scrape.mjs --env TK01 --target @tiktok --dry-run
 *
 * 产出：<DATA_DIR>/data/followers/<ENV>.json
 *   { env, target, collectedAt, count, endedBy, list:[{username,nickname,avatarUrl,
 *     followers,isFollowing,isFollowedBy,bio,verified,profileUrl}] }
 *
 * ⚠️ 2026-11-21 探针实测（TK01 已登录，@tiktok 97M 粉丝）：
 *   - `https://www.tiktok.com/@user/followers` **直连会被跳回 /foryou**，桌面端不接受该路由；
 *   - 唯一入口是主页点「粉丝数」：`strong[data-e2e="followers-count"]`（title="Followers"）；
 *   - 弹层 `[data-e2e="follow-info-popup"]` 里三个 tab（Following / Followers / Suggested），
 *     默认选中的就是 Followers（文本深色、Following 是半透明灰）；tab 精确选择器：
 *     `[data-e2e="follow-info-popup"] .DivTabItem` → 内层 div 文本 == "Followers"；
 *   - 列表容器 `div.DivUserListContainer`（每行 80px，一次给 30 条 = sh 2400）；
 *   - **一次只给 30 条，滚到底也不加载更多**（真滚轮 8 次 × 3 秒，sh 恒 2400、DOM 行数恒 30、
 *     无 "No more" 文案）。脚本仍然做滚动循环，平台哪天恢复分页就能自动多抓；
 *   - 行内**没有粉丝数、没有 bio**（弹层只给头像 / 昵称 / @用户名 / Follow 按钮），
 *     所以这两项固定为 null / ''，不要编。
 *
 * 退出码（沿用项目规矩）：
 *   0 成功；1 登录态失效；2 网络问题；3 粉丝页选择器可能已失效（页面结构变了）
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
const CFG_FILE = path.join(APP_DATA, 'config', 'user.json');
const STATE_FILE = path.join(APP_DATA, 'data', 'env-accounts.json');
const OUT_DIR = path.join(APP_DATA, 'data', 'followers');

const argv = process.argv.slice(2);
const has = (k) => argv.includes(k);
const val = (k, d = '') => {
  const i = argv.indexOf(k);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};

const DRY = has('--dry-run');
const ALL = has('--all');
/**
 * ⚠️ PowerShell 会把裸 `@tiktok` 当成 splat 运算符吃掉（数组/变量展开），
 * 于是 argv 里 `--target` 的下一个值变成 `--limit`。真机上就这样踩过一次。
 * 这里既防呆也提示用引号：--target '@tiktok'
 */
const rawTarget = val('--target', '@tiktok');
const TARGET = (() => {
  if (!rawTarget || rawTarget.startsWith('--')) {
    console.log(`  ⚠️ --target 被 shell 吃掉了（PowerShell 把 @xxx 当 splat），改用默认 @tiktok；请写成 --target '@xxx'`);
    return '@tiktok';
  }
  return rawTarget.replace(/^@?/, '@');
})();
const LIMIT = Math.max(1, Number(val('--limit', '500')) || 500);
const GAP_MS = Math.max(0, Number(val('--gap', '5000')) || 5000);
const PROFILE_URL = `https://www.tiktok.com/${TARGET}`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rnd = (a, b) => a + Math.round(Math.random() * (b - a));
const readJson = (f, d = {}) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };

/* ───────────────────────── 页面内函数（自包含） ───────────────────────── */

/** 主页状态：登录墙？粉丝数入口在哪？弹层是否已开？ */
const PAGE_INFO = () => {
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const body = norm(document.body?.innerText || '');
  const fc = document.querySelector('[data-e2e="followers-count"]');
  const popup = [...document.querySelectorAll('[data-e2e="follow-info-popup"]')]
    .find((el) => el.getBoundingClientRect().height > 200) || null;
  let rect = null;
  if (fc) {
    const r = fc.getBoundingClientRect();
    rect = { cx: Math.round(r.x + r.width / 2), cy: Math.round(r.y + r.height / 2), w: Math.round(r.width), h: Math.round(r.height), inView: r.x >= 0 && r.y >= 0 && r.right <= innerWidth + 2 && r.bottom <= innerHeight + 2 };
  }
  return {
    url: location.href,
    title: document.title,
    blocked: {
      loginWall: /log in to (continue|tiktok)|sign up to (continue|watch)|登录后|登入后/i.test(body),
      hasLoginBtn: [...document.querySelectorAll('button,a')].some((el) => /^(log in|登录|sign up|注册)$/i.test(norm(el.innerText))),
      captcha: /captcha|verify you are human|security check|验证码/i.test(body.toLowerCase()),
    },
    hasCount: !!fc,
    countText: fc ? norm(fc.innerText) : '',
    rect,
    hasPopup: !!popup,
    e2eSample: [...new Set([...document.querySelectorAll('[data-e2e]')].map((e) => e.getAttribute('data-e2e')))].slice(0, 40),
  };
};

/** 弹层内的行 + 滚动容器 + 到底迹象 */
const POPUP_STATE = () => {
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const isUserHref = (h) => /^\/@[A-Za-z0-9._]{1,40}\/?(\?.*)?$/.test(String(h || ''));
  const popup = [...document.querySelectorAll('[data-e2e="follow-info-popup"]')]
    .find((el) => el.getBoundingClientRect().height > 200)
    || [...document.querySelectorAll('[role="dialog"]')]
      .sort((a, b) => b.querySelectorAll('a[href^="/@"]').length - a.querySelectorAll('a[href^="/@"]').length)[0];
  if (!popup) return { ok: false, reason: '弹层不在' };

  const rowEls = [...popup.querySelectorAll('a[href^="/@"]')].filter((a) => isUserHref(a.getAttribute('href')));
  const list = [];
  for (const a of rowEls) {
    const username = a.getAttribute('href').replace(/^\/@/, '').split('?')[0].replace(/\/$/, '');
    if (!username) continue;
    const row = a.closest('li') || a.parentElement;
    const img = a.querySelector('img') || row?.querySelector('img');
    // 昵称：a 内叶子节点里第一个不是 @用户名 的短文本（弹层里昵称与 @handle 是两个节点）
    const leaves = [...a.querySelectorAll('*')]
      .filter((el) => el.children.length === 0)
      .map((el) => norm(el.textContent))
      .filter((t) => t && t.length <= 60);
    const nickname = leaves.find((t) => t !== username && t !== `@${username}` && !/^Follow(ing)?$|^Friends$/.test(t)) || '';
    const btn = row?.querySelector('[data-e2e="follow-button"]');
    const btnText = btn ? norm(btn.innerText) : '';
    const verified = !!row?.querySelector('svg[aria-label*="erified" i],span[title*="erified" i],[data-e2e*="verified" i]');
    const followedBy = /follows you|互相关注|关注了你/i.test(row?.innerText || '');
    list.push({
      username,
      nickname,
      avatarUrl: img ? String(img.currentSrc || img.src || '') : '',
      followers: null,          // 弹层不显示粉丝数（探针实测）
      isFollowing: /^(following|friends|已关注|互关)$/i.test(btnText),
      followBtnText: btnText,
      isFollowedBy: followedBy,
      bio: '',                  // 弹层不显示 bio（探针实测）
      verified,
      profileUrl: `https://www.tiktok.com/@${username}`,
    });
  }

  const scrollers = [...popup.querySelectorAll('div')].filter((d) => {
    const cs = getComputedStyle(d);
    return /(auto|scroll)/.test(cs.overflowY) && d.scrollHeight > d.clientHeight + 40;
  }).sort((a, b) => (b.scrollHeight - b.clientHeight) - (a.scrollHeight - a.clientHeight));
  const sc = scrollers[0] || null;
  let scroller = null;
  if (sc) {
    const r = sc.getBoundingClientRect();
    scroller = {
      cx: Math.round(r.x + r.width / 2), cy: Math.round(r.y + r.height / 2),
      w: Math.round(r.width), h: Math.round(r.height),
      scrollTop: Math.round(sc.scrollTop), sh: sc.scrollHeight, ch: sc.clientHeight,
      cls: String(sc.className || '').slice(0, 70),
    };
  }
  const bt = norm(popup.innerText);
  return {
    ok: true,
    count: list.length,
    uniq: [...new Set(list.map((x) => x.username))].length,
    list,
    scroller,
    atBottom: sc ? sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 8 : false,
    endText: /(no more|you'?ve reached the end|that'?s all|没有更多|到底了|全部加载)/i.test(bt),
    tabActive: (() => {
      const items = [...popup.querySelectorAll('[class*="DivTabItem"]')];
      const hit = items.map((el) => ({
        text: norm(el.innerText),
        color: getComputedStyle(el).color,
        selected: /^(?!.*rgba\(.*0\.5\))/.test(getComputedStyle(el).color),
      })).find((x) => /followers/i.test(x.text));
      return hit || null;
    })(),
  };
};

/** 滚一次弹层列表（JS 兜底路径） */
const SCROLL_POPUP = () => {
  const popup = [...document.querySelectorAll('[data-e2e="follow-info-popup"]')]
    .find((el) => el.getBoundingClientRect().height > 200);
  if (!popup) return { ok: false, reason: '弹层不在' };
  const sc = [...popup.querySelectorAll('div')].filter((d) => {
    const cs = getComputedStyle(d);
    return /(auto|scroll)/.test(cs.overflowY) && d.scrollHeight > d.clientHeight + 40;
  }).sort((a, b) => (b.scrollHeight - b.clientHeight) - (a.scrollHeight - a.clientHeight))[0];
  if (!sc) return { ok: false, reason: '没有可滚容器' };
  const before = sc.scrollTop;
  sc.scrollTop = sc.scrollTop + Math.round(sc.clientHeight * 0.9);
  sc.dispatchEvent(new Event('scroll', { bubbles: true }));
  return { ok: true, before: Math.round(before), after: Math.round(sc.scrollTop), sh: sc.scrollHeight, ch: sc.clientHeight };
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

/** 真滚轮（FoxProfile pw 链的 mouse.wheel）；失败返回 false 由调用方走 JS 兜底 */
async function wheel(page, scroller) {
  if (!scroller) return false;
  try {
    await page.mouse.move(scroller.cx, scroller.cy);
    await page._client.chain([{ m: 'mouse' }, { m: 'wheel', a: [0, rnd(420, 560)] }]);
    return true;
  } catch {
    return false;
  }
}

/** 打开粉丝弹层（主页 → 点 followers-count），失败抛 Fail */
async function openPopup(page, log) {
  const info = await page.evaluate(PAGE_INFO).catch(() => null);
  if (!info) throw new Fail(2, '页面读取为空（evaluate 没返回结果，可能还在跳转）');
  log(`主页: ${info.url}  粉丝数=${info.countText || '—'}`);
  if (!info.hasCount) {
    if (info.blocked.loginWall || info.blocked.hasLoginBtn || /\/login/.test(info.url)) {
      throw new Fail(1, `登录态失效（页面要求登录：${info.url}）`);
    }
    if (info.blocked.captcha) throw new Fail(1, `被人机验证拦住了（${info.url}）`);
    throw new Fail(3, `粉丝页选择器可能已失效，当前 URL: ${info.url}（找不到 [data-e2e="followers-count"]）`);
  }
  if (info.hasPopup) return info;

  for (let attempt = 0; attempt < 2; attempt++) {
    const r = info.rect;
    if (!r || !r.inView) throw new Fail(3, `粉丝数入口不在视口内（${JSON.stringify(r)}），当前 URL: ${info.url}`);
    log(`点粉丝数入口 (${r.cx},${r.cy}) ${r.w}x${r.h}`);
    await page.mouse.move(r.cx, r.cy).catch(() => {});
    await sleep(rnd(150, 260));
    await page.mouse.click(r.cx, r.cy).catch(() => {});
    await sleep(3500);
    const st = await page.evaluate(POPUP_STATE).catch(() => null);
    if (st?.ok && st.count > 0) return info;
    log(`弹层没出来（第 ${attempt + 1} 次），${attempt === 0 ? '重试一次' : '放弃'}`);
  }
  const now = await page.evaluate(PAGE_INFO).catch(() => null);
  throw new Fail(3, `点粉丝数没弹出列表，粉丝页选择器可能已失效，当前 URL: ${now?.url || '?'}`);
}

/** 采集单个环境 */
async function collectOne(env, log) {
  const result = { env, target: TARGET, collectedAt: new Date().toISOString(), count: 0, endedBy: '', list: [] };
  const map = new Map();
  const notes = [];
  let code = 0;

  let opened = null;
  try {
    opened = await openFoxPage(env, API);   // 不传 minimize：要点粉丝数、要真滚轮
    const page = opened.page;

    await gotoRetry(page, PROFILE_URL, '主页');
    await sleep(rnd(4500, 6000));
    await openPopup(page, log);

    const LIMIT_HERE = DRY ? Math.min(10, LIMIT) : LIMIT;
    let idle = 0;
    for (let round = 0; round < 200; round++) {
      const st = await page.evaluate(POPUP_STATE).catch(() => null);
      if (!st?.ok) {
        // 弹层被关掉（误点/手势）→ 重开一次，再失败就是选择器问题
        log('弹层不在了，重开一次');
        await openPopup(page, log);
        continue;
      }
      let added = 0;
      for (const r of st.list) {
        if (!r.username || map.has(r.username)) continue;
        map.set(r.username, r);
        added += 1;
      }
      if (st.tabActive) notes.push(`tab=${st.tabActive.text}`);
      log(`第 ${round + 1} 轮：DOM ${st.count} 条，新增 ${added}，累计 ${map.size}，scrollTop=${st.scroller?.scrollTop ?? '-'}/${st.scroller ? st.scroller.sh - st.scroller.ch : '-'}`);

      if (map.size >= LIMIT_HERE) { result.endedBy = DRY ? 'dry-run-limit' : 'limit-reached'; break; }
      if (st.endText) { result.endedBy = 'end-marker'; break; }
      if (added === 0) idle += 1; else idle = 0;
      if (idle >= 3) { result.endedBy = 'no-new-after-3-scrolls'; break; }

      const usedWheel = await wheel(page, st.scroller);
      if (!usedWheel) {
        const s = await page.evaluate(SCROLL_POPUP).catch(() => null);
        if (!s?.ok) { result.endedBy = 'scroll-unavailable'; break; }
      }
      await sleep(rnd(1500, 2500));
    }
    if (!result.endedBy) result.endedBy = 'rounds-exhausted';

    result.list = [...map.values()];
    result.count = result.list.length;
    if (DRY) log(`dry-run：前 ${Math.min(10, result.count)} 条预览\n${JSON.stringify(result.list.slice(0, 10), null, 2)}`);
  } catch (e) {
    code = e instanceof Fail ? e.code : 2;
    result.endedBy = `failed:${code}`;
    result.error = String(e?.message || e);
    if (code === 3) result.url = e.url || '';
  } finally {
    if (opened) {
      try { await closeFoxPage(env, API); log(`🧹 已关闭 ${env}`); }
      catch (e) { log(`关闭环境失败: ${e.message}`); }
    }
  }
  return { result, code };
}

function parseEnvs() {
  const cfg = readJson(CFG_FILE, {});
  const state = readJson(STATE_FILE, {});
  const fromCfg = (cfg.accounts || []).map((a) => String(a.bitEnvId || a.browserEnv || '').toUpperCase()).filter(Boolean);
  const all = [...new Set([...fromCfg, ...Object.keys(state).map((x) => String(x).toUpperCase())])]
    .filter((e) => /^TK\d+$/i.test(e)).sort();
  if (ALL) return all;
  const raw = val('--env', '');
  if (!raw) return [];
  return raw.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
}

async function main() {
  const envs = parseEnvs();
  console.log('');
  console.log('  ═══ TikTok 粉丝列表采集 ═══');
  console.log(`  FoxProfile : ${API}`);
  console.log(`  数据目录   : ${APP_DATA}`);
  console.log(`  目标       : ${TARGET}  上限 ${LIMIT} 条${DRY ? '（dry-run，不写盘）' : ''}`);
  console.log(`  环境       : ${envs.length ? envs.join(', ') : '（没有可跑的环境）'}`);
  console.log('');
  if (!envs.length) {
    console.log('  没有可跑的环境：用 --env TK01 或 --all（--all 读配置里的 TKxx）');
    process.exitCode = 1;
    return;
  }
  if (!DRY) fs.mkdirSync(OUT_DIR, { recursive: true });

  const codes = [];
  for (let i = 0; i < envs.length; i++) {
    const env = envs[i];
    console.log(`  ── ${env} ──`);
    const { result, code } = await collectOne(env, (m) => console.log(`     ${m}`));
    codes.push(code);

    if (code === 0) {
      if (!DRY) {
        const f = path.join(OUT_DIR, `${env}.json`);
        fs.writeFileSync(f, JSON.stringify(result, null, 2));
        console.log(`✅ ${env} 抓回 ${result.count} 条（结束原因：${result.endedBy}）→ ${f}`);
      } else {
        console.log(`✅ ${env} dry-run 抓回 ${result.count} 条（结束原因：${result.endedBy}，未写盘）`);
      }
    } else if (code === 1) {
      console.log(`❌ ${env} 登录态失效：${result.error}`);
    } else if (code === 2) {
      console.log(`❌ ${env} 网络问题：${result.error}`);
    } else if (code === 3) {
      console.log(`❌ ${env} 粉丝页选择器可能已失效，当前 URL: ${PROFILE_URL}`);
      console.log(`   ${result.error}`);
    }
    if (i < envs.length - 1 && GAP_MS > 0) {
      const g = rnd(GAP_MS - 800, GAP_MS + 800);
      console.log(`     ⏳ 号间 gap ${(g / 1000).toFixed(1)} 秒\n`);
      await sleep(g);
    }
  }
  // 退出码：选择器(3) > 登录(1) > 网络(2) > 成功(0)
  process.exitCode = codes.includes(3) ? 3 : codes.includes(1) ? 1 : codes.includes(2) ? 2 : 0;
}

main().catch((e) => {
  console.error(`❌ 顶层异常: ${e && e.stack ? e.stack : e}`);
  process.exitCode = 2;
});
