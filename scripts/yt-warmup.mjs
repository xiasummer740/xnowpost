/**
 * YouTube 自动养号：像人一样刷 Shorts（看、偶尔点赞/订阅），到点自动关浏览器。
 *
 * 2026-11-15 新增（祥哥：「YouTube 养号 做这个」）。责任边界和 `tk-warmup.mjs` /
 * `ins-warmup.mjs` 完全一致，区别只有"刷什么"和"按钮怎么判"：
 *
 *  - **刷 Shorts 播放页**，不用首页信息流：实测（2026-11-15 探针 YT01）
 *    首页点开的普通视频 `paused=true`（自动播放被拦，还得再点一次），
 *    而 Shorts 里按 ↓ 切下一条**自动起播**（`paused=false, currentTime=1.x`）——
 *    和 TikTok 是同一个坑，走 Shorts 最省事也最像真人刷手机。
 *  - 动作只做三个：**看**（必须真播）· **点赞**（`aria-pressed` 读回）· **订阅**（文字变「已订阅」）。
 *    **不评论**（最容易被判 spam，和 TikTok 同一口径）。
 *  - 每个号的动作预算是**硬上限**（`src/warmup.js#planBudgets`，默认 赞 2~4 / 订阅 0~1）。
 *  - 窗口用 **minimize**（缩到任务栏）：park 到屏幕外时 YouTube 的播放器会不起播，
 *    TikTok 那边踩过同样的坑（见 tk-warmup 里的长注释）。
 *
 * 用法：
 *   node scripts\yt-warmup.mjs --only YT01 --minutes 10
 *   node scripts\yt-warmup.mjs --accounts YT01,YT02 --minutes-min 8 --minutes-max 15
 *   node scripts\yt-warmup.mjs --only YT01 --minutes 2 --dry-run        # 只看不点
 *
 * 证据：`<数据目录>/data/warmup/<日期>-<HHMM>-youtube.json`（和 tiktok / instagram 分开）
 */
import fs from 'fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openFoxPage, closeFoxPage } from '../src/collector/foxpw.js';
// 即时采集：关窗前顺手把这个号的数据抓一次（不开窗、不清窗，2026-12-10）
import { collectAndLog } from '../src/collector/quick.js';
import { dataPath, resolveDataDir, warnIfDataDirUnset } from '../src/paths.js';
import {
  WARMUP_DEFAULTS, planWatchSeconds, planBudgets, shouldAct, judgeWarmupRun, summarizeWarmup, planAccountMinutes,
} from '../src/warmup.js';
import { shortIdFromUrl, ytActionRegistered, judgePlaying, buildSearchUrl, nextSearchIndex } from '../src/warmup-youtube.js';
// 环境抖动（FoxProfile 没起 / 浏览器还在启动）重跑一次 —— 2026-11-15 审计 P1-5
import { withOneRetry } from '../src/warmup-retry.js';
// 互斥闸门：定时那轮在跑时别从命令行再起一个（会关掉它正在用的浏览器）
import { checkScheduledRound } from '../src/warmup-guard.js';
// 养号期间别让后台模式看门狗挪窗口（挪走后 /page/* 偶发超时，2026-11-15）

const BASE = process.env.FOXPROFILE_API || 'http://127.0.0.1:8000/api/v1';
const argv = process.argv.slice(2);
const has = (k) => argv.includes(k);
const val = (k, d = '') => {
  const i = argv.indexOf(k);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d;
};
const num = (k, d) => {
  const v = Number(val(k, ''));
  return Number.isFinite(v) && v > 0 ? v : d;
};
/** 预算类参数必须能接受 0（"这次一个赞都别点"） */
const num0 = (k, d) => {
  const raw = val(k, '');
  if (raw === '') return d;
  const v = Number(raw);
  return Number.isFinite(v) && v >= 0 ? v : d;
};

const DRY = has('--dry-run') || has('--no-actions');
/**
 * 窗口模式：默认 minimize（缩到任务栏，不挡祥哥操作）。
 * `--visible` 或 `XNOWPOST_WARMUP_VISIBLE=1` 时开成可见窗口 —— 只在"要人盯着看/截图验收"时用。
 */
const VISIBLE = has('--visible') || process.env.XNOWPOST_WARMUP_VISIBLE === '1';
/** 可选：每看一条存一张截图（验收用；`--shots output/_diag/yt-warmup`） */
const SHOTS = val('--shots', '');
/**
 * 可选：走「搜索关键词 → 看普通视频」这条路径（2026-11-15 审计 P2-12）。
 * 不传就还是刷 Shorts（默认）。例：`--search "tiktok growth"`。
 */
