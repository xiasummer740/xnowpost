/**
 * 出口地区 → 浏览器指纹默认值（时区 / 语言）
 *
 * 为什么要有这个文件（2026-12-01 全流程审查 P0-8）：
 * 新建环境时 `DEFAULT_TIMEZONE='America/Los_Angeles'`、`DEFAULT_UI_LOCALE='en-US'`
 * 是**写死的常量**，跟这个环境实际走哪条 SK5 出口毫无关系。
 * 结果：出口是日本/德国/巴西的节点，浏览器却报洛杉矶时区 —— IP 与时区矛盾是
 * 平台侧判定"伪装/机房号"最廉价的一条信号；而且 N 个号时区一字不差，跨号关联立刻成立。
 *
 * 这里的表只做"国家码 → 该地区最自然的一组值"，纯函数、无 IO，方便单测。
 * 真正的 IP 归属查询由主进程调浏览器内核的 `/profiles/<env>/ip-check` 完成。
 */

/** 国家码（ISO-3166 alpha-2，大写）→ { timezone, locale } */
export const COUNTRY_GEO = {
  US: { timezone: 'America/New_York', locale: 'en-US' },
  CA: { timezone: 'America/Toronto', locale: 'en-CA' },
  GB: { timezone: 'Europe/London', locale: 'en-GB' },
  AU: { timezone: 'Australia/Sydney', locale: 'en-AU' },
  NZ: { timezone: 'Pacific/Auckland', locale: 'en-NZ' },
  IE: { timezone: 'Europe/Dublin', locale: 'en-IE' },
  DE: { timezone: 'Europe/Berlin', locale: 'de-DE' },
  FR: { timezone: 'Europe/Paris', locale: 'fr-FR' },
  ES: { timezone: 'Europe/Madrid', locale: 'es-ES' },
  IT: { timezone: 'Europe/Rome', locale: 'it-IT' },
  NL: { timezone: 'Europe/Amsterdam', locale: 'nl-NL' },
  BE: { timezone: 'Europe/Brussels', locale: 'nl-BE' },
  SE: { timezone: 'Europe/Stockholm', locale: 'sv-SE' },
  NO: { timezone: 'Europe/Oslo', locale: 'nb-NO' },
  DK: { timezone: 'Europe/Copenhagen', locale: 'da-DK' },
  FI: { timezone: 'Europe/Helsinki', locale: 'fi-FI' },
  PL: { timezone: 'Europe/Warsaw', locale: 'pl-PL' },
  CZ: { timezone: 'Europe/Prague', locale: 'cs-CZ' },
  PT: { timezone: 'Europe/Lisbon', locale: 'pt-PT' },
  BR: { timezone: 'America/Sao_Paulo', locale: 'pt-BR' },
  MX: { timezone: 'America/Mexico_City', locale: 'es-MX' },
  AR: { timezone: 'America/Argentina/Buenos_Aires', locale: 'es-AR' },
  CL: { timezone: 'America/Santiago', locale: 'es-CL' },
  CO: { timezone: 'America/Bogota', locale: 'es-CO' },
  RU: { timezone: 'Europe/Moscow', locale: 'ru-RU' },
  UA: { timezone: 'Europe/Kiev', locale: 'uk-UA' },
  TR: { timezone: 'Europe/Istanbul', locale: 'tr-TR' },
  JP: { timezone: 'Asia/Tokyo', locale: 'ja-JP' },
  KR: { timezone: 'Asia/Seoul', locale: 'ko-KR' },
  CN: { timezone: 'Asia/Shanghai', locale: 'zh-CN' },
  TW: { timezone: 'Asia/Taipei', locale: 'zh-TW' },
  HK: { timezone: 'Asia/Hong_Kong', locale: 'zh-HK' },
  SG: { timezone: 'Asia/Singapore', locale: 'en-SG' },
  MY: { timezone: 'Asia/Kuala_Lumpur', locale: 'ms-MY' },
  TH: { timezone: 'Asia/Bangkok', locale: 'th-TH' },
  VN: { timezone: 'Asia/Ho_Chi_Minh', locale: 'vi-VN' },
  ID: { timezone: 'Asia/Jakarta', locale: 'id-ID' },
  PH: { timezone: 'Asia/Manila', locale: 'en-PH' },
  IN: { timezone: 'Asia/Kolkata', locale: 'en-IN' },
  AE: { timezone: 'Asia/Dubai', locale: 'ar-AE' },
  SA: { timezone: 'Asia/Riyadh', locale: 'ar-SA' },
  IL: { timezone: 'Asia/Jerusalem', locale: 'he-IL' },
  EG: { timezone: 'Africa/Cairo', locale: 'ar-EG' },
  ZA: { timezone: 'Africa/Johannesburg', locale: 'en-ZA' },
  NG: { timezone: 'Africa/Lagos', locale: 'en-NG' },
};

/**
 * 国家码 → { country, timezone, locale }；认不出来返回 null（调用方保持原默认值）。
 * 传入 '..'、空串、null 一律返回 null —— 不能拿一个瞎猜的值去改指纹。
 */
export function geoForCountry(code) {
  const c = String(code || '').trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(c)) return null;
  const hit = COUNTRY_GEO[c];
  return hit ? { country: c, timezone: hit.timezone, locale: hit.locale } : null;
}

/**
 * 时区属于哪个大洲（只用来做"明显不是一个洲"的粗判）。
 * 与 src/account-health.js 里的 TZ_REGION_HINT 同口径，但这里只出大洲名，便于单测。
 */
export function timezoneRegion(tz) {
  const s = String(tz || '');
  if (s.startsWith('America/')) return 'americas';
  if (s.startsWith('Europe/')) return 'europe';
  if (s.startsWith('Asia/')) return 'asia';
  if (s.startsWith('Africa/')) return 'africa';
  if (s.startsWith('Australia/') || s.startsWith('Pacific/')) return 'oceania';
  return '';
}

/** 时区里的大城市名 → 国家码（给"没有 ip-check 结果时按已知城市判断"用） */
const CITY_COUNTRY = {
  'America/New_York': 'US',
  'America/Los_Angeles': 'US',
  'America/Chicago': 'US',
  'America/Toronto': 'CA',
  'Europe/London': 'GB',
  'Europe/Berlin': 'DE',
  'Europe/Paris': 'FR',
  'Europe/Madrid': 'ES',
  'Europe/Rome': 'IT',
  'Asia/Tokyo': 'JP',
  'Asia/Seoul': 'KR',
  'Asia/Shanghai': 'CN',
  'Asia/Singapore': 'SG',
  'America/Sao_Paulo': 'BR',
  'Australia/Sydney': 'AU',
};

/**
 * 给健康体检用：出口国家与时区是否"明显不是一个洲"。
 * 返回 { mismatch:boolean, countryRegion, tzRegion } —— 只在两边都能判出来时才说 mismatch。
 */
export function checkTimezoneMatchesCountry(countryCode, timezone) {
  const geo = geoForCountry(countryCode);
  const tzRegion = timezoneRegion(timezone);
  if (!geo || !tzRegion) return { mismatch: false, countryRegion: '', tzRegion };
  const countryRegion = timezoneRegion(geo.timezone);
  return { mismatch: countryRegion !== tzRegion, countryRegion, tzRegion };
}

/** 城市 → 国家码（认不出返回空串） */
export function countryFromTimezone(timezone) {
  return CITY_COUNTRY[String(timezone || '')] || '';
}
