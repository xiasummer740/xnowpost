#!/usr/bin/env node
/**
 * TikTok 批量登录（用户名 + 密码 + 本地 2FA）—— 方案 A「文件即命令」
 *
 *   node scripts/tk-login-batch.mjs --auto                 扫收件箱 import/accounts/*.txt
 *   node scripts/tk-login-batch.mjs --file <txt路径>       指定文件
 *   node scripts/tk-login-batch.mjs --auto --dry-run       只出计划，不开浏览器
 *   node scripts/tk-login-batch.mjs --from 3 --to 5        只跑其中几个
 *   node scripts/tk-login-batch.mjs --auto --force         已登录也重登（先退旧号）
 *
 * 其它开关：--gap 60（间隔秒）、--no-create（环境不够不新建）、--no-config（不改应用配置）
 *
 * 没有账号密码、只能用手机扫码登录的新号：
 *   node scripts/tk-login-batch.mjs --qr                 # 下一个空号环境（TK11…），打开二维码等你扫
 *   node scripts/tk-login-batch.mjs --qr --qr-count 3    # 连续加 3 个号（每个扫一次）
 *   node scripts/tk-login-batch.mjs --qr --only TK12     # 指定环境
 *   扫完自动读用户名 → 写 env-accounts.json / config → 备份 cookie → 关窗口
 *
 * 账号文件格式（每行一个；全角/半角竖线、制表符、逗号都认；自动跳过表头）：
 *   用户名｜密码｜邮箱｜邮箱密码｜2FA密钥｜地区
 *
 * 流程（2026-10-18 实测 9/9 成功）：
 *   /login → Use phone / email / username → Log in with email or username
 *   → 填用户名+密码 → Log in → /login/2sv/totp → 本地算 6 位码 → Next
 */
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { spawnSync } from 'child_process';
import { fileURLToPath } from 'url';
import { openFoxPage, closeFoxPage } from '../src/collector/foxpw.js';
import { listFoxProfiles, foxCreateProfile, foxExportCookies, foxHealth, foxRunning } from '../src/collector/foxprofile.js';
import { allocateAccountEnvs } from '../src/account-env.js';
import { applyUniformScreen } from '../src/collector/uniform-screen.js';
import { nextRelayPort, proxyUrl, portListening } from '../src/collector/proxy-ports.js';
// 2026-12-02：状态/配置文件改原子写 —— 以前直写，断电或崩溃截断后 readState 返回 {}，
// allocateAccountEnvs 会把所有号从 TK01 重排，等于覆盖原环境的凭据（账号事故）。
import { writeJsonAtomicSync } from '../src/fs-atomic.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

// ---------- 路径 ----------
const API = process.env.FOXPROFILE_API || 'http://127.0.0.1:8000/api/v1';
const FOX_DATA = process.env.FOXPROFILE_DATA || 'E:/software/FoxProfile/camoufox_data';
const INBOX = process.env.XNOWPOST_INBOX || path.join(ROOT, 'import', 'accounts');
const INBOX_DONE = path.join(INBOX, 'done');
const SHOTS = process.env.XNOWPOST_SHOTS || path.join(ROOT, 'output', 'login-shots');
const BACKUPS = process.env.XNOWPOST_BACKUPS || path.join(ROOT, 'backups', 'cookies');
const REPORTS = process.env.XNOWPOST_REPORTS || path.join(ROOT, 'output');
/**
 * 2026-12-02 修（True bug）：以前这两行硬编码 %APPDATA%\xnowpost。
 * 但软件的数据目录由 XNOWPOST_DATA_DIR 决定（生产是 E:\software\XNOWPost-data），
 * 于是脚本写进 APPDATA、软件读另一份 —— 登录成功了账号也不出现在账号库里。
 * 现在优先跟 XNOWPOST_DATA_DIR 走（和 src/paths.js 同一口径），
 * 手动在命令行跑（没设这个变量）时才回退到 %APPDATA%\xnowpost。
 */
const APP_DATA = process.env.XNOWPOST_DATA_DIR
  ? path.resolve(process.env.XNOWPOST_DATA_DIR)
  : (process.env.APPDATA ? path.join(process.env.APPDATA, 'xnowpost') : path.join(ROOT, 'runtime'));
const APP_CFG = path.join(APP_DATA, 'config', 'user.json');
const STATE_FILE = path.join(APP_DATA, 'data', 'env-accounts.json');

/**
 * 2026-12-02 新增两个运行期文件（都放数据目录，不进账号库）：
 *
 *  · run-cancel.flag —— 界面点「中止」时由主进程写。Windows 上 child.kill() 是 TerminateProcess，
 *    脚本收不到 SIGTERM、finally 不执行，浏览器窗口就留在桌面上、报告也不写。
 *    所以改成「主进程写文件 → 脚本轮询看到 → 自己关窗口收尾 → 主进程兜底才 kill」。
 *
 *  · login-failures.json —— 失败台账。TikTok 密码错会明写「还剩 N 次机会」，
 *    同一个号让机器连撞几轮就可能被锁，所以记「失败几次 + 最后一次什么时候」，
 *    超限就先跳过，隔一天再试。
 */
const CANCEL_FILE = path.join(APP_DATA, 'run-cancel.flag');
const FAIL_FILE = path.join(APP_DATA, 'data', 'login-failures.json');
const COOLDOWN_N = 3;
const COOLDOWN_MS = 24 * 3600 * 1000;

function cancelRequested() {
  try { return fs.existsSync(CANCEL_FILE); } catch { return false; }
}
function clearCancel() {
  try { if (fs.existsSync(CANCEL_FILE)) fs.unlinkSync(CANCEL_FILE); } catch { /* ignore */ }
}
function readFailures() {
  try { return JSON.parse(fs.readFileSync(FAIL_FILE, 'utf8')) || {}; } catch { return {}; }
}
function failKey(acct) {
  return `tiktok:${String(acct?.username || '').trim().toLowerCase()}`;
}
/** 返回 null 表示可以跑；返回字符串表示要跳过，字符串就是给用户看的原因。 */
function cooldownLeft(acct) {
  if (has('--no-cooldown')) return null;
  const rec = readFailures()[failKey(acct)];
  if (!rec || !rec.n) return null;
  const age = Date.now() - new Date(rec.at || 0).getTime();
  if (!Number.isFinite(age) || age < 0 || age > COOLDOWN_MS) return null; // 过期作废
  if (rec.n >= 999) return '这个号以前被判过封禁/停用 —— 加 --no-cooldown 才硬跑';
  if (rec.n >= COOLDOWN_N) {
    const h = Math.max(1, Math.round((COOLDOWN_MS - age) / 3600000));
    return `已连续失败 ${rec.n} 次，约 ${h} 小时后才重试（怕把号撞锁）—— 确认要试就加 --no-cooldown`;
  }
  return null;
}
/** 成功清零；封禁记满；其它失败 +1。 */
function recordFailure(acct, res) {
  const key = failKey(acct);
  if (!key || key === 'tiktok:') return;
  const all = readFailures();
  if (res?.ok) { delete all[key]; }
  else if (res?.step === 'cancelled') { return; } // 用户主动中止，不算失败次数
  else if (res?.step === 'banned') { all[key] = { n: 999, at: new Date().toISOString(), last: 'banned' }; }
  else {
    const prev = all[key];
    all[key] = { n: (prev?.n || 0) + 1, at: new Date().toISOString(), last: String(res?.step || '') };
  }
  try {
    fs.mkdirSync(path.dirname(FAIL_FILE), { recursive: true });
    writeJsonAtomicSync(FAIL_FILE, all, 2);
  } catch (_) { /* 台账写不进去不该影响登录本身 */ }
}

// ---------- 参数 ----------
const argv = process.argv.slice(2);
const has = (k) => argv.includes(k);
const val = (k, d = '') => {
  const i = argv.indexOf(k);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const AUTO = has('--auto');
const FILE = val('--file');
const DRY = has('--dry-run');
const FORCE = has('--force');
const GAP = Number(val('--gap', '60')) || 60;
const FROM = Number(val('--from', '1')) || 1;
const TO = Number(val('--to', '0')) || 0;
const ONLY = val('--only').toUpperCase();
const NO_CREATE = has('--no-create');
const NO_CONFIG = has('--no-config');
/** 遇到人机验证时，留多少秒给人工拖动（默认 5 分钟） */
const CAPTCHA_WAIT = Number(val('--captcha-wait', '300')) || 300;
/** 扫码登录模式：没有账号密码的号（手机 TikTok 扫二维码授权） */
const QR = has('--qr');
const QR_COUNT = Number(val('--qr-count', '1')) || 1;
const QR_TIMEOUT = Number(val('--qr-timeout', '600')) || 600;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nowStamp = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};
const today = () => new Date().toISOString().slice(0, 10);

// ---------- 账号解析（容错）----------
const HEADER_WORDS = /用户名|帐号|账号|密码|邮箱|密钥|username|password|email|secret|2fa/i;

