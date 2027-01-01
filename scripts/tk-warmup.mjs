/**
 * 自动养号：像人一样刷 TikTok（看视频、点赞、收藏、关注），到点自动关浏览器、换下一个号。
 *
 * 设计口径（2026-10-22 与用户确认）：
 *  - **一次只开一个环境**（用户只有 1 个出口 IP，并发 = 自己举报自己）；
 *  - **不评论**（默认；评论是最容易被判 spam 的动作）；
 *  - 每条视频的观看时长 8~25 秒随机；点赞 2~4 / 收藏 0~2 / 关注 0~1 是**每号每次的硬上限**；
 *  - 动作点完必须**读回状态**（`aria-pressed`）才算数，点不中不假装成功；
 *  - 到设定时长就关浏览器，休眠一小会儿再开下一个账号。
 *
 * 为什么必须"点开视频"：实测（2026-10-22 TK01）首页 /foryou 的 <video> 全是 `paused:true`，
 * 自动播放被 Firefox 策略拦住；点开后的播放页 `paused:false` 且 `currentTime` 真实前进。
 * 所以养号靠"点开 → 确认在播 → 看一会儿 → 往下翻下一条"驱动，而不是干等首页自动播。
 *
 * 用法：
 *   node scripts/tk-warmup.mjs --only TK01 --minutes 10          # 养一个号
 *   node scripts/tk-warmup.mjs --accounts 01,02 --minutes 10      # 串行养两个号
 *   node scripts/tk-warmup.mjs --only TK01 --minutes 3 --dry-run  # 只看不点（不点赞/不关注）
 */
import fs from 'fs';
import path from 'path';
import { openFoxPage, closeFoxPage } from '../src/collector/foxpw.js';
// 即时采集：关窗前顺手把这个号的数据抓一次（不开窗、不清窗，2026-12-10）
import { collectAndLog } from '../src/collector/quick.js';
import { withOneRetry } from '../src/warmup-retry.js';
// 互斥闸门：定时那轮在跑时别从命令行再起一个（会关掉它正在用的浏览器）
import { checkScheduledRound } from '../src/warmup-guard.js';
import { dataPath, resolveDataDir, warnIfDataDirUnset } from '../src/paths.js';
// 命令行养号也要在首页「已完成任务」里留一条记录（老板 2026-12-10 要的：
// 以前只有界面/调度器发起的轮次写 data/runs，命令行跑的只能看日志，界面一片空白）
import { buildRunRecord, writeRunRecord, shouldWriteOwnRunRecord, RUNS_REL } from '../src/scheduled-run.js';
// 搜索词库：界面可自定义 + 多赛道预设（2026-12-10 从硬编码里抽出来）
import { DEFAULT_KEYWORDS, parseKeywords } from '../src/warmup-keywords.js';
// 评论词库（2026-12-16 老板：「账号很多要长期养号，不要重复」「不要写死预填，加个页面自己改」）。
// 词库和"说过哪句"的记录都直接读数据目录里的配置文件 —— 不走命令行参数：
// 多行中文过命令行会被转义、截断，还会在进程列表里露出来。
import { DEFAULT_COMMENTS, parseComments } from '../src/warmup-comments.js';
import { consumeComment } from '../src/warmup-comments-state.js';
import { readWarmupDefaults } from '../src/warmup-defaults.js';
import {
  WARMUP_DEFAULTS, planWatchSeconds, planBudgets, shouldAct, actionRegistered, toastRegistered, judgeWarmupRun, summarizeWarmup,
  planAccountMinutes,
  videosCapFor,
  searchEnabled,
} from '../src/warmup.js';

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
// 预算类参数必须能接受 0（"这次一个赞都别点"）。
// 2026-10-29 实测：`--favorites 1 --likes 0` 里那个 0 被上面的 `v > 0` 挡掉 →
// 悄悄退回默认 2~4 个赞，命令看着生效、其实没生效（同 planBudgets 那个 undefined 坑）。
const num0 = (k, d) => {
  const raw = val(k, '');
  if (raw === '') return d;                        // 没给这个参数 → 用默认
  const v = Number(raw);
  return Number.isFinite(v) && v >= 0 ? v : d;
};

const DRY = has('--dry-run') || has('--no-actions');
// 每个账号养多久：
//   固定写法  --minutes 10        （老参数，仍兼容）
//   随机写法  --minutes-min 8 --minutes-max 15   （界面「随机/号」用的就是这条）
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
const MINUTES = Math.round((MINUTES_RANGE[0] + MINUTES_RANGE[1]) / 2);   // 只用于文案里的"大约"
const ONLY = (val('--only') || '').toUpperCase();
const ACCOUNTS = (val('--accounts') || '').split(',').map((s) => s.trim()).filter(Boolean);
// 条数上限随分钟数放大（2026-11-16：固定 40 条让 15~30 分钟的号只跑 9~10 分钟就收工）
const VIDEOS_EXPLICIT = num('--videos', 0);
let MAX_VIDEOS = VIDEOS_EXPLICIT > 0 ? VIDEOS_EXPLICIT : WARMUP_DEFAULTS.videosMax;
// 刷几条视频回搜索页换一次词（老板 2026-12-10 要求可调：想稳一点就调大，想覆盖词多一点就调小）
const SEARCH_EVERY = (() => {
  // 「显式传 0」和「没传」必须分开：num() 把 ≤0 当无效值退回默认（返回 0），
  // 再写 `|| 默认` 就把 0 兜成了 3 —— 界面填 0（关搜索）永远传不进来。
  // 所以这里按 argv 有没有这个参数分支，0 原样保留。
  const given = (k, fallback) => {
    const raw = val(k, '');
    if (raw === '') return fallback;
    const v = Number(raw);
    return Number.isFinite(v) && v >= 0 ? v : fallback;
  };
  const lo = given('--search-every-min', WARMUP_DEFAULTS.searchEvery[0]);
  const hi = given('--search-every-max', WARMUP_DEFAULTS.searchEvery[1]);
  // 两端都 ≤0 = 关搜索（老板 2026-12-16：默认纯推荐页刷）。要原样返回 0/0，
  // 不能像以前那样夹到 1 —— 夹成 1 等于看完每条都跳一次搜索页。
  if (!(lo > 0) && !(hi > 0)) return [0, 0];
  return [Math.max(1, Math.min(lo, hi)), Math.max(1, Math.max(lo, hi))];
})();
const SEARCH_ON = searchEnabled(SEARCH_EVERY);
// 两个号之间歇多久（秒）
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

/**
 * 养号总截止时间（2026-12-14 老板要求）。
 *
 * 痛点：原来只有「每号几分钟」，没有「养到几点停」。12 个号 × 15~20 分钟
 * （再加号间息）≈ 303 分钟，16:28 一开就跑到 21:30 —— 老板要「跑到下午 6 点」根本做不到，
 * 只能人工 kill，而 kill 掉之后整轮成果（证据文件/台账）全都落不了盘。
 *
 * `--end-before 18:00`：到点就不再**开下一个号**（当前这个号会正常跑完收尾，不强杀）。
 * 不给这个参数 = 老行为（跑到账号名单走完或预算耗尽）。
 */
const END_BEFORE = (() => {
  const raw = String(val('--end-before') || '').trim();
  const m = /^(\d{1,2}):(\d{2})$/.exec(raw);
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (!(hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59)) return null;
  return { hh, mm, text: `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}` };
})();
/** 今天的截止时刻（毫秒）；没设截止则返回 Infinity */
function endBeforeMs() {
  if (!END_BEFORE) return Infinity;
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate(), END_BEFORE.hh, END_BEFORE.mm, 0, 0).getTime();
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rng = Math.random;
const nowIso = () => new Date().toISOString();

/** 读当前视口里那一条视频的状态（真正在播的那条） */
const READ_VIDEO = () => {
  const vis = [...document.querySelectorAll('video')].map((v) => {
    const r = v.getBoundingClientRect();
    const cx = r.x + r.width / 2;
    const cy = r.y + r.height / 2;
    return {
      inView: cx > 0 && cx < innerWidth && cy > 0 && cy < innerHeight && r.width > 100,
      paused: v.paused,
      t: Math.round(v.currentTime * 10) / 10,
      dur: Number.isFinite(v.duration) ? Math.round(v.duration) : null,
      muted: v.muted,
      cx: Math.round(cx),
      cy: Math.round(cy),
    };
  });
  const idx = vis.findIndex((x) => x.inView);
  const v = vis[idx >= 0 ? idx : 0] || null;
  // 给"当前这条视频"取个指纹：用来确认翻页真的换了内容。
  // ⚠️ 2026-10-29 踩到：以前用 `item.innerText.slice(0, 50)`，而 TikTok 的卡片正文
  // 大量以「CapCut · Try this template…」这种模板文案开头 → 不同视频的指纹一模一样，
  // 于是 4 个号被误报「看了 21 条只出现 5 种不同视频，翻页多半没生效」。
  // 视频地址里的 id 才是真正唯一的；拿不到才退回「作者 + 更长的正文」。
  let key = '';
  if (v) {
    const el = [...document.querySelectorAll('video')][idx >= 0 ? idx : 0];
    const item = el && el.closest('[data-e2e="recommend-list-item-container"]');
    const src = String((el && (el.currentSrc || el.src)) || '');
    // ① 卡片里的 `/@user/video/<id>` 链接最可靠（TikTok 的播放器 src 常是 blob:，取不到 id）
    const link = item && item.querySelector('a[href*="/video/"]');
    const lm = link ? String(link.getAttribute('href') || '').match(/\/video\/(\d+)/) : null;
    if (lm) key = `v${lm[1]}`;
    // ② 视频地址里的 id
    if (!key) {
      const m = src.match(/\/video\/(\d+)/) || src.match(/\/([0-9a-f]{16,})\./i) || src.match(/\/([A-Za-z0-9_-]{16,})\?/);
      if (m) key = `v${m[1]}`;
    }
    // ③ blob 地址：每条视频的 UUID 都不同，足够用来判断"页面有没有翻过去"
    //    ⚠️ 2026-10-30 实测 TK05：src 全是 `blob:https://www.tiktok.com/<uuid>`，
    //    ①② 都拿不到 → 指纹退化成常量 `|` → nextVideo 每次都说"没换内容"，
    //    于是 10 分钟只看了 2 种视频、被误判成"翻页没生效"。
    if (!key) {
      const bm = src.match(/^blob:https?:\/\/[^/]+\/([0-9a-f-]{8,})/i);
      if (bm) key = `b${bm[1].replace(/-/g, '').slice(0, 10)}`;
    }
    // ④ 最后才退回「作者 + 正文」。两边都空就**明确记成空**，别写成一个假的常量 `|`
    if (!key && item) {
      const a = item.querySelector('a[href^="/@"]');
      const author = a ? String(a.getAttribute('href') || '') : '';
      const txt = (item.innerText || '').replace(/\s+/g, ' ').slice(0, 80);
      if (author || txt) key = `${author}|${txt}`;
    }
  }
  return {
    video: v ? { ...v, key, sig: String(([...document.querySelectorAll('video')][idx >= 0 ? idx : 0] || {}).currentSrc || '') } : null,
    count: vis.length,
    atBottom: innerHeight + scrollY >= document.body.scrollHeight - 200,
  };
};

