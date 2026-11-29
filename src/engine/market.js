/**
 * 市场隔离：一条视频只做一个市场（2026-11-04 用户口径）
 *
 * 用户原话：「注意海外的业务和国内的业务要放在不同的视频里，不要弄混了，还有 VPN 业务」。
 * 口头确认过的归属（2026-11-04 23:20，用户选择）：
 *   海外 = TikTok/IG/YT 涨粉·点赞·播放·评论 + 代理计划 + VPN
 *   国内 = 短视频投放 & 互动数据服务（ad_delivery）
 *
 * 为什么要在**代码**里做，而不是只在提示词里写一句：
 * 1. 模板原来把「XNOW 涨粉」和「VPN」「投放服务」三节并排，还写着"任选其一或
 *    **结合宣传**" —— 等于授权模型混讲。真实出稿里就出现过一条视频既喊涨粉又喊投放。
 * 2. 混讲不只是观感问题：国内同行看到"解锁 Netflix"会以为串台，海外观众看到
 *    "千川/扫码授权/微信支付宝"直接划走，而且两套话术的报价体系完全不同。
 *
 * 三处硬保证：
 *   A. 每条策略带 `market`（strategy.js）→ 抽到哪条就锁哪个市场；
 *   B. `buildPrompt()` 用 {MARKET_LABEL} / {MARKET_RULE} 注入**只有这个市场**的业务块
 *      + 另一个市场的禁用清单（模板里不再并列三块业务）；
 *   C. 出稿后 `marketLeak()` 扫全文字段，命中另一市场的专属词就重写一次，还命中就喊出来。
 */

/** 市场定义。business / payment 会原样进提示词，所以措辞要"可执行"而不是"介绍性"。 */
export const MARKETS = {
  overseas: {
    key: 'overseas',
    label: '海外市场',
    audience: '海外创作者、做海外平台（TikTok / Instagram / YouTube / X）账号的人',
    business:
      '全平台涨粉 / 点赞 / 播放 / 评论 / 转发（TikTok、Instagram、YouTube、X、Facebook）；'
      + '高速 VPN 网络服务（安全上网、解锁全球内容、稳定高速、多节点覆盖、支持全平台设备）；'
      + '代理计划（月费开 API、自己定价转卖给客户、赚差价）',
    payment: 'USDT 或网站下单（海外用户不用微信/支付宝，这两个词不许出现）',
    // 封面卡底部那几行（2026-11-05 用户同意按市场分两套话术）。
    // 海外是 C 端卖便宜：价格钩子 + 免密 + 最低价。
    cover: {
      soft: '想知道具体价格？继续往下看',
      cta: '立即注册 · xnow.taikon.top',
      ctaPlain: '立即注册 xnow.taikon.top',
      bottom: '秒级交付 · 无需密码 · 全网最低价',
    },
    // 给提示词用的"人话"禁用词表（forbidden 是给代码检测用的正则）
    forbiddenWords: ['千川', '星图', 'DOU+', '抖加', '视频号', '扫码授权', '微信', '支付宝', '对接同行'],
    // 只属于国内市场的词：出现即串台
    forbidden: [
      { re: /千川/, why: '国内投放生态术语' },
      { re: /星图/, why: '国内投放生态术语' },
      { re: /DOU\+|抖加|视频号/, why: '国内投放产品名' },
      { re: /扫码授权/, why: '国内投放对接口令' },
      { re: /微信|支付宝/, why: '国内支付方式' },
      { re: /同行对接|代运营对接|对接同行/, why: '国内同行话术' },
    ],
  },
  domestic: {
    key: 'domestic',
    label: '国内市场',
    audience: '国内做短视频的同行、代运营、账号主',
    business:
      '短视频投放 & 互动数据服务：普通播放铺量、营销播放（带互动、带点赞）、'
      + '自然流推广（包中位数、摊薄 CPM）、互动数据（点赞/评论/分享）、直播观场支撑、扫码授权配合',
    payment: '微信 / 支付宝 / USDT',
    // 国内是 B 端卖交付能力：**不讲便宜**（同行看到"最低价"只会来杀价），
    // 讲试单、一手、秒授权、稳定。2026-11-05 用户口径「可以」。
    cover: {
      soft: '想先小量试单？接着往下看',
      cta: '立即对接 · xnow.taikon.top',
      ctaPlain: '立即对接 xnow.taikon.top',
      bottom: '一手资源 · 24h 秒授权 · 稳定不掉',
    },
    forbiddenWords: ['VPN', '科学上网', '翻墙', '解锁全球内容', '多节点', 'IG粉', 'YT订', 'TikTok涨粉', '点赞服务'],
    // 只属于海外市场的词：出现即串台
    forbidden: [
      { re: /\bvpn\b/i, why: '海外网络服务' },
      { re: /科学上网|翻墙|机场(节点|订阅)?/, why: '海外网络服务' },
      { re: /解锁(全球|海外|Netflix|YouTube|流媒体)/i, why: 'VPN 卖点' },
      { re: /多节点|节点覆盖/, why: 'VPN 卖点' },
      { re: /\bIG\s*粉|YT\s*订|TikTok\s*涨粉|涨粉套餐|点赞服务/i, why: '海外涨粉业务' },
    ],
  },
};

