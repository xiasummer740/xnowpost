/**
 * 养号（warm-up）的核心规则：随机但不失控。
 *
 * 为什么单独抽一层：
 *  - 「随机看 8~25 秒」这种规则如果散在脚本里，就没法单测，阈值也会被随手改坏；
 *  - 养号是**会留下真实痕迹**的动作（点赞/收藏/关注），预算必须有硬上限，
 *    不能因为随机数跑飞就一天关注 50 个号；
 *  - 日志与证据需要一份统一的汇总口径（看了几条、真的播了几条、点了几个）。
 *
 * 实测依据（2026-10-22 探针，TK01）：
 *  - 首页 /foryou 的 <video> 全是 paused（自动播放被 Firefox 策略拦住），
 *    必须"点开视频"才会播；详情/播放页 paused=false 且 currentTime 真实前进；
 *  - 按钮选择器：like-icon(aria-pressed) / comment-icon / favorite-icon / share-icon / feed-follow。
 */

/** 默认参数（可在 config/user.json 的 warmup 段覆盖） */
export const WARMUP_DEFAULTS = {
  minutesPerAccount: 10,
  watchSec: [8, 25],
  // 每个账号「一次养号」的动作预算上限（硬上限，随机只在此基础上取）
  likes: [2, 4],
  // 2026-12-14：收藏/关注的默认下限从 0 提到 1。
  // 12-14 16:28 那轮 6 个号 264 条视频只点了 10 个赞、2 个收藏、0 个关注 ——
  // 因为 [0,N] 的区间有 1/(N+1) 概率抽到 0，一整轮下来好几个号一次都没关注，
  // 行为画像看着就是「只看不互动」的机器号。真人刷 40 条至少会关注 1 个。
  favorites: [1, 2],
  follows: [1, 2],
  comments: 0,            // 默认不评论（用户 2026-10-22 定）
  accountGapSec: [45, 120],
  // 刷几条视频回搜索页换词（只对带搜索的平台生效，目前是 TikTok）。
  // 默认 [0,0] = 不搜词，纯刷推荐页（老板 2026-12-16 口径）。理由：
  // 搜索是整页跳转（/search + 点开一条），一轮 4~6 次重载会把推荐页的连续会话打断，
  // 完播率与连续停留归零重算 —— 这个成本是确定的；而「搜业务词能把兴趣画像带对」
  // 一直没被证实（12-16 反馈：加了关键词搜索之后自家站流量反而更差）。
  // 成本确定、收益未证实，所以默认不做。想开就填「刷 N~M 条搜一次」，N/M 任一 > 0 即生效。
  searchEvery: [0, 0],
  videosMax: 40,          // 兜底：就算时长没到，看满这么多条也收工
};

/** [min,max] 闭区间取整（rng 可注入，便于测试） */
export function pickInt(rng, range) {
  const [min, max] = Array.isArray(range) ? range : [0, 0];
  const lo = Math.ceil(Math.min(min, max));
  const hi = Math.floor(Math.max(min, max));
  if (hi <= lo) return lo;
  return lo + Math.floor(rng() * (hi - lo + 1));
}

/** 单条视频看多久：不超过本次剩余的预算（剩太少就不看了，返回 0） */
export function planWatchSeconds(rng, watchSec, remainingSec) {
  const remain = Math.max(0, Math.floor(Number(remainingSec) || 0));
  if (remain <= 2) return 0;
  const want = pickInt(rng, watchSec);
  if (want <= remain) return want;
  // 剩余不够一个完整区间 → 看剩下的，但少于 3 秒就没意义
  return remain >= 3 ? remain : 0;
}

/**
 * 搜索开着还是关着：区间任一端点 > 0 算开，`[0,0]`（两端都 ≤0）算关。
 *
 * 为什么单开一个判定函数：「0 = 关搜索」这个语义要同时穿过界面归一化、调度器、
 * 养号脚本三处。散着写 `[0]||默认` 这类兜底，就会在某一层把 0 当成"没设"吃掉，
 * 界面上填了 0 却照样每次跳搜索页。判定只留这一处，三边都调它。
 */
export function searchEnabled(range) {
  const [lo, hi] = Array.isArray(range) ? range : [0, 0];
  return Math.max(Number(lo) || 0, Number(hi) || 0) > 0;
}

