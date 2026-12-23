import axios from 'axios';
import { createCanvas, loadImage, GlobalFonts } from '@napi-rs/canvas';
import fs from 'fs-extra';
import path from 'path';
import { trackKolors } from './cost.js';
import { getImageConfig } from './config.js';
import { stripBrandForImage } from './brand.js';
import { coverCopy } from './market.js';
import { STRATEGY_DEFAULTS } from './strategy.js';
// 用户配的「我的业务」（2026-12-13）：封面按钮文案跟着走，空则用内置
import { readMarketOverride, readProfileOverride } from '../market-override.js';
import { writeFileAtomic } from '../fs-atomic.js';
import { registerCjkFont, FONT } from './fonts.js';

// 中文字体回退链在 fonts.js 里（P2-27）：
// 注册失败会明确报错，调用方可用 getFontStatus() 感知"中文会变方块"
registerCjkFont((fontPath, alias) => GlobalFonts.registerFromPath(fontPath, alias));

/**
 * 质量统计：本次运行有多少张图降级成了纯 Canvas 占位图。
 *
 * 降级是为了"不让整段视频失败"，但**必须让用户知道成片画面被降级了** ——
 * 否则他花了钱、拿到片、却不知道画面是空白占位。
 */
export const imageQuality = { canvasFallbacks: 0 };

/** 从错误里判断 HTTP 状态码（axios 的消息形如 "Request failed with status code 429"） */
function httpStatusOf(err) {
  const msg = String(err?.message || '');
  const m = msg.match(/status code (\d{3})/i) || msg.match(/\b(429|5\d\d)\b/);
  return m ? Number(m[1]) : 0;
}

/** 读取 Retry-After（秒数或 HTTP 日期），拿不到返回 0 */
function retryAfterMsOf(err) {
  const h = err?.response?.headers || err?.headers || {};
  const raw = h['retry-after'] ?? h['Retry-After'];
  if (raw === undefined || raw === null || raw === '') return 0;
  const seconds = Number(raw);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const at = Date.parse(String(raw));
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : 0;
}

/**
 * 计算本次重试该等多久。
 *
 * 旧实现固定等 `image.retryDelay`（2 秒），对 429 限流毫无意义 ——
 * 实测 3 次重试全在同一秒内撞墙，最后白白降级成占位图。
 * 这里：429 用指数退避并尊重 Retry-After；5xx 也退避；其它错误用基础延迟。
 */
export function retryWaitMs(err, attempt, baseDelay = 2000) {
  const status = httpStatusOf(err);
  const retryAfter = retryAfterMsOf(err);

  if (status === 429) {
    const backoff = 5000 * Math.pow(2, attempt);          // 5s → 10s → 20s
    return Math.min(Math.max(retryAfter, backoff), 45_000);
  }
  if (status >= 500) {
    return Math.min(baseDelay * Math.pow(2, attempt), 30_000);
  }
  return Number.isFinite(baseDelay) && baseDelay > 0 ? baseDelay : 2000;
}

export { httpStatusOf, retryAfterMsOf };

// 品牌色系统一
const BRAND = {
  orange: '#f59e0b',
  orangeDark: '#d97706',
  red: '#ef4444',
  white: '#ffffff',
  dark: '#000000',
  gray: 'rgba(255,255,255,0.5)',
};
// canvas 没有 emoji 字体（实测 💎⚡🔥 全渲染成方框），用这些能画出来的符号代替
const POINT_MARKS = ['●', '●', '●', '●'];

// Kolors 支持的图片尺寸 —— 2026-12-01 硅基流动收紧白名单，只认这 5 个：
//   1024x1024 / 960x1280 / 768x1024 / 720x1440 / 720x1280
// 原来的 576x1024（9:16）和 1024x576（16:9）已被踢出，调用直接返回
//   400 code 20015 Invalid image_size "576x1024"
// —— 12-01 12:26 之后那批号封面全退回 Canvas 占位图就是这么来的
//    （11-02～11-30 整整 29 天零报错，服务商中途改的清单）。
// 服务商随时可能再调，所以这里**不写死某个尺寸**，而是从白名单里按比例挑最接近的：
// 画布怎么变（9:16 / 3:4 / 1:1 / IG 的 4:5 / 甚至 16:9）都落在合法值上。
// 唯一遗憾是白名单里没有 16:9，横屏只能退正方形再居中裁（比出不了图强）。
export const KOLORS_SIZES = [
  { size: '1024x1024', ratio: 1,      area: 1024 * 1024 },  // 1:1
  { size: '960x1280',  ratio: 0.75,   area: 960 * 1280 },   // 3:4
  { size: '768x1024',  ratio: 0.75,   area: 768 * 1024 },   // 3:4（小）
  { size: '720x1280',  ratio: 0.5625, area: 720 * 1280 },   // 9:16 ← 竖屏正解
  { size: '720x1440',  ratio: 0.5,    area: 720 * 1440 },   // 1:2
];

