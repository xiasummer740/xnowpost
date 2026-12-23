/**
 * 扫 output/<日期>/<会话>/，判断哪些内容**可以发布** —— 全项目唯一实现。
 *
 * 为什么必须有这一份（2026-10-19 全盘审查 P0-1/P0-6）：
 *   同一件事原来有三份实现，规则各不相同：
 *     ① `electron/main.js` 的手动发布（有 FAILED 拦截、默认限 3 条、未确认不打成功）
 *     ② `electron/main.js` 的待发布列表（不看 FAILED、不限日期、能列出 6 月的老会话）
 *     ③ `src/publisher/index.js` 的调度器发布（**没有 FAILED 拦截、`--all` 全发、
 *        不认 confirmed、所有条目打到 accounts[0]**）
 *   实测积压 57 个未发布会话（14 个带 FAILED，最老 2026-06-18），
 *   而无人值守走的正是规则最松的那一份 —— 一次 `--all` 就能把两个月前的老内容发出去。
 *
 * 现在的口径（默认值就是安全值）：
 *   - **只认当天**（`onlyToday: true`）。老会话要显式 `includeOld: true` 才进候选。
 *   - **跳过 FAILED**，除非 FAILED.stage 是"发布相关"（那种视频本身没问题，该重试）。
 *   - **跳过 `.published`**（哪怕 `confirmed:false` —— 重传会产生重复作品）。
 *   - 默认每轮最多 `DEFAULT_MAX_PER_RUN` 条。
 */

import fs from 'node:fs';
import path from 'node:path';
// 平台隔离的发布标记（tiktok → .published，其它 → .published-<platform>.json）
import { markerFileFor } from './publish-marker.js';
// 文案连续失败计数（发布器写的刹车文件，扫描侧也要认，否则界面一直显示「待发布」）
import { CAPTION_FAIL_FILE, CAPTION_FAIL_GIVEUP, localDay, countFromMarker } from './publisher/caption-attempts.js';

/**
 * 这条内容的文案刹车是否已经踩到底；返回次数（正整数）或 0。
 *
 * 三条口径全部来自 2026-12-17 复审 review-113113 P2：
 *   · **按平台隔离**：`.caption-fail.json` 在会话目录里，但一个会话多平台共用；
 *     各平台文案上限不同（TikTok 254/268、Ins 246/254、YouTube 标题 46/60），
 *     TikTok 填不准不代表 YouTube 填不进去。payload 无 `platform`（老数据）= 不知道来源 → 保守全停。
 *   · **按当天算**：`today` 漏传时按本地当天兜底 —— 否则昨天的计数会永久拦住这条内容。
 *   · **只认正整数**：`'3'` 认，`3.5` 向下取整，`'abc'`/`null`/`-1`/`0` 一律不算满（别在详情里写「3.5 次」）。
 */
export function captionFailHit(captionFail, { today = '', platform = '' } = {}) {
  if (!captionFail || captionFail.__broken) return 0;
  // 口径全在 `countFromMarker` 一处实现（当天 / 按平台 / 只认正整数），这里只判阈值
  const n = countFromMarker(captionFail, { today: today || localDay(), platform });
  return n >= CAPTION_FAIL_GIVEUP ? n : 0;
}

/** 默认每轮最多发几条（积压时一次全推容易被判定为批量营销） */
export const DEFAULT_MAX_PER_RUN = 3;

/**
 * 都算「点过按钮没确认」的 note 取值 —— 与 `publish-marker.js:63` 同一份口径。
 *
 * TikTok 写 `post-clicked-unconfirmed`，Instagram 写 `share-clicked-unconfirmed`；
 * 只认前者会让 Ins 的未确认作品永远进不了 #26 的整号暂停（2026-12-21 复审 P1）。
 */
export const UNCONFIRMED_NOTES = new Set(['post-clicked-unconfirmed', 'share-clicked-unconfirmed']);

