/**
 * 发布器适配器接口 —— 多平台矩阵的抽象层（2026-11-15 起）
 *
 * ─────────────────────────────────────────────────────────────
 * 为什么需要这个文件
 * ─────────────────────────────────────────────────────────────
 * 现在 `tiktok.js`（1380 行）和 `instagram.js`（850 行）是**两份完全独立的实现**。
 * 加第三个平台等于再写一份 800-1400 行，而且会因为"没人要求必须实现哪些步骤"
 * 而缺能力（Ins 就没有 TikTok 的 page-sense 眼睛、预算控制、确认公开那一套）。
 *
 * 这个文件做三件事：
 *   ① 定义 `PublishAdapter` 接口 —— 每个平台**必须**实现哪几步
 *   ② 提供 `runPublishPipeline()` —— 与平台无关的公共流程（预算/重试/标记/清理）
 *   ③ 提供 `assertAdapter()` —— 新平台接进来时当场报"你少实现了什么"
 *
 * ─────────────────────────────────────────────────────────────
 * 怎么加一个新平台（以 Pinterest 为例）
 * ─────────────────────────────────────────────────────────────
 * ```js
 * // src/publisher/pinterest.js
 * import { defineAdapter } from './base.js';
 *
 * export const pinterestAdapter = defineAdapter({
 *   platform: 'pinterest',
 *
 *   // ① 打开这个平台的环境（必须 visible —— 见下面"窗口模式的硬约束"）
 *   async open({ envId, log }) { ... return { page } },
 *
 *   // ② 把视频/图片传上去（返回平台侧的文件 id 或 null）
 *   async upload({ page, files, log }) { ... },
 *
 *   // ③ 填标题/描述/标签
 *   async fillMeta({ page, meta, log }) { ... },
 *
 *   // ③.5（可选，但 YouTube 这种"分步向导"平台一定要写）走到发布前最后一步：
 *   //      选受众 → NEXT… → 选定可见性，只留最后一个发布按钮
 *   async prepare({ page, meta, sessionPath, log }) { ... },
 *
 *   // ④ 点发布（返回点击前的时间戳，用于写 `.published`）
 *   async post({ page, log }) { ... },
 *
 *   // ⑤ 确认是否真的公开了（返回 'public' | 'private' | 'unknown'）
 *   async verify({ page, meta, log }) { ... },
 *
 *   // ⑥ 关环境（finally 里一定会调）
 *   async close({ envId, log }) { ... },
 * });
 *
 * // src/publisher/index.js 里注册一下（见 ADAPTERS 注释）
 * ```
 *
 * ─────────────────────────────────────────────────────────────
 * ⚠️ 窗口模式的硬约束（2026-11-15 真机血泪，别踩第二次）
 * ─────────────────────────────────────────────────────────────
 * | 场景 | 窗口 | 为什么 |
 * |---|---|---|
 * | **发布**（上传/点击/确认） | **`visible`** | park/minimize 时元素不可交互：Post 点不中，或点中了但 2.5 分钟不跳转，TikTok 根本没接收 |
 * | **TikTok 养号** | `minimize` | park 下播放器不起播、翻页每次磨 2 分半 |
 * | **Ins 养号 / 采集** | `park`（停屏幕外） | 纯读页面 + 需要渲染，park 实测正常 |
 * | **登录 / 扫码** | `visible` | 人要看 |
 * | 后台模式开关**关** | 一律不动 | — |
 *
 * 结论：**新平台的发布器一律 `visible`**，除非你在真机上证明 park 也能跑通全流程。
 */

import path from 'node:path';
import fs from 'fs-extra';
import { markerFileFor } from '../publish-marker.js';
import { appendLedger, dataDirOfSession } from '../publish-history.js';
import { writeJsonAtomicSync } from '../fs-atomic.js';
import { captionFailToday, bumpCaptionFail, captionGiveUpMessage, CAPTION_FAIL_GIVEUP } from './caption-attempts.js';

/** 适配器**必须**实现的方法。少一个就 `assertAdapter` 报错。 */
export const REQUIRED_METHODS = ['open', 'upload', 'fillMeta', 'post', 'verify', 'close'];