function parseAccounts(text) {
  const rows = [];
  const skipped = [];
  const seen = new Set();
  /**
   * 2026-12-02 补（老板：「考虑所有用户可能的场景」）：
   * 原来要求 ≥5 列才收，而买号文件最常见的就是「用户名｜密码」两列 —— 整行被静默丢掉，
   * 用户以为程序根本没读到文件。现在只要 ≥2 列、前两段非空就收，缺的列留空。
   * 跳过原因也记下来（以前只报总数，表头也算「无效行」，用户没法自查哪个号没进计划）。
   */
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.replace(/^\uFEFF/, '').trim();
    if (!line || line.startsWith('#')) continue;
    // 分隔符按「切出来列数最多」的那个算：全角/半角竖线、制表符、半角/全角逗号、两个以上空格
    let parts = [];
    for (const sep of [/[｜|]/, /\t+/, /\s*[,，]\s*/, /\s{2,}/]) {
      const p = line.split(sep).map((s) => s.trim());
      if (p.length > parts.length) parts = p;
    }
    if (parts.length < 2) {
      skipped.push({ line: line.slice(0, 60), why: '认不出账号密码（少于 2 列）' });
      continue;
    }
    // 表头
    if (/^(用户名|账号|帐号|username|account|邮箱|email)$/i.test(parts[0])) {
      skipped.push({ line: line.slice(0, 60), why: '表头行' });
      continue;
    }
    const [username, password, email = '', emailPassword = '', totpSecret = '', region = ''] = parts;
    if (!username || !password) {
      skipped.push({ line: line.slice(0, 60), why: !username ? '账号为空' : '密码为空' });
      continue;
    }
    const key = `${username}\u0000${email}`.toLowerCase();
    if (seen.has(key)) {
      skipped.push({ line: line.slice(0, 60), why: '重复账号（上面已经有一行一样的）' });
      continue;
    }
    seen.add(key);
    rows.push({
      username,
      password,
      email: String(email || ''),
      emailPassword: String(emailPassword || ''),
      totpSecret: String(totpSecret || ''),
      region: String(region || ''),
    });
  }
  return { rows, skipped };
}

/** 从 otpauth:// 里抽 secret，或清洗 base32 */
function normalizeSecret(secret) {
  const s = String(secret || '').trim();
  if (!s) return '';
  const m = s.match(/secret=([A-Za-z2-7]+)/i);
  const raw = m ? m[1] : s;
  return raw.toUpperCase().replace(/[^A-Z2-7]/g, '');
}

// ---------- TOTP ----------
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

function totp(secret, offsetSteps = 0) {
  const key = base32Decode(normalizeSecret(secret));
  if (!key.length) return '';
  const counter = Math.floor(Date.now() / 1000 / 30) + offsetSteps;
  const buf = Buffer.alloc(8);
  buf.writeUInt32BE(Math.floor(counter / 2 ** 32), 0);
  buf.writeUInt32BE(counter % 2 ** 32, 4);
  const h = crypto.createHmac('sha1', key).update(buf).digest();
  const o = h[h.length - 1] & 0x0f;
  const n = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 1e6).padStart(6, '0');
}
const totpLeft = () => 30 - (Math.floor(Date.now() / 1000) % 30);

// ---------- 登录态检测 ----------
/**
 * 通过 FoxProfile 导出的 cookie 判断是否已登录。
 * 不用读 cookies.sqlite：打包后的应用跑在 Electron 的 Node 上，
 * `node:sqlite` 在 Node 22 需要实验性开关，不可靠；接口方式到处都能跑。
 * 环境正在运行时导出会 409，视为「运行中」——那种情况也不该重登。
 */
async function isLoggedIn(env) {
  try {
    const text = await foxExportCookies(env, API, 'json');
    const arr = JSON.parse(text);
    if (!Array.isArray(arr)) return { loggedIn: false, count: 0 };
    const names = new Set(arr.map((c) => String(c.name || '').toLowerCase()));
    const hit = ['sessionid', 'sessionid_ss', 'sid_tt', 'sid_guard'].filter((n) => names.has(n));
    return { loggedIn: hit.length > 0, count: arr.length, hit };
  } catch (e) {
    const msg = String(e.message || e);
    if (/409|busy|running/i.test(msg)) return { loggedIn: true, count: 0, running: true };
    return { loggedIn: false, count: 0, error: msg };
  }
}

// ---------- 页面小工具 ----------
function makeKit(page, env) {
  let seq = 0;
  fs.mkdirSync(SHOTS, { recursive: true });
  const shot = async (name) => {
    try {
      seq += 1;
      const f = path.join(SHOTS, `${env}-${String(seq).padStart(2, '0')}-${name}.png`);
      fs.writeFileSync(f, await page.screenshot());
      return path.relative(ROOT, f).replace(/\\/g, '/');
    } catch (_) { return ''; }
  };

  const items = () => page.evaluate(() => {
    const out = [];
    for (const el of document.querySelectorAll('div,button,a,span')) {
      const t = (el.innerText || '').trim();
      if (!t || t.length > 40) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 20 || r.height < 10) continue;
      if (Array.from(el.children).some((c) => (c.innerText || '').trim() === t)) continue;
      out.push({ t, tag: el.tagName, x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) });
    }
    const inputs = Array.from(document.querySelectorAll('input'))
      .map((e) => {
        const r = e.getBoundingClientRect();
        return {
          type: e.type, ph: e.placeholder || '',
          x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2),
          w: Math.round(r.width), h: Math.round(r.height),
          val: e.type === 'password' ? (e.value ? '***' : '') : e.value,
        };
      })
      .filter((i) => i.w >= 60 && i.h >= 20 && i.y >= 40);
    return { url: location.href, text: (document.body.innerText || '').slice(0, 900), items: out, inputs };
  });

  const click = async (text, { pick = 'first' } = {}) => {
    const st = await items();
    const hits = st.items.filter((i) => i.t === text);
    if (!hits.length) throw new Error(`找不到「${text}」`);
    /**
     * 2026-12-02 加 `bottom`：TikTok 登录页的标题和提交按钮文字都是「Log in」，
     * 靠 first/last 撞运气 —— 按 y 取最下面那个才是真正的按钮。
     */
    const p = pick === 'bottom'
      ? hits.slice().sort((a, b) => b.y - a.y)[0]
      : pick === 'last' ? hits[hits.length - 1] : hits[0];
    await page.mouse.click(p.x, p.y);
    await page.waitForTimeout(1800);
    return p;
  };

  /**
   * 2026-12-02 补（真机踩到）：账号框「填了但读回是空」—— 复用刚登录失败过的环境时，
   * 页面可能还挂着上次的错误红框、或者 React 复用 DOM 多出一个同位置的空框，
   * 原来只比一次、只取第一个同 y 的框，判定 ✗ 就直接放弃这个号。
   * 现在：同位置 ±24px 的框全比一遍，没填上就重试一次（点进去 → 清空 → 重打）。
   */
  const fill = async (input, value) => {
    const label = input.type === 'password' ? '密码' : '账号';
    for (let attempt = 1; attempt <= 2; attempt++) {
      await page.mouse.click(input.x, input.y);
      await page.waitForTimeout(200);
      /**
       * 2026-12-02 修（真机踩到）：原来用 Control+A + Backspace 清空输入框 ——
       * 在 TikTok 那个受控输入框上不生效：真机日志读到「user01user01」，
       * 说明旧值没清掉、新值直接追加在后面，于是第一次填判定失败、重试又追加一遍，
       * 最后报「账号密码没填进去」，号白跑一趟。
       * 改成：读当前框里的值 → End → 逐字符退格（对 React 受控组件最可靠）。
       */
      const cur = await page.evaluate(({ x, y, type }) => {
        const els = [...document.querySelectorAll('input')];
        const el = els.find((i) => {
          const r = i.getBoundingClientRect();
          return i.type === type && Math.abs(r.y + r.height / 2 - y) < 24;
        });
        return el ? String(el.value || '') : '';
      }, { x: input.x, y: input.y, type: input.type }).catch(() => '');
      const len = String(cur || '').length;
      if (len) {
        await page.keyboard.press('End').catch(() => {});
        for (let k = 0; k < len + 2; k++) await page.keyboard.press('Backspace');
        await page.waitForTimeout(150);
      }
      await page.keyboard.type(value, { delay: 35 });
      await page.waitForTimeout(300);
      const st = await items();
      const near = st.inputs.filter((i) => i.type === input.type && Math.abs(i.y - input.y) < 24);
      const vals = near.map((i) => i.val ?? '');
      if (vals.includes(value) || (input.type === 'password' && vals.includes('***'))) return true;
      if (attempt === 1) {
        console.log(`  ↻ ${label}框没填上（读到 ${vals.filter(Boolean).join('/') || '空'}），重试一次`);
        await page.waitForTimeout(700);
      }
    }
    return false;
  };

  return { shot, items, click, fill };
}

/**
 * 把人机验证的浏览器窗口顶到最前（用户要手动拖，得先看得到）。
 * 用 Win32 ShowWindow + SetForegroundWindow，windowsHide 必须带上，别弹黑框。
 */
/**
 * 新建环境后统一窗口尺寸 —— 必须紧跟在「建完」之后、开浏览器之前：
 * Camoufox 的窗口大小是启动时从指纹里读的，晚一步就白改。
 * （用户 2026-10-24 反馈：扫码加号开出来的窗口比别的号大一圈。）
 */
function unifyScreen(env) {
  try {
    const r = applyUniformScreen(env);
    if (r.ok) console.log('  🖥️ ' + env + ' 窗口尺寸已统一：' + r.before + ' → ' + r.after);
    else console.log('  ⚠️ ' + env + ' 窗口尺寸没改成：' + (r.note || '未知'));
  } catch (e) {
    console.log('  ⚠️ ' + env + ' 窗口尺寸没改成：' + e.message);
  }
}

