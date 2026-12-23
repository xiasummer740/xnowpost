/**
 * 「我的业务」+「我的品牌」覆盖 —— 换业务、换牌子都不用改代码（2026-12-13 老板要求）。
 *
 * 背景：出稿卖什么、视频用哪个角度讲、牌子叫什么、网址是什么，一直写死在
 * `engine/market.js` / `engine/strategy.js` / `engine/brand.js` / `engine/text.js` /
 * `engine/image.js` 里。老板问「这软件通用吗，把软件给卖水果的客户怎么用」，
 * 答案是**不通用**；换个人用只能改源码重新打包。
 *
 * 三条硬要求（老板原话：用户是小白、要少操作、数据别丢）：
 *   1. **不填 = 一字不变**。所有键全空 → 返回 null / 全默认值，调用方照旧走内置文案；
 *      老板现在机器上的行为不能有任何变化。
 *   2. 只覆盖「当前市场」的业务描述 / 收款口径 / 封面按钮 / 品牌名 / 网址 /
 *      兜底标题 / 七条视频角度的措辞，**不碰禁用词表** —— 那是市场隔离的护栏，
 *      改掉就会出现海外视频讲国内话术。
 *   3. `user.json` 只**新增**键，不删除、不重排任何旧键（主进程 saveConfig 是合并写）。
 *
 * 存在 <数据目录>/config/user.json 顶层：
 *   myMarket         —— 这套业务属于哪个市场（overseas / domestic）
 *   myBusiness       —— 我卖什么（会原样进提示词，措辞要"可执行"）
 *   myAudience       —— 卖给谁（2026-12-13：内置的受众是「做账号的同行/代运营」，
 *                       卖水果的客户被当成 B 端，模型就去讲「一手资源、秒授权」了）
 *   myPayment        —— 怎么收款 / 联系口径
 *   myCta            —— 封面卡底部按钮那一句话（如「立即下单 · 果园直发」）
 *   myBrand          —— 品牌名（文案归一、封面暗纹、品牌标签都用它）
 *   brandUrl         —— 品牌网址（封面卡、文案末尾、默认 CTA 的域名）。
 *                       注意是**顶层 brandUrl**，不是 myBrandUrl —— `engine/config.js:113-129`
 *                       和 `index.js:187 brandLine()` 早就在读这个键，再起一个名字等于劈叉。
 *   myFallbackTitle  —— 模型没写标题时的兜底
 *   myStrategies     —— 七条视频角度的措辞覆盖 { key: { label, desc } }
 * 空串 / 空对象 = 没设 = 用内置。
 */
import fs from 'fs-extra';
import { dataPath } from './paths.js';
// 市场从「写死两个」变成「内置 2 个 + 自定义列表」（2026-12-22），
// 所以这里的合法性判断不能再二分，得问注册表认不认得这个 key。
import { isKnownMarket } from './market-registry.js';

/** user.json 里的键（配置页保存时按这个存，读取时按这个认） */
export const OVERRIDE_KEYS = [
  'myMarket', 'myBusiness', 'myAudience', 'myPayment', 'myCta',
  'myBrand', 'brandUrl', 'myFallbackTitle', 'myStrategies',
];

/**
 * 品牌默认值。用户没填 myBrand 时，全项目用的就是它。
 * 2026-12-15：原来是 'XNOW'，等于出厂就把自家品牌写进别人的安装包（复审 B1 的一部分）。
 * 改成中性占位：新用户看到「本店」，填了品牌名就全项目跟着换。
 */
export const DEFAULT_BRAND = '本店';

/** 兜底标题默认值（模型没写标题时用）。行业中性：任何生意都成立，不预设卖什么 */
export const DEFAULT_FALLBACK_TITLE = '把话说清楚，把事办明白';

/** 这套业务属于哪个市场。只接受两个合法值，其它一律当海外（策略池 7 条里 6 条是海外） */
export function normalizeMarket(key) {
  return String(key || '').trim().toLowerCase() === 'domestic' ? 'domestic' : 'overseas';
}

/**
 * 同上的**放宽版**（2026-12-22）：认注册表里真实存在的市场 key（内置两个 + 用户自建）。
 * 旧函数 `normalizeMarket`(:52) 的二分语义原样留着不动 —— 它守的是「内置两市场」那一档的
 * 老调用点，改了会动到老行为。
 * 认不出来（空串 / 脏值 / 用户删掉的市场）一律回落 overseas：策略池 7 条里 6 条是海外，
 * 宁可用主力市场的口径，也不能把业务挂到一个不存在的市场上（那样 getMarket 直接返回 null，
 * 提示词里的市场隔离块会整段消失）。
 */
