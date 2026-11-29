/**
 * SK5 到期日 UI 的真实验证（2026-11-28）。
 *
 * 为什么不用 win-shot 点击：那一列按钮只有 30px 宽，SetCursorPos + mouse_event
 * 在 125% DPI 的窗口上会系统性地偏几个像素，点十次有八次落在行上而不是按钮上。
 * 这里直连 CDP，用 DOM 的真实坐标派发点击，并逐步骤截图 —— 每一步都能看见。
 *
 * 用法（应用要先带 --remote-debugging-port=9223 启动）：
 *   node scripts/_sk5-expiry-verify.mjs [端口]
 */
import fs from 'node:fs';
import path from 'node:path';

const PORT = process.argv[2] || '9223';
const OUT = path.resolve('output');

const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const page = list.find((t) => t.type === 'page' && !/devtools/.test(t.url));
if (!page) throw new Error('没找到页面目标');
console.log('目标页面:', page.title, page.url);

const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
ws.addEventListener('message', (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
  }
});
await new Promise((r) => ws.addEventListener('open', r, { once: true }));

function send(method, params = {}) {
  const mid = ++id;
  return new Promise((resolve, reject) => {
    pending.set(mid, { resolve, reject });
    ws.send(JSON.stringify({ id: mid, method, params }));
  });
}

async function evalJs(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'evaluate 抛错');
  return r.result?.value;
}

