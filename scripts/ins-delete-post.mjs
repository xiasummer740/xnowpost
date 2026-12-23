/**
 * 删除一条指定的 Instagram 帖子（2026-12-07 事故专用）
 *
 * 事故：TK 发布先在作品目录里留下 eye-*.png 调试截图，INS 发布器把这些截图
 * 当成「图文轮播素材」上传，导致 6 个 INS 号各发了一条 3~11 张浏览器截图的垃圾帖。
 * 本脚本用帖子短码精确删除，不靠「找最新帖子」那种模糊判断。
 *
 * 用法：
 *   node ins-delete-post.mjs --env INS01 --code DgnqFhQmGlF
 */
import fs from 'fs-extra';
import path from 'path';
import { openFoxPage, closeFoxPage } from '../src/collector/foxpw.js';
import { resolveDataDir } from '../src/paths.js';

const argv = process.argv.slice(2);
const val = (k, d = '') => {
  const i = argv.indexOf(k);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const ENV = val('--env').toUpperCase();
const CODE = val('--code');
const SHOT = process.env.XNOWPOST_SHOTS || path.join(resolveDataDir(), 'output', 'delete-shots');
const API = process.env.FOXPROFILE_API || 'http://127.0.0.1:8000/api/v1';

if (!ENV || !CODE) {
  console.error('用法: node ins-delete-post.mjs --env INS01 --code DgnqFhQmGlF');
  process.exit(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 页面侧：点文本匹配的按钮（INS 的 Delete 有时是 div[role="menuitem"]，有时是 button） */
const CLICK_TEXT = (texts) => {
  const norm = (s) => String(s || '').replace(/\s+/g, '').toLowerCase();
  const wants = texts.map(norm);
  const cands = [];
  const sels = 'button, div[role="button"], div[role="menuitem"], li, a, span, div[tabindex]';
  for (const el of document.querySelectorAll(sels)) {
    const t = norm(el.textContent);
    // 精确匹配，或「目标词 + 少量后缀」（Delete post / 删除帖子）
    const hit = wants.some((w) => t === w || (t.startsWith(w) && t.length <= w.length + 6));
    if (!hit) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 10 || r.height < 8) continue;
    cands.push({ el, r, area: r.width * r.height });
  }
  if (!cands.length) return null;
  cands.sort((a, b) => b.area - a.area);
  const c = cands[0];
  c.el.scrollIntoView({ block: 'center' });
  const r2 = c.el.getBoundingClientRect();
  return { x: Math.round(r2.x + r2.width / 2), y: Math.round(r2.y + r2.height / 2), text: String(c.el.textContent || '').trim() };
};

async function clickByText(page, texts, label) {
  const box = await page.evaluate(CLICK_TEXT, texts);
  if (!box) return false;
  await page.mouse.click(box.x, box.y);
  console.log(`     ✅ 点了「${label}」(${box.x},${box.y}) ← ${box.text}`);
  return true;
}

async function main() {
  fs.ensureDirSync(SHOT);
  let page = null;
  try {
    const opened = await openFoxPage(ENV, API, { visible: true });
    page = opened.page;
    const url = `https://www.instagram.com/p/${CODE}/`;
    console.log(`  🌐 打开 ${url}`);
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(6000);
    await page.screenshot({ path: path.join(SHOT, `${ENV}-01-post.png`) }).catch(() => {});

    // ⓪ 先清掉挡路的浮层（实测：INS 会弹「New editing features added」→ Got it）
    for (const t of [['Got it'], ['Not now'], ['稍后再说'], ['以后再'], ['关闭']]) {
      try {
        if (await clickByText(page, t, t[0])) {
          await page.waitForTimeout(1500);
          break;
        }
      } catch (_) {}
    }

    // ① 右上角「更多」菜单（⋯）
    //    FoxPage 没有 page.$ / boundingBox，只能用 evaluate 取矩形再 mouse.click
    const moreSelectors = [
      'svg[aria-label="More options"]',
      'svg[aria-label*="More options" i]',
      'button[aria-label*="More options" i]',
      'div[role="button"] svg[aria-label*="More" i]',
      'svg[aria-label="更多选项"]',
      'svg[aria-label*="更多" i]',
    ];
    const moreBox = await page.evaluate((sels) => {
      for (const sel of sels) {
        const el = document.querySelector(sel);
        if (!el) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 6 || r.height < 6) continue;
        return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), sel };
      }
      // 兜底：页面右上角最靠右的可点元素
      const btns = [...document.querySelectorAll('div[role="button"], button, svg')]
        .map((el) => ({ el, r: el.getBoundingClientRect() }))
        .filter(({ r }) => r.width > 8 && r.height > 8 && r.top < 220 && r.left > window.innerWidth * 0.6);
      if (!btns.length) return null;
      btns.sort((a, b) => b.r.left - a.r.left);
      const { r } = btns[0];
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), sel: 'fallback-topright' };
    }, moreSelectors);
    if (moreBox) {
      await page.mouse.click(moreBox.x, moreBox.y);
      console.log(`     ✅ 点了「⋯」(${moreBox.sel}) @${moreBox.x},${moreBox.y}`);
    } else {
      console.log('     ❌ 没找到「⋯」入口');
    }
    await page.waitForTimeout(2000);
    await page.screenshot({ path: path.join(SHOT, `${ENV}-02-menu.png`) }).catch(() => {});

    // 诊断：把页面上所有跟 Delete 有关的可见元素 dump 出来
    // （2026-12-07 第一版卡在「点⋯后菜单不弹出」，加这段是为了看清是菜单没出来、
    //  还是出来了但选择器没覆盖到）
    const dump = await page.evaluate(() => {
      const out = [];
      const seen = new Set();
      for (const el of document.querySelectorAll('*')) {
        const t = String(el.textContent || '').trim();
        if (t.length > 60) continue;
        if (!/^(delete|删除|delete post|删除帖子)$/i.test(t)) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 4 || r.height < 4) continue;
        const key = `${el.tagName}|${Math.round(r.x)}|${Math.round(r.y)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({
          tag: el.tagName,
          role: el.getAttribute('role') || '',
          cls: String(el.className || '').slice(0, 30),
          text: t.slice(0, 20),
          x: Math.round(r.x + r.width / 2),
          y: Math.round(r.y + r.height / 2),
        });
      }
      return out.slice(0, 8);
    });
    console.log(`     🔍 页面里 delete 类元素 ${dump.length} 个${dump.length ? '：' + JSON.stringify(dump) : '（菜单确实没出来）'}`);

    // ② Delete
    if (!(await clickByText(page, ['Delete', '删除'], 'Delete'))) {
      throw new Error('菜单里没找到 Delete');
    }
    await page.waitForTimeout(2000);
    await page.screenshot({ path: path.join(SHOT, `${ENV}-03-confirm.png`) }).catch(() => {});

    // ③ 确认框里的 Delete
    if (!(await clickByText(page, ['Delete', '删除'], 'Delete(确认)'))) {
      console.log('     ℹ️ 没找到二次确认（可能直接删了）');
    }
    await page.waitForTimeout(4000);
    await page.screenshot({ path: path.join(SHOT, `${ENV}-04-after.png`) }).catch(() => {});

    // ④ 核实：再打开原 URL，如果 404 / 不存在就说明删掉了
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(4000);
    const body = await page.evaluate(() => String(document.body?.innerText || '').slice(0, 400));
    const gone = /Sorry, this page isn't available|页面不存在|无法找到|not available/i.test(body);
    console.log(`  ${gone ? '✅' : '⚠️'} 复核：${gone ? '帖子已不存在（删除成功）' : '帖子仍可访问，需人工确认'}`);
    return gone ? 0 : 2;
  } catch (e) {
    console.log(`  ❌ ${ENV} 删除失败：${e.message}`);
    if (page) await page.screenshot({ path: path.join(SHOT, `${ENV}-99-error.png`) }).catch(() => {});
    return 1;
  } finally {
    try {
      await closeFoxPage(ENV, API);
    } catch (_) {}
  }
}

main().then((code) => {
  process.exitCode = code;
  setTimeout(() => process.exit(code), 300);
});