const SEARCH = String(val('--search', '') || '').trim();
const MINUTES_FIXED = num('--minutes', 0);
const MIN_MIN = num('--minutes-min', 0);
const MAX_MIN = num('--minutes-max', 0);
const MINUTES_RANGE = (() => {
  if (MIN_MIN > 0 || MAX_MIN > 0) {
    const lo = MIN_MIN > 0 ? MIN_MIN : (MAX_MIN > 0 ? MAX_MIN : WARMUP_DEFAULTS.minutesPerAccount);
    const hi = MAX_MIN > 0 ? MAX_MIN : lo;
    return [Math.min(lo, hi), Math.max(lo, hi)];
  }
  if (MINUTES_FIXED > 0) return [MINUTES_FIXED, MINUTES_FIXED];
  return [WARMUP_DEFAULTS.minutesPerAccount, WARMUP_DEFAULTS.minutesPerAccount];
})();
const ONLY = (val('--only') || '').toUpperCase();
const ACCOUNTS = (val('--accounts') || '').split(',').map((s) => s.trim()).filter(Boolean);
const MAX_VIDEOS = num('--videos', WARMUP_DEFAULTS.videosMax);
// 两个号之间歇多久（秒）；老板 2026-12-10 要求可调
const ACCOUNT_GAP = (() => {
  const lo = num('--gap-min', 0) || WARMUP_DEFAULTS.accountGapSec[0];
  const hi = num('--gap-max', 0) || WARMUP_DEFAULTS.accountGapSec[1];
  return [Math.max(0, Math.min(lo, hi)), Math.max(0, Math.max(lo, hi))];
})();
const OUT_DIR = dataPath('data', 'warmup');
const LOG_JSONL = dataPath('data', 'warmup-log.jsonl');

/**
 * 2027-01-01：调度器点了「停止这一轮」= 温和停 —— 当前这个号养完就收手，后面排队的号一个都不再开。
 * 调度器把信号写在 <数据目录>/data/stop-request.json；只认本轮开始之后写的，上次残留的不算。
 */
const RUN_STARTED_MS = Date.now();
function stopRequestedByUser() {
  try {
    const f = dataPath('data', 'stop-request.json');
    if (!fs.existsSync(f)) return false;
    return fs.statSync(f).mtimeMs >= RUN_STARTED_MS - 2000;
  } catch (_) { return false; }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rng = Math.random;
const nowIso = () => new Date().toISOString();
const log = (m) => console.log(`  ${m}`);

/** 读当前视口里那条视频（Shorts 一屏一条） */
const READ_VIDEO = () => {
  const vids = [...document.querySelectorAll('video')].map((v) => {
    const r = v.getBoundingClientRect();
    const cx = r.x + r.width / 2;
    const cy = r.y + r.height / 2;
    return {
      inView: cx > 0 && cx < innerWidth && cy > 0 && cy < innerHeight && r.width > 100,
      paused: v.paused,
      t: Math.round(v.currentTime * 10) / 10,
      dur: Number.isFinite(v.duration) ? Math.round(v.duration) : null,
      muted: v.muted,
      cx: Math.round(cx), cy: Math.round(cy),
      src: String(v.currentSrc || v.src || '').slice(0, 160),
    };
  });
  const v = vids.find((x) => x.inView) || vids[0] || null;
  return {
    video: v,
    count: vids.length,
    url: location.href,
    title: String(document.title || '').slice(0, 120),
    id: (() => {
      const m = String(location.pathname || '').match(/\/shorts\/([\w-]{6,})/);
      if (m) return m[1];
      return new URLSearchParams(location.search).get('v') || '';
    })(),
  };
};

/**
 * 读点赞 / 订阅按钮的位置与状态。
 *
 * 真机事实（2026-11-15 探针 `_probe-yt-shorts-actions.mjs`，Shorts 播放页）：
 *   · 点赞按钮**没有 id**，就一个 `button[aria-pressed]`，
 *     aria 形如「与另外 1,216 人一起顶此视频」—— 所以先按 aria-pressed 找，
 *     再按 aria 里带「顶/like」过滤，别指望 `#like-button`（那是普通 watch 页的写法）。
 *   · 订阅按钮是 `yt-subscribe-button-view-model button`，aria「订阅“@xxx”。」，文字「订阅」。
 */
const READ_ACTIONS = () => {
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const cx = r.x + r.width / 2;
    const cy = r.y + r.height / 2;
    if (!(cx > 0 && cx < innerWidth && cy > 0 && cy < innerHeight && r.width > 8)) return null;
    return { cx: Math.round(cx), cy: Math.round(cy) };
  };
  const snapshot = (el, pos) => ({
    ...pos,
    pressed: el.getAttribute('aria-pressed'),
    label: String(el.getAttribute('aria-label') || '').slice(0, 40),
    text: String(el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 20),
  });

  // 点赞：真机实测（探针 #5）`like-button-view-model button` 最稳；
  // 点之前 aria 是「与另外 1,667 人一起顶此视频」/「赞一下此视频」，点完 aria-pressed=true
  // 且 aria 变成「1,668 人赞过」。
  let like = null;
  for (const sel of ['like-button-view-model button', 'button[aria-pressed]', '#like-button']) {
    for (const el of document.querySelectorAll(sel)) {
      const pos = visible(el);
      if (!pos) continue;
      const label = String(el.getAttribute('aria-label') || '');
      if (sel === 'button[aria-pressed]' && !/顶|赞|喜欢|like/i.test(label)) continue;
      like = snapshot(el, pos);
      break;
    }
    if (like) break;
  }

  // 订阅：「订阅”@xxx“」按钮
  let subscribe = null;
  for (const sel of ['yt-subscribe-button-view-model button', '#subscribe-button', 'ytd-subscribe-button-renderer button', 'button[aria-label^="订阅"]', 'button[aria-label*="Subscribe" i]']) {
    for (const el of document.querySelectorAll(sel)) {
      const pos = visible(el);
      if (!pos) continue;
      subscribe = snapshot(el, pos);
      break;
    }
    if (subscribe) break;
  }

  return { like, subscribe };
};

