/**
 * Instagram 自动发布器（网页版 Create 弹窗）
 *
 * 2026-11-12 用户口径：「把 Ins 的自动发布器（Create 弹窗那套上传流程）写出来」。
 *
 * ⚠️ 先说清一件事（诚实第一条）：这个文件里的**选择器是按 Ins 网页版 2026 年的公开结构写的，
 *    但我没有你的 Ins 账号，没法登录实测**。所以这里的写法刻意做了三件事：
 *      1. 每个阶段都有「多个候选选择器 + 文字兜底」，Ins 换 class 不会一次全废；
 *      2. **每一步都验证"变化真的发生了"**（按钮点完等下一步的界面出现），绝不盲点盲等；
 *      3. 卡住时**截图 + 说清卡在第几步 + 当时页面上有哪些按钮**，
 *         你把这行日志发我，我按真实结构调整 —— 而不是让你对着"发布失败"猜。
 *    第一次用请先跑演练（dryRun / --dry-run）：走到 Share 前停下，只验证流程通不通。
 *
 * 流程（网页版）：
 *   打开 ins → 点左侧「新建」→（Post/Reel 选择）→ Select from computer
 *   → 塞视频文件（走隐藏 input[type=file]，不弹系统对话框）
 *   → 裁剪页 Next → 封面页 Next → 文案页填 caption → Share → 等"已分享"
 *
 * 两个不能破的红线（和 TikTok 发布器同一套）：
 *   - **点了 Share 就绝不重试**：重试等于再发一条（err.posted = true）；
 *   - **没真的看到"已分享"就不写 confirmed:true**：写 confirmed:false，
 *     调度器据此记「未确认、不重试」，交给人核对。
 */
import path from 'path';
import fs from 'fs-extra';
import { writeJsonAtomicSync } from '../fs-atomic.js';
import { appendLedger, dataDirOfSession } from '../publish-history.js';
import { markerFileFor } from '../publish-marker.js';
import { resolveDataDir } from '../paths.js';
import { checkVideoForPlatform } from './video-spec.js';
import { clickLabel } from './page-act.js';
import { captionFits, visibleLen } from './clipboard.js';

/**
 * 按环境名反查 Ins 用户名（发布成功后要打开自己主页读作品链接）。
 * 配置里 `accounts[].username` 是脚本/采集器都依赖的那一份。
 */
function resolveUsernameForEnv(envId) {
  try {
    const cfgPath = path.join(resolveDataDir(), 'config', 'user.json');
    if (!fs.existsSync(cfgPath)) return '';
    const cfg = fs.readJsonSync(cfgPath);
    const env = String(envId || '').trim().toUpperCase();
    const hit = (cfg.accounts || []).find((a) =>
      String(a.bitEnvId || a.browserEnv || a.name || '').toUpperCase() === env);
    return hit ? String(hit.username || '').replace(/^@/, '').trim() : '';
  } catch (_) {
    return '';
  }
}
import {
  createDeadline, envBudgetMs, BudgetExceededError, MIN_RETRY_BUDGET_MS,
} from './waits.js';
// 拟人化：间隔带抖动、落点不踩正中、鼠标分段移动（固定节奏是行为指纹）
import { humanPause, jitterPoint, mouseGlide } from './humanize.js';
// 风控停手：命中即不可重试，交给调度器熔断 / 人工
import { assertNoRisk, WindControlError } from './risk-guard.js';

/**
 * 发布器打开 Ins 的入口 —— **必须带 `?hl=en`**（2026-11-14）。
 *
 * 为什么：环境的 locale 已经被设成 zh-CN（用户要中文界面看数据），
 * 于是 Ins 的 Create 弹窗、按钮、确认框**全是中文**。但本文件里所有选择器
 * 和 `clickLabel` 的按钮词表都是**按英文写的**（'OK' / 'Next' / 'Share'…），
 * 一撞上中文按钮就卡住（真机事故：中文「确定」挡住 Next → 3 分钟超时、发布失败）。
 *
 * 分工：
 *   · **手动看数据/登录** → 走 accounts:launch 的 `?hl=zh-cn`（用户看得懂）
 *   · **自动发布/采集** → 带 `?hl=en`（选择器稳定，不跟界面语言赌）
 * 弹窗词表也已经补了中文兜底（INS_DISMISS），双保险。
 */
const INS_HOME = 'https://www.instagram.com/?hl=en';

/**
 * 选择器表 —— **全部改动集中在这里**。
 *
 * 每条都是"候选数组"，按顺序试第一个能用的。加新写法直接往数组里加，
 * 不要改下面的流程代码。
 */
