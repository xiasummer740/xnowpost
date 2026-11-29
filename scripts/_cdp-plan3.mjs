const port = 9223;
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const page = list.find(t => t.type === "page" && !/devtools/.test(t.url));
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0; const pending = new Map();
const send = (m, p = {}) => new Promise(r => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method: m, params: p })); });
ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
await new Promise(r => { ws.onopen = r; });
await send("Runtime.enable");
const r = await send("Runtime.evaluate", {
  expression: `(async () => {
    const p = await window.xnowpost.getSchedulePlan();
    const up = (p.upcoming || []).map(x => ({ t: x.time, l: x.label, s: x.status, st: x.startedAt || '' }));
    return JSON.stringify({ running: up.filter(x => x.s === 'running'), upcomingCount: up.length, all: up }, null, 1);
  })()`, awaitPromise: true, returnByValue: true });
console.log(r.result?.result?.value || JSON.stringify(r.result));
ws.close(); process.exit(0);
