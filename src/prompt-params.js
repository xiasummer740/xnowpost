/**
 * 生成指令的「常用参数」层 —— 2026-12-10 老板口径：
 * 「这个版块太专业了，站在普通用户的角度不会用也不会改，模拟用户视角去优化」
 *
 * 问题：出厂提示词是 197 / 140 行的专业说明书，普通用户打开只看到英文 JSON 字段名
 * （shot_type / camera_move / broll_keywords）和一串硬数字，既不知道改哪行、
 * 改错一处生成就崩（比如删掉 JSON 里一个逗号）。
 *
 * 做法：把散在正文各处的**硬数字**抽成占位符，用户在界面上填人话，程序负责替换：
 *
 *   正文第 148 行   `scene_text_zh`：中文字幕（**8-13 字** …）
 *               →  `scene_text_zh`：中文字幕（**{SUB_ZH_MIN}-{SUB_ZH_MAX} 字** …）
 *   界面标签        「每条字幕几个字」        [ 8 ] ~ [ 13 ]
 *
 * 三条边界：
 *   ① 只抽数字，不碰指令正文的措辞 —— 措辞是内容质量，改了没人验证过
 *   ② 出厂文件仍可整份手改（高级编辑），自定义版没有占位符时替换自动落空，不会坏
 *   ③ 参数文件在数据目录下，覆盖安装不丢；删掉它 = 全部回默认
 */
import fs from 'fs-extra';
import { dataPath } from './paths.js';

/**
 * 参数定义。type 决定界面控件：
 *   text 文本框 / int 整数 / num 小数 / pair 两个数字（范围）
 *
 * `only` 表示这条参数只影响哪个指令类型（video/post），空 = 两个都用。
 * 界面按 `only` 过滤，免得在「图文文案」tab 里显示只有视频才有的「镜头几秒」。
 */
export const PROMPT_PARAM_SPECS = [
  {
    key: 'priceText',
    label: '文案里报的起价',
    hint: '唯一允许写进文案的价格数字',
    type: 'text',
    def: '0.03 元',
    maxLen: 20,
  },
  {
    key: 'subZh',
    label: '每条字幕几个字',
    type: 'pair',
    def: [8, 13],
    min: 4,
    max: 40,
    only: 'video',
  },
  {
    key: 'shotSec',
    label: '每个镜头几秒',
    type: 'pair',
    def: [2.4, 3.6],
    min: 1,
    max: 15,
    step: 0.2,
    only: 'video',
  },
  {
    key: 'bodyZh',
    label: '图文正文多少字',
    type: 'pair',
    def: [120, 200],
    min: 40,
    max: 600,
    only: 'post',
  },
  {
    key: 'bodyEn',
    label: '英文正文多少词',
    type: 'pair',
    def: [100, 150],
    min: 30,
    max: 400,
    only: 'post',
  },
  {
    key: 'tagCount',
    label: '带几个话题标签',
    type: 'int',
    def: 7,
    min: 3,
    max: 15,
  },
];

const BY_KEY = new Map(PROMPT_PARAM_SPECS.map((s) => [s.key, s]));

/** 参数文件位置（数据目录下，跟 XNOWPOST_DATA_DIR 走） */
export function promptParamsPath() {
  return dataPath('config', 'prompt-params.json');
}

/** 全部默认值（深拷贝，调用方随便改不会污染定义） */
export function defaultPromptParams() {
  const out = {};
  for (const s of PROMPT_PARAM_SPECS) {
    out[s.key] = Array.isArray(s.def) ? s.def.slice() : s.def;
  }
  return out;
}

/** 把任意输入夹到规格范围内；不合法回落到默认值 */
function clampOne(spec, v) {
  if (spec.type === 'text') {
    const t = v === undefined || v === null ? '' : String(v).trim();
    if (!t) return spec.def;
    return t.slice(0, spec.maxLen || 40);
  }
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  const lo = typeof spec.min === 'number' ? spec.min : -Infinity;
  const hi = typeof spec.max === 'number' ? spec.max : Infinity;
  return Math.min(hi, Math.max(lo, n));
}

function clampPair(spec, v) {
  const d = spec.def;
  const arr = Array.isArray(v) ? v : [];
  let a = clampOne({ type: 'num', ...spec, def: d[0] }, arr[0]);
  let b = clampOne({ type: 'num', ...spec, def: d[1] }, arr[1]);
  if (a === null) a = d[0];
  if (b === null) b = d[1];
  // 用户把两个数填反了也算数，自动排序 —— 别让提示词出现「13-8 字」
  return a <= b ? [a, b] : [b, a];
}