/**
 * 给新环境分一条**自己的**本地代理端口（1080–1089 是老环境的，新号从 1090 起顺序递增）。
 * 不能再照抄模板环境的代理：那样 TK11 和 TK01 挤同一个 127.0.0.1:1080，
 * 一条中继出问题另一条跟着挂（用户 2026-10-24：「肯定不能共用一个端口呀，按顺序递增嘛」）。
 *
 * ⚠️ 2026-10-28 起端口由**内置内核 xray** 一次开满 1080–1109（src/proxy/engine.js），
 *    这里只需要算号、不需要再补 relay 配置 —— 老的 proxy_relay.py 链路对小白不存在。
 *    只有本机还留着老 relay（开发机兜底）时才补配置，见下面的 ensureRelayPort 分支。
 */
const allocatedProxies = [];
async function allocateProxy() {
  const fake = allocatedProxies.map((p) => ({ proxy: p }));
  const port = nextRelayPort(fake);
  // 端口归内置内核管（一次开满 1080–1109）。这里只做体检：
  // 不通就说明"没配节点/内核没起来"，那要在「配置 → 网络节点」解决，不是在这儿补 relay。
  const up = await portListening(port).catch(() => false);
  if (!up) {
    console.log(
      `  ⚠️ 本地端口 ${port} 没在监听 —— 检查「配置 → 网络节点」是否配了节点、内核是否在跑`,
    );
  }
  allocatedProxies.push(proxyUrl(port));
  return proxyUrl(port);
}

function bringBrowserToFront() {
  const ps = [
    'Add-Type @"',
    'using System;',
    'using System.Runtime.InteropServices;',
    'public class W {',
    '  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);',
    '  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int n);',
    '}',
    '"@',
    '$p = Get-Process camoufox -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1;',
    'if ($p) { [W]::ShowWindow($p.MainWindowHandle, 9) | Out-Null; [W]::SetForegroundWindow($p.MainWindowHandle) | Out-Null; "ok" } else { "none" }',
  ].join('\n');
  try {
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      windowsHide: true,
      timeout: 20000,
      encoding: 'utf8',
    });
    return (r.stdout || '').trim() === 'ok';
  } catch (_) {
    return false;
  }
}

/**
 * 人机验证检测：文字 + DOM 双保险（有的验证框在 iframe 里，主文档读不到文字）
 */
async function detectCaptcha(page) {
  try {
    return await page.evaluate(() => {
      const t = (document.body.innerText || '').toLowerCase();
      const byText = /slide to verify|slide the puzzle|rotate|press and hold|verify you are human|human verification|滑动|拖动|旋转|请完成(安全)?验证|安全验证/.test(t);
      const byDom = !!document.querySelector(
        'iframe[src*="captcha"], iframe[src*="verify"], [id*="captcha"], [class*="captcha"], [id*="verify-container"], [class*="secsdk"]',
      );
      return byText || byDom;
    });
  } catch (_) {
    return false;
  }
}

/**
 * 人机验证 → 交给人手动拖。窗口保持打开，脚本在旁边等。
 * 返回 true 表示验证框已消失（不一定通过，回主循环再判断）。
 */
async function waitManualCaptcha(page, kit, env, maxSeconds) {
  const focused = bringBrowserToFront();
  console.log('');
  console.log('  ╔══════════════════════════════════════════════════════╗');
  console.log(`  ║  ⚠️  ${env} 出现人机验证，需要你手动拖一下（就一下）   ║`);
  console.log('  ╚══════════════════════════════════════════════════════╝');
  console.log(`     窗口${focused ? '已顶到最前' : '已打开（如果没看到请点任务栏的 Camoufox）'}，把滑块/拼图拖完即可。`);
  console.log(`     我在这儿等，最多 ${Math.round(maxSeconds / 60)} 分钟，拖完我会自动接着登录。`);
  console.log('     （不想等就关掉那个浏览器窗口，脚本会跳过这个号继续下一个）');
  console.log('');

  const started = Date.now();
  let lastHint = 0;
  try {
    while (Date.now() - started < maxSeconds * 1000) {
      await sleep(2000);
      if (cancelRequested()) throw new Error('收到中止请求（界面点了中止）');
      const gone = !(await detectCaptcha(page));
      if (gone) {
        const waited = Math.round((Date.now() - started) / 1000);
        console.log(`  ✅ 验证框已消失（你用了 ${waited} 秒），继续登录流程`);
        return true;
      }
      const waited = Math.round((Date.now() - started) / 1000);
      if (waited - lastHint >= 30) {
        lastHint = waited;
        console.log(`     …还在等人工验证（已等 ${waited} 秒 / 最多 ${maxSeconds} 秒）`);
      }
    }
  } catch (e) {
    console.log(`  ⚠️ 等待期间窗口没了（${e.message}），跳过这个号`);
    return false;
  }
  return false;
}

// ---------- 单环境登录 ----------
/**
 * 2026-12-02 新增：等人工做完「某一步验证」（填邮箱验证码 / 短信码 / 手机验证器 6 位码 / 过可疑活动页面）。
 *
 * 和 waitManualCaptcha 的区别：那个只等「滑块/拼图框消失」，判据写死；这个的判据由调用方给
 * （still(st) 返回 true 表示「还卡在这一步」），因为每种验证页的完成标志不一样。
 * 完成判据统一取「URL 离开 /login 或 /verify 一类的验证页」—— 人工做完 TikTok 必然跳走。
 */
async function waitHumanStep(page, kit, env, maxSeconds, what, still) {
  console.log('');
  console.log(`  ⏸️ 需要你手动做一步：${what}`);
  console.log('     浏览器窗口已打开（如果没看到请点任务栏的 Camoufox），做完我自动接着走。');
  console.log(`     最多等 ${Math.round(maxSeconds / 60)} 分钟；不想等就关掉窗口，我会跳过这个号。`);
  console.log('');
  const started = Date.now();
  let lastHint = 0;
  try {
    while (Date.now() - started < maxSeconds * 1000) {
      await sleep(3000);
      // 2026-12-02：人工这步可能等 5 分钟，期间点了中止要立刻停，不能傻等到超时
      if (cancelRequested()) throw new Error('收到中止请求（界面点了中止）');
      const st = await kit.items();
      if (!still(st)) {
        const waited = Math.round((Date.now() - started) / 1000);
        console.log(`  ✅ 这步完成了（你用了 ${waited} 秒），继续`);
        return true;
      }
      const waited = Math.round((Date.now() - started) / 1000);
      if (waited - lastHint >= 30) {
        lastHint = waited;
        console.log(`     …还在等（已等 ${waited} 秒 / 最多 ${maxSeconds} 秒）`);
      }
    }
  } catch (e) {
    // 中止优先：用户点了中止，别把它解释成「窗口被关掉了」
    if (cancelRequested()) throw new Error('收到中止请求（界面点了中止）');
    console.log(`  ⚠️ 等待期间窗口没了（${e.message}），跳过这个号`);
    return false;
  }
  return false;
}

/** 还停在验证页（登录 / 验证码 / 可疑活动）—— 给 waitHumanStep 当「没做完」的判据 */
const stillOnVerifyPage = (st) => /\/login|\/verify|\/challenge|\/passport/i.test(String(st.url || ''));

