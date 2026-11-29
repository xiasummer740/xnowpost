// 内容策略：随机抽签决定内容角度
//
// ⚠️ 每条策略必须写 `market`（'overseas' | 'domestic'，见 engine/market.js）：
// 一条视频只做一个市场，模板里也只有这个市场的业务块（2026-11-04 用户口径
// 「海外的业务和国内的业务要放在不同的视频里，不要弄混」）。
// 归属是用户口头确认过的：涨粉 / 代理 / VPN = 海外；投放 & 互动数据 = 国内。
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
    market: 'overseas',
    weight: 30,
    desc: '用「0.03 元 / 1000 个」这个官网起价做钩子，制造"这么便宜？"的惊讶，然后立刻点名具体服务（涨粉/播放/点赞/评论）。例："一千个播放 0.03 元起，你还在一帧帧改？" 必须点名至少一个具体服务 + 落到官网下单。具体档位价不许写死（各档不同价、网站会调价）。'
  },
  growth_tips: {
    label: '运营干货',
    market: 'overseas',
    weight: 20,
    desc: '创作社媒增长实用技巧展示专业度，但**后半段必须明确接上"懒得自己弄就来买"**。例：3个方法让 TK 视频突破 1000 播放 → 然后"实在不想折腾，XNOW 直接起量"。⚠️ 只讲技巧不提服务等于把广告费花在教同行上，不合格。'
  },
  social_proof: {
    label: '信任背书',
    market: 'overseas',
    weight: 25,
    desc: '用客户案例或行业数据展示效果。例："同样是100粉，为什么有人能接到品牌合作？" 展示社媒数据的重要性→引出 XNOW 的涨粉/播放服务。强调"无需账号密码""自动交付""掉了自动补"这些信任点，最后落到官网下单。'
  },
  agent_recruit: {
    label: '代理招募',
    market: 'overseas',
    weight: 10,
    desc: '推广 XNOW 至尊代理计划：开 API 自己定价转卖、赚差价，适合做副业。强调低门槛、有现成站点和货源、不用自己找上游。结尾落到官网。'
  },
  multi_platform: {
    label: '矩阵攻略',
    market: 'overseas',
    weight: 5,
    desc: '讲多平台运营策略（TK+IG+YT+FB+X 矩阵打法）→ 引出 XNOW 全平台都有对应服务（涨粉/播放/点赞/评论），一站在手全搞定，结尾落到官网下单。'
  },
  vpn_promo: {
    label: 'VPN推荐',
    market: 'overseas',
    /**
     * 15 → 5（2026-11-13）：VPN 是**另一条业务线**，xnow.taikon.top 上并没有 VPN 商品，
     * 抽到它的概率高就会把"推广网站"变成"推广网络工具"。
     * 要专门推 VPN 就显式 `--strategy vpn_promo`，别靠随机。
     */
    weight: 5,
    desc: '推广高速VPN网络代理服务。角度：安全上网、解锁全球内容、稳定高速、性价比高、多节点覆盖、支持全平台设备。可结合社媒运营场景（如"运营海外账号需要稳定网络"）或纯办公/娱乐场景切入。价格方面强调性价比高即可，不写具体价格。'
  },
  // 2026-11-04 新增：用户给了上游「短视频投放 & 互动数据服务」的业务清单，
  // 要把这条业务也纳入视频推广内容，且**只能用 XNOW 品牌**（上游工作室名字一律不出现）。
  // 受众是同行/代运营 —— 卖点是交付能力（一手、秒授权、日速百万、包中位数、稳定不掉），不是便宜。
  // ⚠️ 这是**国内**市场唯一的一条：单独成片，绝不和涨粉/VPN 混在同一支视频里。
  ad_delivery: {
    label: '投放服务',
    market: 'domestic',
    /**
     * 15 → 5（2026-11-13）：这条是**国内**业务，而 xnow.taikon.top 上卖的是
     * 海外平台的粉丝/点赞/播放（TikTok/IG/YT/TG/FB/X…），没有"国内短视频投放"这个商品。
     * 用户现在的口径是「推广这个网站」，所以默认主要出网站上真有的服务；
     * 想单独推国内投放就显式 `--strategy ad_delivery`（这也是验收新业务线的老办法）。
     */
    weight: 5,
    weight: 15,
    desc: '推广 XNOW 的短视频投放与互动数据服务：普通播放铺量、营销播放（带互动/带点赞）、自然流推广（包中位数、摊薄 CPM）、互动数据（点赞/评论/分享）、直播观场支撑、扫码授权配合。'
      + '受众是做账号的同行和代运营，讲"一手资源不经二道手、24 小时秒授权、日速百万级交付、不限时长、带互动数据、稳定不掉"这类交付能力，不从"便宜"切入。'
      + '只说是 XNOW 自己的服务，不提任何上游或第三方服务商名字；不写"刷量""买量""包上热门""保证播放"。'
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
export function pickStrategy(marketKey = '', exclude = null) {
  const skip = exclude ? new Set(exclude) : null;
  let pool = Object.entries(STRATEGIES).filter(([key, s]) => {
    if (marketKey && s.market !== marketKey) return false;
    if (skip && skip.has(key)) return false;
    return true;
  });
  // 全被排除光了（策略池比重试次数少）→ 退回本市场全池，不能返回 undefined
  if (!pool.length) {
    pool = Object.entries(STRATEGIES).filter(([, s]) => !marketKey || s.market === marketKey);
  }
  const list = pool.length ? pool : Object.entries(STRATEGIES);
  const totalWeight = list.reduce((s, [, v]) => s + v.weight, 0);
  let random = Math.random() * totalWeight;
  for (const [key, strategy] of list) {
    random -= strategy.weight;
    if (random <= 0) {
      return { key, ...strategy };
    }
  }
  const [key, strategy] = list[list.length - 1];
  return { key, ...strategy };
}

/** 某个市场里有哪些策略（界面下拉分组、单测用） */
export function strategiesByMarket(marketKey) {
  return Object.entries(STRATEGIES)
    .filter(([, s]) => s.market === marketKey)
    .map(([key, s]) => ({ key, ...s }));
}

// 给单测看抽签池（品牌守卫要断言"投放服务在池子里、描述里没有上游品牌"）。
// 只读不写：任何运行时改动策略都必须走 STRATEGIES 本身，别拿这个对象改。
export const STRATEGIES_FOR_TEST = STRATEGIES;

/** 按 key 取一条策略（定向出稿用：--strategy ad_delivery）。不存在的 key 返回 null。 */
export function getStrategy(key) {
  const s = STRATEGIES[key];
  return s ? { key, ...s } : null;
}

/** 所有可选 key（报错时列出来，别让用户猜） */
export function strategyKeys() {
  return Object.keys(STRATEGIES);
}