function toKolorsSize(w, h) {
  const target = (Number(w) > 0 && Number(h) > 0) ? Number(w) / Number(h) : 9 / 16;
  let best = KOLORS_SIZES[0];
  let bestDist = Infinity;
  for (const c of KOLORS_SIZES) {
    // 对数距离：1:2 与 2:1 离 1:1 一样远，比直接减比例更公平
    const dist = Math.abs(Math.log(c.ratio / target));
    // 距离相同（960x1280 与 768x1024 同为 3:4）时取面积大的，画质更好
    if (dist < bestDist - 1e-9 || (Math.abs(dist - bestDist) <= 1e-9 && c.area > best.area)) {
      best = c;
      bestDist = dist;
    }
  }
  return best.size;
}

// 给单测看：任何画布比例都必须落进白名单（服务商再改清单时这条会先炸）
export const toKolorsSizeForTest = toKolorsSize;

function getLayout(w, h) {
  const ratio = w / h;
  if (ratio > 1.5) return 'landscape'; // 16:9 横屏
  if (ratio > 1.2) return 'portrait3x4'; // 3:4
  return 'portrait';                     // 9:16 竖屏
}

// 根据策略动态切换品牌标签
/**
 * 封面左上角的品牌标签。优先级：用户配的 tag > 策略内置 tag > 品牌名。
 * 内置 tag 定义在 engine/strategy.js 每一条上（2026-12-13 从这里的 map 搬过去 ——
 * 一份定义两处维护迟早漂移，配置页改角度时也要能看到默认标签）。
 */
function getBrandTag(strategyKey) {
  const pf = readProfileOverride();
  const ov = pf.strategies[strategyKey];
  if (ov && ov.tag) return ov.tag;
  const def = STRATEGY_DEFAULTS[strategyKey];
  return (def && def.tag) || pf.brand;
}

// 增强图片 Prompt（含镜头语言和氛围）
function enhancePrompt(prompt, layout, shotType, cameraMove, mood) {
  // 品牌词先剔干净（XNOW / 网址）：生图模型会把字母当"要画的字"，出来是乱码；
  // 上游品牌（亦凡/千川）在出稿阶段已经换成 XNOW，这里连 XNOW 一起去掉。
  // 兜底：如果 prompt 除了品牌什么都没有，给一句干净的场景描述，别把空串发给模型。
  const pf = readProfileOverride();
  const base = stripBrandForImage(prompt, pf.brand, pf.brandUrl).trim() || 'clean modern product scene, soft light';
  const parts = [base];

  // 镜头类型
  if (shotType === 'close_up') parts.push('close-up shot, focus on face/expression, shallow depth of field');
  else if (shotType === 'medium') parts.push('medium shot, waist-up framing');
  else if (shotType === 'wide') parts.push('wide shot, full scene, environmental context');
  else if (shotType === 'detail') parts.push('extreme close-up, macro detail, text or object focused');

  // 运镜提示
  if (cameraMove === 'push') parts.push('dolly zoom effect, dramatic forward perspective');
  else if (cameraMove === 'pull') parts.push('pulling back, revealing wider context');
  else if (cameraMove === 'pan') parts.push('horizontal panning motion, sweeping view');
  else if (cameraMove === 'follow') parts.push('tracking shot, following subject movement');
  else if (cameraMove === 'tilt_up' || cameraMove === 'tilt_down') parts.push('vertical tilt, dramatic angle shift');

  // 氛围
  if (mood === 'urgent') parts.push('high tension atmosphere, dramatic lighting, high contrast');
  else if (mood === 'hopeful') parts.push('warm golden light, optimistic atmosphere, bright');
  else if (mood === 'trust') parts.push('warm neutral lighting, professional setting, credible');
  else if (mood === 'excited') parts.push('vibrant colors, energetic composition, dynamic');
  else if (mood === 'curious') parts.push('intriguing composition, mystery lighting, selective focus');
  else if (mood === 'surprised') parts.push('wide-eyed expression, dramatic reveal lighting');

  // 布局
  if (layout === 'landscape') {
    parts.push('horizontal composition, wide aspect, professional marketing visual');
  } else {
    parts.push('vertical composition for social media story, photorealistic, natural lighting');
  }

  // 画面里**一个字都不许有**（2026-11-04 用户口径「不能有上游信息，自己生图」）：
  // 只要 prompt 里出现品牌/网址，Kolors 就会去"画字"，实测出来是乱码（"TINKI DIVIDED SWIND ED 7"）；
  // 更糟的是素材里带同行招牌时会被照着画。所有文字只由 Canvas 叠加（封面卡 + 字幕），
  // 所以这里对每一张分镜底图都统一加负向约束，而不是只在封面加。
  parts.push('no text, no letters, no words, no signage, no billboard lettering, '
    + 'no logo, no brand name, no watermark, clean unlabeled surfaces');

  return parts.join(', ');
}

