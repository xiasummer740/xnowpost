/**
 * TikTok 自动发布器
 * 通过浏览器内核浏览器（Camoufox）打开已登录 TikTok Studio 并上传视频
 */
import path from 'path';
import fs from 'fs-extra';
import { BrowserTracer } from './debug-trace.js';
import { writeJsonAtomicSync } from '../fs-atomic.js';
import { appendLedger, dataDirOfSession } from '../publish-history.js';
import { handleDialogs, findFatalDialog } from './dialogs.js';
import { releaseMessage, releaseNote } from './check-wording.js';
// 「确认公开」必须认到**这一条**作品，不能靠整页出现过「所有人」
import { titleKey, pickOwnBlock, verdictOf, collectBlocksFn, freshDateRe, matchesOwnTitle } from './publish-verify.js';
import {
  createDeadline, assertBudget, budgetedWait, envBudgetMs,
  BudgetExceededError, MIN_RETRY_BUDGET_MS,
} from './waits.js';
// 拟人化：间隔带抖动、落点不踩正中、鼠标分段移动（固定节奏是行为指纹）
import { humanPause, jitterPoint, mouseGlide } from './humanize.js';
// 风控停手：命中即不可重试，交给调度器熔断 / 人工
import { assertNoRisk, WindControlError } from './risk-guard.js';

/**
 * 判断错误是否为可重试类型（网络/环境/超时等临时故障）
 */
export function isRetryableError(err) {
  /**
   * 平台风控（要验证 / 限流 / 停用）→ **一律不重试**。
   * 风控是阶梯式的：现在是「要验证」，重试几次就变成 rate-limit，再敲就是 suspended，
   * 那一步不可逆。停手交给调度器熔断 / 人工过一次验证，号还能救回来。
   */
  if (err instanceof WindControlError || err?.name === 'WindControlError') return false;
  // 预算耗尽 → 绝不能重试：再跑一轮只会又被宿主超时杀掉
  if (err instanceof BudgetExceededError || err?.name === 'BudgetExceededError') return false;
  /**
   * 文案填不完整（CAPTION_INCOMPLETE）→ **绝不重试**（2026-12-17 复审 P1）。
   *
   * 原来这里没有显式红线：不重试只是因为错误文案恰好不含「超时」等关键词（第 65 行有
   * `msg.includes('超时')`）。哪天把文案改成带时间的描述，就会立刻变成「重开环境 +
   * 重传视频 + 重开 AI 开关」各 3 次，单次 2~3 分钟，还会拖住后面几十个号排队。
   * 这条失败是**确定性**的（虚拟机剪贴板不完整），重试一模一样的结果，只会白烧时间。
   */
  if (err?.code === 'CAPTION_INCOMPLETE') return false;
  // 已经点过发布按钮 → 绝不能重试：重试 = 重新上传，可能重复发布
  if (err?.posted === true) return false;
  /**
   * TikTok 明确拒绝（err.rejected=true）→ **同轮不重试**（2026-11-21 收紧，原为 return true）。
   *
   * 拒绝的判据来自 Toast 文案，而文案可能误判：pm_1226/pm_1253 两轮里，12 分钟预算中
   * 「被拒」重试 3 次，每次都已经真发出去了 —— 内容页 4 条重复作品就是这么来的。
   * 成功词优先（classifyPostToast）堵住了主要误判，但只要 reject 判错一次，
   * 同轮重试就等于立刻重复发一条（重试要重开环境 + 重新上传，3~5 分钟）。
   * 而 markPublishRejected() 现在写的是 FAILED(published:true) + .published(note=post-clicked-unconfirmed)，
   * scanUnpublished 下一轮会判 skip —— **不再自动重发**（2026-11-21 实测：被拒时视频往往已发出，
   * 自动重发就是一条变四条；宁可少发一条等人工核对）。
   */
  if (err?.rejected === true) return false;
  const msg = (err?.message || '').toLowerCase();
  // 明确不可重试的
  if (msg.includes('没有视频可发布')) return false;
  if (msg.includes('未登录')) return false;
  if (msg.includes('already posted') || msg.includes('.published')) return false;
  // 以下可重试
  if (msg.includes('无法打开浏览器环境')) return true;
  if (msg.includes('file chooser') || msg.includes('FileChooser')) return true;
  if (msg.includes('无法上传')) return true;
  if (msg.includes('上传处理超时')) return true;
  if (msg.includes('检查超时')) return true;
  if (msg.includes('找不到 file input')) return true;
  if (msg.includes('找不到 ai switch')) return true;
  if (msg.includes('发布按钮不可见')) return true;
  if (msg.includes('发布按钮被禁用')) return true;
  if (msg.includes('发布按钮未能点击')) return true;  // 未点上按钮 = 什么都没发出，重试安全
  if (msg.includes('timeout') || msg.includes('超时')) return true;
  if (msg.includes('econnrefused') || msg.includes('econnreset') || msg.includes('etimedout')) return true;
  if (msg.includes('net::')) return true;  // Chrome 网络错误
  if (msg.includes('target closed')) return true;  // 浏览器意外关闭
  if (msg.includes('protocol error')) return true;  // CDP 协议错误
  return false;  // 其他未知错误不重试
}

/**
 * 点完 Post 后页面上可能出现的两类提示。
 *
 * 成功词必须**优先于**失败词判：TikTok 的 Toast 容器会同时留着本轮和历史的条目，
 * 2026-11-21 pm_1226（TK05）12:28:51 弹出「Video published」，12:28:56 同容器里
 * 还能读到「Upload failed」—— 只认失败词就会把发成功的判成拒绝，撤销 .published
 * 并重试，最终同一份内容重复发布 4 条。
 */
export const TIKTOK_SUCCESS_TEXTS = [
  'Video published', 'Post published', 'Your video is being uploaded',
  '发布成功', '已发布', 'published successfully',
];

export const TIKTOK_REJECT_TEXTS = [
  'Something went wrong', 'Try again', 'different video', "Couldn't publish",
  'Could not publish', 'Unable to upload', 'Failed to publish', 'Upload failed',
  'This video cannot', "This post couldn't", '视频无法发布', '无法分享', '分享失败',
  '上传失败', '发布失败', '出错了', '请重试',
];

/**
 * 把一段页面文本归类成「已发布 / 被拒 / 没线索」。
 * @param {string} text Toast 队列或 Toast 容器里的文本
 * @returns {{ kind: 'ok'|'reject'|'', reason: string }}
 */
export function classifyPostToast(text) {
  const low = String(text || '').toLowerCase();
  for (const w of TIKTOK_SUCCESS_TEXTS) {
    if (low.includes(w.toLowerCase())) return { kind: 'ok', reason: w };
  }
  for (const w of TIKTOK_REJECT_TEXTS) {
    if (low.includes(w.toLowerCase())) return { kind: 'reject', reason: w };
  }
  return { kind: '', reason: '' };
}

/**
 * 带重试的发布包装
 * ⚠️ 两条安全红线：
 *   1. 已经点过发布按钮的错误（err.posted=true）绝不重试 —— 重试会重新上传，可能重复发布；
 *   2. 剩余预算不足以再跑一轮（< MIN_RETRY_BUDGET_MS）时不再重试，直接抛出，
 *      避免被宿主超时杀在半路（P2-5）。
 */
async function publishWithRetry(options, attempt = 1, maxRetries = 3) {
  try {
    return await publishToTikTokCore(options);
  } catch (err) {
    // 风控命中：只喊一声就走人（这行日志是给人工看的，说明为什么这轮不重试）
    if (err instanceof WindControlError || err?.name === 'WindControlError') {
      console.log(`  ⛔ 触发风控（${err.kind || 'unknown'}）：不重试，已交给人工/熔断`);
    }
    const isRetryable = isRetryableError(err);
    if (attempt <= maxRetries && isRetryable) {
      const deadline = options.deadline;
      if (deadline && deadline.remaining() < MIN_RETRY_BUDGET_MS) {
        console.log(`  ⛔ 剩余预算 ${(deadline.remaining()/1000).toFixed(0)}s 不足以再重试一轮，直接结束`);
        throw err;
      }
      const delay = Math.min(10 * Math.pow(2, attempt - 1), 60) * 1000; // 10s, 20s, 40s
      if (deadline && deadline.remaining() < delay + MIN_RETRY_BUDGET_MS) {
        console.log(`  ⛔ 剩余预算不足以等待重试间隔 ${delay/1000}s，直接结束`);
        throw err;
      }
      console.log(`  🔄 第 ${attempt}/${maxRetries} 次重试 (${delay/1000}s 后)...`);
      console.log(`    原因: ${err.message}`);
      await new Promise(r => setTimeout(r, delay));
      return publishWithRetry(options, attempt + 1, maxRetries);
    }
    if (attempt > 1 && isRetryable) {
      console.log(`  ❌ 重试 ${maxRetries} 次后仍失败`);
    }
    throw err;
  }
}

/**
 * 发布视频到 TikTok（对导出函数使用重试包装）
 * @param {object} options
 * @param {number} [options.budgetMs] 总耗时预算（毫秒）。默认取环境变量
 *        XNOWPOST_PUBLISH_BUDGET_MS，再退回 30 分钟。
 *        调用方应传入**小于宿主超时**的值，否则仍会被杀在半路。
 */
export async function publishToTikTok(options) {
  const budgetMs = Number.isFinite(options?.budgetMs) && options.budgetMs > 0
    ? options.budgetMs
    : envBudgetMs();
  const deadline = createDeadline(budgetMs);
  // ⚠️ 图标不能用 ⏱️：日志分类器把行内 ⏱️ 当"超时失败"
  //    （electron/main.js 的 isFailure 与系统通知条件都是 /❌|⏱️|⚠️.*未确认/），
  //    于是每发一条视频就记一条 [ERROR]、弹一次「XNOWPost 定时任务异常」
  //    —— 2026-10-29 一天 9 条假错误 + 12 次误弹窗。
  console.log(`  🧮 发布预算: ${(budgetMs / 60000).toFixed(1)} 分钟（超过就提前收尾；已点过的不会再自动重试，未确认请人工核对）`);
  return withActionLog(options?.sessionPath, () => publishWithRetry({ ...options, budgetMs, deadline }));
}

/**
 * 逐动作实时日志（publish.log）
 *
 * 为什么需要它：调度器用 spawnSync 跑发布器，子进程 stdout 要等**退出时一次性回放**，
 * 所有行的时间戳都一样 —— 出了事故只能靠猜"到底卡在哪一步"。
 * `browser-trace.json` 又只记了 3 个 trace.step（展开/AI 开关/点发布），远不够。
 *
 * 这里把发布期间的**每一条日志**都按真实时间追加到 `<会话目录>/publish.log`：
 *     +1234ms  Δ  456ms  🖱️ Post 已在视口内 → 按坐标点击
 * 于是"全部动作 + 各自耗时"是可复盘的事实，而不是推断。
 */
function withActionLog(sessionPath, fn) {
  if (!sessionPath) return fn();
  const file = path.join(sessionPath, 'publish.log');
  const orig = console.log;
  const t0 = Date.now();
  let last = t0;
  try { fs.writeFileSync(file, `# 发布动作日志（每行：累计秒 + 与上一动作的间隔）\n`, 'utf-8'); } catch { /* 目录只读就算了 */ }
  console.log = (...args) => {
    const now = Date.now();
    const text = args.map((a) => (typeof a === 'string' ? a : String(a))).join(' ');
    const line = `+${String(((now - t0) / 1000).toFixed(1)).padStart(6)}s  Δ${String(now - last).padStart(6)}ms  ${text.replace(/\s*\n\s*/g, ' ⏎ ')}`;
    last = now;
    try { fs.appendFileSync(file, line + '\n'); } catch { /* 忽略写盘失败 */ }
    orig(...args);
  };
  const restore = () => { console.log = orig; };
  let out;
  try {
    out = fn();
  } catch (err) {
    restore();
    throw err;
  }
  if (out && typeof out.then === 'function') return out.finally(restore);
  restore();
  return out;
}

/**
 * 发布核心逻辑（不包含重试）
 */
