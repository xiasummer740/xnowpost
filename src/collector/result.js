/**
 * 采集结果的归一化 / 用户名兜底 —— 纯函数，故意独立成模块，方便单测（不 import 浏览器）
 */

/**
 * 一条日报「应该」有的指标。少一项就算这一轮没采全（partial）。
 *
 * 为什么不用 scrapers/tiktok.js 的 METRICS 当基准：METRICS 是**能解析什么**，
 * 里面还有 reach / engagement / new_followers 这类 TikTok 只在特定版本/场景才给的字段；
 * 拿它当基准会天天报 partial，用户很快就不看了。
 */
export const REQUIRED_METRICS = [
  // 分析页：只留真正稳定能拿到的两项
  'views', 'likes',
  // 主页资料卡固定有这三项
  'followers', 'following', 'total_likes',
];

/**
 * 「有就记、没有不算丢」的指标。
 *
 * `comments` 落在这里的原因：2026-11-07 那轮 11 个号里只有 11 号解析出了评论，
 * 其余 6 个号是 7 项（正好差评论）—— 说明 TikTok 分析页只在有评论数据时才渲染
 * Comments 区块，不是采集器丢了它。把它算进必需项等于每天给 10 个号挂一条假警告，
 * 真出问题的时候（整块分析页没采到）反而看不出来。
 *
 * `shares` / `profile_views` 2026-11-15 从必需项降到这里，同样的道理：
 * 页面**明明渲染了**（`Profile views | 0`、`Shares | 0`），但 `extractMetrics` 的
 * 标签-数字置信度投票把它们筛掉了 —— 14 天里 7 轮采集**每一轮 11 个号全部报
 * 「这一轮没采全，缺 2 项：shares, profile_views」**，界面一片橙，用户以为采集坏了，
 * 实际 views/likes/followers 都拿到了。
 *
 * 这两个指标本身也不是核心 KPI。**真正的解析问题记在这里待修**：
 * 要修的是 `scrapers/common.js#extractMetrics` 对「标签 值 环比 (--)」这种四段式布局的
 * 绑定（数据确实在 DOM 里），修好之后再把它们挪回 REQUIRED_METRICS。
 */
export const OPTIONAL_METRICS = ['comments', 'shares', 'profile_views'];

/** 全部指标（必需 + 可选），顺序即表格展示顺序 */
export const EXPECTED_METRICS = [...REQUIRED_METRICS, ...OPTIONAL_METRICS];

/**
 * 这一轮缺哪几项（默认只算必需项）。
 *
 * 2026-11-07 用户口径：「采集怎么总是丢信息」。查 collect-1106.json 发现
 * 11 个号里 4 个没采全，但证据里 `partial: 0`、界面上一片「—」——
 * 用户只能看到"丢了"，看不到丢的是哪几项、还能不能单独补。
 * 旧判据 `partial = 分析页全空 && 主页有数` 只覆盖一种情况，下面三种全漏：
 *   - 08 / 10：只有主页 3 项（分析页没解析出播放/点赞/分享/主页访问）
 *   - 11：只有分析页 5 项（主页三项全丢）
 *   - 02~07、09：分析页少「评论」→ 这条是可选，不算缺
 * 现在改成按指标集比对，缺什么都算数。
 */
export function missingMetrics(stats, { includeOptional = false } = {}) {
  const s = stats && typeof stats === 'object' ? stats : {};
  const base = includeOptional ? EXPECTED_METRICS : REQUIRED_METRICS;
  return base.filter(
    (k) => !(typeof s[k] === 'number' && Number.isFinite(s[k])),
  );
}

/** 拿到几项 / 该有几项（界面和日志都用它说"3/7"这种话，别只报个 ok） */
export function coverageOf(stats) {
  const missing = missingMetrics(stats);
  return { got: REQUIRED_METRICS.length - missing.length, total: REQUIRED_METRICS.length, missing };
}

/**
 * 调一次采集器并归一化返回（scraper 可能返回 { stats, username, insufficient } 或直接返回 stats）
 *
 * ⚠️ 2026-10-19 修的真凶（v1.6.3）：旧实现在 src/collector/index.js 里写的是
 *     `const stats = result && result.stats ? result.stats : result;`
 *   采集器没拿到数据时返回的是 `{stats: null, username: ''}`，`result.stats` 是 null（falsy）
 *   → `stats` 退回成**整个返回对象**，`Object.keys().length === 2 > 0` → 判定"有数据"！
 *   后果链：每个号都记成 ✅ → 一行也没写进 DB（值全是 null/'' 被过滤掉）
 *   → `allResults.length === 10` 骗过了"全军覆没判断" → 覆盖 collect-meta 时间戳
 *   → 界面显示"今天已采集"，实际 analytics.db 当天 0 行（2026-10-19 10:00 那轮实测）。
 *   现在：先认出包装对象，再要求**至少一个有限数字**，否则一律 null。
 */
export function normalizeResult(result) {
  if (!result || typeof result !== 'object') return { stats: null, username: '', insufficient: false, unrendered: false, partial: false, missing: [] };

  // 包装对象：采集器按约定返回 { stats, username, insufficient, partial, missing }
  const wrapped = !Array.isArray(result) && ('stats' in result || 'username' in result);
  const raw = wrapped ? result.stats : result;
  const username = String(result.username || '');
  const insufficient = !!result.insufficient;
  // unrendered = 页面只出导航条、指标区没渲染出来（2026-12-05 起与「数据不足」分开：
  // 前者是页面没加载完（软件侧），后者是账号真的还没数据，界面文案必须说得不一样）
  const unrendered = !!result.unrendered;
  // partial = 这一轮没拿全（少了 EXPECTED_METRICS 里的某几项），missing 说明缺的是哪几项。
  // 2026-11-07 改：旧口径只看"分析页占位符 + 主页有数"，实测 11 个号里 4 个漏判。
  const partial = !!result.partial;
  const missing = Array.isArray(result.missing) ? result.missing.map((s) => String(s)) : [];

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { stats: null, username, insufficient, unrendered, partial, missing };

  // 只保留有限数字：0 是有效数据（"0 播放"是真话），null/''/'--'/NaN 都不是
  const numeric = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'number' && Number.isFinite(v)) numeric[k] = v;
  }
  return {
    stats: Object.keys(numeric).length > 0 ? numeric : null,
    username,
    insufficient,
    unrendered,
    partial,
    missing,
  };
}

/**
 * 用户名兜底：页面抓不到就用本地已有的（`env-accounts.json` > 配置 accounts[].username）
 *
 * 为什么必须有：Studio 分析页**不显示 @handle**（2026-10-19 抓回来的 username 全是空串），
 * 而本地 `env-accounts.json` 里现成有 `demo_old_handle` 这种用户名 —— 不该靠抓页面。
 */
export function resolveUsername(scrapedUsername, envAccounts, configAccounts, envId, accountName) {
  const clean = (s) => String(s || '').trim().replace(/^@/, '');
  const fromScrape = clean(scrapedUsername);
  if (fromScrape) return fromScrape;

  const env = String(envId || '').trim();
  if (env && envAccounts && typeof envAccounts === 'object') {
    const hit = envAccounts[env];
    const u = clean(hit && (hit.username || hit.userName));
    if (u) return u;
  }
  const list = Array.isArray(configAccounts) ? configAccounts : [];
  const acc = list.find((a) => a && String(a.name) === String(accountName));
  return clean(acc && acc.username);
}