/** 本次要做的动作预算（随机取，但都落在硬上限内） */
export function planBudgets(rng, opts = {}) {
  // ⚠️ 2026-10-22 真机踩到：调度器那一轮日志写「预算：赞≤0 藏≤0 关注≤0」，
  // 养号变成纯看视频一个动作都不做。原因是调用方传了 `{ likes: undefined }`
  // （命令行没给 `--likes`），`{...默认, ...opts}` 把默认的 [2,4] 覆盖成 undefined
  // → pickInt 拿不到区间退回 0。所以 undefined / null 一律当"没传"。
  const o = { ...WARMUP_DEFAULTS };
  for (const k of Object.keys(opts)) {
    if (opts[k] !== undefined && opts[k] !== null) o[k] = opts[k];
  }
  return {
    likes: pickInt(rng, o.likes),
    favorites: pickInt(rng, o.favorites),
    follows: pickInt(rng, o.follows),
    comments: Math.max(0, Math.floor(Number(o.comments) || 0)),
  };
}

/**
 * 这条视频要不要点赞/收藏/关注？
 * 概率 = 剩余额度 / 剩余视频数，保证"额度会在整轮里慢慢花掉"，
 * 而不是开头连点 4 个、后面 20 条一个都不点（那样更像机器）。
 */
export function shouldAct(rng, remaining, videosLeft) {
  const left = Math.max(0, Math.floor(Number(videosLeft) || 0));
  const rem = Math.max(0, Math.floor(Number(remaining) || 0));
  if (!rem) return false;
  if (left <= rem) return true;               // 视频不够分了，剩下的必须花掉
  return rng() < rem / left;
}

/**
 * 点了一个动作之后，怎么算「真的生效了」？
 *
 * 2026-10-23 现场实测（TK01 真机）：三个按钮的成功信号完全不一样，
 * 用同一套 aria-pressed 判据会让「收藏/关注」永远判失败 ——
 * 失败 → 额度不减 → 下一条视频接着点，等于对同一个号反复收藏/关注。
 *
 *  - like     : aria-pressed 会翻成 true（可靠）
 *  - favorite : 元素上**没有** aria-pressed；计数与 aria-label 会变（7689 → 7690）
 *  - follow   : aria-label 是空串；class 会变，或按钮直接消失
 *
 * @param {'like'|'favorite'|'follow'} kind
 * @param {object|null} before 点击前的快照（cx/cy/pressed/label/count/cls）
 * @param {object|null} after  点击后读到的快照；null = 这一帧没读到
 * @returns {{ ok: boolean, why: string }}
 */
export function actionRegistered(kind, before, after) {
  const b = before || {};
  const a = after || null;
  if (kind === 'follow') {
    if (!a) return { ok: true, why: '按钮消失' };
    if (/following/i.test(a.label || '')) return { ok: true, why: '变成 Following' };
    if (b.cls && a.cls && a.cls !== b.cls) return { ok: true, why: '按钮样式变了' };
    return { ok: false, why: '没读到状态变化' };
  }
  if (kind === 'favorite') {
    if (String(a && a.pressed) === 'true') return { ok: true, why: 'aria-pressed=true' };
    if (a && b.count && a.count && a.count !== b.count) return { ok: true, why: `计数 ${b.count}→${a.count}` };
    if (a && b.label && a.label && a.label !== b.label) return { ok: true, why: 'aria-label 变了' };
    return { ok: false, why: '没读到状态变化' };
  }
  if (String(a && a.pressed) === 'true') return { ok: true, why: 'aria-pressed=true' };
  return { ok: false, why: '没读到状态变化' };
}

/**
 * 点击之后**页面自己弹的提示条**算不算数？
 *
 * 2026-10-29 真机探针（TK01）摸清了收藏按钮的真相：
 *  - `[data-e2e="favorite-icon"]` **有** aria-label，但收藏成功后它**一个字都不变**
 *    （`Add to Favorites. 27.9K added to Favorites` → 还是这句）；
 *  - 计数 `<strong data-e2e="favorite-count">` 也**不刷新**（要等重新进页面）；
 *  - 唯一立刻可见的证据是页面左下角弹的 `Added to Favorites  Manage` 提示条。
 * 所以养号里 13/17 次「收藏点了但没确认到变化」是**判据瞎了**，收藏其实都成功了。
 *
 * 这里只把「提示条」当**兜底**判据（点赞/关注仍优先用 aria-pressed / 按钮文字，
 * 那两个是真的会变）。返回 null 表示这条提示条与本次动作无关。
 */
