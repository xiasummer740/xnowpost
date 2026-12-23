/**
 * YouTube 发布器 —— **抽象层的第一个用户**（2026-11-15 试点）
 *
 * 这个文件的写法就是「新平台怎么接进来」的样板：
 *   · 只实现 `base.js` 要求的 6 个方法 + 一个可选的 `prepare`，其余
 *     （预算 / dry-run / 标记 / 账本 / 清理）全部由 `runPublishPipeline()` 统一处理
 *   · 文件里**不许**出现 `.published` 字面量（标记统一走 `writePublishMarker`）
 *
 * ─────────────────────────────────────────────────────────────
 * ✅ 选择器的来源：2026-11-15 真机校准（**不是猜的**）
 * ─────────────────────────────────────────────────────────────
 * 探针脚本与产物（可复跑）：
 *   `scripts/_probe-yt-studio.mjs`  → output/_diag/yt-studio-probe.json + yt-studio.png
 *   `scripts/_probe-yt-upload.mjs`  → output/_diag/yt-upload-probe.json  + yt-upload.png
 *
 * 实测到的真实结构（Studio 2026，中文界面，频道 UCe1laEkVoKl3KWJ0amn8V9Q）：
 *   · ❌ **没有 `#create-icon`**（旧写法必挂）—— 首页右上角是 `button[aria-label="创建"]`，
 *     而频道信息中心的空状态卡片上有一个现成的 **`#upload-button`（文字「上传视频」）**
 *   · ✅ 点 `#upload-button` 之后页面里才出现 `input[type=file]`（点之前 count=0）
 *   · ✅ 上传 3 秒后进详情页，`#textbox` 有 **2 个**：标题（自动填文件名）/ 描述
 *   · ✅ 受众单选：`tp-yt-paper-radio-button[name="VIDEO_MADE_FOR_KIDS_NOT_MFK"]`（文字「不，内容不是面向儿童的」）
 *   · ✅ 年龄限制单选已存在：`VIDEO_AGE_RESTRICTION_SELF` / `VIDEO_AGE_RESTRICTION_NONE`（默认 NONE）
 *   · ✅ 向导四步徽章 `#step-badge-0..3` = 详细信息 / 视频元素 / 检查 / 公开范围
 *   · ✅ `#next-button` / `#done-button` 都在 DOM 里（`#done-button` 在公开范围那步才是「发布」）
 *   · 弹窗关闭按钮 `#ytcp-uploads-dialog-close-button`（演练想收掉向导时用）
 *
 * ─────────────────────────────────────────────────────────────
 * ✅ 真发过一条（2026-11-15，am_0736 → https://www.youtube.com/shorts/lpOw7tfCBTc）
 * ─────────────────────────────────────────────────────────────
 * 「正在处理视频」那个弹窗就是成功信号：
 *   `正在处理视频 / 视频的标准 (SD) 版处理完毕后，你的视频才会在 YouTube 上线（公开范围：公开）
 *    / 上传完毕 … 即将开始处理`
 * 只认「视频已发布」会把真成功判成未确认（第一次真发就踩了），现在按弹窗证据分级判定，
 * 见 `classifyPublishOutcome()`。另外 Studio 的「视频」标签**不含 Shorts**，
 * 要在「Shorts短视频」标签里才看得到 —— 用内容页验签时别点错标签。
 *
 * ─────────────────────────────────────────────────────────────
 * 流程
 * ─────────────────────────────────────────────────────────────
 *   1. studio.youtube.com → 点 `#upload-button` → 塞文件
 *   2. 详情页：标题 / 描述（填完**读回比对**）
 *   3. prepare：选「内容不是面向儿童的」→ NEXT ×3 到「公开范围」→ 选「公开」→ 截图
 *   4. post：点 `#done-button`（发布）
 *   5. verify：等成功证据（见 classifyPublishOutcome）并取公开链接
 */
import fs from 'fs-extra';
import path from 'node:path';
import { defineAdapter, writePublishMarker } from './base.js';
import { openFoxPage, closeFoxPage } from '../collector/foxpw.js';
import { probeVideo } from '../quality.js';
import { resolveVideoSpec, classifyVideo, describeSpec } from '../platform-spec.js';
// 拟人化：间隔带抖动、落点不踩正中、鼠标分段移动（固定节奏是行为指纹）
import { humanPause, jitterPoint, mouseGlide } from './humanize.js';
// 风控停手：命中即不可重试，交给调度器熔断 / 人工
import { assertNoRisk } from './risk-guard.js';
import { captionFits, visibleLen } from './clipboard.js';