export const INS_SELECTORS = {
  /** 左侧栏「新建」入口（图标按钮，没有文字，只能按 aria-label / 结构找） */
  newPost: [
    'svg[aria-label=""New post""]',
    // ⚠️ 有些账号/AB 分组的侧栏里，新建按钮就叫 "Post"（2026-11-14 INS05 实测：
    //    其他号是 svg[aria-label="New post"]，它是 svg[aria-label="Post"] @(36,655)，
    //    17 个选择器全落空就是因为缺这一条）
    'svg[aria-label="Post"]',
    '[aria-label="Post"][role="link"]',
    '[aria-label="Post"][role="button"]',
    'svg[aria-label="帖子"]',
    'svg[aria-label="新帖子"]',
    'svg[aria-label="创建"]',
    'svg[aria-label="新建"]',
    '[aria-label="New post"]',
    '[aria-label="新帖子"]',
    '[aria-label="创建"]',
    '[aria-label="新建"]',
    'a[href="/create/select/"]',
    'a[href*="/create"]',
    '[role="button"][aria-label*="Create" i]',
    // 中文界面 + 文案变体（2026-11-14 INS05 实测：7 个选择器全没命中，页面停在 feed）
    '[aria-label*="创建" i]',
    '[aria-label*="新贴" i]',
    '[aria-label*="新建" i]',
    '[aria-label*="New post" i]',
    // 结构兜底：左侧导航栏里那个「+」号图标（svg 包在 a 或 div[role=button] 里）
    'nav a[href="/create/select/"]',
    'nav [role="button"]:has(svg)',
  ],
  /** 弹窗里选「帖子 / Reel」时的两个入口（新版弹窗第一步会让你选） */
  chooseReel: ['Reel', 'Reels', '릴스'],
  choosePost: ['Post', '帖子'],
  /** 从电脑选文件 */
  selectFromComputer: ['Select from computer', '从电脑中选择', 'Select From Computer'],
  /** 隐藏的文件输入（Ins 一直在 DOM 里放一个；accept 里带 video 的那个才是对的） */
  fileInputs: [
    'input[type="file"][accept*="video"]',
    'input[type="file"][accept*="mp4"]',
    'form input[type="file"]',
    'input[type="file"]',
  ],
  /** 裁剪页 / 封面页的下一步 */
  // 中文界面里这个按钮叫「继续」不是「下一步」（2026-11-14 真机截图确认）
  next: ['Next', '下一步', '继续'],
  /** 最后的发布 */
  share: ['Share', '分享', '发布'],
  /** 发布成功的判据（多个候选，命中任意一个就算成功） */
  shared: ['Your post has been shared', 'Your reel has been shared', '帖子已分享', 'Reel 已分享', 'Post shared', 'Reel shared', '已分享', '分享成功'],
  /** 文案输入框（Ins 换过三版：contenteditable div / textarea / aria-label 变体） */
  caption: [
    'div[contenteditable="true"][aria-label*="caption" i]',
    'div[contenteditable="true"][aria-label*="caption" i][role="textbox"]',
    'textarea[aria-label*="caption" i]',
    'textarea[aria-label*="Write a caption" i]',
    'div[contenteditable="true"][data-lexical-editor="true"]',
    'div[contenteditable="true"]',
  ],
  /** 弹窗正在处理（避免点 Share 太早） */
  sharing: ['Sharing', 'Sharing…', '正在分享'],
  /** 常见阻断弹窗（要点掉的） */
  blockingOk: ['OK', 'Ok', '确定', 'Got it', 'Not now', '稍后再说', 'Turn on', 'Turn Off'],
}

/** 危险词：这些按钮**永远不许**被自动点到（点了就丢掉上传的东西） */
const INS_AVOID = ['Discard', 'Delete', 'Cancel post', 'Remove', '丢弃', '删除', '放弃']

/**
 * 判断错误能不能重试。铁律：已经点过 Share 的一律不重试。
 */
export function isRetryableInsError(err) {
  /**
   * 平台风控（要验证 / 限流 / 停用）→ **一律不重试**。
   * 现在是「要验证」，重试几次就变 rate-limit，再敲就是 suspended —— 那一步不可逆。
   */
  if (err instanceof WindControlError || err?.name === 'WindControlError') return false;
  if (err instanceof BudgetExceededError || err?.name === 'BudgetExceededError') return false;
  if (err?.posted === true) return false;          // 已点 Share：重试 = 重复发帖
  // 文案填不准是确定性失败（同一个编辑器 + 同一段文案，重试只会再传一遍视频再失败），
  // 2026-12-17 复审 P1：不能靠错误文案恰好不含「上传/找不到/超时」才碰巧不重试。
  if (err?.code === 'CAPTION_INCOMPLETE') return false;
  const msg = String(err?.message || '').toLowerCase();
  if (msg.includes('未登录')) return false;
  if (msg.includes('没有视频可发布')) return false;
  if (msg.includes('没有 file input')) return true;
  if (msg.includes('上传')) return true;
  if (msg.includes('找不到')) return true;
  if (msg.includes('timeout') || msg.includes('超时')) return true;
  if (msg.includes('econnrefused') || msg.includes('target closed')) return true;
  return false;
}

/**
 * 文案拼装：和 TikTok 那边同一个口径（中文标题 + 英文标题 + 标签），
 * 但**不复用 tiktok.js 里那段**（它和发布流程耦合在一起）。
 * 改这里的标签策略时，记得同步看 tiktok.js 的「读文案」那一节，两边要一起改。
 */
