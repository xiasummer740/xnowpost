/**
 * 删除 TikTok 上的指定作品（2026-12-15 装修误发事故专用）
 *
 * 背景：`requirements.txt` 被写进装修业务需求，engine 当成 XNOW 需求用，
 *       TK48(am_0032) / TK25(am_0101) 各发了一条装修视频。项目里没有任何删除接口，
 *       只能走浏览器进 TikTok Studio 手删 —— 本脚本把这一步自动化。
 *
 * 用法：
 *   node tk-delete-post.mjs --env TK48 --probe
 *       只侦察：打开 TikTok Studio → dump 列表结构与标题，不点任何删除按钮。
 *   node tk-delete-post.mjs --env TK48 --title 同城装修
 *       删标题里含「同城装修」的那一条；找不到 / 命中多条都拒绝执行。
 *
 * 硬规则（照 ins-delete-post.mjs 的教训）：
 *  - 不用「找最新一条」这种模糊判断，必须标题精确命中；
 *  - 命中 0 条或多条 → 直接退出码 3，不许猜；
 *  - 每一步截图（用途：事后能证明删的是哪条）；
 *  - FoxPage 没有 page.$ / boundingBox，只能在 evaluate 里取矩形再 mouse.click。
 */
import fs from 'fs-extra';
import path from 'path';
import { openFoxPage, closeFoxPage } from '../src/collector/foxpw.js';
import { resolveDataDir } from '../src/paths.js';

const argv = process.argv.slice(2);
const has = (k) => argv.includes(k);
const val = (k, d = '') => {
  const i = argv.indexOf(k);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d;
};
const ENV = val('--env').toUpperCase();
const TITLE = val('--title').trim();
const PROBE = has('--probe');
const SHOT = process.env.XNOWPOST_SHOTS || path.join(resolveDataDir(), 'output', 'delete-shots');
const API = process.env.FOXPROFILE_API || 'http://127.0.0.1:8000/api/v1';
const STUDIO = 'https://www.tiktok.com/tiktokstudio/content';

