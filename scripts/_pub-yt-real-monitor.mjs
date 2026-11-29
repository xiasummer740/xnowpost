/**
 * 真发一条到 YouTube（YT01），全程留观测记录 —— 祥哥 2026-11-15 要求
 * 「按照真人操作 YT01 发布一条视频，全程监测，找问题」。
 *
 * 和 CLI 走的是**同一条生产链路**：
 *   scanUnpublished(platform='youtube') → 取第一条 → runPublishPipeline(youtubeAdapter)
 * 区别只有两点（都只加观测，不改行为）：
 *   · 适配器外面包一层：每个阶段截图；
 *   · 每 2 秒采样一次页面状态（URL / 当前向导步骤 / 按钮可用性 / 弹窗文字 / 上传进度），
 *     落盘成 samples.jsonl，用来复盘"到底卡在哪一步"。
 *
 * 用法：
 *   $env:XNOWPOST_DATA_DIR="$env:APPDATA\xnowpost"
 *   node scripts\_pub-yt-real-monitor.mjs YT01 [--pick am_0736]
 */
import fs from 'node:fs';
import path from 'node:path';
import { scanUnpublished } from '../src/output-scan.js';
import { resolveDataDir } from '../src/paths.js';
import { runPublishPipeline } from '../src/publisher/base.js';
import { youtubeAdapter } from '../src/publisher/youtube.js';

const ENV = process.argv[2] || 'YT01';
const pickIdx = process.argv.indexOf('--pick');
const ONLY_SESSION = pickIdx > 0 ? process.argv[pickIdx + 1] : '';
const DATA = resolveDataDir();
const OUT = path.join(DATA, 'output');
const STAMP = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const RUN_DIR = path.join('output', '_diag', `yt-real-publish-${STAMP}`);
fs.mkdirSync(RUN_DIR, { recursive: true });

const today = new Date().toLocaleDateString('sv-SE');
const logLines = [];
const log = (m) => {
  const line = `${new Date().toLocaleTimeString('zh-CN')} ${m}`;
  console.log(line);
  logLines.push(line);
};

// ── ① 选内容（和 CLI 同一套扫描规则：默认只发当天、跳过 FAILED/已发）
const scan = scanUnpublished({ outputDir: OUT, today, onlyToday: true, maxCount: 0, platform: 'youtube' });
// ⚠️ 用 `items` 不是 `pending`：只有 items 里才带 videoFile / imageFiles / txtFile（CLI 也是用它）
let items = scan.items || [];
if (ONLY_SESSION) items = items.filter((it) => it.session === ONLY_SESSION);
if (!items.length) {
  console.error('没有可发的 YouTube 内容（pending 为空）');
  process.exit(1);
}
const item = items[0];
const videoFile = item.videoFile ? path.join(item.path, item.videoFile) : '';
log(`候选 ${items.length} 条；本次发: ${item.date}/${item.session}  video=${item.videoFile}`);

// ── ② meta：照抄 publisher/index.js 的规则（标题=文案首行，描述=文案全文）
let title = String(item.title || '');
let description = '';
try {
  const txt = item.txtFile && fs.existsSync(item.txtFile) ? fs.readFileSync(item.txtFile, 'utf-8') : '';
  if (!title && txt) title = txt.split('\n')[0].trim();
  description = txt;
} catch { /* ignore */ }
log(`标题: ${title}`);
log(`描述: ${description.length} 字`);

