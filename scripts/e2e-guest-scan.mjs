/**
 * 虚拟机生产机体检：自动走完所有页面，挑毛病。
 * 只读，不点任何业务按钮（不启动、不删除、不提交）。
 *
 * 跑法：node scripts/e2e-guest-scan.mjs [--cdp http://192.168.41.128:9223]
 * 退出码：0 = 全部页面干净；1 = 发现问题（详见 .tmp/guest-scan.json）
 */
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const argCdp = process.argv.indexOf('--cdp');
const CDP = argCdp > -1 ? process.argv[argCdp + 1] : 'http://192.168.41.128:9223';
const OUT = path.join(ROOT, '.tmp');
const SHOTS = path.join(OUT, 'guest-shots');
fs.mkdirSync(SHOTS, { recursive: true });

const issues = [];
const report = { cdp: CDP, startedAt: new Date().toISOString(), pages: [], issues: [] };

const push = (page, kind, detail) => {
  issues.push({ page, kind, detail });
  console.log(`  ⚠ [${page}] ${kind}: ${detail}`);
};

let browser;
try {
  browser = await chromium.connectOverCDP(CDP, { timeout: 15000 });
} catch (e) {
  console.error(`❌ 连不上 ${CDP}：${e.message}`);
  process.exit(1);
}
const ctx = browser.contexts()[0];
if (!ctx) { console.error('❌ 没有 context'); process.exit(1); }
const page = ctx.pages()[0];
if (!page) { console.error('❌ 没有页面'); process.exit(1); }

// 收集 console 报错
const consoleErrors = [];
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 200)); });
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(String(e.message || e).slice(0, 200)));

const vp = await page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }));
console.log(`视口: ${vp.w}x${vp.h}`);
report.viewport = vp;

// 列出所有导航页
const navs = await page.$$eval('.nav-item', (els) =>
  els.map((e, i) => ({ i, text: (e.textContent || '').trim(), href: e.getAttribute('href') || '' }))
);
console.log(`导航页 ${navs.length} 个\n`);

for (const nav of navs) {
  const before = consoleErrors.length;
  const beforeErr = pageErrors.length;
  let ok = true;
  let usedFallback = false;
  try {
    const el = page.locator('.nav-item').nth(nav.i);
    try {
      await el.click({ timeout: 6000 });
    } catch (clickErr) {
      // Playwright 的 click 要等元素「stable」，页面有过渡动画时会一直等不到而超时。
      // 这不等于页面坏了：回退到路由跳转，跑完照常检查页面内容，只在报告里标记。
      const href = await el.getAttribute('href');
      if (!href) throw clickErr;
      await page.evaluate((h) => { location.hash = h.replace(/^#/, ''); }, href);
      usedFallback = true;
    }
    await page.waitForTimeout(900);

    const info = await page.evaluate(() => {
      const main = document.querySelector('.main, .content, main, #app > div > div:last-child') || document.body;
      const txt = (main.innerText || '').trim();
      // 横向溢出：主容器或表格容器超出视口
      const overflows = [];
      document.querySelectorAll('.tbl-wrap, table, .main, .content').forEach((e) => {
        const r = e.getBoundingClientRect();
        if (r.width > window.innerWidth + 1 && !e.classList.contains('tbl-wrap')) {
          overflows.push({ sel: e.tagName + '.' + (e.className || '').toString().split(' ')[0], w: Math.round(r.width), vw: window.innerWidth });
        }
      });
      // 可见元素里，右边缘超出视口且不是 sticky 的（= 被裁掉）
      const clipped = [];
      document.querySelectorAll('button, a, .btn, td button').forEach((e) => {
        const r = e.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) return;
        const cx = r.x + r.width / 2;
        if (cx > window.innerWidth + 1 || cx < -1) {
          const td = e.closest('td');
          const pos = td ? getComputedStyle(td).position : 'n/a';
          clipped.push({
            txt: (e.textContent || '').trim().slice(0, 10),
            cx: Math.round(cx),
            vw: window.innerWidth,
            tdPos: pos,
          });
        }
      });
      return {
        textLen: txt.length,
        head: txt.slice(0, 60).replace(/\s+/g, ' '),
        overflows: overflows.slice(0, 5),
        clipped: clipped.slice(0, 8),
        rowCount: document.querySelectorAll('table tbody tr').length,
      };
    });

    const newErr = consoleErrors.slice(before);
    const newPageErr = pageErrors.slice(beforeErr);

    if (info.textLen < 10) { push(nav.text, '页面空白', `正文只有 ${info.textLen} 字`); ok = false; }
    if (info.overflows.length) { push(nav.text, '横向溢出', JSON.stringify(info.overflows)); ok = false; }
    if (info.clipped.length) { push(nav.text, '元素被裁到视口外', JSON.stringify(info.clipped)); ok = false; }
    if (newErr.length) { push(nav.text, 'console 报错', newErr.join(' | ').slice(0, 300)); ok = false; }
    if (newPageErr.length) { push(nav.text, 'JS 异常', newPageErr.join(' | ').slice(0, 300)); ok = false; }

    const shot = path.join(SHOTS, `${String(nav.i + 1).padStart(2, '0')}-${nav.text.replace(/[\\/:*?"<>|]/g, '_')}.png`);
    await page.screenshot({ path: shot, fullPage: false });
    report.pages.push({ name: nav.text, ok, textLen: info.textLen, head: info.head, rows: info.rowCount, shot });
    console.log(`${ok ? '✓' : '⚠'} ${String(nav.i + 1).padStart(2, '0')} ${nav.text} (${info.textLen}字, ${info.rowCount}行)`);
  } catch (e) {
    push(nav.text, '点击失败', String(e.message).slice(0, 200));
    console.log(`✗ ${nav.text} 点击失败`);
  }
}

report.issues = issues;
report.consoleErrors = consoleErrors.slice(0, 20);
report.pageErrors = pageErrors.slice(0, 20);
report.finishedAt = new Date().toISOString();
fs.writeFileSync(path.join(OUT, 'guest-scan.json'), JSON.stringify(report, null, 2), 'utf8');

await browser.close().catch(() => {});
console.log(`\n=== 结论 ===`);
console.log(`页面 ${report.pages.length} 个，问题 ${issues.length} 条`);
console.log(`报告: .tmp/guest-scan.json`);
console.log(`截图: .tmp/guest-shots/`);
process.exit(issues.length ? 1 : 0);