const STUDIO_URL = 'https://studio.youtube.com/?hl=zh-CN';

/** 多候选选择器：YouTube 改版频繁，一个挂了还有下一个（首选项都是真机校准过的） */
export const SEL = {
  // 首页右上「创建」（下拉里有上传视频/直播/发帖）
  createBtn: ['button[aria-label="创建"]', 'button[aria-label="Create"]', '[aria-label="创建"]'],
  // 频道信息中心空状态卡片上的「上传视频」—— 一步进上传，优先用它
  uploadBtn: ['#upload-button', 'button[aria-label="上传视频"]', 'button[aria-label="Upload videos"]'],
  // 下拉里的「上传视频」条目（走 createBtn 兜底时才用）
  uploadItem: [
    'tp-yt-paper-item[test-id="upload-beta"]',
    '[test-id="upload-beta"]',
    'tp-yt-paper-item#text-item-0',
  ],
  // 标题 / 描述：两个 contenteditable 的 div#textbox（第 1 个标题、第 2 个描述）
  titleBox: ['#textbox', 'div#textbox[contenteditable="true"]'],
  // 「No, it's not made for kids」
  notForKids: [
    'tp-yt-paper-radio-button[name="VIDEO_MADE_FOR_KIDS_NOT_MFK"]',
    'ytcp-radio-button[name="VIDEO_MADE_FOR_KIDS_NOT_MFK"]',
  ],
  // 底部 NEXT（详细信息→视频元素→检查→公开范围）
  nextBtn: ['#next-button', 'ytcp-button#next-button'],
  // 可见性：公开（真机在「公开范围」步骤里；name 大写 PUBLIC）
  publicRadio: [
    'tp-yt-paper-radio-button[name="PUBLIC"]',
    'ytcp-radio-button[name="PUBLIC"]',
    '#visibility tp-yt-paper-radio-button[name="PUBLIC"]',
  ],
  // 发布按钮（公开范围那一步，NEXT 变成「发布」）
  publishBtn: ['#done-button', 'ytcp-button#done-button'],
  // 发布成功标志
  publishDialog: ['ytcp-video-share-dialog', '#share-url', 'a[href*="youtu.be"]'],
  // 收掉向导（演练结束时用，不产生任何发布）
  dialogClose: ['#ytcp-uploads-dialog-close-button', '#close-button'],
  // 「放弃上传？」确认框里的放弃按钮
  discardBtn: [
    'ytcp-confirmation-dialog #discard-button',
    'ytcp-button#discard',
    '#discard-button',
  ],
};

/** 按候选顺序找第一个存在且可见的元素 */
export async function pickSelector(page, candidates, { timeoutMs = 1500 } = {}) {
  for (const sel of candidates) {
    const el = page.locator(sel).first();
    const visible = await el.isVisible({ timeout: timeoutMs }).catch(() => false);
    if (visible) return { sel, el };
  }
  return null;
}

/** 点一个元素：先 Playwright 形状的 click，失败再按坐标真点（绕过遮挡） */
async function clickSafe(page, el, sel, log) {
  try {
    await el.click({ timeout: 5000 });
    return true;
  } catch (e) {
    log(`    ⚠️ [youtube] click 被拦（${String(e.message || e).split('\n')[0]}），改坐标点击`);
    const box = await page.evaluate((s) => {
      const n = document.querySelector(s);
      if (!n) return null;
      const r = n.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height };
    }, sel).catch(() => null);
    if (box && Number.isFinite(box.x)) {
      // 拟人化：落点抖 ±8px + 鼠标分段走过去（直跳正中是最容易抓的指纹）
      const p = jitterPoint(box.x + box.width / 2, box.y + box.height / 2);
      await mouseGlide(page, p.x, p.y);
      await page.mouse.click(p.x, p.y).catch(() => {});
      return true;
    }
    return false;
  }
}

/**
 * 往 contenteditable 里写字：点进去 → 全选 → 删除 → 逐字输入 → **读回比对**。
 * 只 `fill()` 有时不触发 React 的 onChange，保存后等于没改（TikTok 那边踩过）。
 * @returns 读回的真实文本
 */
