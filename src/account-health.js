/**
 * 账号健康自检 —— 把「账号为什么会被要求验证」变成可见的红黄绿灯。
 *
 * 2026-11-14 用户报「账号刚登录就好好的，很快就卡、然后要手机号验证」，
 * 排查结论是三类信号叠加（按严重程度）：
 *   ① **出口 IP**：所有环境共用一条 vless 上游（机房 IP）→ Ins/TikTok 判"账号农场"
 *   ② **指纹与 IP 矛盾**：美国 IP + 中文浏览器语言（我们改 locale 造成的）→ 典型伪装信号
 *   ③ **行为节奏**：同 IP 批量注册、刚登录就发内容、一天多条
 *
 * 这个模块只做**判断**（纯函数，好测），不碰 IO。
 * 数据由主进程收集：浏览器内核的 locale/timezone、ip-check 的地区、
 * 配置里的 platform/username、资料缓存的 accountState、发布账本与养号证据。
 */

/** 国家码 → 该地区最自然的浏览器语言（只列常见的；查不到就用 en-US 兜底） */
const COUNTRY_LOCALE = {
  US: 'en-US', CA: 'en-CA', GB: 'en-GB', AU: 'en-AU', NZ: 'en-NZ', IE: 'en-IE',
  DE: 'de-DE', FR: 'fr-FR', ES: 'es-ES', IT: 'it-IT', NL: 'nl-NL', BE: 'nl-BE',
  SE: 'sv-SE', NO: 'nb-NO', DK: 'da-DK', FI: 'fi-FI', PL: 'pl-PL', CZ: 'cs-CZ',
  PT: 'pt-PT', BR: 'pt-BR', MX: 'es-MX', AR: 'es-AR', CL: 'es-CL', CO: 'es-CO',
  RU: 'ru-RU', UA: 'uk-UA', TR: 'tr-TR', JP: 'ja-JP', KR: 'ko-KR',
  CN: 'zh-CN', TW: 'zh-TW', HK: 'zh-HK', SG: 'en-SG', MY: 'ms-MY',
  TH: 'th-TH', VN: 'vi-VN', ID: 'id-ID', PH: 'en-PH', IN: 'en-IN',
  AE: 'ar-AE', SA: 'ar-SA', IL: 'he-IL', EG: 'ar-EG', ZA: 'en-ZA', NG: 'en-NG',
};

/** 时区前缀 → 大致对应的地区（粗判，只用来发现"时区和 IP 明显不是一个洲"） */
const TZ_REGION_HINT = {
  'America/': 'US-CA-BR-MX-AR-CL-CO',
  'Europe/': 'GB-DE-FR-ES-IT-NL-BE-SE-NO-DK-FI-PL-CZ-PT-RU-UA-TR-IE',
  'Asia/': 'CN-TW-HK-JP-KR-SG-MY-TH-VN-ID-PH-IN-AE-SA-IL',
  'Africa/': 'ZA-EG-NG',
  'Australia/': 'AU-NZ',
};

const HIGH = 'high';
const MID = 'mid';

/**
 * 单个账号的体检。
 *
 * @param {object} acct
 * @param {string} acct.env
 * @param {string} [acct.platform]      tiktok / instagram
 * @param {string} [acct.username]
 * @param {string} [acct.accountState]  ok / suspended / challenge / ''
 * @param {string} [acct.ipCountry]     出口 IP 的国家码（ip-check 的 country）
 * @param {string} [acct.locale]        浏览器内核 profile 的 locale
 * @param {string} [acct.timezone]
 * @param {string} [acct.exitTimezone]  出口 IP 的**真实**时区（ip-api 直返，2026-12-26 加）。
 *   有它就做城市级比对：「时区写纽约、出口在洛杉矶」这种同国跨州的矛盾，
 *   下面按大洲判的老逻辑永远看不出来。没有就退回老逻辑。
 * @param {number} [acct.sameIpCount]   同一个出口 IP 上绑了几个号
 * @param {number} [acct.todayPublish]  今天已发布条数
 * @param {number} [acct.todayWarmup]   今天养号次数
 * @param {number} [acct.accountAgeDays] 账号（环境）建立多少天了
 * @param {string} [acct.ownerIpType]   'residential' | 'datacenter' | ''（未知）
 * @returns {{ env, level:'ok'|'warn'|'bad', score:number, issues:Array<{level, text}> }}
 */
