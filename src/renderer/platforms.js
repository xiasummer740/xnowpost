/**
 * 平台注册表 —— 加一个新平台，改这一个文件 + 加一个 scraper 就够了。
 *
 * 为什么要有这个文件（2026-11-12 用户口径：「能不能增加一个页面 做 ins 平台，
 * 可能后续还会增加其它的平台」）：
 *   以前「平台」这件事散落在 8 个地方 —— constants.js 的名字/图标、
 *   collector 的 SCRAPERS 表、publisher 的 if (platform === 'tiktok')、
 *   账号页的筛选、日报页的列…… 每加一个平台都要全仓库找一遍。
 *   现在界面上所有「这个平台能做什么 / 该采哪几个指标 / 有什么坑」都从这里读，
 *   页面本身不写死任何平台名。
 *
 * ⚠️ caps 里的布尔值必须是真的：
 *   - collect  有 src/collector/scrapers/<key>.js 且进了 SCRAPERS 表 → true
 *   - publish  有 src/publisher/<key>.js 且 publishAll 里能分派 → true
 *   - warmup   调度的 warmup 分支能真的跑起来 → true
 *   - generate 内容生成不分平台（文案/视频/封面都是通用的）→ 除特殊限制外 true
 *   没接通就写 false，并在 notes 里写清"还差什么"。把没做的说成做了，
 *   用户第一次点下去就会踩空，比不做更糟。
 */

/** 能力徽章文案（界面直接用，别在模板里各写一套） */
export const CAP_LABELS = {
  collect: { on: '采集数据', off: '采集未接' },
  publish: { on: '自动发布', off: '发布未接' },
  warmup: { on: '养号', off: '养号未接' },
  generate: { on: '内容生成', off: '内容生成未接' },
  profile: { on: '资料同步', off: '资料未接' },
}

/**
 * 环境名前缀（建环境 / 定时闹钟都按它推荐名字）。
 * 2026-11-15：以前 `BrowserEnvs.vue` / `Platforms.vue` 各自写一份，加 YouTube 时
 * 只改了一处 → 「新建环境」里选不到 YouTube、默认名永远是 TK。
 */
export const ENV_PREFIX = {
  tiktok: 'TK',
  instagram: 'INS',
  youtube: 'YT',
  facebook: 'FB',
  x: 'X',
  xiaohongshu: 'XHS',
}

/** 有环境名前缀的平台（按注册表顺序）—— 建环境的下拉用它 */
export function envPlatforms() {
  return allPlatforms().filter((p) => ENV_PREFIX[p.key])
}

/**
 * 账号 → 界面上显示的完整名字（平台前缀 + 号码）。
 *
 * 2026-12-06 老板口径：「TK02 都这样带前缀」。
 * 同一个号在「账号」列显示 `02`、下一列「环境」显示 `TK02`，看着像两个东西 ——
 * 统一成带前缀的名字，整个界面一眼能对上是哪个环境。
 *
 * ⚠️ 只影响显示。`account.name`、闹钟里存的 `account` / `collectAccounts` 一个字不动，
 * 采集器和调度器靠原值匹配，动了就是全盘错位。
 *
 * @param {object|string} account 账号对象（读 name / accountName / platform），或直接给名字
 * @returns {string} 如 `TK02`、`INS01`；认不出平台或已经带前缀的原样返回
 */
export function envNameOf(account) {
  const a = account && typeof account === 'object' ? account : { name: account }
  const raw = String(
    a.name != null ? a.name : (a.accountName != null ? a.accountName : '')
  ).trim()
  if (!raw) return ''
  // 配置里的号默认就是 TikTok（各处都写 `platform || 'tiktok'`），跟着这个口径走
  const prefix = ENV_PREFIX[String(a.platform == null || a.platform === '' ? 'tiktok' : a.platform).toLowerCase()]
  // 认不出平台 / 平台没有前缀 → 原样给，别硬拼一个错的
  if (!prefix) return raw
  // 已经带了前缀的（INS01、TK02）别再叠一层
  if (raw.toLowerCase().startsWith(prefix.toLowerCase())) return raw
  return prefix + raw
}

