/**
 * Instagram 养号 —— 看 Reels / 随机点赞 / 随机关注
 *
 * 2026-11-13 用户口径：「要真的能生成视频 发布 养号 采集等等，tiktok 有的功能 都要做好 跑通」。
 * 这个脚本对齐 `scripts/tk-warmup.mjs` 的责任边界：
 *   - 同样是「按分钟计预算 + 每个号时长不同 + 动作有上限 + 结束后写证据」；
 *   - 但页面逻辑是 Ins 的：Reels 全屏流、ArrowDown 翻页、Like/Unlike 判据、Follow/Following 判据。
 *
 * 实测基线（2026-11-13 本机 _probe-ins-reels.mjs）：
 *   URL:     https://www.instagram.com/reels/<shortcode>/
 *   视频:    多个 <video>，只有当前那条 paused=false，其余 t=0.0
 *   点赞:    svg[aria-label="Like"] → 点完变 "Unlike"（Ins **不用** aria-pressed，和 TikTok 不同）
 *   关注:    按钮文字 Follow → 点完变 Following
 *   翻页:    ArrowDown 有效（实测能换到下一条）
 *
 * 平台隔离（用户明确要求）：证据写到 `data/warmup/<日期>-<HHMM>-instagram.json`，
 * 不和 TikTok 那份混；任务日志前缀 `INS`。
 *
 * 用法：
 *   $env:XNOWPOST_DATA_DIR = "$env:APPDATA\xnowpost"
 *   node scripts\ins-warmup.mjs --only INS02 --minutes 2 --dry-run    # 只看不点
 *   node scripts\ins-warmup.mjs --minutes-min 8 --minutes-max 15      # 正常养一轮
 *   node scripts\ins-warmup.mjs --only INS02 --likes 2 --follows 1 --videos 3
 */
import fs from 'fs-extra';
import path from 'path';
import { openFoxPage, closeFoxPage } from '../src/collector/foxpw.js';
// 即时采集：关窗前顺手把这个号的数据抓一次（不开窗、不清窗，2026-12-10）
import { collectAndLog } from '../src/collector/quick.js';
import { resolveDataDir, warnIfDataDirUnset } from '../src/paths.js';
import { checkLogin } from '../src/login-state.js';
// 账号状态（challenge / suspended）落盘：账号页要靠它把"要验证"标出来（2026-11-15 审计 P0-4）
import { markAccountState, classifyInsAccountState } from '../src/account-state.js';
// 环境抖动（FoxProfile 没起 / 浏览器还在启动）重跑一次 —— 2026-11-15 审计 P1-5
import { withOneRetry } from '../src/warmup-retry.js';
import { videosCapFor, WARMUP_DEFAULTS, pickInt } from '../src/warmup.js';
// 互斥闸门：定时那轮在跑时别从命令行再起一个（会关掉它正在用的浏览器）
import { checkScheduledRound } from '../src/warmup-guard.js';

const BASE = process.env.FOXPROFILE_API || 'http://127.0.0.1:8000/api/v1';
const DATA = resolveDataDir();
const OUT_DIR = path.join(DATA, 'data', 'warmup');
const CFG_PATH = path.join(DATA, 'config', 'user.json');
fs.ensureDirSync(OUT_DIR);

/**
 * 2027-01-01：调度器点了「停止这一轮」= 温和停 —— 当前这个号养完就收手，后面排队的号一个都不再开。
 * 调度器把信号写在 <数据目录>/data/stop-request.json；只认本轮开始之后写的，上次残留的不算。
 */
const RUN_STARTED_MS = Date.now();
function stopRequestedByUser() {
  try {
    const f = path.join(DATA, 'data', 'stop-request.json');
    if (!fs.existsSync(f)) return false;
    return fs.statSync(f).mtimeMs >= RUN_STARTED_MS - 2000;
  } catch (_) { return false; }
}

/* ───────────── 参数 ───────────── */
const argv = process.argv.slice(2);
const has = (k) => argv.includes(k.startsWith('--') ? k : `--${k}`);
const val = (k, d = '') => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 && argv[i + 1] ? String(argv[i + 1]) : d;
};
/**
 * 读数字参数，**没传就返回默认值**（2026-11-14 真机踩到的坑）。
 *
 * 旧写法 `Number(val(k, ''))` 有个致命问题：没传参数时 `val()` 返回空串，
 * 而 **`Number('') === 0`（不是 NaN）**，`Number.isFinite(0)` 又为真 →
 * 于是所有"没传就用默认值"的参数全都变成了 **0**：
 *   · `--videos` 没传 → MAX_VIDEOS = 0 → 循环一次都不进 → "一条视频都没播起来"
 *   · `--likes` / `--follows` 没传 → 预算 0 → 从不点赞不关注
 *   · `--minutes` 没传 → 0 分钟 → 立刻结束
 * 现在：空串/未传 → 用默认值；显式传 0 → 才是 0（「这次不点赞」是合法指令）。
 */
const num = (k, d) => {
  const raw = val(k, '');
  const s = String(raw == null ? '' : raw).trim();
  if (s === '') return d;              // 没传 → 默认值
  const v = Number(s);
  return Number.isFinite(v) ? v : d;   // 传了但不是数字 → 默认值
};

const DRY = has('dry-run');
const ONLY = val('only').toUpperCase();
const ACCOUNTS = val('accounts').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
const MIN_FIXED = num('minutes', 0);
const MIN_LO = num('minutes-min', 0);
const MIN_HI = num('minutes-max', 0);
// 条数上限**随分钟数放大**（2026-11-16：固定 12 条 → 5~10 分钟的号 2~4 分钟就收工）
const VIDEOS_EXPLICIT = num('videos', 0);
let MAX_VIDEOS = VIDEOS_EXPLICIT > 0 ? VIDEOS_EXPLICIT : 12;
const LIKES = num('likes', -1);       // -1 = 按比例自动
const FOLLOWS = num('follows', -1);
const GAP_SEC = num('gap', 30);
// 号间休息区间（比 GAP_SEC 优先）：传了 --gap-min/--gap-max 就按区间随机，否则仍用固定 --gap
const GAP_RANGE = (() => {
  const lo = num('gap-min', -1);
  const hi = num('gap-max', -1);
  if (lo < 0 && hi < 0) return null;
  const a = lo >= 0 ? lo : (hi >= 0 ? hi : GAP_SEC);
  const b = hi >= 0 ? hi : a;
  return [Math.max(0, Math.min(a, b)), Math.max(0, Math.max(a, b))];
})();
// hl=en：选择器按英文写，界面语言必须稳定英文（手动看数据那次才用中文）
const REELS_URL = 'https://www.instagram.com/reels/?hl=en';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nowIso = () => new Date().toISOString();
const rng = Math.random;
const stamp = () => {
  const d = new Date();
  const hhmm = d.toTimeString().slice(0, 5).replace(':', '');
  return `${d.toLocaleDateString('sv-SE')}-${hhmm}`;
};

