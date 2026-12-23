/**
 * secure-store —— 数据文件的"透明加密"存取（纯逻辑，可被主进程 / 采集子进程共用）
 *
 * 为什么要有（2026-12-01）：
 *   `data/env-accounts.json` 存着 10 个账号的用户名/密码/邮箱密码/2FA 密钥，
 *   `data/proxy-nodes.json` 存 SK5 节点密码 —— 全是明文 JSON。
 *   客户把数据目录打包发人、传网盘、发工单附件，凭据就等于公开了。
 *
 * 为什么**不用** Electron `safeStorage`：
 *   ① 采集/代理跑在子进程里（`src/collector/index.js`、`src/proxy/engine.js`），
 *      子进程拿不到 Electron 的 app 对象，`safeStorage` 直接不可用；
 *   ② Windows 上 safeStorage 走 DPAPI，密钥**绑定当前机器+当前用户**：
 *      客户把数据目录拷到新电脑 = 全部凭据永久解不开，等于数据损坏；
 *      换 Windows 账号、重装系统（用户 SID 变）也一样废掉。
 *   我们要的是"数据目录拷走没用，但整机迁移（连同密钥）仍然能用"。
 *
 * 所以密钥独立成文件，放在**数据目录之外**的同级目录：
 *   <dataDir>            ← 客户会拷走 / 传网盘的东西
 *   <dataDir>/../.xnow-key/<keyId>.bin   ← 32 字节随机密钥，不跟数据一起走
 * 只拷 `<dataDir>` 出去 → 没有密钥 → 密文等于乱码；
 * 换机要迁移 → 走 `exportPlainBundle` / `importPlainBundle`（口令加密），
 * 或运维把 `.xnow-key` 与数据目录一起拷（明示"这两样一起才算一份"）。
 *
 * 文件格式（密文）：
 *   XNOWENC1: + base64( iv[12] + tag[16] + ciphertext )   算法 AES-256-GCM
 *   —— GCM 带认证标签，密文被改一个字节就会解密失败（不会读出半截脏数据）。
 *
 * 向后兼容是硬要求：磁盘上还躺着大量旧明文文件，读到明文必须照常解析；
 * 调用方下次 writeSecureJson 时它自然变成密文（无需一次性迁移脚本、无需停机）。
 *
 * 依赖：只用 node 内置模块（crypto/fs/path）。**不许**引第三方包、**不许**引 Electron，
 * 因为这个文件要能在裸 node 子进程里跑。
 *
 * 关于 `src/fs-atomic.js`：那份原子写实现是对的（tmp + rename + Windows EPERM 重试），
 * 但它 `import fs from 'fs-extra'` —— 第三方包，与本模块"零依赖"的约束冲突
 * （采集子进程打包时容易漏），所以这里内联一份等价实现，逻辑保持一致。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** 密文文件前缀：一眼能分辨新旧格式，也便于运维 grep */
export const ENC_PREFIX = 'XNOWENC1:';

const ALGO = 'aes-256-gcm';
const IV_LEN = 12;          // GCM 推荐 96 bit IV
const TAG_LEN = 16;         // GCM 默认认证标签长度
const KEY_LEN = 32;         // AES-256
const KEY_DIR_NAME = '.xnow-key';
const KEY_SUFFIX = '.bin';
const DEFAULT_KEY_ID = 'default';
const KEY_FILE_MODE = 0o600;
const KEY_DIR_MODE = 0o700;
const DATA_FILE_MODE = 0o600;
const TMP_SUFFIX = '.tmp';

/** 口令包：XNOWBK1: + base64( salt[16] + iv[12] + tag[16] + ciphertext ) */
const BUNDLE_MAGIC = 'XNOWBK1:';
const BUNDLE_VERSION = 1;
const SALT_LEN = 16;
const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

// Windows 的 rename 在目标被占用时会抛瞬时错误（杀软扫描/索引/并发写），重试即可
const TRANSIENT_RENAME_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

/** 带 code 的错误，调用方按 code 分流（DECRYPT_FAILED / KEY_INVALID / ...） */
function storeError(code, message, cause) {
  const err = new Error(message);
  err.code = code;
  if (cause) err.cause = cause;
  return err;
}

