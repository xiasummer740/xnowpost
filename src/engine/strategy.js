// 内容策略：随机抽签决定内容角度
//
// ⚠️ 每条策略必须写 `market`（'overseas' | 'domestic'，见 engine/market.js）：
// 一条视频只做一个市场，模板里也只有这个市场的业务块（2026-11-04 用户口径
// 「海外的业务和国内的业务要放在不同的视频里，不要弄混」）。
// 归属是用户口头确认过的：涨粉 / 代理 / VPN = 海外；投放 & 互动数据 = 国内。
// 2026-12-22：市场从写死的两个变成「内置 2 个 + 自定义列表」，所以归属校验走
// market-registry 的 isKnownMarket，而不是再硬写一处 `=== 'domestic' || === 'overseas'`。
import { isKnownMarket } from '../market-registry.js';

/**
 * ⚠️ 权重是"这批号主要推什么"的直接体现（2026-11-13 用户口径：
 * 「我是要做 https://xnow.taikon.top/ 这个网站的推广呀」）。
 *
 * 那次实测抽到 VPN 策略 → 整条视频讲网络代理，一句涨粉/播放都没提，
 * 而**网站上根本没有 VPN**（TikTok/IG/YT/TG/FB/X/Twitch/Spotify/SoundCloud/网站流量）。
 * 所以卖"增长服务"的策略必须占绝对多数：
 *   price_hook + social_proof + agent_recruit = 30+25+10 = 65/95 ≈ 68%
 * VPN（另一条业务线）降到 5，想推它就显式 `--strategy vpn_promo`。
 * 改权重后要跑 `tests/unit/market.test.js`（里面钉着策略归属和抽签范围）。
 */
const STRATEGIES = {
  price_hook: {
    label: '价格引爆',
    tag: '💰 价格优势',
    market: 'overseas',
    weight: 30,
    desc: '用价格锚点做钩子：先给一个具体到数字的价格参照（单价 / 套餐 / 起步价），制造"这么便宜？"的惊讶，然后立刻点名 2 个具体商品或服务。具体档位价不许写死（各档不同价、商家会调价），只讲定性的划算，最后落到下单入口。'
  },
  growth_tips: {
    label: '运营干货',
    tag: '📈 干货教学',
    market: 'overseas',
    weight: 20,
    desc: '讲 3 个实用技巧展示专业度，但**后半段必须明确接上"懒得自己弄就来买"**。例：3 个方法让新手少走弯路 → 然后"实在不想折腾，直接找我们"。⚠️ 只讲技巧不提服务等于把广告费花在教同行上，不合格。'
  },
  social_proof: {
    label: '信任背书',
    tag: '⭐ 真实数据',
    market: 'overseas',
    weight: 25,
    desc: '用客户案例或行业数据展示效果。例："同样是新手，为什么有人三个月就做起来？" 展示关键差异 → 引出自己的服务。强调"无需账号密码""自动交付""出了问题自动补"这些信任点，最后落到下单入口。'
  },
  agent_recruit: {
    label: '合作招募',
    tag: '🤝 合伙人计划',
    market: 'overseas',
    weight: 10,
    desc: '招募代理 / 合伙人：开接口自己定价转卖、赚差价，适合做副业。强调低门槛、有现成渠道和货源、不用自己找上游。结尾落到联系方式。'
  },
  multi_platform: {
    label: '多渠道铺开',
    tag: '🌐 全平台矩阵',
    market: 'overseas',
    weight: 5,
    desc: '讲多平台运营策略（一套打法铺多个平台）→ 引出自己全平台都有对应服务，一站在手全搞定，结尾落到下单入口。'
  },
  vpn_promo: {
    label: '网络工具',
    tag: '🔒 稳定网络',
    market: 'overseas',
    /**
     * 15 → 5（2026-11-13）：这是**另一条业务线**，主站上并没有这个商品，
     * 抽到它的概率高就会把"推广网站"变成"推广网络工具"。
     * 要专门推它就显式 `--strategy vpn_promo`，别靠随机。
     */
    weight: 5,
    desc: '推广网络 / 工具类服务。角度：安全、稳定、高速、性价比高、多设备支持。可结合具体使用场景切入（如"做海外业务需要稳定网络"）或纯办公/娱乐场景。价格方面强调性价比高即可，不写具体价格。'
  },
  // 2026-11-04 新增：用户给了上游「短视频投放 & 互动数据服务」的业务清单，
  // 要把这条业务也纳入视频推广内容，且**只能用自己品牌**（上游工作室名字一律不出现）。
  // 受众是同行/代运营 —— 卖点是交付能力（一手、秒授权、日速百万、包中位数、稳定不掉），不是便宜。
  // ⚠️ 这是**国内**市场唯一的一条：单独成片，绝不和另一条业务混在同一支视频里。
  ad_delivery: {
    label: '付费投放',
    tag: '🎯 一手资源',
    market: 'domestic',
    /**
     * 15 → 5（2026-11-13）：这条是**国内**业务，而主站上卖的是
     * 海外平台的服务，没有"国内短视频投放"这个商品。
     * 用户现在的口径是「推广这个网站」，所以默认主要出网站上真有的服务；
     * 想单独推国内投放就显式 `--strategy ad_delivery`（这也是验收新业务线的老办法）。
     */
    weight: 5,
    desc: '讲清交付能力：一次交付包含哪些环节、多久能看到、出了问题怎么补。'
      + '受众是同行和代运营，讲"一手资源不经二道手、响应快、交付稳定、不中途掉链子"这类能力，不从"便宜"切入。'
      + '只说是自己提供的服务，不提任何上游或第三方服务商名字；不写具体价格、不承诺具体时间内的具体效果。'
  }
};

