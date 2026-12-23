/**
 * 本地头像生成 —— 不联网、不花 API，用 @napi-rs/canvas 纯本地画 512×512 头像。
 *
 * 为什么要有这条路：AI 出图一张十几秒还要 Key，批量改资料时用户常常只想先让每个号
 * 有一张「不是默认灰人」的头像。画法：渐变底 + 线条/几何图案 + 名字缩写大字。
 *
 * 确定性：所有随机量都由 (name + username + env) 派生的种子决定 ——
 *   同一个账号无论跑几次都画出同一张图；不同账号种子不同，图自然不同（sha256 不同）。
 * 撞上已有头像（existingShas）就换种子重画，最多 20 次，仍撞则记 failed。
 */

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { createCanvas, GlobalFonts } from '@napi-rs/canvas';
import { dataPath } from './paths.js';
import { registerCjkFont, FONT } from './engine/fonts.js';

// 中文名字缩写要能画出来：复用封面那套字体注册（找不到中文字体时 fonts.js 自己报错，不抛）
registerCjkFont((fontPath, alias) => GlobalFonts.registerFromPath(fontPath, alias));

/** 撞 sha 时最多换几次种子 */
const MAX_REDRAW = 20;

/** sha256 hex */
function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/** 字符串 → 32 位种子（sha256 前 4 字节，保证不是 0） */
function seedFrom(text) {
  const h = crypto.createHash('sha256').update(String(text)).digest();
  return h.readUInt32LE(0) || 1;
}