async function shot(name) {
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  const file = path.join(OUT, name);
  fs.writeFileSync(file, Buffer.from(data, 'base64'));
  console.log(`  截图 → ${name}`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await send('Page.enable');
await send('Runtime.enable');

// ① 跳到 SK5 页（路由是 hash 模式，直接改 hash 比点侧栏稳）
console.log('\n① 打开 SK5 页');
// 应用刚起来时 onMounted 的 IPC 可能还没就绪（会显示"识别到 0 条"），
// 先重载一次让页面重新拿状态，否则后面全是连锁空数组。
await send('Page.reload', { ignoreCache: false });
await sleep(5000);
await evalJs(`location.hash = '#/sk5'; true`);
await sleep(3000);
const onPage = await evalJs(`!!document.querySelector('.node-table')`);
console.log('  清单表格存在:', onPage);
if (!onPage) {
  const diag = await evalJs(`({
    hash: location.hash,
    hasSk5View: !!document.querySelector('.paste-block'),
    statusTag: document.querySelector('.x-tag')?.textContent?.trim() || '',
    body: (document.body.innerText || '').slice(0, 200).replace(/\\s+/g, ' '),
  })`);
  console.log('  诊断:', JSON.stringify(diag));
}
await shot('exp-10-sk5-page.png');

// ② 报告当前清单状态（到期列现在是什么样）
const before = await evalJs(`(() => {
  const rows = [...document.querySelectorAll('.nt-row')];
  return {
    rows: rows.length,
    first: rows[0] ? rows[0].querySelector('.addr')?.textContent?.trim() : '',
    pills: rows.slice(0, 3).map(r => r.querySelector('.exp-pill')?.textContent?.trim().replace(/\\s+/g, ' ') || ''),
    alert: document.querySelector('.exp-alert')?.textContent?.trim() || '',
  };
})()`);
console.log('  行数:', before.rows, '| 第1条:', before.first);
console.log('  前3条到期列:', JSON.stringify(before.pills));
console.log('  提醒条:', before.alert || '(无)');

// ③ 点第 1 条的到期胶囊 → 弹窗应该出现
console.log('\n② 点第 1 条到期胶囊');
const opened = await evalJs(`(() => {
  const btn = document.querySelector('.nt-row .exp-pill');
  if (!btn) return { ok: false, why: '没找到胶囊' };
  btn.click();
  return { ok: true, disabled: btn.disabled };
})()`);
console.log('  点击结果:', JSON.stringify(opened));
await sleep(800);
const modal = await evalJs(`(() => {
  const m = document.querySelector('.edit-modal');
  if (!m) return null;
  return {
    title: m.querySelector('h3')?.textContent?.trim(),
    hasDateInput: !!m.querySelector('input[type="date"]'),
    dateValue: m.querySelector('input[type="date"]')?.value || '',
    labels: [...m.querySelectorAll('.em-row > span')].map(s => s.textContent.trim()),
  };
})()`);
console.log('  弹窗:', modal ? JSON.stringify(modal) : '❌ 没出现');
await shot('exp-11-edit-modal.png');

if (!modal) {
  console.log('\n弹窗没出现，终止。');
  ws.close();
  process.exit(1);
}

// ④ 填一个"7 天内到期"的日期（今天 + 3 天），看提示是否实时变色
console.log('\n③ 填到期日（今天 +3 天）');
const filled = await evalJs(`(() => {
  const inp = document.querySelector('.edit-modal input[type="date"]');
  if (!inp) return { ok: false };
  const d = new Date(); d.setDate(d.getDate() + 3);
  const p = n => String(n).padStart(2, '0');
  const v = d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  setter.call(inp, v);
  inp.dispatchEvent(new Event('input', { bubbles: true }));
  inp.dispatchEvent(new Event('change', { bubbles: true }));
  return { ok: true, value: v };
})()`);
console.log('  填入:', JSON.stringify(filled));
await sleep(600);
const hint = await evalJs(`(() => {
  const h = document.querySelector('.em-exp-hint');
  return h ? { text: h.textContent.trim(), cls: h.className } : null;
})()`);
console.log('  实时提示:', hint ? JSON.stringify(hint) : '(无)');
await shot('exp-12-date-filled.png');

// ⑤ 保存 → 看清单那一行
console.log('\n④ 点保存');
const saved = await evalJs(`(() => {
  const btns = [...document.querySelectorAll('.edit-modal .em-foot button')];
  const save = btns.find(b => /保存/.test(b.textContent));
  if (!save) return { ok: false, why: '没找到保存按钮', all: btns.map(b => b.textContent.trim()) };
  save.click();
  return { ok: true, disabled: save.disabled };
})()`);
console.log('  点击:', JSON.stringify(saved));
await sleep(4000);
const after = await evalJs(`(() => {
  const rows = [...document.querySelectorAll('.nt-row')];
  const r0 = rows[0];
  return {
    modalGone: !document.querySelector('.edit-modal'),
    pill: r0?.querySelector('.exp-pill')?.textContent?.trim().replace(/\\s+/g, ' ') || '',
    pillCls: r0?.querySelector('.exp-pill')?.className || '',
    rowCls: r0?.className || '',
    alert: document.querySelector('.exp-alert')?.textContent?.trim() || '',
    msg: document.querySelector('.list-block .res-line')?.textContent?.trim() || '',
  };
})()`);
console.log('  弹窗已关:', after.modalGone);
console.log('  第1条到期列:', after.pill, '|', after.pillCls);
console.log('  行样式:', after.rowCls);
console.log('  提醒条:', after.alert || '(无)');
console.log('  结果提示:', after.msg || '(无)');
await shot('exp-13-saved.png');

ws.close();

// ─────────── 批量设置到期日（十几个一起买的，多选一次设完）───────────
console.log('\n════ 批量设置到期日 ════');
const ws2 = new WebSocket(page.webSocketDebuggerUrl);
let id2 = 0;
const pend2 = new Map();
ws2.addEventListener('message', (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pend2.has(msg.id)) {
    const { resolve, reject } = pend2.get(msg.id);
    pend2.delete(msg.id);
    msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
  }
});
await new Promise((r) => ws2.addEventListener('open', r, { once: true }));
function send2(method, params = {}) {
  const mid = ++id2;
  return new Promise((resolve, reject) => {
    pend2.set(mid, { resolve, reject });
    ws2.send(JSON.stringify({ id: mid, method, params }));
  });
}
async function eval2(expression) {
  const r = await send2('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'evaluate 抛错');
  return r.result?.value;
}
async function shot2(name) {
  const { data } = await send2('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(OUT, name), Buffer.from(data, 'base64'));
  console.log(`  截图 → ${name}`);
}

await send2('Runtime.enable');

// ① 全选
console.log('\n① 点表头全选');
const all = await eval2(`(() => {
  const cb = document.querySelector('.nt-head .c-check input');
  if (!cb) return { ok: false, why: '没找到全选框' };
  cb.click();
  return { ok: true };
})()`);
console.log('  点击:', JSON.stringify(all));
await sleep(700);
const picked = await eval2(`({
  checkedRows: document.querySelectorAll('.nt-row .c-check input:checked').length,
  bulkBar: document.querySelector('.bulk-bar')?.textContent?.trim().replace(/\\s+/g, ' ') || '',
})`);
console.log('  勾选行数:', picked.checkedRows);
console.log('  批量条:', picked.bulkBar || '(无)');
await shot2('exp-20-bulk-picked.png');

// ② 点「设置到期日」→ 批量弹窗
console.log('\n② 打开批量弹窗');
const openBulk = await eval2(`(() => {
  const btn = [...document.querySelectorAll('.bulk-bar button')].find(b => /设置到期日/.test(b.textContent));
  if (!btn) return { ok: false, why: '没找到按钮' };
  btn.click();
  return { ok: true };
})()`);
console.log('  点击:', JSON.stringify(openBulk));
await sleep(700);
const bulkModal = await eval2(`(() => {
  const m = [...document.querySelectorAll('.edit-modal')].find(x => /选中的/.test(x.textContent));
  if (!m) return null;
  return {
    title: m.querySelector('h3')?.textContent?.trim(),
    hasDate: !!m.querySelector('input[type="date"]'),
    quickBtns: [...m.querySelectorAll('.em-quick button')].map(b => b.textContent.trim()),
    saveLabel: [...m.querySelectorAll('.em-foot button')].map(b => b.textContent.trim()),
  };
})()`);
console.log('  弹窗:', bulkModal ? JSON.stringify(bulkModal) : '❌ 没出现');
await shot2('exp-21-bulk-modal.png');
if (!bulkModal) { ws2.close(); process.exit(1); }

// ③ 点「+180 天」快捷按钮
console.log('\n③ 点快捷 +180 天');
const quick = await eval2(`(() => {
  const m = [...document.querySelectorAll('.edit-modal')].find(x => /选中的/.test(x.textContent));
  const btn = [...m.querySelectorAll('.em-quick button')].find(b => /180/.test(b.textContent));
  if (!btn) return { ok: false };
  btn.click();
  return { ok: true };
})()`);
console.log('  点击:', JSON.stringify(quick));
await sleep(600);
const quickState = await eval2(`(() => {
  const m = [...document.querySelectorAll('.edit-modal')].find(x => /选中的/.test(x.textContent));
  return {
    value: m.querySelector('input[type="date"]')?.value || '',
    hint: m.querySelector('.em-exp-hint')?.textContent?.trim() || '',
  };
})()`);
console.log('  日期:', quickState.value, '| 提示:', quickState.hint);
await shot2('exp-22-bulk-quick.png');

// ④ 保存
console.log('\n④ 保存到全部选中');
const bulkSave = await eval2(`(() => {
  const m = [...document.querySelectorAll('.edit-modal')].find(x => /选中的/.test(x.textContent));
  const btn = [...m.querySelectorAll('.em-foot button')].find(b => /保存到/.test(b.textContent));
  if (!btn) return { ok: false };
  btn.click();
  return { ok: true, label: btn.textContent.trim() };
})()`);
console.log('  点击:', JSON.stringify(bulkSave));
await sleep(4000);
const bulkAfter = await eval2(`(() => {
  const rows = [...document.querySelectorAll('.nt-row')];
  const pills = rows.map(r => r.querySelector('.exp-pill')?.textContent?.trim().replace(/\\s+/g, ' ')).filter(Boolean);
  return {
    modalGone: ![...document.querySelectorAll('.edit-modal')].some(x => /选中的/.test(x.textContent)),
    barGone: !document.querySelector('.bulk-bar'),
    total: rows.length,
    setCount: pills.filter(p => !/未设置/.test(p)).length,
    sample: pills.slice(0, 3),
    alert: document.querySelector('.exp-alert')?.textContent?.trim() || '',
    msg: document.querySelector('.list-block .res-line')?.textContent?.trim() || '',
  };
})()`);
console.log('  弹窗已关:', bulkAfter.modalGone, '| 批量条已收起:', bulkAfter.barGone);
console.log(`  共 ${bulkAfter.total} 行，其中 ${bulkAfter.setCount} 行已设到期日`);
console.log('  前3行:', JSON.stringify(bulkAfter.sample));
console.log('  提醒条:', bulkAfter.alert || '(无)');
console.log('  结果提示:', bulkAfter.msg || '(无)');
await shot2('exp-23-bulk-saved.png');

ws2.close();
console.log('\n完成。');
