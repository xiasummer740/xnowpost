import { readDashboard, extractMetrics, pickAtUsername } from './common.js';
import { scrapeProfileCounts } from './tiktok-profile.js';
import { coverageOf } from '../result.js';

/**
 * TikTok 创作者后台指标
 *
 * 说明（P2-14）：解析统一交给 common.js 做"标签绑定 + 指标区限制"，
 * 未登录时 readDashboard 直接抛错，不再返回首页/视频列表里的猜测数字。
 * 注意 '关注者'(粉丝) 与 '关注'(关注中) 依赖词边界区分，不能写成 includes。
 */
const METRICS = {
  followers: ['粉丝', '粉丝数', '关注者', 'Followers', 'Follower count'],
  following: ['关注', 'Following', 'following'],
  views: ['观看次数', '视频播放', '播放量', '观看', 'Video views', 'Views'],
  profile_views: ['主页访问', '主页浏览', 'Profile views', 'Profile visits'],
  likes: ['点赞', '获赞', 'Likes', '赞'],
  comments: ['评论', 'Comments'],
  shares: ['分享', '转发', 'Shares'],
  saves: ['收藏', 'Saves', 'Bookmarks'],
  reach: ['触达', '覆盖', 'Reach'],
  engagement: ['互动', 'Engagement'],
  new_followers: ['新增粉丝', '新关注者', 'New followers'],
};

/**
 * 页面上的指标是不是「占位符」状态（TikTok 尚未给出数据）
 *
 * 2026-10-19 实测：账号数据不足时 Studio 分析页照样完整渲染，只是每个指标显示
 * `Video views -- 0 (--)` —— `--` 是"还没有数据"，后面那个 `0` 是"环比 0"。
 * 这时抓 DOM 只会拿到 `--`，必须明确判成「数据不足」，
 * 不能报成「页面结构变了」（两者的处置完全不同：一个要等数据，一个要改选择器）。
 */
export function looksInsufficient(lines = []) {
  const arr = Array.isArray(lines) ? lines.map((s) => String(s || '').trim()) : [];
  const labels = ['Video views', 'Profile views', 'Likes', 'Comments', 'Shares', '观看次数', '主页访问', '点赞', '评论', '分享'];
  let placeholders = 0;
  let hits = 0;
  for (let i = 0; i < arr.length; i++) {
    if (!labels.includes(arr[i])) continue;
    hits++;
    // 标签后面紧跟的那个元素是 `--` 就是占位
    if (arr[i + 1] === '--' || arr[i + 1] === '-' || arr[i + 1] === '—') placeholders++;
  }
  // 一个真数字都没有、且至少命中一个占位 → 数据不足
  return hits > 0 && placeholders === hits;
}

/**
 * 页面到底把「指标区」渲染出来没有
 *
 * 2026-12-05 实测（17 个号那一轮）：5 个号（01/04/06/08/09）的 Studio 分析页只渲染出导航条——
 * `Last 7 days | Download data | Overview | Content | Viewers | Followers`，共 6 行，
 * 指标卡一张都没出来，连 `--` 占位都没有。
 * 旧逻辑只看 `lines.length >= 3` 就认为读成功（login.js），于是直接拿去解析 → 8 项全空 →
 * 被判成「数据不足（TikTok 只给 -- 占位）」——**把软件白页说成了账号没数据**。
 *
 * 同一轮里正常号是 43~48 行（07 号全 0 值也照样渲染 `Video views 0 0 (--)`，所以"没数据"≠"不渲染"）；
 * 而且 02 号第一次读也报「页面内容为空」，代码重试后立刻拿到 44 行 → 重读确实能救回来。
 */
const METRIC_LABELS = ['Video views', 'Profile views', 'Likes', 'Comments', 'Shares', '观看次数', '主页访问', '点赞', '评论', '分享'];

export function hasMetricArea(lines = []) {
  const arr = Array.isArray(lines) ? lines : [];
  return arr.some((s) => METRIC_LABELS.includes(String(s || '').trim()));
}

/**
 * 分析页入口地址（2026-12-06 踩了两轮才定下来）。
 *
 * 老地址 `creator-center/analytics` 会 302 到 `tiktokstudio/analytics`，
 * 那一跳偶尔打断 `domcontentloaded` → `NS_BINDING_ABORTED`（控制通道包成 422）。
 *
 * ⚠️ 别改成直连终址 `tiktokstudio/analytics`：那是重 SPA，navigate 要等整页加载，
 *    实测 11 个号**全部**变成 `read ECONNRESET`（FoxProfile 连接被撑断），
 *    比原来的偶发 422 更糟 —— 2026-12-06 08:07 那一轮 11/11 全挂就是因为它。
 *    老地址在 302 处就触发 domcontentloaded 返回，反而更稳。
 */
