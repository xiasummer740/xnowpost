const port = 9223;
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const page = list.find(t => t.type === "page" && !/devtools/.test(t.url));
if (!page) { console.log("没找到页面"); process.exit(0); }
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
const send = (method, params = {}) => new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  if (m.method === "Runtime.exceptionThrown") console.log("[EXCEPTION]", JSON.stringify(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text).slice(0, 300));
};
await new Promise(r => { ws.onopen = r; });
await send("Runtime.enable");
// 直接调 IPC，看主进程返回什么（这是最快的定位方式）
const r = await send("Runtime.evaluate", {
  expression: `(async () => {
    try {
      const t0 = Date.now();
      const res = await window.xnowpost.accountsHealth({});
      return JSON.stringify({ ms: Date.now() - t0, ok: res && res.ok, headline: res && res.headline, err: res && res.message, stats: res && res.stats, batch: res && res.batch, rows0: res && res.rows && res.rows[0] });
    } catch (e) { return 'THROW: ' + (e && e.message); }
  })()`,
  awaitPromise: true,
  returnByValue: true,
});
console.log("IPC 返回:", String(r.result?.result?.value || JSON.stringify(r.result)).slice(0, 900));
ws.close();
process.exit(0);