async function fetchAIImage(prompt, kolorsSize, layout, shotType, cameraMove, mood) {
  const key = process.env.SILICONFLOW_API_KEY;
  if (!key) throw new Error('no key');
  // 端点跟用户配置走（2026-12-22）：主进程存了 imageBaseUrl 会注入 SILICONFLOW_BASE_URL，
  // 引擎里 vision/mask/i2v 都读它，这里原来漏了 —— 用户换供应商后底图仍打官方。
  const apiBase = (process.env.SILICONFLOW_BASE_URL || 'https://api.siliconflow.cn/v1/images').replace(/\/+$/, '');
  const resp = await axios.post(`${apiBase}/generations`, {
    // 2026-12-13：Kwai-Kolors/Kolors 还挂在 /v1/models 列表里，但实际调用**永远不返回** ——
    // 实测连 `{model,prompt}` 最小请求都 120s 超时（GET /v1/models 却是 0.2s 正常返回），
    // 结果每张底图都静默降级成 Canvas 占位图。换 Tongyi-MAI/Z-Image-Turbo：
    // 同一个 endpoint、同样的 {"images":[{"url":...}]} 返回结构、720x1280 直出，实测 5–7s。
    model: 'Tongyi-MAI/Z-Image-Turbo',
    prompt: enhancePrompt(prompt, layout, shotType, cameraMove, mood),
    image_size: kolorsSize, batch_size: 1, guidance_scale: 7.5,
  }, { headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, timeout: 90000 });
  const url = resp.data?.images?.[0]?.url || resp.data?.data?.[0]?.url;
  if (!url) throw new Error('no url');
  // ⚠️ 拿到 URL 就说明服务端已经生成并计费（P1-6：此前 trackKolors 零调用点，
  //    cost.json / 控制台汇总的 Kolors 恒为 ¥0.00，费用一直低报）。
  //    放在这里而不是下载成功之后：下载失败也已经被计费了。
  trackKolors(1);
  const r = await axios.get(url, { responseType: 'arraybuffer', timeout: 60000 });
  return Buffer.from(r.data);
}

