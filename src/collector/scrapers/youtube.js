import { readDashboard, extractMetrics } from './common.js';

/** YouTube Studio 指标（subscribers 在返回时映射为下游统一的 followers） */
const METRICS = {
  subscribers: ['订阅者', '订阅人数', '订阅', 'Subscribers'],
  views: ['观看次数', '总观看', '观看', 'Views'],
  likes: ['点赞', 'Likes'],
  comments: ['评论', 'Comments'],
  watch_time: ['观看时长', 'Watch time'],
  videos: ['视频数', '上传', 'Videos'],
};

// 轮询参数（2026-12-10 修「YouTube 页面内容为空」）
const POLL_INTERVAL_MS = 1500;
const POLL_TIMEOUT_MS = 60000;
const MIN_CONTENT_LINES = 3;

/**
 * 页面里是否已经出现"数据卡片"。
 *
 * ⚠️ 2026-12-10 真机教训：第一次修的时候只按 **行数 ≥ 3** 判断页面就绪，
 * 结果 23:57 那轮抓到的 18 行全是左侧导航栏 ——
 * `["频道信息中心","跳过导航","问问 Studio","创建","我的频道","夏天","信息中心","内容","数据洞察",…]`
 * 导航栏一出就有 18 行，阈值直接满足，于是数据区还没渲染就读了，照样采不到东西。
 * 现在改成**看有没有指标词**：导航栏里不会出现「订阅者 / 观看次数」这些，
 * 只有数据卡片渲染出来才会同时命中多个。
 */
/**
 * 用来判断"数据卡片是否渲染出来"的指标词。
 *
 * ⚠️ 词之间**不能互相包含**：第一版写了 `'订阅者'` 又写了 `'订阅'`，
 * 于是 `"订阅者"` 一个词就命中两次，`hasStudioData('订阅者')` 返回 true，
 * 判定形同虚设（单测当场抓到了）。这里只留互不包含的完整词形。
 */
const METRIC_WORDS = [
  '订阅者', '订阅人数', 'Subscribers',
  '观看次数', '总观看', 'Views',
  '点赞', 'Likes',
  '评论', 'Comments',
  '观看时长', 'Watch time',
  '视频数', 'Videos',
];

export function hasStudioData(text) {
  if (!text) return false;
  const s = String(text);
  let hit = 0;
  for (const w of METRIC_WORDS) {
    if (s.includes(w)) {
      hit += 1;
      if (hit >= 2) return true;   // 命中两个以上才认，单个词可能是别的界面残留
    }
  }
  return false;
}

/**
 * 等 Studio 真正把内容渲染出来，再交给 readDashboard。
 *
 * 原实现 goto 完死等 6 秒就读。Studio 是纯前端应用，走代理时 6 秒往往只够骨架屏，
 * document.body.innerText 只有 0～2 行，于是被 readDashboard 判成「页面内容为空 /
 * 结构可能已变化」——同一份页再多等十几秒数据就出来了。2026-12-10 老板机器上
 * YT01 连续两轮（17:00 养号、22:31 重采）都栽在这个假阴性上，实际是多等一会儿就好。
 *
 * 被踢到 accounts.google.com 时不继续等：那是真没登录，让 readDashboard 报「未登录」。
 */
export async function waitForStudioContent(page, opts = {}) {
  const pollTimeout = Number.isFinite(opts.timeoutMs) ? opts.timeoutMs : POLL_TIMEOUT_MS;
  const pollInterval = Number.isFinite(opts.intervalMs) ? opts.intervalMs : POLL_INTERVAL_MS;
  const minLines = Number.isFinite(opts.minLines) ? opts.minLines : MIN_CONTENT_LINES;
  const deadline = Date.now() + pollTimeout;
  let lines = 0;
  let url = '';
  while (Date.now() < deadline) {
    let snap = null;
    try {
      snap = await page.evaluate(() => ({
        url: location.href,
        lines: document.body
          ? document.body.innerText.split('\n').filter((s) => s.trim()).length
          : 0,
        text: document.body ? document.body.innerText.slice(0, 20000) : '',
      }));
    } catch (_) {
      // 页面正在跳转 / 控制通道刚就绪：这一轮读空很正常，下一轮再读
    }
    if (snap) {
      lines = snap.lines || 0;
      url = snap.url || '';
      if (/accounts\.google\.com/i.test(url)) return { ok: true, lines, url, redirectToLogin: true };
      // 行数够 + 指标词出现，两个条件都满足才算渲染好
      if (lines >= minLines && hasStudioData(snap.text)) {
        return { ok: true, lines, url, redirectToLogin: false };
      }
    }
    await page.waitForTimeout(pollInterval);
  }
  return { ok: false, lines, url, redirectToLogin: false };
}

export async function scrapeYouTube(page) {
  try {
    await page.goto('https://studio.youtube.com/', {
      waitUntil: 'domcontentloaded',
      timeout: 20000,
    });
  } catch (e) {
    console.log('  ⚠️ YouTube Studio 加载超时，跳过');
    return null;
  }

  const waited = await waitForStudioContent(page);
  if (!waited.ok) {
    // 不在这里抛：让 readDashboard 走统一判定（未登录 / 没网 / 真空页）再报错
    console.log(
      `  ⚠️ YouTube Studio ${Math.round(POLL_TIMEOUT_MS / 1000)} 秒内没渲染出内容` +
        `（当前 ${waited.lines} 行${waited.url ? `，${waited.url}` : ''}），交给统一判定处理`,
    );
  } else if (waited.redirectToLogin) {
    console.log('  ⚠️ YouTube Studio 跳到了 Google 登录页，判定为未登录');
  }

  const raw = await readDashboard(page, 'YouTube');

  const data = extractMetrics({ lines: raw.lines, metrics: METRICS, platform: 'YouTube' });

  const stats = {};
  // YouTube 的 subscribers 映射到 followers（口径一致，便于日报聚合）
  if (data.subscribers !== undefined) stats.followers = data.subscribers;
  if (data.views !== undefined) stats.views = data.views;
  if (data.likes !== undefined) stats.likes = data.likes;
  if (data.comments !== undefined) stats.comments = data.comments;

  console.log(`  📊 YouTube 数据: ${JSON.stringify(stats)}`);
  if (Object.keys(stats).length === 0) {
    // 采不到数据时把页面开头几行打出来：一眼分清是"没登录（登录按钮/欢迎语）"
    // 还是"改版了关键词对不上"。2026-12-10 老板机器上 YT01 连续空数据就是靠这个定性的。
    const sample = (raw.lines || []).slice(0, 25).map((s) => String(s).trim().slice(0, 80));
    console.log(`  🔍 页面样本（共 ${(raw.lines || []).length} 行）: ${JSON.stringify(sample)}`);
    console.log('  ⚠️ 未提取到有效数据（页面结构可能已变化），不返回任何猜测值');
  }

  return Object.keys(stats).length > 0 ? stats : null;
}
