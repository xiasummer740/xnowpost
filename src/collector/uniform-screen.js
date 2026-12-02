/**
 * 统一指纹里的「屏幕尺寸」——**窗口原生大小的唯一来源**（2026-10-18 实测）。
 *
 * Camoufox 开窗大小 = 指纹里的 `screen.availWidth/availHeight`，位置恒 0,0。
 * 所以新环境（TK11…）如果不动指纹，浏览器内核会随手给一个 1920x1080 之类的默认值，
 * 窗口就比老环境大一圈（用户 2026-10-24 反馈「扫码加号那个窗口怎么这么大」）。
 *
 * 规则只有一份：`scripts/set-uniform-screen-size.mjs`（批量）和
 * `scripts/tk-login-batch.mjs`（新建环境后自动）都调这里的 `applyUniformScreen()`。
 *
 * 反面教材（都试过，别再走）：
 *   · 只写 window.json / xulstore → 被 Camoufox 启动参数盖掉；
 *   · 启动后用 SetWindowPos 反复纠正 → Firefox 反制，出现 482x211 / 高度 65535。
 */
import fs from 'node:fs';
import path from 'node:path';
// 内核数据目录解析（2026-12-01 审查 P0-1：不再写死开发机的 E:/software 路径）
import { resolveFoxDataDir, resolveDataDir } from '../paths.js';

export const DATA_ROOTS = [
  resolveFoxDataDir(),
  path.join(process.env.LOCALAPPDATA || '', 'FoxProfile', 'camoufox_data'),
].filter(Boolean);

/** 默认口径：窗口 1292x994，模拟屏 1292x1024 —— 和 10 个老环境的指纹一字不差
 *  （老环境是 10-18 那次批量写的，screen=1292x1024；不要改成 1366x1024，
 *   那会让新号的指纹跟老号差一档）。 */
export const DEFAULT_SCREEN = { avail: '1292x994', screen: '1292x1024' };

/**
 * 用户自定义窗口大小（2026-12-02 老板要求「窗口大小要能记住、自己定」）。
 *
 * 存在 `config/user.json` 的 `foxWindow` 字段，格式 `宽x高`，例如 `"1440x900"`。
 * 不写、写错、文件读不到 —— 一律退回 `1292x994`（老口径），绝不因为配置坏了就打不开窗口。
 *
 * 一个值管两处，必须联动：
 *   · `avail` = Camoufox 真正开窗的尺寸（它读 fingerprint.json 的 screen.avail*）
 *   · `screen` 高 = avail 高 + 30（沿用老口径 994 → 1024 的差）
 * 只改 avail 不改 screen，页面 JS 会读到「窗口比屏幕还高」这种自相矛盾的指纹 ——
 * 那是反自动化检测最容易抓的点，所以两个一起写。
 */
export function userScreen() {
  let w = 1292;
  let h = 994;
  try {
    const f = path.join(resolveDataDir(), 'config', 'user.json');
    if (fs.existsSync(f)) {
      const raw = JSON.parse(fs.readFileSync(f, 'utf8'));
      const m = String((raw && raw.foxWindow) || '')
        .trim()
        .toLowerCase()
        .match(/^(\d{3,5})\s*[x*×]\s*(\d{3,5})$/);
      if (m) {
        w = Number(m[1]);
        h = Number(m[2]);
      }
    }
  } catch (_) { /* 配置读不到就用默认 — 绝不能因为这个让人开不了环境 */ }
  return { avail: `${w}x${h}`, screen: `${w}x${h + 30}`, label: `${w}x${h}` };
}

export function resolveDataRoot() {
  return DATA_ROOTS.find((p) => p && fs.existsSync(p)) || '';
}

function blocks(aw, ah, sw, sh) {
  const gcd = (a, b) => (b ? gcd(b, a % b) : a);
  const g = gcd(sw, sh) || 1;
  return {
    screenBlock: {
      availWidth: aw, availHeight: ah, availLeft: 0, availTop: 0,
      width: sw, height: sh, colorDepth: 24, pixelDepth: 24,
    },
    mediaCss: {
      'device-aspect-ratio': `${sw / g}/${sh / g}`,
      'device-screen': `${sw} x ${sh}`,
      orientation: sw >= sh ? 'landscape' : 'portrait',
    },
    winBlock: {
      innerWidth: aw - 16, innerHeight: ah - 93,
      outerWidth: aw, outerHeight: ah,
      devicePixelRatio: 1, screenX: 0, screenY: 0, pageYOffset: 0,
    },
    geo: { x: 0, y: 0, width: aw, height: ah, maximized: false },
  };
}

