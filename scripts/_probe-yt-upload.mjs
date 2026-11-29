/**
 * 一次性探针 #2：真机走一遍 YouTube Studio 的**上传详情页**，把选择器事实打出来。
 *
 * 背景（2026-11-15）：`_probe-yt-studio.mjs` 已经确认了首页的真实结构 ——
 *   · `#create-icon` **不存在**（旧写法会直接失败）
 *   · 首页有一个现成的 `#upload-button`（aria-label「上传视频」），可以一步进上传
 * 这一步继续往后走：点上传 → 拖入一个 4 秒测试片 → 读详情页（标题/描述/受众/可见性/
 * NEXT/PUBLISH 的真实选择器）→ **只截图、点关闭，不发布**。
 *
 * 顺带读频道页的 handle（账号资料里 `username` 一直是空的）。
 *
 * 用法：
 *   $env:XNOWPOST_DATA_DIR="$env:APPDATA\xnowpost"
 *   node scripts/_probe-yt-upload.mjs YT01 output/_diag/yt-probe.mp4
 * 产物：output/_diag/yt-upload-probe.json / yt-upload.png / yt-channel.png
 */
import fs from 'node:fs';
import path from 'node:path';
import { openFoxPage, closeFoxPage } from '../src/collector/foxpw.js';

const ENV = process.argv[2] || 'YT01';
const FILE = path.resolve(process.argv[3] || 'output/_diag/yt-probe.mp4');
const API = process.env.FOXPROFILE_API || '';
const CHANNEL_ID = process.env.YT_CHANNEL_ID || 'UCe1laEkVoKl3KWJ0amn8V9Q';
const OUT = path.resolve('output/_diag');
fs.mkdirSync(OUT, { recursive: true });

const report = { env: ENV, file: FILE, at: new Date().toISOString() };
const log = (m) => { console.log(m); report.steps = report.steps || []; report.steps.push(m); };

const page = (await openFoxPage(ENV, API, { visible: true })).page;
const shot = async (name) => {
  try {
    await page.screenshot({ path: path.join(OUT, name) });
    return path.join(OUT, name);
  } catch (e) { return `截图失败: ${String(e.message || e).slice(0, 80)}`; }
};

