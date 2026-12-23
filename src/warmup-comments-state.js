/**
 * 评论使用记录 —— 让「不重复」能跨账号、跨轮次生效。
 *
 * 思路很简单：词库是共享的，谁用过哪句、什么时候用的，记在一份状态文件里。
 * 下次挑词优先挑**从来没被用过**的；全用过之后再挑最久没用的那批（见 pickComment）。
 *
 * 为什么不做成"每个号一份"：老板的号是同一批人养的，平台判断关联时比的是
 * "同一句话有没有在不同号下面出现"。按号隔离反而更容易撞车 —— A 号刚说完的话
 * B 号当天再说一次，就是最典型的机器痕迹。共享一份池子，天然错开。
 *
 * 文件：<数据目录>/config/warmup-comments-used.json
 *   { "used": { "学到了，谢谢分享": 1765900000000, ... } }
 * 单独一份文件，不塞进 warmup-defaults.json —— 那份是用户手填的配置，
 * 这份是脚本自己跑出来的记录，混在一起老板改配置时容易被覆盖。
 */
import fs from 'fs-extra';
import { dataPath } from './paths.js';
import { pickComment, markCommentUsed, pruneCommentState, freshCount } from './warmup-comments.js';

export const WARMUP_COMMENTS_USED_REL = 'config/warmup-comments-used.json';

/** 读状态；文件不存在/坏了都返回空状态 —— 无非是从"全都没用过"开始，不影响养号 */
export function readCommentState(file) {
  const target = file || dataPath(WARMUP_COMMENTS_USED_REL);
  try {
    if (!fs.existsSync(target)) return { used: {} };
    const raw = fs.readJsonSync(target);
    const used = raw && typeof raw === 'object' && raw.used && typeof raw.used === 'object' ? raw.used : {};
    return { used };
  } catch {
    return { used: {} };
  }
}

/** 原子写（先写 .tmp 再 rename）：中途断电不会留半个 JSON 让下次读崩 */
export function writeCommentState(state, file) {
  const target = file || dataPath(WARMUP_COMMENTS_USED_REL);
  try {
    fs.ensureDirSync(target.replace(/[\\/][^\\/]+$/, ''));
    const tmp = `${target}.tmp`;
    const used = state && typeof state === 'object' && state.used ? state.used : {};
    fs.writeJsonSync(tmp, { used }, { spaces: 2 });
    fs.moveSync(tmp, target, { overwrite: true });
    return true;
  } catch {
    // 记录写不进去不该让整轮养号失败：最多下次可能重复说一句，比整轮挂掉强
    return false;
  }
}

/**
 * 取一条评论并立刻记账 —— 执行器就调这一个函数。
 *
 * @param {string[]} pool 当前词库（已解析成数组）
 * @param {{file?:string, rng?:() => number, atMs?:number}} [opts]
 * @returns {string} 词库为空时返回空串（调用方跳过评论动作）
 */
export function consumeComment(pool, opts = {}) {
  const list = (Array.isArray(pool) ? pool : []).filter(Boolean);
  if (!list.length) return '';
  const file = opts.file;
  const state = pruneCommentState(readCommentState(file), list);
  const text = pickComment(list, state, opts.rng || Math.random);
  if (!text) return '';
  writeCommentState(markCommentUsed(state, text, opts.atMs), file);
  return text;
}

/** 给界面看的统计：总共几条 / 还没用过几条 */
export function commentStats(pool, file) {
  const list = (Array.isArray(pool) ? pool : []).filter(Boolean);
  const state = readCommentState(file);
  return { total: list.length, fresh: freshCount(list, state) };
}
