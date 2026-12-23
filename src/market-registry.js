/**
 * 自定义市场注册表（2026-12-22 老板口径：「市场改成可自定义列表（行业词库可编辑，
 * 不再只有海外/国内）」）。
 *
 * 数据只有一份：`<数据目录>/config/markets.json`，**只由主进程写**
 * （config:save → saveCustomMarkets）。渲染进程拿不到这个文件，只能走 IPC ——
 * 两个进程各写各的，迟早互相覆盖（user.json 就是这么定规矩的，沿用）。
 *
 * 内置两个市场（overseas / domestic）继续住在 `src/engine/market.js` 的 MARKETS 里：
 * 它们的 business / cover / forbidden 是出厂就能用的成品，而且 `forbidden` 是市场隔离的
 * 护栏，用户不许改（见 engine/market.js:94-108）。本模块只负责把用户自建的市场
 * 转成**和内置同形状**的定义，这样 getMarket / coverCopy / marketLeak 一行逻辑都不用改。
 *
 * 文件形状：
 *   { "markets": [ { key, label, business, audience, payment, coverSoft, coverCta, coverBottom, isolate: [] } ] }
 *
 * 规范化（脏数据一律丢，不能让它挡住出片）：
 *   · key 必须 ^[a-z][a-z0-9_-]{1,23}$，且不得是 overseas / domestic（撞内置整项丢弃）；
 *   · label 空且其它字段全空 → 丢弃；同 key 只认第一个；
 *   · isolate 去重、trim、去空串；空数组 = 该市场不检测串台；
 *   · 文件读坏 / 不存在 → []。
 *
 * 关于和 `engine/market.js` 的循环 import（本文件 import 它取 MARKETS，它 import 本文件
 * 取 marketDef / allMarketKeys）：**是有意保留的静态循环，不会死锁**。
 *   · registry 只导出函数声明（声明提升，import 方立刻拿到已初始化的绑定）；
 *   · 两个模块都只在**函数体内**访问对方的绑定，模块顶层求值阶段互不读取
 *     （所以 BUILTIN_KEYS 写成字面量，不写 Object.keys(MARKETS) —— 那会在 TDZ 里炸）；
 *   · `tests/unit/market-registry.test.js` 只 import 本文件就能跑通，等于每次都验证了这一点。
 * 为什么不按备选方案做：`await import()` 会把 getMarket / coverCopy / marketLeak 这些
 * **40 多个同步调用点**全变成异步；`createRequire` 同步 require 一个 ESM 模块要求
 * Node ≥ 22.12，而主进程跑的是 Electron 自带的 Node，版本不归我们选。
 */
import path from 'path';
import fs from 'fs-extra';
import { dataPath } from './paths.js';
import { MARKETS } from './engine/market.js';
import { ctaPlainOf } from './market-override.js';

/** 合法 key：小写字母开头，2-24 位 */
const KEY_RE = /^[a-z][a-z0-9_-]{1,23}$/;
/** 内置市场 key（字面量，理由见文件头：循环 import 下不能读 MARKETS） */
export const BUILTIN_MARKETS = Object.freeze(['overseas', 'domestic']);
/** 自定义市场没填封面文案时的兜底：行业中性，不预设卖便宜也不预设卖高端 */
const COVER_FALLBACK = Object.freeze({
  soft: '想了解更多？继续往下看',
  cta: '立即了解',
  ctaPlain: '立即了解',
  bottom: '响应快 · 稳定可靠',
});

function targetFile(file) {
  return file || dataPath('config', 'markets.json');
}

function text(v) {
  return typeof v === 'string' ? v.trim() : '';
}

/** 只有合法且不撞内置的 key 才算数（撞内置的整项丢弃，绝不让用户改到内置市场） */
function legalKey(raw) {
  const k = text(raw).toLowerCase();
  if (!KEY_RE.test(k)) return '';
  return BUILTIN_MARKETS.includes(k) ? '' : k;
}

function normalizeIsolate(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const w = item.trim();
    if (!w || seen.has(w)) continue;
    seen.add(w);
    out.push(w);
  }
  return out;
}

function normalizeItem(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const key = legalKey(raw.key);
  if (!key) return null;
  const item = {
    key,
    label: text(raw.label),
    business: text(raw.business),
    audience: text(raw.audience),
    payment: text(raw.payment),
    coverSoft: text(raw.coverSoft),
    coverCta: text(raw.coverCta),
    coverBottom: text(raw.coverBottom),
    isolate: normalizeIsolate(raw.isolate),
  };
  // 空壳项（名字没填、别的也没填）丢掉：否则界面里会长出一行没标题的空市场
  const hasContent = item.label || item.business || item.audience || item.payment
    || item.coverSoft || item.coverCta || item.coverBottom || item.isolate.length > 0;
  return hasContent ? item : null;
}

