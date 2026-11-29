/** 共享常量 & 工具函数 */

export const PLATFORM_NAMES = {
  tiktok: 'TikTok',
  xiaohongshu: '小红书',
  facebook: 'Facebook',
  instagram: 'Instagram',
  youtube: 'YouTube',
  x: 'X (Twitter)',
}

export const PLATFORM_EMOJI = {
  tiktok: '🎵',
  xiaohongshu: '📕',
  facebook: '📘',
  instagram: '📸',
  youtube: '▶️',
  x: '𝕏',
}

export const METRIC_LABELS = {
  followers: '粉丝',
  views: '播放',
  likes: '点赞',
  comments: '评论',
  shares: '转发',
  saves: '收藏',
  reach: '触达',
  engagement: '互动率',
  profile_views: '主页访问',
  following: '关注',
  new_followers: '新增粉丝',
  total_likes: '总获赞',
  // Instagram / Facebook 主页头部给的是「帖子数」，不是"播放"，单独一个键别混进 views
  posts: '帖子',
}

export const METRICS_ORDER = [
  'followers', 'new_followers', 'following', 'total_likes', 'posts', 'views',
  'profile_views', 'likes', 'comments', 'shares',
  'saves', 'reach', 'engagement',
]

// 2026-10-29 用户口径：「视频+图文和仅图文可以不需要」——
// 只留三种：批量生成+发布（一个闹钟一串账号）/ 仅视频 / 养号。
// 'auto'/'post' 仍然保留在 MODE_LABEL_MAP 里：老的 schedule.json 和轮次记录里还有它们，
// 读取时要能翻译成人话（只是界面上不再给入口）。
//
// 2026-11-15 加 `publish`：YouTube / Instagram 的「把积压内容发到这个平台」是独立任务
// （不生成、只发布）。界面以前没有这个模式 → 加了 publish 闹钟也**看不见**，
// 一点「保存全部」就被静默删掉（当天真丢了 4 条，含两条按平台的采集）。
export const MODE_OPTIONS = [
  { value: 'batch', label: '批量生成+发布' },
  { value: 'video', label: '仅视频' },
  { value: 'publish', label: '只发布' },
  { value: 'warmup', label: '养号' },
]

export const MODE_LABEL_MAP = {
  auto: '视频+图文', video: '仅视频', post: '仅图文', batch: '批量生成+发布', warmup: '养号', publish: '只发布',
}

/**
 * 整理旧标签时只许覆盖这些"历史默认名"。
 * 别无条件覆盖：`load()` 原来对每个 job 都写 `label = 模式名`，
 * 于是「发布（YouTube）」这种带平台的标签每次打开页面都被改成「只发布」，平台信息就丢了。
 */
export const LEGACY_MODE_LABELS = ['早间内容', '视频+图文', '仅图文', '批量生成+发布', '仅视频', '养号', '只发布']

/** 格式化数字（万/K） */
export function formatNum(n) {
  if (n == null) return '0'
  if (n >= 10000) return (n / 10000).toFixed(1) + '万'
  if (n >= 1000) return (n / 1000).toFixed(1) + 'K'
  return String(n)
}

/** 日报 diff 方向箭头 */
export function diffArrow(c, p) { return c >= p ? '↑' : '↓' }

/** 日报 diff 格式值 */
export function diffFmt(c, p) {
  const d = Math.abs(c - p)
  if (d >= 10000) return (d / 10000).toFixed(1) + '万'
  if (d >= 1000) return (d / 1000).toFixed(1) + 'K'
  return String(d)
}
