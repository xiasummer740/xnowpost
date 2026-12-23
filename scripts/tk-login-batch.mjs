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
import { parseAccountText } from '../src/import-parse.js';
import { applyUniformScreen } from '../src/collector/uniform-screen.js';
import { nextRelayPort, proxyUrl, portListening } from '../src/collector/proxy-ports.js';
/**
 * 2026-12-03 修（真机事故：TK13–TK16 登录页 NS_ERROR_NET_RESET，9 秒秒败）：
 * 旧 allocateProxy 只算「下一个端口号」就去建环境，**完全没碰 SK5 台账**。
 * 而 xray 的 routing 是「台账里没有的端口 → block 黑洞」（src/proxy/xray-config.js:147-155），
 * 于是 1091–1094 这些从没登记过的端口一启动就是死的，浏览器打开登录页立即被重置。
 *
 * 现在改成**台账驱动**：挑一条没被任何环境占用的 SK5 + 一个没被占用的端口，
 * 建完环境一次性写台账并重启内核让路由生效，再逐个实测出口 IP —— 通了才算这个号有独立出口。
 */
import {
  ENGINE_PORTS, readAssign, saveAssign, readNodes, resolveXrayBinForScript, restartEngine, probeExitIp,
} from '../src/proxy/engine.js';
// 2026-12-02：状态/配置文件改原子写 —— 以前直写，断电或崩溃截断后 readState 返回 {}，
// allocateAccountEnvs 会把所有号从 TK01 重排，等于覆盖原环境的凭据（账号事故）。
import { writeJsonAtomicSync } from '../src/fs-atomic.js';/**
 * 2026-12-13：台账写入守卫（老板第三次问「怎么又显示重名」）。
 * 本文件唯一写 `env-accounts.json` 的入口是 `writeState()`，那里统一过守卫；
 * 判重口径见 `src/account-ledger.js` —— 同一个平台里一个用户名只能属于一个环境。
 */
import { guardUsernameWrite } from '../src/account-ledger.js';
import { checkLogin } from '../src/login-state.js';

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
  ? path.resolve(String(process.env.XNOWPOST_DATA_DIR || "").trim())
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
  /**
   * 2026-12-14 复审 P1-2：**环境级故障不记账**。
   *
   * `env-error` = 浏览器内核没起来（camoufox 退出 / juggler 没注册 / 端口被占），
   * 跟账号密码毫无关系。要是把它也记成一次失败，camoufox 一个不稳连挂 3 轮，
   * `cooldownLeft` 就会把这个**完全正常**的号锁 24 小时 —— 老板只会看到
   * 「为什么这个号今天不登了」，而且查不出原因。
   */
  else if (res?.step === 'env-error') { return; }
  /**
   * ② 空密码不记账（2026-12-15）：`no-password` 是「这个号压根没跑」，
   * 不是「试过没登进去」。记进去只会把这个号推到冷却，掩盖真原因（账号文件里密码为空）。
   */
  else if (res?.step === 'no-password') { return; }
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
/**
 * ① 2FA 码填完、点了 Next 之后，最多等多久才判定「没跳转」（毫秒，默认 90 秒）。
 *
 * 2026-12-13 夜里 TK40 现场：2FA 填完等 `/foryou` 那一步卡了 **12 分钟**，
 * 串行跑，整批号全被它一个人拖着。这里是硬超时，到点就截图判失败，
 * 不许再「傻等」。要临时放宽就设环境变量 `XNOWPOST_2FA_WAIT_MS`。
 */
const AFTER_2FA_MS = Number(process.env.XNOWPOST_2FA_WAIT_MS || '') || 90000;
/** 扫码登录模式：没有账号密码的号（手机 TikTok 扫二维码授权） */
const QR = has('--qr');
const QR_COUNT = Number(val('--qr-count', '1')) || 1;
const QR_TIMEOUT = Number(val('--qr-timeout', '600')) || 600;
/**
 * 登录成功后别马上关窗口，先"养"一会儿（老板 2026-12-04：
 * 「账号登陆了，你怎么秒关闭了呢，我都没看到账号是什么样子，
 *   应该养号 30 秒钟再关闭，看几个视频点几个赞，随时我可以手动关闭」）。
 * 单位秒；`--post-warmup 0` 关掉这个行为。
 */
const POST_WARMUP = Number(val('--post-warmup', '30')) || 0;
/**
 * 单号失败保留窗口（2026-12-06 老板）：
 * 「但是我单独启动 登陆 或者强制登陆时可以不用关，说不定我可以手动密码找回，对不对」
 *
 * 对。所以分成两种：
 *   · 单号（界面点某一行的「登录 / 强制登录」）→ 主进程自动加这个参数，失败**不关浏览器**，
 *     用户能在同一个窗口里走「忘记密码 → 邮箱验证码重置」，弄完再登录。
 *   · 批量（一次跑 2 个以上）→ 不加，失败照旧关掉继续下一个，不留一堆窗口。
 * 不加参数时行为跟以前完全一样（失败就关）。
 */
const KEEP_ON_FAIL = has('--keep-on-fail');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nowStamp = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};
const today = () => new Date().toISOString().slice(0, 10);

// ---------- 账号解析 ----------
const HEADER_WORDS = /用户名|帐号|账号|密码|邮箱|密钥|username|password|email|secret|2fa/i;

/**
 * 账号解析 —— **唯一真源是 `src/import-parse.js`**（界面「导入账号」用的也是它，25 个单测
 * 钉住竖线/横线/逗号/制表符/全角、表头、空段、2FA 与地区串位）。
 *
 * 为什么改（2026-12-12）：这里原本是**另一份**按列位硬读的解析，两份逻辑各自演化 →
 * 老板给的 12 个 TK 号是四列 `用户名｜密码｜地区｜2FA密钥`，界面认得对，命令行这份
 * 把 `iq` 当成邮箱、把密钥当成邮箱密码，12 行全部报「没有国家码」，密钥还丢了。
 * 现在：先走真源；真源一行都认不出（老格式它能吃、新 parser 不吃的极少见）才退回老逻辑。
 */
function parseAccounts(text) {
  const rows = [];
  const skipped = [];
  const seen = new Set();
  const push = (r) => {
    const { username, password } = r;
    const email = String(r.email || '');
    const emailPassword = String(r.emailPassword || '');
    let totp = String(r.totpSecret || '');
    let reg = String(r.region || '');
    // 两字母的绝不是 2FA 密钥（`用户名｜密码｜邮箱｜邮箱密码｜gb` 的第 5 格是地区）
    if (!reg && /^[A-Za-z]{2}$/.test(totp)) { reg = totp.toLowerCase(); totp = ''; }
    const key = `${username}\u0000${email}`.toLowerCase();
    if (seen.has(key)) {
      skipped.push({ line: `${username}`, why: '重复账号（上面已经有一行一样的）' });
      return;
    }
    seen.add(key);
    if (!reg) {
      console.log(
        `  ⚠️ 第 ${rows.length + 1} 条 ${username} 没有国家码（正常是 gb / us / jp 这种两字母）`
        + ' —— 这一行地区留空，登录时挑不到对应地区的出口',
      );
    }
    rows.push({ username, password, email, emailPassword, totpSecret: totp, region: reg });
  };

  const truth = parseAccountText(text);
  for (const it of truth.issues) {
    if (it && it.blocking) skipped.push({ line: String(it.text || '').slice(0, 60), why: it.reason || '解析失败' });
  }
  for (const r of truth.rows) {
    if (!r.username || !r.password) {
      skipped.push({ line: r.username || '(空行)', why: !r.username ? '账号为空' : '密码为空' });
      continue;
    }
    push(r);
  }
  if (rows.length) return { rows, skipped };

  // 兜底：老策略（逐行取「切出列数最多」的那个分隔符，对同一文件混用分隔符更宽容）
  const legacy = parseAccountsLegacy(text);
  return legacy;
}

