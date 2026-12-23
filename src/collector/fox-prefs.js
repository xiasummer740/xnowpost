/**
 * 关掉 Firefox 的「窗口遮挡检测」（每个环境一份 user.js）。
 *
 * 为什么必须做（2026-12-09 老板原话：「页面没有动，没有打开的」）：
 *   Firefox 认为自己的窗口被挡住 / 在屏幕外时，会把内容进程降级甚至挂起。
 *   窗口一旦被别的程序遮住，页面就停止加载、视频停止解码，
 *   浏览器内核的 `/page/*` 通道随之 60 秒无响应 —— 手动点「登录」看着窗口开了，
 *   其实什么都没在跑；后台模式把窗口停到屏幕外时是同一个病因。
 *
 * 为什么要"每次启动前自动补"而不是"装一次就完"：
 *   2026-12-09 实测 22 个环境里只有 7 个配了这两行，其余 15 个（含全部 5 个 INS、
 *   TK01/03/04/06/08/12/13/14/15/16）都没有 —— 靠人去跑一次性脚本必然会漏，
 *   新建环境更是天然为新。这里挂在 launch 前面，几毫秒、幂等，谁启动谁自愈。
 *
 * 只改自己那两行，**绝不整文件覆盖**：`user.js` 里可能还有别的指纹设置。
 * 已存在但值写成 `true` 的，会被**改成 false**（不是跳过）—— 2026-12-10 复审指出：
 * 只看"名字在不在"会把 `user_pref(..., true)` 当成已配好，那个环境永远修不好。
 */
import fs from 'node:fs';
import path from 'node:path';

/**
 * 两个 pref：
 * - `.enabled` 关掉检测本身（Firefox 156 实测存在于 xul.dll）；
 * - `.available` 是部分版本才有的一层开关，写上去在别的版本上会被忽略（无害），
 *   但老版本靠它兜底，所以两条都留。
 */
export const OCCLUSION_PREFS = [
  'widget.windows.window_occlusion_tracking.enabled',
  'widget.windows.window_occlusion_tracking.available',
];

const HEADER = [
  '// 2026-12-09 XNOWPost：窗口被遮挡 / 在屏幕外时页面也要继续跑',
  '// （Firefox 遮挡检测会挂起内容进程 → /page/* 无响应、页面不动）',
].join('\n');

const escRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * 确保某个环境的 user.js 里有遮挡 pref（且值为 false）。
 *
 * @param {string} dataDir 浏览器内核的 camoufox_data 目录
 * @param {string} env     环境名（TK01 / INS01 …）
 * @returns {{ok:boolean, added:boolean, fixed?:number, reason?:string}}
 *   ok=false 只在"这个环境目录不存在"时返回（还没建出来的环境没有 user.js 可写，不算错）
 */
export function ensureOcclusionPrefs(dataDir, env) {
  const name = String(env || '').trim();
  if (!name) return { ok: false, added: false, reason: '环境名为空' };
  const dir = path.join(String(dataDir || ''), name);
  let st;
  try {
    st = fs.statSync(dir);
  } catch (_) {
    return { ok: false, added: false, reason: '环境目录不存在' };
  }
  if (!st.isDirectory()) return { ok: false, added: false, reason: '不是目录' };

  const file = path.join(dir, 'user.js');
  let old = '';
  try {
    old = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  } catch (_) {
    return { ok: false, added: false, reason: 'user.js 读不了' };
  }

  /**
   * 逐条处理：
   * - 已经写着 `false` → 什么都不做；
   * - 写着 `true` → 就地改成 `false`（这一条以前会被误判成"已有设置"）；
   * - 完全没有 → 记下来，最后追加。
   */
  let text = old;
  let fixed = 0;
  const need = [];
  for (const p of OCCLUSION_PREFS) {
    const re = new RegExp(`(user_pref\\(\\s*["']${escRe(p)}["']\\s*,\\s*)(true|false)(\\s*\\))`, 'g');
    if (re.test(text)) {
      text = text.replace(re, (m, a, v, c) => {
        if (String(v).toLowerCase() === 'false') return m;
        fixed += 1;
        return `${a}false${c}`;
      });
    } else {
      need.push(p);
    }
  }

  if (!need.length && !fixed) return { ok: true, added: false };

  const lines = need.map((p) => `user_pref("${p}", false);`);
  let next = text;
  if (lines.length) {
    const body = next && !next.endsWith('\n') ? `${next}\n` : next;
    next = `${body}${next ? '\n' : ''}${HEADER}\n${lines.join('\n')}\n`;
  }

  try {
    fs.writeFileSync(file, next, 'utf8');
  } catch (e) {
    return { ok: false, added: false, reason: `user.js 写不进去：${e.message}` };
  }
  return { ok: true, added: lines.length > 0, fixed };
}