async function loginEnv(env, acct) {
  const res = {
    env, username: acct.username, ok: false, step: 'launch',
    startedAt: new Date().toISOString(), shots: [], note: '',
  };
  // 2026-12-02：留住原始账号行，失败时用来生成「重试文件」（只给程序用，不写进报告）
  res._acct = acct;
  const t0 = Date.now();
  console.log(`\n──── ${env} ← ${acct.username} ────`);

  const { page } = await openFoxPage(env, API);
  const kit = makeKit(page, env);

  try {
    await page.setDialogPolicy('pre');

    // 1) 登录页（若还登着旧号，先退出）
    res.step = 'open-login';
    await page.goto('https://www.tiktok.com/login', { waitUntil: 'commit' });
    await page.waitForTimeout(6000);
    let st = await kit.items();
    const hasEntry = () => st.items.some((i) => /Use phone \/ email \/ username|Log in with email or username|Username or email/.test(i.t));
    if (!hasEntry()) {
      console.log('  页面不是登录页（可能登着旧号）→ 先退出');
      await page.goto('https://www.tiktok.com/logout', { waitUntil: 'commit' }).catch(() => {});
      await page.waitForTimeout(5000);
      await page.goto('https://www.tiktok.com/login', { waitUntil: 'commit' }).catch(() => {});
      await page.waitForTimeout(6000);
      st = await kit.items();
    }
    res.shots.push(await kit.shot('login-page'));

    // 2) 选择「用户名 / 邮箱」登录方式
    res.step = 'pick-method';
    if (st.items.some((i) => i.t === 'Use phone / email / username')) {
      await kit.click('Use phone / email / username');
      await page.waitForTimeout(2000);
      st = await kit.items();
    }
    if (st.items.some((i) => i.t === 'Log in with email or username')) {
      await kit.click('Log in with email or username');
    } else if (st.items.some((i) => i.t === 'Username or email')) {
      await kit.click('Username or email');
    }
    await page.waitForTimeout(2000);
    st = await kit.items();

    // 兜底：有的环境默认是「手机+验证码」，要点 Log in with password 才有密码框
    for (const label of ['Log in with email or username', 'Username or email', 'Log in with password', 'Use password']) {
      if (st.inputs.some((i) => i.type === 'password')) break;
      if (!st.items.some((i) => i.t === label)) continue;
      console.log(`  兜底：再点「${label}」`);
      await kit.click(label);
      await page.waitForTimeout(2000);
      st = await kit.items();
    }

    // 3) 填表
    res.step = 'fill';
    const userBox = st.inputs.find((i) => i.type !== 'password' && /username|email/i.test(i.ph)) ||
      st.inputs.find((i) => i.type !== 'password');
    const passBox = st.inputs.find((i) => i.type === 'password');
    if (!userBox || !passBox) throw new Error(`找不到账号密码框（页面：${st.items.map((i) => i.t.replace(/\n/g, ' ')).slice(0, 8).join(' | ')}）`);
    const okU = await kit.fill(userBox, acct.username);
    const okP = await kit.fill(passBox, acct.password);
    console.log(`  填表: 用户名${okU ? '✓' : '✗'} 密码${okP ? '✓' : '✗'}`);
    res.shots.push(await kit.shot('filled'));
    if (!okU || !okP) throw new Error('账号密码没填进去');

    // 4) 提交
    res.step = 'submit';
    st = await kit.items();
    /**
     * 2026-12-02 修（真机踩到两次）：
     *  ① 提交前再确认表单里真有值 —— 填完表之后如果发生过页面 reload（通道恢复逻辑会 reload），
     *     输入框会被清空，这时点提交等于空提交，页面一动不动，最后报「停在 submit」。
     *  ② 点一次没反应就再点一次，并且按 y 取最下面的候选（标题也叫「Log in」，last 不一定对）。
     */
    const formEmpty = () => {
      const u = st.inputs.find((i) => i.type !== 'password');
      const p = st.inputs.find((i) => i.type === 'password');
      return !u || !u.val || !p || !p.val;
    };
    if (formEmpty()) {
      console.log('  ↻ 提交前发现表单是空的（中途刷新过），重新填一次');
      const userBox2 = st.inputs.find((i) => i.type !== 'password' && /username|email/i.test(i.ph)) ||
        st.inputs.find((i) => i.type !== 'password');
      const passBox2 = st.inputs.find((i) => i.type === 'password');
      if (!userBox2 || !passBox2) throw new Error('提交前找不到账号密码框（页面可能被重定向了）');
      await kit.fill(userBox2, acct.username);
      await kit.fill(passBox2, acct.password);
      st = await kit.items();
    }
    const submitLabel = st.items.some((i) => i.t === 'Log in') ? 'Log in'
      : (st.items.some((i) => i.t === 'Continue') ? 'Continue' : '');
    if (!submitLabel) throw new Error('找不到提交按钮（Log in / Continue）');
    for (let attempt = 1; attempt <= 2; attempt++) {
      const before = `${st.url}|${st.inputs.map((i) => i.type).join(',')}`;
      await kit.click(submitLabel, { pick: 'bottom' }).catch((e) => console.log(`  ⚠️ 点「${submitLabel}」失败：${e.message}`));
      await page.waitForTimeout(attempt === 1 ? 8000 : 5000);
      st = await kit.items();
      const after = `${st.url}|${st.inputs.map((i) => i.type).join(',')}`;
      res.shots.push(await kit.shot(`after-submit-${attempt}`));
      if (after !== before) break;
      if (attempt === 1) console.log(`  ↻ 提交后页面没变化，再点一次「${submitLabel}」`);
    }

    // 5) 2FA / 结果
    let totpTried = 0;
    let lastSig = '';
    let sameRounds = 0;
    for (let round = 1; round <= 6; round++) {
      if (cancelRequested()) throw new Error('收到中止请求（界面点了中止）');
      st = await kit.items();
      const body = st.text;
      console.log(`  第 ${round} 轮 | ${st.url.slice(0, 52)} | 输入: ${st.inputs.map((i) => i.ph || i.type).join(',') || '无'}`);
      // 2026-12-02：把页面文字也打出来（截 120 字）。TikTok 的报错文案只出现在页面上，
      // 不打出来就只能靠猜 —— 第一次真机跑就是因此把「密码错」误当成「卡在 submit」。
      console.log(`       页面: ${body.replace(/\s+/g, ' ').slice(0, 120)}`);
      /**
       * 2026-12-02 新增：连续两轮页面（URL + 输入框）完全没变化 → 提交根本没生效，
       * 别再空转剩下 4 轮（每轮 9 秒）。把页面文字带进错误里，用户一眼能看出是密码错/风控/按钮没点中。
       */
      const sig = `${st.url}|${st.inputs.map((i) => `${i.ph}:${i.type}`).join(',')}`;
      if (sig === lastSig) {
        sameRounds += 1;
        if (sameRounds >= 2) {
          throw new Error(`提交后页面 ${sameRounds + 1} 轮没变化，停在登录表单：${body.replace(/\s+/g, ' ').slice(0, 150)}`);
        }
      } else {
        lastSig = sig;
        sameRounds = 0;
      }

      if (/maximum number of attempts|too many attempts/i.test(body)) {
        res.step = 'rate-limited';
        throw new Error('TikTok 提示尝试次数过多（IP 或该号被限，隔几小时再试）');
      }
      /**
       * 2026-12-02 补：封号/停用单独识别。
       * 以前这类页面一路跑到 6 轮结束，统一报「未登录成功」，用户会以为流程卡住、
       * 反复重试同一个已经死掉的号。
       */
      if (/account (has been )?(suspended|banned|deactivated|disabled)|your account was (banned|suspended)|账号已?被封|账号已停用/i.test(body)) {
        res.step = 'banned';
        throw new Error('这个号已被封禁/停用（不是密码问题，别再重试）');
      }
      if (await detectCaptcha(page)) {
        res.step = 'captcha-manual';
        res.captcha = true;
        res.shots.push(await kit.shot('captcha'));
        const solved = await waitManualCaptcha(page, kit, env, CAPTCHA_WAIT);
        if (!solved) throw new Error(`人机验证超过 ${CAPTCHA_WAIT} 秒未完成`);
        res.shots.push(await kit.shot('captcha-solved'));
        // 验证通过后如果还停在登录表单，帮它再点一次提交
        st = await kit.items();
        if (/\/login/.test(st.url) && st.items.some((i) => i.t === 'Log in')) {
          console.log('  验证后表单还在，再点一次 Log in');
          await kit.click('Log in', { pick: 'last' }).catch(() => {});
          await page.waitForTimeout(7000);
        }
        continue;
      }
      /**
       * 2026-12-02 真机踩出来的（两次）：
       *  ① TikTok 密码错有一种文案是 "Username or password doesn't match our records. Try again."
       *  ② 被风控盯上后换成 "Incorrect account or password. 3 attempts remaining." ——
       *     **这里写着还剩几次机会**，必须当场停手，再试就是在送号。
       * 原来只认 incorrect password / wrong password，一个都不命中，白转 6 轮后报「停在 submit」。
       */
      if (/doesn'?t match our records|does not match our records|incorrect (username or )?password|incorrect account or password|password is incorrect|wrong password|invalid password|attempts remaining|密码错误|账号或密码错误/i.test(body)) {
        res.step = 'bad-password';
        const left = (body.match(/(\d+)\s*attempts? remaining/i) || [])[1];
        throw new Error(left
          ? `密码被拒（TikTok：还剩 ${left} 次机会）—— 已停手，别再试，先确认密码对不对`
          : '密码被拒（TikTok：Incorrect account or password）—— 已停手，别再试');
      }

      const boxes = await page.evaluate(() => document.querySelectorAll('input[maxlength="1"]').length);

      /**
       * 2026-12-02 补（老板：「考虑所有用户可能的场景」）：
       * 先把「不是 2FA」的验证页挑出来。以前一条正则把 verification code / Enter the code / 验证码
       * 全当 2FA，结果 —— 要收邮箱码、要收短信码、可疑活动 challenge 的页面，都被塞 TOTP 码连试 3 次，
       * 最后报「2FA 验证码连续错误」。用户以为是 2FA 密钥错了，实际是走错分支、还白烧了尝试次数。
       */
      const bodyL = body;
      const needEmail = /check your (email|inbox)|verify your email|email (verification|code)|code (was )?sent to (your )?(email|inbox)|we sent.*(code|email)|确认邮箱|邮箱验证/i.test(bodyL);
      const needPhone = /check your phone|code (was )?sent to your (phone|mobile)|text message|sms code|短信|手机验证/i.test(bodyL);
      const challenged = /verify your identity|unusual activity|suspicious|we noticed something|couldn't (log|sign) you in|account activity|安全验证|账号异常/i.test(bodyL);
      const is2fa = /2sv\/totp|authenticator app|two-step verification|from your authenticator|2 Factor|2-step verification/i.test(bodyL) ||
        /2sv\/totp/.test(st.url);

      if ((needEmail || needPhone || challenged) && !is2fa) {
        const what = needEmail ? '收邮箱验证码填进去' : needPhone ? '收手机短信验证码填进去' : '过一下「可疑活动/身份验证」页面';
        res.step = needEmail ? 'need-email-code' : needPhone ? 'need-phone-code' : 'challenge';
        res.needHuman = true;
        res.shots.push(await kit.shot(res.step));
        bringBrowserToFront();
        const done = await waitHumanStep(page, kit, env, CAPTCHA_WAIT, what, stillOnVerifyPage);
        if (!done) throw new Error(`${what} —— ${CAPTCHA_WAIT} 秒内没等到完成（窗口已留给你，补完可以 --only ${env} 单独重跑）`);
        await page.waitForTimeout(2000);
        st = await kit.items();
        continue;
      }

      if (is2fa || (boxes >= 6 && !needEmail && !needPhone && !challenged)) {
        res.step = 'totp';
        /**
         * 没密钥：以前直接抛错，紧接着 finally 里 closeFoxPage 把窗口关掉，用户连手动填的机会都没有。
         * 现在窗口留着，等用户用手机上的验证器 App 自己填（最多 CAPTCHA_WAIT 秒）。
         */
        if (!acct.totpSecret) {
          res.needHuman = true;
          res.shots.push(await kit.shot('need-2fa-secret'));
          bringBrowserToFront();
          const done = await waitHumanStep(page, kit, env, CAPTCHA_WAIT, '用手机验证器 App 填这 6 位码', stillOnVerifyPage);
          if (!done) {
            res.step = 'need-2fa-secret';
            throw new Error('这个号要 2FA 码，但账号文件里没密钥，人工也没在时限内补上');
          }
          st = await kit.items();
          continue;
        }
        if (totpTried >= 3) throw new Error('2FA 验证码连续错误（试满 3 次即停手，别再撞把号锁了）');
        /**
         * 2026-12-02 修（照 ins-login-batch.mjs:687-702 的写法）：
         * 原来重试用 `totp(secret, totpTried)` —— offset+1 算的是**下一个 30 秒窗口**的码，
         * 而服务器只认当前窗口，所以第 2、3 次必然错，白烧尝试次数。正确做法：等窗口过去，仍用 offset 0。
         */
        if (totpTried > 0) {
          const wait = totpLeft() + 1;
          console.log(`  ⏳ 等 ${wait} 秒进入下一个验证码窗口再试（不跳窗口）`);
          await page.waitForTimeout(wait * 1000);
        }
        // 余量不足 10 秒就先等新窗口：填完就过期会被判「验证码无效」
        if (totpLeft() < 10) {
          const wait = totpLeft() + 1;
          console.log(`  ⏳ 验证码只剩 ${totpLeft()} 秒 → 等 ${wait} 秒到新窗口再填`);
          await page.waitForTimeout(wait * 1000);
        }
        const code = totp(acct.totpSecret, 0);
        if (!code) throw new Error('账号里的 2FA 密钥格式不对（既不是 base32 也不是 otpauth:// 链接）');
        console.log(`  2FA 验证码 ${code.slice(0, 2)}****（剩余 ${totpLeft()} 秒）`);
        if (boxes >= 6) {
          const first = st.inputs[0];
          await page.mouse.click(first.x, first.y);
          await page.waitForTimeout(250);
          for (const ch of code) await page.keyboard.type(ch, { delay: 130 });
        } else {
          const box = st.inputs.find((i) => i.type !== 'password') || st.inputs[0];
          if (!box) throw new Error('找不到 2FA 输入框');
          await kit.fill(box, code);
        }
        res.shots.push(await kit.shot('totp-filled'));
        st = await kit.items();
        const goLabel = ['Next', 'Log in', 'Continue', 'Verify'].find((l) => st.items.some((i) => i.t === l));
        if (goLabel) await kit.click(goLabel, { pick: 'last' });
        else await page.keyboard.press('Enter');
        await page.waitForTimeout(9000);
        totpTried += 1;
        res.shots.push(await kit.shot('after-2fa'));
        continue;
      }

      if (!/\/login/.test(st.url)) {
        res.ok = true;
        res.step = 'logged-in';
        res.url = st.url;
        break;
      }
      await page.waitForTimeout(4000);
    }

    if (!res.ok) throw new Error(`未登录成功（停在 ${res.step}）`);

    const st2 = await kit.items();
    res.url = st2.url;
    res.shots.push(await kit.shot('success'));
    console.log(`  ✅ 登录成功 → ${st2.url}`);
  } catch (e) {
    res.note = e.message;
    /**
     * 2026-12-02：用户点「中止」不算这个号失败。
     * ① 不记进失败台账 —— 否则中止一次就把当轮所有号都推进冷却，
     *    下次真跑时明明没试过却被判「已连续失败 3 次」。
     * ② 报告里单列，不和真失败混在一起。
     */
    res.step = /中止请求/.test(String(e.message)) ? 'cancelled' : res.step;
    res.shots.push(await kit.shot('error'));
    console.log(res.step === 'cancelled' ? `  ⛔ ${e.message}` : `  ❌ ${e.message}`);
  } finally {
    try { await closeFoxPage(env, API); } catch (_) {}
  }

  // 6) 关掉浏览器后核实 cookie + 备份
  if (res.ok) {
    await sleep(1500);
    const chk = await isLoggedIn(env);
    res.cookieOk = chk.loggedIn;
    if (!chk.loggedIn) {
      res.ok = false;
      res.note = '登录后没读到 sessionid cookie';
      console.log('  ⚠️ 登录后没读到 sessionid cookie，判为失败');
    } else {
      try {
        const dir = path.join(BACKUPS, today());
        fs.mkdirSync(dir, { recursive: true });
        const text = await foxExportCookies(env, API, 'json');
        fs.writeFileSync(path.join(dir, `${env}.json`), text);
        res.cookieBackup = path.relative(ROOT, path.join(dir, `${env}.json`)).replace(/\\/g, '/');
        console.log(`  💾 cookie 已备份 → ${res.cookieBackup}`);
      } catch (e) {
        console.log(`  ⚠️ cookie 备份失败: ${e.message}`);
      }
    }
  }

  res.seconds = Math.round((Date.now() - t0) / 1000);
  console.log(`  结果: ${res.ok ? '✅ 成功' : '❌ 失败'}（${res.step}，${res.seconds}s）`);
  return res;
}