/** 每个号这次跑多久（分钟）：固定值优先，否则在区间里随机抽 */
function pickMinutes() {
  if (MIN_FIXED > 0) return MIN_FIXED;
  let lo = MIN_LO > 0 ? MIN_LO : 0;
  let hi = MIN_HI > 0 ? MIN_HI : 0;
  if (!lo && !hi) { lo = 8; hi = 15; }              // 默认区间
  if (!hi) hi = lo;
  if (!lo) lo = hi;
  if (hi < lo) [lo, hi] = [hi, lo];
  return Math.round(lo + rng() * (hi - lo));
}

/**
 * 这一条视频看多久（秒）—— 要像真人，不能每条都"认真看完"。
 *
 * 2026-11-14 复核：旧实现 `Math.max(6, ...)` 保证每条至少 6 秒，
 * 结果是 9 条视频每条都看 6 秒以上 —— 真人刷 Reels 会**大量快速划过**
 * （不感兴趣 1~3 秒就划走），全程"每条都停留"本身就很机器。
 *
 * 现在的分布：
 *   · **约 20%** 快速划过：1.5~4 秒（模拟"这什么啊，划掉"）
 *   · 其余：看视频时长的 35%~90%，下限 5 秒、上限 35 秒
 * 两种都受剩余时间约束，保证不超预算。
 */
function pickWatchSec(durationSec, remainingSec) {
  const base = Number.isFinite(durationSec) && durationSec > 2 ? durationSec : 15;
  let want;
  if (rng() < 0.2) {
    want = 1.5 + rng() * 2.5;                 // 快速划过
  } else {
    want = Math.round(base * (0.35 + rng() * 0.55));
    want = Math.max(5, Math.min(35, want));
  }
  return Math.max(0, Math.min(want, remainingSec));
}

/* ───────────── 页面侧读取 ───────────── */

/** 当前正在播的那条：作者 / 文案前 80 字 / 时长 / 是否已赞 / 是否已关注 */
const READ_STATE = () => {
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none';
  };
  const vids = Array.from(document.querySelectorAll('video'));
  /**
   * 「当前这条」必须看**视口**，不能只看 CSS 可见性（2026-11-15 真机事故）。
   *
   * Reels 是虚拟列表：DOM 里同时挂着 3~6 个 `<video>`，它们 `display/visibility` 全都正常，
   * 只是**位置上在视口外**。老写法 `vids.find(visible)` 会命中旁边那条 →
   * `ensurePlaying` 去点它的中心（点到屏幕外/别的条目上），读回来的 currentTime 始终 0，
   * 于是一条本来能播的 Reel 被耗满 20 秒，日志写「Reels 第一条没能播放」
   * （18:10 那轮 INS10 就这么白耗了 4 分钟，而单独探针打开同一条视频是能播的）。
   */
  const inViewport = (v) => {
    const r = v.getBoundingClientRect();
    if (r.width < 100 || r.height < 100) return false;
    const cx = r.x + r.width / 2;
    const cy = r.y + r.height / 2;
    return cx > 0 && cx < window.innerWidth && cy > 0 && cy < window.innerHeight;
  };
  // 正在播的那条（在视口内）→ 视口内任意一条 → 正在播的任意一条 → 第一个
  const cur = vids.find((v) => !v.paused && Number(v.currentTime) > 0.1 && inViewport(v))
    || vids.find(inViewport)
    || vids.find((v) => !v.paused && Number(v.currentTime) > 0.1)
    || vids[0] || null;

  const rectOf = (el) => {
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), w: Math.round(r.width), h: Math.round(r.height) };
  };

  /**
   * ⚠️ 2026-11-13 真机踩到的：Reels 是虚拟列表，DOM 里**同时挂着好几条视频**，
   * 每条都有自己的 Like 按钮。`document.querySelector('svg[aria-label="Like"]')`
   * 拿到的大概率是**旁边那条**的按钮 → 点在别人身上，自己这条没赞上，
   * 判据还永远读到"未点赞"（因为被赞那条变了 Unlike，别的视频的 Like 还在）。
   * 所以必须**从正在播的那个 <video> 往上找到它自己的容器**，只在容器里找按钮。
   */
  let container = cur;
  for (let i = 0; i < 8 && container; i++) {
    container = container.parentElement;
    if (!container) break;
    if (container.querySelector('svg[aria-label="Like"], svg[aria-label="Unlike"], svg[aria-label="Liked"]')) break;
  }

  const scope = container || document;

  /**
   * 找点赞按钮：**只认视口内的那一个**。
   * 双路兜底：先在这条视频自己的容器里找；容器层级猜错时退回全局 ——
   * 但全局也必须过"在视口内"这一关，否则又会点到旁边那条（那就是最初的真凶）。
   */
  const findLike = (root) => {
    const svgs = root.querySelectorAll('svg[aria-label="Like"], svg[aria-label="Unlike"], svg[aria-label="Liked"]');
    for (const el of svgs) {
      const box = el.closest('[role="button"],button') || el;
      if (!visible(box)) continue;
      const r = box.getBoundingClientRect();
      if (r.top < -2 || r.bottom > window.innerHeight + 2) continue;   // 视口外 → 不是我这条
      const label = el.getAttribute('aria-label');
      return { btn: rectOf(box), liked: label !== 'Like', label };
    }
    return null;
  };
  const likeHit = findLike(scope) || findLike(document);
  const likeBtn = likeHit ? likeHit.btn : null;
  const liked = likeHit ? likeHit.liked : false;

  // 关注按钮：先在这条的容器里找，再退回页面级（顶部有时有作者的 Follow）
  let followBtn = null;
  const tryFollow = (root) => {
    for (const el of root.querySelectorAll('button,[role="button"],div[class*="Button"]')) {
      if (!visible(el)) continue;
      const t = norm(el.innerText).toLowerCase();
      if (t !== 'follow' && t !== '关注') continue;
      const r = el.getBoundingClientRect();
      // 只认在视口内的（Reels 每条都有作者栏，别的条目的按钮在视口外）
      if (r.top < 0 || r.bottom > window.innerHeight) continue;
      return rectOf(el);
    }
    return null;
  };
  followBtn = tryFollow(scope) || tryFollow(document);

  const url = location.href;
  const shortcode = (url.match(/\/reels?\/([A-Za-z0-9_-]+)/) || [])[1] || '';
  /**
   * 「这一条到底是第几个视频」不能只看 URL（2026-11-15 真机监测抓到的真因）。
   *
   * Reels 是个**长滚动容器**（实测 scrollHeight 13547 / clientHeight 901，DOM 里同时挂 6 个
   * <video>）。翻页那步有一半会走「改容器的 scrollTop」——**画面换了，URL 不变**，
   * 于是 `shortcode` 一直是第一条的 → 脚本判「翻页后内容没变」→ 连试 4 次就提前结束，
   * 一个 14 分钟的号只看了 73 秒（INS08/INS09 两轮都这样）。
   * 现在用「当前正在播的那个 <video> 的媒体地址」当主键（每条视频都不一样），URL 只做兜底。
   */
  const mediaKey = cur
    ? String(cur.currentSrc || cur.src || '').split('/').pop().split('?')[0]
    : '';
  const body = norm(document.body?.innerText || '').slice(0, 400);

  return {
    url,
    shortcode,
    mediaKey,
    hasVideo: !!cur,
    paused: cur ? cur.paused : null,
    duration: cur ? Number(cur.duration || 0) : 0,
    currentTime: cur ? Number(cur.currentTime || 0) : 0,
    likeBtn,
    liked,
    followBtn,
    scoped: !!container,
    body,
  };
};