export async function typeIntoBox(page, index, text, log) {
  const box = page.locator('#textbox').nth(index);
  await box.click({ timeout: 8000 }).catch(() => {});
  await page.keyboard.press('Control+A').catch(() => {});
  await page.keyboard.press('Delete').catch(() => {});
  await page.keyboard.type(text, { delay: 8 }).catch(async () => {
    await page.keyboard.insertText(text).catch(() => {});
  });
  await humanPause(page, 300);
  const got = await box.textContent().catch(() => '');
  const normalized = String(got || '').replace(/\s+/g, ' ').trim();
  if (normalized !== String(text).replace(/\s+/g, ' ').trim()) {
    // 逐字输入没落地 → insertText 补一次（一个 input 事件，富文本编辑器最认这个）
    log(`    ⚠️ [youtube] 第 ${index + 1} 个输入框读回不一致，用 insertText 补一次`);
    await box.click({ timeout: 5000 }).catch(() => {});
    await page.keyboard.press('Control+A').catch(() => {});
    await page.keyboard.insertText(text).catch(() => {});
    await humanPause(page, 200);
  }
  return String(await box.textContent().catch(() => '')).replace(/\s+/g, ' ').trim();
}

/**
 * 从页面文本判断"发布到哪一步了"（纯函数，单测在 tests/unit/youtube-adapter.test.js）。
 *
 * 2026-11-15 真机证据（已发布成功那条的弹窗原文）：
 *   `正在处理视频 / 视频的标准 (SD) 版处理完毕后，你的视频才会在 YouTube 上线（公开范围：公开）
 *    / <标题> / 上传完毕 … 即将开始处理 / 关闭`
 * 而"正在上传 37%"是另一种状态，必须继续等。老实现只认「视频已发布」→ 真发成功被判未确认。
 *
 * @returns {'public'|'processing'|'uploading'|'unknown'}
 */
export function classifyPublishOutcome(text) {
  const t = String(text || '').replace(/\s+/g, ' ');
  // ① 还在上传（有明确百分比才算 —— 否则页面上的"上传视频"按钮会误伤）
  if (/正在上传\s*\d+\s*%|Uploading\s*\d+\s*%|已上传\s*\d+\s*%/i.test(t)) return 'uploading';
  // ② 直接的成功文案（部分版本/语言）
  if (/视频已发布|Video published|已发布到 YouTube|Published to YouTube/i.test(t)) return 'public';
  /**
   * ③ 「视频发布时间 / 分享链接」弹窗（2026-11-15 第二次真发实测的另一种成功 UI）：
   *    `视频发布时间 / <标题> / 发布于 2026年11月15日 / 分享链接 / 视频链接
   *     https://youtube.com/shorts/TyObb_2d0X0?feature=share / 关闭`
   * 第一次真发是「正在处理视频」，第二次是「分享链接」—— 同一个动作两种收尾界面，
   * 只认其中一种就会有一半被判"未确认"。
   */
  if (/分享链接|Share link/i.test(t) && /发布于|Published on|视频链接|Video link/i.test(t)) return 'public';
  // ④ 2026 版成功弹窗：正在处理视频 + 上传完毕 + 明确写着公开范围是"公开"
  const processing = /正在处理视频|Processing video|处理你的视频|即将开始处理/i.test(t);
  const publicScope = /公开范围\s*[:：]\s*公开|Visibility\s*[:：]\s*Public/i.test(t);
  const uploaded = /上传完毕|Upload complete/i.test(t);
  if (processing && uploaded && publicScope) return 'processing';
  return 'unknown';
}

/**
 * 把页面上拿到的视频链接洗成干净 URL。
 *
 * 2026-11-15 第三次真发踩到的：分享弹窗里的链接来自一个多行输入框，
 * `value` 出来是 `"\n          https://youtube.com/shorts/EbAEhR-K040?feature=share\n        "`
 * —— 直接写进标记，历史页/日报里就是一个带换行的坏链接。
 * 规则：去掉所有空白、去掉 `?feature=share` 这类分享参数；其余原样保留。
 */
export function normalizeVideoUrl(raw) {
  let u = String(raw || '').replace(/\s+/g, '');
  if (!u) return '';
  u = u.replace(/[?&]feature=share$/i, '');
  return u;
}

