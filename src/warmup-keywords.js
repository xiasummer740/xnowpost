/**
 * 养号搜索关键词 —— 预设赛道词库 + 用户自定义。
 *
 * 为什么要有这个文件（2026-12-10，老板原话）：
 *   「关键词能不能不用命令，在软件界面上体现，用户可以自定义，你可以多预设多个选项，
 *    因为每个用户他们想要的赛道不同，关键词的需求不同可以调整，而不是命令写死的」
 *   「要适应我的网站呀涨粉呀 账号呀 https://xnow.taikon.top/」
 *
 * 以前 `scripts/tk-warmup.mjs` 里 `const SEARCH_KEYWORDS = [11 个跨境词]` 是硬编码，
 * 做美妆的用户也只能搜「跨境出海」，养出来的号兴趣标签全跑偏。
 *
 * 排序原则（老板 2026-12-10 补充）：**第一个预设必须是 XNOW 自己的业务**——
 * 这个软件是给「想涨粉的卖家/博主」用的，养出来的号要能自然带出
 * 涨粉 / 涨播放 / 起号 / 账号运营 这类话题，才可能把对的人引到 xnow.taikon.top。
 * 后面的商品赛道是给「卖货用户」选的，不是默认。
 */

/**
 * 默认词库 = XNOW 业务词。
 * 目标人群：想让 TikTok/IG/YouTube 涨粉的卖家、外贸、独立站主、内容创作者。
 * 搜这些词能让号的兴趣画像往「社媒增长」靠，而不是某个具体商品。
 */
export const DEFAULT_KEYWORDS = [
  '涨粉',
  '涨播放',
  '涨赞',
  '涨粉丝',
  'tiktok涨粉',
  'tiktok起号',
  '账号运营',
  '跨境电商',
  '跨境电商干货',
  '独立站',
  '外贸',
  '出海',
  '社媒增长',
  // 2026-12-16 老板口径：xnow 是自家站点，用自己养的号去搜自家品牌词等于自曝关联，
  // 所以从默认词库里删掉（预设 id 还叫 xnow，那是赛道名，不是搜索词）。
];

/**
 * 预设赛道。第一个是默认（老板自己的业务），后面是给不同商品赛道的用户起步用的。
 * 选中只是把词填进输入框，用户随时可以继续增删。
 */
export const KEYWORD_PRESETS = [
  {
    id: 'xnow',
    name: '默认词库',
    keywords: DEFAULT_KEYWORDS,
  },
  {
    id: 'tiktok-grow',
    name: 'TikTok 起号运营',
    keywords: [
      'tiktok起号', 'tiktok运营', 'tiktok涨粉', '怎么涨粉', '账号限流', 'tiktok带货',
      'fyp', 'viral video', 'tiktok tips', 'content creator',
    ],
  },
  {
    id: 'crossborder',
    name: '跨境电商',
    keywords: ['跨境电商', '跨境出海', 'tiktok电商', '外贸', '独立站', '亚马逊', 'shopify', 'dropshipping', 'ecommerce'],
  },
  {
    id: 'beauty',
    name: '美妆个护',
    keywords: ['美妆', '护肤', '彩妆', '美甲', '香水', 'skincare', 'makeup tutorial', 'beauty tips'],
  },
  {
    id: 'fashion',
    name: '服饰穿搭',
    keywords: ['穿搭', '女装', '男装', '包包', '鞋子', 'outfit ideas', 'streetwear', 'fashion haul'],
  },
  {
    id: 'home',
    name: '家居好物',
    keywords: ['家居好物', '收纳', '装修', '厨房好物', '清洁技巧', 'home decor', 'cleaning hacks', 'kitchen gadgets'],
  },
  {
    id: 'tech',
    name: '3C 数码',
    keywords: ['数码', '手机配件', '耳机', '充电宝', '桌面好物', 'tech gadgets', 'phone accessories', 'gadget review'],
  },
  {
    id: 'pet',
    name: '宠物用品',
    keywords: ['宠物', '猫咪', '狗狗', '宠物用品', 'cat toys', 'dog training', 'pet products', 'puppy'],
  },
  {
    id: 'fitness',
    name: '健身运动',
    keywords: ['健身', '减肥', '瑜伽', '居家锻炼', '运动装备', 'home workout', 'fitness tips', 'weight loss'],
  },
  {
    id: 'baby',
    name: '母婴玩具',
    keywords: ['母婴', '婴儿用品', '儿童玩具', '早教', 'baby products', 'kids toys', 'mom life', 'parenting hacks'],
  },
  {
    id: 'auto',
    name: '汽车用品',
    keywords: ['汽车用品', '车载好物', '改装', '洗车', 'car accessories', 'car gadgets', 'detailing'],
  },
];

/**
 * 把界面/命令行传来的字符串解析成关键词数组。
 * - 支持中英文逗号、顿号、换行、分号分隔
 * - 去空、去重、去首尾空白
 * - 单条最长 40 字（TikTok 搜索框放太长的词没意义）
 */
export function parseKeywords(raw, { max = 40 } = {}) {
  const parts = String(raw || '')
    .split(/[,，、;；\n\r]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => s.slice(0, 40));
  const seen = new Set();
  const out = [];
  for (const w of parts) {
    const k = w.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(w);
    if (out.length >= max) break;
  }
  return out;
}

/** 按 preset id 取词库；找不到返回空（调用方决定退回默认） */
export function keywordsOfPreset(id) {
  const p = KEYWORD_PRESETS.find((x) => x.id === String(id || ''));
  return p ? [...p.keywords] : [];
}