/** 读动作按钮（点赞/收藏/关注）的位置与状态 */
const READ_ACTIONS = () => {
  const pick = (sel) => {
    for (const el of document.querySelectorAll(sel)) {
      const r = el.getBoundingClientRect();
      const cx = r.x + r.width / 2;
      const cy = r.y + r.height / 2;
      if (cx > 0 && cx < innerWidth - 20 && cy > 0 && cy < innerHeight && r.width > 8) {
        /**
         * 2026-12-16：加命中校验（真机实证）。
         *
         * TikTok 的合规横幅「Changes to our Terms On 25 Jul」「Privacy Policy update
         * We're up」浮在页面底部，正好压在点赞按钮上。原来只判「在视口内」就直接
         * 把鼠标按下去，点击落在横幅上 → aria-pressed 当然不变 → 判「没点成功」。
         * 22:07~23:53 那轮真机数据：点赞 57 次尝试只成 5 次（8.8%），其中 11 次
         * 日志里明明白白跟着横幅文本（TK06 7 次、TK08 4 次）。
         *
         * `elementFromPoint` 拿到的是**最上层**元素，不是自己就是被挡住了。
         * covered 非空时调用方先关横幅再点，别浪费一次动作尝试。
         */
        const hit = document.elementFromPoint(cx, cy);
        const self = hit && (hit === el || el.contains(hit) || hit.contains(el));
        const covered = self
          ? ''
          : String((hit && (hit.textContent || hit.className || '')) || 'null').replace(/\s+/g, ' ').trim().slice(0, 40);
        return {
          cx: Math.round(cx), cy: Math.round(cy),
          pressed: el.getAttribute('aria-pressed'),
          label: String(el.getAttribute('aria-label') || '').split('\n')[0].slice(0, 30),
          // 收藏按钮没有 aria-pressed（2026-10-23 实测），只能靠「计数 / aria-label / class」有没有变
          count: String(el.innerText || '').replace(/[^\d.KkMm\u4e07]/g, '').slice(0, 12),
          cls: String(el.className || '').slice(0, 40),
          covered,
        };
      }
    }
    return null;
  };
  // 2026-12-14：选择器加备用档。
  // 12-14 16:28 那轮 TK01 看了 38 条 / 557 秒、一个动作都没做，日志报「读不到点赞/收藏/关注按钮」
  // —— TikTok 在部分环境把 `data-e2e` 换成了别的值（A/B 分流），单一选择器就整轮瞎掉。
  // 每一档都按「先旧后新、先精确后模糊」的顺序试，命中即用。
  return {
    like: pick('[data-e2e="like-icon"]')
      || pick('[data-e2e="like-button"]')
      || pick('[data-e2e="browse-like-icon"]')
      || pick('[aria-label*="like" i][role="button"]'),
    favorite: pick('[data-e2e="favorite-icon"]')
      || pick('[data-e2e="favorite-button"]')
      || pick('[data-e2e="browse-favorite-icon"]')
      || pick('[aria-label*="favorite" i][role="button"]'),
    follow: pick('[data-e2e="feed-follow"]')
      || pick('[data-e2e="follow-button"]')
      || pick('[aria-label*="follow" i][role="button"]'),
  };
};

/** 读页面刚弹的提示条（收藏/关注成功时只有它有反应，见 src/warmup.js#toastRegistered） */
const READ_TOAST = () => {
  const out = [];
  for (const sel of ['[role="alert"]', '.TUXToast', '[class*="Toast"]', '[class*="toast"]']) {
    for (const el of document.querySelectorAll(sel)) {
      const t = String(el.innerText || '').replace(/\s+/g, ' ').trim();
      if (t && t.length > 2) out.push(t.slice(0, 80));
    }
  }
  return [...new Set(out)].join(' | ');
};

/**
 * 关掉挡在页面上的合规横幅（Terms / Privacy Policy / Cookie 同意条）。
 *
 * 2026-12-16：与 pick() 的 covered 校验配套。横幅通常只有一个「Accept / Got it / 同意」
 * 按钮，点掉之后页面主体才重新可点。返回点掉的按钮文字（空串 = 没找到）。
 */
const CLOSE_BANNER = () => {
  const pat = /^(accept(\s+all)?|i\s+agree|agree(\s+to\s+all)?|got\s+it|ok(ay)?|allow(\s+all)?|同意|接受|我知道了|知道了|关闭)$/i;
  for (const el of document.querySelectorAll('button, [role="button"], a[role="button"]')) {
    const t = String(el.textContent || '').replace(/\s+/g, ' ').trim();
    if (!t || t.length > 24 || !pat.test(t)) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 8 || r.height < 8) continue;
    const cx = r.x + r.width / 2;
    const cy = r.y + r.height / 2;
    if (cx <= 0 || cx >= innerWidth || cy <= 0 || cy >= innerHeight) continue;
    el.click();
    return t;
  }
  return '';
};

/** 点一下并读回（点赞看 aria-pressed；收藏/关注还要看页面提示条） */
/**
 * 清掉盖在互动按钮上的弹层遮罩。
 *
 * 2026-12-22 真机（TK56 那轮）：日志出现
 * `按钮被「css-1sfd75m-5b89d02d--DivModalMask e1mts」遮挡` ——
 * 那是 TikTok 模态弹窗的全屏遮罩层（登录/引导弹窗），不是页头合规横幅，
 * 所以 CLOSE_BANNER 找不到 Accept 按钮就直接判失败，每条视频白丢一次额度。
 *
 * 三级兜底，每级都**回读 covered 是否真的没了**，没效果才进下一级：
 *   1) Esc —— 弹窗通用关闭键，无副作用
 *   2) 点遮罩外 —— modal 点面板外即关；优先点 elementFromPoint 判定为遮罩的角落
 *       （先点遮罩本身，才不会误点视频导致暂停；没有遮罩类名时再退回四角）
 *   3) 刷新 —— 前两级都清不掉说明页面已经卡死，重开比在坏页面上继续刷强
 *
 * 为什么先 Esc 不先点外：点外需要一个"确定落在遮罩上"的坐标；若遮罩只盖住按钮
 * 附近、页面左上是正文，点击会落到视频上（等于点了个暂停）。Esc 没有这个副作用。
 *
 * @returns {Promise<string>} 生效的那一级（'' = 三级都没清掉）
 */
async function clearOverlay(page) {
  const leftOver = async () => {
    const st = await page.evaluate(READ_ACTIONS).catch(() => null);
    if (!st) return '__nostate__';
    for (const k of ['like', 'favorite', 'follow']) {
      if (st[k] && st[k].covered) return st[k].covered;
    }
    /**
     * 复审第 4 条：三个按钮全读不到，说明**已经不是播放页**了（Esc 把页面退走、
     * 或页面被换掉），不能当成「遮罩清干净了」—— 原来这里返回空串，
     * clearOverlay 会误报 Esc 成功，于是跳过后面两级，登录墙/白页原样留着。
     */
    if (!st.like && !st.favorite && !st.follow) return '__gone__';
    return '';
  };
  const href = async () => page.evaluate(() => String(location.href || '')).catch(() => '');

  /**
   * 1) Esc —— 但要防它把播放页一起退掉。
   *
   * 这个文件里 `closeCommentPanel` 的注释（2026-11 之前记的）明说
   * 「不用 Escape，有的版本会把播放页退掉，退回推荐页等于丢了当前会话」。
   * 那条结论针对的是**关评论面板**，而弹层遮罩只有 Esc 能一键收；
   * 不能因为怕就不试，改成「打完立刻比对地址，退掉了就连回去」。
   */
  const urlBefore = await href();
  await page.keyboard.press('Escape').catch(() => {});
  await page.waitForTimeout(500);
  const urlAfterEsc = await href();
  if (urlBefore && urlAfterEsc && urlAfterEsc !== urlBefore) {
    log(`   ↩️ Esc 把页面退掉了（${urlAfterEsc}），先连回原地址`);
    await page.goto(urlBefore, { waitUntil: 'commit' }).catch(() => {});
    await page.waitForTimeout(2500);
    // 连回去是「落地页」状态：视频没在播、卡片没点开，后面 watchFor 会读不到 <video>
    // 而白记一条 played:false —— 所以补一次「点开第一条」。
    await openFeedAndPlay(page).catch(() => {});
    // 复审记录的瑕疵：重连后不判一次就直接落到「点遮罩外」那级，
    // 会白点一个角、还把成功记成「点遮罩外」，事后看日志会以为 Esc 没用。
    const leftAfterReconnect = await leftOver();
    if (!leftAfterReconnect) return 'Esc（退回后已连回原地址）';
  } else {
    const leftAfterEsc = await leftOver();
    if (!leftAfterEsc) return 'Esc';
  }
  let left = await leftOver();

  // 2) 点遮罩外
  const spots = await page.evaluate(() => {
    const pts = [
      [12, 12], [innerWidth - 12, 12], [12, innerHeight - 12], [innerWidth - 12, innerHeight - 12],
    ];
    return pts.map(([x, y]) => {
      const el = document.elementFromPoint(x, y);
      const cls = el ? String(el.className || '').slice(0, 40) : '';
      return { x, y, cls, isMask: /ModalMask|Mask|Overlay|modal/i.test(cls) };
    });
  }).catch(() => []);
  for (const p of spots.filter((s) => s.isMask).concat(spots)) {
    await page.mouse.click(p.x, p.y).catch(() => {});
    await page.waitForTimeout(400);
    left = await leftOver();
    if (!left) return `点遮罩外(${p.x},${p.y})`;
  }

  // 3) 刷新
  await page.reload({ waitUntil: 'commit' }).catch(async () => {
    await page.goto('https://www.tiktok.com/foryou?lang=en', { waitUntil: 'commit' }).catch(() => {});
  });
  await page.waitForTimeout(3000);
  await dismissNotices(page).catch(() => {});
  await openFeedAndPlay(page).catch(() => {});
  left = await leftOver();
  return left ? '' : '刷新页面';
}

