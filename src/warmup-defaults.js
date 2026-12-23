/**
 * 养号全局默认值 —— 配一次，所有养号闹钟共用
 *
 * 背景（2026-12-10 老板要求）：「你现在这样我每个闹钟都要设置一次，能不能左侧列表加个页面，
 * 用来专门配置这些，一次就搞定」。之前搜索词/每号上限/节奏只能一个闹钟一个闹钟地填。
 *
 * 规则：
 *   - 闹钟里留空 → 用这里的值
 *   - 闹钟里填了 → 用闹钟的（个别号要特殊节奏时仍能覆盖）
 *   - 这里也留空 → 脚本自己的默认值（WARMUP_DEFAULTS / DEFAULT_KEYWORDS）
 *
 * 存在 <数据目录>/config/warmup-defaults.json，跟 user.json / schedule.json 同一个目录，
 * 覆盖安装不会丢。
 */
import fs from 'fs-extra';
import { dataPath } from './paths.js';
import { parseComments, joinComments } from './warmup-comments.js';
import { parseKeywords } from './warmup-keywords.js';

export const WARMUP_DEFAULTS_REL = 'config/warmup-defaults.json';

/** 全局页字段名 → 闹钟（job）上的键名 */
export const FIELD_TO_JOB_KEY = {
  keywords: 'warmupKeywords',
  likes: 'warmupLikes',
  favorites: 'warmupFavorites',
  follows: 'warmupFollows',
  searchEveryMin: 'warmupSearchEveryMin',
  searchEveryMax: 'warmupSearchEveryMax',
  gapMin: 'warmupGapMin',
  gapMax: 'warmupGapMax',
  // 2026-12-14：「养到几点就停」。字符串 HH:MM（不是整数），单独在 normalize 里校验。
  // 不加进这张表 → 调度器 applyWarmupDefaults 之后也拿不到全局设的值（复审 P2）。
  endBefore: 'warmupEndBefore',
  // 2026-12-16：评论。词库（comments）是**多行文本**，跟 keywords 的逗号串不是一回事，
  // 在 normalize 里单独分支处理。注意班表（scheduler）**不要**把它 pushIfSet 进命令行 ——
  // 多行文本过命令行会被截断/转义搞坏，执行器直接读这份 config 文件。
  comments: 'warmupComments',
  commentsPerAccount: 'warmupCommentsPerAccount',
};

/** 各字段允许的整数范围（超界不是报错，是夹到边界 —— 老板填 999 就按最大值跑） */
const INT_RANGES = {
  likes: [0, 20],
  favorites: [0, 20],
  follows: [0, 10],
  // 每号最多评论几条。上界 10 是硬护栏：真人一天在一个平台刷 40 条视频最多也就聊两三句，
  // 开太大等于自己按着平台的风控阈值往上顶。
  commentsPerAccount: [0, 10],
  // 下界必须是 0：两个格子都填 0 = 这一轮不搜词（老板 2026-12-16 口径，默认也是 [0,0]）。
  // 夹到 1 的话界面上填的 0 会被悄悄改成 1，用户以为关掉了搜索，实际每刷一条就跳一次搜索页。
  searchEveryMin: [0, 30],
  searchEveryMax: [0, 30],
  gapMin: [0, 600],
  gapMax: [0, 600],
};

/** 「没设」的统一判定：空白字符串也算没设（跟 scheduler 里 pushIfSet 同一口径） */
export function isUnset(v) {
  return v === undefined || v === null || String(v).trim() === '';
}

/**
 * 把界面传来的原始对象归一成可存的样子。
 * 全空返回 {}（= 全走脚本默认），非数字的整数位丢掉而不是 NaN。
 */