// ── ③ 采样器
const sampler = { timer: null, page: null, rows: 0 };
function startSampler(page) {
  sampler.page = page;
  sampler.timer = setInterval(async () => {
    if (!sampler.page) return;
    try {
      const snap = await sampler.page.evaluate(() => {
        const t = (sel) => String(document.querySelector(sel)?.innerText || '').replace(/\s+/g, ' ').trim();
        const done = document.querySelector('#done-button');
        const next = document.querySelector('#next-button');
        const badges = Array.from(document.querySelectorAll('#step-badge-0, #step-badge-1, #step-badge-2, #step-badge-3'));
        const activeStep = badges.findIndex((el) => /true/.test(el.getAttribute('aria-selected') || ''));
        const dlg = document.querySelector('ytcp-uploads-dialog, tp-yt-paper-dialog[opened], ytcp-video-share-dialog');
        return {
          url: location.href,
          step: activeStep,
          nextDisabled: next ? next.getAttribute('aria-disabled') : null,
          doneDisabled: done ? done.getAttribute('aria-disabled') : null,
          upload: t('ytcp-video-upload-progress, #upload-progress, .progress-label').slice(0, 80),
          dialog: dlg ? String(dlg.innerText || '').replace(/\s+/g, ' ').slice(0, 260) : '',
          bodyHasPublished: /视频已发布|Video published/.test(document.body.innerText || ''),
          bodyHasBlocking: /上传失败|Upload failed|出现问题/.test(document.body.innerText || ''),
        };
      }).catch((e) => ({ error: String(e.message || e).slice(0, 80) }));
      fs.appendFileSync(path.join(RUN_DIR, 'samples.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), ...snap })}\n`);
      sampler.rows++;
    } catch { /* 采样失败不影响发布 */ }
  }, 2000);
}
function stopSampler() {
  if (sampler.timer) clearInterval(sampler.timer);
  sampler.timer = null;
}
const shot = async (page, name) => {
  try {
    const f = path.join(RUN_DIR, name);
    await page.screenshot({ path: f });
    log(`📸 ${f}`);
    return f;
  } catch (e) {
    log(`⚠️ 截图失败 ${name}: ${String(e.message || e).slice(0, 80)}`);
    return '';
  }
};

// ── ④ 包一层观测，行为完全照原样
const watched = {
  ...youtubeAdapter,
  async open(ctx) {
    const r = await youtubeAdapter.open(ctx);
    startSampler(r.page);
    await shot(r.page, '01-opened.png');
    return r;
  },
  async upload(ctx) {
    const r = await youtubeAdapter.upload(ctx);
    await shot(ctx.page, '02-uploaded.png');
    return r;
  },
  async fillMeta(ctx) {
    await youtubeAdapter.fillMeta(ctx);
    await shot(ctx.page, '03-meta-filled.png');
  },
  async prepare(ctx) {
    await youtubeAdapter.prepare(ctx);
    await shot(ctx.page, '04-ready-to-publish.png');
  },
  async post(ctx) {
    const at = await youtubeAdapter.post(ctx);
    log(`🖱️ 已点「发布」，clickedAt=${at}`);
    await new Promise((r) => setTimeout(r, 5000));
    await shot(ctx.page, '05-after-click.png');
    return at;
  },
  async verify(ctx) {
    const v = await youtubeAdapter.verify(ctx);
    await shot(ctx.page, '06-verified.png');
    stopSampler();
    return v;
  },
  async close(ctx) {
    stopSampler();
    return youtubeAdapter.close(ctx);
  },
};

// ── ⑤ 真发（dryRun: false）
const markerFile = path.join(item.path, '.published-youtube.json');
const startedAt = Date.now();
const result = await runPublishPipeline({
  adapter: watched,
  sessionPath: item.path,
  files: { videoFile, imageFiles: [] },
  meta: { title, description },
  envId: ENV,
  budgetMs: 20 * 60_000,
  dryRun: false,
  log,
});
const tookSec = Math.round((Date.now() - startedAt) / 1000);

let marker = null;
try { marker = JSON.parse(fs.readFileSync(markerFile, 'utf-8')); } catch { marker = null; }

const summary = {
  env: ENV,
  session: `${item.date}/${item.session}`,
  title,
  tookSec,
  result,
  marker,
  runDir: path.resolve(RUN_DIR),
  samples: sampler.rows,
};
fs.writeFileSync(path.join(RUN_DIR, 'summary.json'), JSON.stringify(summary, null, 2));
fs.writeFileSync(path.join(RUN_DIR, 'publish.log'), `${logLines.join('\n')}\n`);
console.log('\n==== 结果 ====');
console.log(JSON.stringify(summary, null, 2));
process.exit(result.confirmed ? 0 : 2);