export const PLATFORMS = {
  tiktok: {
    key: 'tiktok',
    name: 'TikTok',
    emoji: '🎵',
    color: '#FF2E5B',
    site: 'https://www.tiktok.com/tiktokstudio',
    caps: { collect: true, publish: true, warmup: true, generate: true, profile: true },
    // 采集器实际能拿到的指标（和 src/collector/scrapers/tiktok.js 的 EXPECTED 对齐）
    metrics: ['followers', 'following', 'total_likes', 'views', 'profile_views', 'likes', 'shares', 'comments'],
    collectSource: '播放/点赞/分享/主页访问来自 Studio 分析页；粉丝/关注/获赞来自账号主页资料卡',
    login: '在指纹环境里登录 tiktok.com，cookie 落在该环境的库里；「账号」页能看到登录态',
    notes: [
      '评论区数据只在账号有评论时页面才渲染，没评论时那列显示「—」属于正常，不是采集失败。',
      '账号数据不足（新号 0 播放）时分析页给「--」占位，会标成「数据不足」而不是报错。',
      '发布用 web 版上传，支持视频；图文轮播没有自动发布通道。',
    ],
  },

  instagram: {
    key: 'instagram',
    name: 'Instagram',
    emoji: '📸',
    color: '#E1306C',
    site: 'https://www.instagram.com/',
    caps: { collect: true, publish: true, warmup: true, generate: true, profile: true },
    metrics: ['followers', 'following', 'posts'],
    collectSource: '账号主页头部（粉丝 / 正在关注 / 帖子数）。播放、触达、互动要**专业账号**才有（个人号连 insights 页面都进不去），要更多数据先转专业号',
    login: '在指纹环境里登录 instagram.com；登录后 cookie 落在该环境，采集和「账号」页都靠它',
    notes: [
      '必须在「账号」页给每个 Ins 号填 username —— 采集器靠它打开 https://instagram.com/<username>/；没填会直接报错（不会拿首页信息流的数字充数）。',
      '发布两种形态都跑通了（2026-11-13 真号验证）：**视频→Reels**（Create 弹窗 → 上传 → 裁剪 → 封面 → 文案 → Share）、**多图→轮播**（一次塞 2~20 张，主页会显示成 /p/ 图集帖子）。',
      '养号已跑通：刷 Reels + 随机点赞 + 随机关注，按分钟计预算、每号时长随机，证据写 data/warmup/<日期>-instagram.json（和 TikTok 那份分开）。',
      '资料同步 + 改资料都接了：抓 头像/昵称/简介/粉丝；改的话**网页版只能改头像和简介** —— 用户名和全名 Ins 网页端根本不给改，只能去 App。',
      '**账号被停用是最常见的坑**：打开 ins 跳 /accounts/suspended 就是废号（页面会写 "associated with another account"）。脚本会明确报「已停用」，账号页也会标红点 —— 别再当成选择器问题去查。',
      '两个平台**完全隔离**：发布标记各记各的（.published vs .published-instagram.json）、养号/采集/定时都按平台分，同一条内容可以两个平台各发一次。',
      '个人号没有数据分析：想看到播放/触达/互动，得先转专业账号（scripts/ins-switch-professional.mjs，默认演练，真转要 --yes —— 推荐分发规则会跟着变）。',
    ],
    todo: [
      '专业账号的数据分析采集（要先转专业号才有页面可采）',
      '多账号轮播的顺序/首图挑选（现在按文件名 p1_01→p1_04 排）',
    ],
  },

  xiaohongshu: {
    key: 'xiaohongshu',
    name: '小红书',
    emoji: '📕',
    color: '#FF2442',
    site: 'https://creator.xiaohongshu.com/',
    caps: { collect: true, publish: false, warmup: false, generate: true, profile: false },
    metrics: ['followers', 'following', 'likes'],
    collectSource: '创作者中心概览页',
    login: '在指纹环境里登录 creator.xiaohongshu.com',
    notes: ['自动发布未接（创作服务平台上传流程需要单独适配）。'],
  },

  youtube: {
    key: 'youtube',
    name: 'YouTube',
    emoji: '▶️',
    color: '#FF0000',
    site: 'https://studio.youtube.com/',
    /**
     * 2026-11-15 更新：YT01 已登录并真机校准过发布器
     *   · `scripts/_probe-yt-studio.mjs` / `_probe-yt-upload.mjs` 把真实 DOM 打出来
     *     （旧写法里的 `#create-icon` 在新版 Studio 根本不存在）
     *   · `scripts/_verify-yt-publish-dryrun.mjs` 用公共管线演练到「公开范围 / 公开」
     *     已选中、只差最后一个「发布」按钮，截图 output/_diag/.../yt-before-publish.png
     * **2026-11-15 已真发 3 条**（/shorts/lpOw7tfCBTc、/shorts/TyObb_2dOX0、/shorts/EbAEhR-K040），
     * 发布能力从"只演练过"升级为"真发验证过"；养号（yt-warmup.mjs）同日真机跑通。
     */
    caps: { collect: true, publish: true, warmup: true, generate: true, profile: true },
    metrics: ['followers', 'views', 'likes', 'comments'],
    collectSource: 'Studio 概览 / 频道分析（subscribers 映射成 followers）',
    login: '在指纹环境里登录 studio.youtube.com；登录态由该环境的 cookies 决定',
    notes: [
      '发布走 Studio 四步向导：点 `#upload-button` 塞文件 → 标题/描述（填完读回比对）→ 选「不是面向儿童」→ NEXT ×3 → 「公开」→ 发布。演练（--dry-run）会一路走到「公开范围」并截图，只差最后一下。',
      '**内容规格**：Studio 接受竖屏视频，30 秒的竖屏内容会按 Shorts 分发（发布面板里给的就是 /shorts/ 链接）。横屏 16:9 长视频要另做一版，见 config/platforms.json 的 1920×1080 / 60–90s。',
      'YouTube 的「观看次数」是频道累计；「订阅人数」映射到 followers。0 订阅/0 观看是新频道的真实值，不是采集失败。',
      '抓资料读的是 Studio 首页指标 + 频道页头部：`@handle` 和频道名从频道页自动读（实测 `@夏天-j8o7j`），频道 id（UC…）也一起存进 profiles；读不到才需要人工填用户名。',
      '**养号 = 刷 Shorts**（`scripts/yt-warmup.mjs`）：点开 Shorts → 确认真的在播（currentTime 在走）→ 随机看 8–25 秒 → 按 ↓ 换下一条，偶尔点赞/订阅（按钮状态读回才算数）。证据写 data/warmup/<日期>-youtube.json，和 tiktok / instagram 分开。',
      '养的窗口用**最小化**（不是 park 到屏幕外）：park 下 YouTube 播放器不起播，TikTok 那边踩过同样的坑。',
    ],
    todo: [
      '真发第一条已经验证（shorts/lpOw7tfCBTc 等 3 条）',
      '横屏长视频（--format long）还没真发过',
      'YouTube 养号只刷 Shorts，还没接"搜索 → 看普通视频"这条路径',
    ],
  },

  facebook: {
    key: 'facebook',
    name: 'Facebook',
    emoji: '📘',
    color: '#1877F2',
    site: 'https://www.facebook.com/',
    caps: { collect: true, publish: false, warmup: false, generate: true, profile: false },
    metrics: ['followers', 'likes'],
    collectSource: '主页洞察（需要是主页管理员）',
    login: '在指纹环境里登录 facebook.com',
    notes: ['自动发布未接。'],
  },

  x: {
    key: 'x',
    name: 'X (Twitter)',
    emoji: '𝕏',
    color: '#0F1419',
    site: 'https://x.com/',
    caps: { collect: true, publish: false, warmup: false, generate: true, profile: false },
    metrics: ['followers', 'following'],
    collectSource: '账号主页',
    login: '在指纹环境里登录 x.com',
    notes: ['自动发布未接（X 的发帖接口有签名校验，需要走真实页面）。'],
  },
}

