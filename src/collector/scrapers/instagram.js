import { readDashboard, extractMetrics, pickAtUsername, sumPostCounts } from './common.js';

/**
 * Instagram 账号指标
 *
 * 修正（P2-14）：原实现直接抓 https://www.instagram.com/ 首页信息流，
 * 把推荐帖子的点赞/播放数当成"账号指标"。这里改为：
 *   1. 优先用配置里的 username 打开自己的主页；
 *   2. 没有 username 时从侧边栏找"个人主页"入口；
 *   3. 找不到主页就**明确报错**，绝不拿首页信息流的数字充数；
 *   4. 解析范围只限主页头部（粉丝/关注/帖子），且用 header 文本而不是整页。
 */
const METRICS = {
  followers: ['粉丝', '关注者', 'Followers'],
  following: ['正在关注', '关注中', 'Following'],
  posts: ['帖子', 'Posts', '篇'],
};

/**
 * 读最近几条帖子的**公开互动数据**（点赞 / 评论）。
 *
 * 为什么需要（2026-11-13）：Ins **个人号没有任何分析后台**（实测 /account/insights/、
 * /professional_dashboard/ 全是 404，要专业号才有），主页只能给"粉丝/关注/帖子数"三个数字 ——
 * 日报里 Ins 那几列几乎全是「—」。
 * 但帖子详情页上是**公开可见**的：「1,234 likes」「12 comments」（0 赞时是
 * "Be the first to like this"）。所以顺路打开最近 N 条帖子把它们读出来，
 * 汇总成账号级的 likes / comments —— 这是个人号能拿到的**全部**互动数据了。
 *
 * 代价：每条帖子多开 3~4 秒。默认只读 3 条（够看趋势，又不至于把采集拖太久）。
 */
const READ_POST_STATS = () => {
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  // 帖子详情页很长（正文+评论），只截前面会漏掉点赞区，这里放 6000 字
  const body = norm(document.body?.innerText || '').slice(0, 6000);

  /**
   * 0 赞 0 评的帖子，Ins **不显示 "0 likes"** —— 互动区整块是空的，
   * 只在评论位置写一句 `No comments yet. Start the conversation.`
   * （2026-11-13 实测新发的两条帖子就是这样，第一版判据全给了"未知"）。
   *
   * 所以判"0 还是没采到"的关键是：**互动区到底渲染了没有**。
   *   · 出现 "No comments yet" / "Add a comment" / "N comments" / "X ago" 之一 → 渲染好了；
   *     这时没有 "N likes" 文案 → 就是 0 赞（真实值，可以入库）。
   *   · 一个都没有 → 页面还没渲染好，返回 null（留给上层重试/留空），**绝不编 0**。
   */
  const rendered = /no comments yet|add a comment|[\d.,]+[KMB]?\s+comments?\b|\d+\s+(second|minute|hour|day|week)s?\s+ago/i.test(body);

  let likes = null;
  if (/be the first to like this/i.test(body)) likes = 0;
  else {
    let m = body.match(/([\d.,]+[KMB]?)\s+likes?\b/i);
    if (!m) m = body.match(/\band\s+([\d.,]+[KMB]?)\s+others?\b/i);
    if (!m) m = body.match(/liked by[^.]{0,80}?([\d.,]+[KMB]?)/i);
    if (m) likes = m[1];
    else if (rendered) likes = 0;     // 互动区在、但没有赞数 → 真的 0 赞
  }

  let comments = null;
  if (/no comments yet/i.test(body)) comments = 0;
  else {
    let m2 = body.match(/view all\s+([\d.,]+[KMB]?)\s+comments?/i);
    if (!m2) m2 = body.match(/([\d.,]+[KMB]?)\s+comments?\b/i);
    if (m2) comments = m2[1];
    else if (rendered && /add a comment/i.test(body)) comments = 0;
  }

  const timeAgo = (body.match(/(\d+)\s+(second|minute|hour|day|week)s?\s+ago/i) || [])[0] || '';
  return { likes, comments, timeAgo, rendered, snippet: body.slice(0, 160) };
};