export function buildCaption(titleFile, sessionPath = '') {
  let title = '';
  let titleEn = '';
  const tags = [];
  try {
    const txt = fs.readFileSync(titleFile, 'utf-8');
    const lines = txt.split('\n').map((s) => s.trim()).filter(Boolean);
    title = lines[0] || '';
    const isEnglish = (l) =>
      !/[\u4e00-\u9fff]/.test(l)
      && (l.match(/[A-Za-z]/g) || []).length >= 10
      && !l.includes('#');
    titleEn = lines.slice(1, 4).find(isEnglish) || '';
    for (const line of lines) {
      const found = line.match(/#[^\s#]+/g);
      if (found) tags.push(...found);
    }
  } catch (e) {
    title = sessionPath ? path.basename(sessionPath) : '';
  }

  // 标签去空、去重、中英交替（Ins 最多 30 个，但 5~8 个观感最好）
  const uniq = [];
  const seen = new Set();
  for (const raw of tags) {
    const t = String(raw).replace(/^#/, '').replace(/\s+/g, '');
    if (!t) continue;
    const k = t.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    uniq.push('#' + t);
  }
  const isAscii = (t) => /^#[A-Za-z0-9_]+$/.test(t);
  const en = uniq.filter(isAscii);
  const zh = uniq.filter((t) => !isAscii(t));
  const mixed = [];
  while (mixed.length < 8 && (en.length || zh.length)) {
    if (mixed.length % 2 === 0 && en.length) mixed.push(en.shift());
    else if (zh.length) mixed.push(zh.shift());
    else if (en.length) mixed.push(en.shift());
    else break;
  }

  // 优先用生成阶段写好的「描述.txt」（中英双语定稿）
  let desc = '';
  try {
    const d = path.join(path.dirname(titleFile), '描述.txt');
    if (fs.existsSync(d)) desc = fs.readFileSync(d, 'utf-8').trim();
  } catch (_) { /* 没有就用拼的 */ }

  const bag = mixed.join(' ');
  if (desc) {
    // 描述.txt 里可能已经有标签，避免重复堆一遍
    return bag && !desc.includes(mixed[0] || '\u0000') ? `${desc}\n\n${bag}` : desc;
  }
  const head = [title, titleEn].filter(Boolean).join('\n');
  return [head, bag].filter(Boolean).join('\n\n');
}

/* ────────────────────────── 页面侧工具 ────────────────────────── */

/** 页面内：按选择器找可点元素 → 返回真实坐标（和 page-act 的 FIND_TARGET 同一套铁律） */
const FIND_BY_SELECTOR = ({ sels }) => {
  const inViewport = (r) => r.width > 4 && r.height > 4
    && r.x >= -4 && r.y >= -4
    && r.x + r.width <= window.innerWidth + 4
    && r.y + r.height <= window.innerHeight + 4;
  for (const s of sels) {
    let list = [];
    try { list = Array.from(document.querySelectorAll(s)); } catch { continue; }
    for (const el of list) {
      const r = el.getBoundingClientRect();
      if (!inViewport(r)) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) < 0.05) continue;
      // 图标类元素本身很小，往上找一层可点的容器再点（Ins 的 svg 常被 div[role=button] 包着）
      const box = el.closest('[role="button"], a, button') || el;
      const br = box.getBoundingClientRect();
      const ref = br.width > 4 && br.height > 4 ? br : r;
      const cx = Math.round(ref.x + ref.width / 2);
      const cy = Math.round(ref.y + ref.height / 2);
      /**
       * ⚠️ 2026-11-13 真机踩到的：Ins 一进首页会弹「Turn on Notifications」模态框，
       * 它把整页盖住，而**被盖住的元素照样有 getBoundingClientRect 坐标** ——
       * 于是"点新建"点到了遮罩上，Create 弹窗永远不开，日志却写着"点了新建"。
       * 所以必须确认这个点真的能命中目标（elementFromPoint 落在它自己/子/父里），
       * 被浮层挡住就跳到下一个候选。
       */
      const hit = document.elementFromPoint(cx, cy);
      if (!hit) continue;
      const hitsTarget = hit === box || box.contains(hit) || hit.contains(box);
      if (!hitsTarget) continue;
      return { sel: s, cx, cy, w: Math.round(ref.width), h: Math.round(ref.height) };
    }
  }
  return null;
};

/**
 * 点掉挡路的引导/说明弹窗。
 *
 * 铁律：**只点"稍后/知道了"这一侧**，绝不能点「Turn On」（申请通知权限）、
 * 也不能点「Save」（把密码存进浏览器）。
 *
 * ⚠️ 2026-11-13 真机踩到的两个框（都在 Create 流程里挡过路）：
 *   ① 首页的「Turn on Notifications」→ Not Now
 *   ② 上传视频后的「Video posts are now shared as reels」→ **只有 OK 一个按钮**
 *      （这一条是纯说明，点 OK 不会触发任何动作，所以 OK/Got it 要放进来；
 *        只在"进 Create 之前 / 编辑阶段"调用，Share 之后一律不调）
 */
const INS_DISMISS = [
  'Not Now', 'Not now', 'Not now.', 'Later', 'Skip', 'Skip for now', 'Cancel',
  'OK', 'Ok', 'Got it', 'Sounds good', 'Dismiss',
  '稍后再说', '稍后', '以后再说', '取消', '跳过', '知道了', '好',
  /**
   * 中文界面下的确认按钮（2026-11-14 真机踩到）：
   * 环境 locale 改成 zh-CN 后，Ins 会弹「视频帖现在会以 Reels 的形式分享」，
   * 唯一按钮是 **「确定」** —— 老词表只有 'OK'/'Got it'/'知道了'/'好'，
   * exact 匹配认不出「确定」→ 弹窗一直挂着挡住 Next → 3 分钟超时、整条发布失败。
   * 同义的中文按钮一次补全，别再一个个撞。
   */
  '确定', '确认', '好的', '我明白了', '明白了', '开始使用', '继续', '关闭',
];

async function dismissPopups(page, log, { rounds = 4, log_ = null } = {}) {
  const say = log_ || log || (() => {});
  for (let i = 0; i < rounds; i++) {
    // ⚠️ exact: true 必须给：这里含 "OK" 这种两字母词，
    //    用包含匹配会点到 "excelokafor" 这类用户名链接（2026-11-13 真机真的跳到了别人主页）
    const r = await clickLabel(page, INS_DISMISS, { log: say, avoid: INS_AVOID, timeoutMs: 900, exact: true });
    if (!r.clicked) return i;      // 没有弹窗了
    await humanPause(page, 1200);
  }
  return rounds;
}

/** 页面内：当前弹窗里有哪些按钮文字（卡住时用来报"页面上有什么"，比"找不到"有用一百倍） */
const LIST_BUTTONS = () => {
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const out = [];
  const seen = new Set();
  for (const el of document.querySelectorAll('button,[role="button"],a,div[class*="Button"]')) {
    const t = norm(el.innerText);
    if (!t || t.length > 30) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none') continue;
    if (seen.has(t)) continue;
    seen.add(t);
    out.push(t);
    if (out.length >= 25) break;
  }
  return out;
};

