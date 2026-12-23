/**
 * 封禁档案 `data/account-archive.json` —— 账号删除时留指纹，新增时先查。
 *
 * 为什么需要（2026-12-06 祥哥要求）：
 *   号被封 → 手动删掉 → 过几天忘了，又拿同一个用户名 / 邮箱去注册或加号，
 *   折腾半天发现还是死号，「白费工夫」。
 *
 * 为什么只留指纹不留凭据（重要）：
 *   2026-11-30 祥哥明确说过「删了就彻底删除，不需要留该账号备份」——
 *   那是针对**密码 / 2FA / cookie 这些能恢复账号的东西**。今天要的东西正好相反：
 *   只需要判断「这个身份还能不能用」。所以这里**只存身份 + 判死结论**：
 *
 *     ✅ 存：env / 平台 / 用户名 / 邮箱 / 昵称 / 粉丝数 / 出口 IP / 当时状态 / 删除时间
 *     ❌ 不存：password / emailPassword / totpSecret / cookie / sessionid
 *
 *   两个要求同时满足：账号依然"删干净了"，但"死没死"这件事留了案底。
 *
 * 2026-12-12 祥哥改口径（删 TK17 时档案里一条没有，他要「完整信息，万一哪天有用」）：
 *   **删掉就留档，不再按状态挑**。当时状态是正常的（ok / 空）也记，只是标成
 *   `deleted`，查询时提示「以前自己删过」而不是「以前被封过」——既不留案底空白，
 *   也不制造假警报。原来只收 suspended/challenge/login-failed 三条的口径作废。
 */
import fs from 'node:fs';
import path from 'node:path';
import { writeJsonAtomicSync } from './fs-atomic.js';

/** 归档文件名（相对 dataDir）。 */
export const ARCHIVE_FILE = 'account-archive.json';

/**
 * 判死状态 —— 命中这些的号记「废号」，查询时直接劝退。
 *
 * 2026-12-12 起**不再**用它决定「记不记」：删号一律留档（见文件顶部）。
 * 它现在只决定**怎么提示**（废号 / 自己删的）。
 *
 * 2026-12-06 补 `login-failed`：老板删 TK18 时档案里没记录，查出来是这里拦的。
 */
const DEAD_STATES = ['suspended', 'challenge', 'login-failed'];

/** 非死号（自己删掉的）在档案里的状态标记，界面显示「正常时删的」。 */
export const KEPT_STATE = 'deleted';

/** @param {string} dataDir @returns {string} */
export function archiveFile(dataDir) {
  return path.join(dataDir, 'data', ARCHIVE_FILE);
}

/** 用户名归一化：去开头的 @、去空白、转小写。`@demo_legacy_handle` 和 `demo_legacy_handle` 是同一个号。 */
export function normUsername(v) {
  return String(v || '').trim().replace(/^@+/, '').toLowerCase();
}

/** 邮箱归一化：去空白、转小写。 */
export function normEmail(v) {
  return String(v || '').trim().toLowerCase();
}

/**
 * 读档案。**坏文件当空档案**，不抛 —— 档案是辅助判断，不能因为它挂了就删不了号。
 * @param {string} dataDir
 * @returns {Record<string, any>}
 */