export function judgeAccountHealth(acct = {}) {
  const issues = [];
  const country = String(acct.ipCountry || '').toUpperCase();
  const locale = String(acct.locale || '').trim();
  const tz = String(acct.timezone || '').trim();
  const sameIp = Number(acct.sameIpCount || 0);
  const todayPublish = Number(acct.todayPublish || 0);
  const age = Number(acct.accountAgeDays || 0);

  // ── ① 账号状态（最硬的信号）────────────────────────────
  const state = String(acct.accountState || '').toLowerCase();
  if (state === 'suspended') {
    issues.push({ level: HIGH, text: '已被平台停用 —— 这个号发不了也养不了，换号' });
  } else if (state === 'challenge') {
    issues.push({ level: HIGH, text: '被要求人工验证（手机号/真人验证）—— 过不了就换号' });
  }

  // ── ② 语言 vs 出口地区 ────────────────────────────────
  if (country && locale) {
    const want = COUNTRY_LOCALE[country];
    const localeBase = locale.split('-')[0].toLowerCase();
    if (want && localeBase !== want.split('-')[0].toLowerCase()) {
      issues.push({
        level: HIGH,
        text: `浏览器语言 ${locale} 与出口地区 ${country} 不符（建议 ${want}）—— 这是最典型的伪装信号`,
      });
    }
  }

  /**
   * ── ③ 时区 vs 出口 ────────────────────────────────────
   * 2026-12-26 升级：拿到出口**真实时区**时按城市级比对。
   * 为什么必须升级：老逻辑只认「大洲不同」，`America/Los_Angeles` 配纽约出口同属
   * americas → 判为一致。ipip.la 那种检测一眼就扣 30 分，我们自己的体检却报"正常"。
   * 拿不到出口时区（代理断 / 查不到）就退回大洲判据，宁可漏报不可误报。
   */
  const exitTz = String(acct.exitTimezone || '').trim();
  if (exitTz && tz) {
    if (exitTz !== tz) {
      issues.push({
        level: HIGH,
        text: `时区 ${tz} 与出口实际时区 ${exitTz} 不一致 —— 平台一眼看出"时区和 IP 不在同一地"，这是伪装号最廉价的指纹`,
      });
    }
  } else if (country && tz) {
    const hintKey = Object.keys(TZ_REGION_HINT).find((p) => tz.startsWith(p));
    if (hintKey && !TZ_REGION_HINT[hintKey].includes(country)) {
      issues.push({
        level: MID,
        text: `时区 ${tz} 与出口地区 ${country} 看着不是一个地方 —— 建议让时区跟随出口 IP`,
      });
    }
  }

  // ── ④ 同 IP 上有几个号（机房 IP + 多号 = 账号农场特征）──
  if (sameIp > 5) {
    issues.push({ level: HIGH, text: `${sameIp} 个号共用同一个出口 IP —— 平台最容易判"批量注册"` });
  } else if (sameIp >= 3) {
    issues.push({ level: MID, text: `${sameIp} 个号共用同一个出口 IP —— 尽量一号一 IP` });
  }

  // ── ⑤ 出口 IP 类型（能查到才判）────────────────────────
  if (String(acct.ipType || '').toLowerCase() === 'datacenter') {
    issues.push({ level: MID, text: '出口是机房 IP（数据中心）—— 风控等级比住宅/移动 IP 高，长期做号建议换住宅' });
  }

  /**
   * 出口根本测不出来（代理不通 / ip-check 报错）。
   * 2026-11-28 加：以前这种情况 ipKey 是空、sameIpCount 恒为 1，看着"一切正常"，
   * 实际这个号连不上网 —— 比"共用 IP"更该先说。
   */
  if (String(acct.ipError || '').trim()) {
    issues.push({ level: MID, text: `出口 IP 测不出来（${String(acct.ipError).slice(0, 40)}）—— 这条代理现在多半是断的` });
  }

  // ── ⑥ 行为节奏 ────────────────────────────────────────
  if (todayPublish > 2) {
    issues.push({ level: MID, text: `今天已经发了 ${todayPublish} 条 —— 新号一天 1 条更安全` });
  }
  if (age >= 0 && age <= 2 && todayPublish > 0) {
    issues.push({ level: MID, text: `账号才 ${age} 天就发了内容 —— 建议先养 2~3 天再发` });
  }

  // 打分：high -30，mid -12，底线 0
  let score = 100;
  for (const it of issues) score -= it.level === HIGH ? 30 : 12;
  score = Math.max(0, Math.min(100, score));
  const level = issues.some((i) => i.level === HIGH) ? 'bad' : (issues.length ? 'warn' : 'ok');
  return { env: String(acct.env || ''), level, score, issues };
}

