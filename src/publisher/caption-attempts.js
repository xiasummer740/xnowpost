/**
 * 文案连续填不准的计数（2026-12-17 复审 P0）。
 *
 * 缺陷原状：`fillMeta` / Ins 文案框抛 `CAPTION_INCOMPLETE` 时任何标记都不落，
 * `classifySession()` 下一轮仍判 `publish` → 每轮重开环境、重传一遍整段视频再失败，
 * 一条内容能把 YouTube 配额烧穿，而且永远不会自己收敛。
 *
 * 文案填不准是**确定性失败**（同一个编辑器 + 同一段文案，重试还是填不进去），
 * 所以按会话目录累计次数，当天累计到 3 次就明确停手，等人把文案改短或人工发。
 *
 * 为什么独立成模块：刹车必须在**两条**发布路径上都生效 ——
 *   ① 界面/CLI → `publish-one.js`（adapter 与 Ins/TikTok 老实现）
 *   ② 无人值守 → `scheduler.js` → `src/publisher/index.js` → `runPublishPipeline()`
 * 只在其中一处装刹车，另一条照样每轮重传视频（复审实测）。
 * 计数字段：`day`（本地日期 YYYY-MM-DD）、`count`、`lastAt`、`reason`。
 */
import fs from 'node:fs';
import path from 'node:path';
import { writeJsonAtomicSync } from '../fs-atomic.js';

export const CAPTION_FAIL_FILE = '.caption-fail.json';
export const CAPTION_FAIL_GIVEUP = 3;
/** 老数据/未知平台在 `counts` 里的键（旧版只写 `count`，不知道是哪个平台填不准的） */
export const CAPTION_FAIL_ANY = '__any';

/** 本地日期（YYYY-MM-DD）；`sv-SE` 的本地日期格式恰好就是 ISO 顺序 */
export function localDay(now = new Date()) {
  return now.toLocaleDateString('sv-SE');
}

/**
 * 把标记归一成 `{平台: 次数}`。
 *
 * 为什么必须分平台（2026-12-17 复审 review-113113 P2）：计数文件在**会话目录**里，
 * 一个会话会被多个平台共用，而各平台文案上限不同（TikTok 254/268、Ins 246/254、
 * YouTube 标题 46/60）—— 不分平台的话，TikTok 填不准 3 次会把 YouTube 一起停掉。
 *
 * 旧格式 `{day, count}` / `{day, count, platform}` 折成 `__any`：
 * 不知道是哪个平台记的，就按「所有平台都算」的保守口径（宁可少发一次，不硬发）。
 */
function countsOf(m) {
  if (!m || typeof m !== 'object') return {};
  if (m.counts && typeof m.counts === 'object' && !Array.isArray(m.counts)) {
    const out = {};
    for (const [k, v] of Object.entries(m.counts)) {
      // Number(Symbol()) 会抛 TypeError（2026-12-17 复审 P2）：一路抛上去会让 publish:pending
      // 整个 reject、CLI 整轮 exit 1。坏值按 0 处理比崩掉安全。
      let n;
      try { n = Math.floor(Number(v)); } catch { continue; }
      if (Number.isFinite(n) && n > 0) out[String(k).toLowerCase()] = n;
    }
    return out;
  }
  let n;
  try { n = Math.floor(Number(m.count)); } catch { return {}; }
  if (!Number.isFinite(n) || n <= 0) return {};
  return { [String(m.platform || '').toLowerCase() || CAPTION_FAIL_ANY]: n };
}

/**
 * 从标记对象里算「某平台在 `today` 这天的次数」。
 * 口径三件套（复审 review-113113 P2）：按当天、按平台、只认正整数。
 * `platform` 传空 = 不分平台，返回所有平台之和（老行为）。
 */
export function countFromMarker(m, { today = '', platform = '' } = {}) {
  if (!m || typeof m !== 'object' || m.__broken) return 0;
  if (m.day !== (today || localDay())) return 0;
  const counts = countsOf(m);
  const want = String(platform || '').toLowerCase();
  const any = counts[CAPTION_FAIL_ANY] || 0;
  // 不传 platform = 汇总口径（任一平台满额即算停发，数字偏小是保守方向）。
  // 用于「待发总数 / 助手预览队列」这类不分平台的场景（electron/main.js:4225、5172）。
  if (!want) return Object.values(counts).reduce((sum, v) => sum + v, 0);
  return any + (counts[want] || 0);
}