/** 可选方法：实现了就走，没实现就跳过（不报错）。 */
export const OPTIONAL_METHODS = [
  /**
   * 发布前最后一步：把「点发布」之外的一切都做完（选受众 / 走完向导 / 选定可见性）。
   *
   * 为什么要单独一步（2026-11-15 YouTube 校准）：YouTube 的发布是一条四步向导
   * （详细信息 → 视频元素 → 检查 → 公开范围），真正"不可逆"的只有最后那个 **发布** 按钮。
   * 如果 dry-run 在 fillMeta 之后就停，演练等于只验证了"标题能填"，向导能不能走通
   * 完全不知道 —— 那正是真发布最容易卡住的地方。拆出 prepare 之后：
   *   · `--dry-run` = 一路走到公开范围、按好可见性，**只差最后一下**（截图可验）
   *   · 真发布 = prepare + 点发布，两边走的是同一段代码，演练才有意义
   */
  'prepare',
  'sense',      // 页面眼睛（page-sense）：实现后可以用 startSensing 的截图能力
  'dialogs',    // 平台特有的弹窗策略（默认走公共 dialogs.js）
  'precheck',   // 上传前的额外检查（比如是否有草稿需要放弃）
];

/**
 * 定义一个适配器（只是给编译器/人看的包装，运行时做基本校验）。
 * @param {object} adapter
 */
export function defineAdapter(adapter) {
  if (!adapter || typeof adapter !== 'object') throw new TypeError('defineAdapter: 需要一个对象');
  if (!adapter.platform) throw new TypeError('defineAdapter: 缺少 platform 字段');
  return adapter;
}

/**
 * 检查适配器是否实现了必需方法。**在新平台第一次跑之前调一次**，
 * 比等到"跑了 3 分钟才发现没实现 verify"要好得多。
 *
 * @returns {{ ok: boolean, missing: string[], extra: string[] }}
 */
export function assertAdapter(adapter, platform = '') {
  const name = platform || adapter?.platform || '?';
  const missing = REQUIRED_METHODS.filter((m) => typeof adapter?.[m] !== 'function');
  const extra = Object.keys(adapter || {}).filter(
    (k) => typeof adapter[k] === 'function' && !REQUIRED_METHODS.includes(k) && !OPTIONAL_METHODS.includes(k),
  );
  if (missing.length) {
    throw new Error(
      `平台「${name}」的发布器缺少必需方法: ${missing.join(', ')}\n`
      + `  必需: ${REQUIRED_METHODS.join(' / ')}\n`
      + `  可选: ${OPTIONAL_METHODS.join(' / ')}`,
    );
  }
  return { ok: true, missing, extra };
}

/**
 * 写发布标记。**文件名必须按平台区分**（`.published` / `.published-instagram.json`）。
 *
 * 这个函数存在的意义：2026-11-15 一天之内抓到 3 处硬编码 `'.published'` 的地方
 * （`publisher/index.js` 两处、`electron/main.js` 两处、`publish-history.js` 一处），
 * 每一处都导致"Ins 发布了但系统说没发"。**以后再写标记，只能走这里。**
 *
 * @param {object} opts
 * @param {string} opts.sessionPath  会话目录
 * @param {string} opts.platform     平台 key
 * @param {string} [opts.url]        发布后的链接
 * @param {boolean} [opts.confirmed] 是否**已确认公开**（点过按钮但没确认必须是 false）
 * @param {string} [opts.env]        环境名
 * @param {string} [opts.title]      标题
 * @param {string} [opts.note]       备注（如 post-clicked-unconfirmed）
 */
export function writePublishMarker({ sessionPath, platform, url = '', confirmed = false, env = '', title = '', note = '' }) {
  const file = path.join(sessionPath, markerFileFor(platform));
  const realConfirmed = confirmed === true;
  const payload = {
    publishedAt: new Date().toISOString(),
    platform,
    url,
    env,
    session: path.basename(sessionPath),
    title,
    confirmed: realConfirmed,
    ...(realConfirmed ? { confirmedAt: new Date().toISOString(), note: 'confirmed-public' } : {}),
    ...(note ? { note } : {}),
  };
  writeJsonAtomicSync(file, payload, 2);
  // 账本也写一条（平台字段必填，否则 Ins 的记录在账本里是 null —— 2026-11-13 踩过）
  // ⚠️ 第一个参数是**数据目录**，不是 entry（2026-11-29 修：原来漏了它，appendLedger 被调成
  // `appendLedger(entry)` → `path.join(对象, …)` 抛错 → 被下面的 catch 吞掉 → **账本一条都没落**，
  // 表现为「YouTube 发了但历史页/账号页查不到」，而且日志里一个字都不报）。
  try {
    appendLedger(dataDirOfSession(sessionPath), {
      at: payload.publishedAt,
      platform,
      env,
      session: payload.session,
      title,
      url,
      confirmed: realConfirmed,
    });
  } catch { /* 账本写失败不影响发布本身 */ }
  return file;
}

/**
 * 读发布标记（按平台）。
 * @returns {{ file: string, data: object } | null}
 */
export function readPublishMarker(sessionPath, platform) {
  const file = path.join(sessionPath, markerFileFor(platform));
  if (!fs.existsSync(file)) return null;
  try {
    return { file, data: fs.readJsonSync(file) };
  } catch {
    return { file, data: {} };
  }
}

