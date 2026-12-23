/**
 * 往富文本编辑器里整段写字（TikTok 文案框是 Draft.js）
 *
 * 为什么这么绕：
 *  · locator.fill() / execCommand('insertText') 只改 DOM，Draft.js 状态不认（计数还是 0/4000）
 *  · pressSequentially 逐字符输入在 Camoufox(Firefox) 下会丢字，尤其是 "#" 触发话题联想后
 *  · 一次性事件 insertText 在 Firefox 无效
 * 所以走「系统剪贴板 + Ctrl+V」：一次原生粘贴，编辑器当一次完整编辑，不丢字。
 *
 * 2026-12-17 补第四条通道 + 硬失败：非交互会话（vmrun / 无桌面剪贴板）里
 * 一次大段粘贴会被截断（实测 201/254），慢速分段输入在卡顿时还会超填（281/264）。
 * 以前只打一行「文案可能不完整」就继续点发布 → 页面上的标题跟预期对不上，
 * 发布后确认环节认不出本条（夜里 27 个号卡在这）。现在多一次「分段粘贴」补齐，
 * 还不行就抛错停发 —— 宁可这条不发，也不发一条缺字/重复的作品。
 */
import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import os from 'os';

/**
 * 零宽/不可见字符：U+200B..U+200D（零宽空格/连接符）、U+FEFF（BOM）、
 * U+2060（word joiner，复审实测 `'a\u2060b'` 会被数成 3 个字）、U+00AD（软连字符）。
 * 页面往里塞这些就能把字数撑到合格区间，所以数"多少字"之前一律先删掉。
 */
const ZERO_WIDTH = /[\u200B-\u200D\uFEFF\u2060\u00AD]/g;
const norm = (s) => String(s || '').replace(ZERO_WIDTH, '').replace(/\s+/g, '');

/**
 * 字数口径：先去掉零宽字符再数。
 *   `trim()` 不去 U+200B（实测 `'a\u200b'.trim().length === 2`，真实 1 个字），
 *   页面往里塞几个零宽字符就能把「丢了 #aigc 的 246 字」抬进合格区间。
 */
export function visibleLen(text) {
  return String(text || '').replace(ZERO_WIDTH, '').trim().length;
}

/**
 * 文案填得准不准：允许 ±max(2, 2%)，上限 6 字
 *  少了 = 丢字（201/254 那种），多了 = 同段落被输入两遍（281/264 那种）
 * 两种都会让页面标题与预期不一致，后续确认环节认不出自己的作品。
 */
export function captionFits(chars, want) {
  // `want` 是"预期字数"：0 / 缺省表示这条内容本来就没文案，直接放行。
  // 但 `NaN`（读不出长度）不能当 0 —— 那等于"预期不明也判合格"，所以显式区分。
  if (want === 0 || want == null) return true;
  if (!Number.isFinite(want)) return false;
  // 2026-12-17 复审改口径：原来按 ±5% 判，254 字下容差 12.7 字 —— 实测 246/254
  // 恰好「丢掉整个 #aigc 标签」仍然合格（读回来的是压过空白的归一化文本，
  // 丢空格这条理由不成立），等于把「少了个话题」当成功放过去。
  // 改成绝对容差并封顶：±max(2, 2%) 且不超过 6 字 —— 254 字下 5 字，够吸收换行/
  // 尾部空白的差异，丢掉任何一个 4-6 字的话题标签都会判不合格、继续换下一条通道；
  // 封顶 6 是因为复审实测长文案会放水：2200 字按 2% 是 44 字、5000 字是 100 字，
  // 又变回「丢一个话题也合格」。`slack` 同时不超过 want，want=1 时不能靠容差放行空文案。
  if (want > 0 && !(chars > 0)) return false;
  // 2026-12-17 复审：want≤3 时固定容差 2 比文案本身还大（实测 captionFits(2,1)===true、
  // captionFits(4,3)===true），极短文案必须一字不差。
  const slack = want <= 3 ? 0 : Math.min(want, Math.min(6, Math.max(2, Math.round(want * 0.02))));
  return chars >= want - slack && chars <= want + slack;
}

/**
 * 把文案切成 n 段，尽量在空白处断开（别把 #话题 切成两半）
 * @returns {string[]} 拼起来与原文完全一致
 */
export function splitCaption(text, parts = 3) {
  const s = String(text || '');
  if (s.length <= 20 || parts <= 1) return [s];
  const size = Math.ceil(s.length / parts);
  const out = [];
  let start = 0;
  while (start < s.length) {
    let end = Math.min(s.length, start + size);
    if (end < s.length) {
      // 从切点往前找一个空白字符，最多回退到本段一半的位置
      for (let i = end; i > start + Math.floor(size * 0.5); i--) {
        if (/\s/.test(s[i])) { end = i; break; }
      }
    }
    out.push(s.slice(start, end));
    start = end;
  }
  return out;
}

