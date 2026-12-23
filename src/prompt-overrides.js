/**
 * 生成指令（提示词）的用户覆盖层 —— 2026-12-10 老板口径：
 * 「视频生成的指令现在也是写死的，可以放在养号设置里一起，不用的用户也可以自定义配置，
 *   适应不同用户」
 *
 * 三级来源（跟 requirements.txt 那套完全同构，别再发明第二套）：
 *   ① <数据目录>/config/prompts/content_video.txt —— 用户改过的（覆盖安装不会丢）
 *   ② config/prompts/content_video.txt         —— 出厂原文，只读，永远不动
 *   恢复默认 = 删掉 ①
 *
 * 生效判定在引擎里（src/engine/text.js 的 loadPrompt），它按同一个
 * XNOWPOST_DATA_DIR 拼路径；这里只负责界面侧的读写。
 */
import fs from 'fs-extra';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dataPath } from './paths.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FACTORY_DIR = path.join(HERE, '..', 'config', 'prompts');

/** 可编辑的指令类型（界面按这个顺序出 tab，加新类型只改这里） */
export const PROMPT_TYPES = [
  { key: 'video', label: '视频脚本', file: 'content_video.txt' },
  { key: 'post', label: '图文文案', file: 'content_post.txt' },
];

/** 指令类型对应的文件名；不认识返回空 */
function fileOf(key) {
  const t = PROMPT_TYPES.find((x) => x.key === key);
  return t ? t.file : '';
}

/** 用户覆盖文件的位置（数据目录下，跟着 XNOWPOST_DATA_DIR 走） */
export function promptOverridePath(key) {
  const f = fileOf(key);
  return f ? dataPath('config', 'prompts', f) : '';
}

/** 出厂原文可能是几个位置里挑第一个读得到的 */
function factoryCandidates(file) {
  const out = [path.join(FACTORY_DIR, file)];
  // 打包后本模块被 import 时 __dirname 是 `...\app.asar\src`，
  // 但 electron-builder 只把 config/ 解到 app.asar.unpacked 下 —— asar 里没有这个目录
  // （2026-12-10 装机实测：界面 textarea 空白，就是这里读不到）。
  const rp = typeof process.resourcesPath === 'string' ? process.resourcesPath : '';
  if (rp) out.push(path.join(rp, 'app.asar.unpacked', 'config', 'prompts', file));
  return out;
}

/** 出厂原文 —— 只读，永远不动 */
export function readFactoryPrompt(key) {
  const f = fileOf(key);
  if (!f) return '';
  for (const p of factoryCandidates(f)) {
    try {
      if (fs.existsSync(p)) return fs.readFileSync(p, 'utf-8');
    } catch {
      /* 试下一个位置 */
    }
  }
  return '';
}

/** 用户改过的；没改过返回 '' */
export function readPromptOverride(key) {
  const p = promptOverridePath(key);
  if (!p) return '';
  try {
    return fs.existsSync(p) ? fs.readFileSync(p, 'utf-8') : '';
  } catch {
    return '';
  }
}

/**
 * 存用户版。传空/全空白 = 恢复默认（删覆盖文件）。
 * 原子写：中途断电不会留半个 txt。
 */
export function writePromptOverride(key, text) {
  const p = promptOverridePath(key);
  if (!p) throw new Error(`未知的指令类型: ${key}`);
  const s = text === undefined || text === null ? '' : String(text);
  if (!s.trim()) return resetPromptOverride(key);
  fs.ensureDirSync(path.dirname(p));
  const tmp = `${p}.tmp`;
  fs.writeFileSync(tmp, s, 'utf-8');
  fs.moveSync(tmp, p, { overwrite: true });
  return s;
}

/** 恢复默认：删掉用户版，下次生成就用出厂原文 */
export function resetPromptOverride(key) {
  const p = promptOverridePath(key);
  if (p && fs.existsSync(p)) fs.removeSync(p);
  return '';
}

/** 界面一次要看的全部：出厂原文 + 用户版 + 改没改过 + 当前生效的是哪个 */
export function readPromptState(key) {
  const t = PROMPT_TYPES.find((x) => x.key === key);
  if (!t) return null;
  const factory = readFactoryPrompt(key);
  const custom = readPromptOverride(key);
  return {
    key: t.key,
    label: t.label,
    factory,
    custom,
    modified: custom.trim() !== '',
    effective: custom.trim() ? custom : factory,
  };
}

export function readAllPromptStates() {
  return PROMPT_TYPES.map((t) => readPromptState(t.key)).filter(Boolean);
}