async function scrapeRecentPosts(page, user, limit = 3) {
  const out = [];
  if (!user) return out;
  // 从主页拿最近几条帖子的链接
  const links = await page.evaluate((n) => {
    const seen = new Set();
    const res = [];
    for (const a of document.querySelectorAll('a[href*="/p/"], a[href*="/reel/"]')) {
      const href = a.getAttribute('href') || '';
      const key = (href.match(/\/(?:p|reel)\/([A-Za-z0-9_-]+)/) || [])[1];
      if (!key || seen.has(key)) continue;
      const r = a.getBoundingClientRect();
      if (r.width < 20 || r.height < 20) continue;
      seen.add(key);
      res.push({ key, href });
      if (res.length >= n) break;
    }
    return res;
  }, limit).catch(() => []);

  for (const l of links) {
    try {
      await page.goto(`https://www.instagram.com${l.href}`, { waitUntil: 'domcontentloaded', timeout: 20000 });  // href 自带 ?hl=en
      /**
       * 轮询读：帖子详情是客户端渲染，2.6 秒常常还看不到点赞区
       * —— 第一版固定等 2.6 秒，结果 2 条帖子全是「赞 未知」。
       * 现在最多等 4 轮 × 1.6 秒，读到 likes 或 comments 就收。
       */
      let st = null;
      for (let attempt = 0; attempt < 5; attempt++) {
        await page.waitForTimeout(1600);
        st = await page.evaluate(READ_POST_STATS).catch(() => null);
        if (st && (st.likes !== null || st.comments !== null)) break;
      }
      if (!st) continue;
      if (st.likes === null && st.comments === null) {
        console.log(`  · 帖子 ${l.key} 没读到点赞/评论（页面片段: ${String(st.snippet || '').slice(0, 80)}）`);
      }
      out.push({ code: l.key, likes: st.likes, comments: st.comments, timeAgo: st.timeAgo });
    } catch (_) { /* 单条失败不影响整体 */ }
  }
  return out;
}