// ==== 竖屏布局 (9:16 / 3:4) ====
function drawPortrait(ctx, w, h, title, subtitle, points, index, tags, copy = coverCopy(), strategyKey = '') {
  // 轻量暗化
  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, 'rgba(0,0,0,0.15)');
  g.addColorStop(0.55, 'rgba(0,0,0,0.05)');
  g.addColorStop(1, 'rgba(0,0,0,0.55)');
  ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);

  // 品牌标签
  const tagH = Math.round(h * 0.045);
  const tagW = Math.round(w * 0.35);
  ctx.fillStyle = `rgba(245,158,11,0.85)`;
  roundRect(ctx, 36, Math.round(h*0.06), tagW, tagH, tagH/2); ctx.fill();
  ctx.font = `bold ${Math.round(tagH*0.5)}px ${FONT}`;
  ctx.fillStyle = BRAND.dark; ctx.textAlign = 'left';
  ctx.fillText(getBrandTag(strategyKey), 50, Math.round(h*0.06) + tagH*0.66);

  // 序号
  if (index > 0) {
    ctx.textAlign = 'right';
    ctx.fillStyle = BRAND.gray;
    ctx.font = `bold ${Math.round(h*0.018)}px ${FONT}`;
    ctx.fillText(`${index}/4`, w - 36, Math.round(h*0.06) + tagH*0.66);
  }

  // 主标题 (描边增强，字号缩小确保不溢出)
  if (title) {
    const ts = Math.round(h * 0.042);
    ctx.font = `bold ${ts}px ${FONT}`; ctx.textAlign = 'center';
    const maxW = w * 0.82;
    const lines = wrapText(ctx, title, maxW);
    const lh = ts * 1.35, sy = h * 0.18;   // 上移：Ins Reels 顶部会挡 269px（0.14h），标题从 0.18h 起更稳
    lines.slice(0, 3).forEach((l, i) => {
      const y = sy + i * lh;
      ctx.strokeStyle = 'rgba(0,0,0,0.7)'; ctx.lineWidth = ts * 0.12; ctx.strokeText(l, w/2, y);
      ctx.fillStyle = BRAND.white; ctx.fillText(l, w/2, y);
    });
  }

  // 卖点卡片 / 软CTA / 底部话术 / 硬CTA —— **只画在封面（index 0）**
  /**
   * 2026-11-14 抽帧才发现的：这套"封面卡"布局原来**每个分镜都画**，
   * 于是第 2/3/4 镜都带着「立即注册·网址」那个橙色按钮，
   * 而字幕在 0.36h（1229px）、硬CTA 在 0.61h（1171px）—— **两者只差 11px，直接叠在一起**。
   *
   * 正确分工：
   *   · 封面（index 0）：标题 + 卖点 + 软CTA + 底部话术 + 硬CTA（完整的转化卡）
   *   · 分镜（index ≥ 1）：**只留标题**，中间放画面，底部留给字幕
   * 这样既不会互相压住，也更像真人做的视频（转化信息集中在第一屏）。
   */
  const isCover = !(Number(index) > 0);

  // 卖点卡片
  let pointsBottom = 0; // 卡片底边，软CTA 要跟着往下让位（否则 3 条卖点会压住软CTA）
  if (isCover && points?.length) {
    const pSize = Math.round(h * 0.024);
    ctx.font = `bold ${pSize}px ${FONT}`; ctx.textAlign = 'center';
    const valid = points.filter(Boolean).slice(0, 4);
    const cardW = w * 0.82, cardX = (w - cardW) / 2;
    const cardY = h * 0.38;   // 上移：整块卡片必须落在 Ins 的安全区内（底部 672px 会被 UI 盖住）
    // 高度按行数算 + 上下内边距（原来少了一个行高，第 3 条会溢出卡片）
    const cardH = valid.length * pSize * 1.8 + pSize * 1.6;
    ctx.fillStyle = 'rgba(0,0,0,0.5)';
    roundRect(ctx, cardX, cardY, cardW, cardH, 14); ctx.fill();
    ctx.fillStyle = BRAND.orange; ctx.fillRect(cardX + 16, cardY, cardW - 32, 2);

    valid.forEach((pt, i) => {
      ctx.fillStyle = BRAND.white;
      ctx.fillText(`${POINT_MARKS[i] || '·'}  ${pt}`, w/2, cardY + pSize * 1.4 + i * pSize * 1.8);
    });
    pointsBottom = cardY + cardH;
  }

  if (!isCover) return;   // 分镜到此为止：只保留暗化 + 品牌标签 + 序号 + 标题

  // 软CTA：固定在 56% 位置；但卖点卡片更高时必须下移，不能互相压住
  const softSize = Math.round(h * 0.02);
  const softY = Math.max(h * 0.56, pointsBottom + softSize * 2.2);
  ctx.font = `${softSize}px ${FONT}`; ctx.textAlign = 'center';
  const softText = copy.soft;
  textPlate(ctx, softText, w / 2, softY, softSize, { alpha: 0.55 });
  ctx.fillStyle = BRAND.white;
  ctx.fillText(softText, w/2, softY);

  // 硬CTA 按钮：0.78h（1498px）会被 Ins 底部 672px 遮挡完全盖住 → 上移到 0.61h（1171px）
  const ctaY = h * 0.61, ctaSize = Math.round(h * 0.024);
  ctx.font = `bold ${ctaSize}px ${FONT}`;
  const ctaText = copy.cta;
  const ctaW = ctx.measureText(ctaText).width + 50, ctaH = ctaSize * 2.2;
  const ctaX = (w - ctaW) / 2;

  ctx.shadowColor = 'rgba(245,158,11,0.5)'; ctx.shadowBlur = 18;
  ctx.fillStyle = BRAND.orange;
  roundRect(ctx, ctaX, ctaY, ctaW, ctaH, ctaH/2); ctx.fill();
  ctx.shadowBlur = 0;

  ctx.fillStyle = BRAND.dark; ctx.fillText(ctaText, w/2, ctaY + ctaH*0.62);

  // 底部：同样垫黑底条，否则在亮画面上读不出来
  ctx.font = `${Math.round(h*0.016)}px ${FONT}`;
  ctx.textAlign = 'center';
  const bottomText = copy.bottom;
  // 底部话术跟着软 CTA 走：放在它上方一行，避免固定坐标和软 CTA 重叠（2026-11-14 抽帧发现）
  const bottomY = Math.round(softY - softSize * 2.4);
  textPlate(ctx, bottomText, w / 2, bottomY, Math.round(h * 0.016), { alpha: 0.5 });
  ctx.fillStyle = BRAND.white;
  ctx.fillText(bottomText, w/2, bottomY);
}

/**
 * 在文字后面画一条半透明圆角黑底（提升对比度）。
 * 必须在设置好 font / textAlign 之后调用，只画底不画字。
 */
function textPlate(ctx, text, cx, baselineY, size, { alpha = 0.55 } = {}) {
  const tw = ctx.measureText(text).width;
  const padX = size * 0.7, padY = size * 0.45;
  const bw = tw + padX * 2;
  const bh = size * 1.25 + padY * 2;
  const x = cx - bw / 2;
  const y = baselineY - size * 0.95 - padY;
  ctx.save();
  ctx.fillStyle = `rgba(0,0,0,${alpha})`;
  roundRect(ctx, x, y, bw, bh, bh / 2);
  ctx.fill();
  ctx.restore();
}

