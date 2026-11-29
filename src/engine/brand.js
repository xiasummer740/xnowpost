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

export const BRAND = 'XNOW';

/** 顺序即优先级：长词必须排在短词前面，否则「亦凡千川工作室」会被先切成「XNOW千川工作室」 */
const REPLACEMENTS = [
  // —— 上游工作室招牌 ——
  [/亦凡千川工作室/g, BRAND],
  [/亦凡千川传媒/g, BRAND],
  [/亦凡千川/g, BRAND],
  [/千川工作室/g, BRAND],
  [/亦凡工作室/g, BRAND],
  [/亦凡/g, BRAND],

  // —— 平台内部术语 → 业务名 ——
  [/千川播放/g, '付费流量播放'],
  [/千川点赞/g, '互动点赞'],
  [/千川观场/g, '直播观场'],
  [/千川/g, '付费流量'],

  // —— 拼音 / 英文写法（大小写都算） ——
  [/\byi[\s_-]?fan\b/gi, BRAND],
  [/\bqian[\s_-]?chuan\b/gi, BRAND],
];

/**
 * 单条字符串归一。非字符串原样返回（null/undefined/数字都安全）。
 * 幂等：XMOW 本身不在替换表里，跑两遍等于跑一遍。
 */
export function sanitizeBrand(text) {
  if (typeof text !== 'string' || !text) return text;
  let out = text;
  for (const [re, to] of REPLACEMENTS) out = out.replace(re, to);
  // 「XNOW」连写多份时收一下（"XNOW XNOW 工作室" 这种替换残留）
  return out.replace(/\bXNOW(\s+XNOW)+\b/g, BRAND).trim();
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
export function stripBrandForImage(text) {
  if (typeof text !== 'string' || !text) return text;
  return text
    .replace(/xnow\.taikon\.top/gi, ' ')
    .replace(/\bxnow\b/gi, ' ')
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
export function sanitizeBrandDeep(obj) {
  const changed = [];
  const walk = (v, p) => {
    if (typeof v === 'string') {
      const after = sanitizeBrand(v);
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