export function toastRegistered(kind, toastText) {
  const t = String(toastText || '');
  if (!t) return null;
  if (kind === 'favorite' && /added to favorites/i.test(t)) return { ok: true, why: '提示条「Added to Favorites」' };
  if (kind === 'favorite' && /removed from favorites/i.test(t)) return { ok: true, why: '提示条「Removed from Favorites」' };
  // "unliked" 里也含 "liked"，所以先排除取消类，再认点赞
  if (kind === 'like' && /unliked|removed like/i.test(t)) return { ok: true, why: '提示条「Unliked」' };
  if (kind === 'like' && /\bliked\b/i.test(t)) return { ok: true, why: '提示条「Liked」' };
  if (kind === 'follow' && /\bfollowing\b|now following/i.test(t)) return { ok: true, why: '提示条「Following」' };
  if (kind === 'follow' && /unfollowed/i.test(t)) return { ok: true, why: '提示条「Unfollowed」' };
  return null;
}

/**
 * 汇总一轮养号的结果，并判断"这轮有没有真的干成活"。
 *
 * 判据只看落盘的数字：
 *  - 一条视频都没真正播放（playedCount===0）→ 不算成功（页面可能没打开/播放被拦）；
 *  - 看了但总时长几乎为 0 → 也不算成功；
 *  - 动作数超过预算 → 报问题（说明代码没守住上限）。
 *  - 翻页卡住（`extra.stuck`）→ 单独说清楚"卡了多少次、只看到几种内容"，
 *    因为 2026-10-30 的事故里，TK02/TK05 各卡了 20+ 次，日志却只说"翻页多半没生效"，
 *    看的人以为是"播放被限/登录掉了"，白查半小时。
 */
