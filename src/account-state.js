/**
 * 账号状态（ok / suspended / challenge）写进 `data/account-profiles.json` —— 唯一入口。
 *
 * 为什么需要（2026-11-15 审计 P0-4）：`ins-profile-sync` 会写 accountState，
 * 但**养号脚本自己撞到人机验证时不会写** —— 于是账号页仍然显示"已登录"，
 * 祥哥只能从日志里看到「账号被平台要求验证」。状态应该跟"最后一次真实接触平台"走。
 *
 * 只改 accountState / accountStateAt 两个字段，其它字段原样保留（并发写时也不丢数据）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { writeJsonAtomicSync } from './fs-atomic.js';

/**
 * Instagram 撞到"用不了"的页面时，到底是**停用**还是**要人机验证**？
 *
 * 2026-11-15 真机：INS03 打开 /reels/ 被跳到 `/accounts/suspended/?next=...`，
 * 页面写的却是「Confirm you're human」（人机验证）。如果只按 URL 判，会记成 `suspended`
 * （账号页显示红色「已停用」）—— 那会让祥哥以为号废了要去换号，实际只要过一次验证。
 *
 * 判据顺序（看文本优先，URL 只做兜底）：
 *   ① 明确停用措辞（disabled / 停用 / deactivated / 违反社区规定）→ suspended
 *   ② 验证措辞（confirm you're human / verify it's you / 请验证）→ challenge
 *   ③ 只看到 /accounts/suspended 这种 URL → suspended（保守：它确实进不了正常页面）
 *
 * @param {{suspendedUrl?:boolean, challengeUrl?:boolean, bodyText?:string}} o
 * @returns {'suspended'|'challenge'|''}
 */
export function classifyInsAccountState(o = {}) {
  const body = String(o.bodyText || '');
  const disabled = /account (?:has been )?(?:disabled|deactivated)|违反社区规定|停用|封禁|suspended account/i.test(body);
  const verify = /confirm you'?re human|verify it'?s you|请验证|确认是本人|we'?ll send you a (?:code|link)|需要验证/i.test(body);
  if (disabled && !verify) return 'suspended';
  if (verify) return 'challenge';
  if (o.challengeUrl) return 'challenge';
  if (o.suspendedUrl) return 'suspended';
  return '';
}

/**
 * TikTok 主页撞到"用不了"的页面时，到底是**账号已不存在**还是**要人机验证**？
 *
 * 2026-12-05 真机事故：17 个号里 7 个采不到，主页显示 "Page not available"
 * （新的账号不存在文案），而代码只认老文案 "Couldn't find this account"
 * → 判不出来 → 界面上还是绿的「已登录」，老板以为软件坏了。
 * 同一天 205.238.47.x 网段三个号全灭，定时任务照旧往这些死号发东西。
 *
 * 判据顺序（先判死，再判验证）：
 *   ① 账号不存在措辞 → suspended（TikTok 两套文案都在用，见下）
 *   ② 明确停用/封禁措辞 → suspended
 *   ③ 验证措辞 → challenge
 *
 * @param {{bodyText?:string}} o
 * @returns {'suspended'|'challenge'|''}
 */
export function classifyTkAccountState(o = {}) {
  const body = String(o.bodyText || '');
  // ① "这个号不存在"：老文案 + 2026-12 新版 "Page not available"
  const gone = /Couldn['’]?t find this account|找不到这个账号|Page not available|This account doesn['’]?t exist|该页面不可用|账号不存在/i.test(body);
  // ② 停用/封禁
  const disabled = /account (?:has been )?(?:disabled|deactivated|banned)|违反社区规定|账号被封|账号被停用|封禁|suspended account/i.test(body);
  // ③ 要验证
  const verify = /verify it['’]?s you|confirm you['’]?re human|请验证|确认是本人|需要验证|Verify to continue|安全验证/i.test(body);
  if (gone || disabled) return 'suspended';
  if (verify) return 'challenge';
  return '';
}

/**
 * @param {string} file  account-profiles.json 的绝对路径
 * @param {string} env   环境名（TK01 / INS03 / YT01…）
 * @param {'challenge'|'suspended'|'ok'} state
 * @param {{at?:string, reason?:string}} [opts]  reason：给界面显示"为什么判成这样"（account-gone / challenge / recovered）
 * @returns {{ok:boolean, changed:boolean, previous:string, state:string}}
 */
export function markAccountState(file, env, state, opts = {}) {  const key = String(env || '').trim().toUpperCase();
  const next = String(state || '').trim().toLowerCase();
  const at = String((opts && opts.at) || new Date().toISOString());
  const reason = String((opts && opts.reason) || '').trim();
  const out = { ok: false, changed: false, previous: '', state: next };
  if (!key || !['ok', 'challenge', 'suspended'].includes(next)) return out;
  let profiles = {};
  try {
    profiles = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf-8')) : {};
  } catch {
    profiles = {};   // 坏文件：重建成只有这一条，比整轮失败强
  }
  if (!profiles || typeof profiles !== 'object' || Array.isArray(profiles)) profiles = {};
  const prev = profiles[key] && typeof profiles[key] === 'object' ? profiles[key] : {};
  out.previous = String(prev.accountState || '');
  if (out.previous === next) {
    out.ok = true;
    return out;   // 状态没变：不写盘，避免无意义的 mtime 变化
  }
  profiles[key] = { ...prev, env: key, accountState: next, accountStateAt: at };
  if (reason) profiles[key].accountStateReason = reason;
  else if (next === 'ok') delete profiles[key].accountStateReason;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    writeJsonAtomicSync(file, profiles, 2);
    out.ok = true;
    out.changed = true;
  } catch {
    out.ok = false;
  }
  return out;
}
