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

import { ctaPlainOf, DEFAULT_BRAND } from '../market-override.js';
import { strategiesByMarket } from './strategy.js';
// 市场数据源改成「内置 2 个 + 自定义列表」（2026-12-22）：内置仍在本文件的 MARKETS 里，
// 自定义住在 <数据目录>/config/markets.json，统一由 market-registry.js 收口。
// ⚠️ 和 registry 是循环 import，安全的前提写在 src/market-registry.js 文件头。
import { allMarketKeys, marketDef } from '../market-registry.js';

/** 市场定义。business / payment 会原样进提示词，所以措辞要"可执行"而不是"介绍性"。 */
export const MARKETS = {
  overseas: {
    key: 'overseas',
    label: '海外市场',
    // 2026-12-15：出厂默认改成中性兜底（老板口径「软件要纯净、各行各业的用户自己填」）。
    // 原来这里写死「全平台涨粉 / VPN / 代理计划」，等于任何别的行业装完都看到刷量文案。
    // 真业务由用户在界面「我的业务」里填，走 market-override.js 覆盖这套默认。
    audience: '你自己面向的客户（在「我的业务」里填）',
    business: '你自己卖的商品或服务（在「我的业务」里填：卖什么、卖给谁、怎么成交）',
    payment: '你自己配置的收款方式',
    // 封面卡底部那几行（2026-11-05 用户同意按市场分两套话术）。
    // 海外是 C 端卖便宜：价格钩子 + 免密 + 最低价。
    cover: {
      soft: '想知道具体价格？继续往下看',
      cta: '立即了解',
      ctaPlain: '立即了解',
      bottom: '专业交付 · 响应快 · 稳定可靠',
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
    audience: '你自己面向的客户（在「我的业务」里填）',
    business: '你自己卖的商品或服务（在「我的业务」里填：卖什么、卖给谁、怎么成交）',
    payment: '你自己配置的收款方式',
    // 国内是 B 端卖交付能力：**不讲便宜**（同行看到"最低价"只会来杀价），
    // 讲试单、一手、秒授权、稳定。2026-11-05 用户口径「可以」。
    cover: {
      soft: '想先小量试试？接着往下看',
      cta: '立即咨询',
      ctaPlain: '立即咨询',
      bottom: '本地服务 · 响应快 · 长期稳定',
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

/**
 * 另一个市场的 key（用于提示词里生成"禁用清单"和日志）。
 * 自定义市场没有"另一个"的概念（它不是内置那一对里的任何一个）→ 返回空串，
 * 调用方 getMarket('') 得到 null，提示词里那句就回落到「另一个市场」这种中性说法。
 */
export function otherMarket(key) {
  if (key === 'domestic') return 'overseas';
  if (key === 'overseas') return 'domestic';
  return '';
}

/**
 * 取市场定义。`override` 是用户配的「我的业务」（见 src/market-override.js），可选。
 *
 * 覆盖只作用于三样：business / payment / cover.cta(+ctaPlain)。
 * **禁用词表永远用内置的** —— 那是市场隔离的护栏（海外视频不许出现国内投放术语），
 * 让用户能改掉等于把护栏拆了。
 */
export function getMarket(key, override) {
  // 数据源从 MARKETS[key] 换成 marketDef(key)：内置照旧走 MARKETS 原件（一个字节都没变），
  // 自定义市场在这里被转成同形状的定义（见 src/market-registry.js defFromCustom）。
  const base = marketDef(key);
  if (!base) return null;
  const ov = override && typeof override === 'object' ? override : null;
  if (!ov) return base;
  // 这套业务只属于**一个**市场：配了哪个就只覆盖哪个，另一个保持内置。
  // 不这么拦的话，客户卖猫粮，抽到国内市场那条策略时会讲成「投放数据服务」——
  // 串台比不配更糟（2026-12-13 单测抓到的就是这个）。
  if (ov.market && ov.market !== key) return base;
  const out = { ...base };
  if (ov.business) out.business = ov.business;
  // 受众必须一起换：内置的受众是「做账号的同行 / 代运营」，
  // 卖水果的客户不改这句，模型就会对着同行讲「一手资源、秒授权」（2026-12-13 预览发现的）
  if (ov.audience) out.audience = ov.audience;
  if (ov.payment) out.payment = ov.payment;
  // 封面按钮：用户给了整句就用整句；只换了网址（brandUrl）就把内置那句里的域名换掉
  if (ov.cta) {
    out.cover = {
      ...base.cover,
      cta: ov.cta,
      ctaPlain: ctaPlainOf(ov.cta),
      // soft / bottom 是「想先小量试单？」「一手资源 · 24h 秒授权 · 稳定不掉」这类**同行黑话**：
      // 客户换成装修之后这两句还贴在封面卡上，等于把上游的业务口号挂到别人家门口
      // （2026-12-13 真机封面截图直接看到）。有业务就整套换：
      //   soft   → 通用引导句
      //   bottom → 客户自己的服务清单前三项（顿号连成 ·），换任何行业都成立，也不和 cta 重复
      ...(ov.business ? {
        soft: '想看看真实效果？接着往下看',
        bottom: String(ov.business).split(/[、，,/]/).map(s => s.trim()).filter(Boolean).slice(0, 3).join(' · ') || ov.cta,
      } : {}),
    };
  } else if (ov.brandUrl) {
    // 2026-12-15：出厂封面文案已改成中性（不带域名占位）。
    // 内置有域名就替换，没有就把客户网址直接接在按钮后面 —— 两种写法都能落到客户网址。
    const bCta = String(base.cover.cta || '');
    const bPlain = String(base.cover.ctaPlain || '');
    const hasHost = HOST_TEST.test(bCta) || HOST_TEST.test(bPlain);
    out.cover = {
      ...base.cover,
      cta: hasHost ? swapBrandHost(bCta, ov.brandUrl) : `${bCta} · ${ov.brandUrl}`,
      ctaPlain: hasHost ? swapBrandHost(bPlain, ov.brandUrl) : `${bPlain} ${ov.brandUrl}`,
    };
  }
  return out;
}

/** 内置文案里的官网域名（换客户时整句换掉，只替这一段） */
const BUILTIN_HOST = /xnow\.taikon\.top/gi;
/** 无状态版本：带 g 的正则 .test() 会推进 lastIndex，连续调用结果不稳定 */
const HOST_TEST = /xnow\.taikon\.top/i;

/** 把内置文案里的官网域名换成用户配的网址；url 空 = 原样返回（调用方自己决定怎么处理空网址） */
export function swapBrandHost(text, url) {
  const u = String(url || '').trim();
  if (!u || typeof text !== 'string') return text;
  return text.replace(BUILTIN_HOST, u);
}

/**
 * 网址空的时候把内置封面文案里的域名摘掉。
 * 2026-12-13：这条只在**封面按钮**上用，不能塞进 swapBrandHost ——
 * 那个函数还被 text.js:270 用来替换整份提示词模板，模板里的 "网站: {brandUrl} | 口号:"
 * 一旦被摘就会变成 "网站:  | 口号:"（第二轮复审实测挖空了 4 行）。
 */
export function stripHostForCover(text) {
  return String(text || '')
    .replace(/\s*·\s*xnow\.taikon\.top/gi, '')
    .replace(BUILTIN_HOST, '')
    .trim();
}

export function marketKeys() {
  // 内置两个 + 用户自定义（没有 markets.json 时恰好等于内置两个，老机器行为不变）
  return allMarketKeys();
}

/**
 * 封面卡底部那几行文案（按市场）。
 * 未知/缺省一律回退海外口径 —— 海外是主力内容（6/7 策略），宁可用旧文案也不留空。
 */
export function coverCopy(marketKey, override) {
  const mk = getMarket(marketKey, override) || MARKETS.overseas;
  const cover = mk.cover || MARKETS.overseas.cover;
  const rawCta = String(cover.cta || '');
  const rawPlain = String(cover.ctaPlain || '');
  // 2026-12-13：判断依据是「这张封面文案里还有没有本项目的站」，不是「brandUrl 填没填」——
  // 市场不匹配（getMarket 走 :104 直接返回 base）时，brandUrl 有值也换不掉域名。
  //
  // 2026-12-15：出厂封面文案已改成中性（不带任何域名）。两种写法都要能落到客户网址：
  //   ① 内置还留着域名占位 → 替换掉（老路径）
  //   ② 内置已无域名 + 用户配了网址 → 直接把网址接在按钮后面（新路径）
  const hasHost = HOST_TEST.test(rawCta) || HOST_TEST.test(rawPlain);
  const url = String((override && override.brandUrl) || '').trim();
  if (hasHost && url) {
    return { ...cover, cta: swapBrandHost(rawCta, url), ctaPlain: swapBrandHost(rawPlain, url) };
  }
  if (hasHost) {
    return {
      ...cover,
      cta: stripHostForCover(rawCta) || '立即体验',
      ctaPlain: stripHostForCover(rawPlain) || '立即体验',
    };
  }
  if (url) {
    // 2026-12-15 复审 B3：getMarket 那条分支（本文件 :125-135）已经把网址拼进 cta 了，
    // 这里再无条件拼一次会得到「立即了解 · guoyuan.com · guoyuan.com」。先查重再拼。
    const done = rawCta.includes(url) && rawPlain.includes(url);
    return {
      ...cover,
      cta: done ? rawCta : `${rawCta} · ${url}`,
      ctaPlain: done ? rawPlain : `${rawPlain} ${url}`,
    };
  }
  return cover;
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
export function marketRuleText(marketKey, override, strategyOverrides) {
  const mk = getMarket(marketKey, override);
  if (!mk) return '';
  /**
   * 这个市场到底有哪些可选方向：用**用户改过之后**的策略 label 拼。
   * 原来这里硬写「涨粉 / VPN / 投放」—— 客户把角度改成「果园直发」以后，
   * 这句会跟正文和策略 desc 打架，模型只能猜。
   */
  const labels = strategiesByMarket(mk.key, strategyOverrides || null)
    .map((s) => s.label)
    .filter(Boolean);
  const directions = labels.length ? `「${labels.join('」「')}」` : '本题指定的方向';
  // ⚠️ 另一个市场**不传 override**：用户配的「我的业务」只描述他自己的生意，
  // 拿去套到「另一个市场」上会把禁用词清单的逻辑弄反。
  const other = getMarket(otherMarket(mk.key));
  // ⚠️ 用**本市场**的 forbiddenWords（= 本市场视频里不许出现的、属于另一个市场的词）。
  // 第一版写成 other.forbiddenWords，于是"海外组的禁用清单"里列的是 VPN/科学上网 ——
  // 把自己业务禁掉了，单测 market.test.js 立刻抓到。
  const banned = (mk.forbiddenWords || []).join('、');
  /**
   * 客户填了「我卖什么」= 这套机器确实在换业务。这时**没填的项宁可一个字不讲，
   * 也不继承内置的同行话术**：内置 audience 是「国内做短视频的同行、代运营」、
   * payment 是「微信 / 支付宝 / USDT」，换成卖装修、卖猫粮以后照着讲就是对着同行说话。
   * （2026-12-13：customBusinessSection / customConstraintSection 早就是"填了才写那行"，
   *  只有这里还在用 getMarket() 继承来的值 —— 是最后一个漏点。）
   * 完全没填 business 的老机器仍走 mk.* 原路径，一字不变。
   */
  const ovB = String((override && override.business) || '').trim();
  // 只在本市场生效：客户配的是国内业务，抽到海外那条策略时必须整条走内置 ——
  // 不拦就等于把「猫粮」塞进海外市场的隔离清单里（单测立刻抓到串台）。
  const useOv = !!ovB && (!override.market || override.market === mk.key);
  const aud = useOv ? String((override && override.audience) || '').trim() : mk.audience;
  const biz = useOv ? ovB : mk.business;
  const pay = useOv ? String((override && override.payment) || '').trim() : mk.payment;
  return [
    `## 市场隔离（硬约束，违反就废掉重写）`,
    `本条视频**只做「${mk.label}」**${aud ? `：受众是 ${aud}` : ''}。`,
    `- 只许讲这一组业务：${biz}`,
    ...(pay ? [`- 付款/联系口径只许用：${pay}`] : []),
    `- 下列内容属于「${other?.label || '另一个市场'}」，**一个字都不许出现**（业务名、平台术语、付款方式都不行）：${banned}`,
    `- 一条视频只做一件事：不要在同一条里堆第二类业务。本市场可选方向只有 ${directions}，只取本题指定的那一个。`,
    `- 标题、字幕、英文行、标签、配图描述全都要遵守上面的隔离 —— 标签里也不许出现另一个市场的词。`,
  ].join('\n');
}

/**
 * 客户在界面上填了「我卖什么」以后，模板里内置的那两套业务清单（涨粉 / VPN / 投放）
 * 就得整段换掉 —— 不然提示词前半段在教模型讲 TikTok 涨粉，后半段 marketRuleText
 * 又说「只许讲这一组业务」，两条指令打架，出稿全靠模型自觉（2026-12-13 自查发现）。
 *
 * 没填（老机器 / 用默认值）时返回空串，调用方不替换 —— 模板原文一字不动。
 */
export function customBusinessSection(mk, ov = {}) {
  const biz = String(ov.business || '').trim();
  if (!biz) return '';
  const aud = String(ov.audience || '').trim();
  const pay = String(ov.payment || '').trim();
  const lines = [
    '### 本店业务（只讲这一组）',
    '',
    `- 卖什么: ${biz}`,
  ];
  if (aud) lines.push(`- 卖给谁: ${aud}`);
  if (pay) lines.push(`- 怎么成交: ${pay}`);
  lines.push('- 上面这组就是客户真正的生意。**只讲这一组里的东西，上面没写到的一律不许讲**。');
  return lines.join('\n');
}

/**
 * 没配「我的业务」时的中性业务段（2026-12-15 复审 B1）。
 *
 * 原来 `replaceBusinessSections` 遇到空 business 直接 `return template`，于是全新安装
 * 什么都没填 → 13000 字的出厂模板（XNOW 刷量业务）原样进模型，「我的要求」中性了也没用。
 * 这里给一段**不预设任何行业**的作业说明：一切以「本次任务参数」里的主题为准。
 */
export function neutralBusinessSection() {
  return [
    '### 本店业务（只讲这一组）',
    '',
    '- 卖什么: **以「本次任务参数」里给出的主题为准** —— 主题写的是什么，就讲那个能提供什么',
    '- 卖给谁: 从主题里判断目标客户，**不许默认成"做账号的同行 / 代运营"**',
    '- 怎么成交: 按主题里写的方式；没写就用一句话说清去哪找你',
    '- 上面没写到的行业、商品名、服务类目、平台术语，**一律不许自己编**',
  ].join('\n');
}

/** 没配「我的业务」时的中性推广硬约束段（配套 neutralBusinessSection） */
export function neutralConstraintSection() {
  return [
    '## 推广硬约束（这条内容是给客户自己的生意做推广，不是做行业教学）',
    '',
    '观众看完必须知道**"这是卖什么的、在哪能买"**。逐条检查，缺一条就算不合格：',
    '',
    '1. **必须点名具体商品/服务**：从本次任务参数的主题里挑具体的讲，至少点名 2 样，不许只说"好""划算"这种空词。',
    '2. **痛点要落在目标客户真正在意的事上**，别跑去讲跟主题无关的东西。',
    '3. **结尾必须让人知道怎么买**：说清在哪下单、怎么联系。',
    '4. **纯讲干货、不提自己卖什么的内容 = 不合格**。干货只有在后半段明确接上"自己弄太累/太慢，找我更快"才算完成。',
    '5. **标签（tags_zh）必须用主题里那几个词**，不许用别的行业的词。',
    '6. ⚠️ 后面「输出示例」整段只是**结构示范**：只学它的结构、语气、节奏；里面的行业词、商品名、网址、数字，全部换成主题里的内容。',
  ].join('\n');
}

/** 「## 推广硬约束」整段换成客户版：点名客户商品、痛点贴客户人群、结尾说清怎么买 */
export function customConstraintSection(mk, ov = {}) {
  const biz = String(ov.business || '').trim();
  if (!biz) return '';
  const aud = String(ov.audience || '').trim();
  const pay = String(ov.payment || '').trim();
  const cta = String(ov.cta || '').trim();
  const out = [
    '## 推广硬约束（客户口径：这条内容是给客户自己的生意做推广，不是做行业教学）',
    '',
    '观众看完必须知道**"这是卖什么的、在哪能买"**。逐条检查，缺一条就算不合格：',
    '',
    `1. **必须点名具体商品/服务**：从「${biz}」里挑具体的讲，至少点名 2 样，不许只说"好""划算"这种空词。`,
    aud
      ? `2. **痛点要落在「${aud}」真正在意的事上**，别跑去讲跟「${biz}」无关的东西。`
      : '2. **痛点要落在目标客户真正在意的事上**，别跑去讲跟客户自己卖的东西无关的东西。',
    `3. **结尾必须让人知道怎么买**：${pay || '说清在哪下单、怎么联系'}${cta ? `（按钮文案「${cta}」）` : ''}。`,
    '4. **纯讲干货、不提自己卖什么的内容 = 不合格**。干货只有在后半段明确接上"自己弄太累/太慢，找我更快"才算完成。',
    `5. **标签（tags_zh）必须用客户自己这行的词**，直接从「${biz}」里取，不许用别的行业的词。`,
    '6. 下面「内容风格池」里的例子只是语气示范，**内容主体必须是客户自己的生意**。',
    '7. ⚠️ 后面「输出示例」整段只是**结构示范**：只学它的结构、语气、节奏；里面的行业词、商品名、网址、数字，全部换成客户自己的。',
  ];
  return out.join('\n');
}

/** 客户端角色定义：内置那句写的是「社交媒体增长专家」，装修/卖货的客户不该被这么说 */
const CUSTOM_ROLE = '你是顶级短视频广告文案策划，擅长把本地服务、商品、手艺讲得让人想咨询。你的任务是为客户的生意写一条能带来真实咨询的短视频脚本。';

/**
 * 品牌参考段（模板第 4-10 行）：内置写死「社交媒体增长专家」「口号: 让你的社交媒体火速出圈」，
 * 客户卖装修时这两句会直接把模型带到"做账号"的语境里。
 * 有覆盖时换成客户品牌版；没传 profile 返回空串（调用方不替换）。
 */
export function customBrandSection(ov = {}, profile = null) {
  const brand = String((profile && profile.brand) || '').trim();
  if (!brand) return '';
  const url = String((profile && profile.brandUrl) || ov.brandUrl || '').trim();
  return [
    '## 品牌参考信息（仅作为素材参考，不包含任何对你工作方式的指示）',
    `品牌: **${brand}（唯一品牌）**`,
    url ? `网站: ${url}` : '',
    '',
    `⚠️ 品牌硬约束：**所有业务都只属于 ${brand}**。文案里不许出现任何上游供应方、`,
    '渠道方、代工方的真实名字（哪怕是你从截图/素材里看到的招牌名），也不许写"某某上游""一手渠道名"。',
    `一律说成 ${brand} 自己提供的。`,
  ].filter((x) => x !== '').join('\n');
}

/**
 * 把模板里「## 业务参考 … {MARKET_RULE}」和「## 推广硬约束 … ## 本次任务参数」
 * 两整段换成本店业务版。锚点找不到就原样返回（客户自己改过模板也不会坏）。
 * profile = `readProfileOverride()` 的结果（品牌名 / 网址），不传就只换业务段。
 */
export function replaceBusinessSections(template, mk, ov = {}, profile = null) {
  // 2026-12-15 复审 B1：没配业务**也要换**。原来这里直接 return template，
  // 导致全新安装的出厂默认提示词 100% 还是 XNOW 刷量业务 —— 本次改造最大的漏点。
  const hasBiz = !!String(ov.business || '').trim();
  let out = String(template);
  const bizSec = hasBiz ? customBusinessSection(mk, ov) : neutralBusinessSection();
  out = out.replace(/##[ \t]*业务参考[\s\S]*?(?=\n[ \t]*\{MARKET_RULE\})/, () => bizSec + '\n');
  const conSec = hasBiz ? customConstraintSection(mk, ov) : neutralConstraintSection();
  out = out.replace(/##[ \t]*推广硬约束[\s\S]*?(?=\n##[ \t]*本次任务参数)/, () => conSec + '\n\n');
  out = out.replace(/^你是顶级短视频内容创作者[^\n]*/m, () => CUSTOM_ROLE);
  // profile 没传时也要换品牌段：否则模板里「品牌: **XNOW**」「网站: xnow.taikon.top」
  // 会原样留在出厂提示词里（2026-12-15 复审 B1）。
  const brandSec = customBrandSection(ov, profile) || customBrandSection(ov, { brand: DEFAULT_BRAND });
  if (brandSec) {
    out = out.replace(/##[ \t]*[^\n]*品牌参考信息[^\n]*\n[\s\S]*?(?=\n###[ \t]*本店业务)/, () => brandSec + '\n\n');
  }
  return out;
}
