import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const configPath = path.join(__dirname, '..', '..', 'config', 'platforms.json');

// 内置最小配置（文件损坏时回退）
const FALLBACK_CONFIG = {
  tiktok: { name:'TikTok', video:{width:1080,height:1920,aspect:'9:16',duration:[40,60]}, post:{width:1080,height:1080,aspect:'1:1'}, subtitleLang:'cn+en', emoji:'🎵' }
};

let platformConfig;
try {
  platformConfig = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
} catch (e) {
  console.warn('⚠️ platforms.json 读取失败，使用内置配置:', e.message);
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

