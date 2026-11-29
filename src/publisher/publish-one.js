/**
 * 「发布这一条」—— **唯一的实现**，界面（`electron/main.js#publishOne`）和 CLI
 * （`src/publisher/index.js`）都走这里。
 *
 * 为什么要有它（2026-11-15 审计 P1-6）：发布分派原来有两套 ——
 * CLI 先问 `getAdapter()`（新抽象层），界面那条路只有 `if instagram / else publishToTikTok`。
 * 结果同一个平台在两条路上行为不一样，已经出过两次事故：
 *   · Ins 发布成功但标记没按平台写（界面又往 `.published` 兜底写了一条"未确认"）
 *   · YouTube 环境被界面拿去做 **TikTok 发布**（适配器压根没被问）
 * 现在分派只有这一份；两个入口只负责"选哪条内容、发到哪个环境"。
 *
 * 依赖可注入（`deps`），便于单测：不需要真浏览器就能覆盖
 * "适配器优先 / 老实现回退 / 没视频怎么报错 / dry-run 不写标记"。
 */
import fs from 'node:fs';
import path from 'node:path';
import { markerFileFor } from '../publish-marker.js';
import { runPublishPipeline } from './base.js';
import { getAdapter, REGISTERED_ADAPTERS } from './adapters.js';

/** 默认依赖：懒加载老实现（TikTok/Ins 的 2200 行不想在只发 YouTube 时也加载） */
const defaultDeps = {
  getAdapter,
  runPublishPipeline,
  loadTikTok: async () => (await import('./tiktok.js')).publishToTikTok,
  loadInstagram: async () => (await import('./instagram.js')).publishToInstagram,
  exists: (p) => fs.existsSync(p),
  readFile: (p) => fs.readFileSync(p, 'utf-8'),
  writeJson: (p, obj) => fs.writeFileSync(p, JSON.stringify(obj, null, 2), 'utf-8'),
  now: () => new Date().toISOString(),
};

/** 从会话目录里挑视频/图片（排除封面与调试截图） */
export function listSessionFiles(dir, { exists = fs.existsSync, readdir = (d) => fs.readdirSync(d) } = {}) {
  if (!exists(dir)) return { videoFile: null, imageFiles: [] };
  const files = readdir(dir);
  const videoFile = files.find((f) => f.toLowerCase().endsWith('.mp4')) || null;
  const imageFiles = files
    .filter((f) => /\.(png|jpe?g)$/i.test(f))
    .filter((f) => !/^(封面|ins-stuck|ins-after-share)/i.test(f))
    .sort();
  return { videoFile, imageFiles };
}

/**
 * 发布一条内容。
 *
 * @param {object} opts
 * @param {object} opts.item            { path, date, session, title, txtFile? }
 * @param {string} opts.envId           环境名
 * @param {string} [opts.apiKey]        TikTok 老实现要的 key
 * @param {number} opts.budgetMs        本条预算
 * @param {string} opts.platform        平台 key（tiktok / instagram / youtube …）
 * @param {boolean} [opts.dryRun]       演练：不点发布、不写标记
 * @param {(level:string,msg:string)=>void} [opts.log]  main.js 的 addLog 形状
 * @param {object} [opts.deps]          注入依赖（单测用）
 * @returns {Promise<{ok:boolean, url:string, dryRun?:boolean, unconfirmed?:boolean, message?:string}>}
 */
