/**
 * TikTok 主页资料读取（唯一实现）。
 *
 * 为什么单独抽一个模块（2026-12-20）：
 *   「抓资料」(`scripts/tk-profile-sync.mjs`) 和「改资料」(`scripts/tk-profile-edit.mjs`)
 *   都要回答同一个问题 —— 这个号现在主页上是什么样子。原来两边各写一份：
 *     · sync 里已经有 `avatarJsonOf()`（SSR JSON 的 avatarLarger 才是权威头像）
 *     · edit 里 `readProfilePage()` 还只读 DOM 的 `img[class*="ImgAvatar"]`
 *   于是 1.13.142 修好了「抓资料抓回旧头像」，可「改资料」那条路照样把过期 CDN 地址
 *   写进 `account-profiles.json`，界面上就是「改成功了头像却没变」。
 *   两份实现必然漂移，所以合成一份：页面里跑的逻辑 + 「哪一步算看到了」的判据都放这里。
 *
 * 约定：`PROFILE_EXTRACT` 会被 Playwright 序列化丢进浏览器执行，
 * 因此它**必须是自包含的**（不能引用模块外的任何变量、函数、常量）。
 */

/** 页面里跑的提取逻辑（尽量多套选择器，TikTok 改版频繁） */
export const PROFILE_EXTRACT = () => {
  const txt = (sel) => {
    const el = document.querySelector(sel);
    return el ? (el.textContent || '').trim() : '';
  };
  const img = (sel) => {
    const el = document.querySelector(sel);
    return el ? (el.getAttribute('src') || el.getAttribute('data-src') || '').trim() : '';
  };
  /**
   * 主页外链的 href 原文（解包/过滤在页面外用 src/profile-link.js 做，别在页面里再写一份）。
   * 只认简介那块和它旁边，全站导航里也有 a[href^=http]，抓进来就是错的。
   */
  const linkHrefOf = () => {
    const href = (el) => (el ? (el.getAttribute('href') || '').trim() : '');
    const direct = document.querySelector('a[data-e2e="user-link"]');
    if (direct) return href(direct);
    const bio = document.querySelector('[data-e2e="user-bio"]');
    if (bio) {
      const inBio = bio.querySelector('a[href]');
      if (inBio) return href(inBio);
      const box = bio.parentElement || bio;
      for (const a of box.querySelectorAll('a[href]')) {
        const h = href(a);
        if (/^https?:\/\//i.test(h) || /^\/link\//i.test(h)) return h;
      }
    }
    // 兜底：TikTok 自己的跳转页只会出现在主页链接位，不会出现在导航里
    for (const a of document.querySelectorAll('a[href]')) {
      const h = href(a);
      if (/tiktok\.com\/link\/v2|^\/link\/v2/i.test(h)) return h;
    }
    return '';
  };
  /**
   * 链接位到底看没看到（bio 区或链接元素在）
   * —— 用来区分「这个号没挂链接」和「页面还没渲染出来」：
   * 前者可以把旧值清掉，后者清掉就是凭空抹掉老板已经填好的网址。
   */
  const linkSeenOf = () => !!document.querySelector('a[data-e2e="user-link"], [data-e2e="user-bio"]');
  /**
   * 主页计数的**权威来源**：SSR JSON 的 `userInfo.stats`（2026-12-20 第二轮）。
   *
   * 为什么不能只读 DOM：`[data-e2e="followers-count"]` 是异步渲染的，改完资料那几秒
   * 经常还是空文本 → 老规矩「元素在、文本空 → 清空；元素不在 → 保留旧值」，
   * 于是界面永远停在上一轮的数字。
   * 实测（TK04，2026-12-20 22:40 改完资料后直连抓 SSR）：
   *   页面 JSON `stats` 的 followerCount / followingCount / heartCount 三数齐全且为最新；
   *   软件里同时刻写的是粉丝和赞对、关注数偏小 —— 就是 DOM 读歪的。
   * JSON 是服务端渲染，页面一打开就带着这三个数，比 DOM 稳得多。
   */
  const statsJsonOf = () => {
    try {
      const el = document.getElementById('__UNIVERSAL_DATA_FOR_REHYDRATION__');
      if (!el || !el.textContent) return null;
      const scope = (JSON.parse(el.textContent) || {}).__DEFAULT_SCOPE__ || {};
      const detail = scope['webapp.user-detail'] || {};
      const info = detail.userInfo || {};
      const user = info.user || detail.user || {};
      // 归属校验同 avatarJsonOf：拿别人的数记成自己的，比空着更糟
      const uid = String(user.uniqueId || '').toLowerCase();
      const me = ((location.pathname.match(/\/@([^/?#]+)/) || [])[1] || '').toLowerCase();
      if (uid && me && uid !== me) return null;
      /**
       * `statsV2` 有时是空对象（复审 P1-6）：直接 `statsV2 || stats` 会让空对象盖掉完整的 stats，
       * 于是三个数全空、keepCount 一路回落到旧值 —— 那就白改了。非空才用。
       */
      const s =
        (info.statsV2 && Object.keys(info.statsV2).length ? info.statsV2 : null) || info.stats || {};
      const num = (v) => {
        const n = Number(v);
        return Number.isFinite(n) && n >= 0 ? String(n) : '';
      };
      const out = {
        followers: num(s.followerCount),
        following: num(s.followingCount),
        likes: num(s.heartCount !== undefined && s.heartCount !== null ? s.heartCount : s.heart),
      };
      return out.followers || out.following || out.likes ? out : null;
    } catch (_) {
      return null;
    }
  };
  /**
   * 头像的**权威来源**：页面内嵌 JSON 的 avatarLarger（2026-12-20 新增）。
   *
   * 病根：TikTok 换过头像后，SPA 里那个 <img> 的 src 还指着**旧图**的 CDN 地址。
   * 实测 TK01（2026-12-20）：
   *   · DOM 的 img 指向旧 CDN 域名与旧签名路径 → 下载下来是更早一版头像（旧哈希、字节数偏小），
   *     不是主页上当前那张
   *   · 页面 JSON 的 `avatarLarger` 指向新 CDN 域名与签名路径 → 下载下来才是当前头像
   * 所以「抓资料」永远抓回同一个旧哈希，界面看着就是「头像没变」。
   */
  const avatarJsonOf = () => {
    // ① 首选：首屏 SSR JSON 的 webapp.user-detail.userInfo.user.avatarLarger
    //    · 用 script.textContent 而不是整页 innerHTML —— 轮询最坏 25 次，整页序列化太重
    //    · 必须做**归属校验**：页面里别的用户（推荐位/视频作者）也带 avatarLarger，
    //      拿错人的话会把别人的哈希记成自己的「当前头像」，之后所有「被换回」判定全失真
    try {
      const el = document.getElementById('__UNIVERSAL_DATA_FOR_REHYDRATION__');
      if (el && el.textContent) {
        const scope = (JSON.parse(el.textContent) || {}).__DEFAULT_SCOPE__ || {};
        const detail = scope['webapp.user-detail'] || {};
        const user = (detail.userInfo && detail.userInfo.user) || detail.user || {};
        const uid = String(user.uniqueId || '').toLowerCase();
        // 用 URL 路径判「这是不是本页那个人」，**不要**从 DOM 的 user-subtitle 取：
        // 认证号/企业号那里会渲染成 `@handle · 官方账号` 这类复合文本，
        // 一比就恒不相等 → 头像永远退回 DOM 旧图，bug 原样复活（复审 P0）
        const me = ((location.pathname.match(/\/@([^/?#]+)/) || [])[1] || '').toLowerCase();
        if (uid && me && uid !== me) {
          console.log(`     ⚠️ SSR JSON 的 uniqueId(${uid}) 与本页(${me}) 不符 → 不用这张头像`);
          return '';
        }
        const pick = user.avatarLarger || user.avatarMedium || user.avatarThumb || '';
        if (pick) return pick;
      }
    } catch (_) {
      /* 结构变了就走下面的兜底 */
    }
    // ② 兜底：正则（只在 SSR JSON 取不到时用）
    try {
      const html = document.documentElement.innerHTML || '';
      const m =
        html.match(/"avatarLarger":"([^"]+)"/) ||
        html.match(/"avatarMedium":"([^"]+)"/) ||
        html.match(/"avatarThumb":"([^"]+)"/);
      if (!m) return '';
      return m[1]
        .replace(/\\u002F/gi, '/')
        .replace(/\\u0026/gi, '&')
        .replace(/\\u003D/gi, '=')
        .replace(/\\u003A/gi, ':')
        .replace(/\\\//g, '/');
    } catch (_) {
      return '';
    }
  };
  // 头像：data-e2e="user-avatar" 是一个空 div，真正的 <img> 在里面；
  // 实测最靠谱的是 class 里带 ImgAvatar 的 299px 大图，其次 user-avatar。
  const avatar =
    img('img[class*="ImgAvatar"]') ||
    img('img.user-avatar') ||
    img('[data-e2e="user-avatar"] img') ||
    img('img[src*="tiktokcdn"]');
  // 算一次，下面 avatarLoaded 与 return 复用（正则整页 HTML，别反复调）
  const avatarJson = avatarJsonOf();
  return {
    url: location.href,
    nickname: txt('[data-e2e="user-title"]'),
    handle: txt('[data-e2e="user-subtitle"]'),
    avatar,
    // 权威头像地址（页面 JSON）；拿不到时为空串，退回上面的 DOM 值
    avatarJson,
    // 权威计数（页面 JSON 的 userInfo.stats）；拿不到为 null，退回 DOM 文本
    statsJson: statsJsonOf(),
    // 头像是不是真的加载出来了（页面上没加载完时 src 可能还在、尺寸还是 0）
    // JSON 里已经有头像地址也算加载好了 —— 否则 DOM 那张旧图一"加载完"，
    // 轮询就提前 break，永远等不到新图（2026-12-20）
    avatarLoaded: (() => {
      const el = document.querySelector('img[class*="ImgAvatar"]') || document.querySelector('img.user-avatar');
      return !!(el && el.naturalWidth >= 40) || !!avatarJson;
    })(),
    following: txt('[data-e2e="following-count"]'),
    followers: txt('[data-e2e="followers-count"]'),
    likes: txt('[data-e2e="likes-count"]'),
    /**
     * 这三个计数元素在不在（2026-12-20）。
     * 用来区分两种情况，否则没法判断空值该不该覆盖旧数据：
     *   · 元素在、文本空 → 平台把这个数字藏了（隐私设置）→ 就该把旧值清掉
     *   · 元素根本不在 → 页面还没渲染完 / 抓早了 → 必须保留上一轮的有效值
     */
    countsSeen: {
      followers: !!document.querySelector('[data-e2e="followers-count"]'),
      following: !!document.querySelector('[data-e2e="following-count"]'),
      likes: !!document.querySelector('[data-e2e="likes-count"]'),
    },
    bio: txt('[data-e2e="user-bio"]'),
    linkHref: linkHrefOf(),
    linkSeen: linkSeenOf(),
    verified: !!document.querySelector(
      '[data-e2e="user-title"] [class*="Verify"], [class*="verified-badge"], svg[class*="verify"]',
    ),
    // 是否踩到了登录墙 / 验证码
    blocked: /log in to tiktok|verify to continue|captcha|拖动|滑动/.test(
      (document.body.innerText || '').toLowerCase(),
    ),
  };
};

/**
 * 读一次主页资料。
 * 返回 null 表示页面还没准备好（调用方自己决定重试），字段口径见 PROFILE_EXTRACT。
 */
export async function readProfileData(page) {
  if (!page) return null;
  return page.evaluate(PROFILE_EXTRACT).catch(() => null);
}

/**
 * 这一页的**头像地址该用哪个**：SSR JSON 优先，DOM 兜底。
 * 「抓资料」和「改资料」都走这一句，别再让两边各自拼 `data.avatarJson || data.avatar`。
 */
export function avatarUrlOf(data) {
  if (!data) return '';
  return String(data.avatarJson || data.avatar || '').trim();
}

/**
 * 判断「头像换没换」时，**两边必须用同一把尺子**（2026-12-20 复审 P1）。
 *
 * 坑：DOM 里 `img[class*=ImgAvatar]` 的 src 是 299px 缩略图
 * （`…cropcenter:100:100.webp`），SSR JSON 的 `avatarLarger` 是
 * `…cropcenter:1080:1080.jpeg` —— **同一张图，两条路径本来就不一样**。
 * 一边取 JSON、另一边只有 DOM 时按 URL 直接比，编译出来的结论是「换了」，
 * 于是每次改资料都会误报「头像已生效」，接着下载回来的哈希又和本地一样 →
 * 反手报「可能没换成功」。旧版两边都取 DOM，所以这个问题是本轮改口径才出现的。
 *
 * 规则：两边都有 JSON 就比 JSON；否则两边都有 DOM 就比 DOM；
 * 口径凑不齐就返回两个空串 —— 调用方据此判「没变」，把结论交给内容哈希兜底。
 */
export function comparableAvatarUrls(beforeData, afterData) {
  const b = beforeData || {};
  const a = afterData || {};
  if (b.avatarJson && a.avatarJson) {
    return [String(b.avatarJson).trim(), String(a.avatarJson).trim()];
  }
  if (b.avatar && a.avatar) {
    return [String(b.avatar).trim(), String(a.avatar).trim()];
  }
  return ['', ''];
}

/**
 * 计数/昵称取值的规矩（2026-12-20，复审 P1-2 的出口）：
 *   · 抓到值 → 用新值
 *   · 元素在、文本空 → 平台把这个数藏了（隐私设置）→ 清空旧值，别一直挂陈数据
 *   · 元素不在 → 页面还没渲染完 / 抓早了 → 保留上一轮的有效值
 */
export function keepCount(prev, data, key) {
  /**
   * 取值优先级（2026-12-20 第二轮）：SSR JSON 的 stats → DOM 文本 → 旧值。
   * JSON 有值就一定是这一页的真值，不必再看 DOM 那一半渲染。
   */
  const fromStats = data && data.statsJson ? String(data.statsJson[key] || '').trim() : '';
  const v = fromStats || (data ? String(data[key] || '').trim() : '');
  if (v) return v;
  const seen = !!(data && data.countsSeen && data.countsSeen[key]);
  return seen ? '' : (prev && prev[key]) || '';
}
