/**
 * 视频规格体检 —— 发布前先看清楚"这条视频能不能上这个平台"。
 *
 * 2026-11-13 做「内容生成适配 Ins」时加的。查了当天那条视频是 1080×1920（正好 9:16）、
 * 24 秒、h264+aac —— 完全符合 Ins Reels。但那是**碰巧**（TikTok 也是竖屏），
 * 一旦哪天生成链路换了比例/时长，发上去就是被裁切或直接被拒，
 * 而发布器的报错只会说"点了 Share 没确认"，根本看不出是视频本身不合规。
 *
 * 所以：发布前用 ffprobe 读一遍，**不合规就不发**，并说清该怎么改。
 * 判据来自平台公开要求（2026-11 版）：
 *   Instagram Reels: 9:16 竖屏推荐；时长 3 秒–15 分钟；h264 + aac 最稳
 *   TikTok:          9:16 竖屏；时长 3 秒–10 分钟；同编码
 */

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/** 各平台对竖屏视频的要求（写在这里，别散落到各处 if） */
export const VIDEO_RULES = {
  instagram: {
    label: 'Instagram Reels',
    minSec: 3,
    maxSec: 15 * 60,
    // 宽高比 = 宽/高。9:16 = 0.5625。允许 4:5(0.8) 到 9:16.5 区间，超出就该警告
    aspectMin: 0.5,
    aspectMax: 0.82,
    idealAspect: 0.5625,
  },
  tiktok: {
    label: 'TikTok',
    minSec: 3,
    maxSec: 10 * 60,
    aspectMin: 0.5,
    aspectMax: 0.82,
    idealAspect: 0.5625,
  },
};

/**
 * 纯函数：拿 ffprobe 的 stream/format 结果判断合规性。
 * 单独抽出来是为了能单测（不用真跑 ffprobe）。
 * @returns {{ok:boolean, errors:string[], warnings:string[], spec:object}}
 */
export function judgeVideoSpec(probe, platform = 'instagram') {
  const rule = VIDEO_RULES[platform] || VIDEO_RULES.instagram;
  const errors = [];
  const warnings = [];

  const streams = Array.isArray(probe?.streams) ? probe.streams : [];
  const v = streams.find((s) => s.codec_type === 'video');
  const a = streams.find((s) => s.codec_type === 'audio');
  if (!v) {
    return { ok: false, errors: ['这条文件里没有视频流（可能不是 mp4，或生成失败）'], warnings, spec: {} };
  }

  const width = Number(v.width) || 0;
  const height = Number(v.height) || 0;
  const duration = Number(probe?.format?.duration ?? v.duration ?? 0);
  const aspect = height > 0 ? width / height : 0;

  const spec = {
    width,
    height,
    aspect: Number(aspect.toFixed(4)),
    duration: Number(duration.toFixed(2)),
    videoCodec: v.codec_name || '',
    audioCodec: a ? (a.codec_name || '') : '',
    sampleRate: a ? Number(a.sample_rate) || 0 : 0,
    frameRate: v.r_frame_rate || '',
    sizeMB: probe?.format?.size ? Number((Number(probe.format.size) / 1024 / 1024).toFixed(1)) : 0,
  };

  // ① 竖屏
  if (width > 0 && height > 0) {
    if (width > height) {
      errors.push(`这是横屏（${width}×${height}）：${rule.label} 要竖屏，横屏发上去会被裁成中间一条`);
    } else if (aspect < rule.aspectMin || aspect > rule.aspectMax) {
      warnings.push(`宽高比 ${aspect.toFixed(3)} 不是 ${rule.idealAspect}（9:16）：${rule.label} 会加黑边或轻微裁切`);
    }
  }

  // ② 时长
  if (!(duration > 0)) {
    warnings.push('读不到时长（ffprobe 没给 duration），发之前最好人工看一眼');
  } else {
    if (duration < rule.minSec) errors.push(`时长 ${duration.toFixed(1)} 秒，${rule.label} 要求至少 ${rule.minSec} 秒`);
    if (duration > rule.maxSec) errors.push(`时长 ${duration.toFixed(0)} 秒，${rule.label} 上限 ${Math.round(rule.maxSec / 60)} 分钟`);
  }

  // ③ 编码（不是硬拦，但明确说清楚：h264/aac 最稳）
  if (spec.videoCodec && !/^h264$/.test(spec.videoCodec)) {
    warnings.push(`视频编码是 ${spec.videoCodec}，平台最稳的是 h264（其它编码可能转码失败）`);
  }
  if (!a) {
    warnings.push('这条没有音轨：能发但观感差（静音视频在 Reels 里几乎没人看完）');
  } else if (spec.audioCodec && !/^aac$/.test(spec.audioCodec)) {
    warnings.push(`音频编码是 ${spec.audioCodec}，最稳的是 aac`);
  }

  return { ok: errors.length === 0, errors, warnings, spec };
}

/** 真跑 ffprobe 读一条视频 */
export async function probeVideo(file) {
  if (!file || !fs.existsSync(file)) throw new Error(`视频文件不存在: ${file}`);
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      ['-v', 'quiet', '-print_format', 'json', '-show_streams', '-show_format', file],
      { windowsHide: true, timeout: 30000, maxBuffer: 4 * 1024 * 1024 },
    );
    return JSON.parse(stdout || '{}');
  } catch (e) {
    throw new Error(`读视频规格失败（ffprobe）: ${String(e.message || e).split('\n')[0]}`);
  }
}

/**
 * 发布前的体检入口：读 + 判，一步到位。
 * @returns {Promise<{ok:boolean, errors:string[], warnings:string[], spec:object}>}
 */
export async function checkVideoForPlatform(file, platform = 'instagram') {
  let probe = {};
  try {
    probe = await probeVideo(file);
  } catch (e) {
    // 读不到规格不该拦住发布（ffprobe 可能不在 PATH）—— 但要留一条警告
    return { ok: true, errors: [], warnings: [`${e.message}（不影响发布，但没法校验规格）`], spec: {} };
  }
  return judgeVideoSpec(probe, platform);
}
