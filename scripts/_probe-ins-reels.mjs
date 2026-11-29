/**
 * 探测 Ins Reels 页的真实结构（养号要用的那些元素）。
 * 只读：滚动一下、读 DOM、截图，不点赞不关注。
 * 用法: node scripts\_probe-ins-reels.mjs --env INS02
 */
import fs from 'fs-extra';
import path from 'path';
import { openFoxPage, closeFoxPage } from '../src/collector/foxpw.js';
import { resolveDataDir } from '../src/paths.js';

const argv = process.argv.slice(2);
const val = (k, d = '') => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 && argv[i + 1] ? String(argv[i + 1]) : d;
};
const env = val('env');
const DATA = resolveDataDir();
const outDir = path.join(DATA, 'output', 'ins-reels-probe');
fs.ensureDirSync(outDir);

const DUMP = () => {
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none';
  };
  const vids = Array.from(document.querySelectorAll('video')).map((v) => ({
    src: (v.currentSrc || v.src || '').slice(0, 120),
    paused: v.paused,
    t: Number(v.currentTime || 0).toFixed(1),
    dur: Number(v.duration || 0).toFixed(1),
    w: Math.round(v.getBoundingClientRect().width),
    h: Math.round(v.getBoundingClientRect().height),
    visible: visible(v),
  }));
  const svgLabels = [...new Set(
    Array.from(document.querySelectorAll('svg[aria-label]')).map((s) => s.getAttribute('aria-label')),
  )].slice(0, 40);
  const buttons = [];
  for (const el of document.querySelectorAll('[role="button"],button,a')) {
    if (!visible(el)) continue;
    const t = norm(el.innerText);
    if (!t || t.length > 24) continue;
    if (!buttons.includes(t)) buttons.push(t);
    if (buttons.length > 30) break;
  }
  const pressed = Array.from(document.querySelectorAll('[aria-pressed]')).map((el) => ({
    label: el.getAttribute('aria-label') || norm(el.innerText).slice(0, 20),
    pressed: el.getAttribute('aria-pressed'),
  })).slice(0, 15);
  return {
    url: location.href,
    title: document.title,
    vids,
    svgLabels,
    buttons,
    pressed,
    bodyHead: norm(document.body?.innerText || '').slice(0, 500),
  };
};

let page = null;
try {
  const opened = await openFoxPage(env, process.env.FOXPROFILE_API || '', { minimize: false });
  page = opened.page;

  for (const url of ['https://www.instagram.com/reels/', 'https://www.instagram.com/']) {
    console.log(`\n════ ${url} ════`);
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(7000);

    let d = await page.evaluate(DUMP).catch((e) => ({ error: String(e.message || e) }));
    console.log(`URL: ${d.url}`);
    console.log(`视频元素: ${d.vids?.length || 0} 个`);
    for (const v of d.vids || []) {
      console.log(`  ${v.w}x${v.h} visible=${v.visible} paused=${v.paused} t=${v.t}/${v.dur} src=${v.src.slice(0, 70)}`);
    }
    console.log(`svg aria-label: ${(d.svgLabels || []).join(' | ')}`);
    console.log(`按钮: ${(d.buttons || []).slice(0, 20).join(' | ')}`);
    console.log(`aria-pressed: ${JSON.stringify((d.pressed || []).slice(0, 8))}`);
    console.log(`正文前 300: ${String(d.bodyHead || '').slice(0, 300)}`);

    const slug = url.includes('reels') ? 'reels' : 'home';
    fs.writeFileSync(path.join(outDir, `${env}-${slug}.png`), await page.screenshot());

    // 试一下 ArrowDown 能不能翻到下一条
    if (url.includes('reels')) {
      const before = JSON.stringify(d.vids?.map((v) => v.src));
      await page.keyboard.press('ArrowDown');
      await page.waitForTimeout(4000);
      const d2 = await page.evaluate(DUMP).catch(() => ({}));
      const after = JSON.stringify(d2.vids?.map((v) => v.src));
      console.log(`\nArrowDown 翻页: ${before === after ? '❌ 内容没变' : '✅ 翻到下一条'}`);
      fs.writeFileSync(path.join(outDir, `${env}-${slug}-after-down.png`), await page.screenshot());

      // 再试滚轮
      await page.mouse.move(960, 500);
      await page.mouse.wheel ? null : null;
      await page.waitForTimeout(300);
      const d3 = await page.evaluate(DUMP).catch(() => ({}));
      console.log(`翻页后视频数: ${d3.vids?.length || 0}`);
    }
  }
  console.log(`\n截图目录: ${outDir}`);
} catch (e) {
  console.error(`❌ ${e.message}`);
  process.exitCode = 1;
} finally {
  if (page) { try { await closeFoxPage(env, process.env.FOXPROFILE_API || ''); } catch { /* ignore */ } }
}