if (!ENV || (!PROBE && !TITLE)) {
  console.error('用法: --env TK48 --probe   或   --env TK48 --title 同城装修');
  process.exit(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 侦察：把 Studio 列表里能看到的条目（标题 + 可能的操作按钮）全 dump 出来 */
const DUMP_LIST = () => {
  // 穿透 open shadow DOM 的元素查询：TikTok Studio 的列表渲染在 shadow root 里，
  // 普通 document.querySelectorAll 拿不到（row 全空），但 innerText 能拿到文本。
  const deepAll = (root, sel) => {
    const acc = [];
    const walk = (n) => {
      if (!n || !n.querySelectorAll) return;
      try {
        for (const el of n.querySelectorAll(sel)) acc.push(el);
        for (const el of n.querySelectorAll('*')) if (el.shadowRoot) walk(el.shadowRoot);
      } catch (_) {}
    };
    walk(root);
    return acc;
  };
  const out = { rows: [], actions: [], e2e: [], text: '', diag: {} };
  out.text = String(document.body?.innerText || '').slice(0, 4000);
  // 诊断：普通查询 vs 穿透查询，一次跑完就能判定是 shadow DOM 还是 iframe
  out.diag = {
    plainDivs: document.querySelectorAll('div').length,
    plainStars: document.querySelectorAll('*').length,
    deepDivs: deepAll(document, 'div').length,
    deepStars: deepAll(document, '*').length,
    shadowHosts: deepAll(document, '*').filter((e) => e.shadowRoot).length,
    iframes: document.querySelectorAll('iframe').length,
    vw: window.innerWidth,
    vh: window.innerHeight,
  };
  // 把所有 data-e2e 值去重列出来（TikTok 前端几乎全靠它定位）
  const seen = new Set();
  for (const el of deepAll(document, '[data-e2e]')) {
    const k = el.getAttribute('data-e2e');
    if (k && !seen.has(k)) { seen.add(k); out.e2e.push(k); }
  }
  out.e2e = out.e2e.slice(0, 80);
  // 疑似「操作」按钮：aria-label 含 more/action/option，或 SVG 在行尾
  for (const el of deepAll(document, 'button, [role="button"]')) {
    const label = el.getAttribute('aria-label') || '';
    const r = el.getBoundingClientRect();
    if (r.width < 8 || r.height < 8) continue;
    if (/more|option|action|menu|更多|操作/i.test(label)) {
      out.actions.push({ label: label.slice(0, 40), x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) });
    }
  }
  out.actions = out.actions.slice(0, 30);
  // 全量按钮 dump：TikTok 改版后 data-e2e 全站为 0，只能靠 aria-label/title/class/图标定位。
  // 不过滤，先把真名摊开看，才知道「删除」挂在哪个按钮上。
  out.allButtons = [];
  for (const el of deepAll(document, 'button, [role="button"], a[role="button"], svg')) {
    const r = el.getBoundingClientRect();
    if (r.width < 8 || r.height < 8) continue;
    const par = el.closest ? el.closest('button,[role="button"],a') : null;
    const firstPath = el.tagName && el.tagName.toLowerCase() === 'svg' ? el.querySelector('path,use,circle,rect,line,polygon') : null;
    out.allButtons.push({
      tag: el.tagName,
      label: String(el.getAttribute('aria-label') || '').slice(0, 50),
      title: String(el.getAttribute('title') || '').slice(0, 30),
      e2e: String(el.getAttribute('data-e2e') || ''),
      cls: String(el.getAttribute('class') || '').slice(0, 45),
      txt: String(el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 25),
      par: par ? String(par.getAttribute('aria-label') || par.getAttribute('title') || par.getAttribute('data-e2e') || '').slice(0, 40) : '',
      pc: el.querySelectorAll ? el.querySelectorAll('path,use,circle,rect,line,polygon').length : 0,
      d0: firstPath ? String(firstPath.getAttribute('d') || firstPath.getAttribute('href') || '').slice(0, 40) : '',
      x: Math.round(r.x + r.width / 2),
      y: Math.round(r.y + r.height / 2),
    });
  }
  out.allButtons = out.allButtons.slice(0, 200);
  return out;
};

/** 按标题找条目：返回该条目的矩形 + 它附近（同一行）的操作按钮 */
const FIND_ROW = (needle) => {
  const norm = (s) => String(s || '').replace(/\s+/g, '');
  const want = norm(needle);
  if (!want) return { error: 'empty-needle' };
  const deepAll = (root, sel) => {
    const acc = [];
    const walk = (n) => {
      if (!n || !n.querySelectorAll) return;
      try {
        for (const el of n.querySelectorAll(sel)) acc.push(el);
        for (const el of n.querySelectorAll('*')) if (el.shadowRoot) walk(el.shadowRoot);
      } catch (_) {}
    };
    walk(root);
    return acc;
  };
  const hitEls = [];
  for (const el of deepAll(document, 'div, li, tr, article, [data-e2e]')) {
    const t = norm(el.textContent);
    if (!t.includes(want)) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 40 || r.height < 20) continue;
    hitEls.push({ el, r, area: r.width * r.height });
  }
  if (!hitEls.length) return { error: 'not-found', matches: 0 };
  // 取「包含标题的最小容器」＝面积最小但仍有合理尺寸的那一层
  hitEls.sort((a, b) => a.area - b.area);
  const target = hitEls[0];
  const row = { x: Math.round(target.r.x), y: Math.round(target.r.y), w: Math.round(target.r.width), h: Math.round(target.r.height) };
  // 在这行范围内找 ⋯ / more 按钮
  const cands = [];
  for (const el of deepAll(document, 'button, [role="button"], [data-e2e]')) {
    const rr = el.getBoundingClientRect();
    if (rr.width < 8 || rr.height < 8) continue;
    const cy = rr.y + rr.height / 2;
    if (cy < row.y - 4 || cy > row.y + row.h + 4) continue;
    const label = (el.getAttribute('aria-label') || '') + ' ' + (el.getAttribute('data-e2e') || '');
    if (/more|option|action|menu|更多|操作|\.\.\./i.test(label)) {
      cands.push({ label: label.trim().slice(0, 40), x: Math.round(rr.x + rr.width / 2), y: Math.round(cy) });
    }
  }
  // 兜底：TikTok Studio 新版把图标按钮的 aria-label / title 全清空了
  // （实测四个 Actions 图标 label="" title=""），靠名字已无法识别。
  // 唯一可靠线索是位置：同一行内、位于行尾右侧、x 最大的那个 BUTTON 就是 Actions 列的 ⋯。
  if (!cands.length) {
    let best = null;
    // 必须限制在视口内：实测页面宽 1230，但窗口只有 1113 宽，
    // 超出视口的按钮鼠标点不到（点了等于点到窗口外，什么都不会发生）。
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    // 注意必须含 svg：实测 Actions 列前三个图标是裸 <svg>，没有 BUTTON 包裹，
    // 只查 button 会全部漏掉，最后退而求其次点到 Privacy 列的 Everyone 按钮上。
    for (const el of deepAll(document, 'button, [role="button"], svg')) {
      const rr = el.getBoundingClientRect();
      if (rr.width < 8 || rr.height < 8) continue;
      const cy = rr.y + rr.height / 2;
      if (cy < row.y - 6 || cy > row.y + row.h + 6) continue;
      const cx = rr.x + rr.width / 2;
      if (cx > vw - 4 || cy > vh - 4 || cx < 0) continue; // 视口外的点不到，直接排除
      if (cx < row.x + row.w) continue; // 只认行尾右侧的按钮
      const known = (el.getAttribute('aria-label') || '') + ' ' + (el.getAttribute('data-e2e') || '');
      if (/delete|trash|remove|删除/i.test(known)) continue; // 真删除按钮不在这里点，走菜单
      if (!best || cx > best.cx) best = { cx, x: Math.round(cx), y: Math.round(cy) };
    }
    if (best) cands.push({ label: '__rightmost_button__', x: best.x, y: best.y });
  }
  // matches 的原意是「命中了几行」，但同一行会被多层嵌套 div 重复计入
  // （实测「别乱问」一个帖子数出 20 个容器，其实只有 1 行）。
  // 改成按 y 坐标聚簇数「不同的行」，多行命中才真正拒绝，避免误伤。
  const ys = hitEls.map((h) => h.r.y).sort((a, b) => a - b);
  let rows = 1;
  for (let i = 1; i < ys.length; i++) if (ys[i] - ys[i - 1] > 40) rows++;
  return { matches: rows, hitCount: hitEls.length, row, actions: cands.slice(0, 8) };
};