/** 点一下并读回（点赞看 aria-pressed；订阅看按钮文字） */
async function clickAndVerify(page, kind, before, deadlineMs = 4500) {
  try {
    await page.mouse.move(before.cx, before.cy);
    await sleep(120 + rng() * 260);
    await page.mouse.click(before.cx, before.cy);
  } catch (e) {
    return { ok: false, why: `点击失败: ${e.message}` };
  }
  const t0 = Date.now();
  while (Date.now() - t0 < deadlineMs) {
    await sleep(500);
    const st = await page.evaluate(READ_ACTIONS).catch(() => null);
    const cur = st ? st[kind] : undefined;
    const v = ytActionRegistered(kind, before, cur || null);
    if (v.ok) return v;
  }
  return { ok: false, why: '没读到状态变化' };
}

/** 打开 Shorts 并让它开始播（实测：进入时 paused=true，需要真鼠标点一下） */
async function openShorts(page) {
  // 首页拿一个 shorts 链接；拿不到就直接开 /shorts（YouTube 会自动跳到一条）
  await page.goto('https://www.youtube.com/?hl=zh-CN', { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch((e) => {
    const m = String(e.message || '');
    if (!/interrupted|NS_BINDING_ABORTED|NS_ERROR_ABORT/i.test(m)) throw e;
  });
  await page.waitForTimeout(7000);
  // 同意/引导弹窗（新环境可能遇到）：点"接受全部"再继续
  const consent = await page.evaluate(() => {
    const btn = [...document.querySelectorAll('button')]
      .find((b) => /^(接受全部|全部接受|Accept all|I agree|同意)$/i.test(String(b.innerText || '').trim()));
    if (!btn) return false;
    btn.click();
    return true;
  }).catch(() => false);
  if (consent) {
    log('🍪 处理了 YouTube 的 Cookie/条款弹窗');
    await page.waitForTimeout(2500);
  }

  const href = await page.evaluate(() => {
    const a = [...document.querySelectorAll('a[href*="/shorts/"]')].find((x) => /\/shorts\/[\w-]{6,}/.test(x.getAttribute('href') || ''));
    return a ? String(a.getAttribute('href')) : '';
  }).catch(() => '');
  const target = href ? `https://www.youtube.com${href}` : 'https://www.youtube.com/shorts';
  await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => {});
  await page.waitForTimeout(7000);
  return !!href;
}

/** 当前这条是不是广告（Shorts 首条经常是赞助广告，播放器和普通 Short 不是一个东西） */
const IS_AD = () => {
  for (const sel of ['.ad-showing', 'ytd-ad-slot-renderer', '.ytp-ad-player-overlay', '.ytp-ad-module', '#player-ads']) {
    const el = document.querySelector(sel);
    if (!el) continue;
    if (sel === '.ad-showing') return true;
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) return true;
  }
  return false;
};

/**
 * 确保视频真的在播。
 *
 * 2026-11-15 真机实测：Shorts 第一条经常停在 `paused=true / t=0`（自动播放被拦，偶尔还是广告），
 * 而**只点视频本体有一半概率不起播**。所以按"真人会用的三种方式"依次尝试，每次试完都读回：
 *   ① 点视频本体 ② 点大播放按钮（`button[aria-label="播放"]`）③ 键盘 `k`（YouTube 播放/暂停快捷键）
 */
async function ensurePlaying(page) {
  const read = async () => {
    const s = await page.evaluate(READ_VIDEO).catch(() => null);
    return s && s.video ? s.video : null;
  };
  let v = await read();
  if (judgePlaying(v).playing) return v;

  // ① 点视频本体
  if (v) {
    await page.mouse.click(v.cx, v.cy).catch(() => {});
    await page.waitForTimeout(1400);
    v = await read();
    if (judgePlaying(v).playing) return v;
  }

  // ② 点大播放按钮
  const playBtn = await page.evaluate(() => {
    const el = document.querySelector('button[aria-label="播放"], .ytp-play-button, button[aria-label="Play"]');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { cx: Math.round(r.x + r.width / 2), cy: Math.round(r.y + r.height / 2) };
  }).catch(() => null);
  if (playBtn) {
    await page.mouse.click(playBtn.cx, playBtn.cy).catch(() => {});
    await page.waitForTimeout(1400);
    v = await read();
    if (judgePlaying(v).playing) return v;
  }

  // ③ 键盘 k（YouTube 全局播放/暂停）
  await page.keyboard.press('k').catch(() => {});
  await page.waitForTimeout(1600);
  v = await read();
  return judgePlaying(v).playing ? v : null;
}