/** 点一下并等一个判据成立（最多等 ms） */
async function clickAndVerify(page, pos, verifyFn, { ms = 4000, what = '动作' } = {}) {
  if (!pos) return { ok: false, why: '按钮不可见' };
  await page.mouse.click(pos.x, pos.y);
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    await page.waitForTimeout(300);
    if (await verifyFn()) return { ok: true, why: '已生效' };
  }
  return { ok: false, why: '点了但没看到变化' };
}

/**
 * 确保当前这条在播 —— **轮询等 currentTime 真的走起来**（2026-11-14 真机）。
 *
 * 踩到的两件事：
 *  ① 页面刚加载那几秒，`<video>` 是 `paused=false` 但 **`currentTime` 还是 0**（没真正起播）。
 *     老实现只看 `paused` 就判"在播"，于是主循环立刻进入"看视频"，
 *     结果 watchedSec 涨了、currentTime 不动 → 日志写成「这条没播起来」。
 *  ② 兜底点击坐标写死 `(960,480)` —— 实测视频盒子是 `x 359~846`，
 *     960 在视频右侧的空白区，点它等于没点。
 * 现在：轮询最多 20 秒等 currentTime > 0.5；真卡住才点**视频的真实中心**。
 */
async function ensurePlaying(page, { timeoutMs = 20000 } = {}) {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < timeoutMs) {
    // eslint-disable-next-line no-await-in-loop
    const st = await page.evaluate(READ_STATE).catch(() => null);
    last = st;
    if (!st || !st.hasVideo) {
      // eslint-disable-next-line no-await-in-loop
      await page.waitForTimeout(800);
      continue;
    }
    // 真在播的判据：不暂停 **且** 时间轴在走
    if (!st.paused && Number(st.currentTime) > 0.5) return true;
    // 暂停了、或者 paused=false 但时间轴不动 → 点**视口内**那条视频的真实中心试一次
    // （Reels 同时挂着好几条 video，点屏幕外那条等于没点 —— 2026-11-15 修）
    if (!st.paused || Number(st.currentTime) <= 0.5) {
      const box = await page.evaluate(() => {
        const vids = [...document.querySelectorAll('video')];
        const inViewport = (v) => {
          const r = v.getBoundingClientRect();
          if (r.width < 100 || r.height < 100) return false;
          const cx = r.x + r.width / 2;
          const cy = r.y + r.height / 2;
          return cx > 0 && cx < window.innerWidth && cy > 0 && cy < window.innerHeight;
        };
        const cur = vids.find((v) => inViewport(v) && !v.paused)
          || vids.find(inViewport);
        if (!cur) return null;
        const r = cur.getBoundingClientRect();
        return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
      }).catch(() => null);
      if (box) await page.mouse.click(box.x, box.y);
    }
    // eslint-disable-next-line no-await-in-loop
    await page.waitForTimeout(1500);
  }
  return !!(last && last.hasVideo && !last.paused && Number(last.currentTime) > 0.5);
}

async function watchFor(page, seconds) {
  const t0 = Date.now();
  const target = seconds * 1000;
  while (Date.now() - t0 < target) {
    await page.waitForTimeout(500);
  }
  const st = await page.evaluate(READ_STATE).catch(() => null);
  return { watchedSec: Math.round((Date.now() - t0) / 1000), state: st };
}

/**
 * 翻到下一条 Reels。
 *
 * ⚠️ 2026-11-13 真机踩到的：养号时窗口是 `minimize: true`（缩到任务栏，不挡屏幕），
 * 而**键盘事件在这种状态下收不到** —— ArrowDown 完全没反应，日志就是「连续 4 次推不动」
 * 然后提前结束（探测脚本用 minimize:false 能翻，所以一开始误判成"Reels 到底了"）。
 * 现在三重兜底，按"不依赖窗口焦点"的顺序试：
 *   ① 点一下页面左侧空白给页面焦点（不点视频中间，避免暂停/播放）
 *   ② ArrowDown
 *   ③ 直接改滚动容器的 scrollTop（Reels 是内部容器滚动，window.scrollBy 不一定管用）
 */