/** 把文本写进 Windows 剪贴板（Set-Clipboard，不弹窗） */
export function setClipboard(text) {
  const tmp = path.join(os.tmpdir(), `xnowpost-clip-${process.pid}.txt`);
  fs.writeFileSync(tmp, String(text), 'utf8');
  return new Promise((resolve, reject) => {
    const ps = spawn('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-Command',
      `Set-Clipboard -Value (Get-Content -Raw -Encoding UTF8 '${tmp.replace(/'/g, "''")}')`,
    ], { windowsHide: true, stdio: 'ignore' });
    ps.on('error', (e) => { try { fs.unlinkSync(tmp); } catch (_) {} reject(e); });
    ps.on('close', (code) => {
      try { fs.unlinkSync(tmp); } catch (_) {}
      if (code === 0) resolve();
      else reject(new Error(`Set-Clipboard 退出码 ${code}`));
    });
  });
}

/** 读回编辑器状态：可见文案框的文字 + 页面上的「已用字符 x/4000」 */
export async function readCaptionState(page) {
  return page.evaluate(() => {
    const boxes = Array.from(document.querySelectorAll('[contenteditable="true"]'))
      .filter((e) => e.getBoundingClientRect().height > 0);
    const m = (document.body.innerText || '').match(/(\d+)\s*\/\s*4000/);
    return {
      counter: m ? Number(m[1]) : -1,
      text: boxes.map((b) => b.innerText).join(''),
    };
  });
}

/** 把焦点放到可见的文案框里（JS 点击，绕开遮挡层） */
async function focusEditor(page) {
  return page.evaluate(() => {
    const box = Array.from(document.querySelectorAll('[contenteditable="true"]'))
      .filter((e) => e.getBoundingClientRect().height > 0)[0];
    if (!box) return 'no-box';
    box.click();
    box.focus();
    return document.activeElement === box ? 'focused' : 'no-focus';
  });
}

/** 清空编辑器（TikTok 有时会预填文件名） */
async function clearEditor(page) {
  await page.keyboard.press('Control+A');
  await page.waitForTimeout(150);
  await page.keyboard.press('Backspace');
  await page.waitForTimeout(400);
}

/**
 * 用剪贴板把 text 整段粘贴进编辑器
 * @returns {{ok: boolean, chars: number, want: number, counter: number, text: string, reason?: string}}
 */
export async function pasteCaption(page, text) {
  const want = norm(text).length;
  const focus = await focusEditor(page);
  if (focus !== 'focused') {
    return { ok: false, chars: 0, want, counter: -1, text: '', reason: focus };
  }
  await clearEditor(page);

  await setClipboard(text);
  await page.waitForTimeout(300);
  await page.keyboard.press('Control+V');
  await page.waitForTimeout(1500);

  const state = await readCaptionState(page);
  const chars = norm(state.text).length;
  return {
    ok: captionFits(chars, want),
    chars,
    want,
    counter: state.counter,
    text: state.text,
  };
}

/**
 * 分 3 段粘贴（一次大段被截断时用）
 * 每段单独进剪贴板、单独 Ctrl+V —— 短文本不容易被安全软件/远程会话截断。
 */
export async function pasteCaptionInChunks(page, text, parts = 3) {
  const want = norm(text).length;
  const focus = await focusEditor(page);
  if (focus !== 'focused') {
    return { ok: false, chars: 0, want, counter: -1, text: '', reason: focus };
  }
  await clearEditor(page);

  const segs = splitCaption(text, parts);
  for (const seg of segs) {
    if (!seg) continue;
    await setClipboard(seg);
    await page.waitForTimeout(250);
    await page.keyboard.press('Control+V');
    await page.waitForTimeout(900);
  }
  await page.waitForTimeout(600);

  const state = await readCaptionState(page);
  const chars = norm(state.text).length;
  return {
    ok: captionFits(chars, want),
    chars,
    want,
    counter: state.counter,
    text: state.text,
  };
}

/**
 * 分段慢速输入（剪贴板失败时的兜底）
 * 每段结束后按 Esc 关掉 "#" 触发的话题联想框，否则后续字符会被下拉框吃掉。
 */
export async function typeCaptionSlowly(page, text) {
  const want = norm(text).length;
  await focusEditor(page);
  await clearEditor(page);

  for (const seg of String(text).split(/(\s+)/).filter(Boolean)) {
    if (/^\s+$/.test(seg)) {
      await page.keyboard.press('Space');
      await page.waitForTimeout(500);
      await page.keyboard.press('Escape');
      await page.waitForTimeout(300);
      continue;
    }
    await page.keyboard.type(seg[0] || '', { delay: 100 });
    await page.waitForTimeout(250);
    if (seg.length > 1) await page.keyboard.type(seg.slice(1), { delay: 90 });
    await page.waitForTimeout(250);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
  }
  await page.waitForTimeout(1000);
  const state = await readCaptionState(page);
  const chars = norm(state.text).length;
  return { ok: captionFits(chars, want), chars, want, counter: state.counter, text: state.text };
}