// ==== 横屏布局 (16:9) ====
function drawLandscape(ctx, w, h, title, subtitle, points, index, tags, copy = coverCopy(), strategyKey = '') {
  // 左侧图片区域 (占 55%)，右侧文字卡片 (占 45%)
  const splitX = Math.round(w * 0.55);

  // 右侧深色背景
  const rg = ctx.createLinearGradient(splitX, 0, w, 0);
  rg.addColorStop(0, 'rgba(0,0,0,0.7)');
  rg.addColorStop(1, 'rgba(0,0,0,0.85)');
  ctx.fillStyle = rg; ctx.fillRect(splitX, 0, w - splitX, h);

  // 分割线
  ctx.fillStyle = BRAND.orange;
  ctx.fillRect(splitX, 0, 4, h);

  // 品牌标签 (右侧顶部)
  const tagH = Math.round(h * 0.06);
  ctx.fillStyle = `rgba(245,158,11,0.85)`;
  roundRect(ctx, splitX + 20, 30, Math.round((w-splitX)*0.7), tagH, tagH/2); ctx.fill();
  ctx.font = `bold ${Math.round(tagH*0.5)}px ${FONT}`;
  ctx.fillStyle = BRAND.dark; ctx.textAlign = 'left';
  ctx.fillText(getBrandTag(strategyKey), splitX + 34, 30 + tagH*0.66);

  // 标题 (右侧，字号缩小)
  if (title) {
    const ts = Math.round(h * 0.055);
    ctx.font = `bold ${ts}px ${FONT}`; ctx.textAlign = 'left';
    const maxW = (w - splitX) * 0.82;
    const lines = wrapText(ctx, title, maxW);
    const lh = ts * 1.35, sy = h * 0.24;
    lines.slice(0, 3).forEach((l, i) => {
      const y = sy + i * lh;
      ctx.strokeStyle = 'rgba(0,0,0,0.7)'; ctx.lineWidth = ts * 0.12; ctx.strokeText(l, splitX + 30, y);
      ctx.fillStyle = BRAND.white; ctx.fillText(l, splitX + 30, y);
    });
  }

  // 卖点 (右侧)
  if (points?.length) {
    const pSize = Math.round(h * 0.03);
    ctx.font = `bold ${pSize}px ${FONT}`; ctx.textAlign = 'left';
    // canvas 里没有 emoji 字体（实测渲染成方框），改用能画出来的几何符号

    points.filter(Boolean).slice(0, 4).forEach((pt, i) => {
      const y = h * 0.45 + i * pSize * 1.8;
      ctx.fillStyle = BRAND.white;
      ctx.fillText(`${POINT_MARKS[i] || '·'}  ${pt}`, splitX + 30, y);
    });
  }

  // CTA 按钮 (右侧底部)
  const ctaSize = Math.round(h * 0.03);
  ctx.font = `bold ${ctaSize}px ${FONT}`; ctx.textAlign = 'left';
  ctx.fillStyle = BRAND.orange;
  const ctaW = Math.round((w - splitX) * 0.75), ctaH = ctaSize * 2;
  roundRect(ctx, splitX + 30, h - ctaH - 30, ctaW, ctaH, ctaH/2); ctx.fill();
  ctx.fillStyle = BRAND.dark;
  ctx.fillText(copy.ctaPlain, splitX + 50, h - 30 - ctaH*0.4);

  // 底部：垫黑底条（同竖屏，亮画面上细灰字读不出来）
  ctx.font = `${Math.round(h*0.022)}px ${FONT}`;
  ctx.textAlign = 'center';
  const lsText = copy.bottom;
  textPlate(ctx, lsText, w / 2, h - 10, Math.round(h * 0.022), { alpha: 0.5 });
  ctx.fillStyle = BRAND.white;
  ctx.fillText(lsText, w/2, h - 10);
}

// === 主渲染 ===
async function overlayText(baseBuffer, opts) {
  const { width, height, title, subtitle, tags, index, points, market, strategyKey } = opts;
  const copy = coverCopy(market, readMarketOverride());
  const img = await loadImage(baseBuffer);
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');

  // 底图 fill
  const scale = Math.max(width / img.width, height / img.height);
  ctx.drawImage(img, -(img.width*scale-width)/2, -(img.height*scale-height)/2, img.width*scale, img.height*scale);

  const layout = getLayout(width, height);
  if (layout === 'landscape') {
    drawLandscape(ctx, width, height, title, subtitle, points, index, tags, copy, strategyKey);
  } else {
    drawPortrait(ctx, width, height, title, subtitle, points, index, tags, copy, strategyKey);
  }

  return canvas.toBuffer('image/png');
}