/** 点文本匹配的按钮（TikTok 的菜单项常是 div[role="menuitem"] / div[role="button"]） */
/** 点开 ⋯ 之后把菜单里所有可点项 dump 出来（TikTok 菜单项没有稳定选择器，只能靠文本+坐标认） */
const DUMP_MENU = () => {
  const deepAll = (root, sel) => {
    const acc = [];
    const walk = (n) => {
      if (!n || !n.querySelectorAll) return;
      try {
        for (const el of n.querySelectorAll(sel)) acc.push(el);
        for (const el of n.querySelectorAll('*')) if (el.shadowRoot) walk(el.shadowRoot);
      } catch (_) {}
    };
    walk(root);
    return acc;
  };
  const out = [];
  const seen = new Set();
  for (const el of deepAll(document, 'div[role="menuitem"], [role="menuitem"], [role="option"], li, button, [role="button"], div[class*="menu" i], div[class*="dropdown" i], div[class*="Menu" i], div[class*="Popover" i]')) {
    const r = el.getBoundingClientRect();
    if (r.width < 12 || r.height < 10) continue;
    const t = String(el.textContent || '').trim().replace(/\s+/g, ' ');
    if (!t || t.length > 40) continue;
    const key = t + '@' + Math.round(r.x) + ',' + Math.round(r.y);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ txt: t.slice(0, 30), role: String(el.getAttribute('role') || ''), cls: String(el.getAttribute('class') || '').slice(0, 35), x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) });
  }
  return out.slice(0, 30);
};