/** 看一会儿：每 1.8 秒确认还在播，顺便累计真实观看时长 */
async function watchFor(page, seconds) {
  const t0 = Date.now();
  let watching = 0;
  let last = null;
  while ((Date.now() - t0) / 1000 < seconds) {
    await sleep(1800);
    const s = await page.evaluate(READ_VIDEO).catch(() => null);
    const v = s && s.video;
    if (v && !v.paused && v.t > 0) {
      watching += 1.8;
      last = v;
      // 播完了就像真人一样划走
      if (v.dur && v.t >= v.dur - 0.6) break;
      if (rng() < 0.25) {
        await page.mouse.move(v.cx + (rng() - 0.5) * 80, v.cy + (rng() - 0.5) * 80).catch(() => {});
      }
    } else if (v && v.paused) {
      await page.mouse.click(v.cx, v.cy).catch(() => {});
    }
  }
  return { watchedSec: Math.round(watching), last };
}

/**
 * 下一条 Short：三套输入轮着试
 *   ① 键盘 ↓（实测最稳，Shorts 页支持）② 点右侧向下箭头 ③ 直接滚 Shorts 容器
 * 每试一种都等一会儿再比对 id / src，变了才算换成功。
 */
async function nextShort(page, round) {
  const before = await page.evaluate(READ_VIDEO).catch(() => null);
  const beforeKey = shortIdFromUrl(before?.url || '') || before?.video?.src || '';

  if (round === 0) {
    await page.keyboard.press('ArrowDown').catch(() => {});
  } else if (round === 1) {
    const btn = await page.evaluate(() => {
      const el = document.querySelector('#navigation-button-down button, #navigation-button-down, ytd-reel-player-header-renderer #navigation-button-down');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { cx: Math.round(r.x + r.width / 2), cy: Math.round(r.y + r.height / 2) };
    }).catch(() => null);
    if (btn) await page.mouse.click(btn.cx, btn.cy).catch(() => {});
    else await page.keyboard.press('ArrowDown').catch(() => {});
  } else {
    await page.evaluate(() => {
      try { window.scrollBy({ top: window.innerHeight, behavior: 'instant' }); } catch { /* ignore */ }
      for (const el of document.querySelectorAll('div, ytd-shorts, #shorts-container')) {
        const cs = getComputedStyle(el);
        if (!/(auto|scroll)/.test(cs.overflowY)) continue;
        if (el.scrollHeight <= el.clientHeight + 60) continue;
        el.scrollTop = el.scrollTop + el.clientHeight;
        el.dispatchEvent(new Event('scroll', { bubbles: true }));
      }
    }).catch(() => {});
  }

  await page.waitForTimeout(1600 + Math.round(rng() * 800));
  const after = await page.evaluate(READ_VIDEO).catch(() => null);
  const afterKey = shortIdFromUrl(after?.url || '') || after?.video?.src || '';
  return { moved: !!afterKey && afterKey !== beforeKey, after };
}

/** 翻页：三套轮着来，成功一次就算换过去了 */
async function advance(page) {
  for (let round = 0; round < 3; round++) {
    const r = await nextShort(page, round);
    if (r.moved) return true;
  }
  return false;
}

function resolveEnvList() {
  if (ONLY) return [ONLY];
  if (!ACCOUNTS.length) return [];
  return ACCOUNTS.map((a) => (/^YT\d+$/i.test(a) ? a.toUpperCase() : `YT${String(a).padStart(2, '0')}`));
}

/**
 * 「搜索关键词 → 点进普通视频 → 看一会儿 → 回结果页」（2026-11-15 审计 P2-12）。
 *
 * 和刷 Shorts 是两条路径：Shorts 只证明"这个号在看短视频"，而搜索 + 看普通视频
 * 会留下搜索词、点击、观看时长等更像真人的行为。
 *
 * 复用同一套"真播才记账 / 广告不计数 / 动作读回"的判据，只是换"怎么找到下一条"。
 */
