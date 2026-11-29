const port = 9223;
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const page = list.find(t => t.type === "page" && !/devtools/.test(t.url));
if (!page) { console.log("没有页面"); process.exit(1); }
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0; const pending = new Map();
const send = (m, p = {}) => new Promise(r => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method: m, params: p })); });
ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
await new Promise(r => { ws.onopen = r; });
await send("Runtime.enable");
await send("Runtime.evaluate", { expression: `location.hash = '#/'` });
await new Promise(r => setTimeout(r, 2000));
await send("Runtime.evaluate", { expression: `document.querySelector('.bgmode').click()` });
await new Promise(r => setTimeout(r, 4000));
const t = await send("Runtime.evaluate", { expression: `document.querySelector('.bgmode').innerText.replace(/\\s+/g,' ')`, returnByValue: true });
console.log("② 点了一次后:", t.result?.result?.value);
ws.close(); process.exit(0);