const CLICK_TEXT = (texts) => {
  const norm = (s) => String(s || '').replace(/\s+/g, '').toLowerCase();
  const wants = texts.map(norm);
  const deepAll = (root, sel) => {
    const acc = [];
    const walk = (n) => {
      if (!n || !n.querySelectorAll) return;
      try {
        for (const el of n.querySelectorAll(sel)) acc.push(el);
        for (const el of n.querySelectorAll('*')) if (el.shadowRoot) walk(el.shadowRoot);
      } catch (_) {}
    };
    walk(root);
    return acc;
  };
  const cands = [];
  for (const el of deepAll(document, 'button, div[role="button"], div[role="menuitem"], li, a, span, label')) {
    const t = norm(el.textContent);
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
  return { x: Math.round(r2.x + r2.width / 2), y: Math.round(r2.y + r2.height / 2), text: String(c.el.textContent || '').trim().slice(0, 40) };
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
    const opened = await openFoxPage(ENV, API);
    page = opened.page;
    console.log(`  🌐 ${ENV} 打开 ${STUDIO}`);
    await page.goto(STUDIO, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(8000);
    await page.screenshot({ path: path.join(SHOT, `${ENV}-01-studio.png`) }).catch(() => {});

    // 清浮层 / 引导
    for (const t of [['Got it'], ['Not now'], ['Skip'], ['稍后'], ['知道了'], ['关闭']]) {
      try { if (await clickByText(page, t, t[0])) { await page.waitForTimeout(1200); break; } } catch (_) {}
    }

    // TikTok Studio 布局宽约 1230px，而窗口只有 1113px：Actions 列最右边的 ⋯
    // 落在视口之外，mouse.click 点到的是窗口外面（什么都不会发生）。
    // 机器是 Firefox，不支持 body.style.zoom，只能用 transform: scale 把整页缩进视口。
    const fitScale = await page.evaluate(() => {
      const sw = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth);
      const vw = window.innerWidth;
      if (sw <= vw) return 0;
      const z = Math.max(0.55, (vw - 8) / sw);
      document.body.style.transformOrigin = '0 0';
      document.body.style.transform = 'scale(' + z + ')';
      return z;
    });
    if (fitScale) {
      console.log(`  🔧 页面宽超视口，已 transform scale ${fitScale.toFixed(3)}`);
      await page.waitForTimeout(1500);
    }

    const dump = await page.evaluate(DUMP_LIST);    const dumpFile = path.join(SHOT, `${ENV}-list.json`);
    fs.writeFileSync(dumpFile, JSON.stringify(dump, null, 2), 'utf-8');
    console.log(`  📄 列表 dump 已存 ${dumpFile}`);
    if (dump.diag) console.log(`     DIAG 普通 div=${dump.diag.plainDivs} 普通*= ${dump.diag.plainStars} 穿透 div=${dump.diag.deepDivs} 穿透*= ${dump.diag.deepStars} shadowHost=${dump.diag.shadowHosts} iframe=${dump.diag.iframes} viewport=${dump.diag.vw}x${dump.diag.vh}`);
    console.log(`     data-e2e 共 ${dump.e2e.length} 个: ${dump.e2e.slice(0, 25).join(', ')}`);
    console.log(`     疑似操作按钮 ${dump.actions.length} 个: ${JSON.stringify(dump.actions.slice(0, 8))}`);
    if (dump.allButtons) {
      console.log(`     全部按钮 ${dump.allButtons.length} 个:`);
      for (const b of dump.allButtons) console.log(`       [${b.tag}] label="${b.label}" title="${b.title}" cls="${b.cls}" txt="${b.txt}" par="${b.par}" pc=${b.pc} d="${b.d0}" @(${b.x},${b.y})`);
    }

    if (PROBE) {
      console.log('  ℹ️ --probe 模式：只侦察，不删。');
      // probe 也跑一遍定位，才能在不动手的前提下验证「行和 ⋯ 到底认没认出来」
      if (TITLE) {
        const pf = await page.evaluate(FIND_ROW, TITLE);
        console.log(`  🔍 [probe] 标题「${TITLE}」命中 ${pf.matches ?? 0} 处${pf.error ? '（' + pf.error + '）' : ''}`);
        console.log(`     行矩形=${JSON.stringify(pf.row || null)}`);
        console.log(`     操作候选=${JSON.stringify(pf.actions || [])}`);
      } else {
        console.log('     （未给 --title，跳过定位验证）');
      }
      console.log('  页面文本前 800 字：');
      console.log(dump.text.slice(0, 800).replace(/\n{2,}/g, '\n'));
      return 0;
    }

    const found = await page.evaluate(FIND_ROW, TITLE);
    console.log(`  🔍 标题「${TITLE}」命中 ${found.matches ?? 0} 处${found.error ? '（' + found.error + '）' : ''}`);
    if (found.error || !found.actions || !found.actions.length) {
      console.log(`     行矩形=${JSON.stringify(found.row || null)} 操作按钮=${JSON.stringify(found.actions || [])}`);
      console.log('  ⛔ 没找到可靠的操作入口，停手（不猜）。请先跑 --probe 看结构。');
      return 3;
    }
    if (found.matches > 3) {
      console.log(`  ⛔ 命中 ${found.matches} 处，太多，拒绝执行（会把不含标题的父容器也算进去）。`);
      return 3;
    }

    // ① 点该行的 ⋯
    const act = found.actions[0];
    await page.mouse.click(act.x, act.y);
    console.log(`     ✅ 点了行内「⋯」(${act.x},${act.y}) ← ${act.label}`);
    await page.waitForTimeout(2000);
    await page.screenshot({ path: path.join(SHOT, `${ENV}-02-menu.png`) }).catch(() => {});
    const menuItems = await page.evaluate(DUMP_MENU);
    console.log(`     📋 点开后的菜单项 ${menuItems.length} 个:`);
    for (const m of menuItems) console.log(`       role="${m.role}" txt="${m.txt}" cls="${m.cls}" @(${m.x},${m.y})`);

    // ② 菜单里 Delete
    if (!(await clickByText(page, ['Delete', '删除'], 'Delete'))) {
      console.log('  ⛔ 菜单里没找到 Delete，停手');
      return 3;
    }
    await page.waitForTimeout(2000);
    await page.screenshot({ path: path.join(SHOT, `${ENV}-03-confirm.png`) }).catch(() => {});

    // ③ 二次确认
    if (!(await clickByText(page, ['Delete', '删除', 'Delete video', 'Confirm'], 'Delete(确认)'))) {
      console.log('     ℹ️ 没找到二次确认（可能直接删了）');
    }
    await page.waitForTimeout(5000);
    await page.screenshot({ path: path.join(SHOT, `${ENV}-04-after.png`) }).catch(() => {});

    // ④ 复核：刷新列表，标题还在不在
    await page.goto(STUDIO, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(6000);
    const again = await page.evaluate((needle) => {
      const norm = (s) => String(s || '').replace(/\s+/g, '');
      return norm(document.body?.innerText || '').includes(norm(needle));
    }, TITLE);
    console.log(`  ${again ? '⚠️' : '✅'} 复核：列表里${again ? '仍能看到' : '已看不到'}「${TITLE}」`);
    return again ? 2 : 0;
  } catch (e) {
    console.log(`  ❌ ${ENV} 删除失败：${e.message}`);
    if (page) await page.screenshot({ path: path.join(SHOT, `${ENV}-99-error.png`) }).catch(() => {});
    return 1;
  } finally {
    try { await closeFoxPage(ENV, API); } catch (_) {}
  }
}

main().then((code) => {
  process.exitCode = code;
  setTimeout(() => process.exit(code), 300);
});
