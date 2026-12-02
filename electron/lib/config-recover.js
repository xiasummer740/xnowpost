'use strict';

/**
 * 配置损坏时的账号抢救（2026-12-02 审查 P0-A3）。
 *
 * 背景：`config/user.json` 一旦不是合法 JSON（断电写坏、手动改坏、杀进程写一半），
 * `loadConfig()` 的 catch 只会 console.error 然后返回 DEFAULT_CONFIG —— 而
 * DEFAULT_CONFIG 里**没有 accounts 字段**。用户随后点任何一次保存，就会拿空壳
 * 去合并写盘，磁盘上的账号库被清零，且没有备份就彻底丢了。
 *
 * 这里不追求「修复整份 JSON」（做不到也不该猜），只做一件确定有用的事：
 * 从坏文本里把 accounts 数组原样抠出来，保住最贵的那份数据。
 *
 * 纯函数，无 IO、无副作用，单测见 tests/unit/config-recover.test.js。
 */

/**
 * 从一段不是合法 JSON 的配置文本里抠出 accounts 数组。
 *
 * 用括号 / 字符串感知的扫描，不用正则 —— 账号密码里出现 `]` 或 `"` 也不会截断。
 * 抠不到（没有这个键、数组没闭合、内容本身也解析不了）一律返回 null，
 * 调用方保持原样，绝不拿半个残缺数组去覆盖。
 *
 * @param {string} text 坏掉的配置原文
 * @returns {Array|null} 抢救到的 accounts；失败返回 null
 */
function extractAccountsFromBrokenText(text) {
  if (typeof text !== 'string' || !text) return null;
  const keyIdx = text.search(/"accounts"\s*:/);
  if (keyIdx < 0) return null;
  const start = text.indexOf('[', keyIdx);
  if (start < 0) return null;

  let depth = 0;
  let inStr = false;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inStr) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') { inStr = true; continue; }
    if (ch === '[') depth += 1;
    else if (ch === ']') {
      depth -= 1;
      if (depth === 0) {
        try {
          const arr = JSON.parse(text.slice(start, i + 1));
          return Array.isArray(arr) ? arr : null;
        } catch (_) {
          return null;
        }
      }
    }
  }
  return null;
}

/**
 * 决定这次保存要不要用抢救回来的账号。
 *
 * 口径（三条，别改）：
 *   · 抢救到 + 本次要写的 accounts 是空的 → 用抢救回来的（用户只是在改别的设置，账号不能丢）
 *   · 抢救到 + 本次要写的 accounts 有内容 → 用本次的（用户确实在动账号，主动选择优先）
 *   · 抢救不到 → 原样返回（至少原文备份还在，能人工捞）
 *
 * @param {Array} incoming 本次准备写入的 accounts
 * @param {Array|null} salvaged 从坏文件抢救到的 accounts
 * @returns {{accounts: Array, recovered: boolean}}
 */
function reconcileAccountsOnSave(incoming, salvaged) {
  const cur = Array.isArray(incoming) ? incoming : [];
  if (!Array.isArray(salvaged) || !salvaged.length) {
    return { accounts: cur, recovered: false };
  }
  if (cur.length) return { accounts: cur, recovered: false };
  return { accounts: salvaged, recovered: true };
}

export { extractAccountsFromBrokenText, reconcileAccountsOnSave };
