/**
 * Instagram Create 弹窗诊断脚本 —— 用来「看清 Ins 现在长什么样」
 *
 * 为什么要它：`src/publisher/instagram.js` 里的选择器是按 Ins 网页版的公开结构写的，
 * **没有在真实账号上实测过**。Ins 换结构换得很勤，与其猜，不如让你在自己的登录环境里跑一遍，
 * 把每个阶段真实存在的元素 dump 出来，按真实结果把选择器钉死。
 *
 * 用法（必须指向一个**已经登录 Ins** 的指纹环境）：
 *   $env:XNOWPOST_DATA_DIR = "$env:APPDATA\xnowpost"
 *   node scripts\_probe-ins-create.mjs --env INS01
 *   node scripts\_probe-ins-create.mjs --env INS01 --keep        # 跑完不关窗口，自己看着点
 *   node scripts\_probe-ins-create.mjs --env INS01 --upload D:\a.mp4   # 顺便试传一个视频
 *
 * 输出（都落在数据目录 output/_ins-probe/<时间>/ 下）：
 *   stage-1-home.html / .png      首页
 *   stage-2-create.html / .png    点开「新建」之后（Create 弹窗）
 *   stage-3-uploaded.html / .png  塞完视频之后（如果你传了 --upload）
 *   report.txt                    人看的总结：每个阶段的候选元素 + 现有选择器命中情况
 *
 * 它**只读**：不点 Share、不发布任何东西。
 */
import fs from 'fs-extra';
import path from 'path';
import { resolveDataDir } from '../src/paths.js';

function arg(name, def = '') {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? String(process.argv[i + 1] || def) : def;
}
const hasFlag = (name) => process.argv.includes(`--${name}`);

const envId = arg('env');
const upload = arg('upload');
const keep = hasFlag('keep');

if (!envId) {
  console.error('用法: node scripts/_probe-ins-create.mjs --env INS01 [--upload D:\\a.mp4] [--keep]');
  process.exit(1);
}

const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const outDir = path.join(resolveDataDir(), 'output', '_ins-probe', stamp);
fs.ensureDirSync(outDir);

const report = [];
const say = (line = '') => {
  console.log(line);
  report.push(line);
};

/** 页面内：把这个阶段所有"可能是目标"的元素收集出来 */
const INSPECT = () => {
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 3 || r.height < 3) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0.05;
  };
  const uniq = (arr, n = 40) => [...new Set(arr)].slice(0, n);

  const files = Array.from(document.querySelectorAll('input[type="file"]')).map((el) => ({
    accept: el.getAttribute('accept') || '',
    multiple: el.multiple,
    hidden: el.offsetParent === null,
    cls: (el.className || '').slice(0, 80),
  }));

  const buttons = uniq(
    Array.from(document.querySelectorAll('button,[role="button"],a,div[class*="Button"]'))
      .filter(visible)
      .map((el) => norm(el.innerText))
      .filter((t) => t && t.length <= 30),
  );

  const ariaLabels = uniq(
    Array.from(document.querySelectorAll('[aria-label],svg[aria-label]'))
      .filter(visible)
      .map((el) => `${el.tagName.toLowerCase()}·${el.getAttribute('aria-label')}`),
  );

  const editables = Array.from(document.querySelectorAll('[contenteditable="true"],textarea'))
    .filter(visible)
    .map((el) => ({
      tag: el.tagName.toLowerCase(),
      editable: el.isContentEditable,
      aria: el.getAttribute('aria-label') || '',
      role: el.getAttribute('role') || '',
      dataLexical: el.getAttribute('data-lexical-editor') || '',
      placeholder: el.getAttribute('placeholder') || el.getAttribute('aria-placeholder') || '',
      cls: (el.className || '').slice(0, 100),
    }));

  const dialogs = Array.from(document.querySelectorAll('[role="dialog"],div[class*="Modal"]'))
    .filter(visible)
    .slice(0, 5)
    .map((el) => ({
      role: el.getAttribute('role') || '',
      text: norm(el.innerText).slice(0, 160),
    }));

  return {
    url: location.href,
    title: document.title,
    files,
    buttons,
    ariaLabels,
    editables,
    dialogs,
    bodyHead: norm(document.body?.innerText || '').slice(0, 400),
  };
};

/** 报一下 instagram.js 里那套选择器在这个页面上命中几成 */
const CHECK_SELECTORS = ({ sels }) => {
  const out = {};
  for (const s of sels) {
    let list = [];
    try { list = Array.from(document.querySelectorAll(s)); } catch { out[s] = -1; continue; }
    const vis = list.filter((el) => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width >= 3 && r.height >= 3 && cs.visibility !== 'hidden' && cs.display !== 'none';
    });
    out[s] = vis.length;
  }
  return out;
};