/** 关掉发布成功弹窗（不点任何"取消/放弃"，只点 关闭/完成） */
async function closeProcessingDialog(page, log = () => {}) {
  const clicked = await page.evaluate(() => {
    const dlgs = Array.from(document.querySelectorAll('tp-yt-paper-dialog, ytcp-dialog, ytcp-uploads-dialog'));
    for (const d of dlgs) {
      const btn = Array.from(d.querySelectorAll('ytcp-button, button'))
        .find((b) => /^(关闭|Close|完成|Done)$/i.test(String(b.innerText || '').trim()));
      if (btn) { btn.click(); return String(btn.innerText || '').trim(); }
    }
    return '';
  }).catch(() => '');
  if (clicked) {
    log(`    🧹 [youtube] 关掉发布弹窗（${clicked}）`);
    await humanPause(page, 1200);
  }
  return clicked;
}

/**
 * 从**公开频道页**取刚发出去的视频链接（/shorts/ 或 /watch?v=）。
 *
 * 为什么值得多花这 10 秒：2026 版的成功弹窗里没有链接（只有标题 + 关闭），
 * 标记里的 url 空着，历史页就点不进去。频道 id 直接从 Studio 的 URL 里拿。
 */
export async function findPublicVideoUrl(page, title, log = () => {}) {
  const m = String(page.url() || '').match(/\/channel\/(UC[\w-]+)/);
  const needle = String(title || '').trim().slice(0, 18);
  if (!m || !needle) return '';
  const cid = m[1];
  for (const tab of ['shorts', 'videos']) {
    await page.goto(`https://www.youtube.com/channel/${cid}/${tab}?hl=zh-CN`, {
      waitUntil: 'domcontentloaded', timeout: 45_000,
    }).catch(() => {});
    await humanPause(page, 6000);
    const href = await page.evaluate((n) => {
      const a = Array.from(document.querySelectorAll('a'))
        .find((x) => String(x.innerText || '').replace(/\s+/g, ' ').includes(n) && /\/shorts\/|\/watch\?v=/.test(x.href || ''));
      return a ? a.href : '';
    }, needle).catch(() => '');
    if (href) {
      const clean = normalizeVideoUrl(href);
      log(`    🔗 [youtube] 公开页链接: ${clean}`);
      return clean;
    }
    log(`    … /${tab} 上暂时看不到这条（可能还在转码）`);
  }
  return '';
}