// ---------- 应用配置 / 状态 ----------
function writeAppConfig(mapping) {
  if (NO_CONFIG) return '跳过（--no-config）';
  try {
    if (!fs.existsSync(APP_CFG)) return `跳过（找不到 ${APP_CFG}）`;
    const raw = fs.readFileSync(APP_CFG, 'utf8');
    const cfg = JSON.parse(raw);
    const list = Array.isArray(cfg.accounts) ? cfg.accounts : [];
    fs.mkdirSync(path.dirname(APP_CFG), { recursive: true });
    const bakName = `.bak-${nowStamp()}`;
    fs.writeFileSync(`${APP_CFG}${bakName}`, raw);
    for (const [env, acct] of Object.entries(mapping)) {
      const idx = Number(env.replace(/\D/g, '')) || 0;
      const name = String(idx).padStart(2, '0');
      let item = list.find((a) => String(a.bitEnvId || a.browserEnv || '').toUpperCase() === env) ||
        list.find((a) => a.name === name);
      if (!item) {
        item = { name, platform: 'tiktok' };
        list.push(item);
      }
      item.name = item.name || name;
      item.platform = item.platform || 'tiktok';
      item.bitEnvId = env;
      item.browserEnv = env;
      if (acct?.username) item.username = acct.username;
    }
    list.sort((a, b) => String(a.name).localeCompare(String(b.name)));
    cfg.accounts = list;
    // 2026-12-02：原子写 —— user.json 被截断会导致软件打不开（主进程读配置就 throw）
    writeJsonAtomicSync(APP_CFG, cfg, 2);
    return `已更新 ${list.length} 条账号（备份 ${bakName}）`;
  } catch (e) {
    return `失败: ${e.message}`;
  }
}

function writeState(mapping) {
  try {
    fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
    const old = fs.existsSync(STATE_FILE) ? JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) : {};
    for (const [env, acct] of Object.entries(mapping)) {
      old[env] = {
        username: acct.username,
        email: acct.email,
        // 密码/邮箱落盘是为了界面上能「小眼睛显示 + 点击复制」，
        // 文件在 %APPDATA%（不进 Git 仓库）。不想存就删掉这两个字段。
        password: acct.password || (old[env] && old[env].password) || '',
        emailPassword: acct.emailPassword || (old[env] && old[env].emailPassword) || '',
        // 地区（账号文件里那一列，如 gb）。TikTok 网页端不暴露地区，
        // 「拉取资料」脚本要靠这个字段回填显示，所以登录时就得存下来。
        region: acct.region || (old[env] && old[env].region) || '',
        at: new Date().toISOString(),
      };
    }
    // 2026-12-02：改原子写（先写 .tmp 再 rename），断电不会留下半截 JSON
    writeJsonAtomicSync(STATE_FILE, old, 2);
  } catch (_) { /* 状态文件只是辅助信息 */ }
}

function readState() {
  try {
    return fs.existsSync(STATE_FILE) ? JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) : {};
  } catch { return {}; }
}

