import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const configPath = path.join(__dirname, '..', '..', 'config', 'platforms.json');

/**
 * 2026-12-31 B 机装机首次暴露：打包后这里必然读不到 platforms.json。
 *
 * 打包后 `__dirname` 是 `.../resources/app.asar/src/platforms`（代码在 asar 里），
 * `..\..\config` 落进 asar 内部 —— 而 `config/` 是 electron-builder.yml 的 extraResources
 * 放到 `.../resources/app.asar.unpacked/config/` 的，两边对不上，ENOENT。
 *
 * 后果不是"少打一条日志"：内置 FALLBACK_CONFIG 只有 tiktok 一家、时长还是旧的 [40,60]
 * （文件里是 [25,35]），另外 5 个平台（小红书/Instagram/YouTube/Facebook/X）在
 * getAllPlatforms / getVideoPlatforms / getPostPlatforms 里直接消失。
 * 所以按顺序试候选路径，第一个读得通的为准。
 */
const configCandidates = [
  configPath,
  path.join(__dirname.replace(/app\.asar(?!\.unpacked)/, 'app.asar.unpacked'), '..', '..', 'config', 'platforms.json'),
  ...(process.resourcesPath ? [path.join(process.resourcesPath, 'app.asar.unpacked', 'config', 'platforms.json')] : []),
];

// 内置最小配置（文件损坏时回退）
const FALLBACK_CONFIG = {
  tiktok: { name:'TikTok', video:{width:1080,height:1920,aspect:'9:16',duration:[40,60]}, post:{width:1080,height:1080,aspect:'1:1'}, subtitleLang:'cn+en', emoji:'🎵' }
};

let platformConfig;
for (const p of configCandidates) {
  try {
    platformConfig = JSON.parse(fs.readFileSync(p, 'utf-8'));
    break;
  } catch { /* 试下一个 */ }
}
if (!platformConfig) {
  console.warn('⚠️ platforms.json 读取失败，使用内置配置:', `试过 ${configCandidates.join(' | ')}`);
  platformConfig = FALLBACK_CONFIG;
}

export function getPlatformConfig(key) {
  return platformConfig[key] || null;
}

export function getAllPlatforms() {
  return Object.entries(platformConfig).map(([key, config]) => ({
    key,
    ...config,
  }));
}

export function getVideoPlatforms() {
  return Object.entries(platformConfig)
    .filter(([, config]) => config.video)
    .map(([key, config]) => ({ key, ...config }));
}

export function getPostPlatforms() {
  return Object.entries(platformConfig)
    .filter(([, config]) => config.post)
    .map(([key, config]) => ({ key, ...config }));
}

/**
 * 「系统认得哪些平台」—— **唯一来源**。
 *
 * 为什么要有它（2026-11-15）：加 YouTube 的时候发现 `platform` 的白名单散在 5 处
 * （`publish-marker.js` 的 KNOWN_PLATFORMS、`electron/main.js` 的两处
 * `['tiktok','instagram'].includes(...)`、资料同步脚本表、AI 助手的 JSON Schema enum），
 * 于是 YouTube 环境建出来了、登录上了、资料也抓到了，**但发布/采集入队一律被拒**：
 *   `platform 只支持 tiktok / instagram（收到 youtube）`
 * 这类"平台已经能用、界面却说它不存在"的问题，加平台时最容易漏。
 *
 * 现在的口径：平台清单 = `config/platforms.json` 的 key ∪ 内置核心（文件坏了也不至于
 * 把 tiktok 弄丢）。白名单一律从这里取，**不要再写字面量数组**。
 */
const CORE_PLATFORMS = ['tiktok', 'instagram', 'youtube'];

export function platformKeys() {
  return [...new Set([...CORE_PLATFORMS, ...Object.keys(platformConfig || {})])];
}

export function isKnownPlatform(key) {
  return platformKeys().includes(String(key || '').trim().toLowerCase());
}

/**
 * 已接发布器的平台（含 TikTok / Ins 的老实现，它们没走适配器）。
 * 与 `src/publisher/index.js` 的分派保持一致：那里 `getAdapter()` 取不到就回退老分支。
 */
export const PUBLISH_PLATFORMS = ['tiktok', 'instagram', 'youtube'];

/** 平台显示名（日志/界面用；未知平台回退成大写的 key） */
export function platformName(key) {
  const k = String(key || '').trim().toLowerCase();
  return platformConfig?.[k]?.name || (k ? k[0].toUpperCase() + k.slice(1) : '');
}

