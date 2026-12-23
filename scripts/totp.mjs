// 算 TOTP（登录时用）。不依赖任何包：base32 解码 + HMAC-SHA1 + 动态截断。
// 用法：node scripts\totp.mjs <base32密钥>
import crypto from 'node:crypto';

const raw = process.argv[2] || '';
const secret = raw.toUpperCase().replace(/[^A-Z2-7]/g, '');
if (!secret) { console.error('缺少 base32 密钥'); process.exit(2); }

function b32decode(s) {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0, val = 0;
  const out = [];
  for (const c of s) {
    const i = A.indexOf(c);
    if (i < 0) continue;
    val = (val << 5) | i;
    bits += 5;
    if (bits >= 8) { out.push((val >>> (bits - 8)) & 0xff); bits -= 8; }
  }
  return Buffer.from(out);
}

const period = 30, digits = 6;
const key = b32decode(secret);
const now = Math.floor(Date.now() / 1000);
const counter = Math.floor(now / period);
const buf = Buffer.alloc(8);
buf.writeBigUInt64BE(BigInt(counter));
const h = crypto.createHmac('sha1', key).update(buf).digest();
const off = h[h.length - 1] & 0x0f;
const code = ((h.readUInt32BE(off) & 0x7fffffff) % 10 ** digits).toString().padStart(digits, '0');
const left = period - (now % period);
console.log(`${code}  (还剩 ${left}s)`);
