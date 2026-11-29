/**
 * 待发队列「按账号过滤」—— 纯逻辑。
 *
 * 2026-11-15 审计 P1-8：`scanUnpublished` 只按平台算，**不看这个平台有没有账号**。
 * 于是首页/助手看到的队列里，小红书/ Facebook / X 都有"候选 22 条"，
 * 而配置里这三个平台一个账号都没有 —— 点发布只会白开一次扫描然后跳过。
 * 更典型的：YouTube 积压 409 条（发过一次的会话对 YouTube 仍是"未发"），看着像出了问题。
 *
 * 口径：
 *   · 请求里点名了平台 → 就用那个平台（用户明确要看，哪怕没账号也让他看）；
 *   · 没点名 → 只列出**配置里真有账号**的平台，按账号数降序（常用的排前面）；
 *   · 平台顺序稳定（同样账号数按字母），避免每次刷新顺序乱跳。
 */

/** @returns {{platform:string, count:number}[]} 按账号数降序、同数按字母 */
export function platformsWithAccounts(accounts = []) {
  const counts = new Map();
  for (const a of (Array.isArray(accounts) ? accounts : [])) {
    const p = String((a && a.platform) || 'tiktok').toLowerCase().trim();
    if (!p) continue;
    counts.set(p, (counts.get(p) || 0) + 1);
  }
  return [...counts.entries()]
    .map(([platform, count]) => ({ platform, count }))
    .sort((a, b) => b.count - a.count || a.platform.localeCompare(b.platform));
}

/**
 * 决定这次队列扫描要用哪些平台。
 * @param {object} opts
 * @param {string} [opts.requested] 请求里点名的平台
 * @param {object[]} opts.accounts   配置里的账号
 * @param {string[]} [opts.fallback] 一个账号都没有时的兜底（默认 tiktok，历史行为）
 * @returns {string[]}
 */
export function resolveQueuePlatforms({ requested = '', accounts = [], fallback = ['tiktok'] } = {}) {
  const req = String(requested || '').trim().toLowerCase();
  if (req) return [req];
  const list = platformsWithAccounts(accounts).map((x) => x.platform);
  return list.length ? list : (Array.isArray(fallback) && fallback.length ? fallback : ['tiktok']);
}
