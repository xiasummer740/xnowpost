/**
 * 账号主页的「粉丝 / 关注 / 获赞」—— Studio 分析页根本不给这三个数，
 * 但主页资料卡（`data-e2e="followers-count"` 等）一定给，而且是真实值。
 *
 * 为什么单独一个模块：采集器爬完分析页后**复用同一个浏览器环境**把主页也读一遍
 * （不额外开窗口、不多花时间），比事后再跑一遍 `tk-profile-sync.mjs` 划算。
 *
 * 只读不点：不登录、不点关注、不改任何东西。
 */

import { classifyTkAccountState } from '../../account-state.js';

/** 把 "1.2K" / "3.4M" / "1,234" / "47" / "--" 解析成数字（解析不了返回 null） */
export function parseCount(text) {
  if (text === null || text === undefined) return null;
  let s = String(text).trim().replace(/,/g, '').replace(/\s+/g, '');
  if (!s || s === '--' || s === '-' || s === '—') return null;
  const m = s.match(/^([\d.]+)\s*([KkMmBb万]?)$/);
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return null;
  const unit = m[2].toLowerCase();
  const mul = unit === 'k' ? 1e3 : unit === 'm' ? 1e6 : unit === 'b' ? 1e9 : unit === '万' ? 1e4 : 1;
  return Math.round(n * mul);
}

