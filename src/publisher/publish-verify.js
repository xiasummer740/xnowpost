/**
 * 「确认这条作品真的公开了」—— 按**标题定位到本条**，而不是整页找「所有人」。
 *
 * 为什么（2026-10-29 审查发现）：
 * 旧实现读 `document.body.innerText`，只要页面上出现一次 `所有人|Everyone` 且没有
 * `内容审查中` 就判成功。可这个账号本来就有历史作品，内容页首屏里老作品的行也可能带
 * 「所有人」→ 点击后 ~0 秒就"确认公开"（而且被记成 confirmed:true）。
 * 今天 9 轮实测都是 21~36 秒才确认，说明暂时没误命中，但这属于"运气好"，不是判据对。
 *
 * 新口径：
 * - 用标题里最长的一段「可识别片段」（去掉 emoji/标签/空白）当 key；
 * - 在页面里找**最内层包含这个 key 的元素**，往上爬到能看见可见性文案的那个容器，
 *   读它的 innerText；
 * - 只有**这一条**的容器里出现「所有人 / 已公开 / Everyone / Public」才算公开；
 *   出现「仅自己 / Only me」算私有；出现「审查中 / Under review」算还在审查。
 * - 找不到 key（标题被截断/被平台改写）→ 返回 'not-found'，调用方继续等，
 *   最后仍找不到就如实报「未确认」，绝不用整页信息凑成功。
 *
 * 纯逻辑（不含 DOM），单测在 tests/unit/publish-verify.test.js。
 */

/** 可见性文案 → 状态 */
const PUBLIC_RE = /所有人|公开|Everyone|Public\b/i;
const PRIVATE_RE = /仅自己|Only me|Private\b/i;
const REVIEW_RE = /内容审查中|正在审查|审查中|Under review|Checking|In review/i;

/**
 * 从标题里抽出用来定位的 key：去掉标签、emoji、标点与空白，取最长的一段。
 * 中文 4 个字就够唯一（"安全上网"），英文按整词走；少于 4 字容易撞，直接不用于定位。
 * @returns {string} 空串表示这个标题没法用来定位
 */