export function normalizeMarketKey(key) {
  const k = String(key || '').trim().toLowerCase();
  return isKnownMarket(k) ? k : 'overseas';
}

/** 七条角度的覆盖：只留真写了 label/desc 的键，脏数据直接丢（不能让手改坏的 user.json 挡住出片） */
export function normalizeStrategies(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
    const label = typeof v.label === 'string' ? v.label.trim() : '';
    const desc = typeof v.desc === 'string' ? v.desc.trim() : '';
    const tag = typeof v.tag === 'string' ? v.tag.trim() : '';
    // market 可选：客户 7 条角度全属一个市场时（本地装修全是国内）必须能改，
    // 否则选国内只剩 ad_delivery 一条能抽。脏值直接丢，inherit 内置 market。
    // 2026-12-22：合法值从「内置两个」放宽到注册表里存在的 key（自定义市场也能做归属）。
    const marketRaw = typeof v.market === 'string' ? v.market.trim().toLowerCase() : '';
    const market = marketRaw && isKnownMarket(marketRaw) ? marketRaw : '';
    if (label || desc || tag || market) out[k] = { label, desc, tag, market };
  }
  return out;
}

/** 界面/命令行传进来的原文 → 覆盖对象。全空返回 null（= 完全走内置，调用方零改动） */
export function buildOverride(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const pick = (k) => (typeof src[k] === 'string' ? src[k].trim() : '');
  const business = pick('myBusiness');
  const audience = pick('myAudience');
  const payment = pick('myPayment');
  const cta = pick('myCta');
  const brandUrl = pick('brandUrl');
  const marketKey = pick('myMarket');
  if (!business && !audience && !payment && !cta && !brandUrl && !marketKey) return null;
  // market 只在「业务类」键真配了才有意义：它是"这套业务算哪个市场的"。
  // 只改网址（brandUrl）的人不该被锁到某个市场 —— 空串 = 不锁，两个市场各走各的
  // （2026-12-13 复审 P6：原来一律给 'overseas'，只改「卖给谁」的客户会被钉死在海外）。
  // 2026-12-13 修：原来 hasBiz 不含 myMarket，导致「只改下拉、四个业务框留空」存成空串 = 白改。
  const hasBiz = !!(business || audience || payment || cta || marketKey);
  return {
    market: hasBiz ? normalizeMarketKey(marketKey) : '',
    business, audience, payment, cta, brandUrl,
  };
}

/**
 * 品牌档案：品牌名 / 网址 / 兜底标题 / 七条角度。
 *
 * 跟 `buildOverride` 分开的理由：那个是「市场业务三行」，全空要返回 null 让调用方
 * 走内置分支；这里是**永远有值**的（品牌有默认 XNOW），调用方直接拿去用，
 * 只有 `customized` 告诉界面「用户改过没有」。
 */
export function buildProfile(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const pick = (k) => (typeof src[k] === 'string' ? src[k].trim() : '');
  const brandRaw = pick('myBrand');
  const brandUrl = pick('brandUrl');
  const titleRaw = pick('myFallbackTitle');
  const strategies = normalizeStrategies(src.myStrategies);
  return {
    brand: brandRaw || DEFAULT_BRAND,
    brandUrl,
    fallbackTitle: titleRaw || DEFAULT_FALLBACK_TITLE,
    strategies,
    customized: !!(brandRaw || brandUrl || titleRaw || Object.keys(strategies).length),
  };
}

/**
 * 读当前生效的覆盖。
 * 刻意**不做缓存**：老板在配置页点保存后，下一轮出稿就要用新值；
 * 缓存反而会让他"改了没生效"。user.json 只有几百字节，读盘开销可忽略。
 */
export function readMarketOverride(file) {
  return readUserJson(file, (raw) => buildOverride(raw));
}

/** 读品牌档案（永远返回对象，读不到就是全默认值） */
export function readProfileOverride(file) {
  return readUserJson(file, (raw) => buildProfile(raw)) || buildProfile({});
}

function readUserJson(file, pick) {
  const target = file || dataPath('config', 'user.json');
  try {
    if (!fs.existsSync(target)) return null;
    return pick(fs.readJsonSync(target));
  } catch {
    // 读不到/读坏 → 当没配过，用内置文案（不能让配置问题挡住出片）
    return null;
  }
}

/**
 * 封面按钮文案的「纯文字版」：`立即注册 · xnow.taikon.top` → `立即注册 xnow.taikon.top`。
 * 封面卡上两行是叠出来的，纯文字版是给日志/自检和不吃中点的场景用的。
 */
export function ctaPlainOf(cta) {
  return String(cta || '')
    .replace(/[·•・|｜]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
