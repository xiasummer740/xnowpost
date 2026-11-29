const port = Number(process.env.CDP_PORT || 9333);
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const page = list.find((t) => t.type === 'page' && /app\.asar\/dist\/index\.html/.test(t.url));
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0; const pending = new Map();
const send = (m, p = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method: m, params: p })); });
ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
await new Promise((r) => { ws.onopen = r; });
await send('Runtime.enable');
// 刷新平台页，确认 YouTube 卡片变成"1 个号"
await send('Runtime.evaluate', { expression: `location.hash = '#/home'` });
await new Promise(r => setTimeout(r, 800));
await send('Runtime.evaluate', { expression: `location.hash = '#/platforms'` });
await new Promise(r => setTimeout(r, 2000));
const cards = await send('Runtime.evaluate', {
  expression: `(() => {
    const btns = [...document.querySelectorAll('.pl-card')];
    return JSON.stringify(btns.map(b => (b.innerText||'').replace(/\\s+/g,' ').slice(0, 50)));
  })()`, returnByValue: true });
console.log('平台卡片:', cards.result?.result?.value);
// 看账号页有没有 YT01
await send('Runtime.evaluate', { expression: `location.hash = '#/accounts'` });
await new Promise(r => setTimeout(r, 3500));
const acc = await send('Runtime.evaluate', {
  expression: `(() => {
    const t = document.body.innerText || '';
    return JSON.stringify({
      hasYT01: /YT01/.test(t),
      hasYoutube: /YouTube|youtube/.test(t),
      snippet: (t.match(/YT01[^\\n]{0,80}/) || [''])[0],
    });
  })()`, returnByValue: true });
console.log('账号页:', acc.result?.result?.value);
ws.close(); process.exit(0);