function readMarker(sessionPath, readFileSync) {
  try {
    // path.join 也放进 try：sessionPath 缺失时按「没记过」处理，不要抛 TypeError 崩掉发布流程
    return JSON.parse(readFileSync(path.join(sessionPath, CAPTION_FAIL_FILE), 'utf-8'));
  } catch {
    return null; // 不存在 / 坏文件 → 当没有
  }
}

/** 当天已累计的失败次数（可按平台）；不是今天的算 0 */
export function captionFailToday(sessionPath, { readFileSync = fs.readFileSync, platform = '' } = {}) {
  return countFromMarker(readMarker(sessionPath, readFileSync), { platform });
}

/**
 * 记一次失败，返回累计次数；跨天自动从 1 重新数。
 *
 * `platform` 必须传（2026-12-17 复审 review-113113 P2）：计数文件在**会话目录**里，
 * 一个会话会被多个平台使用，而各平台文案上限不同（TikTok 254/268、Ins 246/254、
 * YouTube 标题 46/60）。不记平台的话，TikTok 填不准 3 次会把同一会话的 YouTube 一起停掉。
 */
export function bumpCaptionFail(sessionPath, err, { readFileSync = fs.readFileSync, writeFileSync = fs.writeFileSync, platform = '' } = {}) {
  const plat = String(platform || '').toLowerCase() || CAPTION_FAIL_ANY;
  const prev = readMarker(sessionPath, readFileSync);
  // 跨天从 0 重新数；同一天在原有分平台计数上 +1
  const counts = prev && prev.day === localDay() ? countsOf(prev) : {};
  counts[plat] = (counts[plat] || 0) + 1;
  const count = counts[plat];
  try {
    const payload = {
      day: localDay(),
      count,   // 本平台次数（兼容只读 count 的老代码）
      counts,  // 分平台次数（新口径，扫描侧与早退都看这个）
      lastAt: new Date().toISOString(),
      reason: String(err?.message || err || '').slice(0, 300),
      // 空平台 = 老数据/未知来源 → 扫描侧按「所有平台都停」的保守口径处理
      ...(plat !== CAPTION_FAIL_ANY ? { platform: plat } : {}),
    };
    // 原子写：半写/断电得到的截断 JSON 会被 captionFailToday 当坏文件 → 0，刹车被无限重置
    if (writeFileSync === fs.writeFileSync) writeJsonAtomicSync(path.join(sessionPath, CAPTION_FAIL_FILE), payload);
    else writeFileSync(path.join(sessionPath, CAPTION_FAIL_FILE), JSON.stringify(payload, null, 2), 'utf-8');
  } catch { /* 计数写不进去不影响发布结果 */ }
  return count;
}

/**
 * 调度器用来判断「第一次失败是不是文案填不准」。
 * 这类失败是确定性的（同一个编辑器 + 同一段文案，重跑还是填不准），不该触发同轮自动补发 ——
 * 补发一次会把「3 次机会」在同轮里耗掉 2 次（2026-12-17 复审 P1）。
 */
export function isCaptionIncompleteReason(reason) {
  // 2026-12-17 复审（P1）：三平台报错文案不一样，别只认自己写的那两句。
  //   TikTok    `文案填入不准确（254/268 字），已停止发布…`   ← 事故平台，漏了它整条判据对 TikTok 失效
  //   Instagram `文案没填准（246/254 字，换过 N 种写法），已停止发布…`
  //   YouTube   `[youtube] 标题没填准（46/60 字），已停止发布…` / 描述同上
  //   刹车早退  `文案今天已经连续 3 次填不准，本条先放下…`
  return /没填准|填不准|填入不准确/.test(String(reason || ''));
}

/** 早退时给用户看的话（同一句，两处刹车共用） */
export function captionGiveUpMessage(count) {
  return `文案今天已经连续 ${count} 次填不准，本条先放下、不再重复上传。请把文案改短或人工发一下（最近一次读回的字数在 ${CAPTION_FAIL_FILE} 里）。`;
}