// ---------- 报告 ----------
function writeReport({ results, skipped, created, filePath, configMsg }) {
  fs.mkdirSync(REPORTS, { recursive: true });
  const f = path.join(REPORTS, `account-login-${nowStamp()}.md`);
  const okList = results.filter((r) => r.ok);
  const failList = results.filter((r) => !r.ok);
  const L = [];
  L.push(`# TikTok 批量登录报告`);
  L.push('');
  L.push(`- 时间：${new Date().toLocaleString('zh-CN')}`);
  L.push(`- 账号文件：\`${filePath}\``);
  L.push(`- 结果：**成功 ${okList.length} / ${results.length}**${failList.length ? `，失败 ${failList.length}` : ''}`);
  // 2026-12-02：中止和冷却单独说明 —— 混进「失败」会让人以为号有问题
  const cancelledN = results.filter((r) => r.step === 'cancelled').length;
  const cooledN = results.filter((r) => r.step === 'cooldown').length;
  if (cancelledN) L.push(`- ⛔ 本轮被中止：${cancelledN} 个没跑完（不算失败，下次照常跑）`);
  if (cooledN) L.push(`- ⏸️ 冷却跳过：${cooledN} 个（连续失败 3 次，等一天再试；要强跑加 --no-cooldown）`);
  L.push(`- 应用配置：${configMsg}`);
  if (created.length) L.push(`- 自动新建环境：${created.join(', ')}`);
  L.push('');
  L.push('| 环境 | 账号 | 结果 | 用时 | 说明 | 截图 |');
  L.push('|---|---|---|---|---|---|');
  for (const r of results) {
    const shot = r.shots?.length ? `[查看](${r.shots[r.shots.length - 1]})` : '-';
    L.push(`| ${r.env} | ${r.username} | ${r.ok ? '✅ 成功' : '❌ ' + (r.step || '失败')} | ${r.seconds ?? '-'}s | ${(r.note || (r.ok ? (r.url || '') : '')).slice(0, 60)} | ${shot} |`);
  }
  if (skipped.length) {
    L.push('');
    L.push('## 跳过的环境（已登录，未覆盖）');
    L.push('');
    L.push('| 环境 | 当前账号 | 说明 |');
    L.push('|---|---|---|');
    for (const s of skipped) L.push(`| ${s.env} | ${s.username || '未知'} | ${s.why} |`);
  }
  /**
   * 2026-12-02 新增：失败号另存一份「重试文件」。
   * 以前失败号只出现在 md 报告表格里，用户要重跑得自己从表格里抄账号密码，
   * 抄错一个就白跑一轮。现在直接生成一个能喂回 --file 的 txt。
   * 被封禁（banned）的号不放进重试文件 —— 重试也没用，只会白烧 IP。
   */
  const retryable = results.filter((r) => !r.ok && !['banned', 'cancelled', 'cooldown'].includes(r.step));
  if (retryable.length) {
    const rf = path.join(REPORTS, `retry-${nowStamp()}.txt`);
    const lines = retryable.map((r) => {
      const a = r._acct || {};
      const cols = [a.username, a.password, a.email, a.emailPassword, a.totpSecret, a.region];
      // 从尾往前去掉空列，保证重跑时解析回原来那几个字段
      while (cols.length > 2 && !cols[cols.length - 1]) cols.pop();
      return cols.map((x) => String(x == null ? '' : x)).join('｜');
    });
    fs.writeFileSync(
      rf,
      `# 上次失败的 ${retryable.length} 个号，下面这行命令直接重跑（改完密码的也可以改这一行）\n${lines.join('\n')}\n`,
    );
    const rel = path.relative(ROOT, rf).replace(/\\/g, '/');
    L.push('');
    L.push('## 失败重试');
    L.push('');
    L.push(`失败 ${retryable.length} 个${results.length - okList.length > retryable.length ? `（其中 ${results.length - okList.length - retryable.length} 个已封禁，不列入）` : ''}，已生成重试文件：\`${rel}\``);
    L.push('');
    L.push('```');
    L.push(`node scripts/tk-login-batch.mjs --file "${rel}" --gap 90`);
    L.push('```');
    console.log(`  📋 失败重试文件 → ${rel}`);
  }
  fs.writeFileSync(f, L.join('\n'));
  return f;
}

// ---------- 扫码登录（没有账号密码的号也能加）----------
/**
 * 读当前登录账号的 @用户名（TikTok Studio 里指向自己主页的那条链接）。
 */
async function readTkUsername(page) {
  // ⚠️ 别用 /passport/web/account/info/ 的 screen_name：实测它是内部 id（user4837577922302），
  //    不是 @handle（真名 xnow.matrix）。唯一可靠的来源是 TikTok Studio 里那条指向自己主页的链接。
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await page.goto('https://www.tiktok.com/tiktokstudio');
      await page.waitForTimeout(attempt === 0 ? 7000 : 5000);
      const hrefs = await page.evaluate(() =>
        Array.from(document.querySelectorAll('a[href^="/@"]')).map((a) => a.getAttribute('href') || ''),
      );
      const handles = [];
      for (const h of hrefs) {
        const m = /^\/@([^/?#]+)\/?$/.exec(h || '');
        if (m && m[1] && !handles.includes(m[1])) handles.push(m[1]);
      }
      if (handles.length === 1) return decodeURIComponent(handles[0]);
      if (handles.length > 1) {
        // 多于一个时优先不含 video 的那种（上面正则已经排掉了），仍然取第一个并留痕
        console.log('  ℹ️ Studio 里有多个主页链接：' + handles.slice(0, 4).join(', ') + '，取第一个');
        return decodeURIComponent(handles[0]);
      }
    } catch (_) {
      /* 再试一次 */
    }
  }
  return '';
}
/**
 * 一个环境用二维码登录。实测（2026-10-24）：
 *   /login 有「Use QR code」（div 345x46）→ 点了跳 /login/qrcode
 *   → 二维码是 170x170 的 <canvas>（不是 <img>）→ 手机 TikTok 扫 → 手机上点确认
 *   → 页面离开 /login 即成功。
 */
async function loginEnvQr(env) {
  const t0 = Date.now();
  const shots = [];
  const elapsed = () => Math.round((Date.now() - t0) / 1000);
  let page;
  try {
    console.log('');
    console.log('  ▶ ' + env + ' 打开环境…');
    const opened = await openFoxPage(env, API, { visible: true });
    page = opened.page || opened;

    await page.goto('https://www.tiktok.com/login');
    await page.waitForTimeout(8000);

    const startUrl = await page.evaluate(() => location.href).catch(() => '');
    if (startUrl && !/\/login/.test(startUrl)) {
      const username = await readTkUsername(page);
      console.log('  ℹ️ ' + env + ' 打开时已经是登录状态，没扫码');
      return { ok: true, env, username, url: startUrl, note: '已是登录状态，未扫码', shots, seconds: elapsed() };
    }

    // 点「Use QR code」：TikTok 的按钮是 div，取文字匹配的最内层那个
    const clicked = await page
      .evaluate(() => {
        const want = /use qr code|qr code|二维码|扫码/i;
        const cands = Array.from(document.querySelectorAll('div,button,a,span'))
          .map((el) => ({ el, r: el.getBoundingClientRect() }))
          .filter((x) => {
            const t = (x.el.innerText || '').replace(/\s+/g, ' ').trim();
            return t && t.length < 40 && want.test(t) && x.r.width > 40 && x.r.height > 15 && x.r.width < 520;
          })
          .sort((a, b) => a.r.width * a.r.height - b.r.width * b.r.height);
        if (!cands.length) return { ok: false };
        const el = cands[0].el;
        el.click();
        return { ok: true, text: (el.innerText || '').trim() };
      })
      .catch(() => ({ ok: false }));
    if (!clicked.ok) {
      return { ok: false, env, step: '找不到二维码入口', note: '登录页上没有「Use QR code」', shots, seconds: elapsed() };
    }
    console.log('  📷 已切到扫码页（点了「' + clicked.text + '」）');

    let qrReady = false;
    for (let i = 0; i < 20; i++) {
      await page.waitForTimeout(1000).catch(() => {});
      qrReady = await page
        .evaluate(() => {
          const big = Array.from(document.querySelectorAll('canvas,img')).filter((el) => {
            const r = el.getBoundingClientRect();
            return r.width >= 120 && r.height >= 120;
          });
          return big.length > 0;
        })
        .catch(() => false);
      if (qrReady) break;
    }

    const focused = bringBrowserToFront();
    console.log('  📱 二维码' + (qrReady ? '已显示' : '可能还没画出来') + '，浏览器窗口已' + (focused ? '顶到最前' : '打开'));
    console.log('     手机 TikTok → 我 → 右上角扫码 → 扫这个窗口里的二维码 → 手机上点「确认」');
    console.log('     最多等 ' + QR_TIMEOUT + ' 秒；不想加了就直接关掉浏览器窗口');

    const deadline = Date.now() + QR_TIMEOUT * 1000;
    let loggedIn = false;
    let last = '';
    let tick = 0;
    let deadPoll = 0;
    while (Date.now() < deadline) {
      await page.waitForTimeout(3000).catch(() => {});
      tick += 3;
      const now = await page.evaluate(() => location.href).catch(() => null);
      if (now === null) {
        deadPoll += 1;
        if (deadPoll >= 8) {
          return { ok: false, env, step: '窗口被关掉了', note: '等待扫码时环境窗口没了', shots, seconds: elapsed() };
        }
        continue;
      }
      deadPoll = 0;
      if (now !== last) {
        last = now;
        console.log('     页面：' + now);
        if (!/\/login/.test(now)) {
          loggedIn = true;
          break;
        }
      }
      if (tick % 60 === 0) console.log('     …还在等你扫码（已 ' + elapsed() + ' 秒）');
    }
    if (!loggedIn) {
      return { ok: false, env, step: '等二维码超时', note: QR_TIMEOUT + ' 秒内没有扫码确认', shots, seconds: elapsed() };
    }

    await page.waitForTimeout(4000).catch(() => {});
    const username = await readTkUsername(page);
    console.log('  ✅ ' + env + ' 已登录' + (username ? '：@' + username : '（没读到用户名，后面「抓全部资料」会补）'));

    // 备份 cookie：环境坏了/换机器时导入就能恢复，不用再扫码。
    // 刚跳转完立刻导出偶尔会失败（2026-10-24 TK11 那次就只留下一句警告、没落盘），
    // 所以重试 3 次，每次间隔 3 秒；还失败就明说「要补一次」。
    {
      const dir = path.join(BACKUPS, today());
      let backed = false;
      for (let i = 0; i < 3 && !backed; i += 1) {
        try {
          const text = await foxExportCookies(env, API, 'json');
          fs.mkdirSync(dir, { recursive: true });
          fs.writeFileSync(path.join(dir, env + '.json'), text);
          const n = (JSON.parse(text).cookies || []).length;
          console.log('  💾 cookie 已备份：backups/cookies/' + today() + '/' + env + '.json（' + n + ' 条）');
          backed = true;
        } catch (e) {
          if (i < 2) {
            console.log('  …cookie 导出失败，3 秒后重试（' + (i + 1) + '/3）：' + e.message);
            await sleep(3000);
          } else {
            console.log('  ❌ cookie 备份失败：' + e.message + '（登录是成功的，但要手动补备份一次）');
          }
        }
      }
    }

    return { ok: true, env, username, url: last, note: '扫码登录', shots, seconds: elapsed() };
  } catch (e) {
    return { ok: false, env, step: '异常', note: String((e && e.message) || e), shots, seconds: elapsed() };
  } finally {
    await closeFoxPage(env, API).catch(() => {});
    // 关掉之后再统一一次窗口尺寸：**创建后的第一次启动**，Camoufox 会按自己的
    // "coherence" 重写 fingerprint.json（实测 TK11 被改成 avail 1280x976 / screen 1280x1024），
    // 把创建时写进去的 1292x994 覆盖掉。关窗后再写一遍，下次开就是标准尺寸。
    unifyScreen(env);
  }
}

