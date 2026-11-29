/**
 * 只读探针：验证发布器读 Toast 的选择器在当前 TikTok Studio 页面上还能不能命中。
 *
 * 为什么需要：2026-11-21 的重复发布修复完全依赖 `readPostToast()` 读取
 * `[class*="Toast__toastContainer"]` 等容器。TikTok 改版会让选择器静默失效 ——
 * 那时代码读不到任何 Toast，既不会判成功也不会判拒绝，全部退化成「未确认」。
 * 本脚本不点 Post、不发内容、不改任何状态，只读 DOM 后关闭环境。
 *
 * 用法：node scripts\_probe-toast-dom.mjs [--env TK06]
 */
import { openFoxProfile, closeFoxProfile } from '../src/collector/foxprofile.js';

const args = process.argv.slice(2);
const envIdx = args.indexOf('--env');
const env = envIdx >= 0 ? args[envIdx + 1] : 'TK06';
const base = process.env.FOXPROFILE_API || 'http://127.0.0.1:8000/api/v1';
const UPLOAD = 'https://www.tiktok.com/tiktokstudio/upload?from=webupload';

const SELECTORS = [
  '[class*="Toast__itemContainer"]',
  '[class*="Toast__toastContainer"]',
  '[class*="Toast__toastText"]',
  '[role="alert"]',
  '[role="status"]',
];

let page = null;
try {
  console.log(`🌐 打开指纹环境 ${env}...`);
  const opened = await openFoxProfile(env, base, { minimize: true });
  page = opened.page;

  console.log(`🔗 打开上传页: ${UPLOAD}`);
  await page.goto(UPLOAD, { waitUntil: 'domcontentloaded', timeout: 120000 });
  // 上传页是重 SPA，6 秒不够（首测 postButton/captionBox 都是 0，很可能只是还没渲染完）
  for (const waitMs of [8000, 8000, 8000]) {
    await new Promise((r) => setTimeout(r, waitMs));
    const st = await page.evaluate(() => ({
      bodyLen: (document.body.innerText || '').length,
      fileInput: document.querySelectorAll('input[type=file]').length,
      editor: document.querySelectorAll('[contenteditable="true"], textarea').length,
    }));
    console.log(`  ⏳ 等待渲染… bodyLen=${st.bodyLen} fileInput=${st.fileInput} editor=${st.editor}`);
    if (st.bodyLen > 200) break;
  }

  const report = await page.evaluate((selectors) => {
    const out = { url: location.href, title: document.title, selectors: {}, toastClasses: [], senseInstalled: !!window.__xnowpostSense, queueLen: (window.__xnowpostToastHits || []).length };
    out.bodyLen = (document.body.innerText || '').length;
    out.bodySample = (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 400);
    for (const s of selectors) {
      let n = 0;
      let sample = '';
      try {
        const els = document.querySelectorAll(s);
        n = els.length;
        sample = [...els].slice(0, 3).map((e) => (e.innerText || '').replace(/\s+/g, ' ').slice(0, 80)).join(' | ');
      } catch (e) { sample = 'ERR ' + e.message; }
      out.selectors[s] = { count: n, sample };
    }
    // 页面里所有 class 含 Toast 的元素（看清真实类名，别靠猜）
    const seen = new Set();
    for (const el of document.querySelectorAll('[class*="Toast"]')) {
      const c = String(el.className || '').split(/\s+/).filter((x) => x.includes('Toast'))[0];
      if (c && !seen.has(c)) { seen.add(c); out.toastClasses.push(c); }
      if (out.toastClasses.length >= 12) break;
    }
    // 上传页关键控件在不在（判断是否停在登录页/改版页）
    out.markers = {
      fileInput: document.querySelectorAll('input[type=file]').length,
      postButton: [...document.querySelectorAll('button,div[role=button]')].filter((b) => /^(post|发布)$/i.test((b.innerText || '').trim())).length,
      captionBox: document.querySelectorAll('[contenteditable="true"], textarea').length,
    };
    return out;
  }, SELECTORS);

  console.log('\n===== 探针结果 =====');
  console.log('URL      :', report.url);
  console.log('标题      :', report.title);
  console.log('登录态标记:', JSON.stringify(report.markers));
  console.log('body 长度  :', report.bodyLen);
  console.log('body 开头  :', report.bodySample || '（空）');
  console.log('\n选择器命中:');
  for (const [s, v] of Object.entries(report.selectors)) {
    console.log(`  ${v.count > 0 ? '✅' : '❌'} ${s.padEnd(38)} count=${v.count}  ${v.sample ? '“' + v.sample + '”' : ''}`);
  }
  console.log('\n页面真实 Toast 类名:', report.toastClasses.length ? report.toastClasses.join(', ') : '（没找到）');
  console.log('sense 已装        :', report.senseInstalled, ' 队列长度:', report.queueLen);
} catch (e) {
  console.error('❌ 探针失败:', e.message);
} finally {
  try { await closeFoxProfile(env, base); console.log(`\n🧹 已关闭 ${env}`); } catch (e) { console.warn('关闭失败:', e.message); }
}