async function nextReel(page, prevKey) {
  const readKey = async () => {
    const st = await page.evaluate(READ_STATE).catch(() => null);
    // 优先用「正在播的视频地址」：滚动翻页时 URL 不变（2026-11-15 真机）
    return st ? (st.mediaKey || st.shortcode || st.url) : '';
  };

  const steps = [
    /**
     * ① 点右侧那个「↓」翻页按钮（2026-11-14 真机截图才看清）。
     *
     * Ins 新版 Reels 在视口右侧有一对显式的上/下箭头按钮（实测位置约 (1233, 481)）。
     * 这是**最接近真人的翻页方式** —— 真人也点这个箭头。
     * 原来的 ArrowDown 时灵时不灵：INS08 那次能翻 9 条，INS09 这次一次都没动
     * （日志 `还停在上一条（连续 20 次）` → 循环到上限提前结束，看 0 条）。
     */
    {
      name: 'next-button',
      run: async () => {
        const pos = await page.evaluate(() => {
          const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
          const cands = [...document.querySelectorAll('button,[role="button"],div[role="button"]')];
          // 先按 aria-label 找（Next / 下一条 / Down），且不能是"上一条"
          const named = cands.find((el) => {
            const lbl = norm(el.getAttribute('aria-label') || '');
            return /next|下一条|下一个|down/i.test(lbl) && !/previous|prev|上一条|up/i.test(lbl);
          });
          if (named) {
            const r = named.getBoundingClientRect();
            if (r.width > 8 && r.height > 8) {
              return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), via: 'aria' };
            }
          }
          // 兜底：视口右侧、竖直居中偏下的那个「带 svg 的小按钮」
          const vw = window.innerWidth, vh = window.innerHeight;
          let best = null;
          for (const el of cands) {
            const r = el.getBoundingClientRect();
            if (r.width < 24 || r.height < 24 || r.width > 90 || r.height > 90) continue;
            if (!el.querySelector('svg')) continue;
            const cx = r.x + r.width / 2, cy = r.y + r.height / 2;
            if (cx < vw * 0.82) continue;                  // 必须在右侧 18% 内
            if (cy < vh * 0.42 || cy > vh * 0.62) continue; // 下图箭头在竖直 42%~62% 之间
            const d = Math.abs(cx - vw * 0.966) + Math.abs(cy - vh * 0.534);
            if (!best || d < best.d) best = { x: Math.round(cx), y: Math.round(cy), d, via: 'geometry' };
          }
          return best;
        }).catch(() => null);
        if (!pos) throw new Error('没找到翻页按钮');
        await page.mouse.click(pos.x, pos.y);
      },
    },
    {
      name: 'focus+ArrowDown',
      run: async () => {
        await page.mouse.click(200, 500);      // 左侧空白，给页面焦点
        await page.waitForTimeout(400);
        await page.keyboard.press('ArrowDown');
      },
    },
    {
      name: 'scroll-container',
      run: async () => {
        await page.evaluate(() => {
          const cands = [document.scrollingElement, ...document.querySelectorAll('main, main div, div')];
          for (const el of cands) {
            if (!el || !el.scrollHeight) continue;
            const cs = getComputedStyle(el);
            if (!/(auto|scroll)/.test(cs.overflowY)) continue;
            if (el.scrollHeight <= el.clientHeight + 50) continue;
            el.scrollTop = el.scrollTop + el.clientHeight;
            el.dispatchEvent(new Event('scroll', { bubbles: true }));
            return;
          }
          window.scrollBy(0, window.innerHeight);
        }).catch(() => {});
      },
    },
    {
      name: 'PageDown',
      run: async () => page.keyboard.press('PageDown'),
    },
  ];

  for (const s of steps) {
    try { await s.run(); } catch { /* 试下一个 */ }
    await page.waitForTimeout(2600);
    const key = await readKey();
    if (key && key !== prevKey) return { moved: true, key, via: s.name };
  }
  const key = await readKey();
  return { moved: false, key: key || prevKey, via: '' };
}

