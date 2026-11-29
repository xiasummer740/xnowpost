const port = 9333;
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const page = list.find((t) => t.type === 'page' && /app\.asar\/dist\/index\.html/.test(t.url));
if (!page) { console.log('没找到应用页面'); process.exit(1); }
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0; const pending = new Map();
const send = (m, p = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method: m, params: p })); });
ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
await new Promise((r) => { ws.onopen = r; });
await send('Runtime.enable');
await send('Runtime.evaluate', { expression: `location.hash = '#/accounts'` });
await new Promise((r) => setTimeout(r, 4000));
const clicked = await send('Runtime.evaluate', {
  expression: `(() => {
    const rows = [...document.querySelectorAll('tr')];
    const row = rows.find(r => /YT01/.test(r.innerText || ''));
    if (!row) return 'no-row';
    const btn = [...row.querySelectorAll('button')].find(b => /^登录$/.test((b.innerText || '').trim()));
    if (!btn) return 'no-btn';
    btn.click();
    return 'clicked';
  })()`, returnByValue: true });
console.log('点登录:', clicked.result?.result?.value);
ws.close(); process.exit(0);