/** 同步睡眠（唯一能在同步流程里真正阻塞的办法），用于 rename 退避重试 */
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function renameWithRetry(from, to, attempts = 6) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (e) {
      lastErr = e;
      if (!TRANSIENT_RENAME_CODES.has(e.code) || i === attempts - 1) throw e;
      sleepSync(20 * (i + 1));
    }
  }
  throw lastErr;
}

/** 原子写：同目录 .tmp → rename，绝不出现"半截文件"；失败清掉 tmp 再抛 */
function writeAtomic(filePath, data, mode = DATA_FILE_MODE) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}${TMP_SUFFIX}`);
  try {
    fs.writeFileSync(tmp, data, { mode });
    // 已存在的 tmp 复用时 mode 不生效，补一次 chmod；Windows 上是空操作，不视为失败
    try { fs.chmodSync(tmp, mode); } catch (_) { /* 尽力而为 */ }
    renameWithRetry(tmp, filePath);
  } catch (e) {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (_) { /* 清不掉就算了 */ }
    throw e;
  }
}

/**
 * 数据目录绝对路径。
 * 与 `src/paths.js` 的 resolveDataDir 同口径（打包版由主进程注入 XNOWPOST_DATA_DIR，
 * 开发版回退到 cwd），但这里不 import 它 —— 本模块要保持零本地依赖，
 * 子进程/单测里只要传了 dataDir 就完全可控。
 */
function resolveDataDir(explicit) {
  // trim：cmd 里 `set VAR=路径 & 下一条` 会把尾随空格写进变量值，路径一偏就整套读不到
  const raw = explicit || String(process.env.XNOWPOST_DATA_DIR || '').trim() || '.';
  return path.resolve(String(raw));
}

/**
 * keyId 归一化。
 * 关键点：keyId 会拼进文件名，必须挡住 `../../evil` 这种路径穿越 ——
 * 否则调用方一个脏配置就能把密钥写到数据目录里去（那就白加密了）。
 */
function normalizeKeyId(keyId) {
  const raw = String(keyId || process.env.XNOW_KEY_ID || DEFAULT_KEY_ID).trim();
  const safe = raw.replace(/[^A-Za-z0-9._-]/g, '_');
  if (!safe || safe === '.' || safe === '..') return DEFAULT_KEY_ID;
  return safe;
}

/** 密钥文件的绝对路径：`<dataDir>` 同级 `.xnow-key/<keyId>.bin` */
export function keyFile(dataDir, keyId) {
  const dir = resolveDataDir(dataDir);
  return path.join(path.dirname(dir), KEY_DIR_NAME, `${normalizeKeyId(keyId)}${KEY_SUFFIX}`);
}

/** 只读已存在的密钥；不存在返回 null，长度不对抛 KEY_INVALID（不覆盖、不重建） */
function readExistingKey(filePath) {
  let buf;
  try {
    buf = fs.readFileSync(filePath);
  } catch (e) {
    if (e && e.code === 'ENOENT') return null;
    throw storeError('KEY_INVALID', `密钥文件读不出来：${filePath}`, e);
  }
  if (buf.length !== KEY_LEN) {
    // 长度不对只可能是被截断/被写坏：重建会静默毁掉所有已加密文件，所以必须报错
    throw storeError('KEY_INVALID', `密钥文件长度异常（期望 ${KEY_LEN} 字节，实际 ${buf.length}）：${filePath}`);
  }
  return buf;
}

/** 读密钥，拿不到就抛 DECRYPT_FAILED（解密路径专用：绝不顺手造新密钥） */
function requireKey(dataDir, keyId) {
  const file = keyFile(dataDir, keyId);
  let key;
  try {
    key = readExistingKey(file);
  } catch (e) {
    throw storeError('DECRYPT_FAILED', `密钥不可用：${file}`, e);
  }
  if (!key) throw storeError('DECRYPT_FAILED', `密钥文件不存在：${file}`);
  return key;
}

/**
 * 确保密钥存在：没有就生成 32 字节随机密钥落盘（0600 尽力而为），有就读出来。
 * 只在**写路径**调用 —— 读路径不会凭空造密钥。
 */
export function ensureKey(dataDir, keyId) {
  const file = keyFile(dataDir, keyId);
  const existing = readExistingKey(file);
  if (existing) return existing;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: KEY_DIR_MODE });
  } catch (e) {
    throw storeError('KEY_WRITE_FAILED', `密钥目录建不出来：${path.dirname(file)}`, e);
  }
  const key = crypto.randomBytes(KEY_LEN);
  try {
    writeAtomic(file, key, KEY_FILE_MODE);
  } catch (e) {
    throw storeError('KEY_WRITE_FAILED', `密钥写不进去：${file}`, e);
  }
  return key;
}

/** 内容是否为本模块的密文（只认前缀，不校验能否解开） */
export function isEncrypted(text) {
  return typeof text === 'string' && text.startsWith(ENC_PREFIX);
}

/** 明文 → 密文。顺便把空值当空串处理，避免 undefined 进去变 'undefined' */
export function encryptText(plainText, dataDir, keyId) {
  const key = ensureKey(dataDir, keyId);
  const iv = crypto.randomBytes(IV_LEN);
  const cipher = crypto.createCipheriv(ALGO, key, iv);
  const body = Buffer.from(plainText == null ? '' : String(plainText), 'utf8');
  const ct = Buffer.concat([cipher.update(body), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ENC_PREFIX + Buffer.concat([iv, tag, ct]).toString('base64');
}

/** 密文 → 明文。密钥缺失/长度不对/密文被改 → 抛 code='DECRYPT_FAILED' */
export function decryptText(encText, dataDir, keyId) {
  const text = typeof encText === 'string' ? encText.trim() : '';
  if (!isEncrypted(text)) {
    throw storeError('DECRYPT_FAILED', '不是 XNOWENC1 密文，无法解密');
  }
  const key = requireKey(dataDir, keyId);
  const raw = Buffer.from(text.slice(ENC_PREFIX.length), 'base64');
  if (raw.length < IV_LEN + TAG_LEN) {
    throw storeError('DECRYPT_FAILED', `密文长度不足（${raw.length} 字节），文件可能被截断`);
  }
  const iv = raw.subarray(0, IV_LEN);
  const tag = raw.subarray(IV_LEN, IV_LEN + TAG_LEN);
  const ct = raw.subarray(IV_LEN + TAG_LEN);
  try {
    const decipher = crypto.createDecipheriv(ALGO, key, iv);
    decipher.setAuthTag(tag);          // GCM 认证：改了任何一字节这里就会抛
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
  } catch (e) {
    throw storeError('DECRYPT_FAILED', '密文校验失败（密钥不匹配或内容被篡改）', e);
  }
}

/** 内部：把文件文本解成明文，用"只读密钥"路径（读类函数不产生副作用） */
function decryptWithExistingKey(text, opts) {
  const key = requireKey(opts && opts.dataDir, opts && opts.keyId);
  const raw = Buffer.from(text.slice(ENC_PREFIX.length), 'base64');
  if (raw.length < IV_LEN + TAG_LEN) throw storeError('DECRYPT_FAILED', '密文长度不足');
  const iv = raw.subarray(0, IV_LEN);
  const tag = raw.subarray(IV_LEN, IV_LEN + TAG_LEN);
  const ct = raw.subarray(IV_LEN + TAG_LEN);
  const decipher = crypto.createDecipheriv(ALGO, key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
}

/** 去掉 UTF-8 BOM：记事本/某些导出工具会加，不去掉 JSON.parse 就报错 */
function stripBom(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/**
 * 读 JSON（明文旧文件 / 密文新文件都能读）。
 * 任何异常（不存在、空文件、非 UTF8、坏 JSON、密钥缺失、密文被改）→ 返回 fallback。
 * 这条"永不抛"是有意的：启动流程里这些文件读失败不能把软件带崩，
 * 上层按"没有配置"处理并提示用户重新填。
 * @param {string} absPath
 * @param {*} fallback
 * @param {{dataDir?:string, keyId?:string}} [opts]
 */
export function readSecureJson(absPath, fallback = null, opts = {}) {
  try {
    const buf = fs.readFileSync(absPath);
    if (!buf.length) return fallback;           // 空文件：当前置为"没数据"
    const text = stripBom(buf.toString('utf8'));
    const plain = isEncrypted(text) ? decryptWithExistingKey(text, opts) : text;
    return JSON.parse(plain);
  } catch (_) {
    return fallback;
  }
}

/**
 * 写 JSON（先序列化 → 加密 → 原子写）。
 * 失败一律抛带 code 的 Error（写类不能静默：静默等于假装存好了）。
 * @param {string} absPath
 * @param {*} obj
 * @param {{dataDir?:string, keyId?:string, spaces?:number}} [opts]
 * @returns {string} 写入的绝对路径
 */
export function writeSecureJson(absPath, obj, opts = {}) {
  const spaces = Number.isInteger(opts.spaces) ? opts.spaces : 2;
  let text;
  try {
    text = JSON.stringify(obj, null, spaces);
  } catch (e) {
    throw storeError('SERIALIZE_FAILED', '内容无法序列化为 JSON', e);
  }
  if (typeof text !== 'string') {
    throw storeError('SERIALIZE_FAILED', '内容无法序列化为 JSON（undefined / 函数 / 循环引用）');
  }
  const encrypted = encryptText(text, opts.dataDir, opts.keyId);
  try {
    writeAtomic(absPath, encrypted, DATA_FILE_MODE);
  } catch (e) {
    throw storeError('WRITE_FAILED', `写入失败：${absPath}`, e);
  }
  return absPath;
}

/** 相对路径归一化：统一正斜杠，并挡住 `../` 与绝对路径（导入恢复时的 zip-slip） */
function normalizeRel(rel) {
  const raw = String(rel == null ? '' : rel).trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!raw) return '';
  if (raw.startsWith('/') || /^[A-Za-z]:/.test(raw)) return '';
  if (raw.split('/').some((seg) => seg === '..')) return '';
  return raw;
}

/**
 * 导出"明文包"：给换机迁移 / 客服要数据用。
 * 口令派生（scrypt）→ AES-256-GCM，一次一 salt 一次一 IV。
 * @param {Array<{rel:string, content:string}>} files
 * @param {string} password
 * @param {{salt?:Buffer}} [opts]
 * @returns {Buffer} 形如 `XNOWBK1:<base64>`
 */
export function exportPlainBundle(files, password, opts = {}) {
  if (!Array.isArray(files)) {
    throw storeError('INVALID_FILES', 'files 必须是 [{rel, content}] 数组');
  }
  if (typeof password !== 'string' || !password) {
    throw storeError('PASSWORD_REQUIRED', '导出明文包必须给口令');
  }
  const list = [];
  for (const item of files) {
    if (!item || typeof item !== 'object') continue;
    const rel = normalizeRel(item.rel);
    if (!rel) continue;
    const content = typeof item.content === 'string'
      ? item.content
      : (item.content == null ? '' : String(item.content));
    list.push({ rel, content });
  }
  const salt = Buffer.isBuffer(opts.salt) && opts.salt.length === SALT_LEN
    ? Buffer.from(opts.salt)
    : crypto.randomBytes(SALT_LEN);
  const key = crypto.scryptSync(password, salt, KEY_LEN, SCRYPT_PARAMS);
  const iv = crypto.randomBytes(IV_LEN);
  const cipher = crypto.createCipheriv(ALGO, key, iv);
  const payload = Buffer.from(JSON.stringify({
    v: BUNDLE_VERSION,
    at: new Date().toISOString(),
    files: list,
  }), 'utf8');
  const ct = Buffer.concat([cipher.update(payload), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.from(BUNDLE_MAGIC + Buffer.concat([salt, iv, tag, ct]).toString('base64'), 'utf8');
}

/**
 * 导入口令包。
 * 读类口径：口令错 / 包被改 / 根本不是包 → 一律返回 []（不抛）。
 * 理由：对用户来说"口令错"和"文件坏了"要做的事都是"重新导出一份"，
 * 抛异常只会在 UI 里多一条没人看懂的报错。
 * @param {Buffer|string} buffer
 * @param {string} password
 * @returns {Array<{rel:string, content:string}>}
 */
export function importPlainBundle(buffer, password) {
  try {
    if (typeof password !== 'string' || !password) return [];
    const text = (Buffer.isBuffer(buffer) ? buffer.toString('utf8') : String(buffer == null ? '' : buffer)).trim();
    if (!text.startsWith(BUNDLE_MAGIC)) return [];
    const raw = Buffer.from(text.slice(BUNDLE_MAGIC.length), 'base64');
    if (raw.length <= SALT_LEN + IV_LEN + TAG_LEN) return [];
    const salt = raw.subarray(0, SALT_LEN);
    const iv = raw.subarray(SALT_LEN, SALT_LEN + IV_LEN);
    const tag = raw.subarray(SALT_LEN + IV_LEN, SALT_LEN + IV_LEN + TAG_LEN);
    const ct = raw.subarray(SALT_LEN + IV_LEN + TAG_LEN);
    const key = crypto.scryptSync(password, salt, KEY_LEN, SCRYPT_PARAMS);
    const decipher = crypto.createDecipheriv(ALGO, key, iv);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
    const obj = JSON.parse(plain);
    if (!obj || typeof obj !== 'object' || !Array.isArray(obj.files)) return [];
    const out = [];
    for (const item of obj.files) {
      if (!item || typeof item !== 'object') continue;
      const rel = normalizeRel(item.rel);
      if (!rel) continue;
      out.push({ rel, content: typeof item.content === 'string' ? item.content : '' });
    }
    return out;
  } catch (_) {
    return [];
  }
}

/**
 * 探针：这个文件现在长什么状态（诊断页 / 日志用）。
 * 永不抛异常 —— 坏文件也要能描述出来，否则诊断功能自己先崩了。
 * readable 的含义就是"能不能拿到明文"：明文非空即 true，密文要能解开才 true。
 * @param {string} absPath
 * @param {{dataDir?:string, keyId?:string}} [opts]
 * @returns {{encrypted:boolean, bytes:number, readable:boolean}}
 */
export function describeFile(absPath, opts = {}) {
  const out = { encrypted: false, bytes: 0, readable: false };
  let buf;
  try {
    buf = fs.readFileSync(absPath);
  } catch (_) {
    return out;                          // 不存在 / 没权限：bytes=0, readable=false
  }
  out.bytes = buf.length;
  if (!buf.length) return out;           // 空文件：读不出东西
  const text = stripBom(buf.toString('utf8'));
  out.encrypted = isEncrypted(text);
  if (!out.encrypted) {
    out.readable = text.trim().length > 0;
    return out;
  }
  try {
    out.readable = decryptWithExistingKey(text, opts).length > 0;
  } catch (_) {
    out.readable = false;                // 密钥不在 / 密文坏了：如实报不可读
  }
  return out;
}

/**
 * 加密开关（2026-12-01 接线时追加，不改本模块原有逻辑）。
 * 标记文件 `<dataDir>/data/.encrypt-secrets`：为什么不用 config/user.json ——
 * 采集/代理引擎是独立子进程，读一个标记文件比解析用户手改的配置安全，
 * 也不会和「保存配置」的整份覆盖打架。
 * **默认关**：用户口径一直是「明文可读、换机能带走」，加密必须是显式选择。
 */
export function encryptionEnabled(dataDir) {
  try {
    return Boolean(dataDir) && fs.existsSync(path.join(dataDir, 'data', '.encrypt-secrets'));
  } catch (_) {
    return false;
  }
}

export function setEncryptionEnabled(dataDir, on) {
  const file = path.join(dataDir, 'data', '.encrypt-secrets');
  try {
    if (on) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, new Date().toISOString(), 'utf8');
    } else {
      fs.rmSync(file, { force: true });
    }
    return true;
  } catch (_) {
    return false;
  }
}