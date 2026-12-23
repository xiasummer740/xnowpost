/**
 * Instagram 批量登录（给指纹环境一个个登进去）
 *
 * 2026-11-12 用户口径：「ins.txt 有三个账号 你帮我登陆好，并且以后可以添加更多账号」
 *
 * ── 账号文件格式（本脚本能认的）────────────────────────────
 * 用户这一批是 3 段、`----` 分隔：
 *     username----email@domain----password
 * 也兼容：
 *     username----password----2faSecret----cookie----email      （5 段，字段靠"长得像什么"自动认）
 *     username｜password｜email｜邮箱密码｜2FA                    （TikTok 那套竖线格式，顺手兼容）
 * 识别规则（不再靠列顺序，靠内容）：
 *     含 @              → 邮箱
 *     16+ 位 A-Z2-7     → 2FA 密钥（也认 otpauth:// 整串）
 *     sessionid=…       → cookie
 *     剩下的第一段      → 用户名，剩下最长的一段 → 密码
 *
 * ── 用法 ─────────────────────────────────────────────
 *   $env:XNOWPOST_DATA_DIR = "$env:APPDATA\xnowpost"
 *   node scripts\ins-login-batch.mjs --file ins.txt --dry-run     # 先只看解析对不对
 *   node scripts\ins-login-batch.mjs --file ins.txt               # 真登（自动建 INS01/INS02/…）
 *   node scripts\ins-login-batch.mjs --file ins.txt --only INS02  # 只登某一个环境
 *   node scripts\ins-login-batch.mjs --file ins.txt --no-create   # 不自动建环境，缺就报错
 *
 * ── 它做什么 ─────────────────────────────────────────
 *   ① 解析账号 → ② 给每个号分配一个指纹环境（INS01、INS02…，已存在就复用）
 *   → ③ 打开 instagram.com/accounts/login 填表提交 → ④ 处理保存登录/通知弹窗、2FA
 *   → ⑤ 写回配置（platform=instagram + 用户名 + 环境）和 data/env-accounts.json
 *   → ⑥ 输出结果 JSON + 每个阶段截图
 *
 * ── 红线 ────────────────────────────────────────────
 *   - 验证码/可疑活动/邮箱确认一律**不猜**：停在那一步，报"需要人工"，窗口留给你处理。
 *   - 密码错就记密码错，绝不重试三遍把号锁掉。
 *   - 2FA 密钥缺失就明说"缺 2FA 密钥"，不假装登上了。
 */
import fs from 'fs';
import path from 'path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openFoxPage, closeFoxPage } from '../src/collector/foxpw.js';
import { resolveDataDir } from '../src/paths.js';
import { checkLogin } from '../src/login-state.js';
import { nextRelayPort, proxyUrl, ensureRelayPort } from '../src/collector/proxy-ports.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const API = process.env.FOXPROFILE_API || 'http://127.0.0.1:8000/api/v1';
const DATA_DIR = resolveDataDir();
const CONFIG_PATH = path.join(DATA_DIR, 'config', 'user.json');
const STATE_PATH = path.join(DATA_DIR, 'data', 'env-accounts.json');
const OUT_DIR = path.join(DATA_DIR, 'output', 'ins-login');
const SHOT_DIR = path.join(DATA_DIR, 'output', 'login-shots');

/* ───────────── 参数 ───────────── */
const argv = process.argv.slice(2);
/**
 * ⚠️ 2026-11-12 修的真凶：原来写 `has = (k) => argv.includes(k)`，
 * 而调用处传的是 `has('dry-run')` —— argv 里装的是 `'--dry-run'`（带两根横线），
 * 于是 **所有开关永远为 false**：`--dry-run` 不生效（真的开始登录了）、`--no-create` 不生效、
 * `--keep` 不生效（窗口被关掉）。一个字符的差别，后果是"以为只解析，实际在真登"。
 * 现在统一在 has 里面补前缀，两种写法都认。
 */
const has = (k) => argv.includes(k.startsWith('--') ? k : `--${k}`);
const val = (k, d = '') => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 && argv[i + 1] ? String(argv[i + 1]) : d;
};
const FILE = val('file', path.join(ROOT, 'ins.txt'));
const PREFIX = val('env-prefix', 'INS').toUpperCase();
/** --envs INS08,INS09,INS10：按顺序把账号分到指定环境（不传就沿用 INS01/INS02… 自动编号） */
const ENVS = val('envs').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
const DRY = has('dry-run');
const NO_CREATE = has('no-create');
const NO_CONFIG = has('no-config');
const ONLY = val('only').toUpperCase();
const GAP_SEC = Number(val('gap', '45')) || 45;
const KEEP = has('keep');
/** 只按账号文件写配置，不登录（修配置/加号时用；已登录的号不用重新开浏览器） */
const CONFIG_ONLY = has('config-only');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

/* ───────────── 账号解析 ───────────── */

/**
 * `----` 是最常见的分隔（买号文件基本都这么导），但不是唯一。
 * 先按 `----` 切；切不出 2 段以上再依次试 竖线 / 制表 / 逗号。
 */
function splitLine(line) {
  for (const re of [/----+/, /[｜|]/, /\t+/, /\s*,\s*/]) {
    const parts = line.split(re).map((s) => s.trim()).filter((s) => s !== '');
    if (parts.length >= 2) return parts;
  }
  return [line.trim()];
}

const RE_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const RE_TOTP = /^[A-Z2-7]{16,}$/;
const RE_OTPAUTH = /^otpauth:\/\//i;
const RE_COOKIE = /sessionid=|csrftoken=|ds_user_id=/i;
const HEADER_WORDS = /用户名|帐号|账号|密码|邮箱|密钥|username|password|email|secret|2fa|cookie/i;

/**
 * 按"长得像什么"把字段分角色，而不是按列序。
 * 为什么：买号文件列序每家都不一样，按列序会把密码当用户名填进去 —— 三次就把号锁了。
 */