/** 按规格规整一份参数（未知键丢掉，越界夹住） */
export function normalizePromptParams(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const out = {};
  for (const s of PROMPT_PARAM_SPECS) {
    const v = src[s.key];
    if (s.type === 'pair') out[s.key] = clampPair(s, v);
    else {
      const c = clampOne(s, v);
      out[s.key] = c === null ? s.def : c;
    }
  }
  return out;
}

/** 读参数：文件坏了 / 没有 → 全默认，绝不让生成因为参数文件挂掉 */
export function readPromptParams() {
  const p = promptParamsPath();
  let raw = null;
  try {
    if (fs.existsSync(p)) raw = JSON.parse(fs.readFileSync(p, 'utf-8'));
  } catch {
    raw = null;
  }
  return normalizePromptParams(raw);
}

/** 存参数（原子写）。传进来的只会是用户真改过的，仍按规格夹一遍 */
export function writePromptParams(patch) {
  const merged = normalizePromptParams({ ...readPromptParams(), ...(patch || {}) });
  const p = promptParamsPath();
  fs.ensureDirSync(dataPath('config'));
  const tmp = `${p}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(merged, null, 2), 'utf-8');
  fs.moveSync(tmp, p, { overwrite: true });
  return merged;
}

/** 恢复默认：删掉参数文件 */
export function resetPromptParams() {
  const p = promptParamsPath();
  if (fs.existsSync(p)) fs.removeSync(p);
  return defaultPromptParams();
}

/** 数字去掉多余小数尾巴：2.40 → 2.4、8 → 8 */
function numText(n) {
  return String(Math.round(Number(n) * 100) / 100);
}

/**
 * 把占位符换成用户的值。
 *
 * ⚠️ 用户自己整份改过指令（高级编辑）时，正文里可能根本没有占位符 ——
 *    这时所有 replace 都落空，返回原文本，不会坏。这是刻意设计。
 * ⚠️ 用全局正则：同一个占位符在正文里可能出现多次（价格在 4 处被提到）。
 * ⚠️ 替换值一律包成函数 `() => 值`：String.replace 的第二个参数传字符串时，
 *    里面的 `$&` `$$` `$1` 会被当成替换模式。价格填「$0.5」这种带美元符号的输入
 *    会被吃成占位符本身（2026-12-10 复审指出）。函数形式不走模式解析。
 */
export function applyPromptParams(text, params) {
  const s = text === undefined || text === null ? '' : String(text);
  if (!s) return '';
  const p = normalizePromptParams(params);

  return s
    .replace(/\{PRICE_TEXT\}/g, () => p.priceText)
    .replace(/\{SUB_ZH_MIN\}/g, () => numText(p.subZh[0]))
    .replace(/\{SUB_ZH_MAX\}/g, () => numText(p.subZh[1]))
    .replace(/\{SHOT_SEC_MIN\}/g, () => numText(p.shotSec[0]))
    .replace(/\{SHOT_SEC_MAX\}/g, () => numText(p.shotSec[1]))
    .replace(/\{BODY_ZH_MIN\}/g, () => numText(p.bodyZh[0]))
    .replace(/\{BODY_ZH_MAX\}/g, () => numText(p.bodyZh[1]))
    .replace(/\{BODY_EN_MIN\}/g, () => numText(p.bodyEn[0]))
    .replace(/\{BODY_EN_MAX\}/g, () => numText(p.bodyEn[1]))
    .replace(/\{TAG_COUNT\}/g, () => numText(p.tagCount));
}

/** 某条参数是否被用户改过（界面打「已自定义」标用） */
export function isParamModified(spec, params) {
  const p = normalizePromptParams(params);
  const v = p[spec.key];
  if (Array.isArray(spec.def)) return v[0] !== spec.def[0] || v[1] !== spec.def[1];
  return v !== spec.def;
}

/** 界面要的全部：规格 + 当前值 + 改没改 */
export function readPromptParamState() {
  const params = readPromptParams();
  return {
    params,
    specs: PROMPT_PARAM_SPECS.map((s) => ({
      key: s.key,
      label: s.label,
      hint: s.hint || '',
      type: s.type,
      def: s.def,
      min: s.min,
      max: s.max,
      step: s.step || 1,
      only: s.only || '',
      modified: isParamModified(s, params),
    })),
  };
}

/** 按指令类型筛出该显示哪些参数 */
export function specsForType(type) {
  return PROMPT_PARAM_SPECS.filter((s) => !s.only || s.only === type).map((s) => ({
    key: s.key,
    label: s.label,
    hint: s.hint || '',
    type: s.type,
    def: s.def,
    min: s.min,
    max: s.max,
    step: s.step || 1,
    only: s.only || '',
  }));
}

export { BY_KEY as PROMPT_PARAM_BY_KEY };
