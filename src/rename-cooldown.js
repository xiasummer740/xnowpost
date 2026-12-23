/**
 * TikTok 改名冷却守卫（纯函数，可单测）。
 *
 * 平台限制：昵称 7 天改一次、用户名 30 天改一次。
 * 本地账号档案（account-profiles.json）里记录上次成功改名的 ISO 时间，
 * 批量改资料脚本在动手前先查一次，冷却期内直接跳过该字段，避免白保存/触发平台限制。
 */

export const NAME_COOLDOWN_DAYS = 7;
export const USERNAME_COOLDOWN_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * 检查某个改名字段是否还在冷却期。
 * lastAtIso 空/非法 → 没有记录，允许（宽容处理）。
 * 返回 { allowed, nextAt, remainDays }：remainDays 向上取整，nextAt 为 ISO 字符串。
 */
export function checkCooldown(lastAtIso, now = new Date(), days = NAME_COOLDOWN_DAYS) {
  const allowedNow = (badNow) => ({ allowed: true, nextAt: '', remainDays: 0 });
  if (!lastAtIso) return allowedNow(false);
  const last = new Date(lastAtIso);
  const lastMs = last.getTime();
  if (!Number.isFinite(lastMs)) return allowedNow(false);
  const nowDate = now instanceof Date ? now : new Date(now);
  const nowMs = nowDate.getTime();
  if (!Number.isFinite(nowMs)) return allowedNow(true);
  const cooldownDays = Number.isFinite(Number(days)) && Number(days) > 0 ? Number(days) : NAME_COOLDOWN_DAYS;
  const nextMs = lastMs + cooldownDays * DAY_MS;
  const remainMs = nextMs - nowMs;
  const nextAt = new Date(nextMs).toISOString();
  if (remainMs <= 0) return { allowed: true, nextAt, remainDays: 0 };
  return { allowed: false, nextAt, remainDays: Math.ceil(remainMs / DAY_MS) };
}

/** 昵称（Name）7 天冷却 */
export function nameAllowed(lastNameChangedAt, now = new Date()) {
  return checkCooldown(lastNameChangedAt, now, NAME_COOLDOWN_DAYS);
}

/** 用户名（Username）30 天冷却 */
export function usernameAllowed(lastUsernameChangedAt, now = new Date()) {
  return checkCooldown(lastUsernameChangedAt, now, USERNAME_COOLDOWN_DAYS);
}