/* ───────────── 养一个号 ───────────── */
async function warmOne(env, minutes, acct) {
  const budgetMs = minutes * 60 * 1000;
  const startedAt = Date.now();
  const record = {
    env,
    account: acct ? acct.username || '' : '',
    minutes,
    startedAt: nowIso(),
    videos: [],
    likes: 0,
    follows: 0,
    dryRun: DRY,
    problems: [],
    endedEarly: '',
  };

  // 预算：没显式给就按"每分钟大约 0.3 个赞"估（封顶按条数摊概率），
  // 关注则从 WARMUP_DEFAULTS.follows（[1,2]）随机取一个当本轮上限（2026-12-19 修，见下）
  // ⚠️ 必须是 let：下面每点一次要扣减（用 const 会在第一次点赞时抛
  //    `Assignment to constant variable.`，而且异常被 catch 吞掉、还照报"正常完成"）
  /**
   * 互动预算必须按**真人的比例**来，不是"能干多少干多少"（2026-11-14 复核）。
   *
   * 实测基线（INS08 · 3 分钟）：看 9 条 / 赞 3 / 关注 1 = **点赞率 33%、关注率 11%**。
   * 真人刷 Reels 的常见区间是 **点赞 5~15%、关注 1~2%** ——
   * 33% 和 11% 在风控模型里就是"完成任务式互动"，比不互动更可疑。
   *
   * 现在：
   *   · 点赞 ≈ 每分钟 0.3 个（3 分钟 1 个、15 分钟 4~5 个）→ 9 条里 1 个 ≈ 11%
   *   · 关注：默认每轮从 `WARMUP_DEFAULTS.follows`（[1,2]）随机取 1 个整数当**本轮硬上限**
   * 显式传 --likes / --follows 仍按数字来（演练/验收场景，不追真实感）。
   *
   * ⚠️ 关注额度原来是 `Math.max(0, Math.floor(minutes / 15))`：默认轮次 8~15 分钟，
   *    9/15 = 0.6 向下取整 → **恒为 0**，等于 Ins 号永远不关注任何人。
   *    2026-12-19 第 8 轮真机实测：INS04 / INS06 各看 23 / 18 条视频，关注数都是 0 ——
   *    不是"随机没中"，是额度一开始就是 0，后面 `followBudget > 0` 的分支永远进不去。
   *    现在改成和 TikTok 同口径（`src/warmup.js` 的 `planBudgets` 用 `pickInt(rng, follows)`），
   *    随机取 1~2 个，随机性交给"哪一条视频触发"的概率，而不是让额度整轮为 0。
   */
  let likeBudget = LIKES >= 0 ? LIKES : Math.max(0, Math.round(minutes * 0.3));
  let followBudget = FOLLOWS >= 0 ? FOLLOWS : pickInt(rng, WARMUP_DEFAULTS.follows);
  record.budgets = { likes: likeBudget, follows: followBudget, videos: MAX_VIDEOS };

  console.log(`\n──── ${env}${record.account ? ` @${record.account}` : ''} 养号 ${minutes} 分钟`
    + `（预算 赞≤${likeBudget} 关注≤${followBudget} 视频≤${MAX_VIDEOS}${DRY ? '｜演练：只看不点' : ''}）────`);

  let page = null;
  try {
    /**
     * 窗口处理交给 `openFoxPage` 的默认分支（= 后台模式开时 park 到屏幕外）。
     *
     * 2026-11-15 祥哥指出「这个开关要对所有账号、所有浏览器窗口生效」——
     * 以前这里硬传 `{ minimize: true }`，于是 Ins 养号的窗口是"缩到任务栏"，
     * 而其它任务（发布/批量）是"停到屏幕外"，用户看到两种行为，以为开关时灵时不灵。
     *
     * Ins 在 park 下已实测完全正常（视频 5.78→10.82 正常推进、翻页有效），
     * 所以这里不再特例。**TikTok 是唯一例外**（park 下视频不播，见 tk-warmup 里的注释）。
     */
    const opened = await openFoxPage(env, BASE);
    page = opened.page;

    // 登录态先确认（cookie），没登录就别空跑 10 分钟
    const ck = await checkLogin(env, { hostLike: '%instagram%', label: 'Instagram' });
    if (ck.state === 'out') {
      record.problems.push('cookie 里没有 sessionid（未登录）');
      record.endedEarly = '未登录';
      return record;
    }

    /**
     * 打开 Reels 首页 —— **带重试**（2026-11-15 真机踩到的偶发失败）：
     *
     * 症状：`❌ 异常: Error: Page.goto: NS_BINDING_ABORTED`，看 0 条直接判失败。
     * 现场对比两轮：
     *   · INS03 启动后 **6 秒**就被 minimize 到任务栏 → goto 撞在"最小化动画 + 页面还在加载"上 → 中断
     *   · INS01 启动后 **1 分 44 秒**才 minimize（页面早加载完了）→ 正常
     * 也就是说窗口最小化会让正在进行的导航被 Firefox 打断，属于**偶发**（不是每次）。
     *
     * 这里重试 3 次、每次间隔 1.5–2.5 秒就够了 —— 第二次通常已经能过。
     * 只对 NS_BINDING_ABORTED 重试，其它错误（登录页/网络不通）照常抛。
     */
    let navOk = false;
    let navErr = null;
    for (let attempt = 0; attempt < 3 && !navOk; attempt++) {
      try {
        await page.goto(REELS_URL, { waitUntil: 'domcontentloaded' });
        navOk = true;
      } catch (e) {
        navErr = e;
        const msg = String(e && e.message ? e.message : e);
        if (!/NS_BINDING_ABORTED|NS_ERROR_ABORT|frame was detached/i.test(msg) || attempt === 2) throw e;
        console.log(`  ↻ 打开 Reels 被中断（${msg.split('\n')[0].slice(0, 60)}），第 ${attempt + 1} 次重试`);
        await page.waitForTimeout(1500 + attempt * 500);
      }
    }
    if (!navOk && navErr) throw navErr;
    // 8 秒：Ins 的 Reels 首屏要等 feed 请求 + 视频首帧，6 秒实测常常还没起播
    await page.waitForTimeout(8000);

    /**
     * ⚠️ 先看账号状态（2026-11-14 真机）：INS03 打开 /reels/ 被跳到了
     * `/accounts/suspended/?next=...`，页面写「请验证你是真人来使用你的账户」。
     * 老代码只看到"没有 video 元素"就报「Reels 第一条没能播放」——
     * 用户会以为是养号脚本坏了，实际是账号被平台要求验证，脚本无能为力。
     * 这里明确区分（和采集器同一个口径），别把账号问题说成脚本问题。
     */
    const acctState = await page.evaluate(() => {
      const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
      const body = norm(document.body?.innerText || '');
      return {
        url: location.href,
        suspended: /\/accounts\/suspended/i.test(location.href),
        challenge: /\/challenge|\/two_factor/i.test(location.href),
        needVerify: /请验证你是真人|确认是本人|confirm it'?s you|verify your identity|需要验证|confirm you'?re human/i.test(body),
        snippet: body.slice(0, 100),
        // 分类要看完整一点（"Confirm you're human" 可能不在前 100 字里）
        body: body.slice(0, 400),
      };
    }).catch(() => null);
    if (acctState && (acctState.suspended || acctState.challenge || acctState.needVerify)) {
      /**
       * 把账号状态写进 `data/account-profiles.json`（2026-11-15 审计 P0-4）：
       * 以前只有 `ins-profile-sync` 会写，养号自己撞到验证时账号页仍显示"已登录"，
       * 祥哥只能翻日志才知道。现在状态跟"最后一次真实接触平台"走。
       */
      try {
        const profilesFile = path.join(DATA, 'data', 'account-profiles.json');
        // 文本优先：URL 是 /accounts/suspended 但页面写「Confirm you're human」的，记 challenge（2026-11-15 真机）
        const st = classifyInsAccountState({ suspendedUrl: acctState.suspended, challengeUrl: acctState.challenge, bodyText: acctState.body }) || 'challenge';
        const w = markAccountState(profilesFile, env, st);
        if (w.changed) console.log(`  📝 账号状态已记为 ${st}（账号页会显示${st === 'suspended' ? '已停用' : '要验证'}）`);
      } catch { /* 状态写失败不影响本轮结论 */ }
      throw new Error(`账号被平台要求验证（不是养号脚本的问题）：${acctState.snippet || acctState.url}`
        + ' —— 去 Ins App 过人机验证；+86 手机号收不到码就换号，或先用海外号接码');
    }

    // 先清弹窗（通知/存登录信息之类，只点"稍后"那侧）
    for (let i = 0; i < 3; i++) {
      const dismissed = await page.evaluate(() => {
        const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
        const bad = /turn on|save|allow|get the app|open instagram/;
        let hit = null;
        for (const el of document.querySelectorAll('button,[role="button"],a')) {
          const t = norm(el.innerText);
          if (!['not now', 'not now.', 'later', 'skip', '稍后', '取消'].includes(t)) continue;
          if (bad.test(t)) continue;
          const r = el.getBoundingClientRect();
          if (r.width < 6 || r.height < 6) continue;
          hit = { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), t };
          break;
        }
        return hit;
      }).catch(() => null);
      if (!dismissed) break;
      await page.mouse.click(dismissed.x, dismissed.y);
      console.log(`  🧹 清掉弹窗「${dismissed.t}」`);
      await page.waitForTimeout(1500);
    }

    if (!(await ensurePlaying(page))) {
      record.problems.push('Reels 第一条没能播放');
    }

    let lastKey = '';
    let stuckStreak = 0;
    let noPlayStreak = 0;
    let loops = 0;

    while (record.videos.length < MAX_VIDEOS && Date.now() - startedAt < budgetMs) {
      if (++loops > MAX_VIDEOS * 5) {
        record.endedEarly = '循环次数到上限（一直推不动）';
        console.log('  ⚠️ 循环到上限，提前结束');
        break;
      }

      // 卡在同一条上：不重复计数，先推
      if (lastKey) {
        const peek = await page.evaluate(READ_STATE).catch(() => null);
        const peekKey = peek ? peek.shortcode || peek.url : '';
        if (peekKey && peekKey === lastKey) {
          stuckStreak += 1;
          console.log(`  ↻ 还停在上一条（连续 ${stuckStreak} 次）—— 再推一次`);
          const mv = await nextReel(page, lastKey);
          if (mv.moved) { stuckStreak = 0; lastKey = mv.key; }
          else if (stuckStreak >= 2) {
            record.endedEarly = '连续 4 次推不动';
            record.problems.push('推荐流不换内容（可能被限流）');
            console.log('  ❌ 连续 4 次推不动，提前结束');
            break;
          }
          continue;
        }
      }

      const remainingSec = Math.max(0, Math.round((budgetMs - (Date.now() - startedAt)) / 1000));
      if (remainingSec < 5) break;

      const playing = await ensurePlaying(page);
      if (!playing) {
        noPlayStreak += 1;
        console.log(`  ⚠️ 这条没播起来（连续 ${noPlayStreak}）`);
        record.videos.push({ played: false, watchedSec: 0, actions: [] });
        const mv = await nextReel(page, lastKey);
        lastKey = mv.key || lastKey;
        if (noPlayStreak >= 6) {
          record.endedEarly = '连续 6 条播不起来';
          record.problems.push('推荐流完全不给播（可能被拦/要验证）');
          break;
        }
        continue;
      }
      noPlayStreak = 0;

      const pre = await page.evaluate(READ_STATE).catch(() => null);
      const watchSec = pickWatchSec(pre ? pre.duration : 15, remainingSec);
      const { watchedSec } = await watchFor(page, watchSec);

      const actions = [];
      /**
       * 「2 秒就点赞」不像真人（2026-11-15 真机自测看到 `第 1 条 看 2 秒 · like`）。
       * pickWatchSec 有 20% 概率是「快速划过」（1.5~4 秒），那种条目上绝不该出现点赞/关注 ——
       * 真实用户划过去就完了。所以短于 5 秒的那条只记账、不做任何动作。
       */
      const tooQuick = watchedSec < 5;
      if (!DRY && tooQuick) console.log(`   · 这条只划过（${watchedSec} 秒），不点赞/不关注`);
      if (!DRY && !tooQuick) {
        const st = await page.evaluate(READ_STATE).catch(() => null);
        const stRemain = Math.max(1, Math.round(remainingSec / 15));

        /**
         * 概率设计（2026-11-13 两次真跑调出来的）：
         * ① 用户**显式**给了 --likes N：就前 N 条逐条尝试赞（额度用完为止），不放概率 ——
         *    "我说赞 3 个就该赞 3 个"，随机不中会让人以为养号没生效（第一次真跑 6 条赞 0 就是这原因）。
         * ② 没给：按剩余条数摊概率（每分钟约 1 个赞），乘 2 抬一点，上限 0.9。
         */
        const explicitLikes = LIKES >= 0;
        if (st && st.likeBtn && !st.liked && likeBudget > 0) {
          const p = explicitLikes ? 1 : Math.min(0.9, (likeBudget / Math.max(1, stRemain)) * 2);
          console.log(`   · 可点赞（概率 ${(p * 100).toFixed(0)}%，剩余额度 ${likeBudget}）`);
          if (rng() < p) {
            likeBudget -= 1;   // 先扣，避免验证失效时反复点
            const r = await clickAndVerify(page, st.likeBtn, async () => {
              const now = await page.evaluate(READ_STATE).catch(() => null);
              return !!(now && now.liked);
            }, { what: '点赞' });
            if (r.ok) { actions.push('like'); record.likes += 1; console.log('   👍 点赞'); }
            else console.log(`   ⚠️ 点赞没确认到变化（${r.why}），按已尝试计`);
          }
        } else if (st && !st.likeBtn) {
          console.log('   · 这一条没读到点赞按钮（跳过点赞）');
        } else if (st && st.liked) {
          console.log('   · 这条已经赞过了');
        }

        // 关注：只有出现 Follow 且预算还有才点，点完按钮消失/变 Following 才算成功
        if (st && st.followBtn && followBudget > 0) {
          // 显式 --follows N 同样不放概率（关注是最敏感的动作，给了数字就按数字来）
          /**
           * 没显式给额度时：概率 = 剩余额度 / 剩余条数，剩余条数不够分时必做 ——
           * 口径就是 `src/warmup.js` 的 `shouldAct`（那边 `left <= rem` 直接 return true），
           * 好处是额度一定会在整轮里摊着花掉，而不是"开头连点两个、后面再也不点"或"一个都没花"。
           * 2026-12-19：原式 `Math.min(0.75, followBudget / (stRemain*2) * 2)` 在额度=2、剩 30 条时
           * 只有 ~6.7%，再被 0.75 削一刀，配合恒为 0 的额度就是"永远不关注"；现在额度≥1 时
           * 概率随条数递减、剩 1~2 条时必中，额度能花完。
           */
          const p = FOLLOWS >= 0 ? 1 : Math.min(1, followBudget / Math.max(1, stRemain));
          if (rng() < p) {
            followBudget -= 1;
            const r = await clickAndVerify(page, st.followBtn, async () => {
              const now = await page.evaluate(READ_STATE).catch(() => null);
              return !!(now && !now.followBtn);
            }, { what: '关注' });
            if (r.ok) { actions.push('follow'); record.follows += 1; console.log('   ➕ 关注作者'); }
            else console.log(`   ⚠️ 关注没确认到变化（${r.why}），按已尝试计`);
          }
        }
      }

      const key = pre ? (pre.mediaKey || pre.shortcode || pre.url) : '';
      record.videos.push({ played: true, watchedSec, actions, key });
      if (key) lastKey = key;

      const leftMin = Math.round((budgetMs - (Date.now() - startedAt)) / 60000);
      console.log(`   ▶️ 第 ${record.videos.length} 条 ${key ? `[${String(key).slice(0, 12)}]` : ''}：看 ${watchedSec} 秒`
        + `${actions.length ? ` · ${actions.join('+')}` : ''}（还剩约 ${leftMin} 分钟）`);

      const mv = await nextReel(page, key);
      if (mv.moved) stuckStreak = 0;
      else console.log('   ⚠️ 翻页后内容没变（可能卡住）');
    }
    /*
     * 即时采集（2026-12-10）：窗口还开着、下一个动作就是关窗，顺手把数据抓一次。
     *
     * ⚠️ 两个坑（复审 reviewer3 抓到的，别改回去）：
     *   1. 这一行必须在 **try 块末尾**（循环之后、catch 之前）。
     *      放到 `} finally {` 前面看着也一样，实际会落进 catch —— 于是成功路径永远不采集，
     *      异常路径反而去采集。
     *   2. ins 脚本**没有 `log` 函数**（全篇用 console.log），这里必须直接传 console.log，
     *      传 `log` 会 ReferenceError，把原本要报的异常顶掉。
     */
    await collectAndLog(page, console.log, { env, dry: DRY });
  } catch (e) {
    record.problems.push(String(e.message || e));
    // 异常必须体现在判定里：否则"看了 3 条然后炸了"会被报成「正常完成」
    record.endedEarly = `异常终止：${e.message}`;
    console.log(`  ❌ 异常: ${e.message}`);
  } finally {
    if (page) { try { await closeFoxPage(env, BASE); } catch { /* ignore */ } }
  }

  record.finishedAt = nowIso();
  record.durationSec = Math.round((Date.now() - startedAt) / 1000);
  const played = record.videos.filter((v) => v.played);
  record.summary = {
    videos: played.length,
    watchedSec: played.reduce((s, v) => s + v.watchedSec, 0),
    likes: record.likes,
    follows: record.follows,
  };

  // 判定：一条都没播 = 这轮白跑，要明确报出来（不能记成"养成了"）
  /**
   * ⚠️ 「一条视频都没播起来」太空了（2026-11-15 祥哥：「鼠标放在上面要显示真实原因」）。
   * 真实的失败原因在 `record.problems` 里（比如「账号被平台要求验证…」），
   * 但原来只把泛泛的那句写进 verdict，于是界面 chip 的悬停提示只说"没播起来"，
   * 看不出是**账号要人机验证**还是脚本坏了。现在把第一条具体原因拼上去。
   */
  if (played.length === 0) {
    record.ok = false;
    // 提炼成一句人话（原始异常长达 200 字，塞进 chip 的悬停提示没人看得完）
    let why = Array.isArray(record.problems) && record.problems.length
      ? String(record.problems[0]).split('\n')[0]
      : '';
    if (/账号被平台要求验证|Confirm you'?re human/i.test(why)) why = '账号被平台要求验证，要去 Ins App 过验证';
    else if (/未登录|没有 sessionid|not logged in/i.test(why)) why = '未登录（cookie 里没有 sessionid）';
    else if (/NS_BINDING_ABORTED|NS_ERROR_ABORT|导航被中断/i.test(why)) why = '页面加载被中断（重试后仍失败）';
    else why = why.slice(0, 60);
    record.verdict = why ? `一条视频都没播起来（${why}）` : '一条视频都没播起来';
  } else if (record.endedEarly) {
    record.ok = played.length > 0;
    record.verdict = `部分完成（提前结束：${record.endedEarly}）`;
  } else {
    record.ok = true;
    record.verdict = '正常完成';
  }

  console.log(`  📋 ${env}：看 ${record.summary.videos} 条 / 共 ${record.summary.watchedSec} 秒`
    + ` · 赞 ${record.summary.likes} · 关注 ${record.summary.follows} —— ${record.verdict}`);
  return record;
}