export function readArchive(dataDir) {
  const file = archiveFile(dataDir);
  try {
    if (!fs.existsSync(file)) return {};
    const raw = JSON.parse(fs.readFileSync(file, 'utf-8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    return raw;
  } catch {
    return {};
  }
}

/**
 * 留档一条。同一个 env 重复删（删了又建又删）时**保留全部历史**，不覆盖。
 *
 * 存放在 `records` 数组里而不是以 env 为 key：一个环境名可能反复用
 * （TK01 删了又建、又删），只留最后一次会丢掉更早的案底。
 *
 * @param {string} dataDir
 * @param {{env?:string, platform?:string, username?:string, email?:string,
 *          accountName?:string, followers?:number|string, exitIp?:string,
 *          state?:string, stateReason?:string, note?:string}} rec
 * @returns {{ok:boolean, added:boolean, reason?:string, count?:number}}
 */
export function archiveAccount(dataDir, rec = {}) {
  const env = String(rec.env || '').trim().toUpperCase();
  const username = normUsername(rec.username);
  const email = normEmail(rec.email);
  if (!env && !username && !email) return { ok: false, added: false, reason: '没有任何可留的身份信息' };

  const state = String(rec.state || '').trim().toLowerCase();
  /**
   * 死号 → 原样记状态；其余（ok / 空 / 别的）→ 记 `deleted`。
   * 2026-12-12 之前这里是 `if (!DEAD_STATES.includes(state)) return 不留档`，
   * 结果老板删掉当时状态正常的号，档案里一片空白 —— 他要的是「删了就留完整信息」。
   */
  const dead = DEAD_STATES.includes(state);
  const keptState = dead ? state : KEPT_STATE;

  const db = readArchive(dataDir);
  if (!Array.isArray(db.records)) db.records = [];

  const entry = {
    env,
    platform: String(rec.platform || '').toLowerCase(),
    username,
    email,
    accountName: String(rec.accountName || ''),
    followers: rec.followers === undefined || rec.followers === null ? null : Number(rec.followers) || 0,
    exitIp: String(rec.exitIp || ''),
    state: keptState,
    // 归一化前的原始状态（ok / '' / suspended…）：deleted 只说「当时不是死号」，
    // 到底当时是「正常登录着」还是「从没登上过」，后面查案底还得看这个。
    rawState: state,
    stateReason: String(rec.stateReason || ''),
    stateAt: String(rec.stateAt || ''),
    note: String(rec.note || ''),
    archivedAt: new Date().toISOString(),
  };
  db.records.push(entry);
  db.version = 1;
  db.updatedAt = entry.archivedAt;

  try {
    fs.mkdirSync(path.dirname(archiveFile(dataDir)), { recursive: true });
    writeJsonAtomicSync(archiveFile(dataDir), db, 2);
    return { ok: true, added: true, dead, state: keptState, count: db.records.length };
  } catch (e) {
    return { ok: false, added: false, reason: String(e.message || e) };
  }
}

/**
 * 查档案：给一组身份线索，返回所有命中的历史记录（新的在前）。
 *
 * 三个线索**任一命中**就算：用户名（归一化后相同）、邮箱（相同）、env（同名）。
 * 为什么要 env：TK01 这种环境名通常绑着固定的 SK5 出口，同一个环境反复用
 * 等于同一个出口 IP 反复上头，平台侧是最容易串起来的。
 *
 * @param {string} dataDir
 * @param {{username?:string, email?:string, env?:string}} q
 * @returns {Array<{matchedBy:string[], record:any}>}
 */
export function checkArchive(dataDir, q = {}) {
  const username = normUsername(q.username);
  const email = normEmail(q.email);
  const env = String(q.env || '').trim().toUpperCase();
  if (!username && !email && !env) return [];

  const db = readArchive(dataDir);
  const list = Array.isArray(db.records) ? db.records : [];
  const hits = [];
  for (const r of list) {
    const by = [];
    if (username && normUsername(r.username) === username) by.push('用户名');
    if (email && normEmail(r.email) === email) by.push('邮箱');
    if (env && String(r.env || '').toUpperCase() === env) by.push('环境');
    if (by.length) hits.push({ matchedBy: by, record: r });
  }
  // 新的在前：老板问「这个号以前是不是被封过」，他关心的是最近那次
  hits.sort((a, b) => String(b.record.archivedAt || '').localeCompare(String(a.record.archivedAt || '')));
  return hits;
}

/**
 * 批量查：导入账号文件时一次问清楚哪些行有问题。
 * @param {string} dataDir
 * @param {Array<{env?:string, username?:string, email?:string}>} rows
 * @returns {Array<{env:string, username:string, email:string, hits:any[]}>}  只返回命中的
 */
export function checkArchiveBatch(dataDir, rows = []) {
  const out = [];
  for (const row of rows) {
    const hits = checkArchive(dataDir, row);
    if (hits.length) {
      out.push({
        env: String(row.env || '').toUpperCase(),
        username: normUsername(row.username),
        email: normEmail(row.email),
        hits,
      });
    }
  }
  return out;
}

/**
 * 删档案里的一条（老板确认「这个号我真要再用」时手动清掉）。
 * @param {string} dataDir
 * @param {number} index  records 数组下标
 */
export function removeArchiveAt(dataDir, index) {
  const db = readArchive(dataDir);
  const list = Array.isArray(db.records) ? db.records : [];
  const i = Number(index);
  if (!Number.isInteger(i) || i < 0 || i >= list.length) return { ok: false, message: '没有这条记录' };
  const [gone] = list.splice(i, 1);
  db.records = list;
  db.updatedAt = new Date().toISOString();
  try {
    writeJsonAtomicSync(archiveFile(dataDir), db, 2);
    return { ok: true, removed: gone };
  } catch (e) {
    return { ok: false, message: String(e.message || e) };
  }
}

/** 档案里的状态 → 中文（界面和日志共用，避免两处文案不一致）。 */
export function archiveStateLabel(state) {
  const s = String(state || '').toLowerCase();
  if (s === 'suspended') return '已停用';
  if (s === 'challenge') return '要验证';
  if (s === 'login-failed') return '登录失败';
  if (s === KEPT_STATE) return '正常时删的';
  return s || '—';
}