/** 按 key 取平台定义；未知平台给一个安全的兜底（界面别因为拼错就白屏） */
export function platformOf(key) {
  const k = String(key || '').trim().toLowerCase()
  if (PLATFORMS[k]) return PLATFORMS[k]
  // 配置里可能存着历史值（比如 'bitbrowser' 时代的脏数据），兜底成"未知平台"而不是崩
  return {
    key: k || 'unknown',
    name: k ? k[0].toUpperCase() + k.slice(1) : '未知平台',
    emoji: '📡',
    color: '#64748b',
    site: '',
    caps: { collect: false, publish: false, warmup: false, generate: true, profile: false },
    metrics: [],
    collectSource: '这个平台的采集器还没注册',
    login: '',
    notes: [`「${k || '(空)'}」不是已注册的平台：档案能存，但采集/发布都跑不了。想让这个平台能用，在 src/renderer/platforms.js 里加一条定义 + 写一个 scraper。`],
  }
}

/** 所有平台定义（按注册顺序） */
export function allPlatforms() {
  return Object.values(PLATFORMS)
}

/** 这个平台已接通的能力键（用来画徽章） */
export function capsOn(key) {
  const p = platformOf(key)
  return Object.entries(p.caps || {}).filter(([, v]) => v).map(([k]) => k)
}

/** 一句话概括某平台"现在能干什么"（平台卡副标题用） */
export function capsSummary(key) {
  const p = platformOf(key)
  const on = CAP_LABELS
  const parts = []
  for (const k of ['collect', 'publish', 'warmup']) {
    if (p.caps && p.caps[k]) parts.push(on[k].on)
  }
  return parts.length ? parts.join(' · ') : '还不能用（采集/发布/养号都没接）'
}
