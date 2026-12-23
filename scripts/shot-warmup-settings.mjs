/**
 * 截一个界面页面，并把页面关键状态读回来（给 verify-delivery 交差，也当机器判据）。
 *
 * 为什么要有它：verify-delivery 要求交付前 120 分钟内有 output/ 下的界面截图，
 * 手点截图不可复跑；而且"截到了"不等于"页面是对的"—— 空白页也能截出一张图。
 * 所以每张图都配一次 DOM 回读：标题、卡片数、正文长度。
 *
 * 为什么用 `_electron.launch()` 而不是自己 spawn + connectOverCDP：
 * 自己 spawn 时要等 Electron 把 `--remote-debugging-port` 监听起来，端口没起就白等 20 秒；
 * 而且上一轮进程被强杀会留下 DevToolsActivePort / 单实例锁，下一次直接连不上（实测撞过一次）。
 * Playwright 自带 Electron 支持，端口和进程生命周期都由它管，省掉这类跟主流程无关的坑。
 *
 * 跑法：
 *   node scripts/shot-warmup-settings.mjs                          # 默认截「养号设置」
 *   node scripts/shot-warmup-settings.mjs --route=/warmup-comments --tag=warmup-comments
 *   node scripts/shot-warmup-settings.mjs --route=/config --tag=config-strat --scroll=七条视频角度
 *
 * 产物：output/<tag>-<时间戳>.png + 一行 JSON（hash / h1 / 卡片数 / 正文长度）
 */
import { _electron as electron } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const electronPath = require('electron');
const ROOT = path.resolve(import.meta.dirname, '..');
const OUT = path.join(ROOT, 'output');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const argOf = (name, dft) => {
  const hit = process.argv.slice(2).find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : dft;
};
// 路由是 hash 模式（createWebHashHistory），传 /warmup-comments 就行，别自己带 #
const ROUTE = argOf('route', '/warmup-settings');
const TAG = argOf('tag', ROUTE.replace(/^\//, '').replace(/[^\w-]/g, '') || 'page');
// 可选：滚到某段文字的位置再拍（长页面首屏拍不到要验收的那块）
const SCROLL = argOf('scroll', '');
// 可选：先点一下某个按钮再拍（弹窗类界面不开就拍不到，例如账号页的「一键改资料」）
const CLICK = argOf('click', '');
// 可选：先勾第一个账号再拍（批量操作条是「勾选了才出现」的）
const CHECKFIRST = argOf('checkfirst', '') === '1';

fs.mkdirSync(OUT, { recursive: true });

const childEnv = { ...process.env };
delete childEnv.ELECTRON_RUN_AS_NODE;
delete childEnv.ELECTRON_ENABLE_LOGGING;

const app = await electron.launch({
  executablePath: electronPath,
  args: [
    ROOT,
    '--no-sandbox',
    '--use-gl=swiftshader',
    `--user-data-dir=${path.join(ROOT, '.tmp', 'shot-userdata')}`,
  ],
  env: childEnv,
  timeout: 90000,
});

let exitCode = 1;
try {
  const page = await app.firstWindow({ timeout: 60000 });
  // 老板机器的真实窗口尺寸，别改（截图要跟装机后看到的一致）
  await page.setViewportSize({ width: 1008, height: 681 });
  await page.waitForLoadState('domcontentloaded');
  await sleep(1500);

  // 首次启动会盖一层引导/体检弹窗，先按真人的做法关掉
  for (let round = 0; round < 3; round++) {
    if (!(await page.locator('.modal-overlay').count())) break;
    await page.keyboard.press('Escape').catch(() => {});
    await sleep(250);
    if (!(await page.locator('.modal-overlay').count())) break;
    for (const sel of [
      '.modal-overlay button:has-text("跳过引导")',
      '.modal-overlay button:has-text("跳过")',
      '.modal-overlay button:has-text("关闭")',
      '.modal-overlay button:has-text("知道了")',
      '.modal-overlay button:has-text("稍后")',
      '.modal-overlay .modal-close',
    ]) {
      const loc = page.locator(sel).first();
      if (await loc.count()) { await loc.click({ timeout: 2000 }).catch(() => {}); await sleep(300); break; }
    }
  }

  await page.evaluate((r) => { location.hash = `#${r}`; }, ROUTE);
  await sleep(2200);

  if (CLICK) {
    if (CHECKFIRST) {
      await page.evaluate(() => {
        const box = document.querySelector('tbody input[type="checkbox"]');
        if (box) box.click();
      });
      await sleep(700);
    }
    const btn = page.locator(`button:has-text("${CLICK}")`).first();
    if (await btn.count()) {
      await btn.click({ timeout: 3000 }).catch(() => {});
      await sleep(1400);
    } else {
      console.error(`⚠️ 没找到要点按钮：${CLICK}`);
    }
  }

  if (SCROLL) {
    // 先展开所有折叠区（<details>）：配置页的「七条视频角度」默认是收起的，
    // 不展开就滚不到，截出来还是首屏那张图。
    await page.evaluate(() => document.querySelectorAll('details').forEach((d) => { d.open = true; }));
    await sleep(400);
    const loc = page.locator(`text=${SCROLL}`).first();
    if (await loc.count()) {
      await loc.scrollIntoViewIfNeeded().catch(() => {});
      await sleep(700);
    } else {
      console.error(`⚠️ 没找到要滚到的文字：${SCROLL}`);
    }
  }

  // 判据：标题出来了、卡片渲染了、正文不是空的 —— 三样都满足才算"页面真的画出来了"
  const info = await page.evaluate(() => ({
    hash: location.hash,
    h1: (document.querySelector('h1')?.innerText || '').trim(),
    cards: document.querySelectorAll('.x-card').length,
    bodyLen: document.body.innerText.replace(/\s+/g, '').length,
    notFound: !!document.querySelector('.not-found, [data-page="not-found"]'),
  }));

  const file = path.join(OUT, `${TAG}-${Date.now()}.png`);
  await page.screenshot({ path: file });
  console.log(JSON.stringify(info));
  console.log(file);
  exitCode = info.h1 && info.cards >= 1 && info.bodyLen > 100 && !info.notFound ? 0 : 1;
} catch (e) {
  console.error('❌ 截图失败：' + (e && e.message));
} finally {
  await app.close().catch(() => {});
}
process.exit(exitCode);