/** 另一个市场的 key（用于提示词里生成"禁用清单"和日志） */
export function otherMarket(key) {
  return key === 'domestic' ? 'overseas' : 'domestic';
}

export function getMarket(key) {
  return MARKETS[key] || null;
}

export function marketKeys() {
  return Object.keys(MARKETS);
}

/**
 * 封面卡底部那几行文案（按市场）。
 * 未知/缺省一律回退海外口径 —— 海外是主力内容（6/7 策略），宁可用旧文案也不留空。
 */
export function coverCopy(marketKey) {
  const mk = getMarket(marketKey) || MARKETS.overseas;
  return mk.cover || MARKETS.overseas.cover;
}

/** 递归收集对象里所有字符串（出稿检测要看全部文字，不只是标题） */
function collectStrings(obj, out = [], path = '', depth = 0) {
  if (depth > 6 || obj == null) return out;
  if (typeof obj === 'string') {
    if (obj.trim()) out.push({ path, text: obj });
    return out;
  }
  if (Array.isArray(obj)) {
    obj.forEach((v, i) => collectStrings(v, out, `${path}[${i}]`, depth + 1));
    return out;
  }
  if (typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj)) collectStrings(v, out, path ? `${path}.${k}` : k, depth + 1);
  }
  return out;
}

/**
 * 扫一条出稿里有没有**另一个市场**的专属词。
 * @returns {Array<{field:string, term:string, why:string}>} 空数组 = 干净
 */
export function marketLeak(content, marketKey) {
  const market = getMarket(marketKey);
  if (!market) return [];
  const hits = [];
  const seen = new Set();
  for (const { path, text } of collectStrings(content)) {
    for (const rule of market.forbidden) {
      const m = text.match(rule.re);
      if (!m) continue;
      const key = `${path}|${m[0]}`;
      if (seen.has(key)) continue;
      seen.add(key);
      hits.push({ field: path || '(root)', term: m[0], why: rule.why });
    }
  }
  return hits;
}

/** 市场串台 → 一句话结论（日志/自检卡用） */
export function describeLeak(hits, limit = 4) {
  if (!hits || !hits.length) return '';
  const list = hits.slice(0, limit).map((h) => `「${h.term}」（${h.why}）`).join('、');
  return hits.length > limit ? `${list} 等 ${hits.length} 处` : list;
}

/** 从"用户自己输入的主题"里判断他想要哪个市场（主题优先，别跟策略打架） */
export function marketFromTopic(topic) {
  const t = String(topic || '');
  if (!t) return '';
  if (/国内|抖音|千川|星图|同行|代运营|投放|互动数据|自然流/.test(t)) return 'domestic';
  if (/海外|跨境|外贸|VPN|科学上网|翻墙|TikTok|IG|Instagram|YouTube|涨粉/i.test(t)) return 'overseas';
  return '';
}

/**
 * 拼提示词里的「市场隔离」硬约束块（注入 {MARKET_RULE}）。
 * 只用这个市场的业务 + 另一个市场的禁用词表 —— 不给"任选其一或结合"的机会。
 */
export function marketRuleText(marketKey) {
  const mk = getMarket(marketKey);
  if (!mk) return '';
  const other = getMarket(otherMarket(mk.key));
  // ⚠️ 用**本市场**的 forbiddenWords（= 本市场视频里不许出现的、属于另一个市场的词）。
  // 第一版写成 other.forbiddenWords，于是"海外组的禁用清单"里列的是 VPN/科学上网 ——
  // 把自己业务禁掉了，单测 market.test.js 立刻抓到。
  const banned = (mk.forbiddenWords || []).join('、');
  return [
    `## 市场隔离（硬约束，违反就废掉重写）`,
    `本条视频**只做「${mk.label}」**：受众是 ${mk.audience}。`,
    `- 只许讲这一组业务：${mk.business}`,
    `- 付款/联系口径只许用：${mk.payment}`,
    `- 下列内容属于「${other?.label || '另一个市场'}」，**一个字都不许出现**（业务名、平台术语、付款方式都不行）：${banned}`,    `- 一条视频只做一件事：不要在同一条里堆第二类业务。涨粉 / VPN / 投放，三者只取本题指定的那一个方向。`,
    `- 标题、字幕、英文行、标签、配图描述全都要遵守上面的隔离 —— 标签里也不许出现另一个市场的词。`,
  ].join('\n');
}
