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
import { captionFailToday, bumpCaptionFail, captionGiveUpMessage, CAPTION_FAIL_GIVEUP } from './caption-attempts.js';
import { copyRiskLine } from './copy-guard.js';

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

/** 文案连续填不准的计数与刹车（实现见 caption-attempts.js，两条发布路径共用） */
export { CAPTION_FAIL_GIVEUP, CAPTION_FAIL_FILE } from './caption-attempts.js';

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

  // 文案风险预检：只提示，不阻断（2026-12-21 实测：6 条里 4 条在 2 小时内被平台撤下，
  // 被撤的标题通篇「曝光涨了 3 倍 / 账号涨了 2000 播放 / 播放翻倍」。发之前提一句，
  // 让人有机会改文案 —— 改不改、发不发，仍然由人决定，这里不改任何控制流。）
  {
    let copyText = String(item.title || '');
    if (item.txtFile && d.exists(item.txtFile)) {
      try {
        copyText += '\n' + d.readFile(item.txtFile);
      } catch {
        // 读不到就只按 title 判，别因为一个附属文件抛错
      }
    }
    const riskLine = copyRiskLine(copyText);
    if (riskLine) log('warn', `  ${riskLine}`);
  }

  // 文案连续填不准：当天已到上限就不再重开环境 + 重传视频（复审 P0，见 captionFailToday）
  if (!dryRun) {
    // 按平台算（2026-12-17 复审 P2）：TikTok 填不准 3 次不该把同一会话的 YouTube 也早退掉
    const already = captionFailToday(sessionPath, { platform: plat });
    if (already >= CAPTION_FAIL_GIVEUP) {
      const msg = captionGiveUpMessage(already);
      log('warn', `  ⏹️ ${msg}`);
      return { ok: false, url: '', unconfirmed: false, message: msg };
    }
  }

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
    if (r.code === 'CAPTION_INCOMPLETE') {
      // 次数由 base.js 的 catch 记（同一段代码里判、记、早退，只记一次）；
      // 这里只把当前累计读出来提示，重复 bump 会把「3 次机会」缩成 1 次多。
      const n = captionFailToday(sessionPath);
      log('warn', `  ⚠️ ${plat} 文案没填准（今天第 ${n} 次，上限 ${CAPTION_FAIL_GIVEUP}）`);
      // 🔴 复审 P0-1：这里以前返回 `unconfirmed: true`，调用方（`src/index.js:967`）据此写
      // PENDING_CONFIRM.json，`classifySession()` 判「已发出但未确认」**永久跳过** ——
      // 可发布按钮一次都没点过，内容就这么从流水线上消失了。没点过就是没点过。
      return { ok: false, url: r.url || '', unconfirmed: false, message: r.reason || '文案没填准，已停止发布' };
    }
    // 没走到点发布按钮这一步的其它失败，同样不许标成「已发布待核对」
    if (r.clicked === false) {
      return { ok: false, url: r.url || '', unconfirmed: false, message: r.reason || '发布失败（没走到点发布按钮那一步）' };
    }
    return { ok: false, url: r.url || '', unconfirmed: true, message: r.reason || '已点击发布但结果未确认，请人工核对' };
  }

  // ② 老实现（TikTok / Ins）：行为保持不变，只是搬进这个函数
  let url = '';
  /**
   * 老实现抛 CAPTION_INCOMPLETE 时记一次失败次数（确定性的，同日到上限就停手）。
   * 不吞异常：次数记完照样往上抛，调用方的失败语义一点不变。
   */
  const runLegacy = async (fn) => {
    try {
      return await fn();
    } catch (e) {
      if (e?.code === 'CAPTION_INCOMPLETE') {
        // 「第 N 次」按本平台算（2026-12-17 复审 P2）：不分平台会把别的平台的次数算进来，
        // 用户按这句话判断「还剩几次」会算错。
        const n = dryRun ? 0 : bumpCaptionFail(sessionPath, e, { platform: plat });
        log('warn', `  ⚠️ ${plat} 文案没填准（第 ${n} 次，当天上限 ${CAPTION_FAIL_GIVEUP}）`);
      }
      throw e;
    }
  };
  if (plat === 'instagram') {
    const publishToInstagram = await d.loadInstagram();
    url = await runLegacy(() => publishToInstagram({
      sessionPath,
      videoFile: videoFile ? path.join(sessionPath, videoFile) : null,
      imageFiles: imageFiles.map((f) => path.join(sessionPath, f)),
      titleFile: item.txtFile || path.join(sessionPath, '文案.txt'),
      envId,
      budgetMs,
      dryRun,
    }));
    if (dryRun) return { ok: true, dryRun: true, url: '' };
  } else if (plat === 'tiktok') {
    const publishToTikTok = await d.loadTikTok();
    url = await runLegacy(() => publishToTikTok({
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
    }));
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
      // env 必写：`output-scan` 的「整号暂停」靠标记里的 env 认号，缺了等于没拦（复审 P1）
      const envKey = String(envId || '').trim().toUpperCase();
      d.writeJson(markerPath, {
        publishedAt: d.now(),
        platform: plat,
        ...(envKey ? { env: envKey } : {}),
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