export function parseAccountLine(line) {
  const parts = splitLine(line);
  if (parts.length < 2) return null;
  if (HEADER_WORDS.test(parts[0]) && !RE_EMAIL.test(parts[0])) return null;

  const rest = [];
  let email = '';
  let totpSecret = '';
  let cookie = '';
  for (const p of parts) {
    if (RE_OTPAUTH.test(p) || (RE_TOTP.test(p) && !email)) {
      // 16 位以上的 base32 才可能是密钥；纯大写短串更可能是用户名，后面还要再判一次
      if (RE_OTPAUTH.test(p) || p.length >= 16) { totpSecret = totpSecret || p; continue; }
    }
    if (RE_EMAIL.test(p) && !email) { email = p; continue; }
    if (RE_COOKIE.test(p) && !cookie) { cookie = p; continue; }
    rest.push(p);
  }

  // 剩下的：第一段 = 用户名，最长的一段 = 密码（密码通常最长）
  let username = rest[0] || '';
  let password = '';
  if (rest.length >= 2) {
    const candidates = rest.slice(1);
    password = candidates.slice().sort((a, b) => b.length - a.length)[0] || '';
  }
  // 只有 1 段剩下的情况：整行就是 "user:pass" 之类，用冒号再切一次
  if (!password && username.includes(':')) {
    const [u, p] = username.split(':');
    username = u.trim();
    password = String(p || '').trim();
  }
  if (!username || !password) return null;
  return { username, password, email, totpSecret, cookie };
}

export function parseAccounts(text) {
  const rows = [];
  const skipped = [];
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const a = parseAccountLine(line);
    if (!a) { skipped.push(line.slice(0, 50)); continue; }
    rows.push(a);
  }
  return { rows, skipped };
}

/* ───────────── 2FA（TOTP） ───────────── */

function normalizeSecret(secret) {
  const s = String(secret || '').trim();
  if (!s) return '';
  const m = s.match(/secret=([A-Za-z2-7]+)/i);
  return (m ? m[1] : s).toUpperCase().replace(/[^A-Z2-7]/g, '');
}

function base32Decode(input) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const ch of String(input).toUpperCase()) {
    const v = alphabet.indexOf(ch);
    if (v >= 0) bits += v.toString(2).padStart(5, '0');
  }
  const out = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(out);
}

export function totp(secret, offsetSteps = 0) {
  const key = base32Decode(normalizeSecret(secret));
  if (!key.length) return '';
  const counter = Math.floor(Date.now() / 1000 / 30) + offsetSteps;
  const buf = Buffer.alloc(8);
  buf.writeUInt32BE(Math.floor(counter / 2 ** 32), 0);
  buf.writeUInt32BE(counter % 2 ** 32, 4);
  const h = crypto.createHmac('sha1', key).update(buf).digest();
  const o = h[h.length - 1] & 0x0f;
  const n = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 1_000_000).padStart(6, '0');
}

const totpLeft = () => 30 - (Math.floor(Date.now() / 1000) % 30);

/* ───────────── FoxProfile 小工具 ───────────── */

async function foxGet(p) {
  const r = await fetch(`${API}${p}`);
  const data = await r.json().catch(() => ({}));
  return { status: r.status, data };
}