/** 页面内：有没有这个选择器命中的可见元素 */
const HAS_SELECTOR = ({ sels }) => {
  for (const s of sels) {
    let list = [];
    try { list = Array.from(document.querySelectorAll(s)); } catch { continue; }
    for (const el of list) {
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'none') continue;
      return true;
    }
  }
  return false;
};

/** 页面内：页面上有没有出现这些文字之一 */
const HAS_TEXT = ({ texts }) => {
  const body = String(document.body?.innerText || '');
  return texts.some((t) => t && body.includes(t));
};

async function clickBySelector(page, sels, { log = () => {}, what = '按钮' } = {}) {
  const target = await page.evaluate(FIND_BY_SELECTOR, { sels }).catch(() => null);
  if (!target) return { clicked: false, why: `找不到${what}` };
  // 拟人化：落点抖 ±8px + 鼠标分段走过去（直跳正中是最容易抓的指纹）
  const p = jitterPoint(target.cx, target.cy);
  await mouseGlide(page, p.x, p.y);
  await page.mouse.click(p.x, p.y);
  log(`  🖱️ 点了${what}（${target.sel} @${target.cx},${target.cy}）`);
  return { clicked: true, sel: target.sel };
}

async function exists(page, sels) {
  return !!(await page.evaluate(HAS_SELECTOR, { sels }).catch(() => false));
}

async function hasText(page, texts) {
  return !!(await page.evaluate(HAS_TEXT, { texts }).catch(() => false));
}

async function listButtons(page) {
  return (await page.evaluate(LIST_BUTTONS).catch(() => [])) || [];
}

/**
 * 轮询等一个条件成立（页面侧条件函数或选择器存在）。
 * 统一走这里，别在各处写 while(true) + sleep。
 */
async function waitUntil(page, probe, { timeoutMs = 20000, intervalMs = 400, what = '下一步' } = {}) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (await probe()) return true;
    await humanPause(page, intervalMs);
  }
  return false;
}

/** 卡住时把现场拍下来 + 报出页面上的按钮，方便按真实结构调整选择器 */
async function dumpStuck(page, sessionPath, stage, log) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = path.join(sessionPath, `ins-stuck-${stage}-${stamp}.png`);
  try { await page.screenshot({ path: file }); } catch (_) { /* 截不到就算了 */ }
  const btns = await listButtons(page);
  const url = (typeof page.url === 'function' && page.url()) || '';
  log(`  📸 卡在「${stage}」——截图: ${path.basename(file)}`);
  log(`  📄 当时 URL: ${url}`);
  log(`  🔘 页面上的按钮: ${btns.length ? btns.join(' | ') : '(一个都没读到)'}`);
  return { file, buttons: btns, url };
}

/* ────────────────────────── 主流程 ────────────────────────── */

export async function publishToInstagram(options) {
  const budgetMs = Number.isFinite(options?.budgetMs) && options.budgetMs > 0
    ? options.budgetMs
    : envBudgetMs();
  const deadline = createDeadline(budgetMs);
  console.log(`  🧮 Ins 发布预算: ${(budgetMs / 60000).toFixed(1)} 分钟（已点 Share 的不会自动重试）`);
  return withInsRetry({ ...options, budgetMs, deadline });
}

async function withInsRetry(options, attempt = 1, maxRetries = 2) {
  try {
    return await publishToInstagramCore(options);
  } catch (err) {
    // 风控命中：只喊一声就走人（这行日志是给人工看的，说明为什么这轮不重试）
    if (err instanceof WindControlError || err?.name === 'WindControlError') {
      console.log(`  ⛔ 触发风控（${err.kind || 'unknown'}）：不重试，已交给人工/熔断`);
    }
    if (attempt <= maxRetries && isRetryableInsError(err)) {
      const d = options.deadline;
      if (d && d.remaining() < MIN_RETRY_BUDGET_MS) {
        console.log('  ⛔ 剩余预算不足，不再重试');
        throw err;
      }
      const delay = Math.min(8 * 2 ** (attempt - 1), 30) * 1000;
      console.log(`  🔄 第 ${attempt}/${maxRetries} 次重试（${delay / 1000}s 后）：${err.message}`);
      await new Promise((r) => setTimeout(r, delay));
      return withInsRetry(options, attempt + 1, maxRetries);
    }
    throw err;
  }
}