export function judgeWarmupRun(records = [], budgets = null, extra = {}) {
  const list = Array.isArray(records) ? records : [];
  const played = list.filter((r) => r && r.played);
  const watchedSec = list.reduce((s, r) => s + (Number(r && r.watchedSec) || 0), 0);
  const counts = { like: 0, favorite: 0, follow: 0, comment: 0 };
  for (const r of list) {
    for (const a of (r && r.actions) || []) {
      if (counts[a] !== undefined) counts[a]++;
    }
  }
  const problems = [];
  /**
   * 2026-12-21：掉登录必须**单独成条、放在最前面**，不许混进「页面没打开」。
   *
   * 起因：tk-warmup 开场验到 `loginBlocked`（首页被重定向到 `/login?redirect_url=...`）时
   * 只打一行日志、不进 problems，于是证据文件里只剩一句
   * 「一条视频都没看（页面可能没打开）」。老板早上看到这句会去查页面/网络/内核，
   * 而真正要做的是**重新登录这个环境**——两件事的处理方式完全不同。
   * 本条判据只认调用方传进来的事实（`extra.loginBlocked`），不在判定里猜。
   */
  /**
   * 2026-12-22：区分「URL 证明掉了登录」和「只是知道掉了登录」。
   *
   * 原来 `String(extra.loginBlocked)` 会把布尔 true 拼成字符串 "true"，
   * 于是下面那个 `=== true` 分支永远走不到 —— 传 true 时输出变成
   * 「首页被重定向到 true」。现在按类型分开：字符串才是真的带回了 URL，
   * 布尔 true 表示「确认失效但拿不到 /login 地址」（比如弹层式登录墙，
   * 地址栏还是 /foryou）。
   */
  const loginRaw = extra && extra.loginBlocked;
  const loginUrl = typeof loginRaw === 'string' ? loginRaw.trim() : '';
  if (loginUrl) {
    problems.push(`掉登录：首页被重定向到 ${loginUrl}，要人工重新登录这个环境`);
  } else if (loginRaw) {
    problems.push('掉登录：这个环境的登录态已失效（页面出现登录墙），要人工重新登录');
  }
  // 翻页失效的典型症状：看了 9 条，但内容指纹只有 1~2 种（用户 2026-10-22 一眼看出来
  // 「我没看到你滑动刷视频」——当时用的 window.scrollBy 在固定播放器页面上根本不换视频）
  const keys = new Set(list.map((r) => (r && r.key) || '').filter(Boolean));
  const distinct = keys.size;
  const stuck = Math.max(0, Number(extra && extra.stuck) || 0);
  if (!list.length) problems.push('一条视频都没看（页面可能没打开）');
  else if (!played.length) problems.push('没有一条视频真的在播放（播放被拦或白屏）');
  // 有"翻页卡住"的实测证据时，直接按它归因；重复的那些已经不再记账了，
  // 所以这里不能再说"看了 N 条只出现 M 种"（N 已经等于不重复的条数）。
  if (stuck >= 3) {
    problems.push(`翻页卡住 ${stuck} 次（点箭头、按 ↓ 都推不动），只看到 ${distinct} 种不同视频`);
  } else if (played.length >= 3 && distinct && distinct < Math.ceil(played.length / 2)) {
    problems.push(`看了 ${played.length} 条但只出现 ${distinct} 种不同视频，翻页多半没生效`);
  }
  if (list.length && watchedSec < 5) problems.push(`总观看只有 ${watchedSec} 秒，基本等于没看`);
  /**
   * 2026-12-28（TK56 假成功）：`videos` 记的是「尝试条数」，`playedCount` 才是真播。
   *
   * TK56 那天看了 32 条、只播成 26 条，中途连续 6 条放不起来触发熔断提前退场，
   * 用时 352 秒 / 计划 900 秒 —— 却因为 352 > 900×0.25 逃过了下面那条「提前退场」
   * 判据，整号记成 `ok: true`，于是 `okCount=48` 里混进一个白跑的号。
   *
   * 拆成两条独立判据，都用**确定事实**而不是比例猜：
   *  · 调用方明确说「熔断了」（`extra.giveUp`）→ 直接进问题，这是它亲眼看到的；
   *  · 没播成的条数差额 —— 拿绝对值不用比例：12-28 八个号正常波动最大只差 2 条
   *    （TK49 44/42），差到 3 条以上已经不是误差，是有一部分根本没播。
   */
  const notPlayed = Math.max(0, list.length - played.length);
  /**
   * 用「最大连续未播条数」而不是「总差额」当判据（2026-12-28 复审建议后改）。
   *
   * 总差额会误判两头：
   *  · 正常号最后一条没播完就收工，差额 1~2 条但**分散**，不是毛病；
   *  · 真出问题的是**连续**起不来（TK56 就是连着 6 条），差额可能是 3 也可能是 20。
   * 按连续数判，正常轮次余量从 1 条变成"只要不连到 3"，也不会因为一轮里
   * 零散抖两下就把号判死。
   */
  let maxNoPlayStreak = 0;
  let runNoPlay = 0;
  for (const r of list) {
    if (r && r.played) {
      runNoPlay = 0;
      continue;
    }
    runNoPlay += 1;
    if (runNoPlay > maxNoPlayStreak) maxNoPlayStreak = runNoPlay;
  }
  const giveUp = String((extra && extra.giveUp) || '').trim();
  if (giveUp) problems.push(`中途熔断：${giveUp}`);
  // 样本 <8 条时不判（验收/演练/--minutes 1 本来就只看几条，误伤没意义）
  if (list.length >= 8 && maxNoPlayStreak >= 3) {
    problems.push(`连续 ${maxNoPlayStreak} 条视频没能播放（播放被拦或白屏）`);
  }
  // 2026-12-14：按钮读不到的条数必须进问题列表。
  // 原来只在日志里提示一次「页面结构可能变了」，台账里一个字都看不出来 ——
  // 16:28 那轮 TK01 看了 38 条 / 557 秒、零动作，事后只能翻日志猜是"概率没中"还是"选择器瞎了"。
  const noBtn = Math.max(0, Number(extra && extra.noBtn) || 0);
  /**
   * 2026-12-16：改成「过半才算故障」。
   *
   * 真机事故：TK04 有 3/31 条读不到按钮（9.7%），整号被判 `ok:false`，
   * 于是 `okCount` 永远比实际完成数少 1（23:24:37 快照 5 对 6 个号、
   * 23:38:13 快照 6 对 7 个号），老板看报表会以为少养了。
   * TikTok 是 A/B 分流 + 懒加载，少数条目读不到属于正常波动；
   * 真正该报警的是「大部分条都读不到」，那才是页面结构真的变了。
   * 逐条明细仍由调用方（tk-warmup.mjs 收尾那行）打日志，不丢信息。
   */
  if (noBtn > 0 && list.length && noBtn / list.length >= 0.5) {
    problems.push(`${noBtn}/${list.length} 条视频读不到动作按钮（页面结构可能变了），这些条一次动作都没做`);
  }
  // 2026-12-14：样本太少 = 白养。
  // 12-14 01:54 那轮 45 个号 `{ok:45, videos:171}` —— 平均每号 3.8 条 / 42 秒，
  // 却被当成「45 个号全部养成功」（正常一个号是 25~40 条 / 400~560 秒）。
  // **只在计划 ≥5 分钟的轮次上判**：短轮次（验收、演练、--minutes 1）本来就只看几条，
  // 拿它当「没养成」会误伤。
  const planSec = Math.max(0, Number(extra && extra.planSec) || 0);
  if (planSec >= 300 && watchedSec < planSec * 0.25) {
    problems.push(`只养了 ${Math.round(watchedSec)} 秒（计划 ${Math.round(planSec / 60)} 分钟），提前退场`);
  }
  if (planSec >= 300 && list.length > 0 && list.length < 5) {
    problems.push(`只看了 ${list.length} 条视频，样本太少（正常一轮 25~40 条），这轮等于没养`);
  }
  if (budgets) {
    if (counts.like > budgets.likes) problems.push(`点赞 ${counts.like} 次，超过预算 ${budgets.likes}`);
    if (counts.favorite > budgets.favorites) problems.push(`收藏 ${counts.favorite} 次，超过预算 ${budgets.favorites}`);
    if (counts.follow > budgets.follows) problems.push(`关注 ${counts.follow} 个，超过预算 ${budgets.follows}`);
    if (counts.comment > budgets.comments) problems.push(`评论 ${counts.comment} 条，超过预算 ${budgets.comments}`);
  }
  return {
    ok: problems.length === 0,
    loginBlocked: !!(extra && extra.loginBlocked),
    videos: list.length,
    playedCount: played.length,
    notPlayed,
    maxNoPlayStreak,
    distinctVideos: distinct,
    stuck,
    watchedSec,
    counts,
    problems,
  };
}

