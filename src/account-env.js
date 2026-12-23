/**
 * 账号 → 环境 的分配规则（界面导入、命令行批量登录**共用这一份**）。
 *
 * 为什么要有它（2026-10-24 用户提问「我要加 1 个 / 10 个 / 20 个号，怎么最方便」）：
 * 老规则是「文件第 N 行 = TKNN」，于是想加第 11 个号就得把前 10 个号也写进文件；
 * 只给新增的号，新号会被按行号错配到 TK01 并**覆盖掉 TK01 的凭据**（真事故级风险）。
 *
 * 新规则：
 *   1. 用户名已经登记过（`env-accounts.json` 里查得到）→ 永远留在它原来的环境，绝不搬家；
 *   2. 用户名没登记过、但**邮箱对得上**某个已登记的环境 → 也算同一个号（认到原环境）。
 *      为什么要有这条（2026-10-24 真实事故）：TK01 改过用户名（`demo_old_handle` → `demo_legacy_handle`），
 *      再导入那份老账号文件时，旧用户名匹配不上 → 被当成新号分了 `TK12`，
 *      结果同一个号在凭据文件里出现两条（邮箱/密码/2FA 完全一样），而浏览器内核里根本没有 TK12 环境。
 *      TikTok 的邮箱唯一，所以「邮箱相同 = 同一个号」，把它认回原环境并顺手更新用户名即可。
 *   3. 新用户名 → 分配**当前最小的空号**（TK11、TK12…），不会碰已有环境；
 *   4. 同一份文件里重复的同一用户名只分配一次，重复行标记 `duplicate: true`（调用方跳过）。
 *
 * @param {Array<{username?:string, email?:string}>} rows   账号文件解析出来的行（顺序即文件顺序）
 * @param {Record<string,{username?:string, email?:string}>} state  `data/env-accounts.json`
 * @param {string[]} [knownEnvs]             浏览器内核里已存在的环境名（用来避开空号撞车）
 * @param {{prefix?:string}} [opts]          `prefix` 环境名前缀，默认 `TK`。
 *                                           2026-12-03 加：导入必须能按平台分配到 INS01 / YT01，
 *                                           原来写死 TK 号段 → Instagram 号导进来被当成 TikTok 环境，
 *                                           平台只能事后去配置页手改。
 * @returns {Array<{index:number, env:string, username:string, duplicate:boolean}>}
 */
/** 平台 ↔ 环境名前缀（与 electron\main.js 的 ENV_PREFIX 同一份口径）。 */
const PREFIX_OF_PLATFORM = {
  tiktok: 'TK',
  instagram: 'INS',
  youtube: 'YT',
  facebook: 'FB',
  x: 'X',
  xiaohongshu: 'XHS',
};
const PLATFORM_OF_PREFIX = {};
for (const [p, pre] of Object.entries(PREFIX_OF_PLATFORM)) PLATFORM_OF_PREFIX[pre] = p;

/**
 * 某个已登记环境属于哪个平台。
 * 优先用记录里的 `platform` 字段；没有就按环境名前缀猜（纯数字环境名 = 历史 TikTok 号段）。
 * @param {string} env
 * @param {{platform?:string}} [rec]
 * @returns {string} 小写平台名；认不出返回空串
 */
function platformOfEnv(env, rec) {
  const p = String((rec && rec.platform) || '').trim().toLowerCase();
  if (p) return p;
  const s = String(env || '').trim().toUpperCase();
  if (/^\d+$/.test(s)) return 'tiktok';
  const m = /^([A-Z]+)/.exec(s);
  if (!m) return '';
  return PLATFORM_OF_PREFIX[m[1]] || '';
}
export function allocateAccountEnvs(rows, state, knownEnvs = [], opts = {}) {
  const prefix = String((opts && opts.prefix) || 'TK').toUpperCase();
  const envOf = (n) => `${prefix}${String(n).padStart(2, '0')}`;

  /**
   * 2026-12-03 复审 G：认领必须按平台过滤，否则会跨平台串号。
   *
   * 老逻辑把 state 里**所有**环境都塞进 byUser/byEmail，不分平台 —— 而 env-accounts.json
   * 的老记录（TK 段）根本没有 platform 字段。于是导入一份 Instagram 账号文件时，
   * 只要某个用户名或邮箱跟某个 TK 环境的撞上，就会「认回」那个 TK 环境，
   * 并把它的邮件/密码/2FA **覆盖成 Instagram 号的** —— 一个号都不能用，还查不出原因。
   *
   * 现在：调用方传 opts.platform 就只在本平台的环境里认领。
   * 不传时保持老行为（命令行批量登录等老调用方不受影响）。
   */
  const wantPlatform = String((opts && opts.platform) || '').trim().toLowerCase();
  const byUser = new Map();
  const byEmail = new Map();
  for (const [env, v] of Object.entries(state || {})) {
    const envPlat = platformOfEnv(env, v);
    // 独立复审 M3：认不出前缀的历史环境名（acc01 / UK07 这类）**不能**一律排除 ——
    // 排除等于「同一个号又分一个新环境」，原凭据脱钩、用户在两个环境里看到同一个号。
    // 认不出就保留：宁可认回原环境，也不新造。
    if (wantPlatform && envPlat && envPlat !== wantPlatform) continue;
    const user = v && v.username ? String(v.username).trim().toLowerCase() : '';
    if (user) byUser.set(user, String(env).toUpperCase());
    const mail = v && v.email ? String(v.email).trim().toLowerCase() : '';
    if (mail) byEmail.set(mail, String(env).toUpperCase());
  }

  const taken = new Set();
  const mark = (env) => {
    let s = String(env || '').trim().toUpperCase();
    if (!s) return;
    // 配置里 TikTok 环境名是纯数字「01」（定时任务靠它点名），状态文件里是「TK01」——
    // 统一成带前缀的再比，否则「01」永远算不进 TK 号段，新号就会撞到 TK01 上。
    if (prefix === 'TK' && /^\d+$/.test(s)) s = `TK${s.padStart(2, '0')}`;
    const m = new RegExp(`^${prefix}(\\d+)$`).exec(s);
    if (m) taken.add(Number(m[1]));
  };
  Object.keys(state || {}).forEach(mark);
  (knownEnvs || []).forEach(mark);

  const nextFree = () => {
    let n = 1;
    while (taken.has(n)) n += 1;
    taken.add(n);
    return envOf(n);
  };

  const seen = new Set();
  const out = [];
  (rows || []).forEach((row, i) => {
    const username = String((row && row.username) || '').trim();
    if (!username) return;
    const key = username.toLowerCase();
    if (seen.has(key)) {
      out.push({ index: i + 1, env: byUser.get(key) || '', username, duplicate: true });
      return;
    }
    seen.add(key);
    let env = byUser.get(key);
    if (!env) {
      // 用户名没匹配上 → 再看邮箱是不是同一个号（改过用户名的情况）
      const mail = String((row && row.email) || '').trim().toLowerCase();
      if (mail) env = byEmail.get(mail);
      if (env) {
        // 认回原环境，并把新用户名记上（旧用户名以后不再需要，但留着也能匹配）
        byUser.set(key, env);
      }
    }
    if (!env) {
      env = nextFree();
      byUser.set(key, env);
    }
    out.push({ index: i + 1, env, username, duplicate: false });
  });
  return out;
}
