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
    const p = await window.xnowpost.getPlan();
    return JSON.stringify({
      upcoming: (p.upcoming||[]).map(x => ({ time: x.time, label: x.label, status: x.status, startedAt: x.startedAt || null })),
      runningCount: (p.upcoming||[]).filter(x => x.status === 'running').length,
    }, null, 1);
  })()`, awaitPromise: true, returnByValue: true });
console.log("主进程算出来的 plan：");
console.log(String(r.result?.result?.value).slice(0, 1200));
ws.close(); process.exit(0);