const ANALYTICS_URL = 'https://www.tiktok.com/creator-center/analytics';

/**
 * 能重试的错误：重定向链被打断、连接层被重置 —— 都是**瞬时**的，下一次大概率就过；
 * 只有真超时 / 真没网 / 账号没登录才该放弃。
 */
const TRANSIENT_GOTO = /NS_BINDING_ABORTED|ERR_ABORTED|frame was detached|interrupted|ECONNRESET|ECONNREFUSED|socket hang up|EPIPE/i;

/**
 * 打开分析页，对瞬时错误重试。
 * 抛出去的错一定是**真原因**（调用方负责原样打印，不许再改写成"加载超时"）。
 */
async function openAnalytics(page, timeout) {
  let lastErr = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await page.goto(ANALYTICS_URL, { waitUntil: 'domcontentloaded', timeout });
      return;
    } catch (e) {
      lastErr = e;
      const msg = String((e && e.message) || e);
      if (!TRANSIENT_GOTO.test(msg)) throw e;
      if (attempt < 3) {
        console.log(`  ↻ 打开分析页被重定向打断（${msg.slice(0, 60)}），第 ${attempt} 次重试...`);
        await page.waitForTimeout(1500);
      }
    }
  }
  throw lastErr;
}

export async function scrapeTikTok(page, { username: wantUser } = {}) {
  try {
    await openAnalytics(page, 20000);
  } catch (e) {
    // 2026-12-06：以前这里固定写「加载超时」，把 422 的真实原因（NS_BINDING_ABORTED 等）全吞了，
    // 于是 8 个号失败查了整整一轮都以为是自己慢。真原因必须原样打出来。
    const msg = String((e && e.message) || e);
    console.log(`  ⚠️ TK 创作者后台打不开：${msg.slice(0, 160)}`);
    console.log('     （这是接口返回的真实原因，不是「账号没数据」）');
    return null;
  }

  await page.waitForTimeout(8000);

  // 未登录 / 页面为空 → 这里直接抛错（明确报错，不编造数据）
  //
  // ⚠️ 2026-11-07：01 号每一轮都倒在「页面内容为空」，整号 8 项全「—」。
  // 那不是结构变了 —— readDashboard 判的是 `lines.length < 3`，也就是**骨架出来了、文本还没渲染**。
  // 固定 8 秒对慢号不够，而"数据不足/未登录/打不开环境"这三种才是真没法等。
  // 所以：先带更长重试读一次，仍空就重新打开页面再来一遍（最多多花约 20 秒），
  // 还不行才当失败上报 —— 宁可多等，也别把"慢"报成"没数据"。
  let raw;
  // 重开一次分析页再读：慢号/白页靠它救（2026-12-05 实测 02 号就是这么救回来的）
  const reopenAndRead = async () => {
    try {
      await openAnalytics(page, 25000);
    } catch (_) { /* 重开失败就直接进重读，重读会把原因说清 */ }
    await page.waitForTimeout(10000);
    return await readDashboard(page, 'TikTok', { retries: 3, retryDelayMs: 2500 });
  };
  try {
    raw = await readDashboard(page, 'TikTok');
  } catch (e) {
    const msg = String((e && e.message) || e);
    // 掉登录 / 环境没网 都靠等待解决不了，直接上报（别白等 10 秒再重读一遍）
    if (/未登录|打不开|没网/.test(msg)) throw e;
    console.log(`  ⚠️ 第一次读页面失败：${msg.slice(0, 90)}`);
    console.log('  ↻ 重新打开分析页再读一次（给慢号补 10 秒渲染时间）...');
    raw = await reopenAndRead();
  }

  // 渲染门禁：只出导航条（没有指标标签）就当没读到，重开再读一次
  let unrendered = !hasMetricArea(raw.lines);
  if (unrendered) {
    console.log(`  ↻ 页面只渲染出导航（${raw.lines.length} 行，没有指标区），重开分析页再读一次...`);
    try {
      raw = await reopenAndRead();
    } catch (e) {
      const msg = String((e && e.message) || e);
      if (/未登录/.test(msg)) throw e;
      console.log(`  ⚠️ 重读失败：${msg.slice(0, 90)}`);
    }
    unrendered = !hasMetricArea(raw.lines);
    if (unrendered) console.log(`  ⚠️ 重读后仍只有 ${raw.lines.length} 行（指标区没渲染出来）`);
  }
  const rendered = !unrendered;

  console.log(`  📋 页面 ${raw.lines.length} 行, URL=${raw.url}, title=${raw.title}`);
  console.log(`  📋 前10行: ${raw.lines.slice(0, 10).join(' | ')}`);
  if (raw.lines.length > 10) console.log(`  📋 后续: ${raw.lines.slice(10, 25).join(' | ')}`);

  const stats = extractMetrics({ lines: raw.lines, metrics: METRICS, platform: 'TikTok' });
  const username = pickAtUsername(raw.lines.join('\n'), raw.url) || String(wantUser || '').replace(/^@/, '').trim();
  const insufficient = rendered && looksInsufficient(raw.lines);

  if (username) console.log(`  👤 账号: @${username}`);
  console.log(`  📊 TikTok 数据: ${JSON.stringify(stats)}`);
  if (Object.keys(stats).length === 0) {
    if (unrendered) {
      console.log('  ⚠️ 指标区没渲染出来（只读到导航条）：页面没加载完，不是账号没数据');
    } else if (insufficient) {
      console.log('  ℹ️ 数据不足：TikTok 分析页指标显示为「--」（账号还没有可用数据，不是页面结构变了）');
    } else {
      console.log('  ⚠️ 未提取到有效数据（页面结构可能已变化），不返回任何猜测值');
    }
  }

  // 分析页永远不给粉丝/关注/获赞（Followers 页对 <100 粉的号也只给 0 + "达到 100 粉解锁"），
  // 但账号主页的资料卡一定给 —— 复用同一个环境顺路读一遍，不额外开窗口。
  const profile = username ? await scrapeProfileCounts(page, username) : null;
  // 主页明确说这个号不存在（被封/注销/改名）→ 直接报清楚，别让界面继续显示「数据不足」
  if (profile && profile.notFound) {
    const err = new Error(`@${username} 在 TikTok 上已不存在（主页显示 "Page not available"）：号被封、注销或改过用户名，不是采集问题`);
    // 带上机器可读标记：采集器主进程靠它把状态写进 account-profiles.json，账号页才会变红
    err.code = 'ACCOUNT_GONE';
    throw err;
  }
  // 主页可以进但要求人机验证 → 同样不能当成「数据不足」糊过去
  if (profile && profile.challenge) {
    const err = new Error(`@${username} 主页要求人机验证：需要人工过一次验证才能继续采集`);
    err.code = 'ACCOUNT_CHALLENGE';
    throw err;
  }
  const merged = { ...stats };
  let gotProfile = 0;
  if (profile) {
    for (const k of ['followers', 'following', 'total_likes']) {
      if (typeof profile[k] === 'number' && Number.isFinite(profile[k])) {
        merged[k] = profile[k];
        gotProfile++;
      }
    }
    if (gotProfile) {
      console.log(`  👥 主页资料: 粉丝 ${profile.followers ?? '?'} / 关注 ${profile.following ?? '?'} / 获赞 ${profile.total_likes ?? '?'}`);
    }
  } else {
    console.log('  ℹ️ 没读到主页资料（粉丝/关注/获赞），本条只报分析页的数字');
  }

  const out = Object.keys(merged).length > 0 ? merged : null;

  // ---- 「缺哪几项」必须算出来，不能只报一个 ok ----
  // 2026-11-07 实测（collect-1106.json）：11 个号里
  //   08 / 10 只拿到主页 3 项（分析页没解析出播放/点赞/评论），
  //   11 只拿到分析页 5 项（主页三项全丢），
  //   02~07、09 缺「评论」。
  // 但证据里 `partial: 0`、界面上就是一片「—」——用户只看到"丢信息"，看不到丢了几项、丢的是什么。
  // 旧口径 `partial = insufficient && gotProfile > 0` 只覆盖"分析页全空 + 主页有数"这一种，
  // 上面三种全部漏判。现在统一走 result.js 的 coverageOf（纯函数，有单测）。
  const { got, total, missing } = coverageOf(merged);
  if (missing.length) {
    console.log(`  ⚠️ 缺 ${missing.length} 项：${missing.join(', ')}（拿到 ${got}/${total}）`);
  }

  return {
    stats: out,
    username,
    // 只有「页面渲染了指标区、但一个数字都没拿到（全是 --）」才是真的数据不足
    insufficient: got === 0 && rendered,
    // 页面只出导航条、指标区压根没渲染（重读也没救回来）→ 软件/加载问题，不是账号没数据
    unrendered: got === 0 && !rendered,
    partial: got > 0 && missing.length > 0,
    missing,
  };
}