function normalizeList(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    const norm = normalizeItem(item);
    if (!norm || seen.has(norm.key)) continue;   // 同 key 只认第一个
    seen.add(norm.key);
    out.push(norm);
  }
  return out;
}

/** 隔离词 → 检测规则。转义正则元字符：用户填 `DOU+`、`10%` 也不会把正则拼坏 */
function escapeRe(word) {
  return String(word).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function compileForbidden(isolate) {
  return isolate.map((w) => ({ re: new RegExp(escapeRe(w), 'i'), why: `自定义隔离词「${w}」` }));
}

/** 自定义项 → 与内置同形状的 market 定义（getMarket / coverCopy / marketLeak 直接吃） */
function defFromCustom(m) {
  const cta = m.coverCta || COVER_FALLBACK.cta;
  return {
    key: m.key,
    label: m.label || m.key,
    // 三行业务留空时不编行业：business 退回 label（提示词里那句「只许讲这一组业务」才不空着），
    // audience / payment 空着就是空着 —— 空的项 marketRuleText 本来就不写那一行
    audience: m.audience,
    business: m.business || m.label || m.key,
    payment: m.payment,
    cover: {
      soft: m.coverSoft || COVER_FALLBACK.soft,
      cta,
      ctaPlain: ctaPlainOf(cta),
      bottom: m.coverBottom || COVER_FALLBACK.bottom,
    },
    // 给提示词用的"人话"禁用词表；空数组 = 这个市场不检测串台
    forbiddenWords: m.isolate.slice(),
    forbidden: compileForbidden(m.isolate),
  };
}

/** 读并规范化自定义市场列表。读不到 / 读坏 / 没权限一律 [] */
export function readCustomMarkets(file) {
  const target = targetFile(file);
  try {
    if (!fs.existsSync(target)) return [];
    const raw = fs.readJsonSync(target);
    return normalizeList(raw && raw.markets);
  } catch {
    // 配置问题不该挡住出片：当"没有自定义市场"处理，主进程保存时会重写
    return [];
  }
}

/** 全部市场 key：内置两个在前，自定义在后 */
export function allMarketKeys(file) {
  return [...BUILTIN_MARKETS, ...readCustomMarkets(file).map((m) => m.key)];
}

/** 这个 key 认不认得（内置 or 自定义）。认不出来 = 脏配置，调用方自己决定怎么兜底 */
export function isKnownMarket(key, file) {
  const k = text(key).toLowerCase();
  if (!k) return false;
  // 内置的先判：老机器（没有 markets.json）在这里就返回，一次盘都不读
  if (BUILTIN_MARKETS.includes(k)) return true;
  return readCustomMarkets(file).some((m) => m.key === k);
}

/**
 * 按 key 取市场定义：内置直接给 MARKETS 里的原件，自定义转成同形状。
 * 未知 key 返回 null（调用方按原来的空值分支走）。
 */
export function marketDef(key, file) {
  const k = text(key).toLowerCase();
  if (!k) return null;
  if (MARKETS[k]) return MARKETS[k];
  const custom = readCustomMarkets(file).find((m) => m.key === k);
  return custom ? defFromCustom(custom) : null;
}

/**
 * 保存自定义市场（**只给主进程调**）。
 * 先规范化再落盘：界面传什么进来都不能把脏 key 写进 markets.json。
 * @returns {Array} 真正写下去的列表（规范化之后的），调用方拿它回读给界面
 */
export function saveCustomMarkets(list, file) {
  const markets = normalizeList(list);
  const target = targetFile(file);
  fs.ensureDirSync(path.dirname(target));   // mkdirp
  fs.writeJsonSync(target, { markets }, { spaces: 2 });
  return markets;
}

/** 界面下拉 / 分组用的市场清单：内置两项带 builtin=true，自定义在后面 */
export function marketOptions(file) {
  const builtin = BUILTIN_MARKETS.map((key) => ({ key, label: MARKETS[key].label, builtin: true }));
  const custom = readCustomMarkets(file).map((m) => ({ key: m.key, label: m.label || m.key, builtin: false }));
  return [...builtin, ...custom];
}
