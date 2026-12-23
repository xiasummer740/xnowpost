/**
 * 同号重复绑定的判定 —— 判断「一个账号是不是同时挂在两个环境上」。
 *
 * 为什么值得单独一个模块：这个结论会**拦登录**（`electron/main.js` 里两处调用），
 * 判错了代价很大 —— 2026-12-09 老板原话：
 *   「重复绑定 判断很有问题，明明没有重复」
 *   「搞的我前两天还删了两个tk账户」
 * 查证结论：他删的那三个（TK18/INS07/INS11）确实是死号，没删错，
 * 但红标本身确实是误报。真机数据（`data/account-profiles.json`）：
 *
 *   TK01 demo_handle_a  createTime 2024-06-12  邮箱 d***1@example.invalid
 *   TK13 demo_handle_a  createTime 2024-07-07  邮箱 d***2@example.invalid
 *
 *   同一个 TikTok 号不可能有两个注册时间，脱敏邮箱也不同 → **两个不同的号**。
 *   根因：`scripts/tk-profile-sync.mjs` 抓不到页面 @handle 时会退回 config 里手填的用户名，
 *   而新建环境时 config 常常是从老环境复制过来的（TK12/13/14 就是这么抄成 TK04/01/03 的）。
 *
 * ⚠️ 判定必须**多判据**，只靠单一判据两种错都会犯（2026-12-10 复审抓出来的）：
 *   - 只看用户名 → 抄来的名字造成误报（老板遇到的就是这个）；
 *   - 只加注册时间 → 一边没抓到 createTime 就漏报，而漏报的后果是**真烧号**，比误报严重。
 *
 * 现在用的是「反证法」：只要有一个**强判据**能证明两者不同，就不是同一个号；
 * 拿不出反证才当作同一个号（保守，宁可提醒老板去看一眼）。
 *   强判据① 注册时间：两边都有且不同 → 铁定不同号
 *   强判据② 脱敏邮箱：两边都有且不同 → 铁定不同号（TikTok 返回的脱敏格式稳定，同号必然完全一致）
 *   强判据③ 平台：两边都有且不同 → 铁定不同号
 *
 * 强判据③ 的由来（2026-12-13 老板：「明明我导入的是TK号，跟INS有啥关系呀」）：
 *   截图里 TK49 `demo_shared_handle` 被标「该号也在 INS01」。查证属实是误报 ——
 *   INS01 是**真实存在的 Instagram 环境**，它的 IG handle 恰好也叫 `demo_shared_handle`，
 *   老板在两个平台用了同一个名字。TikTok 和 Instagram 是**两套互不相干的命名空间**，
 *   同名不代表同一个人，更不会因为同名就触发平台侧的异地登录风控。
 *   原判定只比 username，于是跨平台撞名一律被当成「一个号挂两个环境」。
 */

/** 归一化：字符串 / 时间戳 / 空值都收敛成可比较的串 */
function norm(v) {
  const s = String(v == null ? '' : v).trim().toLowerCase();
  return s;
}

/**
 * 这条记录属于哪个平台 —— 优先用显式字段，缺了就从**环境名前缀**推。
 *
 * 为什么必须能从前缀推：真机数据里 `data/account-profiles.json` 的 TikTok 环境
 * （`TK01` / 纯数字 `01`）**一条都没有 platform 字段**，那是老数据，抓资料时没写；
 * 只有 instagram / youtube 那批有。要是指望调用方一定传 platform，
 * 这个判据对绝大多数 TikTok 环境就是空的 —— 等于没修。
 * 而环境名前缀在本项目里就是平台标识（见 `src/account-env.js`），不含歧义。
 *
 * @returns {string} 'tiktok' / 'instagram' / 'youtube' / ''（认不出）
 */
export function platformOf(entry) {
  const p = norm(entry && entry.platform);
  if (p) return p;
  const env = norm(entry && entry.env);
  if (!env) return '';
  if (env.startsWith('ins')) return 'instagram';
  if (env.startsWith('yt')) return 'youtube';
  if (env.startsWith('tk') || /^\d+$/.test(env)) return 'tiktok';
  return '';
}

/**
 * 两个环境是不是同一个账号？
 * @returns {boolean} true = 判定为同号（会提醒/拦截）
 */
export function sameAccount(a, b) {
  const ua = norm(a && a.username);
  const ub = norm(b && b.username);
  if (!ua || !ub || ua !== ub) return false;   // 用户名不同 → 不是同一个号

  const ctA = norm(a.createTime);
  const ctB = norm(b.createTime);
  if (ctA && ctB && ctA !== ctB) return false; // 注册时间不同 → 铁定不同号

  const emA = norm(a.email);
  const emB = norm(b.email);
  if (emA && emB && emA !== emB) return false; // 脱敏邮箱不同 → 铁定不同号

  // 平台不同 → 铁定不同号。TikTok / Instagram / YouTube 各有独立的 handle 命名空间，
  // 同名只是老板习惯用同一个名字，跟「一个号挂两个环境」毫无关系；
  // 也不会触发任何平台侧的异地登录风控（风控按平台账号算，不跨平台）。
  const pa = platformOf(a);
  const pb = platformOf(b);
  if (pa && pb && pa !== pb) return false;

  // 没有反证：当同一个号（保守）
  return true;
}

/**
 * @param {Array<{env:string, username:string, createTime?:string, email?:string}>} entries 全部环境
 * @returns {Map<string, string[]>} env → 还挂着同一个号的**其它**环境（空 = 没重复）
 */
export function buildDuplicateMap(entries) {
  const rows = (entries || [])
    .map((e) => ({
      env: String((e && e.env) || '').trim(),
      username: String((e && e.username) || '').trim(),
      createTime: (e && e.createTime) || '',
      email: (e && e.email) || '',
      // 保留调用方给的平台（profiles 里 instagram / youtube 有，TikTok 没有 → 靠 env 前缀兜底）
      platform: (e && e.platform) || '',
    }))
    .filter((e) => e.env && e.username);

  const out = new Map();
  for (const e of rows) out.set(e.env, []);
  // 22 个环境的量级，O(n²) 两两比较最直白，也好维护；没有必要为了这点规模上索引
  for (let i = 0; i < rows.length; i++) {
    for (let j = i + 1; j < rows.length; j++) {
      if (!sameAccount(rows[i], rows[j])) continue;
      if (!out.get(rows[i].env).includes(rows[j].env)) out.get(rows[i].env).push(rows[j].env);
      if (!out.get(rows[j].env).includes(rows[i].env)) out.get(rows[j].env).push(rows[i].env);
    }
  }
  // 用户名空的环境不参与判定（纯环境，还没绑号）
  for (const e of entries || []) {
    const env = String((e && e.env) || '').trim();
    if (env && !out.has(env)) out.set(env, []);
  }
  return out;
}

/** 给人看的一句话（界面 title / 拦截提示共用，避免两处文案不一致） */
export function describeDuplicate(username, otherEnvs) {
  const u = String(username || '').trim();
  const list = (otherEnvs || []).join('、');
  return `@${u} 这个号也登录在 ${list} 上：两个环境各有一套 cookie、一条出口 IP，TikTok 会判异地登录（轻则强制重置密码，重则封号）。只留一个环境，多余的删掉`;
}