/** --qr 的整轮流程：确定要哪几个环境 → 缺的建出来 → 逐个等扫码 → 写状态/配置/报告 */
async function runQrMode() {
  const profiles = await listFoxProfiles(API);
  const envNames = profiles.map((p) => String(p.name).toUpperCase());
  const template =
    profiles.find((p) => String(p.name).toUpperCase() === 'TK01') || profiles[0] || {};
  console.log('  扫码模式：现有环境 ' + profiles.length + ' 个');

  const targets = [];
  if (ONLY) targets.push(ONLY);
  else {
    const st = readState();
    // ① 先捡「已经建出来、但还没登记账号」的空环境（上次扫码中途关窗留下的），
    //    否则每点一次「扫码加号」都会多建一个 TK12、TK13…，旧空环境永远没人用。
    const orphans = envNames
      .filter((e) => !(st[e] && st[e].username))
      .sort((a, b) => Number(a.replace(/\D/g, '')) - Number(b.replace(/\D/g, '')));
    for (const e of orphans.slice(0, QR_COUNT)) targets.push(e);
    // ② 不够再按空号分配（TK11、TK12…）
    const need = QR_COUNT - targets.length;
    if (need > 0) {
      const fake = Array.from({ length: need }, (_, i) => ({ username: '__qr_' + nowStamp() + '_' + i }));
      for (const a of allocateAccountEnvs(fake, st, envNames)) targets.push(a.env);
    }
    if (targets.length > QR_COUNT) targets.length = QR_COUNT;
  }
  if (!targets.length) {
    console.log('  ⚠️ 没有要处理的环境');
    return 1;
  }
  console.log('  要处理的环境：' + targets.join(', '));
  if (DRY) {
    console.log('  （--dry-run：不建环境、不开浏览器、不扫码）');
    return 0;
  }

  const created = [];
  for (const env of targets) {
    if (envNames.includes(env)) {
      console.log('  ℹ️ 环境 ' + env + ' 已存在，直接扫码登录');
      continue;
    }
    if (NO_CREATE) {
      console.log('  ⚠️ 环境 ' + env + ' 不存在（--no-create），跳过');
      continue;
    }
    try {
      const proxy = await allocateProxy();
      await foxCreateProfile(
        {
          name: env,
          proxy,
          osType: template.osType || template.os_type || 'windows',
          timezone: template.timezone,
          locale: template.locale,
          engine: template.engine || 'camoufox',
        },
        API,
      );
      created.push(env);
      console.log('  ➕ 已新建环境 ' + env + '（代理 ' + (proxy || '无') + '，时区 ' + (template.timezone || '自动') + '）');
      unifyScreen(env);
    } catch (e) {
      console.log('  ⚠️ 新建环境 ' + env + ' 失败：' + e.message);
    }
  }

  const results = [];
  for (let i = 0; i < targets.length; i++) {
    const r = await loginEnvQr(targets[i]);
    results.push(r);
    if (r.ok && r.username) writeState({ [r.env]: { username: r.username } });
    if (i < targets.length - 1) {
      if (!r.ok) console.log('  （上一个没成，继续下一个）');
      console.log('  … 等 ' + GAP + ' 秒再下一个');
      await sleep(GAP * 1000);
    }
  }

  const mapping = {};
  for (const r of results) if (r.ok && r.username) mapping[r.env] = { username: r.username };
  const configMsg = Object.keys(mapping).length
    ? writeAppConfig(mapping)
    : '跳过（没读到用户名，用「抓全部资料」补）';
  const report = writeReport({ results, skipped: [], created, filePath: '（扫码登录）', configMsg });

  const okN = results.filter((r) => r.ok).length;
  console.log('');
  console.log('  ═══ 汇总：成功 ' + okN + ' / ' + results.length + ' ═══');
  for (const r of results) {
    console.log('   ' + (r.ok ? '✅' : '❌') + ' ' + r.env + '  ' + (r.username || '') + '  ' + (r.ok ? r.url || '' : r.step + ': ' + r.note));
  }
  console.log('');
  console.log('  📄 报告：' + path.relative(ROOT, report).replace(/\\/g, '/'));
  console.log('  ⚙️ 应用配置：' + configMsg);
  return okN === results.length ? 0 : 2;
}