async function clickAndVerify(page, kind, before, deadlineMs = 4000) {
  /**
   * 2026-12-16：被合规横幅压住时，先把横幅关掉、重新取一次按钮坐标再点。
   * 直接点只会落在横幅上 —— 真机 11 次实证（TK06 的 Terms 条、TK08 的 Privacy 条）。
   */
  if (before && before.covered) {
    const closed = await page.evaluate(CLOSE_BANNER).catch(() => '');
    if (closed) {
      log(`   🚧 关掉遮挡的横幅「${closed}」，重新取按钮位置再点`);
      await sleep(500);
    } else {
      // 不是合规横幅 → 大概率是模态弹窗遮罩（2026-12-22 的 DivModalMask），走三级兜底
      log(`   🧱 按钮被「${before.covered}」挡住，先清弹层（Esc → 点外面 → 刷新）`);
      const how = await clearOverlay(page);
      if (!how) {
        return { ok: false, why: `按钮被「${before.covered}」遮挡，Esc/点外面/刷新都没清掉` };
      }
      log(`   🚪 弹层清掉了（${how}）`);
    }
    const st2 = await page.evaluate(READ_ACTIONS).catch(() => null);
    if (!st2 || !st2[kind]) {
      return { ok: false, why: `清掉遮挡后仍读不到 ${kind} 按钮` };
    }
    if (st2[kind].covered) {
      return { ok: false, why: `清掉遮挡后 ${kind} 按钮仍被「${st2[kind].covered}」压着` };
    }
    before = st2[kind];
  }
  try {
    await page.mouse.move(before.cx, before.cy);
    await sleep(120 + rng() * 260);
    await page.mouse.click(before.cx, before.cy);
  } catch (e) {
    return { ok: false, why: `点击失败: ${e.message}` };
  }
  const t0 = Date.now();
  let lastToast = '';
  while (Date.now() - t0 < deadlineMs) {
    await sleep(400);
    const st = await page.evaluate(READ_ACTIONS).catch(() => null);
    if (st) {
      const cur = st[kind];
      // 判据统一放在 src/warmup.js#actionRegistered（有单测），脚本里不再各写一套
      const v = actionRegistered(kind, before, cur);
      if (v.ok) return v;
    }
    // 收藏按钮的 aria-label / 计数点完不变（2026-10-29 真机实测），只能靠提示条
    lastToast = await page.evaluate(READ_TOAST).catch(() => '') || lastToast;
    const vt = toastRegistered(kind, lastToast);
    if (vt && vt.ok) return vt;
  }
  return { ok: false, why: lastToast ? `没读到状态变化（页面提示：「${lastToast.slice(0, 30)}」）` : '没读到状态变化' };
}

// ────────────────────────── 评论（2026-12-16）──────────────────────────

/**
 * 读评论面板：输入框在哪、列表里都有哪些话。
 *
 * 选择器没有官方文档，TikTok 还会 A/B 分流，所以跟 READ_ACTIONS 同一个套路：
 * 每层都给备用档，命中即用。全部落空就返回 input:null，调用方按"发不出去"处理。
 */
const READ_COMMENT_PANEL = () => {
  const findInput = () => {
    for (const sel of [
      '[data-e2e="comment-input"] [contenteditable="true"]',
      '[data-e2e="comment-input"] textarea',
      'div[contenteditable="true"][data-e2e*="comment"]',
      '[data-e2e="comment-input"]',
      '.public-DraftEditor-content',
      'div[contenteditable="true"][role="textbox"]',
      'div[contenteditable="true"]',
      'textarea[placeholder*="comment" i]',
      'textarea[placeholder*="评论"]',
    ]) {
      for (const el of document.querySelectorAll(sel)) {
        const r = el.getBoundingClientRect();
        if (r.width < 60 || r.height < 14) continue;
        if (r.top < 0 || r.top > innerHeight - 10) continue;
        return {
          sel, tag: el.tagName,
          cx: Math.round(r.x + r.width / 2),
          cy: Math.round(r.y + r.height / 2),
        };
      }
    }
    return null;
  };
  const items = [];
  for (const el of document.querySelectorAll(
    '[data-e2e="comment-level-1"], [data-e2e*="comment-item"], p[class*="CommentText"], [class*="DivCommentContent"]'
  )) {
    const t = String(el.innerText || '').replace(/\s+/g, ' ').trim();
    if (t) items.push(t.slice(0, 120));
  }
  const input = findInput();
  return { input, items: items.slice(-40), open: !!input || items.length > 0 };
};

/** 读输入框里现在有什么字（判断"到底吃进去没有"） */
const READ_COMMENT_INPUT = () => {
  for (const sel of [
    '[data-e2e="comment-input"] [contenteditable="true"]',
    '[data-e2e="comment-input"] textarea',
    '[data-e2e="comment-input"]',
    'div[contenteditable="true"]',
    'textarea[placeholder*="评论"]',
  ]) {
    const el = document.querySelector(sel);
    if (!el) continue;
    const t = String(el.innerText || el.value || '');
    if (t !== undefined) return t;
  }
  return '';
};

/**
 * 关掉评论面板。
 *
 * 必须关：面板盖在视频上，不关的话下一条 `nextVideo` 推不动，整轮会卡在第一条上。
 * 不用 Escape —— Escape 在有的版本里会把播放页一起退掉，退回推荐页等于丢了当前会话。
 * 先找面板自己的关闭按钮，找不到就再点一次评论图标收起来。
 */
async function closeCommentPanel(page) {
  await page.evaluate(() => {
    for (const sel of ['[data-e2e="comment-close"]', '[aria-label*="close" i][role="button"]', '[class*="DivCommentClose"]']) {
      const el = document.querySelector(sel);
      if (el) { el.click(); return; }
    }
    for (const sel of ['[data-e2e="browse-comment-icon"]', '[data-e2e="comment-icon"]']) {
      const el = document.querySelector(sel);
      if (el) { el.click(); return; }
    }
  }).catch(() => {});
  await sleep(400);
}

/**
 * 发一条评论，并且**真的确认发出去了**才算成功。
 *
 * 流程按真人顺序走：开面板 → 停一下 → 逐字打（每字 60~150ms）→ 停一下 → 点发送 → 看列表里有没有。
 *
 * 为什么判据用"列表里出现这段文字"而不是"发送按钮变灰/输入框清空"：
 * 输入框清空可能只是被平台拦了，按钮变灰可能只是 JS 状态；只有内容真出现在评论列表里，
 * 才说明这条评论落了地。读不到就当没发成功 —— 跟 `clickAndVerify` 一个口径。
 *
 * @returns {{ok:boolean, why:string}}
 */
async function postComment(page, text) {
  const want = String(text || '').trim();
  if (!want) return { ok: false, why: '没有可用的评论内容' };

  // 1) 开面板（被合规横幅挡住的入口不算命中，跟 READ_ACTIONS 的 covered 校验同一个道理）
  const opened = await page.evaluate(() => {
    const inView = (el) => {
      const r = el.getBoundingClientRect();
      const cx = r.x + r.width / 2;
      const cy = r.y + r.height / 2;
      if (r.width < 8 || cx <= 0 || cx >= innerWidth || cy <= 0 || cy >= innerHeight) return null;
      const hit = document.elementFromPoint(cx, cy);
      const self = hit && (hit === el || el.contains(hit) || hit.contains(el));
      return self ? { cx: Math.round(cx), cy: Math.round(cy) } : null;
    };
    for (const sel of ['[data-e2e="browse-comment-icon"]', '[data-e2e="comment-icon"]', '[data-e2e="comments"]']) {
      for (const el of document.querySelectorAll(sel)) {
        const p = inView(el);
        if (p) { el.click(); return { sel, ...p }; }
      }
    }
    return null;
  }).catch(() => null);
  if (!opened) return { ok: false, why: '找不到评论入口（browse-comment-icon / comment-icon 都不在可视区或都被挡住）' };
  await page.waitForTimeout(1200 + Math.round(rng() * 900));

  // 2) 等输入框（面板是异步渲染的，接口回来才有）
  let panel = null;
  for (let i = 0; i < 8; i++) {
    panel = await page.evaluate(READ_COMMENT_PANEL).catch(() => null);
    if (panel && panel.input) break;
    await page.waitForTimeout(500);
  }
  if (!panel || !panel.input) {
    await closeCommentPanel(page);
    return { ok: false, why: '评论面板开了但找不到输入框（平台改版，选择器要更新）' };
  }

  // 3) 逐字打（中文走 insertText，不是敲键码；节奏照真人：每字 60~150ms）
  await page.mouse.move(panel.input.cx, panel.input.cy).catch(() => {});
  await sleep(150 + rng() * 200);
  await page.mouse.click(panel.input.cx, panel.input.cy).catch(() => {});
  await sleep(250 + rng() * 300);
  let typed = '';
  try {
    await page.keyboard.type(want, { delay: 60 + Math.round(rng() * 90) });
    typed = await page.evaluate(READ_COMMENT_INPUT).catch(() => '');
  } catch (_) { /* 下面走兜底 */ }

  // 兜底一：execCommand('insertText') —— 对 contenteditable（Draft.js/ProseMirror）最接近真人输入
  if (!String(typed).includes(want)) {
    await page.evaluate((t) => {
      const ae = document.activeElement;
      if (ae && ae.isContentEditable) { document.execCommand('insertText', false, t); return; }
      const box = document.querySelector('[data-e2e="comment-input"] textarea, textarea[placeholder*="评论"]');
      if (box) {
        // 兜底二：React 受控 textarea 直接改 value 不会触发 onChange，得用原型上的 setter
        const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set;
        if (setter) setter.call(box, t);
        else box.value = t;
        box.dispatchEvent(new Event('input', { bubbles: true }));
      }
    }, want).catch(() => {});
    await sleep(400);
    typed = await page.evaluate(READ_COMMENT_INPUT).catch(() => '');
  }
  if (!String(typed).trim()) {
    await closeCommentPanel(page);
    return { ok: false, why: '输入框没吃进文字（打不进去，可能被平台限制）' };
  }

  // 4) 停一下再发（真人不会把字打完立刻拍发送）
  await sleep(600 + rng() * 900);
  const clicked = await page.evaluate(() => {
    for (const sel of ['[data-e2e="comment-post"]', '[class*="DivCommentPost"] button', 'button[data-e2e*="comment"]']) {
      for (const el of document.querySelectorAll(sel)) {
        const r = el.getBoundingClientRect();
        if (r.width < 6 || r.height < 6) continue;
        if (el.disabled === true || el.getAttribute('aria-disabled') === 'true') continue;
        el.click();
        return sel;
      }
    }
    return '';
  }).catch(() => '');
  if (!clicked) {
    // 没找到发送按钮 → 回车（TikTok 网页版输入框回车即发送）
    await page.keyboard.press('Enter').catch(() => {});
  }

  // 5) 读回：列表里出现这段话才算发出去
  const head = want.slice(0, 10);
  for (let i = 0; i < 6; i++) {
    await page.waitForTimeout(700 + Math.round(rng() * 500));
    const st = await page.evaluate(READ_COMMENT_PANEL).catch(() => null);
    if (st && st.items.some((t) => t.includes(head))) {
      await closeCommentPanel(page);
      return { ok: true, why: clicked ? '已出现在评论区' : '已出现在评论区（回车发送）' };
    }
  }
  await closeCommentPanel(page);
  return { ok: false, why: '点了发送但评论区里没看到这句话（可能被拦或还在审核）' };
}

/**
 * 关掉页头挡路的通知横幅（2026-12-21 21:5x 实测，guest `warm-2140.log` 原文）。
 *
 * 症状链：
 *   ⚠️ 点赞点了但没确认到变化（页面提示：「On 14 January 2027 we're updat」）
 *   ⚠️ 这条视频读不到点赞/收藏/关注按钮（页面结构可能变了），本条不做动作
 *   ▶️ 第 16 条 ：看 4 秒        ← 视频 id 也读不到了
 * 整段养号退化成「只看不动」，而且日志把它写成「页面结构可能变了」，指向完全错误的方向。
 *
 * 为什么是横幅：`vmrun captureScreen` 22:18 截的 guest 桌面能直接看到页头那条
 * 「…Terms of Service and Privacy Policy…OK」，它把播放器右侧那排按钮压进遮罩，
 * `elementFromPoint` 拿到的不是按钮本身，所以「点了没变化 / 读不到按钮」。
 *
 * 只认「短标签 + OK/Accept/Agree」这一种，不点「Learn more」这类会跳走的链接；
 * 只点页面上半部分，避免误碰评论区里的按钮。
 */
