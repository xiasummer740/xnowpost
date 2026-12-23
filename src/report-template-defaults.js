/**
 * 推送到 Telegram 的日报文案 —— 默认值 + 渲染 + 读写。
 *
 * 2026-12-17（老板口径「内容不要写死预填，用户后续可以自己修改」）：
 * 以前这段文案整段写死在 electron/main.js 的 pushReport handler 里
 * （`📊 {brand} 数据日报 · {date}` / 指标简称 粉/播/赞/评/转/主页/触达/互动 / 分隔线），
 * 用户在界面上一个字都改不了 —— 想改「粉」成「粉丝」只能找我改代码。
 * 现在默认值挪到这里，页面「账号日报」底部可以改，存 config/report-template.json。
 *
 * 只认纯文本：Telegram 的 Markdown 少一个 `*` 就整条发不出去，不值得。
 */

export const REPORT_TEMPLATE_REL = 'config/report-template.json';

/** 日报里会出现的指标（顺序 = 页面上输入框的顺序） */
export const REPORT_METRIC_KEYS = [
  'followers', 'views', 'likes', 'comments', 'shares', 'profile_views', 'reach', 'engagement',
];

/** 指标的中文名（页面上给输入框做标签用，不进日报正文） */
export const REPORT_METRIC_NAMES = {
  followers: '粉丝',
  views: '播放',
  likes: '点赞',
  comments: '评论',
  shares: '转发',
  profile_views: '主页访问',
  reach: '触达',
  engagement: '互动',
};

/** 出厂文案。用户改过的字段存到 config/report-template.json，没改的继续吃这里 */
export const DEFAULT_REPORT_TEMPLATE = {
  // 可用占位符：{brand} 品牌名 / {date} 日期 / {time} 采集时间（没采过就是空）
  title: '📊 {brand} 数据日报 · {date}{time}',
  divider: '━━━━━━━━━━━━━━━━━━━━━━━━',
  // 可用占位符：{account} 账号名 / {username} 昵称（没有就是空）
  accountLine: '👤 {account}{username}',
  // 平台行里各项指标之间的分隔符
  metricJoin: ' | ',
  metricLabels: {
    followers: '粉',
    views: '播',
    likes: '赞',
    comments: '评',
    shares: '转',
    profile_views: '主页',
    reach: '触达',
    engagement: '互动',
  },
};

/** 平台图标 —— 这些字符也是"展示给客户看的"，跟文案同属一类，一起可改 */
export const DEFAULT_PLATFORM_EMOJI = {
  tiktok: '🎵',
  xiaohongshu: '📕',
  facebook: '📘',
  instagram: '📸',
  youtube: '▶️',
  x: '𝕏',
};

const str = (v, d) => (typeof v === 'string' && v.trim() ? v : d);

/** 把用户存的值补齐成一份能直接用的模板（坏字段各自回落默认，不影响别的字段） */
export function normalizeReportTemplate(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const labels = src.metricLabels && typeof src.metricLabels === 'object' ? src.metricLabels : {};
  const out = {
    title: str(src.title, DEFAULT_REPORT_TEMPLATE.title),
    divider: typeof src.divider === 'string' ? src.divider : DEFAULT_REPORT_TEMPLATE.divider,
    accountLine: str(src.accountLine, DEFAULT_REPORT_TEMPLATE.accountLine),
    metricJoin: typeof src.metricJoin === 'string' && src.metricJoin ? src.metricJoin : DEFAULT_REPORT_TEMPLATE.metricJoin,
    metricLabels: {},
  };
  // 分隔线允许清空（设成空字符串就真的不出分隔线），所以这里只挡非字符串
  for (const k of REPORT_METRIC_KEYS) {
    out.metricLabels[k] = str(labels[k], DEFAULT_REPORT_TEMPLATE.metricLabels[k]);
  }
  return out;
}

/** 万/K 缩写：日报里 12345 → 1.2万 */
function humanNum(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return String(n);
  if (v >= 10000) return `${(v / 10000).toFixed(1)}万`;
  if (v >= 1000) return `${(v / 1000).toFixed(1)}K`;
  return String(v);
}

function fill(tpl, vars) {
  return String(tpl).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
}

/**
 * 拼出推给 Telegram 的那段文本。
 *
 * @param {object}   opt
 * @param {object}   opt.accounts   { 账号: { 平台: { stats:{}, yesterday:{} } } }
 * @param {object}   [opt.meta]     账号 → 昵称
 * @param {string}   [opt.brand]    品牌名（我的业务里填的）
 * @param {string}   [opt.date]     日期
 * @param {string}   [opt.time]     采集时间（页头那个）
 * @param {object}   [opt.template] 用户模板（不传走默认）
 * @param {object}   [opt.platformNames] 平台 → 显示名
 * @param {object}   [opt.platformEmoji] 平台 → 图标
 * @returns {string}
 */
export function renderDailyReportText(opt = {}) {
  const t = normalizeReportTemplate(opt.template);
  const accounts = opt.accounts && typeof opt.accounts === 'object' ? opt.accounts : {};
  const meta = opt.meta && typeof opt.meta === 'object' ? opt.meta : {};
  const emojiMap = { ...DEFAULT_PLATFORM_EMOJI, ...(opt.platformEmoji || {}) };
  const nameMap = opt.platformNames || {};

  const lines = [];
  if (t.divider) lines.push(t.divider);
  lines.push(fill(t.title, {
    brand: opt.brand || '',
    date: opt.date || '',
    time: opt.time ? ` 🕐${opt.time}` : '',
  }));
  if (t.divider) lines.push(t.divider);
  lines.push('');

  const accCount = Object.keys(accounts).length;
  for (const [account, platforms] of Object.entries(accounts)) {
    // 只有一个号时不用重复写账号名（跟老日报一致）
    if (accCount > 1) {
      const user = meta[account] || '';
      lines.push(fill(t.accountLine, {
        account,
        username: user ? ` · ${user}` : '',
      }));
    }
    for (const [platform, pd] of Object.entries(platforms || {})) {
      const emoji = emojiMap[platform] || '📡';
      const name = nameMap[platform] || platform;
      const parts = [`${emoji} ${name}`];
      const stats = pd && pd.stats ? pd.stats : {};
      const yest = pd && pd.yesterday ? pd.yesterday : {};
      for (const [metric, value] of Object.entries(stats)) {
        const label = t.metricLabels[metric] || metric;
        const val = humanNum(value);
        if (yest[metric] !== undefined) {
          const diff = Number(value) - Number(yest[metric]);
          const arrow = diff >= 0 ? '↑' : '↓';
          parts.push(`${label} ${val} ${arrow}${humanNum(Math.abs(diff))}`);
        } else {
          parts.push(`${label} ${val}`);
        }
      }
      lines.push(parts.join(t.metricJoin));
    }
  }
  lines.push('', t.divider || '');
  return lines.join('\n').replace(/\n+$/, '');
}
