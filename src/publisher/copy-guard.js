/**
 * 发布前「文案风险」预检 —— **只提示，不阻断**。
 *
 * 为什么要有它（2026-12-21 实测）：
 *   这批 10 个号里的 6 条作品，发布时全部打印 `✅ 审查完成，本条作品已公开`（24–45 秒），
 *   2 小时后用旁观号复查，只剩 3 条 —— TK51 / TK52 / TK54 变成 `Video isn't available`，
 *   TK53 更早，主页上直接盖着 `aria-label="Community Guidelines violation"`。
 *   被撤的 3 条标题长这样：
 *     ·「冲杯咖啡的功夫，曝光涨了 3 倍？」          / "3x exposure while brewing coffee?"
 *     ·「冲咖啡的15秒，我顺手让账号涨了2000播放」    / "15s coffee break, 2k more views on my account"
 *     ·「3招让播放翻倍，第2个我藏了半年」            / "3 tips to double views, #2 I hid for months"
 *   共同点不是"咖啡"，是**承诺涨曝光/涨播放/涨粉**。这类表述平台按"虚假承诺 / 诱导互动"处理，
 *   机器审核事后撤片。文案本身有问题的时候，发出去等于白发 —— 而软件当时一句话都没有。
 *
 * 所以这里做的是「发之前提一句」：命中就 warn 一行日志，让人看见，但**不改变任何发布行为**。
 * 判据宁松不严：漏报只是少一句提醒，误报会逼着人去改本来没问题的文案。
 *
 * 不做什么：不判断画外音/视频内容，不做平台官方规则的完整镜像，不替人改文案。
 */

/** @typedef {{name: string, why: string, res: RegExp[]}} Rule */

/** @type {Rule[]} */
const RULES = [
  {
    name: '涨数据承诺',
    why: '平台把「保证/承诺涨曝光、涨播放、涨粉」按虚假承诺处理，是撤片高发区',
    res: [
      /(曝光|播放|流量|粉丝|账号|阅读)[^。！？\n]{0,8}(涨了|翻了|翻倍|飙升|起飞|爆了)/,
      /(涨|翻)了?\s*[0-9一二三四五六七八九十]+\s*(倍|万|千)/,
      /[0-9]+\s*倍(曝光|播放|流量|粉丝)/,
      /翻倍|涨粉|互粉|刷粉|刷量|刷赞|刷播放|买粉|僵尸粉/,
      /doubl(e|ed|ing)\s+(your\s+)?(views?|exposure|followers?)/i,
      /[0-9]+\s*x\s+(more\s+)?(exposure|views?|followers?)/i,
    ],
  },
  {
    name: '报价/变现',
    why: '出现价格或收费标准，容易被判「商业推广 / 站外交易」',
    res: [
      /[0-9]+(\.[0-9]+)?\s*(元|块钱|rmb|人民币)/i,
      /收费|报价|价格表|多少钱一次|免费送/,
    ],
  },
  {
    name: '站外引流',
    why: '联系方式、二维码、外链是硬红线，一条就够下架',
    res: [
      /加(微信|vx|v信|whatsapp|telegram|tg)|私信我|扫码|二维码/i,
      /t\.me\/|wa\.me\/|https?:\/\/[a-z0-9.-]+/i,
    ],
  },
  {
    name: '诱导/绝对化',
    why: '限时、免费领、保证爆火属于诱导话术，同样进审核队列',
    res: [/限时|免费领|名额有限|最后一波|稳赚|包上热门|保证(涨|火|爆)/],
  },
];

/**
 * 检查一段文案（标题/描述）的风险。
 * @param {string} text
 * @returns {{level: 'ok'|'warn', hits: {name: string, why: string, sample: string}[], advice: string}}
 */
export function checkCopyRisk(text) {
  const src = String(text ?? '');
  const hits = [];
  if (src.trim()) {
    for (const rule of RULES) {
      for (const re of rule.res) {
        const m = src.match(re);
        if (!m) continue;
        hits.push({ name: rule.name, why: rule.why, sample: m[0] });
        break; // 同一条规则命中一次就够，别把「涨粉」数 5 遍
      }
    }
  }
  const advice = hits.length
    ? `文案命中 ${hits.map((h) => `「${h.sample}」→ ${h.name}`).join('；')}（${hits[0].why}）`
    : '';
  return { level: hits.length ? 'warn' : 'ok', hits, advice };
}

/** 给日志用的一行话；没问题时返回空串，调用方直接不打印 */
export function copyRiskLine(text) {
  const r = checkCopyRisk(text);
  return r.level === 'warn' ? `⚠️ 文案风险：${r.advice}。发出去也可能 2 小时内被撤，建议改文案再发。` : '';
}