/** mulberry32：确定性伪随机，返回 [0,1) */
function mulberry32(seed) {
  let t = seed >>> 0;
  return () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

/** 头像上的大字缩写：英文名取首字母（Kevin Zhao → KZ），中文名取前两字 */
function initialsOf(persona) {
  const name = String(persona.name || '').trim();
  const parts = name.split(/[\s._-]+/).filter(Boolean);
  let text = '';
  if (parts.length >= 2) text = `${parts[0][0]}${parts[1][0]}`;
  else if (parts.length === 1) text = parts[0].slice(0, 2);
  if (!text) {
    const u = String(persona.username || '').replace(/[^a-z0-9]/gi, '');
    text = u.slice(0, 2);
  }
  if (!text) {
    const e = String(persona.env || '').replace(/[^a-z0-9]/gi, '');
    text = e.slice(0, 2);
  }
  return (text || 'A').toUpperCase();
}

/**
 * 画一张头像。
 * @param {object} persona  { name, username, env }
 * @param {number} size     边长
 * @param {string} seedText 种子原文（同账号不同 attempt 传不同文本）
 * @returns {Buffer} PNG
 */
function drawAvatar(persona, size, seedText) {
  const rand = mulberry32(seedFrom(seedText));
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext('2d');
  const W = size;
  const H = size;

  // ① 背景：两段式渐变（色相由种子决定；饱和度/明度压在中间区间，缩略图不刺眼）
  const hue1 = Math.floor(rand() * 360);
  const hue2 = (hue1 + 40 + Math.floor(rand() * 90)) % 360;
  const sat = 42 + Math.floor(rand() * 26);
  const light1 = 24 + Math.floor(rand() * 16);
  const light2 = 46 + Math.floor(rand() * 18);
  const angle = rand() * Math.PI * 2;
  const dx = (Math.cos(angle) * W) / 2;
  const dy = (Math.sin(angle) * H) / 2;
  const grad = ctx.createLinearGradient(W / 2 - dx, H / 2 - dy, W / 2 + dx, H / 2 + dy);
  grad.addColorStop(0, `hsl(${hue1}, ${sat}%, ${light1}%)`);
  grad.addColorStop(1, `hsl(${hue2}, ${sat}%, ${light2}%)`);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);

  // ② 图案：四种画法按种子选一种，线条/点用低透明度白色
  ctx.save();
  ctx.globalAlpha = 0.14 + rand() * 0.1;
  ctx.strokeStyle = '#ffffff';
  ctx.fillStyle = 'rgba(255,255,255,0.75)';
  const shape = Math.floor(rand() * 4);
  if (shape === 0) {
    // 斜线阵
    const step = size / (8 + Math.floor(rand() * 8));
    ctx.lineWidth = 1 + rand() * 2;
    for (let x = -size; x < size * 2; x += step) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x - size, size);
      ctx.stroke();
    }
  } else if (shape === 1) {
    // 同心圆
    const cx = rand() * W;
    const cy = rand() * H;
    const stepR = size * (0.055 + rand() * 0.04);
    ctx.lineWidth = 1.5 + rand() * 2;
    for (let r = size * 0.12; r < size * 0.95; r += stepR) {
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();
    }
  } else if (shape === 2) {
    // 点阵
    const gap = size / (7 + Math.floor(rand() * 6));
    const dot = 1 + rand() * 2.2;
    for (let y = gap / 2; y < H; y += gap) {
      for (let x = gap / 2; x < W; x += gap) {
        ctx.beginPath();
        ctx.arc(x, y, dot, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  } else {
    // 随机短线段
    ctx.lineWidth = 1.5 + rand() * 2;
    for (let k = 0; k < 26; k += 1) {
      const x = rand() * W;
      const y = rand() * H;
      const len = size * (0.05 + rand() * 0.15);
      const a = rand() * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + Math.cos(a) * len, y + Math.sin(a) * len);
      ctx.stroke();
    }
  }
  ctx.restore();

  // ③ 中央半透明圆盘托底 + 名字缩写大字（白字带描边阴影，小尺寸也看得清）
  ctx.save();
  ctx.fillStyle = 'rgba(0,0,0,0.22)';
  ctx.beginPath();
  ctx.arc(W / 2, H / 2, size * 0.31, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  const text = initialsOf(persona);
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `bold ${Math.round(size * (text.length > 1 ? 0.34 : 0.44))}px ${FONT}`;
  ctx.fillStyle = '#ffffff';
  ctx.shadowColor = 'rgba(0,0,0,0.38)';
  ctx.shadowBlur = size * 0.03;
  ctx.shadowOffsetY = size * 0.012;
  ctx.fillText(text, W / 2, H / 2 + size * 0.012);
  ctx.restore();

  // ④ 底部短横条（同色系浅色，纯装饰）
  ctx.save();
  ctx.globalAlpha = 0.5;
  ctx.fillStyle = `hsl(${hue2}, ${Math.min(80, sat + 20)}%, 82%)`;
  const barW = size * 0.16;
  ctx.fillRect(W / 2 - barW / 2, H - size * 0.09, barW, Math.max(2, Math.round(size * 0.012)));
  ctx.restore();

  return canvas.toBuffer('image/png');
}

/** 文件名只留字母数字，中文名直接用序号兜底保证唯一（与 avatar-gen 同一口径） */
function safeId(persona, i) {
  const raw = String(persona.username || persona.name || '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return raw || `p${i + 1}`;
}

/**
 * 批量生成本地头像（纯本地画图，不发任何网络/API 请求）。
 *
 * @param {Array<{name?,username?,look?,age?,gender?,env?}>} personas 人设/账号
 * @param {object} opts
 *   - outDir        默认 用户数据目录 data/avatars/gen-<时间戳>（走 dataPath，不硬编码 APPDATA）
 *   - existingShas  已占用的头像 sha256（hex，大小写不敏感）—— 撞了换种子重画
 *   - size          边长，默认 512
 * @returns {Promise<{ok:boolean, dir:string, files:Array<{index,name,file,sha}>, failed:Array, skipped:Array}>}
 */
export async function generateLocalAvatars(personas = [], opts = {}) {
  const list = Array.isArray(personas) ? personas : [];
  const size = Math.max(64, Math.min(2048, Math.trunc(Number(opts.size)) || 512));
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const outDir = String(opts.outDir || dataPath('data', 'avatars', `gen-${stamp}`));
  // 已占用的 sha（小写）+ 本次已经画出来的 sha：同一批里也绝不出两张一样的图
  const taken = new Set(
    (Array.isArray(opts.existingShas) ? opts.existingShas : [])
      .map((s) => String(s || '').trim().toLowerCase())
      .filter(Boolean)
  );
  const files = [];
  const failed = [];
  const skipped = [];
  if (!list.length) return { ok: false, dir: outDir, files, failed, skipped, reason: '没有要生成头像的人' };

  fs.mkdirSync(outDir, { recursive: true });

  for (let i = 0; i < list.length; i += 1) {
    const p = list[i] && typeof list[i] === 'object' ? list[i] : {};
    const label = String(p.name || p.username || p.env || `第${i + 1}个`).trim();
    // 种子只认 (name + username + env)：改 look/年龄不会换图，同一账号重跑可复现
    const base = [p.name, p.username, p.env].map((v) => String(v || '').trim()).join('|');
    if (!base.replace(/\|/g, '')) {
      skipped.push({ index: i, name: label, reason: '没有账号信息' });
      continue;
    }

    let done = false;
    let lastSha = '';
    for (let attempt = 0; attempt < MAX_REDRAW; attempt += 1) {
      // 第 0 次是「本账号的确定性种子」；撞了 existingShas 才带 attempt 号换种子重画
      const seedText = attempt === 0 ? base : `${base}|#${attempt}`;
      const buf = drawAvatar({ ...p, name: p.name || p.username || p.env || label }, size, seedText);
      const sha = sha256Hex(buf);
      lastSha = sha;
      if (taken.has(sha)) continue;
      const file = path.join(outDir, `${String(i + 1).padStart(2, '0')}-${safeId(p, i)}.png`);
      fs.writeFileSync(file, buf);
      taken.add(sha);
      files.push({ index: i, name: label, file, sha });
      done = true;
      break;
    }
    if (!done) {
      failed.push({ index: i, name: label, error: `连续 ${MAX_REDRAW} 次都和已有头像撞图（${lastSha.slice(0, 12)}…）` });
    }
  }

  return { ok: files.length > 0, dir: outDir, files, failed, skipped };
}

export default { generateLocalAvatars };
