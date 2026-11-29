/**
 * 一次性探针：把真实 YouTube Studio 页面的 DOM 事实打出来（不是靠猜选择器）。
 *
 * 为什么要它（2026-11-15）：`src/publisher/youtube.js` 的选择器是按界面结构"推测"写的，
 * 系统里刚有第一个 YouTube 账号（YT01），**必须先对着真页面校准**，否则真发布时
 * 会卡在「找不到 CREATE / 找不到 #textbox」这种地方，而且日志会指向错误的原因。
 *
 * 用法：
 *   $env:XNOWPOST_DATA_DIR="$env:APPDATA\xnowpost"
 *   node scripts/_probe-yt-studio.mjs YT01
 * 产物：
 *   output/_diag/yt-studio-probe.json   选择器命中情况
 *   output/_diag/yt-studio.png          真窗口截图
 */
import fs from 'node:fs';
import path from 'node:path';
import { openFoxPage, closeFoxPage } from '../src/collector/foxpw.js';

const ENV = process.argv[2] || 'YT01';
const API = process.env.FOXPROFILE_API || '';
const OUT = path.resolve('output/_diag');
fs.mkdirSync(OUT, { recursive: true });

// 与 src/publisher/youtube.js 的 SEL 保持同一份候选（校准完把结论写回那边）
const CANDIDATES = {
  createBtn: ['#create-icon', 'ytcp-button#create-icon', '[aria-label="Create"]', 'button[aria-label*="Create" i]'],
  uploadItem: ['tp-yt-paper-item#text-item-0', 'tp-yt-paper-item[test-id="upload-beta"]', '[test-id="upload-beta"]', '#menu-item-0'],
  titleBox: ['#textbox', 'div#textbox[contenteditable="true"]', 'ytcp-social-suggestions-textbox #textbox'],
  notForKids: ['tp-yt-paper-radio-button[name="VIDEO_MADE_FOR_KIDS_NOT_MFK"]', 'ytcp-radio-button[name="VIDEO_MADE_FOR_KIDS_NOT_MFK"]'],
  nextBtn: ['#next-button', 'ytcp-button#next-button'],
  publicRadio: ['tp-yt-paper-radio-button[name="PUBLIC"]', 'ytcp-radio-button[name="PUBLIC"]'],
  publishBtn: ['#done-button', 'ytcp-button#done-button'],
  publishedToast: ['ytcp-video-share-dialog', '#share-url', 'ytcp-video-upload-progress[uploading]'],
};

const page = (await openFoxPage(ENV, API, { visible: true })).page;
const report = { env: ENV, at: new Date().toISOString(), steps: [] };

try {
  const t0 = Date.now();
  await page.goto('https://studio.youtube.com/?hl=zh-CN', { waitUntil: 'domcontentloaded', timeout: 60_000 })
    .catch((e) => report.steps.push(`goto 超时: ${String(e.message || e).split('\n')[0]}`));
  await page.waitForTimeout(12_000);
  report.url = page.url();
  report.loadMs = Date.now() - t0;

  const probe = await page.evaluate((cands) => {
    const visible = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
    };
    const hit = {};
    for (const [name, list] of Object.entries(cands)) {
      hit[name] = list.map((sel) => {
        let nodes = [];
        try { nodes = Array.from(document.querySelectorAll(sel)); } catch { return { sel, count: -1, error: 'bad selector' }; }
        const el = nodes[0];
        const r = el ? el.getBoundingClientRect() : null;
        return {
          sel,
          count: nodes.length,
          visible: visible(el),
          rect: r ? { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) } : null,
          text: el ? String(el.innerText || el.getAttribute('aria-label') || el.value || '').replace(/\s+/g, ' ').slice(0, 60) : '',
        };
      });
    }
    const textboxes = Array.from(document.querySelectorAll('#textbox')).map((el) => ({
      edit: el.getAttribute('contenteditable'),
      aria: el.getAttribute('aria-label') || '',
      rect: (() => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; })(),
    }));
    const radios = Array.from(document.querySelectorAll('tp-yt-paper-radio-button, ytcp-radio-button'))
      .map((el) => el.getAttribute('name')).filter(Boolean).slice(0, 40);
    const btns = Array.from(document.querySelectorAll('ytcp-button, button'))
      .map((el) => ({ id: el.id || '', aria: el.getAttribute('aria-label') || '', text: String(el.innerText || '').replace(/\s+/g, ' ').slice(0, 30) }))
      .filter((b) => b.id || b.aria || b.text)
      .slice(0, 60);
    const fileInputs = Array.from(document.querySelectorAll('input[type="file"]')).map((el) => ({
      accept: el.getAttribute('accept') || '', hidden: el.offsetParent === null,
    }));
    return {
      url: location.href,
      title: document.title,
      isChannelUrl: /\/channel\/|\/video\//.test(location.pathname),
      textboxes,
      radios,
      btns,
      fileInputs,
      hit,
      textHead: String(document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 1200),
    };
  }, CANDIDATES).catch((e) => ({ error: String(e.message || e) }));

  report.probe = probe;
  try {
    await page.screenshot({ path: path.join(OUT, 'yt-studio.png') });
    report.screenshot = path.join(OUT, 'yt-studio.png');
  } catch (e) {
    report.screenshotError = String(e.message || e).slice(0, 120);
  }
} catch (e) {
  report.fatal = String(e.stack || e.message || e);
} finally {
  fs.writeFileSync(path.join(OUT, 'yt-studio-probe.json'), JSON.stringify(report, null, 2), 'utf-8');
  console.log(JSON.stringify({ url: report.url, shot: report.screenshot, fatal: report.fatal || null }, null, 2));
  try { await closeFoxPage(ENV, API); } catch { /* ignore */ }
  process.exit(0);
}