async function foxPost(p, body) {
  const r = await fetch(`${API}${p}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  const data = await r.json().catch(() => ({}));
  return { status: r.status, data };
}

async function listProfiles() {
  const r = await foxGet('/profiles');
  return Array.isArray(r.data?.profiles) ? r.data.profiles : [];
}

/**
 * 建一个环境。代理端口走 proxy-ports.js 的统一实现（顺序递增、绝不共用）。
 * ensureRelayPort 会短暂重启 relay —— 所以只能在"没有别的号在跑"的时候做。
 */
async function createProfile(name) {
  const profiles = await listProfiles();
  if (profiles.some((p) => String(p.name || '').toUpperCase() === name.toUpperCase())) {
    return { ok: true, existed: true };
  }
  const port = nextRelayPort(profiles);
  const relay = await ensureRelayPort(port);
  if (!relay.ok) throw new Error(`代理中继端口 ${port} 没起来（relay 可能挂了）`);
  const r = await foxPost('/profiles', {
    name,
    proxy: proxyUrl(port),
    os_type: 'windows',
    engine: 'camoufox',
  });
  if (r.status >= 400 || r.data?.success === false) {
    throw new Error(`FoxProfile 拒绝创建 ${name}: ${JSON.stringify(r.data || {}).slice(0, 160)}`);
  }
  return { ok: true, existed: false, port };
}

/* ───────────── 页面工具 ───────────── */

/**
 * 把 `page.mouse` / `page.keyboard` 换成 evaluate 实现。
 *
 * 2026-12-02 实测（INS04/INS05/INS06 三个新环境真登录时）：这台机上浏览器内核的
 * pw 动作链（`locator(...).fill()`、`.click()`、`mouse.click()`、`keyboard.*`）
 * 一律卡到 30 秒 TimeoutError；同一时刻 `/page/evaluate` 秒回、值也稳定。
 * 探针脚本 `scripts/_tmp_probe_fill.mjs` 的实测输出就是证据：
 *   注入前 email=空 → 注入后 email=lazyuaha5，1.5 秒、4 秒复查都不回弹。
 * 所以这里只替换这两组动作，脚本里其余调用点（kit.click、2FA 逐字符输入、提交）无需改动。
 */
function installFastInput(pg) {
  if (!pg || pg.__fastInput) return pg;
  const prevMouse = pg.mouse || {};
  const prevKb = pg.keyboard || {};

  pg.mouse = {
    ...prevMouse,
    click: async (x, y) => pg.evaluate(({ x, y }) => {
      const el = document.elementFromPoint(x, y)?.closest('a,button,[role="button"],input,label,div,span') || document.elementFromPoint(x, y);
      if (!el) return false;
      const opt = { bubbles: true, cancelable: true, clientX: x, clientY: y, view: window };
      try { el.dispatchEvent(new PointerEvent('pointerdown', opt)); } catch (_) { /* ignore */ }
      el.dispatchEvent(new MouseEvent('mousedown', opt));
      el.dispatchEvent(new MouseEvent('mouseup', opt));
      el.dispatchEvent(new MouseEvent('click', opt));
      try { el.click(); } catch (_) { /* ignore */ }
      // 点输入框要真的拿到焦点，后面的 keyboard.type 才能往里写
      try { if (/^(INPUT|TEXTAREA)$/.test(el.tagName)) el.focus(); } catch (_) { /* ignore */ }
      return true;
    }, { x, y }).catch(() => false),
  };

  pg.keyboard = {
    ...prevKb,
    type: async (text) => pg.evaluate((t) => {
      const el = document.activeElement;
      if (!el || el.tagName !== 'INPUT') return false;
      const d = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value');
      d.set.call(el, String(el.value || '') + String(t));
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    }, String(text)).catch(() => false),
    press: async (key) => {
      if (!/^(enter|return)$/i.test(String(key))) return null;
      return pg.evaluate(() => {
        const vis = (b) => {
          const r = b.getBoundingClientRect();
          return r.width > 4 && r.height > 4;
        };
        const btn = Array.from(document.querySelectorAll('button, [role="button"], input[type="submit"]'))
          .filter(vis)
          .find((b) => /log ?in|登录|next|下一步|submit|确认|继续/i.test(`${b.innerText || ''} ${b.value || ''}`));
        if (btn) { btn.click(); return 'button'; }
        const form = document.querySelector('form');
        if (form) {
          if (typeof form.requestSubmit === 'function') form.requestSubmit(); else form.submit();
          return 'form';
        }
        return 'none';
      }).catch(() => 'error');
    },
  };

  pg.__fastInput = true;
  return pg;
}

function makeKit(page, env) {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  let seq = 0;
  const shot = async (name) => {
    try {
      seq += 1;
      const f = path.join(SHOT_DIR, `${env}-ins-${String(seq).padStart(2, '0')}-${name}.png`);
      fs.writeFileSync(f, await page.screenshot());
      return f;
    } catch { return ''; }
  };

  /** 当前页面状态：URL / 正文 / 可见按钮 / 输入框（Ins 的按钮文字都很短，好认） */
  const state = () => page.evaluate(() => {
    const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
    const visible = (el) => {
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) return false;
      const cs = getComputedStyle(el);
      return cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0.05;
    };
    const buttons = [];
    for (const el of document.querySelectorAll('button,[role="button"],a,div[class*="Button"]')) {
      if (!visible(el)) continue;
      const t = norm(el.innerText);
      if (!t || t.length > 30) continue;
      const r = el.getBoundingClientRect();
      buttons.push({ t, x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) });
    }
    const inputs = [];
    for (const el of document.querySelectorAll('input')) {
      if (!visible(el)) continue;
      const r = el.getBoundingClientRect();
      inputs.push({
        type: el.type, name: el.name || '', ph: el.placeholder || '',
        aria: el.getAttribute('aria-label') || '', maxlength: el.getAttribute('maxlength') || '',
        x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2),
        val: el.type === 'password' ? (el.value ? '***' : '') : el.value,
      });
    }
    return {
      url: location.href,
      text: norm(document.body?.innerText || '').slice(0, 1200),
      buttons, inputs,
    };
  });

  const click = async (label, { exact = false } = {}) => {
    const st = await state();
    const want = String(label).toLowerCase();
    const hit = st.buttons.find((b) => (exact ? b.t.toLowerCase() === want : b.t.toLowerCase().includes(want)));
    if (!hit) return false;
    await page.mouse.click(hit.x, hit.y);
    await page.waitForTimeout(1500);
    return true;
  };

  /**
   * 填输入框 —— 全部走 `page.evaluate`（内核的 `/page/evaluate`），**不用 pw 链**。
   *
   * 2026-12-02 两次实测（INS06）：
   *   ① 老写法（点一下 → Ctrl+A → Backspace → 逐字 type）留下 `lazyuaha5lazyuaha5`：
   *      键盘只改了 DOM，React state 里还是旧值，提交时按 state 走 → 用户名错 → 登录必失败。
   *   ② 改用 `locator(...).fill()` 也不行：这台机上 pw 链（locator/fill/click/mouse）
   *      一律 30 秒 TimeoutError（浏览器内核的 pw 动作卡住），而 evaluate 通道是好的。
   *   ③ evaluate + 原生 value setter + input/change/blur 事件 → 值稳定，
   *      1.5 秒 / 4 秒后复查都不回弹（scripts/_tmp_probe_fill.mjs 的实测输出）。
   */
  const fill = async (box, value) => {
    const wanted = String(value);
    const res = await page.evaluate(({ name, type, y, wanted }) => {
      const all = Array.from(document.querySelectorAll('input')).filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width >= 4 && r.height >= 4;
      });
      let el = name ? all.find((i) => i.name === name) : null;
      if (!el) {
        el = all.find((i) => {
          const r = i.getBoundingClientRect();
          return i.type === type && Math.abs(r.top + r.height / 2 - y) < 20;
        });
      }
      if (!el) return { ok: false, why: 'no-input' };
      const d = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value');
      el.focus();
      d.set.call(el, wanted);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      el.dispatchEvent(new Event('blur', { bubbles: true }));
      try { el.blur(); } catch (_) { /* ignore */ }
      return { ok: true, val: el.type === 'password' ? '***' : el.value, len: el.value.length };
    }, { name: box.name || '', type: box.type, y: box.y, wanted }).catch(() => null);

    if (!res?.ok) return false;
    await page.waitForTimeout(400);
    const st = await state();
    const same = (box.name && st.inputs.find((i) => i.name === box.name))
      || st.inputs.find((i) => i.type === box.type && Math.abs(i.y - box.y) < 16);
    const got = same?.val ?? '';
    if (box.type === 'password') return got === '***';
    return got === wanted;
  };

  return { shot, state, click, fill };
}

/**
 * 当前是不是真的登进去了。
 *
 * ⚠️ 2026-11-12 踩的真凶：第一版写的是
 *     `profile: !!document.querySelector('a[href^="/"][role="link"]')` 然后 `|| profile`
 *   而**未登录的 instagram.com 首页里也有一堆 `a[href^="/"][role="link"]`**（登录表单周围的链接），
 *   结果是：3 个刚建好、根本没登录的环境全被判成「本来就登着 Ins，跳过登录」，
 *   汇总里还会写「✅ 已登录」并写进配置 —— 典型的假成功，用户以为好了，实际一个都没登。
 *
 * 现在的口径（从硬到软，任一关不过就判"没登"）：
 *   ① cookie 库里有 instagram 的 sessionid → 唯一权威证据（登录态的本质就是它）；
 *      库被占用（浏览器正开着）读不到时才往后走；
 *   ② 页面上不能有密码框（登录页一定有）；
 *   ③ URL 不能是 /accounts/login、/challenge、/two_factor；
 *   ④ 页面必须真的出现登录后才有元素：「新建」或「Reels」或「私信」图标。
 *      —— 不再用泛泛的 `a[href^="/"]`。
 */
async function loggedIn(page, env) {
  // ① cookie 是权威证据
  try {
    const st = await checkLogin(env, { hostLike: '%instagram%', label: 'Instagram' });
    if (st.state === 'in') return { yes: true, why: `cookie 里有 sessionid（${st.session} 条）` };
    if (st.state === 'out') return { yes: false, why: `cookie 里没有 sessionid（${st.note || '未登录'}）` };
    // state === 'unknown'（库被占用/没有库）→ 往下看页面
  } catch { /* 读不到就往后走 */ }

  // ②③④ 页面判据
  const st = await page.evaluate(() => {
    const q = (sel) => !!document.querySelector(sel);
    const label = (s) => q(`svg[aria-label="${s}"]`) || q(`[aria-label="${s}"]`);
    return {
      url: location.href,
      hasPass: q('input[name="password"]') || q('input[type="password"]'),
      create: label('New post') || label('新帖子'),
      reels: label('Reels') || label('Reels') || label('连续短片'),
      home: label('Home') || label('首页'),
      logout: q('svg[aria-label="Settings"]') || q('img[alt*="profile picture" i]'),
    };
  }).catch(() => ({}));

  const url = String(st.url || '');
  if (/\/accounts\/login|\/challenge|\/two_factor|\/emailsignup/.test(url)) {
    return { yes: false, why: `页面停在 ${url.replace(/^https:\/\/[^/]+/, '')}` };
  }
  if (st.hasPass) return { yes: false, why: '页面上还有密码框（登录页）' };
  if (st.create || st.reels) return { yes: true, why: '页面出现了「新建/Reels」入口' };
  if (st.home && st.logout) return { yes: true, why: '页面出现了首页+设置入口' };
  return { yes: false, why: `页面没有登录后的元素（${url.replace(/^https:\/\/[^/]+/, '').slice(0, 40)}）` };
}

/* ───────────── 登录一个环境 ───────────── */

async function loginEnv(env, acct) {
  const res = {
    env, account: acct.username, ok: false, step: 'launch',
    startedAt: new Date().toISOString(), shots: [], note: '', need: '',
  };
  console.log(`\n──── ${env} ← @${acct.username} ────`);

  let opened;
  try {
    opened = await openFoxPage(env, API, { visible: true });
  } catch (e) {
    res.step = 'launch';
    res.note = `打不开环境: ${e.message}`;
    console.log(`  ❌ ${res.note}`);
    return res;
  }
  const page = opened.page;
  installFastInput(page);
  const kit = makeKit(page, env);

  try {
    // ① 先看是不是已经登着 Ins（复用环境时常见）
    res.step = 'check';
    await page.goto('https://www.instagram.com/', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(4500);
    const pre = await loggedIn(page, env);
    console.log(`  预检: ${pre.yes ? '已登录' : '未登录'} —— ${pre.why}`);
    if (pre.yes) {
      res.ok = true;
      res.step = 'already';
      res.note = `这个环境本来就登着 Ins，跳过登录（${pre.why}）`;
      console.log(`  ✅ ${res.note}`);
      res.shots.push(await kit.shot('already-logged-in'));
      return res;
    }

    // ② 打开登录页
    res.step = 'open-login';
    await page.goto('https://www.instagram.com/accounts/login/', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(4500);
    res.shots.push(await kit.shot('login-page'));

    /**
     * Ins 2026 的登录页不再是"一进来就是表单"：
     * 实测（2026-11-12 本机真实截图 INS01-ins-02-no-form.png）打开 /accounts/login/ 得到的是落地页
     *   「Get the full experience with the tablet app」+ 大按钮【Open Instagram】+ 小字「Log in or Sign up」
     * 必须先点那个 **Log in** 文本链接，真正的表单才会挂出来。
     * ⚠️ 大按钮「Open Instagram」是引导去装 App 的，点了会跳商店页，绝不能碰。
     */
    const hasPasswordBox = async () => {
      const s0 = await kit.state();
      return s0.inputs.some((i) => i.type === 'password');
    };

    if (!(await hasPasswordBox())) {
      console.log('  登录页没有表单（Ins 的平板/引导落地页）→ 点「Log in」把它叫出来');
      const clicked = await page.evaluate(() => {
        const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
        const inView = (el) => {
          const r = el.getBoundingClientRect();
          if (r.width < 6 || r.height < 6) return false;
          const cs = getComputedStyle(el);
          return cs.visibility !== 'hidden' && cs.display !== 'none';
        };
        // 危险词：这些是"去装 App / Go to App Store"，点了就跑到别的站点去了
        const bad = /open instagram|get the app|download|app store|google play|continue as/i;
        let best = null;
        for (const el of Array.from(document.querySelectorAll('a,button,[role="button"],span,div'))) {
          if (!inView(el)) continue;
          const t = norm(el.innerText);
          if (!t || t.length > 24) continue;
          if (bad.test(t)) continue;
          // 中文「登录 或 注册」：JS 的 \b 在非 ASCII 字符后不成立，老正则 `^(...|登录)\b`
          // 永远匹配不到它（INS05 落地页实测：按钮文字就是「登录 或 注册」）→ 这里不再用 \b 收尾
          if (!/^(log ?in|login|sign ?in|log ?in or sign ?up|登录|登入)/.test(t)) continue;
          if (Array.from(el.children).some((c) => norm(c.innerText) === t)) continue;
          const r = el.getBoundingClientRect();
          const area = r.width * r.height;
          if (!best || area < best.area) {
            best = { area, x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), t, el };
          }
        }
        // 直接在页面里点（pw 链的 mouse.click 走内核动作会卡 30s，evaluate 里 el.click() 是秒回）
        if (best) {
          best.el.click();
          return { t: best.t, x: best.x, y: best.y };
        }
        return null;
      }).catch(() => null);

      if (clicked) {
        console.log(`  🖱️ 点了「${clicked.t}」(${clicked.x},${clicked.y})`);
        await page.waitForTimeout(3500);
        res.shots.push(await kit.shot('after-click-login'));
      } else {
        console.log('  ⚠️ 落地页上没找到「Log in」文本，换一个入口 URL 再试');
        await page.goto('https://www.instagram.com/accounts/login/?source=auth_switcher', { waitUntil: 'domcontentloaded' });
        await page.waitForTimeout(4000);
        res.shots.push(await kit.shot('login-alt-url'));
      }
    }

    // ③ 填表
    res.step = 'fill';
    let st = await kit.state();
    // Ins 的输入框有稳定的 name 属性，优先用它（比 placeholder 可靠）
    const userBox = st.inputs.find((i) => i.name === 'username')
      || st.inputs.find((i) => i.type !== 'password' && /user|phone|email/i.test(`${i.name} ${i.ph} ${i.aria}`));
    const passBox = st.inputs.find((i) => i.type === 'password')
      || st.inputs.find((i) => i.name === 'password');
    if (!userBox || !passBox) {
      res.step = 'no-form';
      res.note = `找不到账号/密码框（页面按钮: ${st.buttons.slice(0, 8).map((b) => b.t).join(' / ') || '无'}；`
        + `URL: ${String(st.url || '').replace(/^https:\/\/[^/]+/, '')}）`;
      res.shots.push(await kit.shot('no-form'));
      throw new Error(res.note);
    }
    // 登录名：优先 username（Ins 认 username 也认 email，username 更稳）
    const okU = await kit.fill(userBox, acct.username);
    const okP = await kit.fill(passBox, acct.password);
    console.log(`  填表: 用户名${okU ? '✓' : '✗'} 密码${okP ? '✓' : '✗'}`);
    res.shots.push(await kit.shot('filled'));
    if (!okU || !okP) throw new Error('账号密码没填进去（可能被 Ins 的自动填充干扰）');

    // ④ 提交
    res.step = 'submit';
    await page.keyboard.press('Enter');
    await page.waitForTimeout(2000);
    if (!(await kit.click('log in'))) {
      // Enter 没提交成功就点按钮
      const st2 = await kit.state();
      const btn = st2.buttons.find((b) => /log in|登录/i.test(b.t));
      if (btn) await page.mouse.click(btn.x, btn.y);
    }
    await page.waitForTimeout(7000);
    res.shots.push(await kit.shot('after-submit'));

    // ⑤ 逐轮处理：弹窗 / 2FA / 验证 / 错误
    let totpTried = 0;
    for (let round = 1; round <= 14; round++) {
      st = await kit.state();
      const body = st.text;
      const url = st.url;
      console.log(`  第 ${round} 轮 | ${url.slice(0, 56)} | 输入框: ${st.inputs.map((i) => i.name || i.type).join(',') || '无'}`);

      // 已登录
      /**
       * 「将登录信息保存到 Instagram？」——老板 2026-12-02 实拍：这个弹窗必须点「保存」。
       * 以前脚本只认 Not now / 稍后（见下面那个 skip 分支），碰上这个弹窗要么一直挡着，
       * 要么点了「以后再说」= 登录信息没存，下次还得重新登。
       * 只在 onetap 页或文案明确是「保存登录信息」时才点，避免误点其它页面的「保存」。
       */
      const isOnetap = /onetap/i.test(url) || /保存.*登录信息|save your login|save login info/i.test(body);
      if (isOnetap) {
        const saveBtn = st.buttons.find((b) => /^(save|保存|保存登录信息|save info)$/i.test(String(b.t || '').trim()));
        if (saveBtn) {
          await page.mouse.click(saveBtn.x, saveBtn.y);
          console.log('  🖱️ 点了「保存」—— 登录信息存进这个环境');
          await page.waitForTimeout(2500);
          res.shots.push(await kit.shot('saved-login'));
          continue;
        }
      }

      if ((await loggedIn(page, env)).yes) break;

      /**
       * 2026-12-02 实测（INS06 真登录）：密码对了之后 Ins 会跳到
       * `/accounts/login/two_step_verification?encrypted_context=...`，
       * 但这个页面第一次打开经常是「出错了 出现问题，页面无法加载。 重新加载页面」——
       * 点一下就恢复正常（验证码输入框 + 「信任这台设备」都出来了）。
       * 不点它就一直卡在这一页，脚本会误判成"登录没完成"。
       */
      if (/页面无法加载|出现问题/.test(body)) {
        console.log('  2FA/验证页显示「页面无法加载」→ 点「重新加载页面」');
        const ok = await page.evaluate(() => {
          const b = Array.from(document.querySelectorAll('button,a,[role="button"]'))
            .find((x) => /重新加载|reload|再试|retry/i.test(x.innerText || ''));
          if (!b) return false;
          b.click();
          return true;
        }).catch(() => false);
        if (!ok) await page.reload().catch(() => null);
        await page.waitForTimeout(9000);
        continue;
      }

      // 密码错
      if (/password you entered is incorrect|incorrect password|sorry, your password was incorrect|密码错误/i.test(body)) {
        res.step = 'bad-password';
        res.shots.push(await kit.shot('bad-password'));
        throw new Error('密码被拒（Ins 说密码不对）—— 这个号先别重试，重试多了会锁');
      }
      // 尝试过多
      if (/try again later|we limit how often|请稍后再试|temporarily blocked/i.test(body)) {
        res.step = 'rate-limited';
        res.shots.push(await kit.shot('rate-limited'));
        throw new Error('Ins 限制太频繁（IP 或该号被限）—— 隔几小时再试，别继续撞');
      }
      // 人机验证 / 可疑活动 / 邮箱确认 → 需要人工，不猜
      if (/\/challenge/.test(url) || /suspect automated|confirm it'?s you|help us confirm|verify your account|we'?ve detected/i.test(body)) {
        res.step = 'need-human';
        res.need = 'human';
        res.shots.push(await kit.shot('need-human'));
        res.note = 'Ins 要求人工确认（人机验证/邮箱验证码/可疑活动）—— 窗口已经留着，处理完再跑一次这个号';
        console.log(`  ⚠️ ${res.note}`);
        console.log(`     页面: ${url}`);
        return res;
      }
      // 2FA
      if (/\/two_factor/.test(url) || /two-factor|authentication code|security code|enter the code|6-digit|验证码/i.test(body)) {
        res.step = 'totp';
        if (!acct.totpSecret) {
          res.need = 'totp-secret';
          res.shots.push(await kit.shot('need-2fa'));
          res.note = '这个号要求 2FA 验证码，但账号文件里没有 2FA 密钥';
          console.log(`  ⚠️ ${res.note}`);
          return res;
        }
        if (totpTried >= 2) throw new Error('2FA 验证码连续不对（试满 2 次即停手，别再撞把号锁了）');
        /**
         * 2026-12-02 踩的坑：原来重试用 `totp(secret, totpTried)` —— offset+1 算的是
         * **下一个 30 秒窗口**的码，而服务器只认当前窗口，所以第 2、3 次必然错，
         * 白送失败次数、还让 Ins 以为有人在暴力猜码。正确做法：等当前窗口过去，仍用 offset 0。
         */
        if (totpTried > 0) {
          const wait = totpLeft() + 1;
          console.log(`  ⏳ 等 ${wait} 秒进入下一个验证码窗口再试（不跳窗口）`);
          await page.waitForTimeout(wait * 1000);
        }
        // 余量不足 10 秒就先等新窗口：INS06 首次填码时只剩 4 秒，填完就过期，Ins 回「验证码无效」
        if (totpLeft() < 10) {
          const wait = totpLeft() + 1;
          console.log(`  ⏳ 验证码只剩 ${totpLeft()} 秒 → 等 ${wait} 秒到新窗口再填`);
          await page.waitForTimeout(wait * 1000);
        }
        const code = totp(acct.totpSecret, 0);
        console.log(`  2FA 验证码 ${code.slice(0, 2)}****（剩余 ${totpLeft()} 秒）`);
        // 「信任这台设备，今后跳过此步」：勾上以后这个 profile 再登就不用 2FA（INS06 实测有效）
        const trust = await page.evaluate(() => {
          const cb = Array.from(document.querySelectorAll('input[type="checkbox"]')).find((el) => {
            const r = el.getBoundingClientRect();
            return r.width > 4 && r.height > 4;
          });
          if (!cb) return null;
          if (!cb.checked) cb.click();
          return cb.checked;
        }).catch(() => null);
        if (trust !== null) console.log(`  信任这台设备: ${trust ? '已勾选 ✓' : '勾选失败'}`);
        const boxes = await page.evaluate(() => document.querySelectorAll('input[maxlength="1"]').length).catch(() => 0);
        const codeBox = st.inputs.find((i) => /code|verif/i.test(`${i.name} ${i.ph} ${i.aria}`)) || st.inputs.find((i) => i.type !== 'password');
        if (boxes >= 6) {
          // 6 个独立格子：点第一个，逐字打进去
          const first = st.inputs.find((i) => i.maxlength === '1');
          if (first) {
            await page.mouse.click(first.x, first.y);
            await page.waitForTimeout(200);
            for (const ch of code) {
              await page.keyboard.type(ch);
              await page.waitForTimeout(120);
            }
          } else {
            await page.keyboard.type(code);
          }
        } else if (codeBox) {
          /**
           * 2026-12-02 截图实证：键盘输入在这个框里会叠成 12 位（958619958619），
           * Ins 直接回 "Please check the security code and try again" —— 跟码本身对不对无关。
           * 根因是 camoufox 里 Control+a 不全选，Backspace 只删一位，再 type 就叠上去了。
           * 改用原生 setter 直接写值（React 受控组件的标准注入法），并打印填完的真实值自证。
           */
          const setNative = async (v) => {
            try {
              return String(await page.evaluate(`(() => {
                const el = document.elementFromPoint(${Math.round(codeBox.x)}, ${Math.round(codeBox.y)});
                if (!el || !('value' in el)) return '';
                const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
                setter.call(el, ${JSON.stringify(v)});
                el.dispatchEvent(new Event('input', { bubbles: true }));
                el.dispatchEvent(new Event('change', { bubbles: true }));
                return String(el.value);
              })()`) || '');
            } catch { return ''; }
          };
          let got = await setNative(code);
          if (got !== code) {
            // 兜底：原生注入没吃进去，再退回键盘输入
            await kit.fill(codeBox, code);
            got = await setNative(code);
          }
          console.log(`  填入 ${code} → 框里实际 "${got}"（${got.length} 位）${got === code ? ' ✓' : ' ✗ 长度不对'}`);
          if (got !== code) {
            throw new Error(`验证码没填进去（框里是 "${got}"，${got.length} 位）—— 停手等人工`);
          }
        } else {
          await page.keyboard.type(code);
        }
        totpTried += 1;
        await page.waitForTimeout(1200);
        const st2 = await kit.state();
        const btn = st2.buttons.find((b) => /^(confirm|next|continue|verify|submit|确认)/i.test(b.t));
        if (btn) await page.mouse.click(btn.x, btn.y);
        else await page.keyboard.press('Enter');
        await page.waitForTimeout(6000);
        res.shots.push(await kit.shot(`totp-${totpTried}`));
        continue;
      }
      /**
       * 「打开通知 / Turn on notifications」弹窗 → 必须点「打开」，不能点「以后再说」（老板 2026-12-02 要求）。
       * 点「以后再说」等于把互动通知关掉，之后有人点赞评论都收不到。
       * 放在下面那个「Not now」兜底之前，否则会被兜底先点掉。
       */
      if (/打开通知|turn on notifications?|开启通知|enable notifications?/i.test(body)) {
        const onBtn = st.buttons.find((b) => /^(打开|打开通知|turn on|开启|allow|允许)$/i.test(String(b.t || '').trim()));
        if (onBtn) {
          await page.mouse.click(onBtn.x, onBtn.y);
          console.log(`  🖱️ 点「${onBtn.t}」—— 开启通知`);
          await page.waitForTimeout(2500);
          res.shots.push(await kit.shot('notif-on'));
          continue;
        }
      }
      // 「保存登录信息」「开启通知」这类弹窗：一律 Not now / 稍后
      const skip = st.buttons.find((b) => /^(not now|not now\.|稍后|稍后再说|以后再说|later|skip|maybe later)$/i.test(String(b.t || '').trim()));
      if (skip) {
        await page.mouse.click(skip.x, skip.y);
        console.log(`  🖱️ 点掉了弹窗「${skip.t}」`);
        await page.waitForTimeout(2500);
        res.shots.push(await kit.shot('dismissed-dialog'));
        continue;
      }
      // 「继续」「下一步」这类引导
      const go = st.buttons.find((b) => /^(continue|next|ok|got it|继续|下一步|好)$/i.test(b.t));
      if (go) {
        await page.mouse.click(go.x, go.y);
        await page.waitForTimeout(2500);
        continue;
      }
      // 什么都没匹配上：再等一轮（Ins 有时提交后要 10+ 秒才跳）
      if (round <= 3) { await page.waitForTimeout(3000); continue; }
      break;
    }

    const fin = await loggedIn(page, env);
    if (fin.yes) {
      // 收尾：还停在「将登录信息保存到 Instagram？」就点「保存」，别让弹窗留着挡页面
      const tail = await kit.state().catch(() => null);
      if (tail && (/onetap/i.test(tail.url) || /保存.*登录信息|save your login/i.test(tail.text || ''))) {
        const sb = tail.buttons.find((b) => /^(save|保存|保存登录信息|save info)$/i.test(String(b.t || '').trim()));
        if (sb) {
          await page.mouse.click(sb.x, sb.y).catch(() => null);
          console.log('  🖱️ 收尾：点了「保存」');
          res.shots.push(await kit.shot('saved-login-final'));
          await page.waitForTimeout(2000);
        }
      }
      res.ok = true;
      res.step = 'done';
      res.note = fin.why;
      res.shots.push(await kit.shot('logged-in'));
      console.log('  ✅ 登录成功');
    } else {
      const st3 = await kit.state();
      res.step = 'stuck';
      res.note = `登录没完成（URL: ${st3.url.slice(0, 60)}；按钮: ${st3.buttons.slice(0, 8).map((b) => b.t).join(' / ') || '无'}）`;
      res.shots.push(await kit.shot('stuck'));
      console.log(`  ⚠️ ${res.note}`);
    }
    return res;
  } catch (e) {
    res.ok = false;
    res.note = res.note || String(e.message || e);
    console.log(`  ❌ ${res.note}`);
    try { res.shots.push(await kit.shot('error')); } catch { /* ignore */ }
    return res;
  } finally {
    if (!KEEP) {
      try { await closeFoxPage(env, API); } catch { /* ignore */ }
    } else {
      console.log(`  （--keep：${env} 窗口留着，自己看）`);
    }
  }
}

/* ───────────── 配置写回 ───────────── */

function writeConfigAndState(results) {
  if (NO_CONFIG) {
    console.log('\n（--no-config：不写配置）');
    return;
  }
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')); } catch { cfg = {}; }
  cfg.accounts = Array.isArray(cfg.accounts) ? cfg.accounts : [];

  let state = {};
  try { state = JSON.parse(fs.readFileSync(STATE_PATH, 'utf8')); } catch { state = {}; }

  let added = 0;
  let updated = 0;
  const conflicts = [];
  for (const r of results) {
    if (!r.account) continue;
    // ⚠️ 账号名必须用**环境名**（INS01/INS02…），不能只用序号 01/02。
    // 2026-11-12 踩过：第一版 name 用 `01`，而配置里 TikTok 也叫 `01`，
    // 于是 find(name) 命中了 TikTok 那条，把它的 platform 改成 instagram、环境换成 INS01
    // —— 3 个 TikTok 号被静默改坏（username/email 还是 TikTok 的，platform 却成了 instagram）。
    const name = String(r.env || r.name);
    const existing = cfg.accounts.find((a) => String(a.name) === name);

    // 同名但平台不同 → 绝不覆盖，报出来让人看一眼（这是数据安全闸门）
    if (existing) {
      const plat = String(existing.platform || 'tiktok').toLowerCase();
      if (plat !== 'instagram') {
        conflicts.push(`${name} 已存在且平台是 ${plat}（不是 instagram），跳过不覆盖`);
        continue;
      }
    }

    // 再按"环境名"兜底找一次：老配置里可能叫别的名字但环境是 INS01
    let acc = existing
      || cfg.accounts.find((a) => String(a.platform || '').toLowerCase() === 'instagram'
        && String(a.bitEnvId || a.browserEnv || '').toUpperCase() === String(r.env).toUpperCase());
    if (!acc) {
      acc = { name, platform: 'instagram' };
      cfg.accounts.push(acc);
      added += 1;
    } else {
      updated += 1;
      acc.platform = 'instagram';
      // 环境名撞车时也统一成 INSxx，避免"名字是 01、环境是 INS01"这种自相矛盾
      if (!/^INS/i.test(String(acc.name))) acc.name = name;
    }
    // 用户名只在空的时候才补（已有的不动，避免覆盖人工修正过的值）
    acc.username = acc.username || r.account;
    if (r.email) acc.email = acc.email && String(acc.email).includes('@') ? acc.email : r.email;
    acc.bitEnvId = r.env;
    acc.browserEnv = r.env;
    if (r.ok === true) acc.disabled = false;

    // env-accounts.json：环境 → 用户名/凭据（「账号」页读这个）
    state[r.env] = {
      ...(state[r.env] || {}),
      platform: 'instagram',
      username: r.account,
      ...(r.email ? { email: r.email } : {}),
      password: r.password || (state[r.env] || {}).password || '',
      ...(r.totpSecret ? { totpSecret: r.totpSecret } : {}),
      updatedAt: new Date().toISOString(),
    };
  }

  fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
  fs.writeFileSync(CONFIG_PATH, `${JSON.stringify(cfg, null, 2)}\n`, 'utf8');
  fs.mkdirSync(path.dirname(STATE_PATH), { recursive: true });
  fs.writeFileSync(STATE_PATH, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  console.log(`\n💾 配置已更新：新增 ${added} 个账号、更新 ${updated} 个（platform=instagram）`);
  if (conflicts.length) {
    console.log('⚠️ 这些账号名已存在且平台不是 instagram，**没有覆盖**：');
    for (const c of conflicts) console.log(`   · ${c}`);
  }
  console.log(`   ${CONFIG_PATH}`);
}

/* ───────────── 主流程 ───────────── */

async function main() {
  if (!fs.existsSync(FILE)) {
    console.error(`找不到账号文件: ${FILE}`);
    process.exit(1);
  }
  const text = fs.readFileSync(FILE, 'utf8');
  const { rows, skipped } = parseAccounts(text);
  console.log(`📄 ${path.basename(FILE)}：解析出 ${rows.length} 个账号${skipped.length ? `，跳过 ${skipped.length} 行` : ''}`);
  if (skipped.length) {
    for (const s of skipped.slice(0, 5)) console.log(`   ⏭️ 跳过: ${s}`);
  }
  if (!rows.length) {
    console.error('❌ 一个账号都没解析出来 —— 用 --dry-run 看看文件格式是不是和预期不一样');
    process.exit(1);
  }

  // 分配环境名 + 断档检查
  // ⚠️ 账号名直接用环境名（INS01…），不要用 01/02/03：
  // 配置里 TikTok 那批就叫 01–11，用序号会给数据安全埋雷（2026-11-12 真的踩了）。
  const plan = rows.map((acct, idx) => {
    const fallback = `${PREFIX}${String(idx + 1).padStart(2, '0')}`;
    const env = ENVS[idx] || fallback;
    return { ...acct, name: env, env };
  });
  const todo = ONLY ? plan.filter((p) => p.env === ONLY) : plan;
  if (ONLY && !todo.length) {
    console.error(`❌ --only ${ONLY}：没有这个环境（这批是 ${plan.map((p) => p.env).join(', ')}）`);
    process.exit(1);
  }

  console.log('\n计划：');
  for (const p of plan) {
    const flags = [
      p.email ? '邮箱✓' : '邮箱✗',
      p.totpSecret ? '2FA密钥✓' : '2FA密钥✗',
      p.cookie ? 'cookie✓' : '',
    ].filter(Boolean).join(' ');
    const mark = todo.includes(p) ? '▶' : ' ';
    console.log(`  ${mark} ${p.env}  @${p.username}  密码${'*'.repeat(Math.min(p.password.length, 12))}(${p.password.length}位)  ${flags}`);
  }

  if (DRY) {
    console.log('\n--dry-run：只解析，不建环境、不登录、不写配置。');
    const noTotp = plan.filter((p) => !p.totpSecret);
    if (noTotp.length) {
      console.log(`\n⚠️ 有 ${noTotp.length} 个号没有 2FA 密钥（${noTotp.map((p) => p.env).join(', ')}）：`);
      console.log('   如果这些号确实开了 2FA，登录会停在「要验证码」那一步，需要你补密钥或手动输入。');
    }
    return;
  }

  // --config-only：不碰浏览器，只按账号文件把配置写好（修配置 / 加号时用）
  if (CONFIG_ONLY) {
    console.log('\n--config-only：只写配置，不登录。');
    writeConfigAndState(plan.map((p) => ({
      env: p.env, name: p.name, account: p.username,
      email: p.email, password: p.password, totpSecret: p.totpSecret, ok: null,
    })));
    return;
  }

  // 环境：缺的就建
  const profiles = await listProfiles();
  const existing = new Set(profiles.map((p) => String(p.name || '').toUpperCase()));
  const results = [];
  for (const p of todo) {
    const rec = {
      env: p.env, name: p.name, account: p.username,
      email: p.email, password: p.password, totpSecret: p.totpSecret,
      ok: false, step: 'env', note: '', need: '', shots: [],
    };

    if (!existing.has(p.env)) {
      if (NO_CREATE) {
        rec.note = `环境 ${p.env} 不存在（--no-create 不允许自动建）`;
        console.log(`\n⚠️ ${rec.note}`);
        results.push(rec);
        continue;
      }
      try {
        console.log(`\n🧩 新建环境 ${p.env} ...`);
        const c = await createProfile(p.env);
        console.log(c.existed ? `  ℹ️ ${p.env} 已存在，直接用` : `  ✅ 建好 ${p.env}（代理端口 ${c.port}）`);
      } catch (e) {
        rec.note = `建环境失败: ${e.message}`;
        rec.step = 'create-env';
        console.log(`  ❌ ${rec.note}`);
        results.push(rec);
        continue;
      }
    } else {
      console.log(`\nℹ️ ${p.env} 已存在，直接登`);
    }

    // 2026-12-14：单个环境抛错不许拖死整批（同 tk-login-batch.mjs 2317 行那个坑：
    // 环境级故障——camoufox 启动失败、"Browser exited before it was ready"——属于本轮正常会遇到的情况，
    // 抛到顶层就等于后面的号全都不跑、汇总也不出）
    let r;
    try {
      r = await loginEnv(p.env, p);
    } catch (e) {
      const msg = String((e && e.message) || e).slice(0, 200);
      console.log(`  ❌ ${p.env} 登录过程中抛错：${msg}`);
      console.log(`  ↳ 已记为本号失败，继续后面的号`);
      r = { env: p.env, ok: false, step: 'error', note: msg };
    }
    results.push({ ...rec, ...r, name: p.name, email: p.email, password: p.password, totpSecret: p.totpSecret });

    // 号与号之间留点间隔，别像脚本刷
    if (GAP_SEC > 0 && todo.indexOf(p) < todo.length - 1) {
      console.log(`  ⏳ 等 ${GAP_SEC} 秒再登下一个（避免同 IP 密集登录被限）...`);
      await sleep(GAP_SEC * 1000);
    }
  }

  // 汇总
  const okList = results.filter((r) => r.ok);
  const needTotp = results.filter((r) => r.need === 'totp-secret');
  const needHuman = results.filter((r) => r.need === 'human');
  const failed = results.filter((r) => !r.ok && !r.need);

  console.log('\n════════ 结果 ════════');
  for (const r of results) {
    const icon = r.ok ? '✅' : r.need ? '⚠️' : '❌';
    console.log(`${icon} ${r.env}  @${r.account}  ${r.ok ? '已登录' : (r.note || r.step)}`);
  }
  console.log(`\n成功 ${okList.length}/${results.length}`
    + `${needTotp.length ? ` · 缺 2FA 密钥 ${needTotp.length}` : ''}`
    + `${needHuman.length ? ` · 需人工确认 ${needHuman.length}` : ''}`
    + `${failed.length ? ` · 失败 ${failed.length}` : ''}`);

  if (needTotp.length) {
    console.log('\n要解决「缺 2FA 密钥」：');
    console.log('  把每个号的 2FA 密钥（base32，或 otpauth:// 整串）补到账号文件第 3 段，格式：');
    console.log('    username----email----password----2FA密钥');
    console.log('  然后重跑这个脚本（已登录的会自动跳过）。');
  }
  if (needHuman.length) {
    console.log('\n要解决「需人工确认」：');
    console.log(`  加 --keep 重跑对应环境，在弹出来的浏览器窗口里手动过验证；过完再跑一次，脚本会识别"已登录"并跳过。`);
    console.log(`    node scripts\\ins-login-batch.mjs --file ${path.basename(FILE)} --keep --only ${needHuman.map((r) => r.env).join(' --only ')}`);
  }

  // 落盘结果
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const outFile = path.join(OUT_DIR, `result-${stamp()}.json`);
  fs.writeFileSync(outFile, JSON.stringify({
    at: new Date().toISOString(),
    file: path.basename(FILE),
    total: results.length,
    ok: okList.length,
    accounts: results.map((r) => ({
      env: r.env, name: r.name, account: r.account,
      ok: r.ok, step: r.step, note: r.note, need: r.need,
      shots: (r.shots || []).map((s) => path.basename(s)),
    })),
  }, null, 2), 'utf8');
  console.log(`\n📄 结果: ${outFile}`);
  console.log(`📸 截图: ${SHOT_DIR}`);

  writeConfigAndState(results);

  // 退出码：全成功 0；有"缺密钥/需人工" 3（可继续处理）；有真失败 1
  if (failed.length) process.exit(1);
  if (needTotp.length || needHuman.length) process.exit(3);
  process.exit(0);
}

// 只有直接运行时才跑 main（被单测 import 时不跑）
const isMain = process.argv[1] && process.argv[1].includes('ins-login-batch');
if (isMain) {
  main().catch((e) => {
    console.error('\n❌ 批量登录失败:', e && e.stack ? e.stack : e);
    process.exit(1);
  });
}