async function dismissNotices(page) {
  try {
    const hit = await page.evaluate(() => {
      const body = document.body ? document.body.innerText || '' : '';
      if (!/Terms of Service|Privacy Policy|cookie|Notifications/i.test(body)) return null;
      for (const b of document.querySelectorAll('button,[role="button"],a[role="button"]')) {
        const label = (b.innerText || '').trim();
        if (!/^(OK|Ok|Accept|Accept all|Agree|Got it|Allow all|同意|允许全部)$/.test(label)) continue;
        const r = b.getBoundingClientRect();
        if (r.width < 4 || r.height < 4) continue;
        if (r.top < 0 || r.top > innerHeight * 0.6) continue;
        return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), label };
      }
      return null;
    });
    if (!hit) return false;
    await page.mouse.click(hit.x, hit.y);
    await page.waitForTimeout(500 + Math.round(rng() * 400));
    return true;
  } catch (_) {
    return false;
  }
}

/**
 * 探登录态：URL 与页面特征**双判**。
 *
 * 2026-12-22 TK35 事故：原来只在开场比一次 `location.href`。可 TikTok 掉登录后
 * 常常是**弹层**盖在 feed 上（地址栏仍是 `/foryou`），于是 `loginBlocked=false`，
 * 一路刷到「连续 2 次推不动」才退场，日志把根因写成「推荐页现在不换内容」。
 * 12 小时后顺手采数才发现真因是登录墙 —— 误归因让整个号的预算白烧，而且
 * 早上看报表的人会去查页面/网络，真正要做的「重新登录这个环境」反而没人做。
 *
 * 现在两路都判：URL 命中 login/signup/captcha/verify，**或** DOM 里出现
 * 登录弹层容器 / 「Log in to TikTok」这类文案。开场探一次，主循环里每次
 * 「推不动」再复探一次（只在异常路径上跑，正常刷不会多花时间）。
 *
 * @returns {Promise<{blocked:boolean, url:string, byUrl:boolean, wall:string}>}
 */
async function probeLogin(page) {
  try {
    return await page.evaluate(() => {
      const url = String(location.href || '');
      const byUrl = /\/login|\/signup|captcha|verify/i.test(url);
      let wall = '';
      /** 「真看得见」才算数：在视口内、尺寸够大、visibility/opacity/display 没被藏。
       *  复审第 1 条：原来只判 `width > 40`，TikTok 常驻但 transform/opacity 隐藏的
       *  LoginModal 组件会误命中 —— 那会把正常号判成掉登录，比漏判危险得多。 */
      const visible = (el) => {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        if (r.width <= 40 || r.height <= 40) return false;
        if (r.right <= 0 || r.bottom <= 0 || r.left >= innerWidth || r.top >= innerHeight) return false;
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') return false;
        if (Number(cs.opacity || '1') < 0.05) return false;
        return true;
      };
      for (const sel of [
        '[data-e2e="login-modal"]',
        '[data-e2e="login-container"]',
        '[class*="DivLoginModal"]',
        '[class*="LoginModal"]',
        'div[role="dialog"] [data-e2e="login-button"]',
      ]) {
        if (visible(document.querySelector(sel))) { wall = sel; break; }
      }
      if (!wall) {
        const body = document.body ? String(document.body.innerText || '') : '';
        /**
         * 光有计划文案不够：TikTok 的导航栏/页脚对**访客**也写 Log in 字样，
         * 只按文案判会把正常号整批误判成掉登录（那等于把 54 个号全废掉）。
         * 真登录墙一定是「全屏遮罩 + 居中弹窗」，所以再要求：
         *   有一个 fixed 定位、面积 ≥ 视口 40% 的元素盖在页面上。
         * 两条同时成立才算，宁可漏判（后面 stuck 时还会再探一次），不许误判。
         */
        if (/Log in to TikTok|Log in to continue|Sign up to continue/i.test(body)) {
          const all = document.querySelectorAll('div');
          const limit = Math.min(all.length, 1200);
          for (let i = 0; i < limit; i++) {
            const el = all[i];
            if (getComputedStyle(el).position !== 'fixed') continue;
            const r = el.getBoundingClientRect();
            if (r.width * r.height >= innerWidth * innerHeight * 0.4) { wall = '全屏登录弹窗（fixed 遮罩 + Log in 标题）'; break; }
          }
        }
      }
      return { blocked: byUrl || !!wall, url, byUrl, wall };
    });
  } catch (_) {
    return { blocked: false, url: '', byUrl: false, wall: '' };
  }
}

/** 打开首页并点开第一条视频（没有这一步视频不会播） */
async function openFeedAndPlay(page) {
  await page.goto('https://www.tiktok.com/foryou?lang=en', { waitUntil: 'commit' }).catch((e) => {
    // 2026-11-15 补：窗口最小化会打断正在进行的导航，Firefox 报的是 NS_BINDING_ABORTED
    // （ins-warmup 那边真机撞到过，见 PROGRESS 5L）。两种都吞掉，后面 waitForTimeout 足够缓过来。
    const m = String(e.message || '');
    if (!/interrupted by another navigation|NS_BINDING_ABORTED|NS_ERROR_ABORT/i.test(m)) throw e;
  });
  await page.waitForTimeout(7000);
  // 2026-12-21 实况：页头弹了「On 14 January 2027 we're updating our Terms of Service
  // and Privacy Policy…」+ OK，压住播放器右侧那排按钮 → 后面每条都「读不到点赞/收藏/关注按钮」。
  // 开播前先把它点掉，最多两层（ToS + cookie 各一条）。
  for (let i = 0; i < 2; i++) {
    if (!(await dismissNotices(page))) break;
    log('   🧽 关掉了页头通知横幅（ToS / cookie），否则互动按钮点不到');
  }
  // 找一个"在视口内"的 feed 卡片，用真实鼠标点它（合成 click 不会触发播放）
  const card = await page.evaluate(() => {
    for (const el of document.querySelectorAll('[data-e2e="feed-video"]')) {
      const r = el.getBoundingClientRect();
      const cx = r.x + r.width / 2;
      const cy = r.y + r.height / 2;
      if (cx > 0 && cx < innerWidth && cy > 40 && cy < innerHeight - 40 && r.width > 150) {
        return { cx: Math.round(cx), cy: Math.round(cy) };
      }
    }
    return null;
  });
  if (!card) return false;
  await page.mouse.move(card.cx, card.cy);
  await sleep(200 + rng() * 300);
  await page.mouse.click(card.cx, card.cy);
  await page.waitForTimeout(4000);
  return true;
}

/**
 * 搜索关键词并点开一条相关视频。
 *
 * 老板要求（2026-12-09）：「最好浏览 跨境电商 出海 涨粉 涨播放 和我的网站
 * https://xnow.taikon.top/ 关键词相关的视频或者博主」。
 *
 * 为什么这样混着做：光刷推荐页只能喂推荐算法，账号的"兴趣标签"不会往业务方向靠。
 * 真人会边刷边搜，搜过的词会进入这个号的兴趣画像（后续推荐、搜索联想都受影响），
 * 所以「刷 4~6 条 → 搜一个词 → 看 3~5 条」比纯刷更接近真实运营号。
 *
 * 用真实鼠标点开卡片：合成 click 不会触发播放器（同 openFeedAndPlay 的注释）。
 */
/**
 * 搜哪些词 —— 2026-12-10 改成「界面传进来」，不再写死。
 *
 * 老板原话：「关键词能不能不用命令，在软件界面上体现，用户可以自定义，你可以多预设
 * 多个选项，因为每个用户他们想要的赛道不同，关键词的需求不同可以调整」。
 *
 * 以前这里是 `const SEARCH_KEYWORDS = [11 个跨境词]`，做美妆的用户也只能搜「跨境出海」。
 * 现在：`--keywords "词1,词2"` 没传或解析为空时，才退回 DEFAULT_KEYWORDS（老行为不变）。
 */
const CLI_KEYWORDS = parseKeywords(val('--keywords'));
const SEARCH_KEYWORDS = CLI_KEYWORDS.length ? CLI_KEYWORDS : DEFAULT_KEYWORDS;

/**
 * 每号最多说几条评论（`--comments N`，没传 = 用 WARMUP_DEFAULTS.comments，也就是 0 = 不评论）。
 *
 * 为什么这个不套 clampTo：`planBudgets` 里 comments 走的是 `Number(o.comments)`，
 * 传 `[2,2]` 会被 Number() 变成 NaN 再退回 0 —— 界面上填了 2 条，实际一条都不发。
 * 所以这里给的是裸数字，0 要能原样传下去（0 = 明确关闭）。
 */
const COMMENT_BUDGET = num0('--comments', -1);

/**
 * 评论词库：读配置文件里那份，没配过才用内置的。
 *
 * 惰性读（第一次要用时才读）—— `readWarmupDefaults()` 依赖数据目录已经解析好，
 * 而 `resolveDataDir()` 是在 main() 里才跑的；模块顶层就读会读到默认位置的旧文件。
 */
let COMMENT_POOL_CACHE = null;
function commentPool() {
  if (COMMENT_POOL_CACHE) return COMMENT_POOL_CACHE;
  let saved = [];
  try {
    saved = parseComments(readWarmupDefaults().comments || '');
  } catch { /* 配置读不到就用内置词库，不影响养号 */ }
  COMMENT_POOL_CACHE = saved.length ? saved : DEFAULT_COMMENTS;
  return COMMENT_POOL_CACHE;
}

async function searchAndEnter(page, keyword) {
  const url = `https://www.tiktok.com/search/video?q=${encodeURIComponent(keyword)}`;
  try {
    await page.goto(url, { waitUntil: 'commit' });
  } catch (e) {
    // 导航被打断（NS_BINDING_ABORTED）不致命，下面的等待足够页面缓过来
    const m = String(e.message || '');
    if (!/interrupted by another navigation|NS_BINDING_ABORTED|NS_ERROR_ABORT/i.test(m)) return false;
  }
  // 搜索结果要等接口回来，比首页慢（真人也会多停一会儿）
  await page.waitForTimeout(5000 + Math.round(rng() * 2500));
  const card = await page.evaluate(() => {
    const sel = '[data-e2e="search_video-item"] a[href*="/video/"], a[href*="/video/"]';
    for (const a of document.querySelectorAll(sel)) {
      const r = a.getBoundingClientRect();
      const cx = r.x + r.width / 2;
      const cy = r.y + r.height / 2;
      if (cx > 0 && cx < innerWidth && cy > 40 && cy < innerHeight - 40 && r.width > 100) {
        return { cx: Math.round(cx), cy: Math.round(cy) };
      }
    }
    return null;
  }).catch(() => null);
  if (!card) return false;
  await page.mouse.move(card.cx, card.cy);
  await sleep(250 + rng() * 400);
  await page.mouse.click(card.cx, card.cy);
  await page.waitForTimeout(3500);
  /**
   * 校验真的进到视频页了。2026-12-10 复审⑦：原来点完就 `return true`，
   * 没进去也当成功 —— 接着 `nextVideo` 在搜索结果页上推不动，连续几条放不起来
   * 就整轮 break，日志还会归因成「首页不给播」，排查时完全看不出来是搜索的问题。
   */
  const ok = await page
    .evaluate(() => /\/video\/\d+/.test(location.href) || !!document.querySelector('[data-e2e="browse-video"]'))
    .catch(() => false);
  if (ok) return true;
  // 没进去就退回推荐页，别把账号卡在搜索页上耗掉整个预算
  try {
    await page.goto('https://www.tiktok.com/foryou?lang=en', { waitUntil: 'commit' });
    await page.waitForTimeout(4000);
  } catch (_) { /* 回不去就让主循环自己推 */ }
  return false;
}