/** 取标记文件的 mtime（毫秒）；读不到返回 0。给「publishedAt 解析失败」的兜底用 */
function mtimeOf(sessionPath, fileName) {
  try {
    return fs.statSync(path.join(sessionPath, fileName)).mtimeMs;
  } catch (_) {
    return 0;
  }
}

/** 日期目录名必须是 YYYY-MM-DD */
export function isDateDirName(name) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(name || ''));
}

/** 会话目录名 → "HH:MM"；认不出就是空串（**不要**返回 "undefined:undefined"） */
export function sessionTime(name) {
  const m = String(name || '').match(/(\d{2})(\d{2})(?:-\d+)?$/);
  if (!m) return '';
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!(h >= 0 && h < 24) || !(min >= 0 && min < 60)) return '';
  return `${m[1]}:${m[2]}`;
}

/** 读会话目录里的标记文件（不存在/坏掉 → null） */
export function readMarker(sessionPath, fileName) {
  const p = path.join(sessionPath, fileName);
  try {
    if (!fs.existsSync(p)) return null;
    const raw = fs.readFileSync(p, 'utf-8');
    if (!raw.trim()) return {};
    return JSON.parse(raw);
  } catch (_) {
    // 坏标记按"存在但内容不明"处理，调用方会保守地跳过
    return { __broken: true };
  }
}

/**
 * 单个会话的处置判定（纯函数：只吃文件名列表 + 两个标记对象）。
 * @returns {{action:'publish'|'retry'|'skip', reason:string, detail?:string}}
 */
export function classifySession({ files = [], published = null, failed = null, pendingConfirm = null, captionFail = null, today = '', platform = '' } = {}) {
  const hasVideo = files.some((f) => String(f).toLowerCase().endsWith('.mp4'));
  const hasImages = files.some((f) => /\.(png|jpg|jpeg)$/i.test(f) && f !== '封面.png');
  const hasTxt = files.includes('文案.txt');

  if (!hasTxt) return { action: 'skip', reason: 'no-txt', detail: '没有 文案.txt' };
  if (!hasVideo && !hasImages) return { action: 'skip', reason: 'no-content', detail: '没有 mp4/图片' };

  if (published) {
    if (published.__broken) return { action: 'skip', reason: 'published', detail: '已发布（.published 内容损坏，按已发布处理）' };
    if (published.confirmed === false || published.note === 'post-clicked-unconfirmed') {
      return { action: 'skip', reason: 'unconfirmed', detail: '已点过发布按钮但结果未确认（不重复上传，请人工核对）' };
    }
    return { action: 'skip', reason: 'published', detail: '已发布' };
  }

  /**
   * D12（2026-12-08）：「已发出但未确认」是**独立状态**，既不是失败也不是成功。
   *
   * 走到这里说明 `.published` 没了（有它的话上面已经 return），只剩 `PENDING_CONFIRM.json` ——
   * 发布器确实点过 Post（否则不会写这个文件），但"已公开"没证明。
   * 处置和 `failed-published` 一致：**绝不重发**，等人工核对。
   */
  if (pendingConfirm) {
    if (pendingConfirm.__broken) {
      return { action: 'skip', reason: 'pending-confirm', detail: '待确认标记损坏（按"已发出"处理，别重发）' };
    }
    return { action: 'skip', reason: 'pending-confirm', detail: '已发出但未确认 —— 去平台后台核对，别重发' };
  }

  /**
   * 2026-12-17 复审（P1）：这个判定必须**排在 `if (failed)` 之前**。
   * 引擎自动发布失败时 `src/index.js` 会写 `FAILED{stage:'自动发布'}`，而 `failed` 分支会给出
   * `retry-publish` → 会话又回到「待发布」、每轮再试一次，文案填不准反而被当成「可以重试」。
   * 唯一例外：`FAILED.published === true`（点过 Post 没确认）—— 那已经发出去了，不许提「停发」。
   */
  const postedAlready = !!(failed && !failed.__broken && failed.published === true);
  const cfCount = postedAlready ? 0 : captionFailHit(captionFail, { today, platform });
  if (cfCount) {
    return { action: 'skip', reason: 'caption-fail', detail: `文案今天已连续 ${cfCount} 次填不准，已停发待人工（改短文案后重跑，或手动发）` };
  }

  if (failed) {
    if (failed.__broken) return { action: 'skip', reason: 'failed-broken', detail: 'FAILED 标记损坏，按失败处理（先重跑生成）' };
    if (failed.published === true) return { action: 'skip', reason: 'failed-published', detail: '已发出但未确认（FAILED 里 published=true）—— 去平台后台核对，别重发' };
    const stage = String(failed.stage || '');
    // 视频合成阶段失败 → mp4 可能是半成品，不许发
    if (stage.includes('视频') || stage.includes('合成')) {
      return { action: 'skip', reason: 'failed-synthesize', detail: `合成失败(${stage || '未知'})，mp4 不可信，请先重跑生成` };
    }
    // 只有发布相关阶段失败 → 视频本身是好的，该重试
    return { action: 'retry', reason: 'retry-publish', detail: `上次失败于「${stage || '未知'}」，重试发布` };
  }

  return { action: 'publish', reason: 'ok' };
}