async function publishToTikTokCore(options) {
  const { sessionPath, videoFile, titleFile, envId, apiKey } = options;
  // 预算 deadline 由 publishToTikTok 创建（直接调用本函数时兜底为默认预算）
  const deadline = options.deadline || createDeadline(options.budgetMs);

  if (!videoFile) {
    throw new Error('没有视频可发布');
  }

  // 读文案
  // 文案.txt 的结构（src/index.js 生成）：
  //   第 1 行 = 中文标题（钩子）
  //   第 2 行 = 英文标题
  //   中间   = 分镜文字（中文）
  //   末行   = #标签
  // 以前只取第 1 行 + 标签，英文标题被丢掉 → 海外用户完全看不懂。
  // 现在发「中英双语」：中文标题 + 英文标题 + 标签，国内外都能读懂。
  let title = '';
  let titleEn = '';
  let tags = [];
  try {
    const txt = fs.readFileSync(titleFile, 'utf-8');
    const lines = txt.split('\n').map((s) => s.trim()).filter(Boolean);
    title = lines[0] || '';
    // 英文标题：后续几行里第一行"不含中文、字母够多、不是标签行"的
    const isEnglishLine = (l) =>
      !/[\u4e00-\u9fff]/.test(l) && (l.match(/[A-Za-z]/g) || []).length >= 10 && !l.includes('#');
    titleEn = lines.slice(1, 4).find(isEnglishLine) || '';
    for (const line of lines) {
      const found = line.match(/#[^\s#]+/g);
      if (found) tags.push(...found);
    }
    // 标签中英各占一半更划算：纯中文标签海外用户刷不到，纯英文又丢了中文流量
    // 带空格的标签（"#secure browsing"）不是合法标签，先去掉空格再判中英
    const uniq = [];
    const seenLower = new Set();
    for (const raw of tags) {
      const t = raw.replace(/^#/, '').replace(/\s+/g, '');
      if (!t) continue;
      const k = t.toLowerCase();
      if (seenLower.has(k)) continue;
      seenLower.add(k);
      uniq.push('#' + t);
    }
    const isAsciiTag = (t) => /^#[A-Za-z0-9_]+$/.test(t);
    const en = uniq.filter(isAsciiTag);
    const zh = uniq.filter((t) => !isAsciiTag(t));
    const mixed = [];
    while (mixed.length < 6 && (en.length || zh.length)) {
      if (mixed.length % 2 === 0 && en.length) mixed.push(en.shift());
      else if (zh.length) mixed.push(zh.shift());
      else if (en.length) mixed.push(en.shift());
      else break;
    }
    tags = mixed;
  } catch (e) {
    console.warn(`  ⚠️ 读文案失败: ${e.message}`);
    title = path.basename(sessionPath) || '';
  }

  console.log(`  📝 标题: ${title.substring(0, 50)}`);
  if (titleEn) console.log(`  🌍 英文标题: ${titleEn.substring(0, 60)}`);
  if (tags.length) console.log(`  🏷️ 标签: ${tags.join(' ')}`);

  // 发布文案优先用生成阶段写好的「描述.txt」（中英双语定稿），没有才现场拼
  let captionOverride = '';
  try {
    const descPath = path.join(path.dirname(titleFile), '描述.txt');
    if (fs.existsSync(descPath)) {
      captionOverride = fs.readFileSync(descPath, 'utf-8').trim();
      if (captionOverride) console.log(`  🌐 使用双语描述.txt (${captionOverride.length} 字)`);
    }
  } catch (_) {}

  // 浏览器（浏览器内核）：浏览器由浏览器内核启动（指纹/代理才对），
  // 这里拿到的是 Playwright 形状的 page，下面所有定位/点击逻辑原样可用。
  const { openFoxPage, closeFoxPage } = await import('../collector/foxpw.js');

  console.log(`  🌐 打开指纹环境 ${envId}...`);
  let result;
  try {
    /**
     * ⚠️ 发布必须 **minimize，不能 park 到屏幕外**（2026-11-15 实测）。
     *
     * 07:00 那轮 11 个号全失败，日志是 `Locator.click: Timeout 8000ms exceeded` +
     * `btn.boundingBox is not a function`。前者的根因就是窗口在屏幕外：
     * 元素虽然存在于 DOM，但不可交互 → Playwright 形状的 click 一律超时。
     * （这和 TikTok 养号 5M 那轮踩到的是同一类问题：park 会让媒体/交互降级。）
     *
     * minimize 到任务栏不影响操作，但窗口仍是"可见"状态，点击/上传都正常。
     * **别再改回默认 park。**
     */
    result = await openFoxPage(envId, process.env.FOXPROFILE_API || '', { visible: true });
  } catch (e) {
    throw new Error(`无法打开浏览器环境 ${envId}: ${e.message}`);
  }
  if (!result) {
    throw new Error(`无法打开浏览器环境 ${envId}`);
  }

  const { context } = result;
  let publishedUrl = '';
  let screenshotDir = sessionPath;  // 仅 error 截图保留
  let postedYet = false;  // 是否已点发布按钮 — 移到 try 外面，catch 也能访问
  let publishSuccess = false;  // 发布后页面是否跳离 /upload，决定是否关窗口
  let unconfirmedReason = '';  // 未确认的具体原因（区分「已发出·审查中」vs「被拒」vs「跳转失败」）
  let page = null;   // 提到 try 外面：否则 catch 里引用会 ReferenceError 被静默吞掉
  let trace = null;
  let sense = null;  // 页面观察器（page-sense）
  let reactor = null; // 浮层反应器（眼睛 + 手）
  let windowClosed = false;

  // P2-13：无论成功、失败还是超预算，本环境窗口都要关掉，否则窗口无限累积。
  // （旧实现只在 publishSuccess 时关闭，卡在"已点击但未确认"时窗口永远留着）
  // 需要人工排查页面时，调用方可传 keepWindowOnFailure: true。
  const keepWindow = options.keepWindow === true || options.keepWindowOnFailure === true;
  const closeWindow = async () => {
    if (windowClosed) return;
    windowClosed = true;
    try { await closeFoxPage(envId, process.env.FOXPROFILE_API || ''); }
    catch (e) { console.warn(`  ⚠️ 关闭指纹环境 ${envId} 失败: ${e.message}`); }
  };

  // 记录"已点击发布、但结果未确认"：
  // 保留"确实点过按钮"的证据（避免重复上传），同时明确标注 confirmed=false，
  // 不让上层把它当成"确认发布成功"。
  const markUnconfirmed = (reason) => {
    try {
      const p = path.join(sessionPath, '.published');
      let prev = {};
      try { if (fs.existsSync(p)) prev = fs.readJsonSync(p); } catch (_) { /* ignore */ }
      writeJsonAtomicSync(p, {
        ...prev,
        platform: 'tiktok',
        publishedAt: prev.publishedAt || new Date().toISOString(),
        url: (page && page.url()) || prev.url || '',
        note: 'post-clicked-unconfirmed',
        confirmed: false,
        unconfirmedReason: reason,
        env: envId,
        session: path.basename(sessionPath),
        title: (title || '').slice(0, 120),
      }, 2);
    } catch (_) { /* ignore */ }
  };

  /**
   * TikTok 报「拒绝」时的处置 —— **2026-11-21 修正，旧实现会造重复作品**
   *
   * 旧实现在这里无条件删掉 `.published` 再写 `FAILED(published:false)`，前提假设是
   * 「被拒 = 视频没发出」。真机数据证明这个假设不成立：
   *
   *   账本 `pm_1226`（TK05）04:28:50 / 04:30:07 / 04:31:33 / 04:33:20 各写一行 `/upload`
   *   账本 `pm_1253`（TK09）04:56:07 / 04:57:22 / 04:58:48 / 05:00:32 同样四行
   *   → 每次点 Post 都真发出去了，TK05 内容页也确实有那 4 条一模一样作品
   *   → 而 FAILED 里写的是「Upload failed（视频未发出）」/「Something went wrong（视频未发出）」
   *
   * 于是下一轮 `scanUnpublished` 按 `retry-publish` 又发一次，**一条内容变成四条**。
   * 教训：Toast 文案（`Upload failed` / `Something went wrong`）不能作为「没发出」的判据 ——
   * 上传失败可能只是缩略图/元数据那一步挂了，视频本体已经进了平台。
   *
   * 现在的处置：**保留 `.published` 并标成 `post-clicked-unconfirmed`**，
   * 同时 FAILED 里写 `published:true` + `note:post-clicked-unconfirmed`。
   * `classifySession` 两条路都判 `skip`（reason=unconfirmed / failed-published）——
   * **宁可少发一条等人工核对，也绝不重复发四条。**
   */
  const markPublishRejected = (rejectText) => {
    try {
      markUnconfirmed(`TikTok 报拒绝「${rejectText}」，但已点过 Post，无法排除视频已发出，按未确认处理`);
      writeJsonAtomicSync(path.join(sessionPath, 'FAILED'), {
        stage: '发布被拒',
        reason: `TikTok 拒绝发布：${rejectText}`,
        at: new Date().toISOString(),
        published: true,
        note: 'post-clicked-unconfirmed',
        env: envId,
        session: path.basename(sessionPath),
      }, 2);
      console.log('  ⏸️ 已标「点过 Post 但未确认」→ 下一轮**不会**自动重发（防一条变四条），请人工核对内容页');
    } catch (e) {
      console.warn(`  ⚠️ 失败标记写入失败: ${e.message}`);
    }
  };

  try {
    // 浏览器内核已经把环境的页面开好了，直接用（没有 context.newPage 这一步）
    page = result.page;

    // 操作追踪器
    trace = new BrowserTracer(page, sessionPath);

    // 「眼睛」：后台持续观察页面变化，写到 <会话目录>/page-events.log。
    // 有了它，弹窗什么时候出现/消失、按钮什么时候可点、上传进度、点击坐标、
    // 谁把页面滚了 —— 全部是事实，不用再靠推断。
    try {
      const { startSensing, startOverlayReactor } = await import('./page-sense.js');
      sense = await startSensing(page, {
        logFile: path.join(sessionPath, 'page-events.log'),
        shotDir: sessionPath,
        intervalMs: 300,
        log: (m) => console.log(m),
      });
      // 「手」：常驻反应器 —— 浮层一出现就在 0.3~0.8 秒内按策略点掉并复验，
      // 不再依赖"恰好走到某个 handleDialogs 调用点"才能处理弹窗。
      reactor = await startOverlayReactor(page, {
        intervalMs: 500,
        log: (m) => console.log(m),
        shot: sense ? sense.shot : null,   // 看见浮层的那一刻拍照留证
      });
    } catch (err) {
      console.log(`  ⚠️ 页面观察未启动（不影响发布）: ${(err.message || '').split('\n')[0]}`);
    }

    // 只有「真的点了 Post 按钮」才写 .published 标记。
    // 标记一旦写入，findUnpublished() 就永久跳过该内容，
    // 所以绝不能在没有点击的情况下写（否则会静默丢内容）。
    //
    // ⚠️ 语义：这里写的是 `confirmed: false`（"点过了，但还没确认公开"）。
    // 旧写法在**点击瞬间**就写 confirmed:true —— 而点击之后还要经历跳转 + 渲染 +
    // 审查（最长 15 分钟），中途被 SIGKILL（调度器超时、进程强制 exit）就永远停在
    // "已确认成功"，账号页「最后发布」和轮次回报都会把它当成功。现在只有真的
    // 看到「所有人」/「仅自己消失」才由 markConfirmed() 升级成 true。
    let clickedAt = '';
    const markPublishedNow = (note = '') => {
      try {
        clickedAt = clickedAt || new Date().toISOString();
        writeJsonAtomicSync(path.join(sessionPath, '.published'), {
          publishedAt: clickedAt,
          platform: 'tiktok',
          url: page.url() || '',
          note: note || 'post-clicked',
          env: envId,
          session: path.basename(sessionPath),
          title: (title || '').slice(0, 120),
          confirmed: false,
        }, 2);
        console.log('  📝 .published 已标记（已点击，待确认公开）');
        appendLedger(dataDirOfSession(sessionPath), {
          env: envId,
          at: clickedAt,
          date: path.basename(path.dirname(sessionPath)),
          session: path.basename(sessionPath),
          title,
          url: page.url() || '',
          source: 'publisher',
          confirmed: false,
        });
      } catch (e) {
        console.warn(`  ⚠️ .published 写入失败: ${e.message}`);
      }
    };

    // 确认公开之后把标记升级成 confirmed:true（账本再追加一行，取最新即为准）
    let confirmedDone = false;
    const markConfirmed = () => {
      if (confirmedDone) return;
      confirmedDone = true;
      try {
        const p = path.join(sessionPath, '.published');
        let prev = {};
        try { if (fs.existsSync(p)) prev = fs.readJsonSync(p); } catch (_) { /* ignore */ }
        const now = new Date().toISOString();
        writeJsonAtomicSync(p, {
          ...prev,
          platform: 'tiktok',
          publishedAt: prev.publishedAt || clickedAt || now,
          confirmedAt: now,
          url: page.url() || prev.url || '',
          note: 'confirmed-public',
          env: envId,
          session: path.basename(sessionPath),
          title: (title || '').slice(0, 120),
          confirmed: true,
        }, 2);
        console.log('  ✅ .published 已确认公开');
        appendLedger(dataDirOfSession(sessionPath), {
          env: envId,
          at: prev.publishedAt || clickedAt || now,
          date: path.basename(path.dirname(sessionPath)),
          session: path.basename(sessionPath),
          title,
          url: page.url() || '',
          source: 'publisher',
          confirmed: true,
        });
      } catch (e) {
        console.warn(`  ⚠️ 确认标记写入失败: ${e.message}`);
      }
    };

    // 对话框处理策略（由浏览器内核服务端按策略自动应答）
    //
    // Camoufox 没有 CDP，弹窗回调无法跨进程传回来，所以规则搬到服务端：
    //   pre  = 发布前保守处理：空消息 / "检查尚未完成" / "未保存将丢失" 一律取消，
    //          其余接受（实测接受空白 dialog 会直接把页面关掉）
    //   post = 点过发布按钮后：全部接受（确认发布）
    // 原来在 page.on('dialog') 里的逐条判断，逻辑一一对应到服务端 policy。
    await page.setDialogPolicy('pre');

    // ===== 发布视频 =====
    console.log('  📹 打开 TikTok Studio...');
    await page.goto('https://www.tiktok.com/tiktokstudio/upload', {
      waitUntil: 'domcontentloaded', timeout: 30000
    });

    // 检查登录
    if (page.url().includes('login')) {
      throw new Error('TikTok 未登录，请在浏览器里先登录 TikTok');
    }

    await humanPause(page, 3000);

    // 处理未保存草稿弹窗："过往编辑的视频未保存。继续编辑？" → 点"放弃"重新开始
    //
    // ⚠️ 这里**必须先挂起反应器**：反应器认识「Discard this post?」这个框，每 500ms 一轮，
    //    会抢在我们前面点 Not now（= 取消丢弃）→ 旧草稿永远留着、下一轮又弹一遍。
    //    今天 10 轮里 6 轮都有这个框，就是这么来的。
    if (reactor && typeof reactor.pause === 'function') reactor.pause();
    try {
      const discardBtn = page.locator('button:has-text("放弃"), button:has-text("Discard")').first();
      if (await discardBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
        await discardBtn.click();
        console.log('  🗑️ 丢弃未保存的草稿');
        await humanPause(page, 1500);
        // 点完横幅的「放弃」TikTok 还会弹一层「Discard this post?」（Not now / Discard）。
        // 用户口径（2026-10-19）：「里面是草稿就该点 Discard，点 Not now 等于没丢弃，下次还会弹」。
        // ⚠️ 此刻**还没有**上传我们的视频/文案，Discard 丢的是上一轮留下的旧草稿，所以是安全的；
        //    上传之后任何地方都不许点 Discard（那些调用不带 allowDiscardDraft）。
        const dropped = await handleDialogs(page, {
          sessionPath,
          tag: 'draft-discard',
          allowDiscardDraft: true,
        }).catch(() => null);
        const droppedDiscard = ((dropped && dropped.actions) || []).some(
          (a) => a.kind === 'clicked' && /放弃作品确认/.test(a.rule) && /discard|放弃/i.test(a.clicked || ''),
        );
        if (droppedDiscard) console.log('  ✅ 旧草稿已彻底丢弃（确认框点的是 Discard）');
        // 兜底：Discard 没点成（框还在）→ 用保守口径（Not now）收掉，绝不把框留在页面上
        const stillOpen = await page
          .evaluate(() => /discard this post/i.test(document.body.innerText || ''))
          .catch(() => false);
        if (stillOpen) {
          const again = await handleDialogs(page, { sessionPath, tag: 'draft-discard-fallback' }).catch(() => null);
          if (again && again.total) console.log('  ⚠️ Discard 没点成，改用 Not now 收掉（旧草稿会留着，下次还会弹）');
        }
        await humanPause(page, 1200);
      }
    } catch (_) {
      /* 草稿弹窗处理失败不影响主流程（下面上传步骤还会再清一遍） */
    } finally {
      if (reactor && typeof reactor.resume === 'function') reactor.resume();
    }


    // 上传视频 — 优先点 "Select videos" → file chooser
    console.log('  ⬆️ 上传视频...');
    let fileUploaded = false;

    // 检查页面是否有 file input（旧版）
    const hasFileInput = await page.evaluate(() => !!document.querySelector('input[type="file"]'));
    if (hasFileInput) {
      await page.uploadFile('input[type="file"]', videoFile);
      fileUploaded = true;
      console.log('  ✅ 文件已提交 (input[type=file])');
    } else {
      // 2026 UI: 点 "Select videos" 按钮触发 OS 文件选择
      console.log('  📋 未找到 file input，使用按钮触发...');
      // 先检查 select_video_button 是否存在
      const hasBtn = await page.locator('[data-e2e="select_video_button"]').isVisible({ timeout: 3000 }).catch(() => false);
      if (hasBtn) {
        // 浏览器内核服务端用 expect_file_chooser 包住点击，不需要客户端等事件
        await page.uploadViaButton('[data-e2e="select_video_button"]', videoFile);
        fileUploaded = true;
        console.log('  ✅ 文件已提交 (file chooser)');
      } else {
        // 最后尝试直接塞 file input（兼容 case）
        try {
          await page.uploadFile('input[type="file"]', videoFile);
          fileUploaded = true;
          console.log('  ✅ 文件已提交 (fallback input)');
        } catch (_) {
          throw new Error('无法上传: 找不到 file input 和 select_video_button');
        }
      }
    }

    // 等待上传处理完成：多种方式检测
    console.log('  ⏳ 等待处理...');
    let videoReady = false;
    for (let i = 0; i < 36; i++) { // 最多等 3 分钟
      await budgetedWait(page, 5000, deadline, '等待上传处理完成');

      try {
        const signals = await page.evaluate(() => {
          // 1) <video> 出现且 duration > 0
          const vids = document.querySelectorAll('video');
          const hasVideo = vids.length > 0 && Array.from(vids).some(v => v.duration > 0 && !isNaN(v.duration));
          // 2) 标题输入框出现（上传完才有）
          const hasEditor = !!document.querySelector('[contenteditable="true"], [role="textbox"]');
          // 3) 上传按钮消失了（"Select videos" 按钮不在）
          const selectBtnGone = !document.querySelector('[data-e2e="select_video_button"]');
          // 4) 有 "Discard" 按钮（上传后才出现）
          const discardVisible = Array.from(document.querySelectorAll('button')).some(b => b.textContent.trim() === 'Discard' || b.textContent.trim() === '放弃');
          // 5) 上传按钮仍在 loading（上传中，未到 100%）—— 这是「上传真正完成」的唯一可靠信号
          //    TikTok 在 99% 时就放开了 Post 按钮（data-disabled=false），但 upload-stage-btn 仍带 loading-true，
          //    此时点 Post 会被拒（"Something went wrong... You can try again or replace it with a different video."）
          //    注意：不能用 [class*="loading"] 判「无 loading」，因为 Post/Discard 按钮常驻 loading-false 会恒假。
          const uploadBtn = document.querySelector('button.upload-stage-btn, button[class*="upload-stage"]');
          const stillUploading = !!uploadBtn && /loading-true/.test(uploadBtn.className);
          // 记住「曾经见过上传中」：页面导航/首轮太早时 upload-stage-btn 还不存在，
          // 只靠单帧 stillUploading 会被 +5s 的 hasEditor 直接骗过（2026-11-20 pm_1423 实测：
          // 首轮判定在 +5s，上传 +10.7s 才开始，于是「99% 点 Post」的防护根本没生效）。
          if (stillUploading) window.__xnowpostSawUploading = true;
          // 6) 上传完成的铁证：视频卡片出现「Uploaded（11.53MB） Replace」
          //    实测出现在 +19.8s（TK01/TK09 时间线一致），比 hasEditor 晚得多但真实可靠
          const bodyText = document.body.innerText || '';
          const uploadedEvidence = /Uploaded|Replace/i.test(bodyText);
          return {
            hasVideo, hasEditor, selectBtnGone, discardVisible, stillUploading,
            uploadedEvidence, sawUploading: !!window.__xnowpostSawUploading,
          };
        });

        // 就绪判定（从严到宽）：
        //   a) 页面出现 Uploaded/Replace → 上传真的完成
        //   b) 见过 uploading=true 之后编辑器/视频才出现 → 上传确实走过一轮
        //   c) 2 分钟仍拿不到任何上传迹象、但编辑器在 → 兜底放行（防止上传极快时死等）
        // 任何情况下 stillUploading=true 都绝不放行。
        const waitedMs = (i + 1) * 5000;
        const finished =
          !signals.stillUploading &&
          (signals.uploadedEvidence ||
            (signals.sawUploading && (signals.hasEditor || signals.hasVideo)) ||
            (waitedMs >= 120000 && signals.hasEditor));

        if (finished) {
          videoReady = true;
          console.log(`  ✅ 处理完成 (约${(i + 1) * 5}秒)`);
          if (signals.uploadedEvidence) console.log('     ↑ detected by: Uploaded/Replace 文本');
          else if (signals.sawUploading) console.log('     ↑ detected by: 上传中→结束');
          else console.log('     ↑ detected by: 2分钟兜底放行（从未见上传中）');
          break;
        }
      } catch (_) {}
    }

    if (!videoReady) {
      // 再试一次：可能视频其实好了但检测漏了
      await budgetedWait(page, 3000, deadline, '上传就绪延迟复检');
      const recheck = await page.evaluate(() => {
        // 与主循环一致：上传按钮仍在 loading（未到 100%）→ 绝不判就绪，防止 99% 点 Post 被拒
        const uploadBtn = document.querySelector('button.upload-stage-btn, button[class*="upload-stage"]');
        if (uploadBtn && /loading-true/.test(uploadBtn.className)) return false;
        const bodyText = document.body.innerText || '';
        if (/Uploaded|Replace/i.test(bodyText)) return true;
        if (window.__xnowpostSawUploading) return true;
        const vids = document.querySelectorAll('video');
        return vids.length > 0 || !!document.querySelector('[contenteditable="true"]');
      }).catch(() => false);
      if (recheck) {
        videoReady = true;
        console.log('  ✅ 视频已就绪 (延迟检测)');
      } else {
        console.log('  ⚠️ 处理超时（3分钟），页面可能有问题');
        // 不继续了，防止存草稿
        throw new Error('上传处理超时，3分钟内未检测到视频就绪');
      }
    }

    // 再加 3 秒确保 UI 稳定
    await budgetedWait(page, 3000, deadline, '等待 UI 稳定');

    // ===== 清理页面遮挡（弹窗/引导/折叠）=====
    console.log('  🧹 清理页面遮挡...');

    // 1. 关闭悬浮弹窗/引导（"知道了"/"Got it"/预览提示等）
    const popupTexts = ['知道了', 'Got it', '下一步', 'Next', '跳过', 'Skip', '关闭', 'Close', '明白了'];
    for (let round = 0; round < 10; round++) {
      let clicked = false;
      for (const text of popupTexts) {
        try {
          const btn = page.locator(`button:has-text("${text}")`).first();
          if (await btn.isVisible({ timeout: 300 }).catch(() => false)) {
            await btn.click(); clicked = true;
            await humanPause(page, 300); break;
          }
        } catch (_) {}
      }
      // fallback: 走统一的弹窗规则（AI 标注 → Turn on；危险按钮绝不点；未知弹窗只点安全按钮）
      // ⚠️ 老实现点「弹窗里第一个可见按钮」，会把 AI 标注引导点成 Not now（= 拒绝合规标注），
      //    还可能点到 Discard / Delete；再不行就 JS remove() 弹窗（只是藏起来，React 状态还在）。
      if (!clicked) {
        try {
          const r = await handleDialogs(page, { sessionPath, tag: 'cleanup' });
          // 只有"真的点掉了"才算有进展；blocked / no-match（签名误报）不算，
          // 否则这个循环会空转 10 轮、日志刷屏
          const acted = (r.actions || []).some((a) => a.kind === 'clicked' || a.kind === 'unknown-dismissed');
          if (acted) { clicked = true; await humanPause(page, 300); }
        } catch (_) {}
      }
      if (!clicked) break;
    }
    await humanPause(page, 500);

    // 2. 展开 "显示更多" / "Show more" — 用 BrowserTracer 追踪
    await trace.step('展开显示更多', async () => {
      const expandBtn = page.getByText('显示更多', { exact: false }).first();
      if (await expandBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
        await expandBtn.click({ force: true, timeout: 3000 });
      } else {
        // 兜底: text= / evaluate
        const fb = page.locator('text=显示更多').first();
        if (await fb.isVisible({ timeout: 1000 }).catch(() => false)) {
          await fb.click({ force: true });
        } else {
          await page.evaluate(() => {
            const el = Array.from(document.querySelectorAll('*'))
              .find(e => e.offsetWidth > 0 && (e.textContent.includes('显示更多') || e.textContent.includes('Show more')));
            if (el) el.click();
          });
        }
      }
      await humanPause(page, 1500);

      // 保存展开后的 HTML 备用
      const html = await page.evaluate(() => document.body.innerHTML);
      fs.writeFileSync(path.join(sessionPath, 'expanded_debug.html'), html);
    }, { domQuery: '[data-e2e="aigc_container"], [data-e2e="disclose_content_container"]',
        waitAfterMs: 500 });

    // 3. 打开 AI-generated content 开关
    // DOM 结构: <div data-e2e="aigc_container"> → .Switch__input (role=switch, type=checkbox)
    //
    // ⚠️ 先清扫一遍弹窗再动开关：上传完成后 TikTok 会弹「Turn on automatic content checks?」，
    //    那个遮罩会盖住开关区域。2026-10-18 21:37 实测：不先清，开关的三种点击策略全部失败
    //    （Element is not visible），白耗 25 秒才在 after-aigc 那一遍被清掉。
    try {
      const pre = await handleDialogs(page, { sessionPath, tag: 'pre-aigc' });
      if (pre.total > 0) console.log(`  🧹 开关前清掉 ${pre.total} 个浮层`);
    } catch (_) {}

    await trace.step('打开AI生成开关', async () => {
      const switchRoot = page.locator('[data-e2e="aigc_container"] .Switch__root');
      const count = await switchRoot.count().catch(() => 0);
      if (count === 0) throw new Error('找不到 AI switch 容器');

      // 检查 data-disabled（从 DOM 读，不用 Playwright isDisabled）
      const content = switchRoot.locator('.Switch__content').first();
      const dataDisabled = await content.getAttribute('data-disabled').catch(() => 'true');
      if (dataDisabled === 'true') throw new Error(`AI 开关禁用 (data-disabled=true)`);

      const checkedBefore = await content.getAttribute('aria-checked').catch(() => '');
      if (checkedBefore === 'true') {
        console.log('  ℹ️ AI 开关已经是打开状态');
        return;
      }

      // === 策略 1: evaluate dispatchEvent（实测最稳，也最快） ===
      // 实测 DOM 里内容完整但 getBoundingClientRect = 0 → isVisible=false，
      // Playwright 的 click/force click 都要先等 3s 超时再失败；
      // 直接发 MouseEvent 走 React 合成事件，600ms 就能读回结果。
      // 注意: dispatchEvent 触发后 React 是异步渲染，不能立刻检查结果
      console.log('  🖱️ dispatchEvent 点击开关...');
      await page.evaluate(() => {
        const c = document.querySelector('[data-e2e="aigc_container"] .Switch__content');
        if (!c) return;
        if (c.getAttribute('aria-checked') === 'true') return;
        c.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      });
      // ⚠️ 多读几次再判失败：原来只等 600ms 读一次，React 稍慢就误判"没触发"，
      //    接着白跑 force click(3s) + input.click(2s) 两个必失败的策略（每轮实测多花 6~8 秒）
      let r1 = '';
      for (let k = 0; k < 6; k++) {
        await humanPause(page, 500);
        r1 = await page.evaluate(() => {
          const c = document.querySelector('[data-e2e="aigc_container"] .Switch__content');
          return c ? c.getAttribute('aria-checked') : 'no-element';
        });
        if (r1 === 'true') break;
      }
      if (r1 === 'true') { console.log('  ✅ AI 开关已打开 (dispatchEvent)'); return; }

      // === 策略 2: JS 直接置位（最可靠，实测每次都能成） ===
      // 之所以排在 Playwright 点击之前：这个开关的中心点常被弹窗/浮层挡住，
      // force click 与 input.click 在浏览器内核代理下必然抛
      // `Locator.click: Element is not visible`，白等 5 秒什么也得不到。
      console.log('  ⚠️ dispatchEvent 未触发，改用 JS 强制置位...');
      const r2 = await page.evaluate(() => {
        const c = document.querySelector('[data-e2e="aigc_container"] .Switch__content');
        if (!c) return 'no-element';
        const input = c.querySelector('input.Switch__input');
        if (input) {
          input.checked = true;
          input.dispatchEvent(new Event('change', { bubbles: true }));
          input.dispatchEvent(new Event('input', { bubbles: true }));
        }
        c.setAttribute('aria-checked', 'true');
        c.setAttribute('data-state', 'checked');
        const thumb = c.querySelector('.Switch__thumb');
        if (thumb) {
          c.classList.remove('Switch__content--checked-false');
          c.classList.add('Switch__content--checked-true');
          thumb.classList.remove('Switch__thumb--checked-false');
          thumb.classList.add('Switch__thumb--checked-true');
        }
        return 'force-set';
      });
      await humanPause(page, 400);
      {
        const after = await page.evaluate(() => {
          const c = document.querySelector('[data-e2e="aigc_container"] .Switch__content');
          return c ? c.getAttribute('aria-checked') : 'no-element';
        });
        if (after === 'true') { console.log(`  ✅ AI 开关已打开 (JS 置位: ${r2})`); return; }
      }

      // === 策略 3: Playwright force click（兜底，能成就成） ===
      console.log('  ⚠️ JS 置位未生效，尝试 force click...');
      try {
        await content.click({ force: true, timeout: 3000 });
        await humanPause(page, 500);
        let after = await content.getAttribute('aria-checked').catch(() => '');
        if (after === 'true') { console.log('  ✅ AI 开关已打开 (force click)'); return; }
      } catch (_) {}

      // === 策略 4: 点 toggle 内部的隐藏 input（force） ===
      console.log('  ⚠️ force click 未成，尝试 input.click...');
      try {
        const input = switchRoot.locator('input.Switch__input').first();
        const inputCount = await input.count().catch(() => 0);
        if (inputCount > 0) {
          // ⚠️ 这一步必须包 try/catch：浏览器内核代理的 click 对不可见元素会直接抛
          //    `Locator.click: Element is not visible`（2026-10-18 20:38 实测把整步 trace 打成失败）
          await input.click({ force: true, timeout: 2000 });
          await humanPause(page, 500);
          let after = await content.getAttribute('aria-checked').catch(() => '');
          if (after === 'true') { console.log('  ✅ AI 开关已打开 (input click)'); return; }
        }
      } catch (err) {
        console.log(`  ⚠️ input.click 失败（继续下一个策略）: ${(err.message || '').split('\n')[0]}`);
      }

      // 所有策略都无效：只提示，不抛错 —— 后面的 AI 标注弹窗 Turn on 与复核还会再兜一次
      console.log('  ⚠️ AI 开关未能确认打开（等标注弹窗/复核步骤兜底）');
    }, { domQuery: '[data-e2e="aigc_container"]',
        checkSelectors: ['[data-e2e="aigc_container"] .Switch__content[aria-checked="true"]'],
        waitAfterMs: 300 });

    // 4. 处理「开关点下去之后」才冒出来的弹窗
    //    实测：第一次打开 AI 标注开关时，TikTok 会弹「Labeling AI-generated content」
    //    引导框（Not now / Turn on）。这里必须点 Turn on，不能点 Not now。
    await handleDialogs(page, { sessionPath, tag: 'after-aigc' });

    // 5. 弹窗关掉之后再复核一次开关状态：
    //    引导框弹出来的时候点开关，点击会被这层遮罩吃掉 —— 弹窗处理完必须补一次，
    //    否则「以为开了、其实没开」= 发出去的 AI 内容没有标注（可能被下架）。
    try {
      const aiState = await page.evaluate(() => {
        const c = document.querySelector('[data-e2e="aigc_container"] .Switch__content');
        if (!c) return 'no-element';
        if (c.getAttribute('aria-checked') === 'true') return 'on';
        c.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        return 'retried';
      });
      if (aiState === 'retried') {
        await humanPause(page, 600);
        const after = await page.evaluate(() => {
          const c = document.querySelector('[data-e2e="aigc_container"] .Switch__content');
          return c ? c.getAttribute('aria-checked') : 'no-element';
        });
        console.log(after === 'true'
          ? '  ✅ AI 标注开关补点成功'
          : `  ⚠️ AI 标注开关仍是 ${after}（请人工确认页面）`);
      }
    } catch (_) {}

    // 填写标题 + 标签 — 兼容 Draft.js / TikTok 2026 UI
    if (title) {
      // 中英双语正文：优先用生成阶段定稿的 描述.txt；
      // 没有的话现场拼：中文标题 + 英文标题 + 标签（保证海外用户也看得懂）。
      let fullText = captionOverride || title;
      if (!captionOverride) {
        if (titleEn && !title.includes(titleEn)) fullText += '\n' + titleEn;
        if (tags.length > 0) {
          const missingTags = tags.filter(t => !fullText.includes(t));
          if (missingTags.length > 0) {
            fullText += '\n\n' + missingTags.join(' ');
          }
        }
      }
      console.log(`  📝 填写内容: ${fullText.substring(0, 60)}...`);
      try {
        // TikTok 文案框是 Draft.js（受控富文本）。实测结论：
        //  · locator.fill() / execCommand 只改 DOM，编辑器状态不认（计数停在 0/4000）
        //  · 逐字符输入在 Camoufox(Firefox) 下会丢字，"#" 触发话题联想后丢得更狠
        //  · 系统剪贴板 + Ctrl+V 是原生粘贴，一次完整编辑，实测 43/43 字全对
        // 所以先用剪贴板粘贴，再用页面上的「已用字符数 x/4000」校验，失败才退回慢速输入。
        const { pasteCaption, typeCaptionSlowly, pasteCaptionInChunks } = await import('./clipboard.js');
        let result = await pasteCaption(page, fullText);
        // 2026-12-01 改：剪贴板偶尔被安全软件静默拦一次（21:11 TK06 实测 chars 0/268）。
        // 隔 2 秒重试一次通常就成；慢速分段输入在页面卡顿（那会儿正连续 reload）
        // 时同样填不进去，所以先给剪贴板第二次机会，再降级。
        if (!result.ok) {
          console.log(`  ⚠️ 剪贴板粘贴不完整 (${result.chars}/${result.want})，2 秒后重试一次`);
          await new Promise((r) => setTimeout(r, 2000));
          result = await pasteCaption(page, fullText);
        }
        if (!result.ok) {
          // 2026-12-17 改：非交互会话（远程/无桌面剪贴板）里一次大段粘贴会被截断，
          // 这时分段粘贴比逐字键入可靠得多（逐字键入在页面卡顿时还会超填，实测 281/264）。
          console.log(`  ⚠️ 剪贴板仍不完整 (${result.chars}/${result.want})，改分段粘贴（每段单独进剪贴板）`);
          result = await pasteCaptionInChunks(page, fullText, 3);
        }
        if (!result.ok) {
          console.log(`  ⚠️ 分段粘贴仍不完整 (${result.chars}/${result.want})，改慢速分段输入`);
          result = await typeCaptionSlowly(page, fullText);
        }
        if (result.ok) {
          console.log(`  ✅ 标题已填 (${result.chars}/${result.want} 字, 计数 ${result.counter})`);
        } else {
          // 2026-12-17 改：以前这里只打一行警告就继续点发布，结果页面上的标题跟预期对不上，
          // 发布后确认环节认不出本条（夜里 27 个号栽在这）。现在填不准就不发：
          // 抛 CAPTION_INCOMPLETE 整条停下、绝不硬发；`isRetryableError` 里对它显式返回 false
          // （确定性失败，同一段文案重试也填不进去），只是白重开一次环境 + 重传一遍视频。
          const err = new Error(`文案填入不准确（${result.chars}/${result.want} 字），已停止发布，避免发出缺字或重复内容`);
          err.code = 'CAPTION_INCOMPLETE';
          throw err;
        }
      } catch (e) {
        if (e && e.code === 'CAPTION_INCOMPLETE') throw e;
        console.log(`  ⚠️ 填标题失败: ${e.message}`);
      }
      // 关闭 TikTok 标签联想下拉框：填完 # 标签后 TikTok 会弹出建议列表，
      // 遮挡页面导致 Content check 和 Post 按钮点不到。
      // ⚠️ 不要无脑按 Escape：Escape 会触发 beforeunload 的
      //    「Are you sure you want to exit?」（Exit / Cancel）弹窗 ——
      //    2026-10-18 21:05 就是这么卡了 90 秒（老代码只 waitForTimeout 等它自己消失，没人点）。
      //    正确顺序：先 blur 编辑器（安全地关掉联想），必要时才 Escape，且 Escape 之后
      //    立刻用弹窗规则把可能出现的「确认退出」点成 Cancel。
      try {
        const hadSuggestion = await page.evaluate(() => {
          const el = document.activeElement;
          if (el && typeof el.blur === 'function') el.blur();
          const txt = document.body.innerText || '';
          return /Suggested|You may like|Trending/i.test(txt);
        }).catch(() => false);
        if (hadSuggestion) {
          await page.keyboard.press('Escape');
          await humanPause(page, 300);
        }
        await handleDialogs(page, { sessionPath, tag: 'after-title' });
      } catch (_) {}
    }

    // ⏳ 等待检查完成
    //
    // 旧逻辑（会卡死）：必须同时出现「音乐版权检查」「内容快速检查」且各自后面跟
    // 「未发现问题」。但 2026-10 的 Studio 页面改版后，Checks 区只剩一个
    // 「Content check lite」**可选开关**（默认关，没有结果文字），
    // 「音乐版权检查」整项消失 —— 条件永远不成立，白等 15 分钟再报错。
    //
    // 新判定（三态，宁可放过）：
    //   a) 页面上有某个检查项 → 要求它后面出现「未发现问题 / No issues found」；
    //   b) 页面上根本没有这项 → 视为该检查不存在，不需要通过；
    //   c) 兜底：Post 按钮已可用（TikTok 自己的「可发布」信号）+ 没有任何
    //      「正在检查」字样，连续两轮（约 10s）成立 → 就绪，直接发。
    console.log('  ⏳ 等待检查完成（有检查项就要"未发现问题"，没有该项则以 Post 可点为准）...');
    // 检查项在跑、但 Post 已可点时最多等多久（毫秒）。0 = 立刻发。
    const CHECKS_MAX_WAIT_MS = Number.isFinite(Number(process.env.XNOWPOST_CHECKS_WAIT))
      ? Math.max(0, Number(process.env.XNOWPOST_CHECKS_WAIT) * 1000)
      : 90000;
    let checksPassed = false;
    // 「放行」有两种：真通过 vs 等够 CHECKS_MAX_WAIT 就发。日志必须分开说，
    // 否则复盘时会以为检查正常通过（2026-10-19 22:17 实测：检查根本没跑完，
    // 日志先写「⏭️ 检查还在跑…放行」，下一行又写「✅ 检查已通过」）。
    let checksTimedOut = false;
    // 实际等了多久（毫秒）—— 超时放行时要把秒数写进日志，别让"等了多久"靠猜
    let checksWaitedMs = 0;
    let readyStreak = 0;
    let loggedShape = false;
    for (let i = 0; i < 180; i++) {  // 最长等 15 分钟（受发布总预算约束，会更早结束）
      await budgetedWait(page, 5000, deadline, '等待内容检查通过');

      let snap = null;
      try {
        snap = await page.evaluate(() => {
          const txt = document.body.innerText || '';
          const btn = document.querySelector('[data-e2e="post_video_button"]');
          return {
            txt,
            postReady:
              !!btn &&
              btn.getAttribute('data-disabled') !== 'true' &&
              btn.getAttribute('aria-disabled') !== 'true',
          };
        });
      } catch (_) {}

      if (snap) {
        const text = snap.txt || '';
        const okIdx = Math.max(text.lastIndexOf('未发现问题'), text.lastIndexOf('No issues found'));
        const musicIdx = Math.max(text.indexOf('音乐版权检查'), text.indexOf('Music copyright check'));
        const contentIdx = Math.max(text.indexOf('内容快速检查'), text.indexOf('Content check lite'));
        const checking = /正在检查|Checking your content|Checking/i.test(text);

        // 逐项判定：该项不存在 → 不需要；存在 → 必须自己后面出现"未发现问题"
        const musicOk = musicIdx < 0 || okIdx > musicIdx;
        const contentOk = contentIdx < 0 || okIdx > contentIdx;

        if (musicOk && contentOk && !checking) {
          console.log(`  ✅ 检查已通过 (约${(i + 1) * 5}秒)${musicIdx < 0 ? '（本页面无音乐检查项）' : ''}${contentIdx < 0 ? '（本页面无内容检查项）' : ''}`);
          checksWaitedMs = (i + 1) * 5000;
          checksPassed = true;
          break;
        }

        // 兜底：页面已经没有自动检查结果（Checks 只剩可选开关，默认是关的），但 TikTok 认为可以发。
        // 2026-12-21 实测（TK22 / am_0153）：新版 Studio 的 Checks 区固定渲染
        // 「Music copyright check」「Content check lite」两个开关，默认关闭、不产生任何结果文字。
        // 旧条件要求 `musicIdx < 0`（页面根本没有该项），必然不成立 → 一路死等到 15 分钟超时报错。
        // 口径修正：**开关关着 = 不需要通过**，不能当成"检查未通过"；只看有没有结果文字与"正在检查"。
        if (!checking && okIdx < 0 && snap.postReady) {
          readyStreak++;
          if (!loggedShape) {
            loggedShape = true;
            const at = text.indexOf('Checks');
            console.log(`  ℹ️ 页面没有自动检查结果（新版 Studio），以 Post 可点为准：${text.slice(at, at + 120).replace(/\s+/g, ' ')}`);
          }
          if (readyStreak >= 2) {
            console.log(`  ✅ Post 按钮已可用且无检查进行中 (约${(i + 1) * 5}秒)，放行发布`);
            checksWaitedMs = (i + 1) * 5000;
            checksPassed = true;
            break;
          }
        } else {
          readyStreak = 0;
        }

        // 兜底 2：**检查在跑但 Post 早就可点** → 等够 CHECKS_MAX_WAIT 秒就发。
        // 实测（2026-10-18 21:03）：TikTok 的 "Content check lite" 会显示
        // "Checking in progress. This will take about 10 minutes."，而 Post 一直是可点的。
        // 死等满 15 分钟只会白烧预算/开着浏览器窗口，检查结果本身不阻塞发布
        // （真有版权问题 TikTok 服务端照样拦）。默认等 90 秒；设 XNOWPOST_CHECKS_WAIT=0 可立即发。
        if (checking && snap.postReady) {
          const waitedMs = (i + 1) * 5000;
          if (waitedMs >= CHECKS_MAX_WAIT_MS) {
            console.log(`  ⏭️ 检查还在跑但 Post 已可点（等了 ${Math.round(waitedMs / 1000)}s），放行发布（可用 XNOWPOST_CHECKS_WAIT 调）`);
            console.log('     ⚠️ 注意：这次不是"检查通过"，是超时放行 —— 点 Post 后 TikTok 可能再弹一次「Continue to post?」');
            checksPassed = true;
            checksTimedOut = true;
            checksWaitedMs = waitedMs;
            break;
          }
        }
      }

      // 每 30 秒打个进度，方便看是不是卡住了
      if ((i + 1) % 6 === 0) {
        console.log(`  ⏳ 检查中...已等 ${(i + 1) * 5} 秒`);
      }
    }
    if (!checksPassed) {
      // 等了 15 分钟还没过 → 要么 Post 一直不可点，要么页面一直显示"正在检查"
      throw new Error('检查超时（15 分钟）：Post 按钮一直不可点，或页面一直显示"正在检查"。请到 TikTok 页面手动确认这条内容能不能发');
    }
    // 检查后等 3s 再发，给 TikTok 留一点缓冲时间（原来 10s，配合上面的判定没必要这么久）
    console.log('  ' + releaseMessage(checksTimedOut, (checksWaitedMs || 0) / 1000));
    if (checksTimedOut) console.log('     ⚠️ ' + releaseNote(true));
    await budgetedWait(page, 3000, deadline, '发布前缓冲等待');
    console.log('  📤 开始发布...');

    // 查找并点击发布按钮 — 用 trace 记录全过程
    // ⚠️ trace.step 会吞掉异常，因此必须检查 postStep.success，
    //    否则主选择器失败会被静默忽略并误判为已发布
    // 点按钮前先做预算保护：剩余预算已不足 → 宁可不点（无副作用），
    // 也不要"点了之后被宿主超时杀掉"留下未确认状态
    assertBudget(deadline, '点击发布按钮前', { posted: false });

    // 发布前最后一遍弹窗清扫：任何遮挡发布的框（AI 标注引导/新功能引导/限流提示）都在这里解决。
    // 限流这类致命弹窗 → 直接失败并写清原因，别硬点 Post（点了也不会成功，还加重风控）。
    {
      const { actions } = await handleDialogs(page, { sessionPath, tag: 'pre-post' });
      const fatal = findFatalDialog(actions);
      if (fatal) {
        throw new Error(`发布被 TikTok 拦住：${fatal.rule}（弹窗文字: ${(fatal.text || '').slice(0, 80)}）`);
      }
    }

    // 演练模式：填完文案、开完开关后到此为止，不点发布。
    // 用于验证整条上传/填表链路而不产生真实作品（XNOWPOST_PUBLISH_DRY_RUN=1）。
    // 用专门的错误抛出，让上层计为「跳过」而不是「失败」，更不能写 .published 标记。
    if (process.env.XNOWPOST_PUBLISH_DRY_RUN === '1') {
      console.log('  🧪 演练模式：已到达发布按钮前，不点击（未产生作品）');
      try {
        const dryShot = await page.screenshot();
        if (dryShot) {
          fs.writeFileSync(path.join(sessionPath, 'dry-run.png'), dryShot);
          console.log(`  📸 演练截图: ${path.join(sessionPath, 'dry-run.png')}`);
        }
      } catch (e) {
        console.warn(`  ⚠️ 演练截图失败: ${e.message}`);
      }
      throw new Error('演练模式：未点击发布（演练结束）');
    }

    /**
     * 🧪 演练：必须在**函数主干**上停。
     *
     * 2026-11-21 修的真 bug：这个检查原来写在下面 `trace.step('点击发布按钮', ...)`
     * 的回调里 —— 回调里的 `return ''` 只退出回调，主流程照样往下走：
     * 真点 Post、写 `.published`（note=post-clicked-unconfirmed）、再等 2.5 分钟判「未确认」。
     * 实测 `--account 05 --dry-run` 把 pm_1253 标成了已点击。
     * `trace.step` 还会吞掉回调抛的异常，所以 throw 也不是安全出口 —— 只有主干 return 算数。
     */
    if (options && options.dryRun) {
      console.log('  🧪 --dry-run：已走到「点发布」之前，按约定停下（不点、不写 .published）');
      return '';
    }

    /**
     * 🛑 上传已完成、还没点 Post —— 这里是唯一该看风控的时机。
     * 命中就抛 WindControlError（不 catch）：`publishWithRetry` 会判它不可重试直接收尾。
     *
     * ⚠️ 必须放在主干上、**不能放进下面 `trace.step` 的回调里**：`trace.step` 会吞掉回调抛的
     * 异常（见 debug-trace.js 的 try/catch）—— 放进去的话风控错误会被吞成「主选择器点击失败」，
     * 接着走兜底再点一次 Post，等于在平台已经要求验证的时候再敲一遍。
     */
    await assertNoRisk(page);

    let posted = false;
    const postStep = await trace.step('点击发布按钮', async () => {
      // 优先用精确的 data-e2e（从 DOM 分析确认）
      const BTN_SELECTOR = '[data-e2e="post_video_button"]';
      const btn = page.locator(BTN_SELECTOR).first();
      const visible = await btn.isVisible({ timeout: 1000 }).catch(() => false);
      if (!visible) throw new Error(`发布按钮不可见 (${BTN_SELECTOR})`);

      // 🔴 修复: 用 getAttribute 检查 data-disabled，不用 isDisabled（因为 isDisabled 不检查 aria-disabled）
      const dataDisabled = await btn.getAttribute('data-disabled').catch(() => 'true');
      const ariaDisabled = await btn.getAttribute('aria-disabled').catch(() => 'false');
      const isReallyDisabled = dataDisabled === 'true' || ariaDisabled === 'true';

      if (isReallyDisabled) {
        throw new Error(`发布按钮被禁用 (data-disabled=${dataDisabled}, aria-disabled=${ariaDisabled})`);
      }

      /**
       * 🧪 演练在这里就停下（2026-11-15 修的真 bug）。
       *
       * `--dry-run` 号称「走到点发布之前停下，什么都不发」，但 `index.js` 的 dry-run 检查
       * 写在**发布动作之后**，而 `publishToTikTokCore` 一路执行到点 Post —— 于是真的发出去了。
       * 实锤：12:13 我跑 `--dry-run --env TK01 --max 1`，`am_0826` 却写入了
       * `.published`（confirmed:true, publishedAt 04:13:31Z），内容被真的公开。
       *
       * 现在在**点 Post 之前**就返回空串（不写 .published、不点按钮），
       * 调用方按"没发"处理，内容下次还能正常发。
       */
      // 🧪 演练已在上面主干处 return，这里不再重复判断（回调里的 return/throw 都出不去）。

      // 🔴 点 Post 之前先装 Toast 捕获器（2026-11-20 实测的第二个 bug）：
      //   TikTok 的 Toast「Something went wrong…」在点 Post 后 ~3 秒就弹，存活 2-3 秒即被移除，
      //   而 readRejectToast 是 5 秒轮询 → 第一次读在 +5s，Toast 已经在 +44.7s 消失（点击在 +41.6s）
      //   ⇒ 100% 错过 ⇒ 「被平台拒绝」被误判成「结果未确认」⇒ 标 published:true 永久跳过（静默丢内容）。
      //   改成 MutationObserver 累积：Toast 一出现就进队列，之后随时读得到，不再依赖轮询时机。
      await page.evaluate(() => {
        // 每次点 Post 前**清空队列**：只认本次点击之后出现的 Toast。
        // 不清空的话，同一页面内重试时上一次的「Upload failed」还在队列里 → 成功被判失败（2026-11-21 TK05）。
        // observer 只装一次（重复 new MutationObserver 会叠加回调）。
        window.__xnowpostToastHits = [];
        if (window.__xnowpostToastObserver) return;
        window.__xnowpostToastObserver = true;
        const grab = () => {
          const sel = '[class*="Toast__itemContainer"], [class*="Toast__toastContainer"], [class*="Toast__toastText"], [role="alert"], [role="status"]';
          for (const el of document.querySelectorAll(sel)) {
            const t = (el.innerText || '').replace(/\s+/g, ' ').trim();
            if (t && !window.__xnowpostToastHits.includes(t)) window.__xnowpostToastHits.push(t);
          }
        };
        try {
          new MutationObserver(grab).observe(document.body, { childList: true, subtree: true, characterData: true });
        } catch (_) { /* 装不上就退回轮询 */ }
        grab();
      }).catch(() => {});

      console.log('  ✅ 发布按钮已找到，准备点击...');
      // 点之前先拍一张：万一发布失败，这张就是"最后一帧"画面
      if (sense && typeof sense.shot === 'function') await sense.shot('before-post');
      // ⚠️ 2026-10-18 20:14 事故：弹出「Turn on automatic content checks?」框后，
      //    Playwright 认为渲染出的 Post 按钮"接收不到指针事件"（被遮罩盖住），
      //    默认 30s 超时 → `Locator.click: Timeout 30000ms exceeded` → 整轮发布失败（还重试了一次）。
      //    所以：短超时点一次 → 失败就先清弹窗 → 再点一次 → 仍失败则绕过遮挡（JS 事件 + 坐标点击）。
      //
      // 2026-10-18 22:5x 用户反馈「屏幕一直在晃/跳动」：locator.click 会先把元素
      // scrollIntoView（页面整体跳一下）。按钮本来就在视口内时没必要滚 —— 直接按坐标点。
      try {
        /**
         * 先**自己把按钮滚进视口**，再按坐标点（2026-11-15 定位到的根因）。
         *
         * 实拍 `eye-*-before-post.png` 显示：新版 TikTok Studio 的 Post 按钮**根本不在视口内**
         * （截图里只有上传区 / Details / Cover / Location，右下是预览手机）。
         * 于是 `inView=false` → 走 `btn.click()` → Playwright 自己 `scrollIntoView`，
         * 滚完元素位置变了，它判定「元素不稳定」→ `Locator.click: Timeout 8000ms exceeded`。
         * 07:00 那轮 11 个号、96 分钟全挂在这上面。
         *
         * 现在：JS 滚到视口中央 → 等 600ms 让布局稳定 → 重算坐标 → **坐标点击**
         * （`page.mouse.click` 不检查可见性/稳定性，之前在 park 下测过照样能点中）。
         *
         * ⚠️ 浏览器内核的 FoxPage 代理**没有 boundingBox()**（只有 Playwright 有），
         *    坐标一律用 evaluate 现算（直接调会抛同步 TypeError，见下面兜底那段）。
         */
        await page.evaluate((sel) => {
          const el = document.querySelector(sel);
          if (el && el.scrollIntoView) el.scrollIntoView({ block: 'center', behavior: 'instant' });
        }, '[data-e2e="post_video_button"]').catch(() => {});
        await humanPause(page, 600);

        const box = await page.evaluate((sel) => {
          const el = document.querySelector(sel);
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { x: r.x, y: r.y, width: r.width, height: r.height };
        }, '[data-e2e="post_video_button"]').catch(() => null);
        const vp = await page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight })).catch(() => null);
        const inView = box && vp && box.x >= 0 && box.y >= 0 && box.x + box.width <= vp.w && box.y + box.height <= vp.h;
        if (inView) {
          console.log('  🖱️ Post 已在视口内 → 按坐标点击（不滚动页面）');
          if (sense && typeof sense.shot === 'function') await sense.shot('post-click');
          // 拟人化：落点抖 ±8px + 鼠标分段走过去（直跳正中是最容易抓的指纹）
          const p = jitterPoint(box.x + box.width / 2, box.y + box.height / 2);
          await mouseGlide(page, p.x, p.y);
          await page.mouse.click(p.x, p.y);
        } else {
          console.log(`  🖱️ 滚动后 Post 仍不在视口内（box=${box ? `${Math.round(box.x)},${Math.round(box.y)}` : 'null'}）→ 尝试 JS 点击`);
          await page.evaluate((sel) => {
            const el = document.querySelector(sel);
            if (el) el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
          }, '[data-e2e="post_video_button"]').catch(() => {});
        }
      } catch (clickErr) {
        console.log(`  ⚠️ 点击被拦（${(clickErr.message || '').split('\n')[0]}），先清弹窗再重点...`);
        await handleDialogs(page, { sessionPath, tag: 'pre-post-retry' });
        try {
          await btn.click({ timeout: 8000 });
        } catch (clickErr2) {
          console.log(`  ⚠️ 重点仍失败，改用 JS 事件 + 坐标点击: ${(clickErr2.message || '').split('\n')[0]}`);
          /**
           * ⚠️ 必须用 page.evaluate 现算坐标，**不能调 btn.boundingBox()**（2026-11-15 修的真 bug）。
           *
           * `btn` 是浏览器内核的 FoxPage 代理（`src/collector/foxpw.js`），只有 Playwright 形状的
           * `click/fill/locator` 等方法，**没有 boundingBox()**。所以
           *   `await btn.boundingBox().catch(() => null)`
           * 抛的是**同步 TypeError**（不是 rejected Promise），`.catch()` 根本拦不住 →
           * 整个 catch 块炸掉 → 日志只留一句 `btn.boundingBox is not a function` → 发布判失败。
           *
           * 07:00 那轮 11 个号全挂在这行（每个号重试 3 次、96 分钟白跑）。
           * 上面第 973 行那段注释早就写了这个坑，但只改了主路径、漏了这条兜底。
           */
          const box = await page.evaluate((sel) => {
            const el = document.querySelector(sel);
            if (!el) return null;
            const r = el.getBoundingClientRect();
            return { x: r.x, y: r.y, width: r.width, height: r.height };
          }, BTN_SELECTOR).catch(() => null);
          await page.evaluate((sel) => {
            const el = document.querySelector(sel);
            if (el) el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
          }, BTN_SELECTOR).catch(() => {});
          if (box && Number.isFinite(box.x)) {
            // 兜底点击也带抖动：这里的落点同样是「按钮几何中心」
            const p = jitterPoint(box.x + box.width / 2, box.y + box.height / 2);
            await mouseGlide(page, p.x, p.y);
            await page.mouse.click(p.x, p.y).catch(() => {});
          }
        }
      }

      // 再加 JS dispatchEvent 兜底：Playwright click 可能被透明浮层拦截
      // dispatchEvent 直接发到目标元素，绕过层叠遮挡
      // ⚠️ 必须 `.catch`（2026-11-29 修）：上面 Playwright 的 click 已经发出去了，
      // 这里只是"再补一枪"。evaluate 在页面跳转/控制通道断开时会抛（`page.evaluate` 没有响应），
      // 一抛就跳过下面的 `postedYet = true` → 外层的 `if (!posted)` 认为"没点成" →
      // **fallback 再点一次 Post** → 同一条内容发两条。宁可兜底失败，也不能重复发。
      await page.evaluate((sel) => {
        const el = document.querySelector(sel);
        if (el) el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      }, BTN_SELECTOR).catch(() => {});
      await humanPause(page, 500);

      postedYet = true;
      posted = true;
      // 点过发布后弹窗一律接受（确认发布），交给浏览器内核服务端策略
      await page.setDialogPolicy('post').catch(() => {});

      // 🔴 Post 按钮点击后立即写入 .published 标记
      // 不等后续 35s 等待期，防止清理失败导致重复发布
      markPublishedNow('primary');
      if (sense && typeof sense.shot === 'function') await sense.shot('post-clicked');   // 点完的一帧（能看到 Post 变灰/转圈）
    }, { domQuery: '[data-e2e="post_video_button"]',
        checkSelectors: ['[data-e2e="post_video_button"]'],
        waitAfterMs: 1000 });

    if (!postStep.success) {
      console.log(`  ⚠️ 主选择器点击失败，转入兜底: ${postStep.error}`);
    }

    // fallback: 如果精确选择器失败，尝试文本匹配
    if (!posted) {
      await trace.step('点击发布按钮(fallback)', async () => {
        const candidates = [
          'button:has-text("Post")',
          'button:has-text("发布")',
          '[data-e2e="post-video-btn"]',
          '[data-e2e="publish-video-btn"]',
          'button:has-text("Publish")',
          'button[data-type="primary"]:not([data-disabled="true"])',
        ];
        for (const sel of candidates) {
          const btn = page.locator(sel).first();
          if (!(await btn.isVisible({ timeout: 300 }).catch(() => false))) continue;
          // 用 getAttribute 判断禁用状态
          const dd = await btn.getAttribute('data-disabled').catch(() => null);
          const ad = await btn.getAttribute('aria-disabled').catch(() => null);
          if (dd === 'true' || ad === 'true') continue;
          // 2026-12-02 审查 P1-7：**先写标记、再点**。
          // 原来是「点完再写」（L1345），中间隔着 setDialogPolicy/return，窗口有几百毫秒到几秒。
          // 万一进程正好在这一瞬被宿主超时杀掉，.published 没落盘 → 下一轮 scanUnpublished
          // 把同一条再发一遍（点出去收不回来）。
          // 反过来「先写后点」的最坏情况是：标记写了、按钮却没点成 → 内容被跳过。
          // 对发布来说，**漏发（老板能在日志里看见）远好过重发（号可能因此被限）**。
          markPublishedNow('pre-click-fallback');
          await btn.click();
          postedYet = true;
          posted = true;
          // 点过发布后弹窗一律接受（确认发布），交给浏览器内核服务端策略
          await page.setDialogPolicy('post').catch(() => {});
          return;
        }
        // 终极 fallback: evaluate JS 找按钮
        // ⚠️ 必须返回「是否真的点到」，否则会误判为发布成功
        // 2026-12-02 审查 P1-7：同样先写标记再点（理由见上面候选选择器分支）。
        markPublishedNow('pre-click-js-fallback');
        const clickedByJs = await page.evaluate(() => {
          const btns = Array.from(document.querySelectorAll('button'))
            .filter(b => b.offsetWidth > 0 && !b.disabled && b.textContent.toLowerCase().includes('post'));
          if (btns.length > 0) {
            btns[btns.length - 1].click();
            return true;
          }
          return false;
        });
        if (clickedByJs) {
          posted = true;
          postedYet = true;
          await page.setDialogPolicy('post').catch(() => {});
        } else {
          console.log('  ⚠️ 兜底也没找到可点击的发布按钮');
        }
      }, { waitAfterMs: 1000 });
    }

    // 点击成功（主选择器 / 候选选择器 / JS 兜底任一路径）→ 确保标记已写入
    if (posted && !fs.existsSync(path.join(sessionPath, '.published'))) {
      markPublishedNow('post-click');
    }

    // 明确失败：一个按钮都没点到。绝不能继续往下走并写 .published，
    // 否则内容会被永久标记为已发布而实际上从未发出（静默丢内容）
    if (!posted) {
      throw new Error('发布按钮未能点击（主选择器与兜底均失败），内容未发布');
    }

    // 等待发布完成
    if (posted) {
      console.log('  ✅ 发布按钮已点击，等待 TikTok 处理...');
      console.log('  ⏳ 等待页面跳转到内容管理页...');

      // 等待页面跳转到 /content（内容管理页）
      // 如果一直没跳转（发布没触发），15s 后视为失败，保留窗口
      let navigatedToContent = false;
      // TikTok 拒绝文案见模块级 TIKTOK_REJECT_TEXTS（与成功词一起交给 classifyPostToast 判）。
      // 历史：点 Post 后可能弹「Something went wrong / try again」，视频根本没发出。
      // Ins 侧有 FAIL_TEXTS 立刻判失败，TikTok 侧原来缺这条 —— 后果是「被拒」被当成
      // 「未确认」：.published 已写 + FAILED published:true，下一轮 scanUnpublished
      // 永久跳过 = 静默丢内容（2026-11-20 09 号踩到）。
      /**
       * 读 Toast，按「成功 > 拒绝」判定（分类逻辑见模块级 classifyPostToast，有单测）。
       * 返回 { kind: 'ok' | 'reject' | '', reason }
       * ⚠️ 顺序不能反：同一个队列里成功词和失败词可能同时存在（历史条目），
       *    成功是终点状态，必须优先。
       */
      const readPostToast = async () => {
        const scan = (text) => {
          const r = classifyPostToast(text);
          return r.kind ? r : null;
        };
        // ① 先读 MutationObserver 累积的 Toast 队列 —— Toast 只活 2-3 秒，
        //    5 秒轮询必然错过（2026-11-20 pm_1435exp 实测：点击 +41.6s，Toast +44.7s 已移除）
        try {
          const hits = await page.evaluate(() => (window.__xnowpostToastHits || []).slice());
          if (hits.length) {
            const r = scan(hits.join(' '));
            if (r) {
              console.log(`  🔎 Toast 队列命中 ${r.kind === 'ok' ? '成功' : '拒绝'}: ${hits.slice(-3).join(' | ').slice(0, 200)}`);
              return r;
            }
          }
        } catch (_) { /* 队列读不到就退回 DOM */ }
        // ② 兜底：**只读 Toast / alert 容器**，绝不读 document.body.innerText
        //    2026-11-21 TK05 实测（pm_1226）：第 3 次重试其实成功了，页面跳转到 /content，
        //    而内容页里"历史失败上传条目"带着「Upload failed」→ 扫全页文本命中 → 成功被判失败 →
        //    .published 被撤销 → 下一轮会重发同一条（重复发布风险）。
        //    正确判据：跳转到 /content（成功）、Toast 成功词（成功）、Toast 拒绝词（失败）。
        try {
          const text = await page.evaluate(() => {
            const sel = '[class*="Toast__itemContainer"], [class*="Toast__toastContainer"], [class*="Toast__toastText"], [role="alert"], [role="status"]';
            return [...document.querySelectorAll(sel)]
              .map((e) => e.innerText || '')
              .join(' ')
              .replace(/\s+/g, ' ');
          });
          const r = scan(text);
          if (r) return r;
        } catch (_) { /* 读不到就当没看到 */ }
        return { kind: '', reason: '' };
      };
      let rejectReason = '';
      // ⚠️ 2026-11-21 实测：`Upload failed` / `Something went wrong` 这类 Toast 出现时
      //    视频**往往已经提交**（后端收了），只是页面还没跳 /content —— 12:10 那轮
      //    8 次「被拒」里 4 条作品真发出去了（TK05 内容页 4 条重复就是这么来的）。
      //    所以拒绝 Toast 不当场判死：给 20 秒确认窗口，窗口内跳到 /content 就按成功走。
      let rejectSettleRounds = 0;         // 连续命中拒绝 Toast 的次数
      // 窗口必须 ≥ 正常情况下跳到 /content 的耗时：CLAUDE.md 记的实测是 21~36 秒，
      // 取 40 秒（8 × 5s）才盖得住；窗口太窄会把真发表成功（只是跳得慢）判成拒绝。
      const REJECT_SETTLE_ROUNDS = 8;
      let sawSuccessToast = false;   // 看到过「已发布」提示（成功，可能还没跳转）
      // ⚠️⚠️ 点完 Post 之后**绝不能再点任何按钮**（2026-10-18 21:22 血的教训）：
      //   TikTok 点完 Post 会显示 "Posting… Cancel post" 提示条，
      //   老代码在这里做「清理未知弹窗」，把安全词 'cancel' 匹配到了
      //   「Cancel post」这个按钮上 → 一点 = 把刚发出去的视频撤回，
      //   结果页面上写 .published 但内容页 "No posts yet"，白跑一轮。
      //   这里改成**只读**：记录页面状态，不产生任何点击。
      try {
        const afterPost = await page.evaluate(() => {
          const t = (document.body.innerText || '').replace(/\s+/g, ' ');
          const d = document.querySelector('[role="dialog"]');
          return { dlg: d ? (d.innerText || '').replace(/\s+/g, ' ').slice(0, 120) : null, toast: (t.match(/Cancel post[^.]{0,40}/) || [''])[0] };
        });
        if (afterPost.dlg) console.log(`  👀 点完 Post 后页面有浮层（不点，只记录）: ${afterPost.dlg}`);
        if (afterPost.toast) console.log(`  👀 检测到发布提示: ${afterPost.toast}`);
      } catch (_) {}
      for (let i = 0; i < 30; i++) {  // 最多等 2.5 分钟（5s × 30）
        await budgetedWait(page, 5000, deadline, '等待跳转到内容管理页', { posted: true });
        // ⚠️ 顺序很重要：**先认 URL 跳转（成功），再认拒绝 Toast（失败）**
        //    反过来会踩 2026-11-21 TK05 的坑：发布成功、页面已跳 /content，内容页的历史失败条目
        //    带着「Upload failed」，于是成功被判失败。跳转是平台的最终动作，优先级最高。
        const url = page.url();
        if (url.includes('/content')) {
          navigatedToContent = true;
          rejectReason = '';   // 跳转了 = 平台的最终动作是成功，之前读到的拒绝 Toast 作废
          console.log(`  ✅ 已跳转到内容管理页 (约${(i+1)*5}秒)`);
          break;
        }
        // 拒绝 Toast 只在**还没跳转**时才有意义。
        // ⚠️ 2026-11-21：成功词优先 —— 队列里「Video published」和历史的「Upload failed」
        //    可能同时存在，旧实现只认失败词 → 把发成功的判成拒绝 → 撤销标记 → 重试 → 重复发布。
        const toast = await readPostToast();
        if (toast.kind === 'ok') {
          if (!sawSuccessToast) {
            console.log(`  ✅ 页面提示已发布（${toast.reason}），不再判拒绝，继续等页面跳转`);
          }
          sawSuccessToast = true;
          rejectReason = '';
          rejectSettleRounds = 0;
          continue;
        }
        if (toast.kind === 'reject') {
          if (!rejectReason) {
            rejectReason = toast.reason;
            console.log(`  ⚠️ 页面提示「${rejectReason}」—— 先不判死，给 ${REJECT_SETTLE_ROUNDS * 5} 秒看是否跳到内容页`);
          }
          if (++rejectSettleRounds >= REJECT_SETTLE_ROUNDS) {
            console.log(`  ⚠️ 连续 ${rejectSettleRounds * 5} 秒仍是「${rejectReason}」且未跳转 → 判为拒绝`);
            break;
          }
          continue;
        }
        // 如果弹出二次确认（Post 后弹出 Confirm dialog），自动接受
        // ⚠️ 必须排除「Cancel post / Discard」这类按钮：`button:has-text("Post")`
        //    会把 "Cancel post" 也算进去（2026-10-18 21:22 就是这么把发布撤掉的）。
        try {
          const confirmBtn = page.locator(
            'div[role="dialog"] button:not(:has-text("Cancel")):not(:has-text("cancel")):not(:has-text("Discard")):not(:has-text("Back")):has-text("Post"), ' +
            'div[role="dialog"] button:not(:has-text("Cancel")):not(:has-text("Discard")):has-text("Publish"), ' +
            'div[role="dialog"] button:not(:has-text("Cancel")):not(:has-text("Discard")):has-text("Confirm"), ' +
            'div[role="dialog"] button:not(:has-text("Cancel")):not(:has-text("Discard")):has-text("确认")'
          ).first();
          if (await confirmBtn.isVisible({ timeout: 500 }).catch(() => false)) {
            await confirmBtn.click();
            console.log('  📋 二次确认已点击');
          }
        } catch (_) {}
      }

      if (rejectReason) {
        // 视频被 TikTok 报拒绝 → 标「点过 Post 但未确认」
        // （2026-11-21 改：不再删 .published、也不再允许下一轮自动重发 ——
        //   账本证明「被拒」时视频往往已经发出去了，自动重发就是一条变四条）
        markPublishRejected(rejectReason);
        const rejErr = new Error(`TikTok 拒绝发布：${rejectReason}（已点过 Post，标为未确认，不自动重发）`);
        rejErr.rejected = true;
        // 双保险：isRetryableError 里有两条「点过 Post 就不许重试」的红线，一条认 rejected、一条认 posted。
        // 原来只设 rejected，posted 那条永远不触发（注释里写着的红线在代码里是死的）。
        // 重试代价：再开一次环境 + 重新上传 + 再点一次 Post（实测一轮 ~68 秒），发出去就是一条重复作品。
        rejErr.posted = true;
        throw rejErr;
      }

      if (navigatedToContent) {
        // 已跳转到内容管理页 → 等待视频状态变为公开
        // 刚发布的视频显示 "内容审查中" + 仅自己
        // 等 "内容审查中" 消失 + "仅自己" → "所有人" → 才算真正发布成功
        //
        // 🔴 2026-10-29 审查发现：老实现读**整页** innerText，只要页面上出现一次
        //    「所有人」且没有「审查中」就判成功 —— 而这个号本来就有历史作品，
        //    首屏里老作品那一行也可能带「所有人」→ 点完 Post 立刻"确认公开"。
        //    今天 9 轮实测都是 21~36 秒才确认（暂时没踩到），但这是运气不是判据。
        //    现在先按**本条标题**定位到它自己那一块，只认那一块的可见性文案；
        //    定位不到就继续等，最后仍定位不到就如实报"未确认"，不再拿整页凑成功。
        //    多给一个候选 key（英文标题）：万一中文标题被平台改写/截断，英文那行一般还在。
        const keys = [...new Set([titleKey(title || ''), titleKey(titleEn || '')].filter(Boolean))];
        let usedFallback = false;
        let matchedKey = '';
        let warnedTitleMismatch = false;
        /**
         * ⚠️ 这里**不传 freshRe** —— 真机探针（`scripts/_probe-own-block.mjs`，TK01 内容页，
         * 2026-11-21 15:41）证明：`collectBlocksFn` 爬到的块里**没有发布日期**。
         * 页面上日期在表格「Created on」列、可见性在「Privacy」列，两者不在同一个
         * innerText 容器里；块内容形如
         *   `00:24 标题… 英文标题… 字幕… 描述… #tags URL`
         * 拿 `Nov 20,` 去比对 5 块全部不命中。
         * 如果硬传 freshRe，闸 1 永不命中、闸 2 又因为页面上所有作品都是 Everyone（state=public）
         * 而全部落空 → 每一条发布都会 not-found 到 10 分钟超时，18:00 那轮会全军覆没。
         * 所以只用 newestOnly：**只认内容页最靠前那块**（＝本轮刚发的那条），
         * 它 state 还没渲染出来就判 unknown 继续等 —— 宁可等超时报"未确认"，也不拿老作品凑成功。
         * freshDateRe 的实现留在 publish-verify.js 里给单测和将来备用（TikTok 哪天把日期并进块就能直接接上）。
         */
        const readOwn = async () => {
          for (const k of keys) {
            const blocks = await page.evaluate(collectBlocksFn, k).catch(() => []);
            const pick = pickOwnBlock(blocks, k, { newestOnly: true });
            if (pick.found) {
              /**
               * 最后一道：命中的块必须是**本次这条**，不能只是 titleKey 前 6 个字撞车。
               * `titleKey('运营海外账号A，网络卡到想砸电脑？')` 和
               * `titleKey('运营海外账号B，粉丝刷不出主页')` 都是 `运营海外账号` ——
               * 这时 pickOwnBlock 可能命中另一条作品，它的可见性文案与本次毫无关系。
               * 完整标题对不上就继续等（等不到就超时报"未确认"，不拿别的作品凑成功）。
               */
              const titleOk = matchesOwnTitle(pick.text, title) || matchesOwnTitle(pick.text, titleEn);
              if (!titleOk) {
                if (!warnedTitleMismatch) {
                  warnedTitleMismatch = true;
                  console.log(`  ⏳ 内容页有同 key「${k}」的作品，但完整标题对不上本条 → 继续等（不拿它凑成功）`);
                }
                continue;
              }
              if (matchedKey !== k) { matchedKey = k; console.log(`  🎯 用「${k}」定位到本条作品`); }
              return pick;
            }
          }
          return { found: false, text: '', index: -1, state: null };
        };
        if (!keys.length) {
          console.log(`  ⚠️ 标题太短/只有标签（${JSON.stringify(String(title || '').slice(0, 20))}），无法按本条作品定位`);
        }
        // 2026-11-21 定案：keys 为空时**不许**用整页「所有人」兜底。
        // 内容页里每一条历史作品都是「所有人」，整页兜底 = 无条件判成功，
        // 账本会写 confirmed:true 而平台上根本没有这条视频（真机踩到过）。
        let noKeyAbort = false;

        console.log('  ⏳ 等待视频出现在内容页...');
        let videoSeen = false;
        for (let i = 0; i < 30; i++) {  // 最多等 2.5 分钟视频渲染
          await budgetedWait(page, 5000, deadline, '等待视频出现在内容页', { posted: true });
          const pick = await readOwn();
          if (pick.found) {
            videoSeen = true;
            usedFallback = false;
            console.log(`  🎯 已在内容页定位到本条作品 (约${(i + 1) * 5}秒，可见性: ${pick.state || '暂无'})`);
            break;
          }
          // 定位不到时，看整页有没有视频块（只用来判断"页面渲染出来了没有"，不用于判公开）
          const text = await page.evaluate(() => document.body.innerText).catch(() => '');
          if (/仅自己|所有人|内容审查中|Only me|Everyone|Under review/i.test(text)) {
            videoSeen = true;
            usedFallback = !keys.length ? true : usedFallback;
            console.log(`  ✅ 内容页已渲染 (约${(i + 1) * 5}秒)${keys.length ? '，但还没定位到本条作品（继续找）' : ''}`);
            break;
          }
        }

        if (videoSeen) {
          // 视频已确认在页面上 → 等待审查完成 + 公开
          console.log('  ⏳ 等待审查完成（内容审查中消失，仅自己 → 所有人）...');
          // 2026-12-17 夜跑：原来等 200 轮（10 分钟），确认不到的号白占 10 分钟，
          // 于是压到 40 轮（2 分钟），依据是「实测能确认的都在 60 秒内（33 秒、23 秒…）」。
          // 2026-12-21 复盘：这个依据只对「秒过审」的号成立。TK53、TK56 三次实测都是
          // 「当天审核压在 2 分钟以上」—— TikTok 后台明明已经是 `Content under review`
          // 且作品确实在列表里，却因为超时被记成「未确认」，逼人肉去 Studio 核对。
          // 现在放宽到 120 轮（6 分钟）：仍有 deadline 总预算兜着，确认不到的照旧按未确认收，
          // 但把「真在审核」和「真没发出去」分开的概率高得多。
          for (let i = 0; i < 120; i++) {  // 最长等 6 分钟
            const pick = await readOwn();
            const verdict = verdictOf(pick, { requireOwn: true });
            if (verdict === 'public') {
              publishSuccess = true;
              markConfirmed();   // 本条自己的块里看到「所有人」→ 才升级成 confirmed:true
              console.log(`  ✅ 审查完成，本条作品已公开 (约${i * 3}秒)`);
              break;
            }
            if (!keys.length) {
              // 标题太短/只有标签 → 没法按本条定位。
              // 整页「所有人」不能当判据（历史作品每条都是「所有人」→ 等于无条件成功）；
              // 「仅自己已消失」同理。这里一律按「未确认」收尾，交给人工核对内容页。
              noKeyAbort = true;
              unconfirmedReason = '已点击 Post 且页面跳转到内容页，但标题太短无法定位本条作品，未自动确认公开';
              console.log('  ⚠️ 标题无法定位本条 → 不做整页兜底，按「未确认」收尾（请人工核对内容页）');
              break;
            } else if (pick.found && pick.state === 'private') {
              if (i % 20 === 0) console.log(`  ⏳ 本条作品仍是「仅自己」，继续等（${i * 3} 秒）`);
            }
            // 这一轮没结果 → 等 3 秒再读（原来的写法是先等再读，白等一整个周期）
            try {
              await budgetedWait(page, 3000, deadline, '等待内容审查完成', { posted: true });
            } catch (_) { break; }
          }
          if (!publishSuccess) {
            if (!noKeyAbort) {
              console.log(keys.length
                ? '  ⚠️ 等待审查超时（6分钟），本条作品仍未公开 → 结果未确认（窗口由 finally 统一关闭）'
                : '  ⚠️ 等待审查超时（6分钟），结果未确认（窗口由 finally 统一关闭）');
              unconfirmedReason = '视频已发出（已跳转内容页），但审查 6 分钟仍未公开，当前可能仍在审核中；过几分钟到内容页看一眼就行';
            }
          }
        } else {
          console.log('  ⚠️ 内容页未检测到视频，结果未确认');
          unconfirmedReason = '已跳转内容页但未定位到本条作品，视频可能仍在处理中';
        }
        if (usedFallback && !publishSuccess) {
          console.log('  ℹ️ 标题无法定位本条作品 → 本次未自动确认公开，请到账号页核对「最后发布」');
        }
      } else if (sawSuccessToast) {
        // 2026-11-21：页面明确提示「Video published」但没跳转 —— 视频已发出，
        // 只是没法核对公开状态。这种情况**绝不能**判拒绝（撤销标记 + 重试 = 重复发布）。
        console.log('  ⚠️ 页面提示已发布，但未跳转到内容管理页（结果未确认，不重试）');
        unconfirmedReason = '页面提示「已发布」，但未跳转内容管理页，无法核对公开状态（视频应已发出）';
      } else {
        console.log('  ⚠️ 未跳转到内容管理页，发布可能未成功（结果未确认）');
        unconfirmedReason = '点 Post 后 2.5 分钟未跳转内容页，且未检测到失败/成功提示，发布结果未知';
      }
    }

    publishedUrl = page.url();
    console.log(`  📎 当前页面: ${publishedUrl}`);

    // 保存 trace
    await trace.save();

    // 已点击发布但没能确认"公开发布"：给出明确的"未确认"结论，
    // 不假装成功（.published 已在点击时写入，所以不会重复上传）
    if (!publishSuccess) {
      const reason = unconfirmedReason || '已点击发布按钮，但在预算内无法确认发布结果（未确认）';
      console.log(`  ⚠️ ${reason}`);
      // 把"未确认"写进标记，便于主进程/GUI 区分"点了按钮"和"确认公开"
      markUnconfirmed(reason);
      if (typeof options.onUnconfirmed === 'function') {
        try { options.onUnconfirmed({ url: publishedUrl, reason }); } catch (_) { /* ignore */ }
      }
    }
  } catch (err) {
    // TikTok 明确拒绝（err.rejected）：视频没发出，标记已撤销 + 已写 FAILED 可重试。
    // 不能走 postedYet 分支（那会把 .published 写回来 + 设 posted=true 禁止重试）。
    if (err && err.rejected === true) {
      try { await trace.save(); } catch (_) {}
      throw err;
    }
    // 🔴 关键修复：如果已经点击 Post（postedYet=true），
    //    后续清理失败（trace.save / page.close 等）不致命，但要如实往外抛，
    //    让调用方知道"结果未确认"（旧实现只打日志然后正常返回 = 假成功）
    if (postedYet) {
      console.log(`  ⚠️ 已点击发布，但后续步骤出错: ${err.message}`);
      markUnconfirmed(`已点击发布按钮，后续步骤出错: ${err.message}`);
      if (!(err instanceof BudgetExceededError)) {
        const wrapped = new Error(`发布已点击但结果未确认: ${err.message}`);
        wrapped.posted = true;
        wrapped.confirmed = false;
        wrapped.cause = err;
        throw wrapped;
      }
      throw err;
    }
    // 发布未完成 → 保存 trace/截图后正常抛出
    try { await trace.save(); } catch (_) {}
    try {
      await page?.screenshot({ path: path.join(screenshotDir, 'publish_error.png') });
    } catch (_) {}
    throw err;
  } finally {
    // 先停反应器 + 观察器，保证日志收尾（窗口关掉之后就读不到页面了）
    if (reactor) {
      try {
        const rs = reactor.stop();
        if (rs && rs.history && rs.history.length) {
          const okCount = rs.history.filter((h) => h.verified).length;
          console.log(`  👁️ 浮层反应器：处理 ${rs.history.length} 次（生效 ${okCount} 次，轮询 ${rs.ticks} 次）`);
        }
      } catch (_) { /* 忽略 */ }
    }
    if (sense) {
      try {
        const n = await sense.stop();
        console.log(`  👁️ 页面观察结束：${n} 条变化 → page-events.log`);
      } catch (_) { /* 忽略 */ }
    }
    // P2-13：任何出口都关闭本环境的浏览器窗口，避免窗口无限累积。
    // keepWindow/keepWindowOnFailure 时才留给人工排查。
    // `page` 判空：开窗失败时 finally 里 page 还是 null（`let page = null` 见 :316），
    // 不判就会每次失败多打一行「顺手采数没成：没有可用的页面」的噪音（复审指出）
    if (!keepWindow && page) {
      /**
       * 发布收尾顺手采集一次（2026-12-10 晚，老板：「发布视频…都会完成采集动作吗」）。
       *
       * 为什么放在这里：
       *   · 窗口还开着、登录态是刚用过的 —— 单号只多花 3~6 秒；
       *   · 事后再补（重开一次环境）要 30~60 秒，一轮 16 个号就是白烧十几分钟。
       *
       * 三条边界：
       *   ① **只在要关窗的时候采**（`!keepWindow`）—— 失败留窗口给人排查时不能导航，
       *      一导航就把现场跑掉了，人工打开看到的已经不是你发失败的那一页。
       *   ② 采集失败只打一行 ⚠️，绝不影响发布结果（`collectFromOpenPage` 永远不抛）。
       *   ③ 刚发完的这条视频播放/点赞必然是 0，采到的是**账号级**数字（粉丝/总获赞），
       *      和养号采的是同一批指标 —— 这本来就是日报要的「今天这个号什么状态」。
       */
      try {
        const { collectAndLog } = await import('../collector/quick.js');
        await collectAndLog(page, (m) => console.log(m), { env: envId });
      } catch (e) {
        console.log(`  ⚠️ 发布后顺手采数跳过（不影响发布结果）：${String(e?.message || e).slice(0, 120)}`);
      }
      await closeWindow();
    } else {
      console.log('  ℹ️ keepWindowOnFailure=true → 保留浏览器窗口供人工排查');
    }
  }

  return publishedUrl;
}