/**
 * 确保视频真的在播：在给定预算内轮询，等到「真有画面在走」为止。
 *
 * 2026-12-25 A 机实测（1.13.178，TK01~TK07 约 250 条）：每个号**开场第 1 条**常报
 * 「⚠️ 第 N 条没能播放（可能被拦/白屏）」，随后连续计数清零 —— 不是平台拦，
 * 是新开窗口的 video 节点/首帧还没就绪。原来固定试 3 次（实测只等 4.5 秒）就判失败，
 * 等不到首帧。所以改成**按预算等**：本轮第一条给 14 秒（调用点传），之后 5 秒（与原量级相当）。
 * 点击仍封顶 3 次，避免在白屏页上反复戳、触发风控。
 */
async function ensurePlaying(page, { waitMs = 5000, pollMs = 600 } = {}) {
  const deadline = Date.now() + waitMs;
  // 硬上限：万一 page.waitForTimeout 没真正推进时间（假页面/被 stub），也不能死循环
  const maxPolls = Math.max(1, Math.ceil(waitMs / pollMs) + 2);
  let clicks = 0;
  for (let i = 0; i < maxPolls; i++) {
    const s = await page.evaluate(READ_VIDEO).catch(() => null);
    const v = s && s.video;
    if (v && !v.paused && v.t > 0) return v;
    if (v && v.paused && clicks < 3) {
      clicks++;
      await page.mouse.click(v.cx, v.cy).catch(() => {});
      // 点完按原节奏多等 1.2 秒：3 次点击别挤进 1.2 秒内（点得太密容易被判机器）
      if (Date.now() + 1200 >= deadline) break;
      await page.waitForTimeout(1200);
      continue;
    }
    if (Date.now() + pollMs >= deadline) break;
    await page.waitForTimeout(pollMs);
  }
  const s = await page.evaluate(READ_VIDEO).catch(() => null);
  return s && s.video && !s.video.paused ? s.video : null;
}