/** 把 output 下的会话摊平（顺序：日期新→旧、会话新→旧） */
export function walkSessions(outputDir, { dateDirs = null } = {}) {
  const out = [];
  let dirs = dateDirs;
  if (!dirs) {
    try {
      dirs = fs.readdirSync(outputDir).filter(isDateDirName);
    } catch (_) {
      return out;
    }
  }
  for (const dd of [...dirs].sort().reverse()) {
    const dp = path.join(outputDir, dd);
    let names = [];
    try {
      names = fs.readdirSync(dp);
    } catch (_) {
      continue;
    }
    const sessions = names
      .filter((n) => {
        try {
          return fs.statSync(path.join(dp, n)).isDirectory();
        } catch (_) {
          return false;
        }
      })
      .sort()
      .reverse();
    for (const s of sessions) {
      const sp = path.join(dp, s);
      let files = [];
      try {
        files = fs.readdirSync(sp);
      } catch (_) {
        continue;
      }
      out.push({ date: dd, session: s, path: sp, files });
    }
  }
  return out;
}

/**
 * 扫描待发布内容。
 * @param {object} opts
 * @param {string} opts.outputDir
 * @param {string} opts.today           本地日期 YYYY-MM-DD
 * @param {boolean} [opts.onlyToday=true] 只认当天（安全默认）
 * @param {number} [opts.maxCount=0]    0 = 不限（调用方自己再截断）
 * @param {boolean} [opts.includeFailedRetry=true] FAILED 但属于发布阶段失败的要不要重试
 * @returns {{items:Array, skipped:Array, pending:Array}}
 */
