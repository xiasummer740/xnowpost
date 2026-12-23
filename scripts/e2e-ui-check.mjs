/**
 * 界面验收：操作列（⋯ 按钮）用户到底点不点得到。
 *
 * 判据不是"截图看着像"，是三条机器可判的事实：
 *   1. hitInView   —— 按钮中心点是否落在窗口可视区内
 *   2. hitSelf     —— 该点的 elementFromPoint 是不是按钮自己（没被遮挡/没被裁掉）
 *   3. clickOk     —— Playwright 的 click() 是否成功（它自己会做 visible/stable/enabled/receivesEvents 四项检查）
 *
 * 跑法：node scripts/e2e-ui-check.mjs
 * 退出码：0 = 用户点得到；1 = 点不到（附原因）
 */
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const electronPath = require('electron');
const ROOT = path.resolve(import.meta.dirname, '..');
const SHOTS = path.join(ROOT, 'e2e-shots.pw');
const PORT = 9333;
// 老板机器的实际窗口尺寸（这次 bug 的关键变量，不能改）
const VIEWPORT = { width: 1008, height: 681 };

fs.mkdirSync(SHOTS, { recursive: true });

const childEnv = { ...process.env };
delete childEnv.ELECTRON_RUN_AS_NODE;
delete childEnv.ELECTRON_ENABLE_LOGGING;

const t0 = Date.now();
const proc = spawn(
  electronPath,
  [
    '.',
    '--use-gl=swiftshader',
    '--no-sandbox',
    `--user-data-dir=${path.join(ROOT, '.tmp', 'e2e-userdata')}`,
    `--remote-debugging-port=${PORT}`,
  ],
  { cwd: ROOT, env: childEnv, stdio: 'ignore', detached: false, windowsHide: true },
);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function done(code) {
  try { proc.kill(); } catch (_) {}
  process.exit(code);
}

let browser = null;
for (let i = 0; i < 80; i++) {
  await sleep(250);
  try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`); break; } catch (_) {}
}
if (!browser) { console.error('❌ CDP 端口没起来'); done(1); }

const ctx = browser.contexts()[0];
let page = null;
for (let i = 0; i < 40; i++) { page = ctx.pages()[0]; if (page) break; await sleep(250); }
if (!page) { console.error('❌ 没拿到窗口'); done(1); }

await page.setViewportSize(VIEWPORT);
await page.waitForLoadState('domcontentloaded');
await sleep(1200);
console.log(`[1/5] 窗口就绪 ${Date.now() - t0}ms  ${VIEWPORT.width}x${VIEWPORT.height}`);

// ── 关掉挡路的弹窗（首次启动的体检/欢迎层，真人也是先关它再点导航）──────
async function dismissOverlays() {
  for (let round = 0; round < 3; round++) {
    const n = await page.locator('.modal-overlay').count();
    if (!n) return true;
    await page.screenshot({ path: path.join(SHOTS, `overlay-${round}.png`) }).catch(() => {});
    await page.keyboard.press('Escape').catch(() => {});
    await sleep(300);
    if ((await page.locator('.modal-overlay').count()) === 0) continue;
    const closers = [
      // 「快速开始」引导层（全新 userData 首次启动必然出现，真人也是点这个跳过）
      '.modal-overlay button:has-text("跳过引导")',
      '.modal-overlay button:has-text("跳过")',
      '.modal-overlay button:has-text("关闭")',
      '.modal-overlay button:has-text("知道了")',
      '.modal-overlay button:has-text("取消")',
      '.modal-overlay button:has-text("稍后")',
      '.modal-overlay .modal-close',
      '.modal-overlay [aria-label="关闭"]',
      '.modal-overlay .close',
    ];
    for (const sel of closers) {
      const loc = page.locator(sel).first();
      if (await loc.count()) {
        await loc.click({ timeout: 2000 }).catch(() => {});
        await sleep(300);
        break;
      }
    }
  }
  return (await page.locator('.modal-overlay').count()) === 0;
}
const clean = await dismissOverlays();
console.log(`[1.5/5] 弹窗已清理: ${clean}`);

// ── 进账号页（真人点导航，不是直接改路由）────────────────────────────
await page.getByRole('link', { name: '账号', exact: true }).click();
await page.waitForSelector('button.rowmore', { timeout: 20000 }).catch(() => {});
console.log(`[2/5] 已进账号页 ${Date.now() - t0}ms`);

const rowCount = await page.locator('button.rowmore').count();
if (rowCount === 0) {
  await page.screenshot({ path: path.join(SHOTS, 'ops-column-EMPTY.png') });
  console.error('❌ 账号表格里没有 ⋯ 按钮（可能没有账号数据）');
  done(1);
}
console.log(`     表格 ${rowCount} 行，取第一行验证`);

const btn = page.locator('button.rowmore').first();

// ── 三条机器判据 ────────────────────────────────────────────────────
const geo = await page.evaluate(() => {
  const b = document.querySelector('button.rowmore');
  const wrap = b.closest('.tbl-wrap') || b.closest('table')?.parentElement;
  const r = b.getBoundingClientRect();
  const cx = r.x + r.width / 2;
  const cy = r.y + r.height / 2;
  const top = document.elementFromPoint(cx, cy);
  return {
    viewport: { w: innerWidth, h: innerHeight },
    btnRect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
    center: { x: Math.round(cx), y: Math.round(cy) },
    wrap: wrap
      ? {
          scrollLeft: Math.round(wrap.scrollLeft),
          scrollWidth: wrap.scrollWidth,
          clientWidth: wrap.clientWidth,
          overflowX: getComputedStyle(wrap).overflowX,
        }
      : null,
    hitInView: cx >= 0 && cx <= innerWidth && cy >= 0 && cy <= innerHeight,
    hitSelf: !!top && (top === b || b.contains(top)),
    topEl: top ? `${top.tagName}.${String(top.className).slice(0, 40)}` : null,
    sticky: getComputedStyle(b.closest('td') || b).position,
  };
});

let clickOk = false;
let clickErr = null;
try {
  // Playwright 会自己检查 visible / stable / enabled / receivesEvents
  await btn.click({ timeout: 8000 });
  clickOk = true;
} catch (e) {
  clickErr = String(e.message).split('\n')[0];
}
await sleep(300);
await page.screenshot({ path: path.join(SHOTS, 'ops-column-clicked.png') });
if (clickOk) {
  // 点开了应该出现菜单；再点别处关掉，保持干净
  await page.keyboard.press('Escape').catch(() => {});
}

const report = {
  at: new Date().toISOString(),
  viewport: geo.viewport,
  wrap: geo.wrap,
  btnRect: geo.btnRect,
  center: geo.center,
  tdPosition: geo.sticky,
  hitInView: geo.hitInView,
  hitSelf: geo.hitSelf,
  topEl: geo.topEl,
  clickOk,
  clickErr,
  verdict: geo.hitInView && geo.hitSelf && clickOk ? '用户点得到' : '用户点不到',
};
fs.mkdirSync(path.join(ROOT, '.tmp'), { recursive: true });
fs.writeFileSync(path.join(ROOT, '.tmp', 'ui-check.json'), JSON.stringify(report, null, 2), 'utf8');
console.log('[3/5] 判定 =');
console.log(JSON.stringify(report, null, 2));
console.log(`[4/5] 截图 e2e-shots.pw/ops-column-clicked.png`);
console.log(`[5/5] 总耗时 ${Date.now() - t0}ms`);

await browser.close();
done(report.verdict === '用户点得到' ? 0 : 1);