/** 看一会儿：每 2 秒确认还在播，顺便累计真实观看时长 */
async function watchFor(page, seconds) {
  const t0 = Date.now();
  let watching = 0;
  let last = null;
  while ((Date.now() - t0) / 1000 < seconds) {
    await sleep(1800);
    const s = await page.evaluate(READ_VIDEO).catch(() => null);
    const v = s && s.video;
    if (v && !v.paused) {
      watching += 1.8;
      last = v;
      // 视频播完了就提前结束这条（像真人一样划走）
      if (v.dur && v.t >= v.dur - 0.6) break;
      // 偶尔把鼠标晃一下（纯人类行为，也让页面不进入空闲态）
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
 * 当前视频的指纹：优先用 key（视频 id / blob uuid / 作者+正文），
 * key 取不到时退回原始 src —— 宁可用来比"有没有换"，也不要拿空串当"没换"。
 */
function fpOf(r) {
  const v = r && r.video;
  if (!v) return '';
  return v.key || v.sig || '';
}

/**
 * 下一条：先点箭头；箭头点了没换内容，就换一种输入方式再推（↓ 键、连点）。
 *
 * 2026-10-30 事故：原来只点箭头、每次等 1.8~2.7 秒，3 次不换就当失败。
 * 实测 `02:00` 那轮 62 次"点了没换内容"全集中在 TK01/02/03/05（TK02 22 次、TK05 20 次），
 * 而 TikTok 的箭头在视频还没加载完时经常"点了不响应" —— 单纯多点几次没用，
 * 换输入方式（键盘 ↓）往往一下就过去了。
 */
/**
 * 翻到下一条。四轮策略，**第 4 轮（round 3）不依赖鼠标**：
 *   0 = 点右侧箭头 · 1 = 键盘 ↓ · 2 = 连点两下箭头 · **3 = 直接 JS 滚容器**
 *
 * 为什么加第 4 轮（2026-11-15 真机）：窗口被 park 到屏幕外之后，
 * `page.evaluate` 和鼠标事件都明显变慢，前三种策略在"推荐页到底"时每次要磨 2 分半，
 * 一个号光卡住就白耗 11 分钟。JS 滚容器不过事件循环，最坏情况也只要几百毫秒。
 */
async function nextVideo(page, { waits = [1200, 2200, 3400, 900], forceKey = false } = {}) {
  const before = await page.evaluate(READ_VIDEO).catch(() => null);
  const beforeKey = fpOf(before);
  /**
   * forceKey（2026-12-22 加）：只走键盘 ↓，重复两次，最后补一次纯 JS 滚容器。
   *
   * 常用四轮里箭头占了两次点法（round 0 单击 / round 2 连点），而真机上
   * 「箭头点不动」和「键盘 ↓ 也不动」是两回事：TK35 那种卡住的情况里，箭头
   * 被弹层/懒加载吃掉，键盘往往还能过去。所以第 3 次重试不重复箭头，
   * 直接换纯键盘推一遍再放弃 —— 把「能不能退场」的判据收紧到「键盘也不行」。
   */
  const rounds = forceKey ? [1, 1, 3] : [0, 1, 2, 3];
  for (let i = 0; i < rounds.length; i++) {
    await advanceFeed(page, rounds[i]);
    const w = forceKey ? 1600 + i * 900 : waits[i];
    await page.waitForTimeout(w + Math.round(rng() * 400));
    const after = await page.evaluate(READ_VIDEO).catch(() => null);
    const afterKey = fpOf(after);
    if (afterKey && afterKey !== beforeKey) return true;
  }
  return false;
}

/** 推一次页面：第 0 次点箭头，第 1 次换键盘 ↓，第 2 次连点两下 */
async function advanceFeed(page, round) {
  const arrow = await page.evaluate(() => {
    for (const el of document.querySelectorAll('[data-e2e="feed-navigation-next"]')) {
      const r = el.getBoundingClientRect();
      const cx = r.x + r.width / 2;
      const cy = r.y + r.height / 2;
      if (cx > 0 && cx < innerWidth && cy > 0 && cy < innerHeight) return { cx: Math.round(cx), cy: Math.round(cy) };
    }
    return null;
  }).catch(() => null);

  /**
   * 第 4 轮：**完全不依赖鼠标/键盘事件**，直接改滚动容器。
   * park 到屏幕外之后事件链明显变慢，这一轮纯 JS，几百毫秒就能判断到底有没有下一页。
   * 依次试：整页滚动 → 所有可滚动的 div（TikTok 的推荐流挂在内部容器上）。
   */
  if (round >= 3) {
    await page.evaluate(() => {
      const moved = [];
      try {
        window.scrollBy({ top: window.innerHeight, behavior: 'instant' });
        moved.push('window');
      } catch { /* ignore */ }
      const cands = [...document.querySelectorAll('div, main, section')];
      for (const el of cands) {
        const cs = getComputedStyle(el);
        if (!/(auto|scroll)/.test(cs.overflowY)) continue;
        if (el.scrollHeight <= el.clientHeight + 80) continue;
        el.scrollTop = el.scrollTop + el.clientHeight;
        el.dispatchEvent(new Event('scroll', { bubbles: true }));
        moved.push('div');
      }
      return moved.length;
    }).catch(() => {});
    return;
  }

  if (round === 1) {
    // TikTok 桌面版支持 ↓ 切下一条；箭头卡住时它经常还能用
    await page.keyboard.press('ArrowDown').catch(() => {});
    return;
  }
  if (!arrow) {
    // 箭头没渲染出来时兜底点一次 DOM（不理想，但比卡在同一个视频上强）
    await page.evaluate(() => {
      const el = document.querySelector('[data-e2e="feed-navigation-next"]');
      if (el) el.click();
    }).catch(() => {});
    return;
  }
  await page.mouse.move(arrow.cx, arrow.cy).catch(() => {});
  await page.waitForTimeout(120 + Math.round(rng() * 200));
  await page.mouse.click(arrow.cx, arrow.cy).catch(() => {});
  if (round >= 2) {
    await page.waitForTimeout(220);
    await page.mouse.click(arrow.cx, arrow.cy).catch(() => {});
  }
}

function log(msg) {
  console.log(`  ${msg}`);
}

async function warmOne(env, minutes) {
  // minutes 由调用方按区间随机抽好再传进来（每个号都不一样长）
  const budgetMs = minutes * 60 * 1000;
  const clampTo = (n) => (Number.isFinite(n) && n >= 0 ? [n, n] : undefined);
  const budgets = planBudgets(rng, {
    likes: clampTo(num0('--likes', -1)) || undefined,
    favorites: clampTo(num0('--favorites', -1)) || undefined,
    follows: clampTo(num0('--follows', -1)) || undefined,
    comments: COMMENT_BUDGET >= 0 ? COMMENT_BUDGET : undefined,
  });
  const caps = { ...budgets };   // 开跑前的预算 = 本次硬上限（判定用，别拿跑完扣减过的值）
  const records = [];
  // 翻页卡住的次数：判定在 try/finally 之后才做，所以必须声明在外面（2026-10-30 踩过：
  // 声明在 try 里 → 判定那行直接 `stuckEvents is not defined`，整轮白跑）
  let stuckEvents = 0;
  let noBtnCount = 0;        // 「读不到动作按钮」的条数 —— 2026-12-14 改成计数并进台账
  const startedAt = Date.now();
  log(`🏃 ${env} 开始养号（${minutes} 分钟，预算：赞≤${budgets.likes} 藏≤${budgets.favorites} 关注≤${budgets.follows}${budgets.comments > 0 ? ` 评论≤${budgets.comments}` : ''}${DRY ? '｜演练：不看也不点' : ''}）`);

  /**
   * 窗口策略：**走默认（后台模式下 park 到屏幕外），不要传 minimize**。
   *
   * 2026-11-18 真机翻案（08:11 那轮，11 个号）：
   *   minimize 之后**鼠标事件在 FoxProfile 侧永不返回** —— 点赞直接报
   *   `点击失败: 浏览器调用失败: timeout of 45000ms exceeded`，
   *   而同一时刻 `/page/text`、`/page/evaluate` 都正常（读得到视频信息）。
   *   FoxProfile 的 `mouse.move/click`（control.py:265 → playwright _input.py:47/77）
   *   本身**没有 timeout**，窗口 IsIconic=true 时就这么挂着；客户端 45 秒放弃后
   *   触发 `_withRevealRetry` 的 reload / 重拉环境，每条视频要磨 2~3 分钟，
   *   21 分钟预算只走了 4 条（18s / 11s / 5s / 9s），整轮等于废掉。
   *
   * 这和 `src/collector/fox-window.js:3-9` 的 2026-10-23 A/B 是同一个结论：
   *   **最小化后鼠标点击点不动**（只是这次表现为"挂死不返回"，不是"点了没反应"）。
   *   park（停到屏幕外、IsIconic=false）才既遮不住屏幕、又能点。
   *
   * 2026-11-15 那次把这里改成 minimize 的原因（"park 后播放器不起播"）没复现：
   * 当时的 park 还没有 `ensureParked()`，窗口会被 Firefox 自己摆回 (120,120) ——
   * 那其实是"窗口回到桌面上了"，不是"park 有问题"。
   */
  // 2026-12-21 事故（#36）：这两个变量必须活到 try 外面 —— 收尾的 judgeWarmupRun 要读它们。
  // 原先它们是 try 块里的 const，收尾那一行引用直接抛 ReferenceError，
  // 于是"每轮养号跑完最后一步必炸"：第一次尝试炸掉重试，重试跑满时长再炸一次，
  // 该号整轮记失败。48 个号连续跑就是白烧一整夜。
  let landed = '';
  let loginBlocked = false;
  // 掉登录是靠 URL 抓到的（true），还是靠弹层特征抓到的（false）——
  // 收尾写证据时按这个决定文案，别把 /foryou 说成「被重定向到登录页」。
  let loginByUrl = false;
  // 2026-12-28（TK56 假成功）：中途因为「连续放不起来」熔断退场时，把这个事实交给判定。
  // 原来只有日志那一行 `❌ 连续 6 条都放不起来`，判定层完全不知道，
  // 于是 352 秒 / 计划 900 秒的一轮只要过了 25% 的线就记成 ok。
  let giveUp = '';
  const { page } = await openFoxPage(env, BASE);
  try {
    const opened = await openFeedAndPlay(page);
    if (!opened) log('⚠️ 首页没找到可点的视频卡片，直接尝试读取当前页');

    /**
     * 开场先验一次登录态（2026-12-15 事故：TK23）。
     *
     * 那一轮 TK23 打开首页直接被重定向到
     * `https://www.tiktok.com/login?redirect_url=.../creator-center/analytics`，
     * 之后连续 6 条全白屏、真播 0 秒、白耗 5 分钟，最后靠「连续 6 条放不起来」
     * 的熔断才退场（`noPlayStreak >= 6`）。掉登录和"首页不给播"在画面上
     * 长得一样，但处置完全不同：前者要人重新登录，后者只能等平台。
     * 所以开场先看 URL，一眼定性，别烧完 6 条的时间才知道。
     */
    // 2026-12-22：改用 probeLogin（URL + 弹层特征双判），原来只比 location.href，
    // 弹层式登录墙完全漏掉 —— TK35 就是这样把「掉登录」刷成了「推荐页不换内容」。
    const probe0 = await probeLogin(page);
    landed = probe0.url || landed;
    loginBlocked = probe0.blocked;
    loginByUrl = probe0.byUrl;
    if (loginBlocked) {
      log(`   ⛔ 这个号掉登录了：${probe0.byUrl ? `首页被重定向到 ${probe0.url}` : `页面出现登录墙（${probe0.wall}）`}`);
      log('   ↳ 需要人工重新登录这个环境，本轮跳过（不白耗预算）');
    }

    let videosLeft = MAX_VIDEOS;
    let minutesLeft = minutes;
    let noPlayStreak = 0;   // 连续几条放不起来
    let stuckStreak = 0;    // 连续几次推不动页面（总次数 stuckEvents 在外面声明）
    let lastKey = '';       // 刚看完那条的指纹：推不动时不能把同一条视频再记一遍
    // 看到第 N 条时搜一次关键词（N 由 --search-every-* 决定）。
    // 关搜索时给 Infinity：区间是 0/0，算出来的 N 会是 0~0，
    // `records.length >= 0` 恒真 → 每看完一条都跳一次搜索页（正是要避免的事）。
    let nextSearchAt = SEARCH_ON
      ? SEARCH_EVERY[0] + Math.floor(rng() * (SEARCH_EVERY[1] - SEARCH_EVERY[0] + 1))
      : Number.POSITIVE_INFINITY;
    let loops = 0;          // 兜底：防止"推不动 → 又看同一条"吃掉整个时间预算
    while (!loginBlocked && videosLeft > 0 && Date.now() - startedAt < budgetMs) {
      // 横幅也可能刷到一半才出现（TK51 就是第 14 条之后才弹的），开播前每轮廉价自查一次
      await dismissNotices(page);
      if (++loops > MAX_VIDEOS * 6) {
        log('   ⚠️ 循环次数到上限（一直在同一条上推不动），本轮提前结束');
        giveUp = `循环 ${loops} 次都推不动同一条视频`;
        break;
      }
      // 上一条看完后没推动页面：这条视频已经看过了，不重复看、不重复记账，先把页面推过去
      if (lastKey) {
        const peek = await page.evaluate(READ_VIDEO).catch(() => null);
        const peekKey = fpOf(peek);
        if (peekKey && peekKey === lastKey) {
          stuckStreak++;
          stuckEvents++;
          log(`   ↻ 还停在第 ${records.length} 条（推不动，连续 ${stuckStreak} 次）—— 不重复记账，再推一次`);
          if (await nextVideo(page)) {
            stuckStreak = 0;
          } else {
            /**
             * 推不动时先回头验登录态（2026-12-22，TK35 的教训）。
             *
             * 「推荐页不换内容」是一个**结论**，而不是现状 —— 掉登录、被限流、
             * 弹层挡住、真的到底，四种原因在画面上长得一样。原来直接按最坏的那种
             * （到底了）退场，于是 TK35 的日志写着「推荐页现在不换内容」，
             * 真因「登录墙」要等 12 小时后采数才浮出来。
             * 现在每一步都先问一句「是不是掉登录了」，是就直接定性退出。
             */
            const probeStuck = await probeLogin(page);
            if (probeStuck.blocked) {
              loginBlocked = true;
              loginByUrl = probeStuck.byUrl;
              if (probeStuck.url) landed = probeStuck.url;
              log(`   ⛔ 推不动的真因是这个号掉了登录：${probeStuck.byUrl ? probeStuck.url : `页面出现登录墙（${probeStuck.wall}）`}`);
              log('   ↳ 需要人工重新登录这个环境，本轮提前结束（不再白烧预算）');
              break;
            }
            /**
             * B（2026-12-22 老板要求）：连推两次不动，第 3 次**只按 ↓ 键**强推。
             *
             * 2026-11-15 从 4 次收到 2 次，是因为当时 park 到屏幕外后 evaluate 慢，
             * 每次重试磨 2 分半。现在多出来的这一次不点箭头（只按键盘 + 一次 JS 滚，
             * 单次约 3~5 秒），代价小、收益是「不会因为箭头被吃掉就整轮退场」。
             */
            /**
             * 复审第 3 条：forceKey 失败要**当场收尾**，不能落回下一轮。
             *
             * 原来写成 `=== 2` 时试 forceKey、`>= 3` 才 break，于是 forceKey 失败后
             * 下一轮 stuckStreak 变 3，会先跑一次完整的四轮 nextVideo（约 8 秒、
             * 动作和 forceKey 完全重复）才 break —— 白耗预算，还多一次误触风险。
             * 现在第二次数不动就直接切键盘，键盘再不动就收，没有第三次。
             */
            if (stuckStreak >= 2) {
              log('   ⌨️ 连推两次不动，改成只按 ↓ 键强推（不点箭头）');
              if (await nextVideo(page, { forceKey: true })) { stuckStreak = 0; continue; }
              log('   ❌ 箭头、键盘 ↓、JS 滚都不换条：这个号的推荐页现在不换内容，本轮提前结束');
              giveUp = '箭头 / 键盘 ↓ / JS 滚都不换条，推荐页不换内容';
              break;
            }
          }
          continue;
        }
      }

      const remainingSec = Math.max(0, Math.round((budgetMs - (Date.now() - startedAt)) / 1000));
      const watchSec = planWatchSeconds(rng, WARMUP_DEFAULTS.watchSec, remainingSec);
      if (!watchSec) break;

      // 2026-12-25：真机 16 条「没能播放」里只有 3 条是「第 1 条」，第 6/12/18 条也在犯
      // —— 慢加载的是视频本身，不是只有窗口首帧，所以**每条**都给 14 秒预算（正常视频 2~3 秒就返回，不会白等）
      const playing = await ensurePlaying(page, { waitMs: 14000 });
      if (!playing) {
        noPlayStreak++;
        log(`   ⚠️ 第 ${records.length + 1} 条没能播放（可能被拦/白屏），往下翻（连续 ${noPlayStreak} 条）`);
        records.push({ played: false, watchedSec: 0, actions: [] });
        await nextVideo(page);
        videosLeft--;
        // 2026-10-23 实测：TK04/TK05 整轮 12 分钟、40 条全是「没能播放」，
        // 相当于开着浏览器干耗着（那一轮因为这两个号多花了 20 分钟）。
        // 连续 6 条都放不起来就认输退出，把真相写进 problems。
        if (noPlayStreak >= 6) {
          log('   ❌ 连续 6 条都放不起来：这个号的首页现在不给播（大概率要验证/被拦），本轮提前结束');
          giveUp = `连续 ${noPlayStreak} 条放不起来，首页不给播`;
          break;   // 不 throw：保留已看到的记录，由 judgeWarmupRun 判「一条都没播」
        }
        continue;
      }
      noPlayStreak = 0;

      const { watchedSec } = await watchFor(page, watchSec);
      const cur = await page.evaluate(READ_VIDEO).catch(() => null);
      const keyNow = cur && cur.video ? cur.video.key : '';
      const actions = [];

      if (!DRY) {
        const st = await page.evaluate(READ_ACTIONS).catch(() => null);
        /**
         * 还剩几条视频？按**实测速率**估。
         *
         * 2026-12-10 真机翻车（老板要「随机点赞收藏关注」）：93 条视频只点了 1 个赞。
         *   原来 `remainingSec / 14` 假设每条 14 秒，可真机每条 15~22 秒，
         *   还要加搜索/点击/验证的开销 —— 16 分钟实际只看 33 条，估出来却是 68 条。
         *   概率被摊薄一半以上，`shouldAct` 几乎不触发，等于动作没生效。
         * 现在用「已看条数 / 已花时间」反推每条真实耗时，再估剩余条数；
         * 同时和 `videosLeft`（还没用掉的名额）取小，保证额度一定花得完。
         */
        const elapsedMs = Date.now() - startedAt;
        const perVideoMs = records.length > 0 ? Math.max(6000, elapsedMs / records.length) : 15000;
        const videosRemain = Math.max(1, Math.min(videosLeft, Math.round((remainingSec * 1000) / perVideoMs)));
        /**
         * 一个按钮都读不到时留个证据（2026-12-10）：
         * 原来静默跳过，事后只能看到「看了 33 条 · 无动作」，分不清是概率没中
         * 还是页面结构变了读不到按钮 —— 前者正常，后者是故障需要人介入。
         */
        if (!st || (!st.like && !st.favorite && !st.follow)) {
          noBtnCount++;
          if (noBtnCount === 1) {
            log('   ⚠️ 这条视频读不到点赞/收藏/关注按钮（页面结构可能变了），本条不做动作（本轮不再逐条刷屏，收尾会汇总条数）');
          }
        }
        // 点赞
        if (st && st.like && String(st.like.pressed) !== 'true' && shouldAct(rng, budgets.likes, videosRemain)) {
          /**
           * 2026-12-16：先扣额度再点，跟收藏/关注保持一致。
           *
           * 原来失败不扣 → 判据一旦瞎掉就会一路点下去：真机 22:07~23:53 点赞
           * 尝试 57 次只成 5 次，预算里的「赞≤2~4」一个都没花掉，等于把
           * 「点赞额度」悄悄变成了「点赞尝试次数上限」，而且会在同一条视频上反复点。
           */
          budgets.likes--;
          const r = await clickAndVerify(page, 'like', st.like);
          if (r.ok) { actions.push('like'); log(`   👍 点赞（${r.why}）`); }
          else log(`   ⚠️ 点赞点了但没确认到变化（${r.why}），按已尝试计，不重复点`);
        }
        // 收藏
        if (st && st.favorite && shouldAct(rng, budgets.favorites, videosRemain)) {
          // 先扣额度再点：万一验证判据失效（TikTok 改版），也不会下一条又点一次
          budgets.favorites--;
          const r = await clickAndVerify(page, 'favorite', st.favorite);
          if (r.ok) { actions.push('favorite'); log(`   ⭐ 收藏（${r.why}）`); }
          else log(`   ⚠️ 收藏点了但没确认到变化（${r.why}），按已尝试计，不重复点`);
        }
        // 关注（上限很小，且只在这条视频的作者上有按钮时才做）
        // 分母不再 ×3：×3 等于把概率摊到 1/3，预算 1~2 实际只出 0.46 次（第 7 轮 19/41 号），
        // 按 videosRemain 走就是「整轮里均匀花掉 1~2 次」。
        if (st && st.follow && shouldAct(rng, budgets.follows, Math.max(videosRemain, 1))) {
          budgets.follows--;   // 同上：先扣，避免反复关注不同作者
          const r = await clickAndVerify(page, 'follow', st.follow);
          if (r.ok) { actions.push('follow'); log(`   ➕ 关注作者（${r.why}）`); }
          else log(`   ⚠️ 关注点了但没确认到变化（${r.why}），按已尝试计，不重复点`);
        }
        /**
         * 评论（2026-12-16，默认关）。
         *
         * 开之前想清楚代价：赞/藏/关注点一下就没痕迹，评论是**留文字**的。
         * 同一句话在几个号下面出现，就是关联封号最直接的证据 —— 所以词库共享、
         * 优先挑没用过的（consumeComment），额度也压得很小（默认 0，界面最多 10）。
         *
         * 评论仍乘 3：评论比点赞稀有得多，不能像关注那样整轮花完。
         */
        if (budgets.comments > 0 && shouldAct(rng, budgets.comments, Math.max(videosRemain * 3, 1))) {
          const pool = commentPool();
          const text = pool.length ? consumeComment(pool) : '';
          if (!text) {
            // 词库空了就这轮作废，别每条视频都刷一遍同样的警告
            if (pool.length) log('   ⚠️ 评论词库取不出内容（读配置文件失败），本轮不再评论');
            else log('   ⚠️ 评论词库是空的，本轮不再评论（去「评论词库」页填几句）');
            budgets.comments = 0;
          } else {
            budgets.comments--;   // 跟点赞收藏一致：先扣再发，发了没成也不重试
            const r = await postComment(page, text);
            if (r.ok) { actions.push('comment'); log(`   💬 评论「${text}」（${r.why}）`); }
            else log(`   ⚠️ 评论「${text}」没发出去（${r.why}），按已尝试计`);
          }
        }
      }

      records.push({ played: true, watchedSec, actions, key: keyNow });
      videosLeft--;
      if (keyNow) lastKey = keyNow;
      minutesLeft = Math.round((budgetMs - (Date.now() - startedAt)) / 60000);
      const tag = keyNow ? `「${keyNow.slice(0, 18)}」` : '';
      log(`   ▶️ 第 ${records.length} 条 ${tag}：看 ${watchedSec} 秒${actions.length ? ' · ' + actions.join('+') : ''}（还剩约 ${minutesLeft} 分钟）`);

      const moved = await nextVideo(page);
      if (moved) stuckStreak = 0;
      else log('   ⚠️ 点「下一个」后内容没变（可能卡在同一条），下一轮换 ↓ 键再推');

      /**
       * 刷 3~5 条之后搜一个业务关键词（老板 2026-12-09 要求：跨境电商 / 出海 / 涨粉 /
       * 涨播放 / 自己网站相关）。搜过的词会进这个号的兴趣画像，比纯刷推荐页更有效。
       * 搜成功就顺手把"推不动"的计数清零 —— 换页面等于换了个新起点。
       */
      if (SEARCH_ON && records.length >= nextSearchAt && !DRY) {
        const kw = SEARCH_KEYWORDS[Math.floor(rng() * SEARCH_KEYWORDS.length)];
        if (await searchAndEnter(page, kw)) {
          log(`   🔍 搜「${kw}」并点开一条相关视频`);
          stuckStreak = 0;
          noPlayStreak = 0;
        }
        nextSearchAt = records.length + SEARCH_EVERY[0] + Math.floor(rng() * (SEARCH_EVERY[1] - SEARCH_EVERY[0] + 1));
      }
    }
    // 即时采集（2026-12-10 老板要求）：窗口还开着、下一个动作就是关窗，
    // 就这一瞬间顺手把号的数据抓一次入库，省掉专门开窗的 06:10 采集闹钟。
    await collectAndLog(page, log, { env, dry: DRY });
  } finally {
    await closeFoxPage(env, BASE);
  }

  // 判定用**开跑前的预算**当上限（budgets 跑到后面会被扣减，不能拿扣完的值当上限）
  const verdict = judgeWarmupRun(records, caps, {
    stuck: stuckEvents,
    planSec: Math.max(0, Number(minutes) || 0) * 60,
    // 2026-12-28：熔断退场必须在判定里留痕，否则「看了 32 条只播 26 条、
    // 用时 352/900 秒」的一轮会因为 352 > 900×0.25 被判成功。
    giveUp,
    // 2026-12-14 复审 P1：不加这一行，warmup.js 里那条「读不到动作按钮」判据永远拿 0，
    // 等于白加（TK01 38 条零动作那种情况在台账里还是看不出来）。
    noBtn: noBtnCount,
    // 2026-12-21：把「掉登录」这个事实交给判定，别只留在日志里。
    // 不传的话证据文件只会写「一条视频都没看（页面可能没打开）」，
    // 早上看报表的人会去查页面/网络，而真正要做的是重新登录这个环境。
    // 弹层式登录墙拿不到 /login 地址：传布尔 true 让判定走「登录态已失效」那句，
    // 而不是把 https://www.tiktok.com/foryou 说成「被重定向到登录页」。
    loginBlocked: loginBlocked ? (loginByUrl && landed ? String(landed) : true) : '',
  });
  log(`${verdict.ok ? '✅' : '⚠️'} ${summarizeWarmup(verdict, env)}`);
  if (noBtnCount > 0) log(`   ↳ 本轮有 ${noBtnCount}/${records.length} 条视频读不到动作按钮（页面结构可能变了，已计入问题）`);
  if (verdict.problems.length) log(`   ↳ ${verdict.problems.join('；')}`);
  return { env, minutes, dryRun: DRY, startedAt: new Date(startedAt).toISOString(), ...verdict, records };
}

function resolveEnvList() {
  if (ONLY) return [ONLY];
  if (!ACCOUNTS.length) return [];
  return ACCOUNTS.map((a) => (/^TK\d+$/i.test(a) ? a.toUpperCase() : `TK${String(a).padStart(2, '0')}`));
}

async function main() {
  // 数据目录没设会静默写到代码目录（界面看不到、顺手采数全跳过），先自检说清楚
  warnIfDataDirUnset();
  const startedAtMs = Date.now();
  // 定时那轮在跑 → 别从命令行抢环境（2026-11-16 19:54 事故）
  const guard = checkScheduledRound(resolveDataDir());
  if (!guard.ok) {
    console.error(`⏭️ ${guard.message}`);
    process.exit(3);
  }
  const envs = resolveEnvList();
  if (!envs.length) {
    log('用法：node scripts/tk-warmup.mjs --only TK01 --minutes 10');
    log('      node scripts/tk-warmup.mjs --accounts 01,02 --minutes 10');
    return;
  }
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const stamp = new Date();
  const runFile = path.join(
    OUT_DIR,
    `${stamp.toLocaleDateString('sv-SE')}-${stamp.toTimeString().slice(0, 5).replace(':', '')}.json`,
  );

  log('');
  log('  ═══ TikTok 自动养号 ═══');
  log(`   FoxProfile: ${BASE}`);
  log(`   账号 ${envs.length} 个（串行，同一时刻只开一个环境）：${envs.join(' → ')}`);
  log(`   每号随机 ${MINUTES_RANGE[0]}~${MINUTES_RANGE[1]} 分钟${DRY ? '｜演练模式（不点赞/不关注）' : ''}`);
  // 跑之前就把「这次会搜哪些词」摊开：软件界面设的是什么、有没有生效，看这一行就知道。
  // 以前关键词写死在脚本里，用户永远不知道自己搜的是什么 —— 这条日志是给排障用的。
  if (SEARCH_ON) {
    log(`   搜索词 ${SEARCH_KEYWORDS.length} 个${CLI_KEYWORDS.length ? '（来自界面/参数）' : '（默认词库）'}：${SEARCH_KEYWORDS.slice(0, 8).join('、')}${SEARCH_KEYWORDS.length > 8 ? ` …共 ${SEARCH_KEYWORDS.length} 个` : ''}`);
  } else {
    // 关搜索时不能再打「搜索词 N 个」—— 那行会让人以为词库在生效，实际一次都不搜。
    log('   本轮不搜词（纯推荐页刷）');
  }
  // 节奏也摊开：刷几条换词、号之间歇多久 —— 界面调了没生效时，一眼能看出用的是默认还是传进来的
  log(`   节奏：${SEARCH_ON ? `刷 ${SEARCH_EVERY[0]}~${SEARCH_EVERY[1]} 条换一次词 · ` : ''}号之间歇 ${ACCOUNT_GAP[0]}~${ACCOUNT_GAP[1]} 秒`);
  log('');

  const sessions = [];
  /**
   * 把已经跑完的号立刻落盘（2026-12-14 事故）。
   *
   * 原来只有全部号跑完、main() 走到最后才写 `data/warmup/*.json` 和 `warmup-log.jsonl`。
   * 12-14 那轮老板要「跑到 18:00」，到点后我用 kill 掐掉进程 —— 前面 6 个号
   * （264 条视频 / 4026 秒）**一条都没落盘**，台账最后一条还停在凌晨 01:54，
   * 老板第二天打开软件看不到下午养过号，只能翻日志逐行数。
   *
   * 现在每养完一个号就覆盖写一次（幂等，中途被杀也保住已完成的号）。
   */
  const flushEvidence = (finished) => {
    const okN = sessions.filter((s) => s.ok).length;
    const ev = {
      at: nowIso(),
      dryRun: DRY,
      minutesRange: MINUTES_RANGE,
      endBefore: END_BEFORE ? END_BEFORE.text : null,
      finished: !!finished,
      accounts: envs,
      plannedCount: envs.length,
      okCount: okN,
      totalVideos: sessions.reduce((s, x) => s + (x.videos || 0), 0),
      totalWatchedSec: sessions.reduce((s, x) => s + (x.watchedSec || 0), 0),
      totalActions: sessions.reduce((s, x) => s + Object.values(x.counts || {}).reduce((a, b) => a + b, 0), 0),
      sessions,
    };
    try {
      fs.writeFileSync(runFile, JSON.stringify(ev, null, 2), 'utf-8');
    } catch (_) { /* 盘满/权限问题不该把整轮养号炸掉 */ }
    return ev;
  };
  /**
   * 2026-12-14 复审 P2：截止时间**今天已经过去**了 → 整轮跳过，一个号都不开。
   *
   * 原来只在循环里判 `Date.now() >= endBeforeMs()`：19:00 才设 `--end-before 18:00`，
   * 第一个号就被 break 掉 → sessions 为空 → okCount=0 → `process.exitCode = 1`，
   * 调度器把这一轮记成「失败」。老板只是想「今天别再养了」，不该红一片。
   */
  if (END_BEFORE && Date.now() >= endBeforeMs()) {
    log(`⏰ 截止时间 ${END_BEFORE.text} 已经过了（现在 ${new Date().toTimeString().slice(0, 5)}），本轮一个号都不跑`);
    log('   要现在跑：去掉 --end-before，或者把它改到今天更晚的时间');
    return;
  }
  /**
   * 2026-12-21 22:43 事故（`.reports/20261221-vm10/issues.md` #32）：
   * xnowpost 主程序被关掉后，FoxProfile 的本地服务（BASE，默认 127.0.0.1:8000）跟着没了，
   * 而养号原来是「开窗口 → Page.goto」才炸 `NS_ERROR_PROXY_CONNECTION_REFUSED`，
   * 每号重试 3 次（20/40 秒退避）白烧 6 分钟，一天三个号就这么废掉。
   * 起手先探一次：不通就一句话说清「主程序没在跑」，别再逐号试。
   */
  try {
    await fetch(`${BASE}/health`, { signal: AbortSignal.timeout(5000) });
  } catch (_) {
    log(`❌ 连不上指纹服务 ${BASE}：xnowpost 主程序没在跑（或刚被关掉）。`);
    log('   ↳ 先把 xnowpost 主程序打开再养号；否则每个号都会 NS_ERROR_PROXY_CONNECTION_REFUSED。');
    process.exitCode = 5;
    return;
  }
  for (let i = 0; i < envs.length; i++) {
    const env = envs[i];
    // 2027-01-01：用户点了「停止这一轮」→ 当前号已养完，剩下的号一个都不再开（温和停）
    if (stopRequestedByUser()) {
      const rest = envs.slice(i);
      log(`⏹️ 收到停止：当前号已养完，剩下的 ${rest.length} 个号这轮不养了（${rest.join(', ')}）`);
      break;
    }
    // 总截止：到点就不再开下一个号（当前号已正常收尾，不强杀，成果都落盘了）
    if (Date.now() >= endBeforeMs()) {
      const rest = envs.slice(i);
      log(`⏰ 到截止时间 ${END_BEFORE.text}：剩下 ${rest.length} 个号这轮不养了（${rest.join(', ')}）`);
      break;
    }
    try {
      // 每个号单独抽时长（用户要的「随机养号时长」），同一天不同号长度不一样才像真的
      const minutesForThis = planAccountMinutes(rng, MINUTES_RANGE);
      MAX_VIDEOS = videosCapFor(minutesForThis, VIDEOS_EXPLICIT);
      log(`   🎲 ${env} 这次养 ${minutesForThis} 分钟`);
      /**
       * 环境抖动重跑一次（2026-11-15 审计 P1-5）：近 469 次养号里 86 次没成，
       * 其中 26 次是「FoxProfile 没起 / 浏览器还在启动 / 页面 150 秒没就绪」——
       * 这些重跑一次往往就过了，而原来一个号失败就直接 ❌ 跳到下一个号。
       */
      /**
       * 2026-12-04：12-04 凌晨 8 个号 read ECONNRESET（内核控制通道断连），只重试 1 次不够。
       * 改成 3 次、等待 20/40/60 秒递增 —— TK05 就是第二次救回来的，说明通路会自己恢复。
       */
      const attempt = await withOneRetry(() => warmOne(env, minutesForThis), {
        gapMs: 20000,
        maxAttempts: 3,
        onBeforeRetry: (e, n) => log(`   ↻ ${env} 第 ${n} 次没成（${String(e.message).slice(0, 60)}），${20 * n} 秒后重试`),
        sleep,
      });
      if (attempt.value) sessions.push(attempt.value);
      else throw attempt.lastError;
    } catch (e) {
      log(`  ❌ ${env} 养号失败：${e.message}`);
      sessions.push({ env, error: e.message, ok: false, videos: 0, playedCount: 0, watchedSec: 0, counts: {}, problems: [e.message] });
    }
    // 每养完一个号就落盘一次：中途被 kill/断电，前面这些号的成果仍留在证据文件里
    flushEvidence(false);
    if (i < envs.length - 1) {
      const gap = Math.round(ACCOUNT_GAP[0] + rng() * (ACCOUNT_GAP[1] - ACCOUNT_GAP[0]));
      log(`  😴 歇 ${gap} 秒再开下一个号（避免两个号紧挨着活动）`);
      await sleep(gap * 1000);
    }
  }

  const okCount = sessions.filter((s) => s.ok).length;
  const totalVideos = sessions.reduce((s, x) => s + (x.videos || 0), 0);
  const totalSec = sessions.reduce((s, x) => s + (x.watchedSec || 0), 0);
  const totalActions = sessions.reduce((s, x) => s + Object.values(x.counts || {}).reduce((a, b) => a + b, 0), 0);

  // 最后一次落盘（finished=true）。中途每号结束已经写过，这次只是把「整轮跑完」这个事实补上。
  const evidence = flushEvidence(true);
  fs.appendFileSync(
    LOG_JSONL,
    // 2026-12-28：补 platform —— 三条养号流水共写这个 jsonl，YouTube 那条本来就带，
    // TikTok 这条没带，于是 167 行里 139 行看不出是哪个平台的。
    JSON.stringify({ at: evidence.at, platform: 'tiktok', accounts: envs, ok: okCount, videos: totalVideos, sec: totalSec, actions: totalActions, dryRun: DRY }) + '\n',
    'utf-8',
  );

  // 落一条「界面可见」的轮次记录：首页「已完成任务」读的就是 <数据目录>/data/runs/*.json。
  // 以前命令行养号不写这里，老板早上在软件里只看得到调度器那几轮、看不到凌晨跑的这一轮。
  // 2026-12-13：**定时任务发起的这一轮不写** —— 调度器收尾时会自己写一条带 jobId/闹钟名的记录，
  // 两处都写就变成同一轮在「已完成任务」里出现两行（12-13 01:00 那轮就是这么来的，
  // 一行「养号 TK 27 个号（命令行）」、一行「养号」，结束时间到秒都一样）。
  if (!shouldWriteOwnRunRecord()) {
    // 发起方有两处：定时任务（调度器写）与主进程助手（writeManualRunRecord 写）。
    // 日志只说「调用方自己会写」，别写死成定时任务 —— 助手叫的轮次会在日志里说假话。
    log('  轮次记录：本轮由调用方（定时任务/主程序）统一写，脚本不再重复记一条「命令行」轮次');
  } else try {
    const accounts = sessions.map((s) => ({
      env: s.env,
      level: s.ok ? 'ok' : 'error',
      text: s.ok
        ? `${s.videos || 0} 条 / 赞${s.counts?.like || 0} 藏${s.counts?.favorite || 0} 关${s.counts?.follow || 0}`
        : String(s.error || '没养成').slice(0, 100),
    }));
    const record = buildRunRecord({
      job: {
        id: null,
        label: `养号 TK ${envs.length === 16 ? '全量' : `${envs.length} 个号`}（命令行）`,
        mode: 'manual',
      },
      startedAtMs,
      finishedAtMs: Date.now(),
      // 判级全交给 run-level.js：ok / partial / failed，界面按逐号比例再决定黄还是红
      // 2026-12-14 复审 P1：分母必须是**计划要养的号数**（envs.length），不是 sessions.length ——
      // 12 个号的闹钟被截止时间/中断砍到只剩 2 个时，拿 sessions.length 当分母会判成
      // 「2/2 全部成功」亮绿卡，老板以为 12 个号都养过了。
      result: okCount === 0 ? 'failed' : (okCount < sessions.length || sessions.length < envs.length) ? 'partial' : 'ok',
      reason:
        okCount === 0
          ? '一个号都没养成'
          : sessions.length < envs.length
            ? `只跑了 ${sessions.length}/${envs.length} 个号（到截止时间或提前中断），其余没养`
            : okCount < sessions.length
              ? `${sessions.length - okCount} 个号没养成`
              : '',
      date: stamp.toLocaleDateString('sv-SE'),
      logFile: runFile,
      accounts,
      planned: envs,
    });
    const recFile = writeRunRecord(dataPath(RUNS_REL), record);
    log(`  轮次记录：${recFile}`);
  } catch (e) {
    log(`  ⚠️ 轮次记录写入失败（不影响养号本身）: ${e.message}`);
  }

  log('');
  log(`  合计：成功 ${okCount}/${sessions.length} 个号 · 共看 ${totalVideos} 条 / ${totalSec} 秒 · 动作 ${totalActions} 次`);
  log(`  证据：${runFile}`);
  // 退出码约定：
  //   0 = 全部账号都养成功（或整轮按截止时间跳过，一个号都没开）
  //   4 = 部分成功（有的号播放被拦/白屏，一条都没播；或到截止时间只跑了一部分）——
  //       调度器会记成「部分完成」，绝不记整轮失败（用户会以为熬夜白跑）。
  //   1 = 一个号都没养成 / 脚本异常
  // 2026-12-14 复审 P1：`sessions.length < envs.length` 也要算部分完成 ——
  // 之前只比 okCount 和 sessions.length，12 个号只跑 2 个会 exit 0 亮绿灯。
  if (okCount === 0) process.exitCode = 1;
  else if (okCount < sessions.length || sessions.length < envs.length) process.exitCode = 4;
}

main().catch((e) => {
  log(`  ❌ 养号失败：${e.message}`);
  process.exitCode = 1;
});