export function scanUnpublished(opts = {}) {
  const { outputDir, today, onlyToday = true, maxCount = 0, includeFailedRetry = true } = opts;
  /**
   * 本轮的号（`TK54` 这种环境名）。发布器按号逐个调度时它是已知的，必须传进来 ——
   * **未发布的会话目录里没有 env**，只靠标记反推拦不住「同号下一条」
   * （2026-12-21 复审 P0：原判据 `published.env` 对目标场景恒为假，规则等于没生效）。
   * 不传 = 老行为（只按会话自己的标记判）。
   */
  const wantEnv = String(opts.env || '').trim().toUpperCase();
  /**
   * 平台（2026-11-13 用户口径「每个不同的平台是要分开的，不要混在一起」）。
   * 传了 platform 就只看**这个平台自己的**发布标记：
   *   tiktok → `.published`；其它平台 → `.published-<platform>.json`
   * 不传 = 老行为（只看 `.published`），所有现有调用方不受影响。
   *
   * 为什么必须这样：旧实现只有一个 `.published`，TikTok 发过的会话在 Ins 眼里也是"已发布"
   * → Ins 一条都发不出去（本轮真实踩到）。
   */
  const platform = String(opts.platform || '').trim().toLowerCase();
  const markerFile = markerFileFor(platform);
  const items = [];
  const skipped = [];
  const pending = [];

  /**
   * #26（2026-12-21 实测踩到）：同一个号只要有一条 `post-clicked-unconfirmed`，
   * **整个号**就该暂停到人工核对。
   *
   * 为什么：单条 session 已经会 skip（classifySession 的 unconfirmed 分支），但发布器紧接着
   * 会挑同一个号的**下一条 session** 继续发 —— TK54/TK56 就是这么在 1 小时里各出了两条，
   * 对客户来说长得就像重复投稿。
   *
   * 只在 marker 里记着 env 时才生效：老标记没有 env 字段，维持原行为，不会误伤历史数据。
   */
  const blockedEnvs = new Set();
  /**
   * 只看**今天**：客户抱怨的是「一个号一小时出两条」，跨天不管。
   *
   * 为什么不能放宽到 7 天：实测历史上有 55 条这种标记、覆盖十几个号，7 天窗口会把
   * 它们全拉黑，`scanUnpublished` 直接一条待发都不剩（实测 items 0 / env-unconfirmed 135）。
   * 只拦当天：昨天以前的「未确认」人工核对早就该做完，继续拦等于让号永久发不出、也没法自愈。
   */
  const dayKey = (ms) => {
    const d = new Date(ms);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  // 窗口用调用方传进来的 `today`（补跑历史日期时才和扫描范围同口径）；
  // 没传才退回真实当天 —— 原来无条件用 `Date.now()`，同一份数据两次跑会给出不同结论（复审 P1）
  const todayKey = isDateDirName(today) ? today : dayKey(Date.now());
  for (const row of walkSessions(outputDir)) {
    const m = readMarker(row.path, markerFile);
    // note 口径与 publish-marker.js 对齐（含 Ins 的 share-clicked-unconfirmed），
    // 只认 post- 前缀会让 Ins 的未确认作品永远进不了整号暂停（复审 P1）
    const note = String((m && !m.__broken && m.note) || '').trim().toLowerCase();
    if (!UNCONFIRMED_NOTES.has(note)) continue;
    const rawEnv = String(m.env || '').trim().toUpperCase();
    if (!rawEnv) continue; // 没有 env 的老标记：维持原行为，不误伤历史数据
    const at = Date.parse(m.publishedAt || '');
    // 时间坏掉不能永久锁号：退回标记文件 mtime；mtime 也读不到就不拦（坏数据不该把号锁死，复审 P1）
    const seen = Number.isFinite(at) ? at : mtimeOf(row.path, markerFile);
    if (seen && dayKey(seen) === todayKey) blockedEnvs.add(rawEnv);
  }

  for (const row of walkSessions(outputDir)) {
    const published = readMarker(row.path, markerFile);
    const failed = readMarker(row.path, 'FAILED');
    // D12：独立的「已发出但未确认」标记（dirty 组合 FAILED+`.published` 的替代品）
    const pendingConfirm = readMarker(row.path, 'PENDING_CONFIRM.json');
    // 文案刹车：日期 / 平台 / 计数的口径全部交给 `captionFailHit` 判（一处实现，别在两处各写一半）
    const capRaw = readMarker(row.path, CAPTION_FAIL_FILE);
    const verdict = classifySession({ files: row.files, published, failed, pendingConfirm, captionFail: capRaw, today, platform });
    /**
     * #26（2026-12-21 复审修正 P0）：这个号已经有「点过发布但没确认」的作品 → 整号暂停，
     * 别再换同号的下一条 session 继续发。
     *
     * 判据必须是**调用方传进来的 env**：未发布的会话没有 `.published`，也就没有 env，
     * 靠 `published.env` 判对目标场景恒为假（原实现等于没生效，只误伤 dry-run）。
     * 有标记的会话再兜一遍（env 命中也要拦），放在 verdict 之后不吞 no-txt/no-content 的原因。
     */
    const hitWantEnv = !!wantEnv && blockedEnvs.has(wantEnv);
    const hitOwnEnv = !!(published && !published.__broken && published.env
      && blockedEnvs.has(String(published.env).trim().toUpperCase()));
    /**
     * 整号暂停的**落点**必须在下面所有分类判断之后（复审 P2）：
     * 之前在这里直接 `continue`，而当 `hitWantEnv` 为真时它对**每一条**会话都成立，
     * 于是缺文案/没内容/已发布全被改写成 `env-unconfirmed` —— 一次暂停会报出几百条
     * 「该号已暂停」，真问题和噪音分不开。落点挪到 `verdict.action === 'skip'` 之后，
     * 本来就不发的保留原原因，只有**本来能发**的那几条才记成 `env-unconfirmed`。
     */
    const envBlocked = hitWantEnv || hitOwnEnv;
    // 「演练」写下的标记不算发过 —— 否则演练一次，这条内容在真发时会被当成已发布跳过
    const dryRunOnly = !!(published && published.note === 'dry-run');
    const time = sessionTime(row.session);
    const title = readTitle(row.path, row.files, row.session);

    /**
     * D12（2026-12-08）：`.published` 与 `FAILED(published:true)` 并存时，**不许进「待发布」列表**。
     *
     * 客户会怎么遇到：后台/界面里同一条内容既显示「已发布」又显示「失败」，不知道要不要重发。
     * 这正是重复发帖的来源 —— 旧实现把 `failed-published` 也塞进 pending（下面条件里
     * `verdict.reason.startsWith('failed')` 命中），于是一个"视频可能已经发出去了"的会话
     * 在列表里长得和"彻底失败、可以重试"一模一样。
     *
     * 两种状态必须分开：
     *   · `failed-published` → **已发出但未确认**，只能人工去平台后台核对，绝不重发
     *   · 其余 FAILED（合成失败、发布前失败）→ 才是真的没发出去，可以重试
     */
    const postedButUnconfirmed = verdict.reason === 'failed-published' || verdict.reason === 'pending-confirm';
    // 界面里的「待发布」列表：所有还没被**这个平台**发过的（含 FAILED / 老会话），要标出来
    if (!envBlocked && !postedButUnconfirmed && (!published || dryRunOnly) && (verdict.action === 'publish' || verdict.action === 'retry' || verdict.reason.startsWith('failed'))) {
      pending.push({
        date: row.date,
        session: row.session,
        path: row.path,
        type: row.files.some((f) => f.toLowerCase().endsWith('.mp4')) ? 'video' : 'post',
        title,
        time,
        failed: !!failed,
        failedStage: failed && !failed.__broken ? String(failed.stage || '') : '',
        old: !!(today && row.date !== today),
        retryable: verdict.action === 'retry',
      });
    }

    // 演练标记：既不算已发布，也不算"刚生成待发"，直接把判据放行到后续流程即可
    if (dryRunOnly) {
      verdict.action = 'publish';
      verdict.reason = '';
    }

    if (verdict.action === 'skip') {
      skipped.push({ date: row.date, session: row.session, reason: verdict.reason, detail: verdict.detail || '' });
      continue;
    }
    // 整号暂停：只拦「本来能发」的会话（no-txt / no-content / 已发布 已在上面的 skip 分支落定）
    if (envBlocked) {
      // 号名要落进 detail：日志里只写「该号」时，几十条混在一起看不出到底是哪个号要人工核对
      const who = wantEnv || String((published && published.env) || '').trim().toUpperCase() || '未知账号';
      skipped.push({ date: row.date, session: row.session, reason: 'env-unconfirmed', detail: `${who} 有「点过发布未确认」的作品，整号暂停等人工核对` });
      continue;
    }
    if (verdict.action === 'retry' && !includeFailedRetry) {
      skipped.push({ date: row.date, session: row.session, reason: 'failed-retry-off', detail: '失败过但未开启重试' });
      continue;
    }
    // 只认当天：老会话不进候选（除非显式 includeOld）
    const isOld = !!(today && row.date !== today);
    if (onlyToday && isOld) {
      skipped.push({ date: row.date, session: row.session, reason: 'old-date', detail: `${row.date} 的旧会话（默认不发）` });
      continue;
    }

    const videoFile = row.files.find((f) => f.toLowerCase().endsWith('.mp4')) || null;
    const imageFiles = row.files.filter((f) => /\.(png|jpg|jpeg)$/i.test(f) && f !== '封面.png');
    items.push({
      date: row.date,
      session: row.session,
      path: row.path,
      title,
      time,
      retry: verdict.action === 'retry',
      hasVideo: !!videoFile,
      hasImages: imageFiles.length > 0,
      videoFile,
      imageFiles,
      txtFile: path.join(row.path, '文案.txt'),
    });
  }

  const limited = maxCount && maxCount > 0 ? items.slice(0, maxCount) : items;
  if (limited.length !== items.length) {
    for (const extra of items.slice(limited.length)) {
      skipped.push({ date: extra.date, session: extra.session, reason: 'over-limit', detail: `超出本轮上限 ${maxCount} 条` });
    }
  }
  return { items: limited, skipped, pending, blockedEnvs: [...blockedEnvs] };
}

/**
 * 这个号今天是不是被「整号暂停」了（有一次点过 Post 没确认公开）。
 *
 * 为什么单独开一个口子：CLI 自动发布（`src/index.js` 的 `--auto-publish`）和调度器
 * **不走 `scanUnpublished` 挑候选** —— 它拿到的是刚生成的那个会话目录，直接丢给
 * `publishOneItem`。所以界面上那条「整号暂停」规则在定时任务这条路上等于不存在，
 * 同一个号当天已经有一条卡在审核，下一轮生成完照样再发一条（2026-12-21 复审 P0）。
 *
 * 传空 `today` 时 `scanUnpublished` 会自己按本地今天算，调用方不用关心日期口径。
 */
export function envBlockedToday({ outputDir, env, platform, today } = {}) {
  const want = String(env || '').trim().toUpperCase();
  if (!want) return false;
  try {
    const r = scanUnpublished({ outputDir, today, onlyToday: true, maxCount: 0, platform, env: want });
    return (r.blockedEnvs || []).includes(want);
  } catch (_) {
    // 扫不动就别拦：检查本身崩掉不该把发布一起带走（发布失败的真实代价更大）
    return false;
  }
}

/** 读文案第一行当标题（读不到就用会话名） */
function readTitle(sessionPath, files, fallback) {
  if (!files.includes('文案.txt')) return fallback;
  try {
    const txt = fs.readFileSync(path.join(sessionPath, '文案.txt'), 'utf-8');
    const first = String(txt || '').split('\n')[0].trim();
    return first ? first.slice(0, 60) : fallback;
  } catch (_) {
    return fallback;
  }
}

/** 把跳过原因聚合成一句话（日志用，避免几十行刷屏） */
export function summarizeSkips(skipped) {
  const counts = new Map();
  for (const s of skipped || []) {
    counts.set(s.reason, (counts.get(s.reason) || 0) + 1);
  }
  const LABEL = {
    published: '已发布',
    unconfirmed: '已点击但未确认',
    'pending-confirm': '已发出但未确认',
    'failed-synthesize': '合成失败（mp4 不可信）',
    'failed-published': '待确认（老数据 FAILED 里带 published）',
    'failed-broken': 'FAILED 标记损坏',
    'failed-retry-off': '失败过但未开重试',
    'no-txt': '缺文案',
    'no-content': '没有视频/图片',
    'old-date': '旧日期会话',
    'over-limit': '超出本轮上限',
    'caption-fail': '已停发待人工（文案填不准）',
    'env-unconfirmed': '该号已暂停（有未确认作品）',
  };
  return [...counts.entries()].map(([reason, n]) => `${LABEL[reason] || reason} ${n}`).join('、');
}
