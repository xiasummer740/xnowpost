/**
 * 品牌归一：出稿里**绝不允许**出现上游服务商的名字。
 *
 * 用户口径（2026-11-04）：
 *   「G:\Users\Administrator\Desktop\临时文件\261104 这个路径下的业务也可以做，
 *     不要出现上游品牌，用我的品牌 XNOW」
 *
 * 为什么不能只靠提示词：
 *   提示词只管得住"听话"的那一次生成。模型偶尔会把截图/素材里的招牌名照抄进标题，
 *   而标题直接写进 `文案.txt` / `描述.txt` 交给发布器 —— 发出去就撤不回来了。
 *   所以这里做成**出稿后的硬替换**：纯函数、幂等、可单测，提示词里再要求一遍"不许提"。
 *
 * 三条规则：
 *   1. 上游工作室招牌（亦凡千川工作室 / 亦凡 / 千川工作室）→ XNOW
 *   2. 平台内部术语（千川播放 / 千川点赞 / 千川观场 / 千川）→ 业务名（付费流量播放 / 互动点赞 / 直播观场 / 付费流量）
 *      —— TikTok 观众不认识"千川"这三个字，写出来只是把上游的口径带出去
 *   3. 拼音/英文写法（yifan / qianchuan）→ XNOW
 */

/** 品牌名默认值。用户没填「品牌名」时，全项目用的就是它（配置页可覆盖成自己的牌子） */
export const BRAND = 'XNOW';

/**
 * 替换表按品牌名生成（2026-12-13：品牌名可配，以前硬编码成 XNOW）。
 * 顺序即优先级：长词必须排在短词前面，否则「亦凡千川工作室」会被先切成「〈品牌〉千川工作室」。
 * 按品牌名缓存：一条视频要过几十个字符串，别每次重建 12 条正则。
 */
const REPLACEMENT_CACHE = new Map();
function replacementsFor(brand) {
  const b = brand || BRAND;
  const hit = REPLACEMENT_CACHE.get(b);
  if (hit) return hit;
  const list = [
    // —— 上游工作室招牌 → 我方品牌 ——
    [/亦凡千川工作室/g, b],
    [/亦凡千川传媒/g, b],
    [/亦凡千川/g, b],
    [/千川工作室/g, b],
    [/亦凡工作室/g, b],
    [/亦凡/g, b],

    // —— 平台内部术语 → 业务名 ——
    [/千川播放/g, '付费流量播放'],
    [/千川点赞/g, '互动点赞'],
    [/千川观场/g, '直播观场'],
    [/千川/g, '付费流量'],

    // —— 拼音 / 英文写法（大小写都算） ——
    [/\byi[\s_-]?fan\b/gi, b],
    [/\bqian[\s_-]?chuan\b/gi, b],

    /**
     * 内置提示词模板里到处是「品牌: **XNOW（唯一品牌）**」「XNOW PRO」，
     * 客户换了牌子必须跟着换，否则填了「果园直发」，提示词还在教模型说 XNOW
     * （2026-12-13 复审 P1：模板没有 {BRAND} 占位符，替换表也不含 XNOW）。
     * 品牌本身就是 XNOW 时不加这条 —— 自己替换自己没意义。
     */
    ...(b.toUpperCase() === 'XNOW' ? [] : [[/\bXNOW\b/gi, b]]),
  ];
  REPLACEMENT_CACHE.set(b, list);
  return list;
}

/**
 * 单条字符串归一。非字符串原样返回（null/undefined/数字都安全）。
 * 幂等：品牌名本身不在替换表里，跑两遍等于跑一遍。
 */
export function sanitizeBrand(text, brand) {
  if (typeof text !== 'string' || !text) return text;
  const b = brand || BRAND;
  let out = text;
  for (const [re, to] of replacementsFor(b)) out = out.replace(re, to);
  // 品牌名连写多份时收一下（"XNOW XNOW 工作室" 这种替换残留）
  // ASCII 品牌要带词边界，否则「aXNOW XNOWb」会被误收成「aXNOWb」（2026-12-13 复审 P4）
  const esc = b.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const wb = /^[\x00-\x7F]+$/.test(b) ? '\\b' : '';
  return out.replace(new RegExp(`${wb}${esc}(\\s+${esc})+${wb}`, 'g'), b).trim();
}

