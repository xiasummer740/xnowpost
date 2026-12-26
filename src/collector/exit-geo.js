/**
 * 出口地理：回答一个问题 —— **这个环境此刻从哪出去、那里的钟点是什么**。
 *
 * 为什么需要它（2026-12-26 老板在 B 机用 ipip.la 测出 `时区 -30分 / 语言 -25分`）：
 *   `env-defaults.js` 的默认时区是**写死的** `America/Los_Angeles`，
 *   `geo-defaults.js` 的 `COUNTRY_GEO` 只到**国家**粒度（US 一律 `America/New_York`）。
 *   两者都对不上真实出口：
 *     · 写死 LA → 出口在纽约/东京/法兰克福的号，报洛杉矶；
 *     · 只按国家 US → 洛杉矶的号报纽约（TK07/TK09 现在就是这么错的）。
 *   而节点 IP 会漂（NTT 池轮换），只在「建环境那一刻」查一次，之后永远没人复查。
 *
 * 数据来源分两步，都不需要新依赖：
 *   ① 浏览器内核 `GET /profiles/{env}/ip-check` —— 它**走这个环境自己的代理**去问，
 *      返回 `{ exit_ip, country, sources:[{ip,country,city}...] }`。
 *      （字段名是 `exit_ip`，2026-11-28 踩过读 `ip` 恒空的坑，见 electron/main.js:6690）
 *   ② 拿 ①的 `exit_ip` 直连 ip-api **batch** 接口查归属。
 *      直连是因为这只是查数据库，不需要经过那条代理；`timezone` 字段由 ip-api 直接给出，
 *      不用本地维护「城市 → 时区」表（那种表漏一个城市就编错一个时区）。
 *      batch 一次能查 100 个 IP，且只算一次配额（免费版限 45 次/分钟，按请求源算）。
 *
 * 失败一律返回 null，**绝不猜**：宁可保持原值，也不拿编出来的时区去改指纹。
 */

/** 缓存多久。节点 IP 不会秒级变化，30 分钟内重复启动同一个环境不必再查。 */
const DEFAULT_CACHE_MS = 30 * 60 * 1000;

const IP_API_BATCH = 'http://ip-api.com/batch';
const FIELDS = 'status,message,country,countryCode,regionName,city,timezone,query';

/** key = 出口 IP，value = { at:number, geo:object } */
const cache = new Map();

/** 测试用：清掉缓存 */
export function clearExitGeoCache() {
  cache.clear();
}

/**
 * 从 ip-check 的返回里挑出出口 IP。
 * 优先 `exit_ip`（内核实测字段），退回 `sources[].ip` 里第一个非空值。
 * @returns {string} 空串表示没测出来
 */
export function parseExitIp(payload) {
  const d = payload || {};
  const direct = String(d.exit_ip || d.ip || '').trim();
  if (direct) return direct;
  const srcs = Array.isArray(d.sources) ? d.sources : [];
  for (const s of srcs) {
    const ip = String(s?.ip || '').trim();
    if (ip) return ip;
  }
  return '';
}

/**
 * 批量查 IP 的地理（含 `timezone`）。
 * 命中缓存的不再请求；只把没缓存的发出去。
 * @param {string[]} ips
 * @param {{axios:any, timeout?:number, cacheMs?:number}} opts
 * @returns {Promise<Map<string,{country:string,countryCode:string,city:string,timezone:string,region:string}>>}
 */