// === Canvas 回退 ===
function generateWithCanvas(opts) {
  const { width, height, title, subtitle, tags, index, points, market, strategyKey } = opts;
  const copy = coverCopy(market, readMarketOverride());
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');

  const grad = ctx.createLinearGradient(0, 0, width, height);
  grad.addColorStop(0, '#1e293b'); grad.addColorStop(0.5, '#334155'); grad.addColorStop(1, '#0f172a');
  ctx.fillStyle = grad; ctx.fillRect(0, 0, width, height);

  // 品牌暗纹（配置页「品牌名」可改；默认 XNOW）
  ctx.globalAlpha = 0.04;
  ctx.font = `bold ${Math.round(Math.min(width,height)*0.25)}px ${FONT}`;
  ctx.fillStyle = BRAND.white; ctx.textAlign = 'center';
  ctx.fillText(readProfileOverride().brand, width/2, height/2 + 40);
  ctx.globalAlpha = 1;

  /**
   * 2026-12-01 修（现场证据：pm_1537\封面.png 1080×1920）：
   *
   * 原来这里自己写了一套"简版"排版，只画标题，然后一个 **写死 260px** 的 CTA 胶囊：
   *   · 解构里只有 { width, height, title, index, points, market } —— subtitle / tags 丢了；
   *   · points 解构了却一次都没画 → 卖点全缺；
   *   · CTA 宽度写死 260，而 copy.ctaPlain 是「立即注册 · xnow.taikon.top」，
   *     宽度超过 260 → 文字两头溢出胶囊（老板当场看到的那个）。
   *
   * 有底图时走的是 drawPortrait / drawLandscape，那套版式完整（品牌标签 / 卖点卡片 /
   * 软 CTA / 底部话术 / 按文字宽度自适应的硬 CTA）。兜底没理由另写一套 —— 直接复用，
   * 两种情况的封面从此长得一模一样。
   *
   * 顺带修掉：分镜占位图（index ≥ 1）走同一函数时，drawPortrait 的 isCover 判定会让它
   * 只留标题，不再带着「立即注册」横幅。
   */
  const layout = getLayout(width, height);
  if (layout === 'landscape') {
    drawLandscape(ctx, width, height, title, subtitle, points, index, tags, copy);
  } else {
    drawPortrait(ctx, width, height, title, subtitle, points, index, tags, copy);
  }

  return canvas.toBuffer('image/png');
}

// === 工具函数 ===
function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x+r,y); ctx.lineTo(x+w-r,y);
  ctx.quadraticCurveTo(x+w,y,x+w,y+r); ctx.lineTo(x+w,y+h-r);
  ctx.quadraticCurveTo(x+w,y+h,x+w-r,y+h); ctx.lineTo(x+r,y+h);
  ctx.quadraticCurveTo(x,y+h,x,y+h-r); ctx.lineTo(x,y+r);
  ctx.quadraticCurveTo(x,y,x+r,y); ctx.closePath();
}

function wrapText(ctx, text, maxW) {
  if (!text) return [];
  const fits = (s) => ctx.measureText(s).width <= maxW;
  const lines = [];

  // 先按"标点 / 空格"切成语块，再装箱 —— 断点优先落在标点后。
  // 纯按宽度硬切会把词切开（实测「同行都在铺量，你的曝 / 光被摊薄了」，"曝光"被劈成两半）。
  const hardSplit = (token) => {
    let cur = '';
    for (const c of [...token]) {
      if (!fits(cur + c) && cur) { lines.push(cur); cur = c === ' ' ? '' : c; }
      else cur += c;
    }
    if (cur) lines.push(cur);
  };
  for (const token of segmentByClause(text)) {
    if (!lines.length) {
      // 第一块：放得下就占一行，自身超宽（没标点的长句）就硬切
      if (fits(token)) lines.push(token);
      else hardSplit(token);
      continue;
    }
    const line = lines[lines.length - 1];
    if (fits(line + token)) {
      lines[lines.length - 1] = line + token;
    } else if (!fits(token)) {
      hardSplit(token);          // 语块自己就超宽 → 新起一行按字硬切
    } else {
      lines.push(token);
    }
  }
  const cleaned = lines.map((l) => l.trim()).filter(Boolean);

  // 末行失衡（视觉上"最后一行只有几个字"）：末行短于上一行的一半时，
  // 把最后两行合起来重新对半折，仍按宽度校验，超宽就保持原样。
  // 实测两例：11+1「做海外号最怕的网络卡 / 顿」、9+3「稳、快、不掉链子的涨 / 粉方案」。
  if (cleaned.length >= 2) {
    const last = cleaned[cleaned.length - 1];
    const lastLen = [...last].length;
    const prevLen = [...cleaned[cleaned.length - 2]].length;
    if (lastLen && lastLen < Math.ceil(prevLen / 2)) {
      const merged = [...(cleaned[cleaned.length - 2] + last)];
      const half = Math.ceil(merged.length / 2);
      const a = merged.slice(0, half).join('').trim();
      const b = merged.slice(half).join('').trim();
      if (a && b && fits(a)) {
        cleaned.splice(cleaned.length - 2, 2, a, b);
      }
    }
  }

  // 避头点：行首不许出现标点或"的/了/地/得"（实测「做海外号最怕 / 的网络卡顿」——
  // 第二行以"的"开头，读起来像断了半句）。把上一行末字挪下来，挪完仍要放得下。
  // ⚠️ 必须放在上面的"末行失衡重折"**之后**：重折会重新产生行首禁排字（第一版放前面，
  // 结果重折又把"的"推回行首，等于白挪）。
  for (let i = 1; i < cleaned.length; i++) {
    let guard = 0;
    while (guard++ < 3 && cleaned[i] && '，。、；：！？,.;:!?的了地得'.includes([...cleaned[i]][0])) {
      const prev = [...cleaned[i - 1]];
      if (prev.length <= 2) break;
      const moved = prev.pop();
      const next = moved + cleaned[i];
      if (!fits(next)) break;
      cleaned[i - 1] = prev.join('').trim();
      cleaned[i] = next;
    }
  }
  return cleaned;
}