/**
 * 批量体检 + 汇总。返回每个账号的结果，以及"整批"的公共风险
 * （比如"18 个号共用一个 IP"这种事，逐条看不出来，要单独说一句）。
 */
export function summarizeHealth(accounts = []) {
  const rows = accounts.map((a) => ({ ...judgeAccountHealth(a), platform: a.platform || '', username: a.username || '' }));
  const byIp = new Map();
  for (const a of accounts) {
    /**
     * 分组键只认 IP。**不要退到 `ipCountry`**（2026-11-28 实际踩到）：
     * 一批号全在美国，一退就把 N 个不同 IP 算成"同一个出口"。
     * 拿不到 IP 时用自己的环境名 = 只跟自己一组。
     */
    const key = String(a.ipKey || a.env || 'unknown');
    byIp.set(key, (byIp.get(key) || 0) + 1);
  }
  const shared = [...byIp.entries()].filter(([, n]) => n >= 3).sort((a, b) => b[1] - a[1]);
  const batch = shared.map(([key, n]) => ({
    level: n > 5 ? HIGH : MID,
    text: `${n} 个号共用出口「${key}」—— 平台侧看到的是同一台机器`,
  }));

  /**
   * 同 /24 网段 = 大概率同一台机房网关/NAT。
   * 弱于"同一个 IP"，但确实是关联信号（205.238.47.x 上挂了 3 个号就是这种情况）。
   * **只进汇总，不逐条扣分** —— 一个号的分不该因为"邻居的 IP"掉档。
   */
  const byNet = new Map();
  for (const a of accounts) {
    const ip = String(a.ipKey || '');
    if (!/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(ip)) continue;
    const net = ip.split('.').slice(0, 3).join('.');
    if (!byNet.has(net)) byNet.set(net, []);
    byNet.get(net).push(ip);
  }
  for (const [net, ips] of byNet) {
    const distinct = new Set(ips).size;
    if (distinct < 3) continue;
    batch.push({
      level: MID,
      text: `${distinct} 个号在同一 /24 网段（${net}.x）—— IP 不同但很可能是同一个机房，弱于同 IP，留意即可`,
    });
  }
  const bad = rows.filter((r) => r.level === 'bad').length;
  const warn = rows.filter((r) => r.level === 'warn').length;
  return {
    rows,
    batch,
    stats: { total: rows.length, ok: rows.length - bad - warn, warn, bad },
  };
}

/** 给界面用的一句话结论 */
export function healthHeadline(stats = {}) {
  const { total = 0, ok = 0, warn = 0, bad = 0 } = stats;
  if (!total) return '还没有账号';
  if (bad) return `${total} 个号：${ok} 正常 · ${warn} 注意 · ${bad} 有风险`;
  if (warn) return `${total} 个号：${ok} 正常 · ${warn} 值得注意`;
  return `${total} 个号全部正常`;
}

export { COUNTRY_LOCALE, TZ_REGION_HINT };