async function snapshot(page, stage, selectorsToCheck = []) {
  const info = await page.evaluate(INSPECT).catch((e) => ({ error: String(e.message || e) }));
  const hits = selectorsToCheck.length
    ? await page.evaluate(CHECK_SELECTORS, { sels: selectorsToCheck }).catch(() => ({}))
    : {};

  say(`\n──────── ${stage} ────────`);
  say(`URL: ${info.url || '?'}`);
  say(`标题: ${info.title || '?'}`);
  say(`正文前 400 字: ${(info.bodyHead || '').replace(/\n/g, ' ⏎ ')}`);

  say(`\n[file input] ${info.files?.length || 0} 个`);
  for (const f of info.files || []) {
    say(`  accept="${f.accept}" multiple=${f.multiple} 隐藏=${f.hidden} class="${f.cls}"`);
  }

  say(`\n[可见按钮] ${info.buttons?.length || 0} 个`);
  say(`  ${(info.buttons || []).join(' | ')}`);

  say(`\n[aria-label] ${info.ariaLabels?.length || 0} 个`);
  say(`  ${(info.ariaLabels || []).join(' | ')}`);

  say(`\n[可输入元素] ${info.editables?.length || 0} 个`);
  for (const e of info.editables || []) {
    say(`  <${e.tag}> editable=${e.editable} role="${e.role}" aria="${e.aria}" lexical=${e.dataLexical} ph="${e.placeholder}" class="${e.cls}"`);
  }

  say(`\n[浮层/弹窗] ${info.dialogs?.length || 0} 个`);
  for (const d of info.dialogs || []) {
    say(`  role="${d.role}" 文本="${d.text}"`);
  }

  if (Object.keys(hits).length) {
    say('\n[instagram.js 现有选择器命中情况]');
    for (const [sel, n] of Object.entries(hits)) {
      say(`  ${n > 0 ? '✅' : '❌'} ${n} 个  ${sel}`);
    }
  }

  try {
    await page.screenshot({ path: path.join(outDir, `${stage}.png`) });
    const html = await page.content();
    fs.writeFileSync(path.join(outDir, `${stage}.html`), html, 'utf-8');
    say(`\n已保存: ${stage}.png / ${stage}.html`);
  } catch (e) {
    say(`\n⚠️ 保存现场失败: ${e.message}`);
  }
  return info;
}

async function main() {
  // 延迟 import：这个脚本要在命令行跑，别在没装浏览器依赖时报错
  const { openFoxPage, closeFoxPage } = await import('../src/collector/foxpw.js');
  const { INS_SELECTORS } = await import('../src/publisher/instagram.js');

  say(`环境: ${envId}`);
  say(`输出目录: ${outDir}`);
  if (upload) say(`将试传: ${upload}`);
  say('⚠️ 只读诊断：不会点 Share，不会发布任何东西');

  const opened = await openFoxPage(envId, process.env.FOXPROFILE_API || '');
  if (!opened || !opened.page) throw new Error(`打不开环境 ${envId}`);
  const page = opened.page;

  try {
    say('\n打开 instagram.com ...');
    await page.goto('https://www.instagram.com/', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(5000);
    await snapshot(page, 'stage-1-home', INS_SELECTORS.newPost);

    // 点「新建」
    say('\n点左上/左侧「新建」入口 ...');
    let clicked = null;
    const target = await page.evaluate(({ sels }) => {
      for (const s of sels) {
        const el = document.querySelector(s);
        if (!el) continue;
        const box = el.closest('[role="button"], a, button') || el;
        const r = box.getBoundingClientRect();
        if (r.width < 4 || r.height < 4) continue;
        return { sel: s, cx: Math.round(r.x + r.width / 2), cy: Math.round(r.y + r.height / 2) };
      }
      return null;
    }, { sels: INS_SELECTORS.newPost }).catch(() => null);

    if (target) {
      await page.mouse.click(target.cx, target.cy);
      clicked = target.sel;
      say(`点了 ${target.sel} @${target.cx},${target.cy}`);
    } else {
      say('❌ 现有选择器一个都没命中 —— 这就是发布器会卡住的第一步，看下面的 [aria-label] 列表找真入口');
    }
    await page.waitForTimeout(3000);
    await snapshot(page, 'stage-2-create',
      [...INS_SELECTORS.fileInputs, ...INS_SELECTORS.newPost]);

    // 试传一个视频
    if (upload) {
      if (!fs.existsSync(upload)) {
        say(`\n⚠️ 找不到文件 ${upload}，跳过上传测试`);
      } else {
        say('\n试传视频 ...');
        let done = false;
        for (const sel of INS_SELECTORS.fileInputs) {
          try {
            const loc = page.locator(sel).first();
            const n = await loc.count().catch(() => 0);
            if (!n) continue;
            await loc.setInputFiles(upload);
            say(`✅ 用 ${sel} 塞入成功`);
            done = true;
            break;
          } catch (e) {
            say(`· ${sel} 失败: ${String(e.message || e).split('\n')[0]}`);
          }
        }
        if (!done) say('❌ 所有 file input 都试过了，都传不上去（看上面 [file input] 那节）');
        await page.waitForTimeout(15000);
        await snapshot(page, 'stage-3-uploaded',
          [...INS_SELECTORS.next, ...INS_SELECTORS.caption, ...INS_SELECTORS.share]);
      }
    }
  } finally {
    fs.writeFileSync(path.join(outDir, 'report.txt'), report.join('\n'), 'utf-8');
    console.log(`\n📄 报告已写入: ${path.join(outDir, 'report.txt')}`);
    if (!keep) {
      try { await closeFoxPage(envId, process.env.FOXPROFILE_API || ''); } catch (_) { /* ignore */ }
    } else {
      console.log('（--keep：窗口保留，自己看着点，完事手动关）');
    }
  }
}

main().catch((e) => {
  console.error('\n❌ 诊断失败:', e && e.message ? e.message : e);
  process.exit(1);
});