async function warmOneSearch(env, minutes) {
  const budgetMs = minutes * 60 * 1000;
  const clampTo = (n) => (Number.isFinite(n) && n >= 0 ? [n, n] : undefined);
  const budgets = planBudgets(rng, {
    likes: clampTo(num0('--likes', -1)) || undefined,
    favorites: [0, 0],
    follows: clampTo(num0('--follows', -1)) || undefined,
  });
  const caps = { ...budgets };
  const records = [];
  let stuckEvents = 0;
  const startedAt = Date.now();
  log(`🏃 ${env} 开始搜索养号（${minutes} 分钟 · 关键词「${SEARCH}」，预算：赞≤${budgets.likes} 订阅≤${budgets.follows}${DRY ? '｜演练：只看不点' : ''}）`);

  const { page } = VISIBLE
    ? await openFoxPage(env, BASE, { visible: true })
    : await openFoxPage(env, BASE, { minimize: true });
  try {
    const searchUrl = buildSearchUrl(SEARCH);
    await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => {});
    await page.waitForTimeout(8000);
    // 同意弹窗（新环境）
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')]
        .find((b) => /^(接受全部|全部接受|Accept all|I agree|同意)$/i.test(String(b.innerText || '').trim()));
      if (btn) btn.click();
    }).catch(() => {});

    let cursor = -1;
    let videosLeft = MAX_VIDEOS;
    let noPlayStreak = 0;
    while (videosLeft > 0 && Date.now() - startedAt < budgetMs) {
      const results = await page.evaluate(() => {
        /**
         * ⚠️ 2026-11-15 真机踩到的：搜索结果页里 `a[href*="/watch?"]` **不只有结果卡片**，
         * 还有第一条视频自己的「章节/时间点」链接（`?v=<同一个 id>&t=26s`，标题是 "Intro"、"Week 1"…）。
         * 第一版按所有 a 取，于是 3 条"不同结果"其实是同一个视频 → 日志误报「翻页没生效」。
         * 现在只认结果卡片 `ytd-video-renderer` 里的标题链接，并按 video id 去重。
         */
        const out = [];
        const seen = new Set();
        for (const card of document.querySelectorAll('ytd-video-renderer')) {
          const a = card.querySelector('a#video-title, a#video-title-link');
          if (!a) continue;
          const href = String(a.getAttribute('href') || '');
          const mm = href.match(/[?&]v=([\w-]+)/);
          if (!mm) continue;
          const id = mm[1];
          if (seen.has(id)) continue;
          seen.add(id);
          out.push({ href, id, title: String(a.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 60) });
        }
        return out;
      }).catch(() => []);

      if (!results.length) {
        log('⚠️ 搜索结果页没解析到视频链接（可能被拦/页面没加载完），本轮提前结束');
        records.push({ played: false, watchedSec: 0, actions: [], problem: '搜索结果为空' });
        break;
      }
      const step = nextSearchIndex(cursor, results.length);
      cursor = step.index;
      if (step.wrapped) log(`↻ 搜到的 ${results.length} 条都过了一遍，从头再来`);
      const target = results[cursor];
      const href = target.href.startsWith('http') ? target.href : `https://www.youtube.com${target.href}`;
      log(`🔎 第 ${records.length + 1} 条（结果 ${cursor + 1}/${results.length}）：${target.title || href}`);

      await page.goto(href, { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => {});
      await page.waitForTimeout(6000);

      const ad = await page.evaluate(IS_AD).catch(() => false);
      if (ad) {
        log('🎬 这条是广告 —— 不计数，回结果页');
        await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => {});
        await page.waitForTimeout(3000);
        continue;
      }

      const remainingSec = Math.max(0, Math.round((budgetMs - (Date.now() - startedAt)) / 1000));
      const watchSec = planWatchSeconds(rng, WARMUP_DEFAULTS.watchSec, remainingSec);
      if (!watchSec) break;

      const playing = await ensurePlaying(page);
      if (!playing) {
        noPlayStreak++;
        log(`⚠️ 这条没能播放（连续 ${noPlayStreak} 条）`);
        records.push({ played: false, watchedSec: 0, actions: [] });
        videosLeft--;
        if (noPlayStreak >= 6) { log('❌ 连续 6 条放不起来，本轮提前结束'); break; }
      } else {
        noPlayStreak = 0;
        const { watchedSec } = await watchFor(page, watchSec);
        const cur = await page.evaluate(READ_VIDEO).catch(() => null);
        const idNow = shortIdFromUrl(cur?.url || '') || cur?.id || '';
        const actions = [];
        if (!DRY) {
          const st = await page.evaluate(READ_ACTIONS).catch(() => null);
          const videosRemain = Math.max(1, Math.round(remainingSec / 20));
          if (st && st.like && String(st.like.pressed) !== 'true' && shouldAct(rng, budgets.likes, videosRemain)) {
            const r = await clickAndVerify(page, 'like', st.like);
            if (r.ok) { actions.push('like'); budgets.likes--; log(`👍 点赞（${r.why}）`); }
            else log(`⚠️ 点赞没成功：${r.why}`);
          }
          if (st && st.subscribe && shouldAct(rng, budgets.follows, Math.max(videosRemain, 1))) {
            budgets.follows--;
            const r = await clickAndVerify(page, 'subscribe', st.subscribe);
            if (r.ok) { actions.push('follow'); log(`➕ 订阅频道（${r.why}）`); }
            else log(`⚠️ 订阅点了但没确认到变化（${r.why}），按已尝试计`);
          }
        }
        records.push({ played: true, watchedSec, actions, key: idNow, url: cur?.url || '' });
        videosLeft--;
        log(`▶️ 第 ${records.length} 条 ${idNow ? `「${idNow.slice(0, 14)}」` : ''}：看 ${watchedSec} 秒${actions.length ? ' · ' + actions.join('+') : ''}`);
        if (SHOTS && records.length <= 3) {
          try {
            fs.mkdirSync(SHOTS, { recursive: true });
            const f = path.join(SHOTS, `${env}-search-${String(records.length).padStart(2, '0')}.png`);
            await page.screenshot({ path: f });
            log(`📸 ${f}`);
          } catch { /* ignore */ }
        }
      }

      // 回结果页（刷新列表，顺便再多一次导航，像真人来回看）
      await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => {});
      await page.waitForTimeout(2500 + Math.round(rng() * 1500));
    }
  } finally {
    await closeFoxPage(env, BASE);
  }

  // 判定用**开跑前的预算**当上限（budgets 跑到后面会被扣减，不能拿扣完的值当上限）
  const verdict = judgeWarmupRun(records, caps, {
    stuck: stuckEvents,
    planSec: Math.max(0, Number(minutes) || 0) * 60,
  });
  log(`${verdict.ok ? '✅' : '⚠️'} ${summarizeWarmup(verdict, env)}（搜索：${SEARCH}）`);
  if (verdict.problems.length) log(`↳ ${verdict.problems.join('；')}`);
  return {
    env, platform: 'youtube', minutes, dryRun: DRY, mode: 'search', search: SEARCH,
    startedAt: new Date(startedAt).toISOString(),
    ...verdict,
    records,
  };
}