/* ───────────── 主流程 ───────────── */
function resolveEnvs() {
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(CFG_PATH, 'utf8')); } catch { cfg = {}; }
  const ins = (cfg.accounts || []).filter((a) => String(a.platform || '').toLowerCase() === 'instagram');
  if (ONLY) return ins.filter((a) => String(a.bitEnvId || a.browserEnv || a.name).toUpperCase() === ONLY);
  if (ACCOUNTS.length) {
    return ins.filter((a) => ACCOUNTS.includes(String(a.bitEnvId || a.browserEnv || a.name).toUpperCase()));
  }
  return ins;
}

async function main() {
  // 数据目录没设会静默写到代码目录（界面看不到、顺手采数全跳过），先自检说清楚
  warnIfDataDirUnset();
  // 定时那轮在跑 → 别从命令行抢环境（2026-11-16 19:54 事故）
  const guard = checkScheduledRound(DATA);
  if (!guard.ok) {
    console.error(`⏭️ ${guard.message}`);
    process.exit(3);
  }
  const list = resolveEnvs();
  if (!list.length) {
    console.error(ONLY || ACCOUNTS.length
      ? `没找到匹配的 Ins 账号（--only ${ONLY || ACCOUNTS.join(',')}）`
      : '配置里没有 instagram 账号（先在「账号」页加，平台选 Instagram）');
    process.exit(1);
  }

  console.log(`Instagram 养号：${list.length} 个号${DRY ? '（演练模式：只看不点）' : ''}`);
  const results = [];
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    const env = String(a.bitEnvId || a.browserEnv || a.name).toUpperCase();
    // 2027-01-01：用户点了「停止这一轮」→ 当前号已养完，剩下的号一个都不再开（温和停）
    if (stopRequestedByUser()) {
      const rest = list.slice(i).map((x) => String(x.bitEnvId || x.browserEnv || x.name).toUpperCase());
      console.log(`⏹️ 收到停止：当前号已养完，剩下的 ${rest.length} 个号这轮不养了（${rest.join(', ')}）`);
      break;
    }
    const minutes = pickMinutes();
    // Reels 平均约 20 秒/条 → 每分钟 3 条，下限仍是 12 条
    MAX_VIDEOS = videosCapFor(minutes, VIDEOS_EXPLICIT, { perMinute: 3, floor: 12 });
    /**
     * 环境抖动重跑一次（审计 P1-5 + 2026-11-15 真机补充）。
     *
     * ⚠️ Ins 的 `warmOne()` 会把异常**吞掉**写成记录（`record.endedEarly='异常终止：…'`）再返回，
     * 所以只包 `withOneRetry(() => warmOne())` 永远看不到异常 —— 21:14 那轮 INS10
     * `Browser did not respond: timed out` 一次机会都没重试。现在把"软失败"也当异常重试。
     */
    const softFail = (r) => !!r && r.ok === false
      && /Browser did not respond|timed out|NS_ERROR|已断开|连接被重置|ECONNRESET|socket hang up|未登录|没有 sessionid/i
        .test(String(r.error || (r.problems && r.problems[0]) || ''));
    const attempt = await withOneRetry(async () => {
      const r = await warmOne(env, minutes, a);
      if (softFail(r)) throw new Error(String(r.error || (r.problems && r.problems[0]) || '环境异常'));
      return r;
    }, {
      gapMs: 20000,
      onBeforeRetry: (e) => console.log(`  ↻ ${env} 第一次没成（${String(e.message).slice(0, 60)}），20 秒后重试一次`),
      sleep,
    });
    if (attempt.value) results.push(attempt.value);
    else {
      /**
       * 兜底对象必须自带 verdict。
       *
       * 2026-12-30 21:26 实机（A 机）：INS04 / INS06 都因 `Page.goto: NS_ERROR_NET_RESET` 重试后仍失败，
       * 汇总行打出来是 `❌ INS06  undefined  看 0 条/0 秒 · 赞 0 · 关注 0` —— 原因只进了 problems，
       * 界面上那行字变成了 undefined，等于把真实原因吞掉（和 12-27「槽吞账号失败」同一类问题）。
       */
      const why = String((attempt.lastError && attempt.lastError.message) || '').split('\n')[0].slice(0, 60);
      results.push({
        env,
        platform: 'instagram',
        ok: false,
        error: attempt.lastError && attempt.lastError.message,
        verdict: why ? `一条视频都没播起来（${why}）` : '一条视频都没播起来',
        summary: { videos: 0, watchedSec: 0, likes: 0, follows: 0 },
        problems: [String(attempt.lastError && attempt.lastError.message || '')],
      });
    }
    const gapSec = GAP_RANGE
      ? Math.round(GAP_RANGE[0] + Math.random() * (GAP_RANGE[1] - GAP_RANGE[0]))
      : GAP_SEC;
    if (gapSec > 0 && i < list.length - 1) {
      console.log(`  ⏳ 等 ${gapSec} 秒再养下一个...`);
      await sleep(gapSec * 1000);
    }
  }

  // 证据：文件名带平台，绝不和 TikTok 那份混（用户要求平台分开）
  const file = path.join(OUT_DIR, `${stamp()}-instagram.json`);
  const payload = {
    platform: 'instagram',
    at: nowIso(),
    dryRun: DRY,
    total: results.length,
    ok: results.filter((r) => r.ok).length,
    results,
  };
  fs.writeFileSync(file, JSON.stringify(payload, null, 2), 'utf8');

  console.log('\n════════ 汇总 ════════');
  for (const r of results) {
    const icon = r.ok ? '✅' : '❌';
    console.log(`${icon} ${r.env}  ${r.verdict}  看 ${r.summary.videos} 条/${r.summary.watchedSec} 秒 · 赞 ${r.summary.likes} · 关注 ${r.summary.follows}`);
  }
  const okCount = results.filter((r) => r.ok).length;
  console.log(`\n合计：成功 ${okCount}/${results.length}`);
  console.log(`证据：${file}`);

  if (okCount === 0) process.exit(1);
  /**
   * 部分完成用 **4**，不是 3（2026-11-15 修的一个真误报）。
   *
   * `scheduler.js` 的退出码约定：
   *   0 = 成功 · 1 = 失败 · 2 = 数据不足 · **3 = 发布未确认** · **4 = 养号部分完成**
   * 这里原来写 3，于是"1 个号成功、2 个号要人机验证"这种正常的部分完成，
   * 被调度器当成"点了发布按钮但没确认公开"，日志冒出
   * `⚠️ 养号 未确认：已点击发布按钮但无法确认公开（…请到 TikTok 后台核对）` —— 养号根本不发布。
   */
  if (okCount < results.length) process.exit(4);   // 部分完成：调度器按 code 4 处理
  process.exit(0);
}

const isMain = process.argv[1] && process.argv[1].includes('ins-warmup');
if (isMain) {
  main().catch((e) => {
    console.error('\n❌ 养号失败:', e && e.stack ? e.stack : e);
    process.exit(1);
  });
}

export { warmOne, READ_STATE, pickMinutes };