function parseAccountsLegacy(text) {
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
    // 分隔符按「切出来列数最多」的那个算：全角/半角竖线、制表符、半角/全角逗号、两个以上空格、三个以上减号
    // 2026-12-02 补：买号文件/表格导出最常见的分隔是 `----`（4 个减号），原来只认竖线/制表符/逗号/空格，
    // 整行被当成 1 列 → 「文件里没解析出账号（第一列用户名、第二列密码）」。
    let parts = [];
    for (const sep of [/[｜|]/, /\t+/, /\s*[,，]\s*/, /\s{2,}/, /\s*-{3,}\s*/]) {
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
    // 2026-12-02 补：5 列文件 `用户名｜密码｜邮箱｜邮箱密码｜gb` 的第 5 列是**地区**不是 2FA 密钥。
    // 按列位硬读会把 gb 当密钥存下去 → 登录时拿 gb 生成验证码必然失败，地区还丢了。
    // 判据：TOTP 密钥是 base32 长串（至少 16 位），2 个字母的只可能是国家码。
    let totp = String(totpSecret || '');
    let reg = String(region || '');
    if (!reg && /^[A-Za-z]{2}$/.test(totp)) { reg = totp.toLowerCase(); totp = ''; }
    const key = `${username}\u0000${email}`.toLowerCase();
    if (seen.has(key)) {
      skipped.push({ line: line.slice(0, 60), why: '重复账号（上面已经有一行一样的）' });
      continue;
    }
    seen.add(key);
    /**
     * 2026-12-03 补：第 5 列应该是国家码（gb / us / jp 这种两字母）。
     * TK12 那行就是漏了这一列（`user9298543616994----Hy2405!!----邮箱----邮箱密码`，只有 4 列），
     * region 留空 → 新建环境时挑不到对应地区的节点和时区，平台侧看着像「地区与出口 IP 不符」。
     * 不拦这一行（号还是要跑），但每次导入都点名，免得手打时又漏。
     */
    if (!reg) {
      console.log(
        `  ⚠️ 第 ${rows.length + 1} 条 ${username} 没有国家码（正常是 gb / us / jp 这种两字母）`
        + ' —— 这一行地区留空，登录时挑不到对应地区的出口',
      );
    }
    rows.push({
      username,
      password,
      email: String(email || ''),
      emailPassword: String(emailPassword || ''),
      totpSecret: totp,
      region: reg,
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
  /**
   * 2026-12-03 修（真机第二次踩到，截图铁证）：
   *   TK12 的账号框内容是 `user9298543616994user9298543616994` —— 34 个字符，
   *   正好是用户名 17 字符的两倍。上一轮 12-02 已把「Control+A + Backspace」改成
   *   「End + 逐字符退格」，本次**原样复现**，说明退格在 TikTok 的受控输入框上同样靠不住：
   *   React 的受控组件在每次按键后会把 DOM 值按内部 state 写回，退格删掉的是 DOM 值，
   *   紧接着 React 又按旧 state 把原值还原，等于一个字都没删干净。
   *
   * 现在改成**不走键盘**：直接调 HTMLInputElement.prototype 上的原生 value setter 写值，
   * 再派发 input/change 事件让 React 的 onChange 正常触发（这是 React 受控输入框的通用突破法）。
   * 原生 setter 绕开了 React 的 valueTracker，React 会认为值真的变了，state 随之更新。
   * 键盘打字只作为兜底：原生写入后读回仍不对，才点进去补打一次。
   */
  const writeBySetter = (input, value) => page.evaluate(({ x, y, type, v }) => {
    const els = [...document.querySelectorAll('input')];
    const el = els.find((i) => {
      const r = i.getBoundingClientRect();
      return i.type === type && Math.abs(r.y + r.height / 2 - y) < 24;
    });
    if (!el) return { ok: false, why: '找不到输入框' };
    try { el.focus(); } catch (_) { /* 忽略 */ }
    const desc = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value');
    if (desc && typeof desc.set === 'function') desc.set.call(el, String(v));
    else el.value = String(v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true, now: String(el.value || '') };
  }, { x: input.x, y: input.y, type: input.type, v: value })
    .catch((e) => ({ ok: false, why: String((e && e.message) || e) }));

  const fill = async (input, value) => {
    const label = input.type === 'password' ? '密码' : '账号';
    for (let attempt = 1; attempt <= 2; attempt++) {
      await page.mouse.click(input.x, input.y).catch(() => {});
      await page.waitForTimeout(150);
      const w = await writeBySetter(input, value);
      if (!w.ok) {
        console.log(`  ⚠️ ${label}框写入失败：${w.why}`);
        return false;
      }
      await page.waitForTimeout(250);
      let st = await items();
      let near = st.inputs.filter((i) => i.type === input.type && Math.abs(i.y - input.y) < 24);
      let vals = near.map((i) => i.val ?? '');
      if (vals.includes(value) || (input.type === 'password' && vals.includes('***'))) return true;

      // 兜底：原生写入又被页面冲掉了 → 才走键盘。先全选删除，再逐字符打（慢但兼容性最好）
      if (attempt === 1) {
        console.log(`  ↻ ${label}框原生写入没生效（读到 ${vals.filter(Boolean).join('/') || '空'}），改用键盘补一次`);
        await page.keyboard.press('Control+A').catch(() => {});
        await page.keyboard.press('Delete').catch(() => {});
        await page.waitForTimeout(120);
        await page.keyboard.type(value, { delay: 35 });
        await page.waitForTimeout(300);
        st = await items();
        near = st.inputs.filter((i) => i.type === input.type && Math.abs(i.y - input.y) < 24);
        vals = near.map((i) => i.val ?? '');
        if (vals.includes(value) || (input.type === 'password' && vals.includes('***'))) return true;
      }
    }
    console.log(`  ✗ ${label}框最终没填对（读到 ${(await items()).inputs
      .filter((i) => i.type === input.type).map((i) => i.val || '空').join('/')}）`);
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
    else if (r.note === '没有 fingerprint.json') console.log('  ⏳ ' + env + ' 是新环境，指纹文件要等它第一次启动后才生成，窗口尺寸下次启动再统一');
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

/**
 * 台账 + 节点清单的内存副本：这一轮新建环境共用一份，
 * 免得每个环境都去磁盘读一遍、还读到彼此没提交的中间态。
 */
let proxyPlan = null;
let proxyTouched = false;

function loadProxyPlan() {
  const ticket = readAssign(APP_DATA);
  const nodeDoc = readNodes(APP_DATA);
  const nodes = Array.isArray(nodeDoc?.nodes) ? nodeDoc.nodes : [];
  const slots = Array.isArray(ticket?.slots) ? ticket.slots : [];
  return {
    nodes,
    slots,
    usedPorts: new Set(slots.map((s) => Number(s.port)).filter(Boolean)),
    usedNodeIdx: new Set(slots.map((s) => Number(s.nodeIndex)).filter((n) => Number.isInteger(n) && n >= 0)),
  };
}

/**
 * 给新环境分一条**自己的**本地端口 + **自己的** SK5 出口。
 *
 * 为什么不能只算端口号（2026-12-03 事故）：
 *   xray 一启动就把 1080–1207 全开满监听，`portListening` 对每个端口都返回 true，
 *   所以「端口在听」根本证明不了「这条端口能出网」——真正的开关是台账里有没有登记。
 *   台账没登记的端口在 routing 里是 `block`，连上去立即 RST，浏览器报 NS_ERROR_NET_RESET。
 *
 * 所以这里必须两头都挑：端口挑台账里没用的，节点挑没被别的环境占的，
 * 挑完先记账，建完环境再统一提交 + 重启内核（见 commitProxyPlan）。
 */
async function allocateProxy(envName = '') {
  if (!proxyPlan) proxyPlan = loadProxyPlan();
  const { nodes } = proxyPlan;
  if (!nodes.length) {
    throw new Error('还没有 SK5 清单（去「SK5」页粘一条）：一条环境必须一条出口，不能共用');
  }
  const freeIdx = nodes.findIndex((_, i) => !proxyPlan.usedNodeIdx.has(i));
  if (freeIdx < 0) {
    throw new Error(
      `SK5 已经全部分完了（共 ${nodes.length} 条，${proxyPlan.slots.length} 个环境在用）：`
      + '再建环境要先补 SK5 清单，或者删掉不用的账号把出口释放回来',
    );
  }
  const port = ENGINE_PORTS.find((p) => !proxyPlan.usedPorts.has(p));
  if (!port) {
    throw new Error(
      `本地端口池用满了（${ENGINE_PORTS[0]}–${ENGINE_PORTS[ENGINE_PORTS.length - 1]}，共 ${ENGINE_PORTS.length} 条）：先删掉不用的环境`,
    );
  }
  proxyPlan.usedNodeIdx.add(freeIdx);
  proxyPlan.usedPorts.add(port);
  proxyPlan.slots.push({ env: envName, port, nodeIndex: freeIdx });
  proxyTouched = true;
  const n = nodes[freeIdx];
  console.log(`  🔌 ${envName || '新环境'} → 本地端口 ${port} · SK5 #${freeIdx + 1} ${n.host}:${n.port}`);
  allocatedProxies.push(proxyUrl(port));
  return proxyUrl(port);
}

/**
 * 新建环境全部建完后一次性提交：写台账 → 重启内核 → 逐条实测出口 IP
 * → 不通的自动换节点重试（最多 3 轮）。
 *
 * 为什么攒到最后一次性重启：xray 没有热重载，每次重启都会把所有隧道断 2–3 秒。
 * 建 5 个环境就重启 5 次，等于把机器折腾 15 秒，还可能把刚起来的浏览器连接打断。
 *
 * 为什么还要「自动换节点」：清单里的节点是会过期的（订阅到期/机房 IP 被平台拉黑）。
 * 12-02 那轮 34 条节点里有 13 条对应的端口是死的 —— 挑到死节点就白跑一个号。
 * 现在实测不通就换下一条还空着的节点重来，换到能出网为止，换不动才放弃。
 */
async function commitProxyPlan(created = []) {
  if (!proxyTouched || !proxyPlan) return { ok: true, verified: [] };

  /**
   * 2026-12-07 关键修复 ①：**先找到内核再杀，顺序不能反**。
   *
   * 1.13.37 事故：直接 `taskkill /IM xray.exe /F` 把内核杀了，之后才发现
   * `resolveXrayBin()` 返回空 → 抛错 → 内核没起来 → **全机器环境的代理一起断掉**，
   * 比原来的 NS_ERROR_NET_RESET 严重得多。现在解析不到就抛错，一个进程都不杀。
   *
   * 关键修复 ②（复审 2026-12-07 第 5 条）：改用 `resolveXrayBinForScript(ROOT)`，
   * 它按「脚本自己住在哪」推三种布局；不再传 `resourcesPath: ROOT/..`
   *（开发模式下那是整个工作区根 `F:\summer\vs-code`，并列项目里冒出同名 bin 就会跑错内核）。
   */
  const xrayBin = resolveXrayBinForScript(ROOT);
  if (!xrayBin) {
    throw new Error('找不到代理内核 xray.exe（已放弃重启，现有代理没被动过）');
  }

  const restart = async (slots = proxyPlan.slots) => {
    /**
     * 2026-12-03 关键修复：从脚本里重启内核，光调 restartEngine 是**无效**的。
     *
     * `stopEngine()`（src/proxy/engine.js:536-540）只看模块级的 `child` —— 那个变量
     * 只在「本进程 spawn 过 xray」时才非空。xray 是 Electron 主进程 spawn 的，
     * 脚本是新进程，`child` 恒为 null，stopEngine 直接 `return { ok: true }`，一个都没杀。
     * 接着 startEngine 去 bind 1080–1207，全被老进程占着，
     * 报 `bind: Only one usage of each socket address` 后立刻退出（code=4294967295）。
     *
     * 结果：台账改了、config.json 重写了，**运行中的 xray 用的还是老配置** ——
     * 新环境分的端口在内存里仍是 block，浏览器照样 NS_ERROR_NET_RESET。
     * 所以必须按进程名杀，不依赖 pid 文件（那个文件经常不存在）。
     */
    const k = spawnSync('taskkill', ['/IM', 'xray.exe', '/F'], {
      windowsHide: true, timeout: 20000, encoding: 'utf8',
    });
    const ktxt = `${k.stdout || ''}${k.stderr || ''}`.trim();
    if (/SUCCESS|成功/.test(ktxt) || k.status === 0) {
      console.log('  🔪 已停掉旧代理内核，等端口释放…');
    }
    await new Promise((r) => setTimeout(r, 1800)); // 等 Windows 真正释放 1080–1207
    const rr = await restartEngine({
      dataDir: APP_DATA,
      bin: xrayBin,
      ports: ENGINE_PORTS,
      nodes: proxyPlan.nodes,
      slots,
    });
    if (!rr.ok) throw new Error(`代理内核重启失败：${rr.message}`);
    await new Promise((r) => setTimeout(r, 2000)); // 等 inbound 真正起来
  };

  const probeAll = async (envs) => {
    const targets = envs
      .map((env) => {
        const slot = proxyPlan.slots.find(
          (s) => String(s.env).toUpperCase() === String(env).toUpperCase(),
        );
        return slot ? { env, slot } : null;
      })
      .filter(Boolean);
    // 并发探，5 条一起测大约 3–15 秒；串行的话最坏 75 秒
    const rs = await Promise.all(
      targets.map((t) => probeExitIp(t.slot.port, { timeout: 15000 })),
    );
    return targets.map((t, k) => ({
      env: t.env,
      port: t.slot.port,
      nodeIndex: t.slot.nodeIndex,
      ip: rs[k].ok ? rs[k].ip : '',
      error: rs[k].ok ? '' : rs[k].error,
    }));
  };

  /**
   * 复审 2026-12-07 第 2 条：**台账必须先备份再写**。
   * `saveAssign` 原来写在 `taskkill` 之前，restart 一失败就变成「台账已是新端口、
   * 内核已被杀、旧 slots 没留底」—— 回滚无从下手，全机环境一起没代理。
   * 现在留底，失败时回写旧台账并按旧台账把内核拉回来。
   */
  let oldSlots = [];
  try { oldSlots = readAssign(APP_DATA)?.slots || []; } catch (_) { oldSlots = []; }

  saveAssign(APP_DATA, { slots: proxyPlan.slots });
  console.log(`  💾 SK5 台账已写入（共 ${proxyPlan.slots.length} 条），重启代理内核让路由生效…`);
  try {
    await restart();
  } catch (e) {
    try { saveAssign(APP_DATA, { slots: oldSlots }); } catch (_) { /* 台账回滚失败也要继续救内核 */ }
    const back = await restartEngine({
      dataDir: APP_DATA,
      bin: xrayBin,
      ports: ENGINE_PORTS,
      nodes: proxyPlan.nodes,
      slots: oldSlots,
    }).catch((x) => ({ ok: false, message: String((x && x.message) || x) }));
    console.log(
      `  ↩️ 台账已回滚到 ${oldSlots.length} 条；`
      + (back.ok ? '旧内核已拉回，现有环境代理正常' : `旧内核也没拉起来：${back.message}`),
    );
    throw e;
  }

  let verified = await probeAll(created);
  let round = 0;
  while (round < 3 && verified.some((v) => !v.ip)) {
    round += 1;
    const spare = proxyPlan.nodes
      .map((_, i) => i)
      .filter((i) => !proxyPlan.usedNodeIdx.has(i));
    if (!spare.length) {
      console.log('  ⚠️ 已经没有空闲节点可换了，剩下的先按现状跑（大概率打不开登录页）');
      break;
    }
    let swapped = 0;
    for (const b of verified.filter((v) => !v.ip)) {
      const idx = spare.shift();
      if (idx === undefined) break;
      const slot = proxyPlan.slots.find(
        (s) => String(s.env).toUpperCase() === String(b.env).toUpperCase(),
      );
      if (!slot) continue;
      const oldIdx = Number(slot.nodeIndex);
      if (Number.isInteger(oldIdx) && oldIdx >= 0) proxyPlan.usedNodeIdx.delete(oldIdx);
      proxyPlan.usedNodeIdx.add(idx);
      slot.nodeIndex = idx;
      const n = proxyPlan.nodes[idx];
      console.log(
        `  ↻ 第 ${round} 轮换节点：${b.env} 端口 ${slot.port} → SK5 #${idx + 1} ${n.host}:${n.port}`,
      );
      swapped += 1;
    }
    if (!swapped) break;
    saveAssign(APP_DATA, { slots: proxyPlan.slots });
    await restart();
    verified = await probeAll(created);
  }

  for (const v of verified) {
    if (v.ip) {
      console.log(`  ✅ ${v.env} 出口 ${v.port} · SK5 #${v.nodeIndex + 1} → ${v.ip}`);
    } else {
      console.log(`  ❌ ${v.env} 出口 ${v.port} 实测不通：${v.error}`);
    }
  }
  return { ok: true, verified };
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
async function waitHumanStep(page, kit, env, maxSeconds, what, still, onTick) {
  console.log('');
  console.log(`  ⏸️ 需要你手动做一步：${what}`);
  console.log('     浏览器窗口已打开（如果没看到请点任务栏的 Camoufox），做完我自动接着走。');
  console.log(`     最多等 ${Math.round(maxSeconds / 60)} 分钟；不想等就关掉窗口，我会跳过这个号。`);
  console.log('');
  const started = Date.now();
  let lastHint = 0;
  let lastTickHint = '';
  try {
    while (Date.now() - started < maxSeconds * 1000) {
      await sleep(3000);
      // 2026-12-02：人工这步可能等 5 分钟，期间点了中止要立刻停，不能傻等到超时
      if (cancelRequested()) throw new Error('收到中止请求（界面点了中止）');
      const st = await kit.items();
      /**
       * 2026-12-06 深夜新增 onTick：每 3 秒让调用方看一眼页面。
       * 以前人工填码期间脚本是瞎等的 —— 码填错了、码过期了都不知道，
       * 老板只能一路填到 5 分钟超时，还把账号的验证码尝试次数耗在错误码上。
       */
      if (onTick) {
        let hint = '';
        try { hint = await onTick(st); } catch (_) {}
        if (hint && hint !== lastTickHint) { lastTickHint = hint; console.log(`     ${hint}`); }
      }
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
/** 「6 位码 / 验证码」输入框的占位文字特征（TikTok 把提示写在这里，不在正文） */
const CODEBOX_RE = /6[- ]?digit|verification code|enter the code|code sent to|验证码/i;
/**
 * 2026-12-06 深夜修（老板：「我故意等好久才输入确认验证码」）——
 * **「这步做完了没」不能只看地址栏。**
 *
 * 老判据只有 URL：只要还挂在 /login|/verify|/challenge|/passport 就一直等。
 * 但 TikTok 是单页应用，**验证码填对了地址栏常常原地不动**，页面内部已经切成登录态了。
 * 于是人工明明做完了，脚本还在傻等，5 分钟到点报「没等到完成」—— 老板看到的就是「又失败了」。
 *
 * 新判据：URL 还在验证页 **且** 页面上还有验证控件（6 位码框 / 密码框）才算没做完。
 * 控件消失 = 这步过完了，立刻往下走。
 * 停下时本来就没有输入框的页面（点按钮式的「可疑活动」页）没控件可看，退回只看 URL。
 */
const makeStill = (st0) => {
  const boxes0 = (st0 && st0.inputs) || [];
  const hadBox = boxes0.some((i) => CODEBOX_RE.test(String(i.ph || ''))) || boxes0.some((i) => i.type === 'password');
  if (!hadBox) return stillOnVerifyPage;
  return (st) => {
    if (!stillOnVerifyPage(st)) return false;
    const boxes = (st && st.inputs) || [];
    const hasCode = boxes.some((i) => CODEBOX_RE.test(String(i.ph || '')));
    const hasPw = boxes.some((i) => i.type === 'password');
    return hasCode || hasPw;
  };
};

/**
 * 页面可读文字的全集：正文 + URL + **输入框 placeholder** + 按钮文字。
 *
 * 2026-12-06 TK12 事故的核心教训：TikTok 把「Enter 6-digit code」写在输入框的 placeholder 上，
 * 不在 document.body 的文本里。所有「这页是什么页」的判断只要只读正文，就会对验证码页瞎掉，
 * 进而落到下面「重置密码页 / 停在登录表单」那些兜底分支里，把一次成功的登录判死。
 * 凡是判页面性质的地方，一律用这个函数，别再单独拼 st.text。
 */
const pageText = (st) => [
  String(st.text || ''),
  String(st.url || ''),
  ...(st.inputs || []).map((i) => String(i.ph || '')),
  ...(st.items || []).map((i) => String(i.t || '')),
].join(' ')
  .replace(/\s+/g, ' ');

/**
 * 登录成功后**留在窗口里养一会儿**（默认 30 秒）。
 *
 * 老板 2026-12-04 原话：「账号登陆了，你怎么秒关闭了呢，我都没看到账号是什么样子，
 * 应该养号 30s 钟再关闭，看几个视频点几个赞，随时我可以手动关闭。」
 *
 * 规则：
 *  · 先打开**这个号自己的主页**（让他看到真的是这个号），再看推荐流、点 1~3 个赞、翻几条；
 *  · 任何一步失败只记日志，**绝不改登录结果**（登录已经成功了）；
 *  · 用户随时能关浏览器窗口 / 点界面「中止」→ 立刻收尾，不判失败；
 *  · 总计 `seconds` 秒预算，到点自己关（由 loginEnv 的 finally 关环境）。
 */
async function postLoginWarmup(page, env, seconds, username) {
  const secs = Math.max(0, Math.round(Number(seconds) || 0));
  if (!secs) return null;
  const out = { seconds: secs, used: 0, videos: 0, likes: 0, note: '' };
  const t0 = Date.now();
  const endAt = t0 + secs * 1000;
  const left = () => Math.max(0, Math.ceil((endAt - Date.now()) / 1000));
  const gone = (e) => /closed|Target closed|Execution context|not defined|destroyed|disconnected/i.test(String((e && e.message) || e));
  console.log(`\n  🧖 登录后养号 ${secs} 秒（看视频 + 点赞；想早点结束就关掉浏览器窗口，或点界面「中止」）`);

  /** 读当前播放的这条 + 点赞按钮（坐标和是否已赞） */
  const READ = () => {
    const vids = [...document.querySelectorAll('video')].filter((v) => {
      const r = v.getBoundingClientRect();
      return r.width > 200 && r.height > 200 && r.bottom > 0 && r.top < innerHeight;
    });
    let like = null;
    for (const el of document.querySelectorAll('[data-e2e="like-icon"]')) {
      const r = el.getBoundingClientRect();
      const cx = r.x + r.width / 2;
      const cy = r.y + r.height / 2;
      if (cx > 0 && cx < innerWidth - 20 && cy > 0 && cy < innerHeight && r.width > 8) {
        like = { cx: Math.round(cx), cy: Math.round(cy), pressed: el.getAttribute('aria-pressed') === 'true' };
        break;
      }
    }
    const a = document.querySelector('[data-e2e="recommend-list-item-container"] a[href*="/video/"]');
    return {
      playing: vids.length ? !vids[0].paused : false,
      count: vids.length,
      like,
      key: a ? String(a.getAttribute('href') || '').slice(0, 60) : '',
    };
  };

  try {
    // ① 先看自己的主页：老板要的是「我得看到账号是什么样子」
    if (username) {
      await page.goto(`https://www.tiktok.com/@${encodeURIComponent(String(username).replace(/^@/, ''))}`, { waitUntil: 'commit' })
        .catch(() => { /* 主页打不开不算失败，接着刷推荐流 */ });
      await page.waitForTimeout(5000);
      console.log(`  👤 已打开账号主页：@${username}（${left()} 秒后自己收尾）`);
    }

    // ② 推荐流：看几条、点几个赞
    await page.goto('https://www.tiktok.com/foryou?lang=en', { waitUntil: 'commit' }).catch((e) => {
      if (!/interrupted by another navigation|NS_BINDING_ABORTED|NS_ERROR_ABORT/i.test(String(e.message))) throw e;
    });
    await page.waitForTimeout(5000);

    let lastKey = '';
    let lastLikeAt = 0;
    while (Date.now() < endAt) {
      if (cancelRequested()) { out.note = '界面点了中止'; break; }
      let st;
      try {
        st = await page.evaluate(READ);
      } catch (e) {
        if (gone(e)) { out.note = '窗口被关掉了'; break; }
        st = null;
      }
      if (st && st.key && st.key !== lastKey) {
        lastKey = st.key;
        out.videos += 1;
        console.log(`  👀 第 ${out.videos} 条：${st.key}（剩 ${left()}s${st.playing ? '，正在播' : ''}）`);
      }
      // 点赞：最多 3 个，两次间隔 ≥ 6 秒，本来就赞过的跳过
      if (st && st.like && !st.like.pressed && out.likes < 3 && Date.now() - lastLikeAt > 6000) {
        lastLikeAt = Date.now();
        try {
          await page.mouse.move(st.like.cx, st.like.cy);
          await sleep(180 + Math.round(Math.random() * 320));
          await page.mouse.click(st.like.cx, st.like.cy);
        } catch (e) {
          if (gone(e)) { out.note = '窗口被关掉了'; break; }
        }
        await page.waitForTimeout(1600);
        const after = await page.evaluate(READ).catch(() => null);
        if (after && after.like && after.like.pressed) {
          out.likes += 1;
          console.log(`  👍 点了第 ${out.likes} 个赞`);
        } else {
          console.log('  …这个赞没确认到变化，跳过（不重试，怕点重）');
        }
      }
      // 看 6~9 秒再往下翻
      await page.waitForTimeout(6000 + Math.round(Math.random() * 3000));
      if (Date.now() >= endAt) break;
      try {
        await page.keyboard.press('ArrowDown');
      } catch (e) {
        if (gone(e)) { out.note = '窗口被关掉了'; break; }
      }
      await page.waitForTimeout(1500);
    }
  } catch (e) {
    out.note = String((e && e.message) || e).split('\n')[0];
    if (gone(e)) out.note = '窗口被关掉了';
  }

  out.used = Math.round((Date.now() - t0) / 1000);
  console.log(`  ✅ 登录后养号结束（${out.used}s · 看 ${out.videos} 条 · 赞 ${out.likes} 个${out.note ? ` · ${out.note}` : ''}）`);
  return out;
}

async function loginEnv(env, acct) {
  const res = {
    env, username: acct.username, ok: false, step: 'launch',
    startedAt: new Date().toISOString(), shots: [], note: '',
  };
  // 2026-12-02：留住原始账号行，失败时用来生成「重试文件」（只给程序用，不写进报告）
  res._acct = acct;
  const t0 = Date.now();
  console.log(`\n──── ${env} ← ${acct.username} ────`);

  /**
   * ② 空密码的号**在开浏览器之前**就跳过。
   *
   * 2026-12-15 现场：TK15（demo_handle_tk15）账号文件里密码是空字符串，脚本照样开浏览器、
   * 等登录页、填用户名、点 Log in，白等几分钟才失败，还占掉一个号的重试额度。
   * 空密码根本没有可跑的东西 —— 这个号只能靠扫码（`--qr`）或已经登录好的 cookie。
   *
   * 不记账：`no-password` 不是「试过没成」，记进 login-failures.json 会把这个号
   * 推到「已连续失败 3 次」冷却，老板只会以为账号有问题。
   * 扫码模式走 `runQrMode` / `loginEnvQr`，不经过这里，所以不会被这条误拦。
   */
  if (!String(acct?.password ?? '').trim()) {
    console.log('  ⏭️ 这个号没有密码（只能靠扫码或已登录的 cookie），跳过');
    res.step = 'no-password';
    res.note = '账号文件里密码为空 —— 未开浏览器，直接用 --qr 扫码登录或恢复已登录 cookie';
    return res;
  }

  /**
   * 2026-12-06 老板反馈「点登录后浏览器窗口没在最前面，被挡住了看不到」。
   *
   * `openFoxPage` 的窗口策略是按「任务要不要人看」分的（foxpw.js:440-449）：
   * 后台模式开着时，**不传 visible 就 park 到屏幕外** —— 用户名密码登录一直没传，
   * 所以窗口被停到 (-32000,-32000)，界面上看不见（扫码那条路 1437 行传了，所以能看到）。
   *
   * 登录必须传 visible：老板要看着它填表、要判断有没有弹人机验证，
   * 窗口藏起来等于把出错信息一起藏了。扫码登录同理（1437 行已有）。
   */
  const { page } = await openFoxPage(env, API, { visible: true });
  const kit = makeKit(page, env);

  try {
    await page.setDialogPolicy('pre');

    // 1) 登录页（若还登着旧号，先退出）
    res.step = 'open-login';
    /**
     * 2026-12-03 新增：打开登录页**之前**先确认这个环境的出口真能出网。
     *
     * 12-02 那轮 TK13–TK16 每个号都在 9–23 秒内死在 `Page.goto: NS_ERROR_NET_RESET`，
     * 根因是这几个端口在 xray 路由里是 block（台账没登记）。当时的流程是
     * 「起浏览器 → 等 6 秒 → 失败 → 关浏览器」，一圈白跑还占一个号的重试额度。
     *
     * 现在先花 1–3 秒探一次出口 IP：不通就直接判「代理不通」，错误里带上端口和原因，
     * 一个浏览器窗口都不用开；通了顺手把出口 IP 打进日志，出问题时可回溯是哪个节点。
     */
    {
      const slot = (Array.isArray(proxyPlan?.slots) ? proxyPlan.slots : readAssign(APP_DATA).slots || [])
        .find((s) => String(s && s.env).toUpperCase() === String(env).toUpperCase());
      const portNum = Number(slot && slot.port) || 0;
      if (portNum) {
        const ex = await probeExitIp(portNum, { timeout: 10000 });
        if (!ex.ok) {
          throw new Error(
            `代理不通（本地端口 ${portNum}）：${ex.error}`
            + ' —— 去「SK5」页换一条节点，或把这条节点从清单里删掉',
          );
        }
        console.log(`  🌐 出口 ${portNum} → ${ex.ip}`);
      }
    }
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
      // 2026-12-06：8 秒对 TikTok 太短了 —— 它这一步会去发邮件，慢的时候十几秒才出验证码框。
      // 等不够就判「没变化」→ 又点一次 → 平台把这当成连续失败，直接把号推到风控。真实事故见 TK12。
      await page.waitForTimeout(attempt === 1 ? 14000 : 6000);
      st = await kit.items();
      const after = `${st.url}|${st.inputs.map((i) => i.type).join(',')}`;
      res.shots.push(await kit.shot(`after-submit-${attempt}`));
      /**
       * 提交生效的判据不能只看「URL 或输入框类型变了」。
       * 有时候页面结构没变（还是同一个登录表单），但已经切到「Enter 6-digit code」——
       * 这时再点一次 Log in 等于把刚发出去的验证码作废、还可能触发风控。
       *
       * 2026-12-06 第二次修：原来只测 st.text —— 但 TikTok 的 `Enter 6-digit code`
       * 写在**输入框 placeholder** 里，不在页面正文，所以这条一次都没命中过（TK12 又点了一次）。
       * 现在把 inputs 的 placeholder 和可点元素文字一起拼进来判断。
       */
      const movedToVerify = /6[- ]?digit|verification code|verify your|check your (email|inbox)|unusual activity|suspicious|challenge|captcha/i.test(
        pageText(st),
      );
      if (after !== before || movedToVerify) break;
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
       * 2026-12-06 新增（老板：「强制登陆报失败…我想手动点忘记密码 邮箱重置来登陆」）：
       * TikTok 对「密码连错 / 判定登录异常」的号会把登录直接导向「重置密码」页（页面出现 Reset password）。
       * 以前这种页面会一路走到下面「N 轮没变化」再抛一个看不懂的错（TK18 2026-12-06 就是这样），
       * 用户以为是按钮没点对，实际是平台要求改密码。
       * 认出来单独报，并说清窗口有没有留给他。
       */
      /**
       * 「重置密码页」识别（2026-12-06 修：之前把**普通登录页**也判成了重置页）。
       *
       * 事故：TK12 第一次点 Log in 后页面进入「Enter 6-digit code」验证码步骤，
       * 老板正准备去邮箱拿码，脚本却报 need-reset 把号判死、还顺手触发了抓资料抢走窗口。
       * 原因：原判据 `/reset (your )?password|forgot password|重置密码/` 里的 `forgot password`
       * 是**所有登录页都有的那个小链接**（"Forgot password?"），于是每一轮都命中，
       * 登录页在第一轮就被当成重置页。
       *
       * 新判据三条同时满足才算真重置页：
       *   ① 出现 "reset (your )?password" 或「重置密码」（**去掉** forgot password 这个干扰项）
       *   ② 页面上**没有密码输入框** —— 登录/验证码页一定有，重置流程第二步才会没
       *   ③ 页面没有登录表单按钮（Log in / Continue）
       * ②③ 是防误判的主闸门：只要还看得见密码框，就说明你还在登录流程里，别打断你。
       */
      /**
       * ⚠️ 顺序纪律（2026-12-06 TK12 事故定下的）：**先认「这页在等人」，再判失败**。
       *
       * 原来这段在 bad-password 之后、`sameSig`（两轮没变化就抛错）之后，
       * 结果是 —— 只要验证码页两轮 URL/输入框没变，脚本就在你填码的时候先抛
       * 「提交后页面 N 轮没变化」；再往后才轮到「要收验证码」的分支，永远轮不到。
       * 现在把「验证页识别」提到最前，命中就停下来等人，绝不进任何失败分支。
       */
      const bodyL = pageText(st);
      const boxes = await page.evaluate(() => document.querySelectorAll('input[maxlength="1"]').length);
      const needEmail = /check your (email|inbox)|verify your email|email (verification|code)|code (was )?sent to (your )?(email|inbox)|we sent.*(code|email)|确认邮箱|邮箱验证/i.test(bodyL)
        || (/enter (the )?(6[- ]digit|verification )?code|6[- ]digit code|verification code/i.test(bodyL)
          && /@|email|inbox|sent to/i.test(bodyL))
        // 兜底：有「6 位码」输入框且不是 2FA 页 —— 无论正文怎么写，平台就是等你填码
        || (/6[- ]?digit|verification code|enter the code/i.test(bodyL) && !/authenticator|2-step|2 Factor|2sv/i.test(bodyL));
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
        /**
         * 2026-12-06 深夜新增：填码期间每 3 秒看一眼有没有「码不对 / 码过期」。
         * 以前这两句完全不认，老板填错了脚本一声不吭，只能等 5 分钟超时，
         * 中间还把账号的验证码尝试次数耗在错码上（错多了会锁）。
         */
        const codeErrTick = async () => {
          try {
            const t = String(await page.evaluate(() => (document.body.innerText || '').toLowerCase()) || '').slice(0, 4000);
            if (/code (has )?expired|expired code|验证码已(经过期|过期)/.test(t)) return '⚠️ 验证码过期了 —— 点 Resend code 重新发一个再填';
            if (/incorrect code|code (is )?(invalid|incorrect)|invalid verification code|wrong code|验证码(错误|不正确)/.test(t)) return '⚠️ TikTok 说这一步的码不对 —— 重新填一次（别拖到过期）';
          } catch (_) {}
          return '';
        };
        const done = await waitHumanStep(page, kit, env, CAPTCHA_WAIT, what, makeStill(st), codeErrTick);
        if (!done) throw new Error(`${what} —— ${CAPTCHA_WAIT} 秒内没等到完成（窗口已留给你，补完可以 --only ${env} 单独重跑）`);
        await page.waitForTimeout(2000);
        st = await kit.items();
        continue;
      }

      const hasPwBox = st.inputs.some((i) => i.type === 'password');
      const hasLoginBtn = st.items.some((i) => /^(Log in|Continue)$/i.test(String(i.t || '').trim()));
      /**
       * 2026-12-06 第二次修（TK12 现场）：页面上有「6 位验证码」输入框（文案在 placeholder 里）
       * 就说明平台正在等你填码 —— 这时候**任何**失败分支都不许进。
       * 上一版留着 `!hasPwBox && !hasLoginBtn` 两道闸门，但 TikTok 的验证码页把密码框换成隐藏、
       * 按钮文字也不在 items 里，两道闸门都放行，于是又判了一次 need-reset，老板填码填了个寂寞。
       */
      const hasCodeBox = st.inputs.some((i) => /6[- ]?digit|verification code|enter the code|验证码/i.test(String(i.ph || '')));
      /**
       * 密码含平台不接受的特殊字符（2026-12-06 TK13 现场）。
       *
       * 现象：TikTok 登录页原地报 `Invalid special character`，URL 还在 /login，
       * 有密码框、有 Log in 按钮。旧判定链里没有这条，于是落到「重置密码页」分支：
       * 报 need-reset + 提示老板去走邮箱重置密码 —— 而真因是密码末尾有个全角 `！`（U+FF01，
       * 中文输入法打 `!` 出来的就是这个），和密码对不对毫无关系，重置多少次都没用。
       *
       * 必须排在 need-reset 之前：这条是**表单校验没通过**，页面根本没提交成功，
       * 不属于任何「平台要你改密码 / 要你填码」的流程。
       */
      const invalidChar = /invalid special character|special characters? (are|is) not (allowed|supported)|only (letters|numbers|alphanumeric)|please (only )?use (letters|numbers)/i.test(bodyL);
      if (invalidChar) {
        res.step = 'bad-charset';
        throw new Error(
          '密码/账号里有 TikTok 不接受的字符（最常见是全角标点：！？，。、）—— '
          + '不是密码错，也不是要你重置密码。去行尾「⋯ → 改凭据」把密码里的中文标点换成英文半角再登'
          + '（1.13.32 起保存凭据时会自动换，这条是历史数据才会出现）',
        );
      }
      if (/reset (your )?password|重置密码/i.test(pageText(st))
        && !/incorrect password|password you entered is incorrect/i.test(body)
        && !hasPwBox
        && !hasLoginBtn
        && !hasCodeBox) {
        res.step = 'need-reset';
        res.needHuman = true;
        res.shots.push(await kit.shot('need-reset'));
        bringBrowserToFront();
        throw new Error(
          'TikTok 把这次登录导向了「重置密码」（密码连错或判定登录异常，不是你没点对）—— '
          + (KEEP_ON_FAIL
            ? '窗口已保留：在里面点 Reset password 走邮箱验证码重置，重置完把新密码填进界面行尾「⋯ → 改凭据」再点登录（软件里存的是旧密码，不更新会一直失败）'
            : '想手动重置就单独点这个号的「登录」（批量跑不会留窗口），失败后窗口会留给你'),
        );
      }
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
          const done = await waitHumanStep(page, kit, env, CAPTCHA_WAIT, '用手机验证器 App 填这 6 位码', makeStill(st));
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
        /**
         * ① 2FA 提交后**硬超时等待跳转**（原来只是一句 `waitForTimeout(9000)`，
         *    9 秒没跳就回到循环顶部继续轮询，轮询本身没有上限 ——
         *    2026-12-13 夜里 TK40 就是这么卡了 12 分钟，串行批全被拖死）。
         *
         * 现在：轮询 URL 离开 /login 一类验证页，最多 `AFTER_2FA_MS`（默认 90 秒）。
         *   · 跳走了 → break 回主循环，由主循环的判据决定 res.ok
         *   · res.ok 已经是 true（别的情况提前判成功）→ 直接走，不覆盖
         *   · 到点还没跳 → 截图 `2fa-timeout`、step 记 2fa-timeout、抛错走既有 catch 收尾
         */
        {
          const t2fa = Date.now();
          for (;;) {
            if (res.ok) break; // 已经判成功就绝不改写
            const href = await page.evaluate(() => location.href).catch(() => null);
            if (href && !stillOnVerifyPage({ url: href })) break; // 已经离开验证页
            const waited = Date.now() - t2fa;
            if (waited >= AFTER_2FA_MS) {
              const waitS = Math.round(AFTER_2FA_MS / 1000);
              res.step = '2fa-timeout';
              res.shots.push(await kit.shot('2fa-timeout'));
              console.log(`  ❌ 2FA 提交后 ${waitS} 秒没跳转（还停在 ${href || '未知页面'}）`);
              throw new Error(
                `2FA 提交后 ${waitS} 秒没跳转（还停在 ${href || '未知页面'}）`
                + ` —— 不再傻等，按失败收尾；要放宽就设 XNOWPOST_2FA_WAIT_MS=毫秒`,
              );
            }
            await page.waitForTimeout(1500);
          }
        }
        totpTried += 1;
        res.shots.push(await kit.shot('after-2fa'));
        continue;
      }

      /**
       * 登录成功判据（2026-12-06 深夜补第二条）。
       *
       * ① 地址离开 /login —— 常规情况
       * ② 地址还挂着 /login，但页面已经不是登录表单了（出现 For You / 关注 / 上传这些登录后才有的东西，
       *    同时看不到 Log in / Sign up / Forgot password）—— TikTok 是单页应用，登录后路由常常不切，
       *    老版只认地址，于是明明进去了还判「没登录成功」，白跑 6 轮。
       */
      const textNow = String(body || '');
      const looksLoggedIn = !/\/login/i.test(st.url)
        || (!/log ?in|sign ?up|forgot password|登录|注册/i.test(textNow)
          && /for you|following|upload|profile|推荐|关注|上传|发视频/i.test(textNow));
      if (looksLoggedIn) {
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

    // 读真 handle（登录用的是邮箱时，这里才能知道号叫什么）
    try {
      const handle = await readTkUsername(page);
      if (handle) {
        res.username = handle;
        console.log(`  🏷️ 读到用户名：@${handle}`);
      }
    } catch (_) { /* 读不到就算了，后面「抓资料」会补 */ }

    /**
     * 别秒关：先养一会儿（默认 30 秒，`--post-warmup 0` 关闭）。
     * 这一段自己吞掉所有异常，登录结果永远以已经拿到的 `res.ok` 为准。
     */
    if (POST_WARMUP > 0) {
      try {
        res.warmup = await postLoginWarmup(page, env, POST_WARMUP, res.username);
      } catch (e) {
        console.log(`  ⚠️ 登录后养号出错（不影响登录结果）：${String((e && e.message) || e).split('\n')[0]}`);
      }
    }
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
    /**
     * 2026-12-06 修（老板：「强制登陆报失败后，我想手动点忘记密码 邮箱重置来登陆，但是它又自己把窗口给我关了」）。
     *
     * 原来这里无条件 closeFoxPage —— 不管成功失败、哪怕用户正在这个窗口里手动操作，
     * 脚本一收尾就把浏览器掐掉，人连补救的机会都没有。同一个坑 2FA 分支（need-2fa-secret）
     * 早就在注释里承认过（「窗口留着，等用户用手机验证器 App 自己填」），但通用路径一直没修。
     *
     * 现在的规则：
     *   · 失败 + 带 --keep-on-fail（单号登录）→ **不关**，留给用户手动找回密码 / 换验证方式
     *   · 失败 + 批量（没这个参数）→ 照旧关掉，继续跑下一个，不留一堆窗口
     *   · 成功 → 照旧关（cookie 已核实写入，接着走备份）
     *   · 用户点中止 → 照旧关，别把人不要的窗口晾着
     *   · `bad-charset` 例外（2026-12-06 TK13）→ **关**。这种失败改的是凭据里的字符，
     *     窗口里什么都做不了，留着只是挡在屏幕上（老板：「并且浏览器窗口也没有关闭」）。
     */
    const keepForHuman = !res.ok && res.step !== 'cancelled' && res.step !== 'bad-charset' && KEEP_ON_FAIL;
    if (keepForHuman) {
      console.log('  🪟 窗口保留：可以在里面手动找回密码 / 换验证方式，弄好回界面点「刷新」');
    } else {
      try { await closeFoxPage(env, API); } catch (_) {}
    }
  }

  // 6) 关掉浏览器后核实 cookie + 备份
  if (res.ok) {
    /**
     * 2026-12-14 修（老板这轮 TK39 现场）：**核实登录态必须读 cookie 库，不能问内核 API**。
     *
     * 现场：`✅ 登录成功 → /foryou`、`🏷️ 读到用户名：@demo_handle_tk39`、养号 31 秒跑完，
     * 紧接着 `⚠️ 登录后没读到 sessionid cookie，判为失败` —— 明明登进去了被记成失败，
     * 界面继续显示「需登录」，账号库也不写 `pw=Y`。
     *
     * 根因不是「等得不够久」，是**问错了对象**：
     * 这行上面（1529-1534）已经把浏览器关了（`closeFoxPage`），而老实现走的是
     * `isLoggedIn()` → `foxExportCookies()` → 内核 API `GET /profiles/<env>/cookies`。
     * 环境已经停了，这个接口有时还能读到落盘文件、有时拿不到（取决于停止过程快慢），
     * **纯看运气** —— 这就是为什么同一批里大部分成功、个别被误判。
     * 靠多等几秒治不了，因为等得越久环境越是彻底停了。
     *
     * 现在：直接读 `cookies.sqlite` 的 `moz_cookies` 表（`src/login-state.js:checkLogin`），
     * 和界面 `accounts:list` 判「已登录/需登录」用的是**同一份数据、同一套口径**，
     * 不会再出现「脚本说失败、界面说成功」这种自相矛盾。
     * 内核 API 只在备份那一步用（它要的是完整 cookie 导出，不是判定）。
     */
    const COOKIE_TRIES = 8;
    let st = { state: 'unknown', session: 0 };
    for (let i = 0; i < COOKIE_TRIES; i++) {
      await sleep(1200);
      st = await checkLogin(env, { hostLike: '%tiktok%', label: 'TikTok' });
      if (st.state === 'in') {
        if (i > 0) console.log(`  ✔️ sessionid cookie 第 ${i + 1} 次读到（共等 ${((i + 1) * 1.2).toFixed(1)} 秒）`);
        break;
      }
      // unknown（库不存在/被占用）继续等；out 也继续等 —— 落盘可能是异步的
    }
    /**
     * 判定口径：
     *   · state==='in' → 登录成功（库里有 sessionid / sid_tt 这类凭证）
     *   · state==='unknown' → **不判失败**，按成功记账并写明「没核到，按成功算」
     *     理由：拿不准的时候判失败代价更大（老板会看到一个登好的号显示"需登录"，
     *     还可能重登一次引来异地登录风控）。宁可留一条 note 让人回看。
     *   · state==='out' → 库里确实没有凭证，判失败（这才是真失败）
     */
    res.cookieOk = st.state === 'in';
    res.cookieChecked = st.state;
    if (st.state === 'out') {
      res.ok = false;
      res.note = `登录后 cookie 库里没有 sessionid（读了 ${COOKIE_TRIES} 次 / 共 ${(COOKIE_TRIES * 1.2).toFixed(0)} 秒，cookies=${st.cookies}）`;
      console.log(`  ⚠️ 登录后 cookie 库里确实没有 sessionid（cookies=${st.cookies}），判为失败`);
    } else if (st.state === 'unknown') {
      console.log(`  ⚠️ 没能核实 cookie（${st.note || '库读不到'}）→ 按成功记账，回界面点「刷新状态」再看`);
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
      /**
       * 2026-12-13：用户名走守卫，其它字段照旧写。
       * 背景：这里原来是 `username: acct.username` 无条件覆盖，不查重 ——
       * 只要上游给错一个名字（配置抄错、页面读错），台账立刻出现两个环境同名，
       * 界面报「重复绑定」。守卫只拦用户名，密码/邮箱/2FA/地区跟重名无关，照写不误。
       */
      const g = guardUsernameWrite(old, env, acct.username, {
        platform: 'tiktok',
        source: acct.__source || 'login',
        // 账号文件是本机唯一真源、页面读的是真名，两者都可以改台账里的旧值；只拦「被别的环境占用」
        force: true,
      });
      if (!g.write && g.reason === 'dup') {
        console.log(`  ⛔ ${env} 的「${acct.username}」已被 ${(g.conflictWith || []).join('、')} 占用 → 名字不写，其余字段照写`);
      }
      old[env] = {
        username: g.write ? g.username : (old[env] && old[env].username) || '',
        email: acct.email || (old[env] && old[env].email) || '',
        // 密码/邮箱落盘是为了界面上能「小眼睛显示 + 点击复制」，
        // 文件在 %APPDATA%（不进 Git 仓库）。不想存就删掉这两个字段。
        password: acct.password || (old[env] && old[env].password) || '',
        emailPassword: acct.emailPassword || (old[env] && old[env].emailPassword) || '',
        // 地区（账号文件里那一列，如 gb）。TikTok 网页端不暴露地区，
        // 「拉取资料」脚本要靠这个字段回填显示，所以登录时就得存下来。
        region: acct.region || (old[env] && old[env].region) || '',
        /**
         * 2FA 密钥必须落盘（2026-12-12 补）：以前这里只写账号/邮箱/密码/地区，
         * 密钥只活在内存里 —— 于是同一批号下次退登录、或换 IP 触发二次验证时，
         * 界面里没有密钥可算码，只能人肉翻原始 txt 手算。
         * 用旧值兜底：调用方只传 username（登录后回写）时不能把已有密钥抹掉。
         */
        totpSecret: acct.totpSecret || (old[env] && old[env].totpSecret) || '',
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
    /**
     * 复审 P1-3（2026-12-14）：成功的号也要写清「cookie 核实过没有」。
     * `checkLogin` 拿不准时返回 `unknown`，我们按成功记账（理由见 1537 那段注释），
     * 但如果报告里看不出来，老板会以为「显示成功 = cookie 一定在库里」。
     * 这里明写一句，回头出问题能立刻定位是「没核实」还是「核实了确实没有」。
     */
    const cookieMark = r.ok && r.cookieChecked && r.cookieChecked !== 'in' ? '（cookie 未核实）' : '';
    const note = (r.note || (r.ok ? (r.url || '') : '')).slice(0, 60);
    L.push(`| ${r.env} | ${r.username} | ${r.ok ? '✅ 成功' : '❌ ' + (r.step || '失败')} | ${r.seconds ?? '-'}s | ${(note + cookieMark).slice(0, 70)} | ${shot} |`);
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
//    不是 @handle（真名 demo_legacy_handle）。唯一可靠的来源是 TikTok Studio 里那条指向自己主页的链接。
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

    // 2026-12-07 老板：「为什么没有 抓资料 养号」—— 扫码这条路只登不养。
    // batch 那条（见 :1433 附近）登录成功后一定会 postLoginWarmup 看视频+点赞 30 秒，
    // 扫码这条从写出来就漏了这一步。补在这里：必须在关窗之前，否则没有页面可操作。
    if (POST_WARMUP > 0) {
      console.log('  🧖 登录成功，先养一会儿号（' + POST_WARMUP + ' 秒：刷视频 + 点赞）');
      try {
        const w = await postLoginWarmup(page, env, POST_WARMUP, username);
        // 返回结构是 {seconds, used, videos, likes, note}，没有 fail 字段
        if (w) console.log(`  ✅ 养号完成：看了 ${w.videos} 条，点赞 ${w.likes} 个${w.note ? '（' + w.note + '）' : ''}`);
      } catch (e) {
        console.log('  ⚠️ 养号出错（不影响登录结果）：' + String((e && e.message) || e));
      }
    }

    // 备份 cookie：环境坏了/换机器时导入就能恢复，不用再扫码。
    // 刚跳转完立刻导出偶尔会失败（2026-10-24 TK11 那次就只留下一句警告、没落盘），
    // 所以重试 3 次，每次间隔 3 秒；还失败就明说「要补一次」。
    //
    // 2026-12-07 真机：3 次全挂，报 `{"detail":"Stop the browser before exporting cookies"}`
    // —— FoxProfile 导出 cookie 要求**先关掉浏览器**，而这里是浏览器还开着就导，
    // 每成功登录一个号都白丢一份备份。改成先关窗、等它真正释放，再导。
    await closeFoxPage(env, API).catch(() => {});
    await sleep(1800);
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
            // 多半是浏览器还没真正退出，再关一次、多等一会儿
            await closeFoxPage(env, API).catch(() => {});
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
    // 扫码加号 = 永远新建一个 TK 空环境。老板 2026-12-06 定的规则：
    // 「左侧选 TikTok，点扫码加号，一键创建 TK 新环境，打开扫码页，扫完走既定流程」。
    //
    // 以前这里会「先捡上次扫码中途关窗留下的空环境」，判据是 state 里没有 username。
    // 但 state 记录并不全，实测两次踩坑：
    //   ① 24 个环境里 23 个已登录，唯一没有账号记录的 YT01（YouTube 环境）被捡走，拿 YouTube 环境登 TikTok；
    //   ② 加了 TK 前缀过滤后，又捡到 TK01 —— 那是已经登录的老号环境，等于拿老号重新扫码。
    // 结论：靠 state 判断「这环境是不是空的」不可靠，一律新建，多建一个空环境的代价远小于误登老号。
    const fake = Array.from({ length: QR_COUNT }, (_, i) => ({ username: '__qr_' + nowStamp() + '_' + i }));
    for (const a of allocateAccountEnvs(fake, st, envNames, { prefix: 'TK', platform: 'tiktok' })) targets.push(a.env);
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
      const proxy = await allocateProxy(env);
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

  /**
   * 扫码加号建完环境必须**立刻提交 SK5 台账 + 重启内核**，否则 100% 必挂。
   *
   * 2026-12-06 血债：runQrMode 只调 allocateProxy() 拿了个「端口 + 节点号」，
   * 从来没调 commitProxyPlan()。结果：
   *   · proxy-nodes.json 里没有 TK15 → xray 配置里没有 1095 的出站规则
   *   · 台账页红字「1 个环境没用上 SK5：TK15」，xray 把它兜底到 0 号节点
   *   · 浏览器打开 tiktok 直接 `Page.goto: NS_ERROR_NET_RESET`（实测 1095 端口
   *     在听，但经它 curl 立即 000 / 7ms 被拒；直连反而 200）
   * batch 模式（主流程第 6 步）一直有这一步，扫码模式漏了 —— 两处逻辑必须一致。
   */
  if (created.length) {
    try {
      const rr = await commitProxyPlan(created);
      const bad = (rr.verified || []).filter((v) => !v.ip);
      if (bad.length) {
        // 复审 2026-12-07 第 3 条：出口不通还硬开浏览器，等于白跑一个号，
        // 而且用户只看到一句 NS_ERROR_NET_RESET，不知道是节点死了。直接停手。
        console.log(`\n  ❌ ${bad.length} 个环境出口不通：${bad.map((b) => `${b.env}(${b.port})`).join('、')}`);
        console.log('     没开浏览器，也没浪费这个号。去「SK5」页把死节点换掉，再点一次扫码加号。');
        return 1;
      }
      if ((rr.verified || []).length) {
        console.log(`  ✅ ${rr.verified.length} 个新环境出口全部实测通过`);
      }
    } catch (e) {
      console.log(`  ⚠️ 提交 SK5 台账/重启内核失败：${e.message}`);
      console.log('     这个环境大概率打不开扫码页，先去「SK5」页点一次「重新分配」再重扫。');
      return 1;
    }
  }

  const results = [];
  for (let i = 0; i < targets.length; i++) {
    /**
     * 复审 C（2026-12-14）：扫码模式以前**整轮不看中止信号** ——
     * 界面上点了「中止」，扫码这边还会一个个接着开窗口。跟主循环对齐，每号开始前看一次。
     */
    if (cancelRequested()) {
      console.log('  ⛔ 收到中止请求，不再开始新的扫码');
      break;
    }
    // 2026-12-14：同登录主循环，单个环境抛错不能拖死整批扫码（见 2331 行注释）
    let r;
    try {
      r = await loginEnvQr(targets[i]);
    } catch (e) {
      const msg = String((e && e.message) || e).slice(0, 200);
      console.log(`  ❌ ${targets[i]} 扫码过程中抛错：${msg}`);
      console.log(`  ↳ 已记为本号失败，继续后面 ${targets.length - i - 1} 个`);
      r = { env: targets[i], username: '', ok: false, step: 'env-error', note: msg, shots: [] };
    }
    results.push(r);
    /**
     * ③ 扫码失败/超时也要进失败台账（2026-12-15）。
     *
     * 以前扫码这条路（`--qr`，没有账号密码、靠手机扫二维码）失败或等超时**什么都不记**，
     * 老板第二天只看到「这个号没登上」，看不出是「扫了没过」还是「压根没扫」。
     *
     * step 语义：
     *   · `qr-fail`    —— 页面开了、也进到扫码页，但扫了没过（或二维码入口都找不到）
     *   · `qr-timeout` —— 压根没扫：等超时，或者窗口被人关掉了
     * 台账 key 用用户名；扫码拿不到用户名时退回环境名（`failKey` 只认 `username`）。
     * `env-error`（内核没起来）不算账号失败，和主循环口径一致，不记。
     */
    if (r.step !== 'cancelled' && r.step !== 'env-error') {
      const qrStep = /超时|窗口被关掉/.test(String(r.step || '')) ? 'qr-timeout' : 'qr-fail';
      if (!r.ok) console.log(`  📊 记入失败台账：${qrStep}（${r.env}）`);
      recordFailure({ username: r.username || r.env }, r.ok ? r : { ...r, step: qrStep });
    }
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
  const alloc = allocateAccountEnvs(rows, state, envNames, { prefix: 'TK', platform: 'tiktok' });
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
      /**
       * 2026-12-14：同一个坑的第二处 —— 预检也改成直读 cookie 库。
       * 老实现 `isLoggedIn()` 问内核 API，环境**没在跑**时这个接口时灵时不灵：
       * 读错就变成「已登录的号被当成没登录，又登一遍」—— 这正是异地重复登录的引信。
       * 直读 `cookies.sqlite` 与界面同一口径，环境停着也能读。
       */
      const st4 = await checkLogin(p.env, { hostLike: '%tiktok%', label: 'TikTok' });
      p.loggedIn = st4.state === 'in';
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
   * 2026-12-03 改：新建环境前的体检从「端口在不在听」换成「台账里还有几条没人用的 SK5」。
   *
   * 为什么换：xray 一启动就把 1080–1207 全开满监听，`portListening` 恒为 true，
   * 这个检查等于什么都没查 —— 12-02 那轮就是这样放过去了 1091–1094 四个黑洞端口。
   * 真正会挡路的是「节点不够分」和「端口池满了」，这两个现在提前拦下来，一个环境都不建。
   */
  if (toCreate.length) {
    const plan = loadProxyPlan();
    if (!plan.nodes.length) {
      console.log('\n  ❌ 要新建环境，但 SK5 清单是空的。');
      console.log('     去「SK5」页粘一条节点链接再跑 —— 现在停手，一个环境都没建。');
      process.exit(1);
    }
    const freeNodes = plan.nodes.length - plan.usedNodeIdx.size;
    const freePorts = ENGINE_PORTS.length - plan.usedPorts.size;
    if (freeNodes < toCreate.length || freePorts < toCreate.length) {
      console.log(`\n  ❌ 要新建 ${toCreate.length} 个环境，但只剩 ${freeNodes} 条空闲 SK5 / ${freePorts} 个空闲端口。`);
      console.log('     先补 SK5 清单，或者删掉不用的账号把出口释放回来。');
      console.log('     现在停手，一个环境都没建、一个号都没登。');
      process.exit(1);
    }
    console.log(`  🧮 待建 ${toCreate.length} 个环境，可用 ${freeNodes} 条 SK5 / ${freePorts} 个端口`);
  }
  if (!willRun.length) {
    console.log('  没有需要跑的环境，结束。');
    process.exit(0);
  }

  /**
   * 2026-12-12 新增：**开跑之前先把凭据落进账号库**。
   *
   * 以前只在这个号登录成功之后才 writeState —— 于是失败的那几个（TK26/TK27/TK28）
   * 在「账号」页显示「（未登记用户名）· 需登录」，老板看不到账号、也拿不到 2FA 密钥，
   * 只能回头翻原始 txt。凭据（账号/密码/地区/2FA 密钥）是老板给的静态资料，
   * 跟这一轮登不登得上没关系，本来就该先入库：失败了下次直接重跑，不用重新导入。
   *
   * 只写**环境已经存在**的；待建的要等建成功之后写（否则库里会冒出个不存在的环境）。
   */
  const acctByEnv = new Map();
  for (const p of plan) if (p.acct && p.acct.username) acctByEnv.set(p.env, p.acct);
  {
    const pre = {};
    for (const p of willRun) {
      const a = acctByEnv.get(p.env);
      if (a && p.exists) pre[p.env] = a;
    }
    const n = Object.keys(pre).length;
    if (n) {
      writeState(pre);
      console.log(`  📝 先把 ${n} 个待跑号的账号/密码/地区/2FA 写进账号库（登录失败也留着）`);
    }
  }

  // 6) 新建缺失环境（端口 + 节点都从台账里挑，建完统一提交）
  for (const env of toCreate) {
    try {
      const proxy = await allocateProxy(env);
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
      // 建出来就把凭据写进账号库：登录失败也不留空壳，下次直接重跑
      const acctOfEnv = acctByEnv.get(env);
      if (acctOfEnv) writeState({ [env]: acctOfEnv });
    } catch (e) {
      console.log(`  ⚠️ 新建环境 ${env} 失败: ${e.message}`);
    }
  }

  /**
   * 2026-12-03 新增：建完立刻提交台账并重启内核。
   *
   * 以前建完就撒手，台账里没有这些新环境，xray 就把它们的端口路由到 block ——
   * 浏览器打开登录页立即 RST（TK13–TK16 就是这么全灭的）。
   * 现在建完一次性写盘 + 重启 + 逐条实测出口 IP，通不了的当场点出来。
   */
  if (created.length) {
    try {
      const rr = await commitProxyPlan(created);
      const bad = (rr.verified || []).filter((v) => !v.ip);
      if (bad.length) {
        console.log(`\n  ⚠️ ${bad.length} 个环境出口不通：${bad.map((b) => `${b.env}(${b.port})`).join('、')}`);
        console.log('     这几个号照样会跑，但大概率卡在打开登录页（NS_ERROR_NET_RESET）。');
        console.log('     建议先去「SK5」页把死节点换掉，再重跑这一轮。');
      } else if ((rr.verified || []).length) {
        console.log(`  ✅ ${rr.verified.length} 个新环境出口全部实测通过`);
      }
    } catch (e) {
      console.log(`  ⚠️ 提交 SK5 台账/重启内核失败：${e.message}`);
      console.log('     新环境大概率打不开登录页，先去「SK5」页点一次「重新分配」再重跑。');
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
    /**
     * 2026-12-14 修：**单个环境抛错不许拖死整批**。
     *
     * 老板 12-14 现场：跑到第 8 个（TK36 demo_handle_tk36）时 camoufox 启动失败
     * （`Launch failed: Browser exited before it was ready`，见 foxpw.js:475），
     * 这一行直接抛到顶层 —— 后面 13 个号一个都没跑，`writeReport` / `writeState` /
     * `writeAppConfig` 全都没执行，界面看不到任何结论，只有一条 `未捕获错误`。
     *
     * 环境级故障（新环境首次启动、camoufox 偶发退出）本来就是**这一轮会遇到的正常情况**，
     * 必须记成这个号失败、接着跑下一个，而不是把整批作废。
     * 注意不能吞掉「中止」：cancelRequested 在循环开头判断，这里只兜环境异常。
     */
    let r;
    try {
      r = await loginEnv(p.env, p.acct);
    } catch (e) {
      const msg = String((e && e.message) || e).slice(0, 200);
      /**
       * 复审 P1-1（2026-12-14）：**别把「用户点了中止」记成环境故障**。
       * `openFoxPage` 在 try 里，中止发生时它会抛「中止请求」这类错；
       * 如果一律记成 env-error，报告和失败台账都说不清到底是谁的问题。
       */
      const aborted = cancelRequested() || /中止|abort/i.test(msg);
      console.log(`  ${aborted ? '⛔ 已中止' : '❌'} ${p.env} 登录过程中抛错：${msg}`);
      if (!aborted) console.log(`  ↳ 已记为本号失败，继续后面 ${total - i - 1} 个`);
      r = {
        env: p.env,
        username: p.acct.username,
        ok: false,
        step: aborted ? 'cancelled' : 'env-error',
        note: msg,
        shots: [],
        _acct: p.acct,
      };
    }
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