// ---------- 主流程 ----------
(async () => {
  console.log('  ═══ TikTok 批量登录 ═══');
  const health = await foxHealth(API).catch((e) => ({ error: e.message }));
  if (!health || health.error) {
    console.log(`  ❌ FoxProfile 连不上：${health?.error || '未知'}`);
    process.exit(1);
  }
  console.log(`  FoxProfile OK（${API}）`);

  // ── 扫码登录模式（--qr）：没有账号密码的号也走这条 ──
  if (QR) {
    const code = await runQrMode();
    process.exit(code);
  }

  // 1) 取账号文件
  let accountFile = '';
  let text = '';
  if (FILE) {
    if (!fs.existsSync(FILE)) { console.log(`  ❌ 文件不存在：${FILE}`); process.exit(1); }
    accountFile = FILE;
    text = fs.readFileSync(FILE, 'utf8');
  } else if (AUTO) {
    fs.mkdirSync(INBOX, { recursive: true });
    const files = fs.readdirSync(INBOX)
      .filter((f) => f.toLowerCase().endsWith('.txt'))
      .map((f) => ({ f, t: fs.statSync(path.join(INBOX, f)).mtimeMs }))
      .sort((a, b) => b.t - a.t);
    if (!files.length) {
      console.log(`  ⚠️ 收件箱是空的：${path.relative(ROOT, INBOX)}\\  （把 txt 丢进去再跑）`);
      process.exit(0);
    }
    accountFile = path.join(INBOX, files[0].f);
    text = fs.readFileSync(accountFile, 'utf8');
    console.log(`  收件箱最新文件：${files[0].f}`);
  } else {
    console.log(
      '  用法：--auto（扫收件箱） | --file <txt路径> | --qr（没有密码、用手机扫码加号）' +
        '，加 --dry-run 只出计划',
    );
    process.exit(0);
  }

  const { rows, skipped: badLines } = parseAccounts(text);
  console.log(`  解析出 ${rows.length} 个账号${badLines.length ? `，跳过 ${badLines.length} 行` : ''}`);
  if (badLines.length) {
    for (const b of badLines.slice(0, 10)) console.log(`     · 跳过「${b.line}」— ${b.why}`);
    if (badLines.length > 10) console.log(`     · ……另有 ${badLines.length - 10} 行，明细见本次报告`);
  }
  if (!rows.length) {
    console.log('  ❌ 没有可用账号');
    console.log('     每行格式：用户名｜密码｜邮箱｜邮箱密码｜2FA密钥｜地区（后 4 列可以空着，最少两列）');
    process.exit(1);
  }

  // 2) 现有环境 + 模板
  const profiles = await listFoxProfiles(API);
  const envNames = profiles.map((p) => String(p.name).toUpperCase());
  const template = profiles[0] || {};
  console.log(`  现有环境 ${profiles.length} 个：${envNames.slice(0, 12).join(', ')}${envNames.length > 12 ? ' …' : ''}`);

  // 3) 分配环境（账号 N → TK0N），必要时新建
  const plan = [];
  const created = [];
  const toCreate = [];
  const state = readState();
  // 账号 → 环境：已登记的用户名留在原环境，新用户名自动拿空号（TK11…），
  // 规则只有一份，在 src/account-env.js（界面「导入账号文件」走的是同一份）。
  const alloc = allocateAccountEnvs(rows, state, envNames);
  for (const a of alloc) {
    if (a.duplicate) continue;
    const index = a.index;
    if (index < FROM) continue;
    if (TO && index > TO) continue;
    const env = a.env;
    if (ONLY && env !== ONLY) continue;
    const exists = envNames.includes(env);
    plan.push({ index, env, acct: rows[index - 1], exists });
    if (!exists && !NO_CREATE && !toCreate.includes(env)) toCreate.push(env);
  }
  if (!plan.length) {
    /**
     * 2026-12-02：`--only TK12` 指名一个「存在但没分配账号」的环境时，原来只报
     * 「没有需要处理的环境（检查 --from/--to/--only）」—— 用户以为参数写错了，
     * 实际是那个环境在 env-accounts.json 里没有归属（比如刚建的空环境）。
     * 现在直说：它在不在、谁占着它、该怎么办。
     */
    if (ONLY) {
      const owner = Object.entries(state).find(([e]) => String(e).toUpperCase() === ONLY);
      const exists = envNames.includes(ONLY);
      console.log(`  ⚠️ 环境 ${ONLY} ${exists ? '存在，但这一轮没有它的账号' : '还不存在（从没建过）'}`);
      if (owner && owner[1] && owner[1].username) console.log(`     它现在挂着的账号：${owner[1].username}`);
      console.log(`     账号文件解析出 ${rows.length} 行，现有环境 ${envNames.length} 个：${envNames.slice(0, 14).join(', ')}${envNames.length > 14 ? ' …' : ''}`);
      console.log('     要对某个号单独重登：--only 后面写**它的环境名**（界面「环境」页能看到对应关系）。');
      process.exit(0);
    }
    console.log('  ⚠️ 没有需要处理的环境（检查 --from/--to/--only）');
    process.exit(0);
  }

  // 4) 判定是否已登录
  for (const p of plan) {
    if (p.exists) {
      const chk = await isLoggedIn(p.env);
      p.loggedIn = chk.loggedIn;
      p.currentUser = state[p.env]?.username || '';
    }
  }

  /**
   * 2026-12-02 新增：环境占用检查。
   * openFoxPage 内部会调 foxStopOthers —— 把别的正在跑的环境全关掉。
   * 用户在「正在发布 / 正在养号」时点批量登录，会把这些任务直接掐死，用户以为任务自己崩了。
   * 现在：正在跑的环境一律跳过并明说，不硬闯。
   */
  let runningEnvs = [];
  try {
    const r = await foxRunning(API);
    runningEnvs = (Array.isArray(r) ? r : [])
      .map((x) => String((x && (x.name || x.env)) || x || '').toUpperCase())
      .filter(Boolean);
  } catch (_) { /* 查不到就当没有，不因为这个卡住整轮 */ }
  if (runningEnvs.length) {
    console.log(`\n  ⚠️ 这些环境现在开着（可能在发布/养号/采集）：${runningEnvs.join(', ')}`);
    console.log('     登录会开新窗口，正开着的那几个本轮跳过；要登它们就等任务跑完再来。');
  }
  const busyList = plan.filter((p) => runningEnvs.includes(p.env))
    .map((p) => ({ env: p.env, username: p.acct.username, why: '环境正开着（在跑别的任务），本轮没动它' }));

  const willRun = plan.filter((p) => (FORCE || !p.loggedIn) && !runningEnvs.includes(p.env));
  const skippedList = plan.filter((p) => !FORCE && p.loggedIn && !runningEnvs.includes(p.env))
    .map((p) => ({ env: p.env, username: p.currentUser, why: '已有登录态（加 --force 可覆盖）' }))
    .concat(busyList);

  // 5) 计划预览
  console.log(`\n  ── 执行计划 ──`);
  for (const p of plan) {
    const tag = !p.exists ? '新建环境' : p.loggedIn ? (FORCE ? '重登' : '跳过（已登录）') : '登录';
    console.log(`   ${p.index}. ${p.env.padEnd(5)} ${p.acct.username.padEnd(16)} ${tag}`);
  }
  console.log(`\n  合计：要跑 ${willRun.length} 个，跳过 ${skippedList.length} 个，新建环境 ${toCreate.length} 个，间隔 ${GAP}s`);

  if (DRY) {
    console.log('\n  （--dry-run：未启动任何浏览器）');
    process.exit(0);
  }
  /**
   * 2026-12-02 新增：新建环境前先确认内置代理段有端口在听。
   * 以前 allocateProxy 只打一行警告，就拿死代理去建环境，最后统一报「环境启动失败」，
   * 用户以为是程序坏了，实际是「配置 → 网络节点」没配。现在一次说清并停手，一个环境都不建。
   */
  if (toCreate.length) {
    const probePort = nextRelayPort(allocatedProxies.map((p) => ({ proxy: p })));
    const up = await portListening(probePort).catch(() => false);
    if (!up) {
      console.log(`\n  ❌ 要新建 ${toCreate.length} 个环境，但本地代理端口 ${probePort} 没在监听。`);
      console.log('     通常是「配置 → 网络节点」没配节点，或者内核没起来。');
      console.log('     先把节点配好再跑这一轮 —— 现在停手，一个环境都没建、一个号都没登。');
      process.exit(1);
    }
  }
  if (!willRun.length) {
    console.log('  没有需要跑的环境，结束。');
    process.exit(0);
  }

  // 6) 新建缺失环境
  for (const env of toCreate) {
    try {
      const proxy = await allocateProxy();
      await foxCreateProfile({
        name: env,
        proxy,
        osType: template.os_type || template.osType || 'windows',
        timezone: template.timezone,
        locale: template.locale,
        engine: template.engine || 'camoufox',
      }, API);
      created.push(env);
      console.log(`  ➕ 已新建环境 ${env}（代理 ${proxy || '无'}，时区 ${template.timezone || '自动'}）`);
      unifyScreen(env);
    } catch (e) {
      console.log(`  ⚠️ 新建环境 ${env} 失败: ${e.message}`);
    }
  }

  // 7) 逐个登录
  const results = [];
  const total = willRun.length;
  for (let i = 0; i < willRun.length; i++) {
    const p = willRun[i];
    /**
     * 2026-12-02 三件事一起加在这里：
     *  ① @@PROGRESS / @@RESULT 机器可读行 —— 界面以前靠数 ✅/❌ 行算进度，
     *     脚本每个号打两行（结论 + 汇总）再加「✅ 已登录」这类过程行，进度能跳到 20/10。
     *     现在脚本主动报「第几个 / 共几个 / 在干什么」，界面只认这个。
     *  ② 中止：每号开始前先看 run-cancel.flag —— 界面上点了中止，最多等这一个号跑完就停，
     *     不会继续开下一个号。
     *  ③ 冷却：同一个号失败满 3 次就先跳过（--no-cooldown 可强制）。
     */
    if (cancelRequested()) {
      console.log('  ⛔ 收到中止请求，不再开始新的号（本轮已跑完的照常出报告）');
      break;
    }
    const cool = cooldownLeft(p.acct);
    if (cool) {
      console.log(`  ⏸️ ${p.env} ${p.acct.username} 跳过：${cool}`);
      results.push({ env: p.env, username: p.acct.username, ok: false, step: 'cooldown', note: cool, shots: [], _acct: p.acct });
      console.log(`@@RESULT bad ${p.env}`);
      continue;
    }
    console.log(`@@PROGRESS ${i + 1}/${total} ${p.env} 正在登录`);
    const r = await loginEnv(p.env, p.acct);
    results.push(r);
    recordFailure(p.acct, r);
    console.log(`@@RESULT ${r.ok ? 'ok' : 'bad'} ${p.env}`);
    if (r.ok) writeState({ [p.env]: p.acct });
    if (i < willRun.length - 1) {
      console.log(`  … 等待 ${GAP} 秒再下一个`);
      await sleep(GAP * 1000);
    }
  }
  if (cancelRequested()) {
    clearCancel();
    console.log('  ⛔ 已按「中止」停下（窗口已关、报告照写）');
  }

  // 8) 收尾：配置、报告、归档文件
  const mapping = {};
  for (const r of results) if (r.ok) {
    const p = willRun.find((x) => x.env === r.env);
    if (p) mapping[r.env] = p.acct;
  }
  if (skippedList.length) {
    const st = readState();
    for (const s of skippedList) {
      if (st[s.env]) {
        mapping[s.env] = {
          username: st[s.env].username,
          email: st[s.env].email,
          password: st[s.env].password,
          emailPassword: st[s.env].emailPassword,
          region: st[s.env].region,
        };
      }
    }
  }
  const configMsg = writeAppConfig(mapping);
  const report = writeReport({ results, skipped: skippedList, created, filePath: accountFile, configMsg });

  if (AUTO && !FILE) {
    try {
      fs.mkdirSync(INBOX_DONE, { recursive: true });
      fs.renameSync(accountFile, path.join(INBOX_DONE, path.basename(accountFile)));
      console.log(`  📦 账号文件已归档到 ${path.relative(ROOT, INBOX_DONE)}\\`);
    } catch (_) {}
  }

  // 9) 汇总
  const okN = results.filter((r) => r.ok).length;
  console.log(`\n  ═══ 汇总：成功 ${okN} / ${results.length} ═══`);
  for (const r of results) {
    console.log(`   ${r.ok ? '✅' : '❌'} ${r.env}  ${r.username}  ${r.ok ? (r.url || '') : `${r.step}: ${r.note}`}`);
  }
  if (skippedList.length) console.log(`   ⏭️ 跳过 ${skippedList.length} 个（已登录）：${skippedList.map((s) => s.env).join(', ')}`);
  console.log(`\n  📄 报告：${path.relative(ROOT, report).replace(/\\/g, '/')}`);
  console.log(`  ⚙️ 应用配置：${configMsg}`);
  process.exit(okN === results.length ? 0 : 2);
})().catch((e) => {
  console.log('  💥 未捕获错误:', e?.stack || e);
  process.exit(1);
});
