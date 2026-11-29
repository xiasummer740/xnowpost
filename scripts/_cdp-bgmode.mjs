const port = 9223;
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const page = list.find(t => t.type === "page" && !/devtools/.test(t.url));
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0; const pending = new Map(); const errs = [];
const send = (m, p = {}) => new Promise(r => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method: m, params: p })); });
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  if (m.method === "Runtime.exceptionThrown") errs.push(String(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text).slice(0,200));
};
await new Promise(r => { ws.onopen = r; });
await send("Runtime.enable");
// 1) 确认元素存在 + 位置 + 有没有绑定
const probe = await send("Runtime.evaluate", {
  expression: `(() => {
    const el = document.querySelector('.bgmode');
    if (!el) return JSON.stringify({ found: false });
    const r = el.getBoundingClientRect();
    const sw = el.querySelector('.x-switch');
    const sr = sw ? sw.getBoundingClientRect() : null;
    return JSON.stringify({
      found: true,
      label: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
      switch: sr ? { x: Math.round(sr.x), y: Math.round(sr.y), w: Math.round(sr.width), h: Math.round(sr.height) } : null,
      text: el.innerText.replace(/\\s+/g,' '),
      hasIpc: typeof window.xnowpost?.parkAllEnvs,
    });
  })()`, returnByValue: true });
console.log("DOM:", probe.result?.result?.value);
// 2) 直接调 IPC 看通不通
const ipc = await send("Runtime.evaluate", {
  expression: `(async () => { try { const r = await window.xnowpost.parkAllEnvs({ on: false }); return JSON.stringify(r); } catch (e) { return 'THROW: ' + e.message; } })()`,
  awaitPromise: true, returnByValue: true });
console.log("直接调 IPC:", String(ipc.result?.result?.value).slice(0, 300));
// 3) 用 DOM click 触发一次，看 state 变不变
const clickTest = await send("Runtime.evaluate", {
  expression: `(() => { const el = document.querySelector('.bgmode'); el.click(); return 'clicked'; })()`, returnByValue: true });
console.log("DOM click:", clickTest.result?.result?.value);
await new Promise(r => setTimeout(r, 3000));
const after = await send("Runtime.evaluate", {
  expression: `document.querySelector('.bgmode').innerText.replace(/\\s+/g,' ')`, returnByValue: true });
console.log("点击后文案:", after.result?.result?.value);
console.log("异常:", errs.length ? errs : "无");
ws.close(); process.exit(0);