/** 一行总结（日志/证据共用，避免两处措辞不一致） */
export function summarizeWarmup(result, env) {
  const r = result || {};
  const who = env ? `${env} ` : '';
  const act = [];
  if (r.counts) {
    if (r.counts.like) act.push(`赞${r.counts.like}`);
    if (r.counts.favorite) act.push(`藏${r.counts.favorite}`);
    if (r.counts.follow) act.push(`关注${r.counts.follow}`);
    if (r.counts.comment) act.push(`评论${r.counts.comment}`);
  }
  const stuck = r.stuck ? ` · 卡住${r.stuck}次` : '';
  return `${who}看了 ${r.videos || 0} 条（真播 ${r.playedCount || 0} 条，共 ${Math.round((r.watchedSec || 0) / 1) || 0} 秒）${act.length ? ' · ' + act.join(' ') : ' · 无动作'}${stuck}`;
}

/**
 * 每个账号养多久：在区间里随机抽（2026-10-22 用户口径「选随机养号时长」）。
 * 固定同一分钟数每个号都一模一样，反而更像脚本，所以默认就带随机。
 */
export function planAccountMinutes(rng, range) {
  const [lo, hi] = Array.isArray(range) ? range : [8, 15];
  return Math.max(1, Math.min(60, pickInt(rng, [lo, hi])));
}

/** 一轮总时长预算（分钟）：每号随机时长 + 号与号之间的歇脚时间 */
export function planSessionMinutes(rng, { accounts = 1, minutes = [8, 15], gapSec = WARMUP_DEFAULTS.accountGapSec } = {}) {
  const n = Math.max(1, Math.floor(Number(accounts) || 1));
  let total = 0;
  for (let i = 0; i < n; i++) {
    total += planAccountMinutes(rng, minutes);
    if (i < n - 1) total += pickInt(rng, gapSec) / 60;
  }
  return Math.round(total * 10) / 10;
}
/**
 * 「这次养号最多看多少条」——按分钟数放大（2026-11-16 真机发现的问题）。
 *
 * 原实现固定用 `WARMUP_DEFAULTS.videosMax`（40）当硬上限，于是一个 15~30 分钟的号
 * 在看满 40 条（约 9~10 分钟）就收工 —— 02:00 那轮 11 个号全都只用了 9~10 分钟，
 * 预算的一半白白浪费（整轮 2.5 小时就结束了）。
 *
 * 现在：显式 `--videos N` 优先；否则按分钟数估（TikTok 平均 14 秒/条 ≈ 4 条/分钟），
 * 下限仍是 videosMax（保持老行为），上限 500（一条 20 秒也不至于无限跑）。
 */
export function videosCapFor(minutes, explicit = 0, { perMinute = 4, hardMax = 500, floor = WARMUP_DEFAULTS.videosMax } = {}) {
  const ex = Number(explicit);
  if (Number.isFinite(ex) && ex > 0) return Math.round(ex);
  const m = Math.max(1, Number(minutes) || 0);
  return Math.min(hardMax, Math.max(Number(floor) || 0, Math.ceil(m * perMinute)));
}
