/**
 * 「这条内容该做成什么规格」—— 平台 × 形态 → 分辨率 / 时长 / 字幕语言。
 *
 * 为什么需要这一层（2026-11-15）：YouTube 接进来的时候发现一个硬矛盾 ——
 *   `config/platforms.json` 里 YouTube 写的是 **1920×1080 / 60–90s 横屏**，
 *   而现有生成流程产出的是 **1080×1920 / 25–35s 竖屏**（TikTok 口径）。
 *   照配置直接生成，等于为了 YouTube 另起一条横屏产线；而**竖屏 30 秒上传到 YouTube
 *   会被当成 Shorts**（Studio 发布面板里给的就是 /shorts/ 链接）。
 *
 * 所以先定口径（祥哥 2026-11-15 定的方向：先能发，再谈长视频）：
 *   · `youtube` 默认形态 = **shorts**（竖屏，≤60s，现有内容直接能用，不另开产线）
 *   · `--format long` / `XNOWPOST_YT_FORMAT=long` 才走 1920×1080 / 60–90s
 *   · 其它平台按 `config/platforms.json` 原样返回（TikTok 竖屏、X/FB 横屏…）
 *
 * 这里只做**纯计算**（不碰浏览器、不调 ffmpeg），单测在 tests/unit/platform-spec.test.js。
 */
import { getPlatformConfig } from './platforms/index.js';

/** YouTube 的两种形态（竖屏 Shorts / 横屏长视频） */
export const YOUTUBE_FORMATS = {
  shorts: {
    width: 1080, height: 1920, aspect: '9:16',
    duration: [20, 60],     // 生成侧的目标区间（现有内容 25–35s 落在里面）
    maxDurationSec: 180,    // YouTube Shorts 硬上限：≤3 分钟（超了就不是 Shorts 了）
    subtitleLang: 'en',
  },
  long: {
    width: 1920, height: 1080, aspect: '16:9',
    duration: [60, 90],
    maxDurationSec: 12 * 3600,
    subtitleLang: 'en',
  },
};

/**
 * 解析某个平台要生成的视频规格。
 * @param {string} platform 平台 key
 * @param {{format?: string}} [opts] format: youtube 专用（'shorts' | 'long'）
 * @returns {{platform:string, format:string, width:number, height:number, aspect:string, duration:number[], subtitleLang:string, maxDurationSec?:number}}
 */
export function resolveVideoSpec(platform, opts = {}) {
  const key = String(platform || '').toLowerCase();
  const cfg = getPlatformConfig(key) || {};

  if (key === 'youtube') {
    const fmt = String(opts.format || '').toLowerCase() === 'long' ? 'long' : 'shorts';
    return { platform: key, format: fmt, ...YOUTUBE_FORMATS[fmt] };
  }

  const v = cfg.video || {};
  return {
    platform: key,
    format: 'default',
    width: Number(v.width) || 1080,
    height: Number(v.height) || 1920,
    aspect: v.aspect || '9:16',
    duration: Array.isArray(v.duration) ? v.duration : [25, 35],
    subtitleLang: cfg.subtitleLang || '',
  };
}

/**
 * 已经做好的视频（ffprobe 结果）会被平台当成什么形态？
 *
 * 这个判断只用来**打日志/告警**，不拦发布 —— 拦错了比不拦更烦人
 * （比如 61 秒的竖屏视频，官方仍可能给 Shorts 位，谁也没法在本地确证）。
 *
 * @param {{width:number,height:number,durationSec:number}|null} probe
 * @param {object} spec resolveVideoSpec() 的结果
 * @returns {{verdict:'shorts'|'long'|'unknown', portrait:boolean, warnings:string[]}}
 */
export function classifyVideo(probe, spec) {
  if (!probe || !probe.width || !probe.height) {
    return { verdict: 'unknown', portrait: false, warnings: ['读不到视频分辨率（ffprobe 失败）'] };
  }
  const portrait = probe.height >= probe.width;
  const warnings = [];
  const dur = Number(probe.durationSec) || 0;

  if (spec.platform === 'youtube' && spec.format === 'shorts') {
    if (!portrait) warnings.push('这条是横屏 —— YouTube 不会当 Shorts，会按普通视频展示');
    if (dur > (spec.maxDurationSec || 180)) {
      warnings.push(`时长 ${dur.toFixed(1)}s 超过 Shorts 上限 ${spec.maxDurationSec}s，会被当成普通视频`);
    }
  }
  return { verdict: portrait ? 'shorts' : 'long', portrait, warnings };
}

/** 给日志用的一句话（中英混排会在一行里，别太长） */
export function describeSpec(spec) {
  const d = Array.isArray(spec.duration) ? `${spec.duration[0]}–${spec.duration[1]}s` : '';
  return `${spec.platform}${spec.format !== 'default' ? `/${spec.format}` : ''} ${spec.width}×${spec.height} ${spec.aspect || ''} ${d}`.trim();
}