/** 按标点 / 空白切成语块，标点留在语块末尾（中文没空格，只能靠标点给断点机会）。 */
function segmentByClause(text) {
  const out = [];
  let cur = '';
  for (const c of [...String(text)]) {
    cur += c;
    if ('，。、；：！？,.;:!?'.includes(c)) { out.push(cur); cur = ''; }
    else if (c === ' ') { out.push(cur); cur = ''; }
  }
  if (cur) out.push(cur);
  return out;
}

// 给单测看（孤字折行是肉眼可见的排版缺陷，必须有回归）
export const wrapTextForTest = wrapText;

// === 导出 ===
/**
 * 去掉生图模型自带的「AI 生成」水印。
 *
 * 为什么必须有（2026-11-04 用户口径「不能有上游信息，自己生图」）：
 * 硅基流动 Kolors 返回的图**右下角自带「AI 生成」水印**，我们会把它当底图整张画进封面，
 * 于是成片第 1.6 秒的封面卡右下角就挂着三个字 —— 观感像模板片，而且那是第三方痕迹。
 * 做法：裁掉底部 6%（水印条），再等比放大填满原尺寸（横向居中裁掉溢出部分）。
 * 只对 AI 底图做；Canvas 占位图没有水印。
 * 失败不能连带丢掉这张图 —— 调用方用 try/catch 兜住，出错就用原图。
 */
async function trimAiWatermark(buf, width, height) {
  const keepRatio = 0.94;                     // 保留上方 94%，底部 6% 是水印条
  const img = await loadImage(buf);
  const srcH = Math.round(img.height * keepRatio);
  if (srcH <= 0) return buf;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  // 等比放大到"高度刚好填满"，宽度会溢出 → 水平居中裁掉
  const scale = height / srcH;
  const dw = width * scale;
  ctx.drawImage(img, 0, 0, img.width, srcH, (width - dw) / 2, 0, dw, height);
  return canvas.encode('png');
}
// 给单测用（内部函数，产物是 PNG buffer）
export const trimAiWatermarkForTest = trimAiWatermark;

