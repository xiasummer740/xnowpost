const port = 9223;
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const page = list.find(t => t.type === "page" && !/devtools/.test(t.url));
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0; const pending = new Map();
const send = (m, p = {}) => new Promise(r => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method: m, params: p })); });
ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
await new Promise(r => { ws.onopen = r; });
await send("Runtime.enable");
// 1) 直接调 IPC（文件应该在了）
const ipc = await send("Runtime.evaluate", {
  expression: `(async () => { try { const r = await window.xnowpost.parkAllEnvs({ on: false }); return JSON.stringify(r); } catch (e) { return 'THROW: ' + e.message; } })()`,
  awaitPromise: true, returnByValue: true });
console.log("IPC 关（restore）:", String(ipc.result?.result?.value).slice(0, 300));
await new Promise(r => setTimeout(r, 1000));
// 2) 点 DOM
const before = await send("Runtime.evaluate", { expression: `document.querySelector('.bgmode').innerText.replace(/\\s+/g,' ')`, returnByValue: true });
console.log("点击前文案:", before.result?.result?.value);
await send("Runtime.evaluate", { expression: `document.querySelector('.bgmode').click()` });
await new Promise(r => setTimeout(r, 3500));
const after = await send("Runtime.evaluate", { expression: `document.querySelector('.bgmode').innerText.replace(/\\s+/g,' ')`, returnByValue: true });
console.log("点击后文案:", after.result?.result?.value);
ws.close(); process.exit(0);