async function warmOne(env, minutes) {
  // 走搜索路径（--search）：找下一条的方式完全不同，单独一个函数
  if (SEARCH) return warmOneSearch(env, minutes);
  const budgetMs = minutes * 60 * 1000;
  const clampTo = (n) => (Number.isFinite(n) && n >= 0 ? [n, n] : undefined);
  const budgets = planBudgets(rng, {
    likes: clampTo(num0('--likes', -1)) || undefined,
    // YouTube 养号不做"收藏"（Shorts 没有收藏按钮），这里固定 0，省得判定里出现永远为 0 的动作
    favorites: [0, 0],
    follows: clampTo(num0('--follows', -1)) || undefined,
  });
  const caps = { ...budgets };
  const records = [];
  let stuckEvents = 0;
  const startedAt = Date.now();
  const leftMin = () => Math.max(0, Math.round((budgetMs - (Date.now() - startedAt)) / 60000));
  log(`🏃 ${env} 开始养号（${minutes} 分钟，预算：赞≤${budgets.likes} 订阅≤${budgets.follows}${DRY ? '｜演练：只看不点' : ''}）`);

  const { page } = VISIBLE
    ? await openFoxPage(env, BASE, { visible: true })
    : await openFoxPage(env, BASE, { minimize: true });
  try {
    await openShorts(page);

    let videosLeft = MAX_VIDEOS;
    let noPlayStreak = 0;
    let stuckStreak = 0;
    let lastId = '';
    let loops = 0;
    /**
     * 提前退场的真原因，必须交给 judgeWarmupRun。
     *
     * 2026-12-29/30 A 机实测：YT01 连续四轮 `6 条 / 真播 0 条 / 0 秒`，
     * 流水里只有一条 `⚠️ YT01 看了 6 条（真播 0 条，共 0 秒） · 无动作`，
     * 看不出是「连续 6 条放不起来熔断了」还是「跑了 8 分钟一条没播」——
     * 实际开跑 127 秒就退场了。这里跟 tk-warmup.mjs 的 giveUp 保持同一口径。
     */
    let giveUp = '';

    while (videosLeft > 0 && Date.now() - startedAt < budgetMs) {
      if (++loops > MAX_VIDEOS * 6) {
        giveUp = `循环 ${loops} 次都推不动同一条视频`;
        log('⚠️ 循环次数到上限（一直在同一条上推不动），本轮提前结束');
        break;
      }

      // 上一条看完没推动：不重复记账，先想办法推过去
      if (lastId) {
        const peek = await page.evaluate(READ_VIDEO).catch(() => null);
        const peekId = shortIdFromUrl(peek?.url || '') || peek?.id || '';
        if (peekId && peekId === lastId) {
          stuckStreak++;
          stuckEvents++;
          log(`↻ 还停在第 ${records.length} 条（推不动，连续 ${stuckStreak} 次）—— 不重复记账，再推一次`);
          if (await advance(page)) stuckStreak = 0;
          else if (stuckStreak >= 2) {
            giveUp = '连续 2 次都推不动，Shorts 流不换内容';
            log('❌ 连续 2 次都推不动：Shorts 流现在不换内容，本轮提前结束');
            break;
          }
          continue;
        }
      }

      const remainingSec = Math.max(0, Math.round((budgetMs - (Date.now() - startedAt)) / 1000));
      const watchSec = planWatchSeconds(rng, WARMUP_DEFAULTS.watchSec, remainingSec);
      if (!watchSec) break;

      /**
       * 广告不记账、直接划走（2026-11-15 实测：首条经常是赞助广告，
       * 播放器结构和普通 Short 不同 → 会被误报成"没能播放"）。
       */
      const ad = await page.evaluate(IS_AD).catch(() => false);
      if (ad) {
        log('🎬 这条是广告 —— 不计数，直接划走');
        await advance(page);
        continue;
      }

      const playing = await ensurePlaying(page);
      if (!playing) {
        noPlayStreak++;
        log(`⚠️ 第 ${records.length + 1} 条没能播放（可能广告/白屏），往下翻（连续 ${noPlayStreak} 条）`);
        records.push({ played: false, watchedSec: 0, actions: [] });
        await advance(page);
        videosLeft--;
        if (noPlayStreak >= 6) {
          giveUp = `连续 ${noPlayStreak} 条放不起来，首页不给播`;
          log('❌ 连续 6 条都放不起来：这个号的 Shorts 现在不给播（可能要验证/被拦），本轮提前结束');
          break;
        }
        continue;
      }
      noPlayStreak = 0;

      const { watchedSec } = await watchFor(page, watchSec);
      const cur = await page.evaluate(READ_VIDEO).catch(() => null);
      const idNow = shortIdFromUrl(cur?.url || '') || cur?.id || '';
      const actions = [];

      if (!DRY) {
        const st = await page.evaluate(READ_ACTIONS).catch(() => null);
        const videosRemain = Math.max(1, Math.round(remainingSec / 14));
        if (st && st.like && String(st.like.pressed) !== 'true' && shouldAct(rng, budgets.likes, videosRemain)) {
          const r = await clickAndVerify(page, 'like', st.like);
          if (r.ok) { actions.push('like'); budgets.likes--; log(`👍 点赞（${r.why}）`); }
          else log(`⚠️ 点赞没成功：${r.why}`);
        }
        if (st && st.subscribe && shouldAct(rng, budgets.follows, Math.max(videosRemain, 1))) {
          budgets.follows--;   // 先扣额度：判据万一失效也不会反复订阅
          const r = await clickAndVerify(page, 'subscribe', st.subscribe);
          if (r.ok) { actions.push('follow'); log(`➕ 订阅频道（${r.why}）`); }
          else log(`⚠️ 订阅点了但没确认到变化（${r.why}），按已尝试计，不重复点`);
        }
      }

      records.push({ played: true, watchedSec, actions, key: idNow, url: cur?.url || '' });
      videosLeft--;
      if (idNow) lastId = idNow;
      log(`▶️ 第 ${records.length} 条 ${idNow ? `「${idNow.slice(0, 14)}」` : ''}：看 ${watchedSec} 秒${actions.length ? ' · ' + actions.join('+') : ''}（还剩约 ${leftMin()} 分钟）`);

      // 验收用：前 3 条各存一张截图（看清楚"确实在播 Shorts"，不是白屏）
      if (SHOTS && records.length <= 3) {
        try {
          fs.mkdirSync(SHOTS, { recursive: true });
          const f = path.join(SHOTS, `${env}-${String(records.length).padStart(2, '0')}.png`);
          await page.screenshot({ path: f });
          log(`📸 ${f}`);
        } catch (e) {
          log(`⚠️ 截图失败: ${String(e.message || e).slice(0, 60)}`);
        }
      }

      if (await advance(page)) stuckStreak = 0;
      else log('⚠️ 按 ↓ 后内容没变（可能卡在同一条），下一轮换箭头再推');
    }
    // 即时采集（2026-12-10 老板要求）：关窗之前、窗口还活着的一瞬间顺手抓一次数据
    await collectAndLog(page, log, { env, dry: DRY });
  } finally {
    await closeFoxPage(env, BASE);
  }

  // 判定用**开跑前的预算**当上限（budgets 跑到后面会被扣减，不能拿扣完的值当上限）
  const verdict = judgeWarmupRun(records, caps, {
    stuck: stuckEvents,
    planSec: Math.max(0, Number(minutes) || 0) * 60,
    giveUp,
  });
  log(`${verdict.ok ? '✅' : '⚠️'} ${summarizeWarmup(verdict, env)}`);
  if (verdict.problems.length) log(`↳ ${verdict.problems.join('；')}`);
  return {
    env, platform: 'youtube', minutes, dryRun: DRY,
    startedAt: new Date(startedAt).toISOString(),
    ...verdict,
    records,
  };
}