/**
 * 加权抽签。
 * @param {string} [marketKey] 只在这个市场里抽（'overseas' | 'domestic'）；不传 = 全池。
 *   为什么要按市场抽：一轮生成里会重试好几次（标题重复/结构不全/市场串台），
 *   如果每次重抽都跨市场，那"重写修串台"可能直接换成另一个市场，越修越乱。
 * @param {Iterable<string>} [exclude] 这次重试不准再抽的策略 key。
 *   为什么需要：同一策略 + 同市场，模型输出高度收敛 —— 2026-11-21 那轮标题重试 4 次，
 *   抽到同一族策略就一路吐出「同样是100粉…」「为什么同样100粉…」这种近义句，
 *   最后硬放行的那条和 11-20 一字不差。排除掉"已经证明会撞的"策略才有新内容。
 */
/**
 * 单个策略 + 用户覆盖。
 * 覆盖改措辞（label / desc / tag），也**允许改 market**（2026-12-13：客户 7 条角度
 * 可能全属同一个市场 —— 比如本地装修 7 个方向全是国内业务；不给改的话客户选国内
 * 只剩 `ad_delivery` 一条能抽，等于 95% 出稿还在讲别的行业）。
 * weight 仍然不给改 —— 权重的相对比例是"这批号主要推什么"的设计。
 */
function mergeStrategy(key, s, overrides) {
  const o = overrides && overrides[key];
  if (!o || (!o.label && !o.desc && !o.tag && !o.market)) return { key, ...s };
  const mk = isKnownMarket(o.market) ? String(o.market).trim().toLowerCase() : s.market;
  return { key, ...s, label: o.label || s.label, desc: o.desc || s.desc, tag: o.tag || '', market: mk };
}

export function pickStrategy(marketKey = '', exclude = null, overrides = null) {
  const skip = exclude ? new Set(exclude) : null;
  // 抽签池按**合并后的 market** 过滤：客户把 7 条角度全改成国内时，池子要跟着变，
  // 否则选国内永远只剩 ad_delivery 一条（2026-12-13）。
  const poolOf = () =>
    Object.entries(STRATEGIES).map(([key, s]) => [key, mergeStrategy(key, s, overrides)]);
  let pool = poolOf().filter(([key, s]) => {
    if (marketKey && s.market !== marketKey) return false;
    if (skip && skip.has(key)) return false;
    return true;
  });
  // 全被排除光了（策略池比重试次数少）→ 退回本市场全池，不能返回 undefined
  if (!pool.length) {
    pool = poolOf().filter(([, s]) => !marketKey || s.market === marketKey);
  }
  const list = pool.length ? pool : poolOf();
  const totalWeight = list.reduce((s, [, v]) => s + v.weight, 0);
  let random = Math.random() * totalWeight;
  for (const [key, strategy] of list) {
    random -= strategy.weight;
    if (random <= 0) {
      return { ...strategy, key };
    }
  }
  const [key, strategy] = list[list.length - 1];
  return { ...strategy, key };
}

/** 某个市场里有哪些策略（界面下拉分组、单测用）。overrides = user.json 的 myStrategies */
export function strategiesByMarket(marketKey, overrides = null) {
  return Object.entries(STRATEGIES)
    .map(([key, s]) => mergeStrategy(key, s, overrides))
    .filter((s) => s.market === marketKey);
}

// 给单测看抽签池（品牌守卫要断言"投放服务在池子里、描述里没有上游品牌"）。
// 只读不写：任何运行时改动策略都必须走 STRATEGIES 本身，别拿这个对象改。
export const STRATEGIES_FOR_TEST = STRATEGIES;

/** 按 key 取一条策略（定向出稿用：--strategy ad_delivery）。不存在的 key 返回 null。 */
export function getStrategy(key, overrides = null) {
  const s = STRATEGIES[key];
  return s ? mergeStrategy(key, s, overrides) : null;
}

/**
 * 内置原文（只读）：配置页拿它当"不填就用这段"的对照，
 * Dashboard 的「业务方向」下拉拿它当默认标签。
 * 任何运行时改动都必须走 overrides，别拿这个对象改。
 */
export const STRATEGY_DEFAULTS = Object.freeze(
  Object.fromEntries(Object.entries(STRATEGIES).map(([k, s]) => [k, Object.freeze({ ...s })])),
);

/** 所有可选 key（报错时列出来，别让用户猜） */
export function strategyKeys() {
  return Object.keys(STRATEGIES);
}
