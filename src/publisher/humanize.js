/**
 * humanize —— 把「机器节奏」换成「人节奏」
 *
 * 为什么要随机：
 *   固定间隔 + 正中点击是**可被判定的行为指纹**。
 *   ① 时序：整条发布链路上每一步都是固定毫秒（300/500/1200/2500…），平台只要统计
 *      「相邻操作的时间戳间隔」，几十个固定值反复出现、误差 < 100ms —— 真人做不到这点。
 *   ② 落点：`page.mouse.click(cx, cy)` 直跳控件正中心，没有移动过程、落点永远等于几何中心，
 *      鼠标轨迹这一步在服务端风控里是空的。
 *   ③ 三件套（间隔恒定 + 落点等于中心 + 无轨迹）凑齐，一批号就能被判成同一台机器。
 *
 *   所以这里只做最小必要的抖动：间隔 ±30%（0.7~1.6 倍）、落点 ±8px、鼠标 3~4 段走到目标。
 *   幅度不必大 —— 刚好让分布与真人重叠即可，成本是每次点击多几十到一百毫秒。
 *
 * 用法（发布器里只准用这四个）：
 *   await humanPause(page, 500);         // 代替 page.waitForTimeout(500)，基准值照抄原数字
 *   const p = jitterPoint(cx, cy);       // 落点抖 ±8px
 *   await mouseGlide(page, p.x, p.y);    // 分段移动过去
 *   await page.mouse.click(p.x, p.y);    // 再点
 */

/** 上一次鼠标落点：下一次移动从这里出发，像真人的手一直在屏幕上 */
let lastPoint = null;

/**
 * 给一个基准毫秒，抖成 0.7~1.6 倍，最少 120ms。
 * @param {number} base 基准毫秒（原代码里写死的那个数字）
 * @returns {number} 实际等待毫秒（整数）
 */
export function humanDelay(base) {
  const b = Number(base);
  if (!Number.isFinite(b) || b <= 0) return 120;
  return Math.max(120, Math.round(b * (0.7 + Math.random() * 0.9)));
}

/**
 * 等人这么久（带抖动）。page 上没有 waitForTimeout 时退回 setTimeout。
 * @param {object} page Playwright / 浏览器内核代理的 page
 * @param {number} base 基准毫秒
 * @returns {Promise<number>} 实际等了多久
 */
export async function humanPause(page, base) {
  const ms = humanDelay(base);
  if (page && typeof page.waitForTimeout === 'function') {
    await page.waitForTimeout(ms);
    return ms;
  }
  await new Promise((r) => setTimeout(r, ms));
  return ms;
}

/**
 * 把目标中心点抖成「人手落点」：±8px。
 * 幅度别加大 —— 按钮再小也是 30px 起，±8 仍在可点区域内；再大就会点到隔壁控件。
 * @param {number} cx 目标中心 x
 * @param {number} cy 目标中心 y
 * @returns {{x:number, y:number}}
 */
export function jitterPoint(cx, cy) {
  const x = Number(cx);
  const y = Number(cy);
  return {
    x: (Number.isFinite(x) ? x : 0) + (Math.random() * 16 - 8),
    y: (Number.isFinite(y) ? y : 0) + (Math.random() * 16 - 8),
  };
}

/**
 * 鼠标分 3~4 段走到 (x, y)：每段之间停 40~120ms（同样带抖动）。
 * 起点取上一次落点；没有上一次就在目标左上方 40~80px 处（真人手本来就停在附近）。
 *
 * page.mouse.move 不存在时（部分测试替身 / 极简代理）只更新内部位置，不抛错 ——
 * 拟人化绝不能成为发布链路上的新失败面。
 *
 * @param {object} page
 * @param {number} x 目标 x
 * @param {number} y 目标 y
 */
export async function mouseGlide(page, x, y) {
  const tx = Number(x);
  const ty = Number(y);
  if (!Number.isFinite(tx) || !Number.isFinite(ty)) return;

  const canMove = !!(page && page.mouse && typeof page.mouse.move === 'function');
  const from = lastPoint || {
    x: tx - (40 + Math.random() * 40),
    y: ty - (30 + Math.random() * 30),
  };
  const segments = 3 + Math.floor(Math.random() * 2); // 3 或 4 段

  for (let i = 1; i <= segments; i++) {
    const t = i / segments;
    // 中间段偏 ±3px（手抖），最后一段必须精确落在目标上，否则点空
    const jx = i === segments ? 0 : Math.random() * 6 - 3;
    const jy = i === segments ? 0 : Math.random() * 6 - 3;
    const nx = Math.round(from.x + (tx - from.x) * t + jx);
    const ny = Math.round(from.y + (ty - from.y) * t + jy);
    if (canMove) {
      try { await page.mouse.move(nx, ny); } catch { /* 移动失败不影响后面点击 */ }
    }
    lastPoint = { x: nx, y: ny };
    if (i < segments) {
      /**
       * 段间隔 40~120ms（按规格直接等抖出来的值，**不走 humanPause**）。
       * 原因：humanPause 有 120ms 下限，基准 40~120 传进去会被压成清一色 120ms ——
       * 而「每次段间隔都恰好 120ms」本身就是指纹，等于白抖。这里自己散。
       */
      const gap = Math.round(40 + Math.random() * 80);
      if (page && typeof page.waitForTimeout === 'function') await page.waitForTimeout(gap);
      else await new Promise((r) => setTimeout(r, gap));
    }
  }
}

/** 忘记上一次落点（换页面/换号时调一次，避免从上一页的坐标「飞」过来） */
export function resetGlideOrigin() {
  lastPoint = null;
}