/** 页面里读资料卡（页面侧函数，evaluate 里跑） */
const EXTRACT_COUNTS = `(() => {
  const t = (sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    // ⚠️ 必须优先读**元素文本**：TikTok 的写法是
    //   <strong title="Followers" data-e2e="followers-count">0</strong>
    //   —— title 是"这是粉丝数"的标签，不是数字本身（2026-10-19 踩过：读 title 拿到 "Followers"）
    const v = (el.textContent || '').trim() || (el.getAttribute('title') || '').trim();
    return v || null;
  };
  // 计数优先取首屏 SSR JSON 的 userInfo.stats（2026-12-20：DOM 这三个数是异步渲染的，
  // 页面刚打开时读到空 → 采集把上一轮的值又写入一遍，账号页看着"没同步"）。
  // 归属校验和头像同一个规矩：uniqueId 必须等于本页 @handle，别把别人的数记成自己的。
  const statsOf = () => {
    try {
      const el = document.getElementById('__UNIVERSAL_DATA_FOR_REHYDRATION__');
      if (!el || !el.textContent) return null;
      const info = (((JSON.parse(el.textContent) || {}).__DEFAULT_SCOPE__ || {})['webapp.user-detail'] || {}).userInfo || {};
      const user = info.user || {};
      const uid = String(user.uniqueId || '').toLowerCase();
      // ⚠️ 这里**绝对不能**写正则字面量：整段是模板字符串，反斜杠会被吃掉，
      // 于是 match 后面剩下两个斜杠 → 变成行注释 → 整个 evaluate 语法错误 → 被 .catch 吞成 null。
      // （这段注释本身也不能出现反引号，否则同样会提前闭合模板字符串 —— 踩过两次）
      // 2026-12-23 实测：A 机 53 个号 100% 报「主页没读出粉丝/关注/获赞」，根因就是这一行。
      // 改用字符串切分，零转义、零歧义。
      const meRaw = String((location.pathname.split('/@')[1] || '')).split('/')[0].split('?')[0].split('#')[0];
      const me = meRaw.toLowerCase();
      if (uid && me && uid !== me) return null;
      const s = (info.statsV2 && Object.keys(info.statsV2).length ? info.statsV2 : info.stats) || {};
      const n = (v) => (v === null || v === undefined || String(v) === '' ? null : (Number.isFinite(Number(v)) ? String(Number(v)) : null));
      const out = {
        followers: n(s.followerCount),
        following: n(s.followingCount),
        likes: n(s.heartCount !== undefined && s.heartCount !== null ? s.heartCount : s.heart),
      };
      return out.followers || out.following || out.likes ? out : null;
    } catch (e) {
      return null;
    }
  };
  const js = statsOf();
  // 失败诊断（2026-12-23）：SSR 现在是**唯一**的数据来源 —— TikTok 已把 data-e2e 全部移除
  // （实测 407KB 真实主页里 data-e2e= 出现 0 次，followers-count/following-count/likes-count
  //  user-title/user-subtitle 全部消失）。所以失败时必须把 SSR 的状态原样带出来，
  // 否则「主页没读出」永远定不了因：是登录墙、statusCode 非 0、还是 uid 不匹配。
  const diag = (() => {
    try {
      const domHits = document.querySelectorAll('[data-e2e]').length;
      const el = document.getElementById('__UNIVERSAL_DATA_FOR_REHYDRATION__');
      if (!el || !el.textContent) return 'SSR 脚本不存在（没渲染完或被拦）· data-e2e 命中 ' + domHits;
      const d = JSON.parse(el.textContent) || {};
      const scope = d.__DEFAULT_SCOPE__ || {};
      const ud = scope['webapp.user-detail'] || {};
      const info = ud.userInfo || {};
      const s = info.statsV2 || info.stats || {};
      return 'SSR 有 · user-detail=' + (scope['webapp.user-detail'] ? '有' : '无')
        + ' · statusCode=' + (ud.statusCode === undefined ? '?' : ud.statusCode)
        + ' · uid=' + String((info.user || {}).uniqueId || '空')
        + ' · stats 键=' + Object.keys(s).length
        + ' · data-e2e 命中 ' + domHits;
    } catch (e) {
      return 'SSR 解析失败：' + String((e && e.message) || e).slice(0, 50);
    }
  })();
  return {
    followers: (js && js.followers) || t('[data-e2e="followers-count"]'),
    following: (js && js.following) || t('[data-e2e="following-count"]'),
    likes: (js && js.likes) || t('[data-e2e="likes-count"]'),
    title: (document.querySelector('[data-e2e="user-title"]')?.textContent || '').trim(),
    handle: (document.querySelector('[data-e2e="user-subtitle"]')?.textContent || '').trim(),
    // 账号在 TikTok 侧已经不存在（被封/注销/改名）时，主页正文是两套文案之一：
    //   老版 "Couldn't find this account" / 2026-12 新版 "Page not available"
    // 2026-12-05 只认老文案 → TK01 主页明明写着 "Page not available" 却判不出来，
    // 界面上还是绿的「已登录」。
    notFound: /Couldn['’]?t find this account|找不到这个账号|Page not available|This account doesn['’]?t exist|该页面不可用|账号不存在/i.test(document.body ? document.body.innerText : ''),
    // 正文前 1200 字：三个数都读不到时用它区分「要人机验证」和「单纯没加载出来」
    pageText: (document.body ? document.body.innerText : '').slice(0, 1200),
    // 失败时随日志一起打出来，见 scrapeProfileCounts 的失败分支
    diag,
    url: String(location.href || ''),
  };
})()`;

/**
 * 打开主页读三个数（粉丝/关注/获赞）
 * @returns {Promise<{followers:number|null, following:number|null, total_likes:number|null, handle:string}|null>}
 *          页面没加载出资料卡时返回 null（不抛错：采集不该因为主页慢就整轮失败）
 */