async function main() {
  // 数据目录没设会静默写到代码目录（界面看不到、顺手采数全跳过），先自检说清楚
  warnIfDataDirUnset();
  // 定时那轮在跑 → 别从命令行抢环境（2026-11-16 19:54 事故）
  const guard = checkScheduledRound(resolveDataDir());
  if (!guard.ok) {
    console.error(`⏭️ ${guard.message}`);
    process.exit(3);
  }
  const envs = resolveEnvList();
  if (!envs.length) {
    log('用法：node scripts\\yt-warmup.mjs --only YT01 --minutes 10');
    log('      node scripts\\yt-warmup.mjs --accounts YT01,YT02 --minutes-min 8 --minutes-max 15');
    log('      node scripts\\yt-warmup.mjs --only YT01 --minutes 2 --dry-run');
    return;
  }
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const stampDate = new Date();
  const stamp = () => `${stampDate.toLocaleDateString('sv-SE')}-${stampDate.toTimeString().slice(0, 5).replace(':', '')}`;
  const runFile = path.join(OUT_DIR, `${stamp()}-youtube.json`);

  console.log('');
  log(SEARCH ? `═══ YouTube 自动养号（搜索：${SEARCH}）═══` : '═══ YouTube 自动养号（刷 Shorts）═══');
  log(`FoxProfile: ${BASE}`);
  log(`账号 ${envs.length} 个（串行，同一时刻只开一个环境）：${envs.join(' → ')}`);
  log(`每号随机 ${MINUTES_RANGE[0]}~${MINUTES_RANGE[1]} 分钟${DRY ? '｜演练模式（不点赞/不订阅）' : ''}`);
  console.log('');

  const results = [];
  for (let i = 0; i < envs.length; i++) {
    const env = envs[i];
    // 2027-01-01：用户点了「停止这一轮」→ 当前号已养完，剩下的号一个都不再开（温和停）
    if (stopRequestedByUser()) {
      const rest = envs.slice(i);
      log(`⏹️ 收到停止：当前号已养完，剩下的 ${rest.length} 个号这轮不养了（${rest.join(', ')}）`);
      break;
    }
    try {
      const minutesForThis = planAccountMinutes(rng, MINUTES_RANGE);
      log(`🎲 ${env} 这次养 ${minutesForThis} 分钟`);
      // 环境抖动重跑一次（审计 P1-5）：异常才重试，'看了 0 条'属于业务结论，不重跑
      const attempt = await withOneRetry(() => warmOne(env, minutesForThis), {
        gapMs: 20000,
        onBeforeRetry: (e) => log(`↻ ${env} 第一次没成（${String(e.message).slice(0, 60)}），20 秒后重试一次`),
        sleep,
      });
      if (attempt.value) results.push(attempt.value);
      else throw attempt.lastError;
    } catch (e) {
      log(`❌ ${env} 养号失败：${e.message}`);
      results.push({ env, platform: 'youtube', error: e.message, ok: false, videos: 0, playedCount: 0, watchedSec: 0, counts: {}, problems: [e.message] });
    }
    if (i < envs.length - 1) {
      const gap = Math.round(ACCOUNT_GAP[0] + rng() * (ACCOUNT_GAP[1] - ACCOUNT_GAP[0]));
      log(`😴 歇 ${gap} 秒再开下一个号（避免两个号紧挨着活动）`);
      await sleep(gap * 1000);
    }
  }

  const okCount = results.filter((r) => r.ok).length;
  const totalVideos = results.reduce((s, x) => s + (x.videos || 0), 0);
  const totalSec = results.reduce((s, x) => s + (x.watchedSec || 0), 0);
  const totalActions = results.reduce((s, x) => s + Object.values(x.counts || {}).reduce((a, b) => a + b, 0), 0);
  const payload = {
    platform: 'youtube',
    at: nowIso(),
    dryRun: DRY,
    minutesRange: MINUTES_RANGE,
    search: SEARCH,
    accounts: envs,
    total: results.length,
    ok: okCount,
    totalVideos,
    totalWatchedSec: totalSec,
    totalActions,
    // `results` 是账号页健康体检读的字段（main.js）；`sessions` 只作历史兼容
    results,
    sessions: results,
  };
  fs.writeFileSync(runFile, JSON.stringify(payload, null, 2), 'utf-8');
  fs.appendFileSync(
    LOG_JSONL,
    `${JSON.stringify({ at: payload.at, platform: 'youtube', accounts: envs, ok: okCount, videos: totalVideos, sec: totalSec, actions: totalActions, dryRun: DRY })}\n`,
    'utf-8',
  );

  console.log('');
  log(`合计：成功 ${okCount}/${results.length} 个号 · 共看 ${totalVideos} 条 / ${totalSec} 秒 · 动作 ${totalActions} 次`);
  log(`证据：${runFile}`);
  // 退出码约定和 tk/ins 一致：0 全成功 / 4 部分成功（别的号确实养了）/ 1 一个都没成
  if (okCount === 0) process.exitCode = 1;
  else if (okCount < results.length) process.exitCode = 4;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((e) => {
    log(`❌ 养号失败：${e.message}`);
    process.exitCode = 1;
  });
}