async function publishToInstagramCore(options) {
  const { sessionPath, videoFile, titleFile, envId, dryRun = false } = options;
  const deadline = options.deadline || createDeadline(options.budgetMs);
  const log = (m) => console.log(m);

  /**
   * 两种形态（2026-11-13 加图文轮播）：
   *   - 视频 → Reels，走「选 Reel → 上传 → 裁剪 → 封面 → 文案 → Share」
   *   - 多图 → 轮播（Carousel），走「多图上传 → 逐张预览 → 编辑 → 文案 → Share」
   * 两者的 Create 弹窗是同一套，差别在**上传几个文件**和中间几页。
   */
  const imageFiles = Array.isArray(options.imageFiles)
    ? options.imageFiles.filter((f) => f && fs.existsSync(f))
    : [];
  const isCarousel = imageFiles.length >= 2;
  const isVideo = !!(videoFile && fs.existsSync(videoFile));

  if (!envId) throw new Error('Ins 发布需要指定浏览器环境（envId）');
  if (!isCarousel && !isVideo) {
    throw new Error(imageFiles.length === 1
      ? '只给了一张图：Ins 单图应该走视频管线之外的「单图帖子」，当前只支持视频或 ≥2 张图的轮播'
      : '没有可发布的内容（既没有 mp4，也没有 ≥2 张图片）');
  }
  if (isCarousel && imageFiles.length > 20) {
    throw new Error(`Ins 轮播最多 20 张，现在有 ${imageFiles.length} 张`);
  }

  if (isCarousel) {
    log(`  🖼️ 图文轮播：${imageFiles.length} 张（${imageFiles.map((f) => path.basename(f)).join(', ')}）`);
  } else {
    /**
     * 发布前先体检规格（2026-11-13 加「内容生成适配」时补的）：
     * 不合规的视频发上去只会得到「点了 Share 没确认」这种没用的报错，
     * 根因（横屏/时长超限）完全看不出来。这里先拦住并说清怎么改。
     */
    const specCheck = await checkVideoForPlatform(videoFile, 'instagram');
    if (specCheck.spec && specCheck.spec.width) {
      log(`  🎞️ 视频规格: ${specCheck.spec.width}×${specCheck.spec.height}`
        + ` · ${specCheck.spec.duration}s · ${specCheck.spec.videoCodec}`
        + `${specCheck.spec.audioCodec ? `+${specCheck.spec.audioCodec}` : '（无音轨）'}`);
    }
    for (const w of specCheck.warnings) log(`  ⚠️ ${w}`);
    if (!specCheck.ok) {
      throw new Error(`视频不符合 Ins Reels 要求，未上传：\n     - ${specCheck.errors.join('\n     - ')}`);
    }
  }

  const caption = buildCaption(titleFile, sessionPath);
  log(`  📝 Ins 文案 ${caption.length} 字（上限 2200）`);
  if (caption.length > 2200) {
    log(`  ⚠️ 文案超过 2200 字，Ins 会截断 —— 现在只用前 2200 字`);
  }
  const finalCaption = caption.slice(0, 2200);

  const { openFoxPage, closeFoxPage } = await import('../collector/foxpw.js');
  let page = null;
  let posted = false;        // 已点 Share —— 之后任何异常都不许重试
  let confirmed = false;     // 真的看到"已分享"

  const writeMarker = (extra) => {
    try {
      // ⚠️ 平台隔离（2026-11-13 用户口径「每个不同的平台是要分开的」）：
      // Ins 写自己的 `.published-instagram.json`，**不碰** TikTok 的 `.published`。
      // 以前两个平台共用一个标记文件 → 谁先发，另一条就发不出去。
      writeJsonAtomicSync(path.join(sessionPath, markerFileFor('instagram')), {
        platform: 'instagram',
        publishedAt: (extra && extra.publishedAt) || new Date().toISOString(),
        url: (page && typeof page.url === 'function' && page.url()) || '',
        env: envId,
        session: path.basename(sessionPath),
        ...extra,
      }, 2);
    } catch (_) { /* ignore */ }
  };

  log(`  🌐 打开指纹环境 ${envId}（Ins）...`);
  /**
   * ⚠️ 发布必须 **minimize，不能 park 到屏幕外**（2026-11-15 实测，和 tiktok.js 同一个原因）。
   * 窗口在屏幕外时元素不可交互 → 点击/上传一律超时（`Locator.click: Timeout ... exceeded`）。
   * Ins 上传要连续点「创建 → 选择文件 → 下一步 × 3 → 分享」，比 TikTok 更需要交互，
   * 更不能冒这个险。**别再改回默认 park。**
   */
  const opened = await openFoxPage(envId, process.env.FOXPROFILE_API || '', { visible: true });
  if (!opened || !opened.page) throw new Error(`无法打开浏览器环境 ${envId}`);
  page = opened.page;

  try {
    // ── 0. 打开 Ins 首页 ────────────────────────────────
    log('  🌐 打开 instagram.com...');
    await page.goto(INS_HOME, { waitUntil: 'domcontentloaded' });
    await humanPause(page, 4000);

    // 未登录：Ins 会把首页换成登录页（有 Log in / 用户名密码框）
    const loggedOut = await hasText(page, ['Log in', 'Log In', 'Sign up', '登录', '注册'])
      && !(await exists(page, INS_SELECTORS.newPost));
    if (loggedOut) {
      throw new Error('Instagram 未登录：请先在这个指纹环境里登录账号再发布');
    }

    // ── 1. 先清掉挡路的引导弹窗，再点「新建」─────────────────
    // 2026-11-13 真机：一进首页就弹「Turn on Notifications」，整页被遮罩盖住，
    // 点「新建」全落在遮罩上 → Create 弹窗不开，日志却写着"点了新建"。
    const dismissed = await dismissPopups(page, log, { log_: log });
    if (dismissed) {
      log(`  🧹 先清掉 ${dismissed} 个引导弹窗（通知/登录信息之类，只点"稍后"那一侧）`);
      await humanPause(page, 800);
    }

    log('  ➕ 点左侧「新建」...');
    const openCreate = await clickBySelector(page, INS_SELECTORS.newPost, { log, what: '「新建」入口' });
    if (!openCreate.clicked) {
      const st = await dumpStuck(page, sessionPath, 'open-create', log);
      throw new Error(`找不到 Ins 的「新建」入口（试过 ${INS_SELECTORS.newPost.length} 个选择器）。`
        + `页面按钮: ${st.buttons.slice(0, 12).join(' / ') || '无'}。`
        + '如果 Ins 又改了入口结构，把这一行发我，我加一个选择器就行');
    }
    await humanPause(page, 2500);

    // 点完「新建」再清一次：有时点是点到了，但立刻又弹一个引导框盖在 Create 弹窗上
    await dismissPopups(page, log, { log_: log, rounds: 2 });

    // ── 2. 可能先让你选 Post / Reel ─────────────────────
    // 新版弹窗会先问"发帖子还是发 Reel"。竖屏视频选 Reel 更稳（不会被裁成 1:1）。
    if (await hasText(page, ['Select from computer', '从电脑中选择'])) {
      log('  ℹ️ 弹窗直接给了「从电脑选择」，跳过 Post/Reel 选择');
    } else {
      const reel = await clickLabel(page, INS_SELECTORS.chooseReel, { log, avoid: INS_AVOID, exact: true });
      if (reel.clicked) {
        log('  🎬 选了 Reel（竖屏视频优先）');
        await humanPause(page, 2000);
      }
    }

    // ── 3. 把文件塞进隐藏的 file input ──────────────────
    // 不用「Select from computer」按钮：那会弹系统文件对话框，浏览器内核没有拦截它的通道。
    // Ins 页面里一直有一个 input[type=file]，直接 setInputFiles 最稳。
    //
    // ⚠️ 多图（轮播）必须带**数组**：浏览器内核的 `/page/upload` 只收单个 file_path，
    //    所以多文件改走 `page.chain` → playwright 的 `set_input_files(Array)`。
    //    浏览器内核的 pw 动作是通用 getattr 调用，数组会被原样透传。
    const filesToUpload = isCarousel ? imageFiles : [videoFile];
    const uploadLabel = isCarousel ? `${imageFiles.length} 张图` : '视频';
    log(`  📤 上传${uploadLabel}（走隐藏 input[type=file]）...`);

    const doUpload = async (sel) => {
      const loc = page.locator(sel).first();
      if (!(await loc.count().catch(() => 0))) return false;
      if (isCarousel) {
        // 多图必须走数组：浏览器内核的 /page/upload 只收单个文件，
        // 所以用 FoxPage.uploadFiles（内部走 pw 链式 set_input_files(Array)）
        await page.uploadFiles(sel, filesToUpload);
      } else {
        await loc.setInputFiles(videoFile);
      }
      return true;
    };

    let uploaded = false;
    for (const sel of INS_SELECTORS.fileInputs) {
      try {
        if (await doUpload(sel)) {
          uploaded = true;
          log(`  📤 已塞入${uploadLabel}（${sel}）`);
          break;
        }
      } catch (e) {
        log(`  · 用 ${sel} 上传失败：${String(e.message || e).split('\n')[0]}`);
      }
    }
    if (!uploaded) {
      // 兜底：有些版本要先点「Select from computer」把 input 挂出来
      log('  ↻ 没找到可用的 file input，改点「Select from computer」再找一次...');
      await clickLabel(page, INS_SELECTORS.selectFromComputer, { log, avoid: INS_AVOID });
      await humanPause(page, 2500);
      for (const sel of INS_SELECTORS.fileInputs) {
        try {
          if (await doUpload(sel)) {
            uploaded = true;
            log(`  📤 已塞入${uploadLabel}（${sel}）`);
            break;
          }
        } catch (_) { /* 继续试下一个 */ }
      }
    }
    if (!uploaded) {
      const st = await dumpStuck(page, sessionPath, 'upload', log);
      throw new Error(`找不到 file input，${uploadLabel}没传上去（页面按钮: ${st.buttons.slice(0, 12).join(' / ') || '无'}）`);
    }

    // 等「下一步」出现 = 视频解码 / 图片预处理完成
    const readyWhat = isCarousel ? '图片' : '视频';
    log(`  ⏳ 等 Ins 处理${readyWhat}（出现「下一步」为止，最长 3 分钟）...`);
    /**
     * ⚠️ 轮询里**必须顺手清弹窗**（2026-11-14 真机事故）：
     * 上传完成后 Ins 会盖一层「视频帖现在会以 Reels 的形式分享」，唯一的按钮是「确定」，
     * 它把裁剪页的「继续」整个挡住。原来的 `waitUntil` 只"看"不"点"，
     * 于是等满 3 分钟直接判失败 —— 截图里页面明明已经到裁剪页了。
     * 现在每轮先 dismissPopups 再判断，弹窗一出现就被点掉。
     */
    let seenPopupWhileWaiting = 0;
    const ready = await waitUntil(page, async () => {
      const closed = await dismissPopups(page, log, { log_: log, rounds: 1 }).catch(() => 0);
      if (closed) seenPopupWhileWaiting += closed;
      if (await hasText(page, ['Discard', '丢弃'])) {
        // 编辑页出现了（有 Discard = 已经到了编辑界面）
        return true;
      }
      // 主按钮：英文 Next / 中文「继续」（中文界面里它不叫"下一步"）
      return await hasText(page, ['Next', '下一步', '继续']);
    }, { timeoutMs: 180000, intervalMs: 2000, what: 'Next' });
    if (seenPopupWhileWaiting) log(`  🧹 等待期间点掉 ${seenPopupWhileWaiting} 个挡路弹窗`);
    if (!ready) {
      const st = await dumpStuck(page, sessionPath, 'after-upload', log);
      throw new Error(`上传处理超时（3 分钟还没出现「下一步」）。页面按钮: ${st.buttons.slice(0, 12).join(' / ') || '无'}`);
    }
    log(`  ✅ ${readyWhat}已就绪（出现「下一步」）`);

    // ── 4. 裁剪页 → Next → 封面页 → Next ────────────────
    // ── 4. 编辑页 → Next →（可能再来一页）→ Next ────────
    // 视频一般是 2 页（裁剪 → 封面）；**多图轮播可能多一页**（逐张预览 → 编辑），
    // 所以上限放到 3，一旦看到 caption 输入框就立刻停（多点的风险是误触发别的按钮）。
    // 每轮之前先清弹窗：上传完常冒一个「Video posts are now shared as reels」说明框（只有 OK），
    // 它盖在 Crop 页上，Next 点不到（2026-11-13 真机截图 ins-stuck-caption-*.png）。
    const maxEditPages = isCarousel ? 3 : 2;
    for (let step = 1; step <= maxEditPages; step++) {
      if (deadline && deadline.remaining && deadline.remaining() < 20000) {
        throw new BudgetExceededError('Ins 发布预算不足，停在第 ' + step + ' 个编辑页');
      }
      await dismissPopups(page, log, { log_: log, rounds: 2 });

      const r = await clickLabel(page, INS_SELECTORS.next, { log, avoid: INS_AVOID, timeoutMs: 1500, exact: true });
      if (!r.clicked) {
        // 再清一次弹窗后重试一次（说明框可能刚出来）
        await dismissPopups(page, log, { log_: log, rounds: 2 });
        const r2 = await clickLabel(page, INS_SELECTORS.next, { log, avoid: INS_AVOID, timeoutMs: 1500, exact: true });
        if (!r2.clicked) {
          log(`  ℹ️ 第 ${step} 个编辑页没有「Next」（可能这一步不需要），继续`);
          break;
        }
      }
      await humanPause(page, 2000);

      // 进了文案页就有 caption 输入框了 → 这两页走完了
      if (await exists(page, INS_SELECTORS.caption)) {
        log('  ✅ 已到文案页（编辑/封面页走完）');
        break;
      }
    }

    // ── 5. 填文案 ──────────────────────────────────────
    const capReady = await waitUntil(page, () => exists(page, INS_SELECTORS.caption),
      { timeoutMs: 30000, intervalMs: 800, what: 'caption 输入框' });
    if (!capReady) {
      const st = await dumpStuck(page, sessionPath, 'caption', log);
      throw new Error(`没找到文案输入框（Ins 又换结构了？）。页面按钮: ${st.buttons.slice(0, 12).join(' / ') || '无'}`);
    }

    // ⚠️ Ins 的 caption 是 contenteditable div，`fill()` 经常不触发 React 的 onChange
    //   （保存后等于没写）。项目里改账号资料时踩过同一个坑，这里用
    //   「点进去 → Ctrl+A → Delete → insertText」。
    let filled = false;
    const wantCaption = visibleLen(finalCaption);
    let lastGotLen = 0;
    for (const sel of INS_SELECTORS.caption) {
      try {
        const loc = page.locator(sel).first();
        if (!(await loc.count().catch(() => 0))) continue;
        await loc.click({ timeout: 5000 });
        await page.keyboard.press('Control+a');
        await page.keyboard.press('Delete');
        await page.keyboard.insertText(finalCaption);
        await humanPause(page, 800);
        // 读回校验：文案真的进去了才算
        const got = await page.evaluate(({ s }) => {
          const el = document.querySelector(s);
          if (!el) return '';
          return el.isContentEditable ? el.innerText : (el.value || '');
        }, { s: sel }).catch(() => '');
        // 2026-12-17 与 TikTok 同一类缺陷（复审 P1 举一反三）：原来只要读回 ≥10 字就算写入成功，
        // 250 字的文案只进去 10 个字也会照样点 Share 发出去。改成和 TikTok 同一把尺：±max(2, 2%)。
        // 字数口径用 visibleLen（去掉零宽字符再数）——`trim()` 不去 U+200B，
        // 页面上几个零宽就能把「少了 #aigc」抬进合格区间（复审 P0）。
        const gotLen = visibleLen(got);
        lastGotLen = gotLen;
        // wantCaption === 0（这条内容本来就没配文案）不算失败
        if (!wantCaption || captionFits(gotLen, wantCaption)) {
          filled = true;
          log(`  ✍️ 文案已写入（${gotLen} 字，${sel}）`);
          break;
        }
        log(`  · ${sel} 读回 ${gotLen} 字 / 预期 ${wantCaption} 字，没填准，换下一个写法`);
      } catch (e) {
        log(`  · 用 ${sel} 填文案失败：${String(e.message || e).split('\n')[0]}`);
      }
    }
    if (!filled) {
      const st = await dumpStuck(page, sessionPath, 'caption-fill', log);
      const err = new Error(`文案没填准（${lastGotLen}/${wantCaption} 字，换过 ${INS_SELECTORS.caption.length} 种写法），已停止发布，避免发出缺字或重复内容。`
        + `页面按钮: ${st.buttons.slice(0, 12).join(' / ') || '无'}`);
      err.code = 'CAPTION_INCOMPLETE';
      throw err;
    }

    // ── 6. 演练模式：走到这里正好停（还没点 Share，什么都没有真的发出去）────
    if (dryRun) {
      log('  🧪 演练模式：已走到 Share 前，不再点（什么都没发出）');
      writeMarker({ note: 'dry-run', confirmed: false });
      return '';
    }

    // ── 6.5 🛑 上传完成、还没点 Share —— 唯一该看风控的时机 ──────
    // 命中就抛 WindControlError（不 catch）：withInsRetry 判它不可重试，直接收尾交给人工。
    // 继续重试只会把「要验证」推成「停用」，那一步不可逆。
    await assertNoRisk(page);

    // ── 7. 点 Share ────────────────────────────────────
    log('  🚀 点 Share...');
    const shareClick = await clickLabel(page, INS_SELECTORS.share, { log, avoid: INS_AVOID, timeoutMs: 1500, exact: true });
    if (!shareClick.clicked) {
      const st = await dumpStuck(page, sessionPath, 'share', log);
      throw new Error(`找不到「Share」按钮（页面按钮: ${st.buttons.slice(0, 15).join(' / ') || '无'}）`);
    }

    // ⚠️ 从这里开始：不管发生什么都不能重试（已经点过 Share 了）
    posted = true;
    writeMarker({ note: 'share-clicked', confirmed: false });
    log('  ⏳ 已点 Share，等 Ins 确认（最长 3 分钟）...');

    /**
     * 成功的判据**只认明确文案**。
     *
     * 2026-11-13 踩的坑：第一版是「弹窗关了就算成功」—— 真发了一条，日志写
     * 「✅ Ins 发布成功并已确认」，去主页一看 **0 posts**，Ins 根本没收到。
     * 弹窗被关掉可能是**出错**，不等于发布成功。现在的口径：
     *   ① 看到 "Your reel has been shared" / "Post shared" 之类 → 确认成功；
     *   ② 看到明确失败文案（Couldn't share / Something went wrong …）→ 立刻判失败；
     *   ③ 都没有 → 记「已点但未确认」，**绝不当成功**。
     */
    const FAIL_TEXTS = [
      "Couldn't share", 'Could not share', 'Something went wrong', 'Try again',
      'Unable to share', 'Failed to share', '无法分享', '分享失败', '出错了',
    ];

    let ok = false;
    let failText = '';
    const t0 = Date.now();
    let shotRound = 0;
    while (Date.now() - t0 < 180000) {
      if (await hasText(page, INS_SELECTORS.shared)) { ok = true; break; }
      if (await hasText(page, FAIL_TEXTS).catch(() => false)) {
        const btns = await listButtons(page);
        failText = `Ins 报错（页面按钮: ${btns.slice(0, 8).join(' / ')}）`;
        break;
      }
      await humanPause(page, 1500);
      // 每 20 秒留一张证据：出问题时能看清"点完 Share 之后页面到底变成了什么"
      if ((Date.now() - t0) / 1000 > shotRound * 20 + 20) {
        shotRound += 1;
        try {
          await page.screenshot({ path: path.join(sessionPath, `ins-after-share-${shotRound}.png`) });
        } catch { /* ignore */ }
      }
    }

    if (!ok) {
      const st = await dumpStuck(page, sessionPath, 'after-share', log);
      const err = new Error(failText
        ? `Ins 拒绝了这次发布：${failText}。已点过 Share，不自动重试`
        : `已点 Share 但 3 分钟内没看到「已分享」确认 —— 不作成功处理`
          + `（页面按钮: ${st.buttons.slice(0, 10).join(' / ') || '无'}）。请到 Ins 主页核对这条发出去没有`);
      err.posted = true;
      throw err;
    }

    confirmed = true;
    writeMarker({ note: 'confirmed', confirmed: true });

    /**
     * 读作品链接（2026-11-13 修）：
     * 以前读的是 `page.url()` —— 但点完 Share，Ins 会把页面**切回首页**，
     * 拿到的永远是 `https://www.instagram.com/`，于是账本里 url 全是空、标记里存的是主页。
     * 现在：发布成功后打开自己的主页，读**第一张贴子**的链接（刚发的就是最新那张）。
     * 有了真链接，账号页/历史页能点进去，也能做"这条后来是不是被平台删了"的核对。
     */
    let url = '';
    try {
      const me = resolveUsernameForEnv(envId);
      if (me) {
        await page.goto(`https://www.instagram.com/${encodeURIComponent(me)}/?hl=en`, { waitUntil: 'domcontentloaded' });
        await humanPause(page, 3500);
        const first = await page.evaluate(() => {
          for (const a of document.querySelectorAll('a[href*="/p/"], a[href*="/reel/"]')) {
            const r = a.getBoundingClientRect();
            if (r.width < 16 || r.height < 16) continue;
            const href = a.getAttribute('href') || '';
            if (/\/(p|reel)\/[A-Za-z0-9_-]+/.test(href)) return href.split('?')[0];
          }
          return '';
        }).catch(() => '');
        if (first) url = `https://www.instagram.com${first}`;
      }
    } catch (_) { /* 读不到就算了，不影响"已发布"的结论 */ }

    if (url) {
      log(`  🔗 作品链接: ${url}`);
      // 把链接补进标记（先写的那份 confirmed 没有 url）
      writeMarker({ note: 'confirmed', confirmed: true, url, postUrl: url });
    } else {
      log('  ℹ️ 没读到作品链接（不影响已发布的判定，主页帖子列表会自己长出来）');
    }

    log('  ✅ Ins 发布成功并已确认');
    try {
      const dd = dataDirOfSession(sessionPath);
      if (dd) {
        appendLedger(dd, {
          at: new Date().toISOString(),
          platform: 'instagram',
          env: envId,
          session: path.basename(sessionPath),
          url,
          confirmed: true,
        });
      }
    } catch (_) { /* 账本写失败不影响发布结果 */ }

    return url;
  } catch (err) {
    // 已点 Share 却没确认 → 写成"未确认"，绝不当成功
    if (posted && !confirmed) {
      try {
        writeMarker({
          platform: 'instagram',
          // env 必写：`output-scan` 的「整号暂停」靠标记里的 env 认号（复审 P1）
          ...(String(envId || '').trim() ? { env: String(envId).trim().toUpperCase() } : {}),
          note: 'share-clicked-unconfirmed',
          confirmed: false,
          unconfirmedReason: String(err.message || err).slice(0, 300),
        });
      } catch (_) { /* ignore */ }
      err.posted = true;
    }
    throw err;
  } finally {
    if (options.keepWindow !== true && page) {
      // 发布收尾顺手采集一次（与 tiktok.js 同口径，2026-12-10 晚）：
      // 窗口还在、登录态刚用过，单号多花 3~6 秒；事后再重开环境要 30~60 秒。
      // keepWindow 时**不采** —— 那路径是留给人工看失败现场的，一导航就看不见了。
      try {
        const { collectAndLog } = await import('../collector/quick.js');
        await collectAndLog(page, (m) => console.log(m), { env: envId });
      } catch (e) {
        console.warn(`  ⚠️ 发布后顺手采数跳过（不影响发布结果）：${String(e?.message || e).slice(0, 120)}`);
      }
      try { await closeFoxPage(envId, process.env.FOXPROFILE_API || ''); }
      catch (e) { console.warn(`  ⚠️ 关闭环境 ${envId} 失败: ${e.message}`); }
    }
  }
}

export { INS_HOME };