/**
 * 把某一个环境的指纹屏幕改统一。**必须在环境启动之前调用**（指纹是启动时读的）。
 * @returns {{env:string, before:string, after:string, ok:boolean, note?:string}}
 */
export function applyUniformScreen(env, opts = {}) {
  const root = opts.root || resolveDataRoot();
  // 默认取用户自定义值（config/user.json 的 foxWindow），没配就是老的 1292x994 / 1292x1024
  const want = userScreen();
  const [aw, ah] = String(opts.avail || want.avail || DEFAULT_SCREEN.avail).split('x').map(Number);
  const [sw, sh] = String(opts.screen || want.screen || DEFAULT_SCREEN.screen).split('x').map(Number);
  const after = `avail ${aw}x${ah} / screen ${sw}x${sh}`;
  const out = { env, before: '无', after, ok: false };
  if (!root) return { ...out, note: '找不到 camoufox_data' };

  const file = path.join(root, env, 'fingerprint.json');
  if (!fs.existsSync(file)) return { ...out, note: '没有 fingerprint.json' };

  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    return { ...out, note: `解析失败: ${e.message}` };
  }
  const fp = doc.fingerprint || doc;
  if (fp.screen) out.before = `avail ${fp.screen.availWidth}x${fp.screen.availHeight} / screen ${fp.screen.width}x${fp.screen.height}`;
  if (opts.dryRun) return { ...out, ok: true };

  const b = blocks(aw, ah, sw, sh);
  if (opts.backupDir) {
    fs.mkdirSync(opts.backupDir, { recursive: true });
    fs.copyFileSync(file, path.join(opts.backupDir, `${env}-fingerprint.json`));
  }
  fp.screen = { ...b.screenBlock };
  if (!fp.matchMedia || typeof fp.matchMedia !== 'object') fp.matchMedia = {};
  fp.matchMedia.screenQuery = { width: sw, height: sh };
  fp.matchMedia.mediaCss = { ...(fp.matchMedia.mediaCss || {}), ...b.mediaCss };
  fp.window = { ...(fp.window || {}), ...b.winBlock };
  if (!fp.windowComponents || typeof fp.windowComponents !== 'object') fp.windowComponents = {};
  fp.windowComponents.toolbar = 77;
  fp.windowComponents.scrollbar = 16;

  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(doc), 'utf8');
  fs.renameSync(tmp, file);

  // window.json 写一致（浏览器内核的还原逻辑看到一样的值就什么都不做）
  const wf = path.join(root, env, 'window.json');
  fs.writeFileSync(`${wf}.tmp`, JSON.stringify(b.geo), 'utf8');
  fs.renameSync(`${wf}.tmp`, wf);

  return { ...out, ok: true };
}

/**
 * 批量：把 camoufox_data 下**所有平台**的环境统一（脚本用）。
 *
 * ⚠️ 2026-11-13 修：这里原来只匹配 `/^TK\d\d$/` —— 加了 Ins 以后，
 * 批量统一对 INS01/INS03 完全不生效（实测它们停在 avail 1920×1032 / 1536×912，
 * 而 TK 号都是 1292×994）。用户看到的就是「窗口大小老是变、有的号大一圈」。
 * 现在按**环境名通用规则**匹配：2~12 位字母数字（TK01 / INS01 / IG02 …），
 * 并跳过以 `_` 开头的内部目录（`_screen-backup-*` 这类备份）。
 */
export function applyUniformScreenToAll(opts = {}) {
  const root = opts.root || resolveDataRoot();
  if (!root) return { root: '', results: [] };
  const envs = fs
    .readdirSync(root)
    .filter((n) => /^[A-Za-z]{2,6}\d{1,3}$/.test(n))
    .filter((n) => {
      try { return fs.statSync(path.join(root, n)).isDirectory(); } catch (_) { return false; }
    })
    .sort()
    .filter((n) => !opts.only || opts.only === n.toUpperCase());
  return { root, results: envs.map((env) => applyUniformScreen(env, { ...opts, root })) };
}