export const youtubeAdapter = defineAdapter({
  platform: 'youtube',

  /**
   * 打开环境。
   * ⚠️ **必须 visible**：发布要连续点 6 次以上，park/minimize 下元素不可交互
   * （2026-11-15 在 TikTok 上实测过：点得中但页面不跳转）。
   */
  async open({ envId, log }) {
    const opened = await openFoxPage(envId, process.env.FOXPROFILE_API || '', { visible: true });
    const page = opened?.page;
    if (!page) throw new Error(`[youtube] 打开环境 ${envId} 失败`);

    await page.goto(STUDIO_URL, { waitUntil: 'domcontentloaded', timeout: 45_000 }).catch((e) => {
      log(`    ⚠️ [youtube] Studio 加载超时（继续尝试）: ${String(e.message || e).split('\n')[0]}`);
    });
    await humanPause(page, 8000);

    // 未登录会跳到 accounts.google.com
    const url = page.url();
    if (/accounts\.google\.com|signin/i.test(url)) {
      throw new Error(`[youtube] ${envId} 未登录 Google（当前在 ${url.slice(0, 80)}）—— 先用该环境登录一次`);
    }

    /**
     * 登录了也可能是「空壳页面」（加载一半 / 被引导页挡住）。
     * 真机校准时确认：能用的 Studio 一定有「创建」按钮或「上传视频」按钮 —— 两个都没有就别往下走，
     * 否则 upload() 会报"找不到上传入口"，日志看起来像选择器失效，其实页面根本没起来。
     */
    const entry = await pickSelector(page, [...SEL.uploadBtn, ...SEL.createBtn], { timeoutMs: 3000 });
    if (!entry) {
      const head = await page.evaluate(() => String(document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 200)).catch(() => '');
      throw new Error(`[youtube] Studio 页面上找不到「创建/上传视频」入口（页面文本: ${head || '空'}）`);
    }
    log(`    ✅ [youtube] Studio 就绪（入口 ${entry.sel}）`);
    return { page };
  },

  /** 上传视频文件（YouTube 不接受纯图文轮播） */
  async upload({ page, files, meta = {}, log }) {
    if (!files?.videoFile || !fs.existsSync(files.videoFile)) {
      throw new Error('[youtube] 没有可上传的视频文件（YouTube 不支持纯图文轮播）');
    }

    /**
     * 规格自检（2026-11-15 定口径：YouTube 默认当 **Shorts**）。
     * 只打日志/告警，**不拦发布** —— 横屏视频上传 YouTube 完全合法，只是不会被当 Shorts。
     * 这一段存在的价值：祥哥以后问"为什么这条没进 Shorts 流"，日志里当场就有答案。
     */
    try {
      const spec = resolveVideoSpec('youtube', { format: meta.format || process.env.XNOWPOST_YT_FORMAT || '' });
      const probe = probeVideo(files.videoFile);
      const cls = classifyVideo(probe, spec);
      log(`    📐 [youtube] 规格 ${describeSpec(spec)}；这条 ${
        probe ? `${probe.width}×${probe.height} / ${Number(probe.durationSec).toFixed(1)}s` : '读不出尺寸'
      } → ${cls.verdict === 'shorts' ? '竖屏（按 Shorts 分发）' : cls.verdict === 'long' ? '横屏（普通视频）' : '未知'}`);
      for (const w of cls.warnings) log(`    ⚠️ [youtube] ${w}`);
    } catch (e) {
      log(`    ⚠️ [youtube] 规格自检失败（不影响上传）: ${String(e.message || e).slice(0, 80)}`);
    }

    log(`    🎬 [youtube] 选择文件: ${path.basename(files.videoFile)}`);
    const already = page.locator('input[type="file"]').first();
    const hasInput = await already.count().catch(() => 0);

    if (!hasInput) {
      /**
       * 真机事实（2026-11-15）：点上传入口**之前**，页面上一个 `input[type=file]` 都没有；
       * 点完才有。旧实现先找 input、找不到就去点 `#create-icon`（这个 id 在新版 Studio
       * 根本不存在）→ 必然失败。所以顺序改成：先点入口 → 再找 input。
       */
      const entry = await pickSelector(page, [...SEL.uploadBtn, ...SEL.createBtn]);
      if (!entry) throw new Error('[youtube] 找不到「上传视频」入口');
      await clickSafe(page, entry.el, entry.sel, log);
      await humanPause(page, 1500);

      // 走「创建」下拉时，还要点下拉里的「上传视频」
      if (SEL.createBtn.includes(entry.sel)) {
        const item = await pickSelector(page, SEL.uploadItem, { timeoutMs: 2500 });
        if (item) {
          await clickSafe(page, item.el, item.sel, log);
          await humanPause(page, 1500);
        }
      }

      const after = page.locator('input[type="file"]').first();
      if (!(await after.count().catch(() => 0))) {
        throw new Error('[youtube] 点了上传入口但页面没有出现 input[type=file]');
      }
    }

    await page.locator('input[type="file"]').first().setInputFiles(files.videoFile);

    // 等上传开始（详情页出现标题框 = 进入编辑阶段）
    log('    ⏳ [youtube] 等上传进入编辑页...');
    for (let i = 0; i < 40; i++) {
      await humanPause(page, 3000);
      const t = await pickSelector(page, SEL.titleBox, { timeoutMs: 800 });
      if (t) {
        log(`    ✅ [youtube] 已进入编辑页（约 ${(i + 1) * 3} 秒）`);
        return true;
      }
    }
    throw new Error('[youtube] 上传后 2 分钟没进入编辑页（可能上传失败或被拦）');
  },

  /** 填标题 / 描述 */
  async fillMeta({ page, meta, log }) {
    const title = String(meta.title || '').slice(0, 100);   // YouTube 标题上限 100 字符
    const desc = String(meta.description || '').slice(0, 5000);

    const n = await page.locator('#textbox').count().catch(() => 0);
    if (!n) throw new Error('[youtube] 找不到标题输入框 #textbox');

    const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
    const wantTitle = norm(title);
    const back = await typeIntoBox(page, 0, title, log);
    if (back !== wantTitle) {
      // 2026-12-17 与 TikTok 同一类缺陷（复审 P1 举一反三）：原来标题读回不一致只打一行警告就继续，
      // 读回 10 个字 / 预期 60 个字也照样发出去。字数差太多 → 停止发布。
      const gotLen = visibleLen(back);
      const wantLen = visibleLen(wantTitle);
      if (!captionFits(gotLen, wantLen)) {
        const err = new Error(`[youtube] 标题没填准（${gotLen}/${wantLen} 字），已停止发布，避免发出缺字或重复内容`);
        err.code = 'CAPTION_INCOMPLETE';
        throw err;
      }
      log(`    ⚠️ [youtube] 标题读回「${back.slice(0, 40)}」与预期字面不同但字数对得上（${gotLen}/${wantLen}），继续`);
    } else {
      log(`    ✍️ [youtube] 标题已填（读回一致）: ${title.slice(0, 40)}${title.length > 40 ? '…' : ''}`);
    }

    if (desc && n > 1) {
      const wantDesc = norm(desc);
      const backDesc = await typeIntoBox(page, 1, desc, log);
      log(`    ✍️ [youtube] 描述已填（读回 ${backDesc.length} 字 / 预期 ${desc.length} 字）`);
      // 2026-12-17 复审：期望侧走了 norm()（\n\n 折成 1 个空格），读回侧不折叠会多算字 → 两侧同尺
      const gotDescLen = visibleLen(norm(backDesc));
      const wantDescLen = visibleLen(wantDesc);
      if (!captionFits(gotDescLen, wantDescLen)) {
        const err = new Error(`[youtube] 描述没填准（${gotDescLen}/${wantDescLen} 字），已停止发布，避免发出缺字或重复内容`);
        err.code = 'CAPTION_INCOMPLETE';
        throw err;
      }
    }
  },

  /**
   * 走到「发布前最后一步」：选受众 → NEXT ×3 → 「公开范围」里选公开 → 截图。
   *
   * 真机结构（2026-11-15 校准）：四步 = 详细信息 / 视频元素 / 检查 / 公开范围。
   * 详情页里 NEXT 在没选「是否面向儿童」之前是 disabled 的，所以先选受众再走。
   * 走到公开范围就停 —— 最后那个「发布」按钮由 post() 点，dry-run 就停在这里。
   */
  async prepare({ page, meta, sessionPath, log }) {
    // ① 受众：「No, it's not made for kids」
    const notForKids = await pickSelector(page, SEL.notForKids, { timeoutMs: 3000 });
    if (notForKids) {
      const checked = await notForKids.el.getAttribute('aria-checked').catch(() => '');
      if (checked !== 'true') {
        await clickSafe(page, notForKids.el, notForKids.sel, log);
        await humanPause(page, 600);
      }
      const nowChecked = await notForKids.el.getAttribute('aria-checked').catch(() => '');
      log(`    ✅ [youtube] 受众：不是面向儿童${nowChecked === 'true' ? '（已选中）' : '（点击后仍未选中，请人工确认）'}`);
    } else {
      log('    ⚠️ [youtube] 没找到受众单选 —— 可能这个账号已默认，继续');
    }

    /**
     * ② NEXT 一路点到「公开范围」。
     * 不写死点 3 次：每点一次都读 `#step-badge-N` 看当前在哪一步，最多点 4 次就停手
     * （疯狂点 NEXT 会把向导点过头）。
     */
    let stepIdx = -1;
    for (let i = 0; i < 5; i++) {
      const badge = await page.evaluate(() => {
        const badges = Array.from(document.querySelectorAll('#step-badge-0, #step-badge-1, #step-badge-2, #step-badge-3'));
        const active = badges.find((el) => /true/.test(el.getAttribute('aria-selected') || el.getAttribute('selected') || '')
          || el.classList.contains('selected'));
        if (!active) return -1;
        const m = (active.id || '').match(/#?step-badge-(\d+)/);
        return m ? Number(m[1]) : -1;
      }).catch(() => -1);
      if (Number.isFinite(badge) && badge >= 0) stepIdx = badge;
      if (stepIdx >= 3) break;

      const nx = await pickSelector(page, SEL.nextBtn, { timeoutMs: 2500 });
      if (!nx) { log(`    ⚠️ [youtube] 第 ${i + 1} 次找不到 NEXT（当前步骤 ${stepIdx}）`); break; }
      const disabled = await nx.el.getAttribute('aria-disabled').catch(() => '');
      if (disabled === 'true') { log(`    ⚠️ [youtube] NEXT 是禁用的（当前步骤 ${stepIdx}）—— 停在这里`); break; }
      await clickSafe(page, nx.el, nx.sel, log);
      await humanPause(page, 2200);
      log(`    ⏭️ [youtube] 第 ${i + 1} 次 NEXT（步骤 ${stepIdx} → …）`);
    }

    // ③ 可见性选「公开」
    const pub = await pickSelector(page, SEL.publicRadio, { timeoutMs: 4000 });
    if (!pub) {
      log('    ⚠️ [youtube] 没找到「公开」单选 —— 没走到公开范围那步，发布后可能仍是私享，请人工核对');
    } else {
      await clickSafe(page, pub.el, pub.sel, log);
      await humanPause(page, 600);
      const checked = await pub.el.getAttribute('aria-checked').catch(() => '');
      log(`    ✅ [youtube] 可见性：公开${checked === 'true' ? '（已选中）' : `（读回 aria-checked=${checked || '空'}）`}`);
    }

    // ④ 截图留证（演练就看这张：标题/描述/受众/可见性/「发布」按钮都在）
    if (sessionPath) {
      try {
        const shot = path.join(sessionPath, 'yt-before-publish.png');
        await page.screenshot({ path: shot });
        log(`    📸 [youtube] 发布前截图: ${shot}`);
      } catch (e) {
        log(`    ⚠️ [youtube] 截图失败: ${String(e.message || e).slice(0, 80)}`);
      }
    }
  },

  /**
   * 点最后一个「发布」按钮。
   * @returns 点击时的时间戳（`runPublishPipeline` 用它写"未确认"标记）
   */
  async post({ page, log }) {
    // 🛑 上传完成、还没点「发布」—— 唯一该看风控的时机。
    // 命中就抛 WindControlError（不 catch）：runPublishPipeline 记失败、不重试，交给人工。
    await assertNoRisk(page);
    const btn = await pickSelector(page, SEL.publishBtn, { timeoutMs: 8000 });
    if (!btn) throw new Error('[youtube] 找不到发布按钮 #done-button');
    /**
     * 先看按钮能不能点（2026-11-15 真发复盘补的护栏）：可见性没选好 / 检查项没走完时
     * `#done-button` 是 `aria-disabled=true`，点了不报错也不生效 —— 以前会白等 3 分钟
     * 再报"没确认公开"，把"根本没发"说成"发了没确认"。
     */
    const disabled = await btn.el.getAttribute('aria-disabled').catch(() => '');
    if (disabled === 'true') {
      throw new Error('[youtube] 发布按钮是禁用的（公开范围/检查项没走完）—— 本轮不发，避免留半成品');
    }
    log('    🖱️ [youtube] 点「发布」...');
    const clickedAt = new Date().toISOString();
    const clickedOk = await clickSafe(page, btn.el, btn.sel, log);
    if (!clickedOk) {
      // 2026-12-17 复审：原来丢掉返回值，点没点上都被当成「已点击未确认」→ 内容被永久 skip
      throw new Error('[youtube] 点「发布」没点上（元素点击与坐标点击都没成功）—— 本轮未发布');
    }

    // 点完 20 秒内应该出现发布弹窗（正在处理视频 / 分享链接），没有就先喊一声（verify 还会继续等）
    for (let i = 0; i < 10; i++) {
      await humanPause(page, 2000);
      const appeared = await page.evaluate(() => {
        const t = (document.body.innerText || '').replace(/\s+/g, ' ');
        return /正在处理视频|视频已发布|Video published|上传完毕/.test(t)
          || !!document.querySelector('ytcp-video-share-dialog #share-url');
      }).catch(() => false);
      if (appeared) return clickedAt;
    }
    log('    ⚠️ [youtube] 点了发布但 20 秒内没看到发布弹窗（继续由 verify 判定）');
    return clickedAt;
  },

  /**
   * 确认是否真的公开了。
   *
   * ⚠️ 2026-11-15 真发复盘：第一次真发**成功**了（频道 /videos 和 /shorts 都能看到，
   * https://www.youtube.com/shorts/lpOw7tfCBTc），但这里只认「视频已发布」这句话，
   * 而 2026 版 Studio 给的是「**正在处理视频**」弹窗（标题 + 「上传完毕 … 即将开始处理」+
   * 「公开范围：公开」），向导本体则停在「公开范围」步、发布按钮变灰 —— 正文里
   * 一个字都没有「视频已发布」→ 3 分钟后判"未确认"，标记写成 confirmed:false。
   * 后果不是"没发出去"，是**历史页/定时报告说失败**，且这条内容被当 unconfirmed 永久挡住。
   *
   * 现在的判据（按证据强度）：
   *   ① 分享弹窗里直接有链接（`ytcp-video-share-dialog` / `#share-url`）→ 公开；
   *   ② 弹窗文案 = 正在处理视频 + 公开范围：公开 → 已发布（SD 转码中，YouTube 的处理顺序，
   *      页面上明说了"处理完毕后才会在 YouTube 上线（公开范围：公开）"）；
   *   ③ 只看到「正在上传 xx%」→ 还没完，继续等。
   * 确认后关掉弹窗，并去**公开频道页**取视频链接（取不到不影响 confirmed 结论）。
   */
  async verify({ page, meta = {}, log }) {
    log('    🔍 [youtube] 等发布成功证据（分享链接 / 正在处理视频 / 视频已发布）...');
    const title = String(meta.title || '').trim();
    const deadline = Date.now() + 3 * 60_000;
    let sawUploading = false;
    let waited = 0;

    while (Date.now() < deadline) {
      await humanPause(page, 3000);
      waited += 3;
      const snap = await page.evaluate(() => {
        const text = (document.body.innerText || '').replace(/\s+/g, ' ');
        /**
         * 分享链接在两种 UI 里的落点不同：
         *   · 「视频发布时间」弹窗：一个输入框（id=share-url 或社交建议输入框）里是完整 URL
         *   · 老版：`#share-url` 里就是短链
         * 所以既按选择器找，也从正文里正则兜一次。
         */
        const inputs = Array.from(document.querySelectorAll('#share-url, input[type="text"], textarea, ytcp-social-suggestion-input input'));
        const fromInput = inputs.map((el) => el.value || el.textContent || '').find((v) => /youtu\.be\/|youtube\.com\/(shorts|watch)/.test(String(v))) || '';
        const fromText = (text.match(/https:\/\/(?:www\.)?(?:youtu\.be\/[\w-]+|youtube\.com\/(?:shorts\/[\w-]+|watch\?v=[\w-]+))/i) || [''])[0];
        const dlg = Array.from(document.querySelectorAll('tp-yt-paper-dialog, ytcp-uploads-dialog, ytcp-video-share-dialog, ytcp-dialog'))
          .map((el) => String(el.innerText || '').replace(/\s+/g, ' ').trim())
          .filter((t) => t.length > 20);
        return { text, dialogs: dlg.slice(-4), shareUrl: String(fromInput || fromText || '') };
      }).catch(() => ({}));

      // 最强的证据：分享链接已经出来了（有链接就是发出去并被 YouTube 接受了）
      if (snap?.shareUrl) {
        const url = normalizeVideoUrl(snap.shareUrl);
        log(`    ✅ [youtube] 已发布（分享链接就绪，约 ${waited} 秒）: ${url}`);
        await closeProcessingDialog(page, log);
        return { state: 'public', url };
      }

      const blob = `${snap?.text || ''} ${(snap?.dialogs || []).join(' ')}`;
      const verdict = classifyPublishOutcome(blob);
      if (verdict === 'public' || verdict === 'processing') {
        log(`    ✅ [youtube] ${verdict === 'processing' ? '已发布（SD 转码中，公开范围=公开）' : '已发布'}（约 ${waited} 秒）`);
        // 关掉弹窗，别把向导挂在那一屏（后面还可能要点内容页/取链接）
        await closeProcessingDialog(page, log);
        let url = String(snap?.shareUrl || '');
        if (!url) url = await findPublicVideoUrl(page, title, log).catch(() => '');
        return { state: 'public', url, note: verdict === 'processing' ? 'processing' : '' };
      }
      if (verdict === 'uploading') {
        sawUploading = true;
        if (waited % 15 === 0) log(`    ⏳ [youtube] 还在上传/处理（${waited} 秒）...`);
        continue;
      }
      if (waited % 30 === 0) log(`    ⏳ [youtube] 页面还没有发布结果（${waited} 秒）...`);
    }
    log(`    ⚠️ [youtube] 3 分钟没看到发布成功的证据${sawUploading ? '（一直在上传）' : ''} —— 按未确认处理`);
    return { state: 'unknown', url: '' };
  },

  /** 关环境（finally 里一定调） */
  async close({ envId, log }) {
    try {
      await closeFoxPage(envId, process.env.FOXPROFILE_API || '');
    } catch (e) {
      log(`    ⚠️ [youtube] 关闭环境失败: ${String(e.message || e).slice(0, 60)}`);
    }
  },
});