try {
  // ── ① 频道页：拿 handle（canonical 链接就是 /@handle）
  await page.goto('https://studio.youtube.com/?hl=zh-CN', { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => {});
  await page.waitForTimeout(9000);
  await page.goto(`https://www.youtube.com/channel/${CHANNEL_ID}`, { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => {});
  await page.waitForTimeout(7000);
  report.channel = await page.evaluate(() => {
    const canon = document.querySelector('link[rel="canonical"]');
    const meta = (sel) => document.querySelector(sel)?.content || '';
    const txt = (sel) => document.querySelector(sel)?.textContent || '';
    return {
      url: location.href,
      canonical: canon ? canon.href : '',
      ogUrl: meta('meta[property="og:url"]'),
      title: document.title,
      ytInitialTitle: txt('yt-page-header-renderer #text'),
      metaTitle: meta('meta[property="og:title"]'),
      desc: meta('meta[property="og:description"]').slice(0, 200),
      textHead: String(document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 400),
    };
  }).catch((e) => ({ error: String(e.message || e) }));
  report.channelShot = await shot('yt-channel.png');
  log(`频道页: ${report.channel?.canonical || report.channel?.url || '?'}`);

  // ── ② 回到 Studio 首页，走一遍真实上传
  await page.goto('https://studio.youtube.com/?hl=zh-CN', { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => {});
  await page.waitForTimeout(10_000);

  const upBtn = page.locator('#upload-button');
  const upCount = await upBtn.count().catch(() => 0);
  report.uploadButtonCount = upCount;
  if (!upCount) {
    const alt = page.locator('[aria-label="上传视频"], [aria-label="Upload videos"]').first();
    report.uploadButtonAlt = await alt.count().catch(() => 0);
    await alt.click({ timeout: 8000 }).catch((e) => log(`点上传(alt)失败: ${String(e.message || e).slice(0, 80)}`));
  } else {
    await upBtn.click({ timeout: 8000 }).catch((e) => log(`点 #upload-button 失败: ${String(e.message || e).slice(0, 120)}`));
  }
  await page.waitForTimeout(2500);

  const inputs = await page.evaluate(() => Array.from(document.querySelectorAll('input[type="file"]'))
    .map((el, i) => ({ i, accept: el.getAttribute('accept') || '', hidden: el.offsetParent === null }))).catch(() => []);
  report.fileInputsAfterClick = inputs;
  log(`点上传后 input[type=file]: ${JSON.stringify(inputs)}`);

  const fileInput = page.locator('input[type="file"]').first();
  if (await fileInput.count().catch(() => 0)) {
    await fileInput.setInputFiles(FILE).catch((e) => log(`setInputFiles 失败: ${String(e.message || e).slice(0, 120)}`));
    log('已塞入测试文件');
  } else {
    log('⚠️ 没有 input[type=file]，上传无法开始');
  }

  // ── ③ 等详情页（上传对话框里出现标题框）
  const t0 = Date.now();
  let ready = false;
  for (let i = 0; i < 40; i++) {
    await page.waitForTimeout(3000);
    const probe = await page.evaluate(() => ({
      dialog: !!document.querySelector('ytcp-uploads-dialog, ytcp-upload-dialog, tp-yt-paper-dialog'),
      textbox: document.querySelectorAll('#textbox').length,
      ed: document.querySelectorAll('[contenteditable="true"]').length,
    })).catch(() => ({}));
    if (probe.textbox > 0) { ready = true; break; }
    if (i % 3 === 0) log(`等详情页 ${Math.round((Date.now() - t0) / 1000)}s: ${JSON.stringify(probe)}`);
  }
  report.detailReady = ready;
  report.detailWaitMs = Date.now() - t0;

  report.detail = await page.evaluate(() => {
    const q = (sel) => Array.from(document.querySelectorAll(sel));
    const rectOf = (el) => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; };
    const textOf = (el) => String(el.innerText || el.getAttribute('aria-label') || el.value || '').replace(/\s+/g, ' ').slice(0, 60);
    return {
      url: location.href,
      textboxes: q('#textbox').map((el) => ({ rect: rectOf(el), edit: el.getAttribute('contenteditable'), aria: el.getAttribute('aria-label') || '', text: textOf(el) })),
      editables: q('[contenteditable="true"]').slice(0, 10).map((el) => ({ id: el.id || '', aria: el.getAttribute('aria-label') || '', text: textOf(el) })),
      radios: q('tp-yt-paper-radio-button, ytcp-radio-button').map((el) => ({ name: el.getAttribute('name') || '', text: textOf(el), checked: el.getAttribute('aria-checked') || el.getAttribute('checked') || '' })).slice(0, 30),
      buttons: q('ytcp-button, button').map((el) => ({ id: el.id || '', aria: el.getAttribute('aria-label') || '', text: textOf(el), disabled: el.hasAttribute('disabled') || el.getAttribute('aria-disabled') || '', rect: rectOf(el) })).filter((b) => b.id || b.text).slice(0, 50),
      next: q('#next-button').length,
      done: q('#done-button').length,
      dialogText: String(document.querySelector('ytcp-uploads-dialog, tp-yt-paper-dialog')?.innerText || '').replace(/\s+/g, ' ').slice(0, 900),
    };
  }).catch((e) => ({ error: String(e.message || e) }));

  report.uploadShot = await shot('yt-upload.png');
  log(`详情页 ready=${ready}；截图 ${report.uploadShot}`);

  // ── ④ 收尾：不点发布，也不点任何"保存/下一步"，直接关环境（关窗 = 丢弃草稿）
  log('结束：不点发布、不点 NEXT，直接关闭环境（草稿随窗口丢弃）');
} catch (e) {
  report.fatal = String(e.stack || e.message || e);
} finally {
  fs.writeFileSync(path.join(OUT, 'yt-upload-probe.json'), JSON.stringify(report, null, 2), 'utf-8');
  console.log('\n==== 摘要 ====');
  console.log(JSON.stringify({
    channel: report.channel?.canonical || report.channel?.error || '',
    channelTitle: report.channel?.metaTitle || '',
    uploadButtonCount: report.uploadButtonCount,
    detailReady: report.detailReady,
    detailWaitMs: report.detailWaitMs,
    next: report.detail?.next,
    done: report.detail?.done,
    fatal: report.fatal || null,
  }, null, 2));
  try { await closeFoxPage(ENV, API); } catch { /* ignore */ }
  process.exit(0);
}