export async function scrapeInstagram(page, opts = {}) {
  const user = String(opts.username || '').replace(/^@/, '').trim();

  try {
    await page.goto(user ? `https://www.instagram.com/${encodeURIComponent(user)}/?hl=en` : 'https://www.instagram.com/?hl=en', {
      waitUntil: 'domcontentloaded',
      timeout: 20000,
    });
  } catch (e) {
    console.log('  ⚠️ Instagram 加载超时，跳过');
    return null;
  }

  await page.waitForTimeout(5000);

  // 未登录会被重定向到 /accounts/login/ → readDashboard 直接抛错
  await readDashboard(page, 'Instagram');

  /**
   * 账号状态检查（2026-11-13 补）：
   * 被停用的号打开会跳到 /accounts/suspended，页面照样有内容，
   * 但头部里没有粉丝/帖子 —— 以前会被报成「页面结构可能已变化」，
   * 于是所有排查都跑偏到选择器上。停用就明说停用，别的处置（申诉/换号）。
   */
  const pageState = await page.evaluate(() => {
    const body = String(document.body?.innerText || '');
    return {
      url: location.href,
      suspended: /\/accounts\/suspended|We suspended your account|Your account has been suspended|account has been disabled/i.test(location.href + ' ' + body),
      challenge: /\/challenge|\/two_factor|confirm it'?s you|verify your account/i.test(location.href + ' ' + body),
    };
  }).catch(() => ({}));

  if (pageState.suspended) {
    throw new Error('Instagram 账号已被停用（跳到 /accounts/suspended）：这个号发不了也养不了，'
      + '需要到网页端点 Request review 申诉，或换号。不是采集器/选择器的问题');
  }
  if (pageState.challenge) {
    throw new Error('Instagram 要求人工验证（/challenge）：先在这个环境里手动过验证，再采集');
  }

  if (!user) {
    // 首页信息流 ≠ 账号数据，必须定位到自己的主页
    const href = await page.evaluate(() => {
      const links = Array.from(document.querySelectorAll('a[href]'));
      const hit = links.find(el => {
        const label = el.getAttribute('aria-label') || '';
        const text = el.textContent || '';
        return /个人主页|profile/i.test(label) || /个人主页|profile/i.test(text);
      });
      if (!hit) return '';
      try {
        return new URL(hit.getAttribute('href'), location.origin).pathname;
      } catch (e) {
        return '';
      }
    });

    if (!href) {
      throw new Error('Instagram 未能在配置里找到该账号的 username，也无法自动定位"个人主页"入口：为避免把首页信息流的数字当成账号指标，本次不返回数据（请在配置页填写 username）');
    }

    await page.goto(`https://www.instagram.com${href}`, { waitUntil: 'domcontentloaded', timeout: 20000 });
    await page.waitForTimeout(4000);
  }

  // ⚠️ 2026-11-12：这里原来是「等 5 秒 → 读一次 header」。
  //    实测 3 个刚登录的新号里，1 个采到了（followers 2）、1 个一条都读不到、1 个三项全 0。
  //    读不到的那个不是没登录（cookie 里有 sessionid），是**主页头部还没渲染完**，
  //    固定 5 秒对慢号不够。改成轮询：每 1.5 秒读一次，最多 20 秒，读到数字就收工。
  //    同时把 header 前几行打出来 —— 读不到时能立刻看出是"页面空"还是"结构变了"。
  let state = { url: '', text: '' };
  let lines = [];
  let stats = {};
  for (let attempt = 1; attempt <= 13; attempt++) {
    state = await page.evaluate(() => {
      const header = document.querySelector('main header') || document.querySelector('header');
      return { url: location.href, text: header ? header.innerText : '' };
    }).catch(() => ({ url: '', text: '' }));

    lines = String(state.text || '')
      .split('\n')
      .map(s => s.trim())
      .filter(Boolean)
      .slice(0, 40);

    stats = lines.length
      ? extractMetrics({ lines, metrics: METRICS, platform: 'Instagram', zoneLines: 40 })
      : {};

    if (Object.keys(stats).length > 0) break;
    if (attempt === 1) {
      console.log(`  📋 Instagram 主页头部 ${lines.length} 行，前 8 行: ${lines.slice(0, 8).join(' | ') || '(空)'}`);
    }
    if (attempt < 13) await page.waitForTimeout(1500);
  }

  if (!/instagram\.com\/[^/?#]+\/?/.test(state.url) || /\/(explore|reels|direct|accounts)\//.test(state.url)) {
    console.log(`  ⚠️ Instagram 当前页面不是账号主页: ${state.url}`);
  }

  if (lines.length === 0) {
    throw new Error('Instagram 未能读取账号主页头部（页面结构可能已变化）：为避免编造指标，本次不返回数据');
  }

  const username = user ? `@${user}` : pickAtUsername('', state.url);

  console.log(`  📊 Instagram 数据: ${JSON.stringify(stats)}`);
  if (Object.keys(stats).length === 0) {
    console.log('  ⚠️ 未提取到有效数据（头部有内容但没配上数字，可能是新号还没粉丝/帖子区块）');
    console.log(`  📋 头部前 8 行: ${lines.slice(0, 8).join(' | ')}`);
  }

  /**
   * 顺路读最近几条帖子的公开互动数（点赞/评论）。
   * Ins 个人号没有分析后台，这两项是**唯一**能拿到的互动数据；
   * 拿不到就留空（不编 0），让日报显示「—」。
   */
  let recentPosts = [];
  try {
    const wantPosts = Number(opts.recentPosts) >= 0 ? Number(opts.recentPosts) : 3;
    if (wantPosts > 0 && user) {
      recentPosts = await scrapeRecentPosts(page, user, wantPosts);
      if (recentPosts.length) {
        // 互动数是页面原文（'2.3K' / '1,234' / '12'），必须按后缀换算：
        // 旧写法删掉 K/M/B 再 parseFloat，'2.3K' 变成 2.3 —— 1.2 万赞记成 1 赞。
        const likeAgg = sumPostCounts(recentPosts, 'likes');
        const cmtAgg = sumPostCounts(recentPosts, 'comments');
        const likeSum = likeAgg.sum;
        const cmtSum = cmtAgg.sum;
        const anyLike = likeAgg.any;
        const anyCmt = cmtAgg.any;
        // 只有真的读到了才写（「Be the first to like this」= 0 是真实值，可以写）
        if (anyLike) stats.likes = likeSum;
        if (anyCmt) stats.comments = cmtSum;
        console.log(`  ❤️ 最近 ${recentPosts.length} 条帖子：`
          + `${anyLike ? `赞 ${likeSum}` : '赞 未知'} / ${anyCmt ? `评 ${cmtSum}` : '评 未知'}`
          + `（${recentPosts.map((p) => `${p.code}:${p.likes ?? '?'}♥`).join(' ')}）`);
      }
    }
  } catch (e) {
    console.log(`  ⚠️ 读帖子互动数失败（不影响主页三项）: ${String(e.message || e).slice(0, 80)}`);
  }

  return {
    stats: Object.keys(stats).length > 0 ? stats : null,
    username,
    recentPosts,
  };
}