export async function generateImage({ prompt, width=1080, height=1920, seed, index=0, title, subtitle, tags, points, shotType, cameraMove, mood, market, strategyKey }) {
  const kolorsSize = toKolorsSize(width, height);
  const layout = getLayout(width, height);
  // 让画面与文案对齐：**只把英文那行**拼进 prompt。
  // 以前拼的是中文 title —— 中文进生图 prompt 只会被画成乱码（实测 "TINKI DIVIDED SWIND ED 7"），
  // 而且现在要求画面里一个字都不许有（文字全由 Canvas 叠加）。英文更可控，短、可剥离。
  const hint = String(subtitle || '').trim();
  const pf = readProfileOverride();
  // 曾经把英文那句话拼进生图 prompt（"the scene visually reflects this idea: ..."），
  // 生图模型会照着把字母画到图上 —— Kolors 实测 "TINKI DIVIDED SWIND ED 7"，
  // 换 Z-Image 后 2026-12-13 封面又出现 "building hired me Why?" 的乱码英文。
  // 画面里**一个字都不许有**（文字全由 Canvas 叠加），所以这句提示不进 prompt。
  const enhancedPrompt = prompt;

  // 底图最多试 cfg.retries 次（config/default.json 的 image.retries/retryDelay，
  // 此前这两个字段无人读取）。注意：重试只包住"取底图"这一步 ——
  // 文字叠加失败不会重新调用 AI，避免重复计费。
  const cfg = getImageConfig();
  let base = null;
  let lastErr = null;
  for (let attempt = 0; attempt <= cfg.retries && !base; attempt++) {
    try {
      if (attempt === 0) console.log(`  🤖 底图(${kolorsSize}): ${(enhancedPrompt||'').substring(0,40)}...`);
      else console.log(`  🔁 底图重试 ${attempt}/${cfg.retries}...`);
      base = await fetchAIImage(enhancedPrompt, kolorsSize, layout, shotType, cameraMove, mood);
    } catch (err) {
      lastErr = err;
      if (attempt < cfg.retries) {
        // 超时不重试：拿不到响应说明服务端已经收了请求（大概率在生成并已计费），
        // 再发一次是重复扣钱 + 白等 90s×N（2026-12-13 实测单张最坏 190s 全花在同一个坏端点上）。
        const timedOut = err && (err.code === 'ECONNABORTED' || /timeout of \d+ms/i.test(String(err.message)));
        if (timedOut) {
          console.log('  ⏳ 生图超时（服务端没回），不再重试，直接降级 —— 重试只会重复计费');
          break;
        }
        const wait = retryWaitMs(err, attempt, cfg.retryDelay);
        const status = httpStatusOf(err);
        /**
         * 402 余额不足 / 401 403 key 无效：重试不会变好，只是白等 3 次 + 3 行日志。
         * 2026-12-17 夜跑实测：硅基流动余额不足，底图连试 3 次全 402 后照样回退占位图。
         * `vision.js:96` 早就对 402 说过人话，这里漏了 —— 同一类错误两处口径不一。
         */
        if (status === 402 || status === 401 || status === 403) {
          console.log(`  ⚠️ 生图接口 HTTP ${status}${status === 402 ? '（硅基流动余额不足）' : '（key 无效）'}，不再重试，直接降级 —— 充值/换 key 后自动恢复`);
          break;
        }
        // 以前这里不打印 err.message，'no key' / DNS / 超时 全被写成"暂时性错误"，
        // 排查时看不出到底是 key 没传进来还是网络断了（2026-12-13 实际踩到）。
        console.log(`  ⏳ ${status === 429 ? '限流(429)' : status ? `${status}` : `失败(${String(err.message || err).split('\n')[0].slice(0, 70)})`}，${(wait / 1000).toFixed(1)}s 后重试`);
        await new Promise(r => setTimeout(r, wait));
      }
    }
  }

  if (!base) {
    imageQuality.canvasFallbacks++;
    console.log(`  ⚠️ AI(${lastErr ? lastErr.message : 'unknown'}), 回退纯 Canvas（该张为占位图，画面降级）`);
    return generateWithCanvas({ width, height, title, subtitle, tags, index, points, market, strategyKey });
  }

  // 先去水印（Kolors 右下角「AI 生成」），失败就用原图，绝不因此丢画面
  let baseNoMark = base;
  try {
    baseNoMark = await trimAiWatermark(base, width, height);
  } catch (err) {
    console.log(`  ⚠️ 去水印失败(${err.message})，改用原图（右下角可能残留「AI 生成」）`);
  }

  try {
    console.log(`  ✍️ 叠加...`);
    return await overlayText(baseNoMark, { width, height, title, subtitle, tags, index, points, market, strategyKey });
  } catch (err) {
    console.log(`  ⚠️ 文字叠加失败(${err.message})，改用纯 Canvas`);
    return generateWithCanvas({ width, height, title, subtitle, tags, index, points, market, strategyKey });
  }
}

export async function generateImageToFile(opts) {
  const buf = await generateImage(opts);
  await fs.ensureDir(path.dirname(opts.filepath));
  // 原子写：进程被杀不会留下半截 PNG（半截图会让 FFmpeg 合成直接失败）
  await writeFileAtomic(opts.filepath, buf);
  console.log(`  ✅ ${opts.filepath} (${(buf.length/1024).toFixed(0)}KB)`);
  return opts.filepath;
}

/**
 * 生成"纯 Canvas 占位图"并落盘 —— 不调用 AI、不产生费用。
 * 用途：某个分镜图缺失时补齐画面，保证 concat 列表与配音时间轴仍然一一对应
 * （P2-1：缺一张图就整段视频合成失败，或时间轴错位）。
 */
export async function generatePlaceholderToFile(opts = {}) {
  const width = opts.width || 1080;
  const height = opts.height || 1920;
  const buf = generateWithCanvas({ ...opts, width, height });
  await fs.ensureDir(path.dirname(opts.filepath));
  await writeFileAtomic(opts.filepath, buf);
  console.log(`  🧩 占位图已生成: ${opts.filepath}`);
  return opts.filepath;
}