export async function scrapeProfileCounts(page, username, { attempts = 12, intervalMs = 1000 } = {}) {
  const handle = String(username || '').replace(/^@/, '').trim();
  if (!handle) return null;
  const profileUrl = `https://www.tiktok.com/@${encodeURIComponent(handle)}`;
  try {
    await page.goto(profileUrl, { waitUntil: 'commit', timeout: 25000 });
  } catch (e) {
    // 2026-12-05：一天里 02/03/05 三个号都倒在这一步（日志「主页打开超时（内核没启动）」）。
    // 内核其实在跑 —— 是 /page/goto 这次请求超时。现在先确认内核活着（它自带 60 秒节流，
    // 不会把界面开成一堆），再原样重试一次；还失败才放弃，且日志说清是"页面超时"不是"内核没起"。
    console.log(`  ⚠️ 主页第一次没打开（${handle}）：${String(e.message || e).slice(0, 90)}`);
    let alive = false;
    try {
      const { ensureFoxProfile } = await import('../foxprofile.js');
      alive = await ensureFoxProfile(page && page.base, { waitSeconds: 30 });
    } catch (_) { alive = false; }
    if (!alive) return null;
    try {
      await page.goto(profileUrl, { waitUntil: 'commit', timeout: 25000 });
      console.log(`  ♻️ 内核在跑，主页重试已打开（${handle}）`);
    } catch (e2) {
      console.log(`  ⚠️ 主页打开超时（${handle}）：${String(e2.message || e2).slice(0, 80)}`);
      return null;
    }
  }

  let raw = null;
  // evaluate 抛的错以前被 `.catch(() => null)` 一口吞掉 —— 2026-12-23 那次
  // 「53 个号 100% 读不出」的根因就是页面侧函数语法错误，却表现成「页面没数据」，
  // 查了一整天才定位。错误必须留到日志里。
  let evalErr = '';
  for (let i = 0; i < attempts; i++) {
    await page.waitForTimeout(intervalMs);
    raw = await page.evaluate(EXTRACT_COUNTS).catch((e) => {
      evalErr = String((e && e.message) || e).slice(0, 90);
      return null;
    });
    // 三个数里只要有一个读出来了就够用（新号"0 粉"也是真值）
    if (raw && (raw.followers !== null || raw.following !== null || raw.likes !== null)) break;
  }
  if (!raw || (raw.followers === null && raw.following === null && raw.likes === null)) {
    // 三个数都读不到时先问一句"这号还在不在"：2026-12-05 查了 7 个失败号，
    // 其中 5 个主页就是 "Couldn't find this account"（被封/注销/改名），
    // 而采集器只报「数据不足（-- 占位）」，人根本看不出号已经没了。
    if (raw && raw.notFound) {
      console.log(`  ⛔ 主页显示这个账号不存在（${handle}）：被封、注销或改过用户名`);
      return { notFound: true, handle };
    }
    // 不是"不存在"但三个数还是读不到 → 可能是撞了人机验证/安全验证。
    // 2026-12-05：只有判出 suspended/challenge 才能让账号页变红，否则永远是绿的「已登录」。
    const cls = classifyTkAccountState({ bodyText: raw && raw.pageText ? raw.pageText : '' });
    if (cls === 'challenge') {
      console.log(`  🔒 主页要求人机验证（${handle}）：这个号需要人工过一次验证`);
      return { challenge: true, handle };
    }
    if (cls === 'suspended') {
      console.log(`  ⛔ 主页显示这个号已停用（${handle}）`);
      return { notFound: true, handle, suspended: true };
    }
    console.log(
      `  ⚠️ 主页没读出粉丝/关注/获赞（${handle}）｜${(raw && raw.diag) || '无 SSR 诊断'}`
      + `${evalErr ? `｜evaluate 报错：${evalErr}` : ''}`
      + `｜url=${(raw && raw.url) || '?'}`
    );
    return null;
  }
  const out = {
    followers: parseCount(raw.followers),
    following: parseCount(raw.following),
    total_likes: parseCount(raw.likes),
    handle: String(raw.handle || '').replace(/^@/, '').trim(),
  };
  // 元素在但解析不出数字时把原始值打出来（免得像"什么都没发生"一样静默）
  if (out.followers === null && out.following === null && out.total_likes === null) {
    console.log(
      `  ⚠️ 主页元素读到了但解析不出数字：粉丝="${raw.followers}" 关注="${raw.following}" 获赞="${raw.likes}"`
    );
    return null;
  }
  return out;
}
