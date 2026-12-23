/**
 * 探针 v2：自己 spawn Electron（开 CDP 端口），Playwright 用 connectOverCDP 接管。
 * 绕开 _electron.launch 对 Electron 43 的兼容问题。
 *
 * 跑法：node scripts/e2e-probe.mjs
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
fs.mkdirSync(SHOTS, { recursive: true });

const t0 = Date.now();
// ⚠️ 关键：这个宿主 shell 里带着 ELECTRON_RUN_AS_NODE=1，
// 不删掉的话 electron.exe 会以纯 Node 模式启动 → `app` 是 undefined →
// main.js:10400 `app.requestSingleInstanceLock()` 直接抛 TypeError。
const childEnv = { ...process.env };
delete childEnv.ELECTRON_RUN_AS_NODE;
delete childEnv.ELECTRON_ENABLE_LOGGING;

const proc = spawn(
  electronPath,
  [
    '.',
    '--use-gl=swiftshader',
    '--no-sandbox',
    // ⚠️ 必须换 userData：默认的 %APPDATA%\xnowpost 会被
    //    process_singleton_win.cc 报 "Lock file can not be created! Error code: 5"，
    //    拿不到单实例锁 → app.quit() 静默退出（exit 0，2.6 秒）。
    //    账号数据不受影响：开发态 DATA_DIR 走 ROOT（electron/main.js:313），不读 userData。
    `--user-data-dir=${path.join(ROOT, '.tmp', 'e2e-userdata')}`,
    `--remote-debugging-port=${PORT}`,
  ],
  { cwd: ROOT, env: childEnv, stdio: 'ignore', detached: false, windowsHide: true },
);
console.log(`[probe] spawn electron pid=${proc.pid} ${Date.now() - t0}ms`);

// 轮询 CDP 端口
let browser = null;
for (let i = 0; i < 60; i++) {
  await new Promise((r) => setTimeout(r, 300));
  try {
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`);
    break;
  } catch (_) { /* 还没起来 */ }
}
if (!browser) {
  console.error('[probe] CDP 端口 6 秒内没起来，失败');
  try { proc.kill(); } catch (_) {}
  process.exit(1);
}
console.log(`[probe] CDP 已连上 ${Date.now() - t0}ms`);

// 打印所有 target，看看窗口到底在不在
async function dumpTargets() {
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/json/list`);
    const arr = await r.json();
    return arr.map((t) => ({ type: t.type, title: t.title, url: String(t.url).slice(0, 80), id: t.id }));
  } catch (e) {
    return [{ err: String(e.message) }];
  }
}
console.log('[probe] targets =');
console.log(JSON.stringify(await dumpTargets(), null, 1));

const ctx = browser.contexts()[0] ?? (await browser.newContext());
let page = ctx.pages()[0];
for (let i = 0; i < 60 && !page; i++) {
  await new Promise((r) => setTimeout(r, 500));
  page = ctx.pages()[0];
  if (i === 10) {
    console.log('[probe] 5 秒还没页面，重新 dump targets =');
    console.log(JSON.stringify(await dumpTargets(), null, 1));
  }
}
if (!page) {
  console.error('[probe] 没有拿到页面');
  proc.kill();
  process.exit(1);
}

await page.waitForLoadState('domcontentloaded');
console.log(`[probe] 页面就绪 ${Date.now() - t0}ms  url=${page.url()}`);

// 视口尺寸对齐老板机器的窗口（这是这次 bug 的关键变量）
await page.setViewportSize({ width: 1008, height: 681 });
await page.waitForTimeout(2500);

await page.screenshot({ path: path.join(SHOTS, 'probe-01-home.png') });
console.log('[probe] 截图 probe-01-home.png');

const info = await page.evaluate(() => {
  const pick = (sel) =>
    [...document.querySelectorAll(sel)]
      .map((e) => ({
        tag: e.tagName,
        text: (e.innerText || e.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 24),
        cls: typeof e.className === 'string' ? e.className.slice(0, 40) : '',
      }))
      .filter((x) => x.text);
  return {
    title: document.title,
    viewport: { w: innerWidth, h: innerHeight },
    nav: pick('nav a, nav button, .nav-item, .sidebar a, .sidebar button, [role="tab"], [role="link"], header button, aside button'),
    buttons: pick('button').slice(0, 40),
  };
});
console.log('[probe] 结构 =');
console.log(JSON.stringify(info, null, 1));

await browser.close();
try { proc.kill(); } catch (_) {}
console.log(`[probe] 总耗时 ${Date.now() - t0}ms`);