/**
 * 与平台无关的发布流程骨架。
 *
 * **每个平台只需要实现 6 个方法**，剩下的（预算、dry-run 检查点、标记、确认语义、
 * 账本、清理）都在这里统一。三个平台接进来之后，行为才是一致的。
 *
 * @param {object} opts
 * @param {object} opts.adapter            defineAdapter 出来的对象
 * @param {string} opts.sessionPath        会话目录
 * @param {object} opts.files              { videoFile?, imageFiles? }
 * @param {object} opts.meta               { title, titleEn, tags, description }
 * @param {string} opts.envId              环境名
 * @param {number} [opts.budgetMs]         本条预算
 * @param {boolean} [opts.dryRun]          演练：走到 post 之前停下，不点、不写标记
 * @param {(msg:string)=>void} [opts.log]  日志函数
 *
 * @returns {Promise<{ok:boolean, confirmed:boolean, url:string, reason:string}>}
 */
export async function runPublishPipeline(opts) {
  const {
    adapter, sessionPath, files = {}, meta = {}, envId,
    budgetMs = 15 * 60_000, dryRun = false, log = console.log,
  } = opts || {};

  const platform = adapter?.platform || '?';
  assertAdapter(adapter, platform);

  /**
   * 「文案连续填不准」刹车（2026-12-17 复审 P0-2）。
   *
   * 无人值守路径（scheduler → `src/publisher/index.js`）不经 `publish-one.js`，
   * 刹车只装在那边的话，这条路照样每轮重开环境 + 重传一遍整段视频。
   * 所以最外层这里再拦一次：当天已到上限就**连环境都不打开**。
   */
  if (!dryRun) {
    // 按平台算（2026-12-17 复审 P2）：同一会话多平台共用计数文件，别让一个平台停掉另一个
    const already = captionFailToday(sessionPath, { platform });
    if (already >= CAPTION_FAIL_GIVEUP) {
      const reason = captionGiveUpMessage(already);
      log(`  ⏹️ [${platform}] ${reason}`);
      return { ok: false, confirmed: false, url: '', reason, clicked: false, code: 'CAPTION_INCOMPLETE' };
    }
  }

  const startedAt = Date.now();
  const left = () => budgetMs - (Date.now() - startedAt);
  const checkBudget = (where) => {
    if (left() <= 0) {
      const e = new Error(`发布预算用完（在「${where}」这一步）—— 按未确认处理，不重试`);
      e.budgetExceeded = true;
      throw e;
    }
  };

  let page = null;
  let clickedAt = '';
  try {
    log(`  🌐 [${platform}] 打开环境 ${envId}...`);
    const opened = await adapter.open({ envId, log, budgetLeftMs: left() });
    page = opened?.page || null;
    if (!page) throw new Error(`[${platform}] open() 没有返回 page`);

    checkBudget('上传');
    log(`  ⬆️ [${platform}] 上传...`);
    const uploaded = await adapter.upload({ page, files, log, budgetLeftMs: left() });
    if (uploaded === false) throw new Error(`[${platform}] 上传失败`);

    checkBudget('填元信息');
    log(`  ✍️ [${platform}] 填标题/描述...`);
    await adapter.fillMeta({ page, meta, log, budgetLeftMs: left() });

    /**
     * 发布前的"倒数第二步"：适配器自己把向导走完（选受众 / NEXT / 选定可见性），
     * 只留下最后一个发布按钮。没实现 prepare 的平台跳过（TikTok/Ins 的老实现不动）。
     */
    if (typeof adapter.prepare === 'function') {
      checkBudget('准备发布页');
      log(`  🧭 [${platform}] 走到「发布前最后一步」...`);
      await adapter.prepare({ page, meta, sessionPath, log, budgetLeftMs: left() });
    }

    /**
     * 🧪 演练检查点 —— **必须在点发布之前**。
     * 2026-11-15 的教训：`--dry-run` 的检查写在发布动作之后，而且参数只传给了 Ins，
     * TikTok 分支一路真发，误发了 2 条。演练的安全网不能只覆盖一半平台。
     */
    if (dryRun) {
      log(`  🧪 [${platform}] --dry-run：已走到「发布前最后一步」（可见性等都选好了），只差最后一下，不点、不写标记`);
      return { ok: true, confirmed: false, url: '', reason: 'dry-run' };
    }

    checkBudget('点发布');
    log(`  🖱️ [${platform}] 点发布...`);
    clickedAt = await adapter.post({ page, log, budgetLeftMs: left() });

    // 🔴 点完立刻写"未确认"标记：万一后面确认阶段进程被杀，内容不会被重发
    writePublishMarker({
      sessionPath, platform, env: envId, title: meta.title || '',
      confirmed: false, note: 'post-clicked-unconfirmed',
    });

    checkBudget('确认公开');
    log(`  🔍 [${platform}] 确认是否已公开...`);
    const verdict = await adapter.verify({ page, meta, log, budgetLeftMs: left() });
    const url = (typeof verdict === 'object' ? verdict?.url : '') || '';

    if (verdict === 'public' || verdict?.state === 'public') {
      writePublishMarker({
        sessionPath, platform, env: envId, title: meta.title || '', url, confirmed: true,
      });
      log(`  ✅ [${platform}] 已确认公开${url ? `: ${url}` : ''}`);
      return { ok: true, confirmed: true, url, reason: '' };
    }

    log(`  ⚠️ [${platform}] 点了按钮但没能确认公开 —— 不重试、不重发，请人工核对`);
    // `clicked: true` 是"到底点没点过发布按钮"的权威判据（2026-11-29 补）：
    // 调用方靠它区分「点了没确认」（不能重发，会重复）和「压根没点到」（必须算失败，可重试）。
    // 以前只在 catch 分支给 clicked，这条"走完了但没公开"的路没有 → 调用方只能一律当未确认。
    return { ok: false, confirmed: false, url, reason: '已点击发布按钮但无法确认公开', clicked: true };
  } catch (e) {
    const reason = String(e?.message || e);
    if (e?.budgetExceeded) log(`  ⏱️ [${platform}] ${reason}`);
    else log(`  ❌ [${platform}] 发布失败: ${reason}`);
    // 文案填不准记一次（演练不记：演练填不进去不该占用当天的真实机会）
    if (e?.code === 'CAPTION_INCOMPLETE' && !dryRun) {
      const n = bumpCaptionFail(sessionPath, e, { platform });
      log(`  ⚠️ [${platform}] 文案没填准（今天第 ${n} 次，连续 ${CAPTION_FAIL_GIVEUP} 次后本条当天停发）`);
    }
    // 点过按钮就保持"未确认"，绝不因为异常改成"已确认"
    // `code` 原样透出（2026-12-17 复审 P0）：调用方要靠 CAPTION_INCOMPLETE 这类确定性失败
    // 认出「重试也填不进去」，否则每条内容每轮都重开环境、重传一遍整段视频，永不收敛。
    return { ok: false, confirmed: false, url: '', reason, clicked: !!clickedAt, code: String(e?.code || '') };
  } finally {
    /**
     * 收尾顺手采集一次（2026-12-10 晚，老板：「发布视频…都会完成采集动作吗」）。
     *
     * 放在 `adapter.close()` **之前**：这时候窗口还在、登录态刚用过，
     * 单号只多花 3~6 秒；事后再补要重开一次环境，30~60 秒/号。
     *
     * 跑 dry-run 时**不采**：演练的语义就是不产生任何副作用，写库也算副作用。
     * 采集本身永远不抛（`collectFromOpenPage` 内部全 catch），所以不会盖住发布结果。
     */
    if (!dryRun && page) {
      try {
        const { collectAndLog } = await import('../collector/quick.js');
        await collectAndLog(page, (m) => log(m), { env: envId });
      } catch (e) {
        log(`  ⚠️ [${platform}] 发布后顺手采数跳过（不影响发布结果）：${String(e?.message || e).slice(0, 120)}`);
      }
    }
    try {
      await adapter.close({ envId, log, page });
    } catch (e) {
      log(`  ⚠️ [${platform}] 关闭环境失败（不影响发布结果）: ${e?.message || e}`);
    }
  }
}

/**
 * 已注册的适配器（新平台在这里加一行）。
 *
 * 现状：
 *   · `tiktok`    —— 老实现（`tiktok.js`），**尚未迁移到适配器接口**
 *   · `instagram` —— 老实现（`instagram.js`），**尚未迁移**
 *
 * 迁移策略（按风险从低到高）：
 *   1. 新平台一律用 `runPublishPipeline` + 适配器
 *   2. 老的先用 `writePublishMarker` / `readPublishMarker` 统一标记（已做）
 *   3. 等 TikTok/Ins 的公共部分被验证稳定后，再逐个搬进适配器
 *      —— **不要为了"架构好看"一次性重写 2200 行发布代码**
 */
export const ADAPTERS = Object.create(null);

/** 注册适配器（新平台在模块加载时调一次） */
export function registerAdapter(adapter) {
  assertAdapter(adapter);
  ADAPTERS[adapter.platform] = adapter;
  return adapter;
}

/** 按平台取适配器；没有就返回 null（调用方应回退到老的 if/else 实现） */
export function getAdapter(platform) {
  return ADAPTERS[String(platform || '').toLowerCase()] || null;
}