export async function publishOneItem(opts = {}) {
  const {
    item = {}, envId = '', apiKey = '', budgetMs = 15 * 60_000,
    platform = 'tiktok', dryRun = false, deps = {},
  } = opts;
  const d = { ...defaultDeps, ...deps };
  const plat = String(platform || 'tiktok').toLowerCase();
  const log = typeof opts.log === 'function' ? opts.log : (level, msg) => console.log(`[${level}] ${msg}`);

  const sessionPath = item.path;
  const { videoFile, imageFiles } = listSessionFiles(sessionPath, {
    exists: d.exists, readdir: (dir) => fs.readdirSync(dir),
  });

  // 没有 mp4：Ins 有 ≥2 张图可以走轮播，其它平台直接说清楚（不假装成功）
  if (!videoFile && !(plat === 'instagram' && imageFiles.length >= 2)) {
    return { ok: false, url: '', message: '没有可用于发布的 mp4（图文轮播需要 ≥2 张图片，且只支持 Instagram）' };
  }
  log('info', `  🎬 ${videoFile ? `视频: ${videoFile}` : `轮播: ${imageFiles.length} 张图`}${plat !== 'tiktok' ? ` · 平台 ${plat}` : ''}`);

  // ① 新抽象层（适配器）：预算 / dry-run / 标记 / 确认语义全由管线统一处理
  const adapter = d.getAdapter(plat);
  if (adapter) {
    if (!videoFile) return { ok: false, url: '', message: `${plat} 目前只支持视频发布（这条会话没有 mp4）` };
    let title = String(item.title || '');
    let description = '';
    try {
      const txtFile = item.txtFile || path.join(sessionPath, '文案.txt');
      const txt = d.exists(txtFile) ? d.readFile(txtFile) : '';
      if (!title && txt) title = txt.split('\n')[0].trim();
      description = txt;
    } catch { /* 读不到就只发标题 */ }

    const r = await d.runPublishPipeline({
      adapter,
      sessionPath,
      files: {
        videoFile: path.join(sessionPath, videoFile),
        imageFiles: imageFiles.map((f) => path.join(sessionPath, f)),
      },
      meta: { title, description },
      envId,
      budgetMs,
      dryRun,
      log: (m) => log('info', m),
    });
    if (r.reason === 'dry-run') return { ok: true, dryRun: true, url: '' };
    if (r.confirmed) return { ok: true, url: r.url || '' };
    return { ok: false, url: r.url || '', unconfirmed: true, message: r.reason || '已点击发布但结果未确认，请人工核对' };
  }

  // ② 老实现（TikTok / Ins）：行为保持不变，只是搬进这个函数
  let url = '';
  if (plat === 'instagram') {
    const publishToInstagram = await d.loadInstagram();
    url = await publishToInstagram({
      sessionPath,
      videoFile: videoFile ? path.join(sessionPath, videoFile) : null,
      imageFiles: imageFiles.map((f) => path.join(sessionPath, f)),
      titleFile: item.txtFile || path.join(sessionPath, '文案.txt'),
      envId,
      budgetMs,
      dryRun,
    });
    if (dryRun) return { ok: true, dryRun: true, url: '' };
  } else if (plat === 'tiktok') {
    const publishToTikTok = await d.loadTikTok();
    url = await publishToTikTok({
      sessionPath,
      videoFile: videoFile ? path.join(sessionPath, videoFile) : null,
      imageFiles: [],
      titleFile: item.txtFile || path.join(sessionPath, '文案.txt'),
      envId,
      apiKey,
      budgetMs,
      // 2026-11-29 审计（P0-4）：这里以前**没传 dryRun**，而 tiktok.js:1085 只有收到它
      // 才"只填不点"。界面点「演练」时是真发的（点 Post、写 .published），
      // 和 2026-11-15 两次 `--dry-run` 真发是同一类事故。
      dryRun,
    });
  } else {
    /**
     * 2026-11-29 审计（P0-2）：以前这里是 `else`，任何没注册适配器的平台都被兜底成
     * TikTok 发布器 —— youtube 有适配器所以要走到 ①；但拼错的平台名 / 将来新加的平台
     * 漏注册时，会再次出现"拿 A 平台的环境去发 B 平台"。宁可明确失败，不许静默兜底。
     */
    const known = ['tiktok', 'instagram', ...REGISTERED_ADAPTERS.map((a) => a.platform)];
    return {
      ok: false,
      url: '',
      message: `没有 ${plat} 平台的发布器（已接：${known.join(' / ')}）—— 不会兜底成 TikTok，请先接平台或改用已支持的平台`,
    };
  }

  // 演练：老实现填完表单就返回，不写标记也不点 Post —— 统一在这里收口，两个分支都覆盖
  if (dryRun) return { ok: true, dryRun: true, url: '' };

  // ③ 标记兜底：发布器正常返回却没写标记 → 只写"未确认"（绝不假装成功）
  const markerPath = path.join(sessionPath, markerFileFor(plat));
  if (!d.exists(markerPath)) {
    try {
      d.writeJson(markerPath, {
        publishedAt: d.now(),
        platform: plat,
        url: url || '',
        confirmed: false,
        note: 'post-clicked-unconfirmed',
        unconfirmedReason: '发布器未写入标记，按未确认处理',
      });
    } catch { /* 标记写不进去不影响返回值 */ }
  }
  let marker = {};
  try { marker = JSON.parse(d.readFile(markerPath)); } catch { marker = {}; }
  if (marker && marker.confirmed === false) {
    return { ok: false, url: url || '', unconfirmed: true, message: marker.unconfirmedReason || '已点击发布但结果未确认' };
  }
  return { ok: true, url: url || '' };
}
