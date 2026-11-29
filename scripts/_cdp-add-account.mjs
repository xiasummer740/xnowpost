/**
 * 真机验证：平台页一键添加账号。
 * 1) 切到 YouTube 卡片
 * 2) 看按钮文案（应该带 YT01）
 * 3) 点它，等主进程建环境
 * 4) 把结果打出来
 */
const port = Number(process.env.CDP_PORT || 9333);
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const page = list.find((t) => t.type === 'page' && /app\.asar\/dist\/index\.html/.test(t.url));
if (!page) { console.log('没有页面'); process.exit(1); }

const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
const errs = [];
const send = (m, p = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method: m, params: p })); });
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  if (m.method === 'Runtime.exceptionThrown') errs.push(String(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text).slice(0, 200));
};
await new Promise((r) => { ws.onopen = r; });
await send('Runtime.enable');

// 切到平台页
await send('Runtime.evaluate', { expression: `location.hash = '#/platforms'` });
await new Promise((r) => setTimeout(r, 1500));

// 找 YouTube 卡片并点
const cards = await send('Runtime.evaluate', {
  expression: `(() => {
    const btns = [...document.querySelectorAll('.pl-card')];
    const yt = btns.find(b => /YouTube/i.test(b.innerText || ''));
    if (!yt) return JSON.stringify({ found: false, all: btns.map(b => (b.innerText||'').split('\\n')[0]) });
    yt.click();
    return JSON.stringify({ found: true, text: (yt.innerText||'').replace(/\\s+/g,' ').slice(0, 60) });
  })()`, returnByValue: true,
});
console.log('① 点 YouTube 卡片:', cards.result?.result?.value);
await new Promise((r) => setTimeout(r, 1200));

// 看按钮文案
const btn = await send('Runtime.evaluate', {
  expression: `(() => {
    const b = document.querySelector('.pe-add-btn');
    if (!b) return JSON.stringify({ found: false, body: (document.querySelector('.pl-empty')?.innerText || document.body.innerText).replace(/\\s+/g,' ').slice(0, 300) });
    return JSON.stringify({ found: true, text: b.innerText.trim(), disabled: b.disabled });
  })()`, returnByValue: true,
});
console.log('② 一键添加按钮:', btn.result?.result?.value);

// 点它
const clicked = await send('Runtime.evaluate', {
  expression: `(() => { const b = document.querySelector('.pe-add-btn'); if (!b) return 'no-btn'; b.click(); return 'clicked'; })()`,
  returnByValue: true,
});
console.log('③ 点击:', clicked.result?.result?.value);

// 等主进程建环境（最多 90 秒）
for (let i = 0; i < 18; i++) {
  await new Promise((r) => setTimeout(r, 5000));
  const st = await send('Runtime.evaluate', {
    expression: `(() => {
      const m = document.querySelector('.pl-empty .pe-hint, .x-tip, .pe-add-hint');
      const b = document.querySelector('.pe-add-btn');
      return JSON.stringify({ btn: b ? b.innerText.trim() : '', msg: (document.body.innerText.match(/✅[^\\n]{0,120}|新建失败[^\\n]{0,120}|新建异常[^\\n]{0,120}/) || [''])[0] });
    })()`, returnByValue: true,
  });
  const v = JSON.parse(st.result?.result?.value || '{}');
  if (v.msg && /✅|失败|异常/.test(v.msg)) {
    console.log(`④ 第 ${(i + 1) * 5} 秒:`, v.msg);
    break;
  }
  if (i % 3 === 0) console.log(`   …等待中（${(i + 1) * 5} 秒）按钮=${v.btn}`);
}

console.log('异常:', errs.length ? errs : '无');
ws.close();
process.exit(0);