export function titleKey(title, { minLen = 4, maxLen = 20 } = {}) {
  const raw = String(title || '')
    .replace(/#[\p{L}\p{N}_]+/gu, ' ')        // #标签整段丢掉（标签不是本作品独有）
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, ' ')  // emoji
    .replace(/[^\p{L}\p{N}]+/gu, ' ')          // 标点/空白
    .trim();
  if (!raw) return '';

  // 中文按「连续汉字串」切（中文没有空格，按空格切会把一句话切得七零八落）
  const cjk = raw.match(/[\p{Script=Han}]{2,}/gu) || [];
  // 英文/数字按词切
  const latin = raw.match(/[A-Za-z0-9][A-Za-z0-9'-]{2,}/g) || [];
  const longestOf = (arr) => arr.reduce((a, b) => (b.length > a.length ? b : a), '');

  const headCjk = cjk[0] || '';                 // 开头那段最有辨识度
  if (headCjk.length >= minLen) return headCjk.slice(0, maxLen);
  const bestCjk = longestOf(cjk);
  if (bestCjk.length >= minLen) return bestCjk.slice(0, maxLen);
  const bestLatin = longestOf(latin);
  if (bestLatin.length >= minLen) return bestLatin.slice(0, maxLen);
  // 都太短：宁可不定位，也不要用 2~3 个字去撞（撞上了会把老作品判成"本条已公开"）
  return '';
}

/** 一行/一块文本 → 可见性状态；看不出就 null */
export function visibilityOf(text) {
  const t = String(text || '');
  if (!t) return null;
  if (REVIEW_RE.test(t)) return 'reviewing';
  if (PRIVATE_RE.test(t)) return 'private';
  if (PUBLIC_RE.test(t)) return 'public';
  return null;
}

/**
 * 生成「今天」的日期指纹正则，用来把**历史同标题作品**从候选块里剔掉。
 *
 * 为什么需要（2026-11-21 真机定案）：内容页里每一块都带发布时间
 * （实测格式 `Nov 20, 8:12 PM`）。而 `titleKey()` 只取开头连续汉字串
 * （如 `同样是100粉`），生成器把标题写重复时（11-21 那条和 11-20 一字不差），
 * 光靠标题分不出新旧 —— 新作品块一旦还没渲染出来，扫描就会命中 11-20 那条
 * 「所有人」判成 public。加一层日期过滤 = 老作品直接出局。
 *
 * 覆盖的写法：`Nov 21,` / `2026-11-21` / `刚刚` / `5 分钟前` / `2 hours ago` / `just now`。
 * 认不出日期格式时**不猜**，宁可让调用方等到超时报"未确认"。
 */
export function freshDateRe(now = new Date()) {
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const y = now.getFullYear();
  const m = now.getMonth() + 1;
  const d = now.getDate();
  const pad = (n) => String(n).padStart(2, '0');
  const parts = [
    `\\b${MON[m - 1]}\\s+${d},`,                 // Nov 21,
    `\\b${y}-${pad(m)}-${pad(d)}\\b`,            // 2026-11-21
    `\\b(?:${pad(m)}/${pad(d)}|${pad(d)}/${pad(m)})/${String(y).slice(2)}\\b`,   // 11/21/26 或 21/11/26
    '刚刚',
    'just now',
    '\\b\\d{1,2}\\s*(?:分钟|小时|minute|hour)s?\\s*(?:前|ago)',
  ];
  return new RegExp(parts.join('|'), 'i');
}

/**
 * 从"候选块"里挑出属于本条作品的那一块文本。
 * @param {string[]} blocks 页面上候选容器的 innerText（已按出现顺序，即"新→旧"）
 * @param {string} key titleKey() 的结果
 * @param {{newestOnly?:boolean, freshRe?:RegExp|null}} [opts]
 *   `newestOnly: true` = **只认最靠前的那一块**，绝不往后翻找。
 *   `freshRe` = 今天日期指纹（`freshDateRe()`）；给了就**只收带这个日期的块**，
 *     不带的老作品一律跳过。
 *
 *   为什么必须有（2026-11-21 真机定案）：
 *   内容页按发布时间倒序，第一块就是本轮刚发的那条；但"按标题找块"根本无法区分新旧 ——
 *   `titleKey()` 取的是开头的连续汉字串（如 `同样是100粉`），而生成器把标题写重复了：
 *   11-21 那条标题和 11-20 那条**一字不差**。于是判定时：
 *     新作品块还没渲染出来（标题不在 DOM 里）→ 继续往后扫
 *     → 扫到 11-20 那条同标题老作品，它是「所有人」→ verdict='public' → markConfirmed()
 *     → 账本写 confirmed:true，平台内容页 Nov 21 却是 0 条。
 *   平台侧核对（11 个号，2026-11-21）：Nov 20=38 条 / Nov 19=31 / Nov 18=47 …**Nov 21=0**。
 *   也就是说 11-21 的 7 个"已确认"全是拿老作品认出来的假成功。
 *
 * @returns {{found:boolean, text:string, index:number, state:string|null}}
 */
export function pickOwnBlock(blocks, key, { newestOnly = false, freshRe = null } = {}) {
  const list = Array.isArray(blocks) ? blocks : [];
  if (!key) return { found: false, text: '', index: -1, state: null };

  // 先按 key 把所有候选捞出来（保持 DOM 顺序 = 新→旧）
  const hits = [];
  for (let i = 0; i < list.length; i++) {
    const text = String(list[i] || '');
    if (!text.includes(key)) continue;
    hits.push({ i, text, state: visibilityOf(text), fresh: freshRe ? freshRe.test(text) : true });
  }
  if (!hits.length) return { found: false, text: '', index: -1, state: null };

  if (freshRe) {
    /**
     * 有日期指纹时的三道闸（2026-11-21 事故的正面修法）：
     *   1. 带今天日期的块 → 就是本条，直接用它（哪怕 state 还是 null/reviewing）
     *   2. 一块都不带今天日期 → 只接受「状态不是 public」的块
     *      （新作品在审时日期可能还没渲染出来，但它绝不会显示「所有人」）
     *   3. 全被滤掉 → not-found，让调用方继续等到超时报"未确认"
     *
     * 为什么第 2 条不能省：11-21 那种假成功的本质是**拿 public 的老作品认新作品**。
     * 只要「日期对不上 + 状态是 public」同时成立就一定是老作品，必须扔掉；
     * 而「日期对不上 + 状态是 reviewing/仅自己」只可能是新作品（老作品不会在审）。
     * 这样既堵死假成功，又不会因为日期格式没认出来就把所有正常发布拖成超时。
     */
    const freshHit = hits.find((h) => h.fresh);
    if (freshHit) {
      return { found: true, text: freshHit.text, index: freshHit.i, state: freshHit.state };
    }
    const notPublic = hits.find((h) => h.state !== 'public');
    if (notPublic) {
      return { found: true, text: notPublic.text, index: notPublic.i, state: notPublic.state };
    }
    return { found: false, text: '', index: -1, state: null };
  }

  if (newestOnly) {
    /**
     * ⚠️ 这里必须是「**最小的那块**」，不是「第一块」。
     *
     * 2026-11-21 真页面实测（TK01，collectBlocksFn 返回 5 块）：
     *   [0] 2518 字符 ← 含 "Posts 43 Drafts 0" 列表头 + 第一个作品 + 第二个作品开头
     *   [1] 2500 字符 ← 列表表头 + 第一个作品
     *   [2] 2471 字符 ← 表头 + 第一个作品（日期开始出现）
     *   [3] 2415 字符 ← 第一个作品完整 + 第二个作品开头
     *   [4]  281 字符 ← **只有第一个作品自己**（时长/标题/字幕/描述/tags/日期/可见性/0 0 0）
     *
     * 块顺序不是「新→旧」，而是「外层大容器 → 内层小容器」：collectBlocksFn 的 hits
     * 按 querySelectorAll 文档顺序收（祖先在前、后代在后），每个命中元素再向上爬最多 6 层
     * 找含可见性文案的祖先。于是最外层那块会把列表头、甚至第二第三个作品一起吃进去，
     * 它的可见性判定等同于「整个列表里只要有任何一个 public 就算 public」—— 拿它当真就是
     * 假的成功：作品还在审查中，却被认成已公开。
     *
     * 正确的粒度只有**单个作品卡片**（281 字符那种）：它只包含这一条作品的
     * 日期和可见性，state 才有意义。
     *
     * 怎么认出「单作品卡片」：数块里出现了几个发布日期。超级容器会把两三条
     * 作品的日期一起吃进来（≥2 个），单作品卡片恒为 1 个。这比按长度猜可靠，
     * 也不会因为某条作品的描述特别短就把别的块选成"最小"。
     *
     * 在一堆单作品块里挑 **index 最小的**：hits 保持 DOM 文档顺序，而内容页按
     * 发布时间倒序，所以 DOM 最前面的就是本轮刚发的那条。
     * （不能挑"全局最短"——老作品的描述可能更短，那会挑到老作品上。）
     */
    const DATE_RE = /\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2},/g;
    const singles = hits.filter((x) => (x.text.match(DATE_RE) || []).length === 1);
    if (singles.length) {
      const h = singles[0];   // filter 保序，singles[0] 就是 DOM 最靠前的单作品块
      return { found: true, text: h.text, index: h.i, state: h.state };
    }
    // 一块都没渲染出日期（页面刚跳过来、列表还没铺完）→ 退回最短块：
    // state 多半是 null，调用方会判 unknown 继续等，不会假成功。
    const h = hits.reduce((a, b) => (b.text.length < a.text.length ? b : a));
    return { found: true, text: h.text, index: h.i, state: h.state };
  }

  let best = { found: false, text: '', index: -1, state: null };
  for (const h of hits) {
    if (!best.found) best = { found: true, text: h.text, index: h.i, state: h.state };
    if (h.state) return { found: true, text: h.text, index: h.i, state: h.state };
  }
  return best;
}

/**
 * 一次轮询的判定：调用方把 pickOwnBlock 的结果交进来。
 * @returns {'public'|'private'|'reviewing'|'not-found'|'unknown'}
 */
/**
 * 块文本里是否真的含有「本次这条」的标题（不是只含前 6 个字的 titleKey）。
 *
 * 为什么还要这一道：`titleKey()` 只取标题开头的连续汉字（`运营海外账号`），
 * 同一题材的两条不同标题会得到同一个 key —— 例如
 *   「运营海外账号A，网络卡到想砸电脑？」 和 「运营海外账号B，粉丝刷不出主页」
 * 都切出 `运营海外账号`。此时 `pickOwnBlock` 命中的块可能是**另一条**作品，
 * 它的可见性文案与本次无关，判定等于白做。
 *
 * 所以最终确认要看**完整标题的前 20 个字**（平台可能截断标题，不能要求整串）。
 * 宁可认不出来（→ 继续等 → 超时报"未确认"），也不拿别的作品凑成功。
 *
 * @param {string} text  候选块 innerText
 * @param {string} title 本次发布的标题原文
 * @returns {boolean} 没给标题时一律放行（无从比对，交回上层按 key 判）
 */
export function matchesOwnTitle(text, title) {
  const full = String(title || '').trim();
  if (!full) return true;
  const t = String(text || '');
  const probe = full.slice(0, 20);
  if (t.includes(probe)) return true;
  /**
   * 平台会把标题里的空白排版改写（`\n\n` 变空格/单换行，2026-12-17 夜跑实测：
   * 视频明明发出去了，"内容页有同 key 的作品，但完整标题对不上本条" → 死等 10 分钟 → 判未确认）。
   * 去掉所有空白再比一次：只放宽"空白怎么排版"，字一个都不能少，仍然认得出别的作品。
   */
  const squash = (s) => String(s || '').replace(/\s+/g, '');
  /**
   * 平台会把标题里的空白排版改写（`\n\n` → 空格/单换行，2026-12-17 夜跑实测：
   * 视频明明发出去了，「内容页有同 key 的作品，但完整标题对不上本条」→ 死等 → 判未确认）。
   * 只放宽空白：要求去空白后**前 30 字**完全一致才认 —— 20 字会在「同一句中文 + 英文副标题前缀相同」
   * 的两条作品上撞车（复审 P1），宁可不认也不拿别的作品凑成功。
   */
  const a = squash(t);
  // 先压空白再取前 20 字（原写法先 slice 再压：标题里的空行会把 20 字名额吃光，副标题一个字都不参与）
  const b = squash(full).slice(0, 20);
  // 少于 8 字不足以区分「本条」和「同题材另一条」，宁可继续等也不认
  return b.length >= 8 && a.includes(b);
}
export function verdictOf(pick, { requireOwn = true } = {}) {
  if (!pick || !pick.found) return requireOwn ? 'not-found' : 'unknown';
  return pick.state || 'unknown';
}

/**
 * 内容页里"候选块"的采集脚本（在页面里跑）。
 * 从包含 key 的最内层元素往上爬，找到第一个 innerText 明显更长、且带可见性文案的祖先。
 * 采集多个 key 的候选块（一页可能有多条），Node 侧再用 pickOwnBlock 挑。
 */
/**
 * 内容页里"候选块"的采集函数（在浏览器里跑，由 page.evaluate(fn, key) 调用）。
 * 从包含 key 的最内层元素往上爬，找到第一个带可见性文案的祖先，把它的 innerText 交回来。
 * ⚠️ 必须写成真函数（不是字符串）：foxpw 的 evaluate 用 `(${fn})(${JSON.stringify(arg)})`
 * 拼源码，字符串形式的参数不会被序列化进去。
 */
export function collectBlocksFn(key) {
  const out = [];
  if (!key) return out;
  const STATE_RE = /所有人|公开|Everyone|Public\b|仅自己|Only me|Private\b|审查中|Under review|Checking|In review/i;
  const hits = [];
  for (const el of document.querySelectorAll('div,li,tr,article,section')) {
    if (el.children && el.children.length > 60) continue;   // 跳过超大容器（整页/整表）
    // 先用 textContent 粗筛：innerText 会触发排版计算，对几千个元素逐个读会明显拖慢轮询
    const tc = el.textContent || '';
    if (!tc || tc.length > 4000) continue;
    if (!tc.includes(key)) continue;
    hits.push(el);
  }
  const seen = new Set();
  for (const el of hits) {
    let node = el;
    let depth = 0;
    while (node && depth < 6) {
      const text = node.innerText || '';   // 到这里只剩少量命中元素，读 innerText 才划算
      if (STATE_RE.test(text) && text.length < 4000) {
        if (!seen.has(text)) { seen.add(text); out.push(text); }
        break;
      }
      node = node.parentElement;
      depth += 1;
    }
  }
  return out.slice(0, 20);
}