export async function lookupGeoByIps(ips, opts = {}) {
  const out = new Map();
  const list = [...new Set((Array.isArray(ips) ? ips : []).map((s) => String(s || '').trim()).filter(Boolean))];
  if (!list.length) return out;

  const cacheMs = Number.isFinite(opts.cacheMs) ? Number(opts.cacheMs) : DEFAULT_CACHE_MS;
  const now = Date.now();
  const miss = [];
  for (const ip of list) {
    const hit = cache.get(ip);
    if (hit && now - hit.at < cacheMs) out.set(ip, hit.geo);
    else miss.push(ip);
  }
  if (!miss.length) return out;

  const { axios } = opts;
  if (!axios || typeof axios.post !== 'function') return out;

  /**
   * 默认 5 秒。ip-api 正常 300ms 内就回，慢到 5 秒说明这条路已经不通，
   * 该立刻放弃而不是陪着等 —— 这个查询在「点启动」的同步路径上。
   */
  const timeout = Number.isFinite(opts.timeout) ? Number(opts.timeout) : 5000;
  let rows = [];
  try {
    const body = miss.map((ip) => ({ query: ip, fields: FIELDS }));
    const r = await axios.post(IP_API_BATCH, body, {
      timeout,
      validateStatus: () => true,
      // ip-api 免费版只吃 http；显式带上，免得被 axios 的全局代理配置带走
      headers: { 'Content-Type': 'application/json' },
    });
    rows = Array.isArray(r.data) ? r.data : [];
  } catch (_) {
    return out;   // 查不到就只返回缓存里有的，绝不编
  }

  for (const row of rows) {
    if (!row || String(row.status || '') !== 'success') continue;
    const ip = String(row.query || '').trim();
    if (!ip) continue;
    const geo = {
      country: String(row.country || ''),
      countryCode: String(row.countryCode || '').toUpperCase(),
      region: String(row.regionName || ''),
      city: String(row.city || ''),
      timezone: String(row.timezone || ''),
    };
    // 没有时区的行等于没用，别拿它去改指纹
    if (!geo.timezone) continue;
    cache.set(ip, { at: now, geo });
    out.set(ip, geo);
  }
  return out;
}

/**
 * 端到端：环境 → 出口 IP → 出口时区。
 *
 * @param {string} env 环境名
 * @param {object} opts
 * @param {any}    opts.axios      必填（避免这个文件自己再 import 一份）
 * @param {any}    [opts.ipCheckData] 已经调过 ip-check 的话直接传进来，省一次 HTTP
 * @param {string} [opts.base]     内核 API 地址，`opts.ipCheckData` 没给时用它自己调
 * @param {Function} [opts.foxReq] 主进程的 foxReq（带鉴权头），有就优先用
 * @param {number} [opts.timeout]
 * @param {number} [opts.ipCheckTimeout] ip-check 自己的超时。**启动前那条路径要传小一点**
 *   （8 秒级）—— 代理不通时 ip-check 会干等到超时，不能让「启动浏览器」陪着等 25 秒。
 * @returns {Promise<null|{ip:string,country:string,countryCode:string,region:string,city:string,timezone:string}>}
 */
export async function resolveExitGeo(env, opts = {}) {
  const name = String(env || '').trim();
  if (!name) return null;
  const axios = opts.axios;
  if (!axios) return null;
  const ipTimeout = Number.isFinite(opts.ipCheckTimeout) ? Number(opts.ipCheckTimeout) : 25000;

  let payload = opts.ipCheckData || null;
  if (!payload) {
    try {
      if (typeof opts.foxReq === 'function') {
        const r = await opts.foxReq({ url: `/profiles/${encodeURIComponent(name)}/ip-check`, timeout: ipTimeout });
        if (!r || (r.status && r.status >= 400)) return null;
        payload = r.data || null;
      } else if (opts.base) {
        const r = await axios.get(`${opts.base}/profiles/${encodeURIComponent(name)}/ip-check`, {
          timeout: ipTimeout,
          validateStatus: () => true,
        });
        if (r.status >= 400) return null;
        payload = r.data || null;
      } else {
        return null;
      }
    } catch (_) {
      return null;
    }
  }

  const ip = parseExitIp(payload);
  if (!ip) return null;

  const map = await lookupGeoByIps([ip], { axios, timeout: opts.timeout, cacheMs: opts.cacheMs });
  const geo = map.get(ip);
  if (!geo || !geo.timezone) return null;

  return { ip, ...geo };
}

/**
 * 给界面用的一句话描述，例如 `Los Angeles, California / US / America/Los_Angeles`。
 */
export function describeExitGeo(geo) {
  if (!geo) return '';
  const place = [geo.city, geo.region].filter(Boolean).join(', ');
  return [place, geo.countryCode, geo.timezone].filter(Boolean).join(' / ');
}