export function normalizeWarmupDefaults(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const out = {};
  for (const key of Object.keys(FIELD_TO_JOB_KEY)) {
    const v = src[key];
    if (key === 'keywords') {
      // 预设里 keywords 是数组（DEFAULT_KEYWORDS 那种），界面也可能直接传数组，
      // 一律先 join 成逗号串再存 —— 文件里只放一种形态，读的地方不用分支。
      //
      // 2026-12-17：界面上的关键词框从单行 input 换成了多行 textarea（一行一个词，
      // 跟「评论词库」同一个手感），所以这里不能再只 trim —— 多行原文存进去后，
      // 调度器会 `--keywords "词1\n词2"` 原样丢给命令行，Windows 上换行会被当参数
      // 分隔符吃掉后半截。统一走 parseKeywords（它认逗号/顿号/分号/换行）归一成
      // 逗号串，存盘与下发都只有一种形态。
      const list = parseKeywords(Array.isArray(v) ? v.join(',') : String(v || ''));
      if (list.length) out[key] = list.join(',');
      continue;
    }
    if (key === 'comments') {
      // 评论存成**多行文本**（一条一行），不能 join 逗号 —— 评论本身带逗号，
      // 从逗号还原回去会把「讲得好，但落地真难」劈成两条半句。
      const list = parseComments(Array.isArray(v) ? v : String(v || ''));
      if (list.length) out[key] = joinComments(list);
      continue;
    }
    if (isUnset(v)) continue;
    // endBefore 是「HH:MM」字符串，不能走下面的 parseInt（会变成 18 或 NaN）
    if (key === 'endBefore') {
      const m = /^(\d{1,2}):(\d{2})$/.exec(String(v).trim());
      if (m) {
        const h = Number(m[1]);
        const mm = Number(m[2]);
        if (h >= 0 && h <= 23 && mm >= 0 && mm <= 59) {
          out[key] = `${String(h).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
        }
      }
      continue;
    }
    const n = Number.parseInt(String(v).trim(), 10);
    if (!Number.isFinite(n)) continue;
    const [lo, hi] = INT_RANGES[key] || [0, 99999];
    out[key] = Math.min(hi, Math.max(lo, n));
  }
  // 区间写反（min>max）时对调，别让脚本收到 10~3 这种区间后自己抽个空
  for (const [loKey, hiKey] of [['searchEveryMin', 'searchEveryMax'], ['gapMin', 'gapMax']]) {
    if (out[loKey] != null && out[hiKey] != null && out[loKey] > out[hiKey]) {
      const t = out[loKey];
      out[loKey] = out[hiKey];
      out[hiKey] = t;
    }
  }
  return out;
}

/** 读全局默认；文件不存在/坏了都返回 {} —— 养号照常跑，只是回落到脚本默认 */
export function readWarmupDefaults(file) {
  const target = file || dataPath(WARMUP_DEFAULTS_REL);
  try {
    if (!fs.existsSync(target)) return {};
    return normalizeWarmupDefaults(fs.readJsonSync(target));
  } catch {
    return {};
  }
}

/** 写全局默认（原子写：先写临时文件再 rename，中途断电不会留半个 JSON） */
export function writeWarmupDefaults(raw, file) {
  const target = file || dataPath(WARMUP_DEFAULTS_REL);
  const clean = normalizeWarmupDefaults(raw);
  writeDefaultsRaw(clean, target);
  return clean;
}

/**
 * 原样原子写（不跑 normalize）。
 * 只给 `patchWarmupDefaults` 用：patch 只改传入的那几个键，其它键是上一版写下的合法数据，
 * 重跑一遍今天的 normalize 等于拿新规则悄悄改写用户的历史值（实测 80 字旧评论被截成 60）。
 */
function writeDefaultsRaw(obj, target) {
  fs.ensureDirSync(target.replace(/[\\/][^\\/]+$/, ''));
  const tmp = `${target}.tmp`;
  fs.writeJsonSync(tmp, obj, { spaces: 2 });
  fs.moveSync(tmp, target, { overwrite: true });
}

/** 原样读（不跑 normalize）：文件不存在或坏了返回 {} */
function readDefaultsRaw(target) {
  try {
    if (!fs.existsSync(target)) return {};
    const j = fs.readJsonSync(target);
    return j && typeof j === 'object' && !Array.isArray(j) ? j : {};
  } catch {
    return {};
  }
}

/**
 * 把全局默认合并进一个闹钟：闹钟自己填了的保留，留空的用全局值。
 * 返回新对象，不改原 job（调用方可能还要拿原值写日志）。
 */
export function applyWarmupDefaults(job, defaults) {
  const d = defaults && typeof defaults === 'object' ? defaults : {};
  const out = { ...(job || {}) };
  for (const [key, jobKey] of Object.entries(FIELD_TO_JOB_KEY)) {
    if (!isUnset(out[jobKey])) continue;
    if (isUnset(d[key])) continue;
    out[jobKey] = d[key];
  }
  return out;
}

/**
 * 部分更新：只动传入的那几个键，没提到的键原样保留。
 *
 * 为什么要有它（2026-12-16）：「评论词库」是独立页面，走的是同一个 IPC。
 * `writeWarmupDefaults` 是**整份覆盖写**，独立页面只传 `{comments}` 的话，
 * 老板在「养号设置」里填的赞/藏/关注/节奏会当场被清空 —— 这种事故比 bug 更难看出来。
 *
 * 两个语义必须分清：
 *   - 传了某个键但值是空的（比如把关键词清空，想让脚本回内置默认）→ 这个键被**删掉**，这是清空语义；
 *   - 压根没说这个键（raw 里没有）→ 保留文件里原来的值。
 * 所以判断只能用 `key in src`，不能看"值是不是空"。
 */
export function patchWarmupDefaults(partial, file) {
  const target = file || dataPath(WARMUP_DEFAULTS_REL);
  const src = partial && typeof partial === 'object' ? partial : {};
  // 用原样读 + 原样写：没被这次 patch 提到的键，连一个字符都不该变。
  const prev = readDefaultsRaw(target);
  const next = normalizeWarmupDefaults(src);
  for (const key of Object.keys(FIELD_TO_JOB_KEY)) {
    if (!(key in src)) continue;
    if (key in next) prev[key] = next[key];
    else delete prev[key];
  }
  writeDefaultsRaw(prev, target);
  return prev;
}