/** 这条文本里还有没有被漏掉的上游品牌写法（给测试和断言用） */
export function findUpstreamBrand(text) {
  if (typeof text !== 'string' || !text) return [];
  const hits = [];
  if (/亦凡/.test(text)) hits.push('亦凡');
  if (/千川/.test(text) && !/千川(播放|点赞|观场)/.test(text)) hits.push('千川');
  if (/\bqian[\s_-]?chuan\b/i.test(text)) hits.push('qianchuan');
  if (/\byi[\s_-]?fan\b/i.test(text)) hits.push('yifan');
  return [...new Set(hits)];
}

/**
 * 生图 prompt 必须**一点品牌字样都不带**（2026-11-04 用户口径：「不能有上游信息，自己生图」）。
 *
 * 为什么生图要单独一套规则：文案里出现 XNOW 是对的（观众要记住牌子），但生图 prompt 里出现
 * 品牌/网址，Kolors 会把它当"要画的字"——实测出过乱码英文海报字（"TINKI DIVIDED SWIND ED 7"）。
 * 字只能由 Canvas 叠加（封面卡 + 字幕），那才是可控的。
 * 上游品牌（亦凡/千川）已经在 sanitizeBrand 里换成 XNOW，这里再把 XNOW 也剔掉。
 */
export function stripBrandForImage(text, brand, brandUrl) {
  if (typeof text !== 'string' || !text) return text;
  const b = brand || BRAND;
  let out = text;
  if (brandUrl) out = out.split(brandUrl).join(' ');
  out = out.replace(/xnow\.taikon\.top/gi, ' ');
  // 品牌名整词剔掉：英文按词边界，中文没有词边界只能全文替换
  if (/^[\x00-\x7F]+$/.test(b)) {
    const esc = b.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(`\\b${esc}\\b`, 'gi'), ' ');
  } else {
    out = out.split(b).join(' ');
  }
  return out
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([,.;:])/g, '$1')
    .replace(/^[\s,;:]+|[\s,;:]+$/g, '')
    .trim();
}

/**
 * 递归归一一个内容对象（原地改），返回**被改过的字段路径** —— 日志要说清楚改了什么，
 * 不能静默把模型写的标题换掉。只碰字符串：数组、嵌套对象都走一遍，数字/布尔不动。
 * @param {object} obj
 * @returns {string[]} 形如 ['title_zh', 'scenes[2].scene_text_zh']
 */
export function sanitizeBrandDeep(obj, brand) {
  const changed = [];
  const walk = (v, p) => {
    if (typeof v === 'string') {
      const after = sanitizeBrand(v, brand);
      if (after !== v) {
        changed.push(p || '(root)');
        return after;
      }
      return v;
    }
    if (Array.isArray(v)) {
      for (let i = 0; i < v.length; i++) v[i] = walk(v[i], `${p}[${i}]`);
      return v;
    }
    if (v && typeof v === 'object') {
      for (const k of Object.keys(v)) v[k] = walk(v[k], p ? `${p}.${k}` : k);
      return v;
    }
    return v;
  };
  walk(obj, '');
  return changed;
}

/**
 * 文案 / 描述末尾那一行品牌网址。
 *
 * 两个开关打架时以 noContact 为准（2026-12-13，客户口径「绝对不许留微信 / QQ / 网址」）：
 *   - noContact 开着 → 整行不拼，brandUrl 填了也不算。默认就是开（`config/default.json` 的 content.noContact，
 *     配置页没有这个开关，要关就改 user.json 顶层 noContact:false）
 *   - noContact 关着 → 填了就拼，没填就不拼
 * 之前只看 brandUrl 填没填，填了就无脑拼在最末行，和同一条提示词里的合规规则自相矛盾。
 */
export function brandLineFor(policy = {}) {
  if (policy && policy.noContact) return '';
  const url = String((policy && policy.brandUrl) || '').trim();
  return url ? `\n${url}` : '';
}
