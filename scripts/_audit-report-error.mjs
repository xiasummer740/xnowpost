const port = 9223;
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const page = list.find(t => t.type === "page" && !/devtools/.test(t.url));
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0; const pending = new Map();
const send = (m, p = {}) => new Promise(r => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method: m, params: p })); });
ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
await new Promise(r => { ws.onopen = r; });
await send("Runtime.enable");
// 定位 report 页里出现 Error 的元素上下文
await send("Runtime.evaluate", { expression: "location.hash = '#/report'" });
await new Promise(x => setTimeout(x, 2500));
const r = await send("Runtime.evaluate", {
  expression: `(() => {
    const out = [];
    const walk = (el) => {
      for (const c of el.children) {
        const t = (c.innerText || '').trim();
        if (/Error|error/.test(t) && t.length < 300 && !c.children.length) out.push({ tag: c.tagName, cls: c.className, text: t.slice(0, 150) });
        else if (c.children.length) walk(c);
      }
    };
    walk(document.body);
    return JSON.stringify(out.slice(0, 8), null, 1);
  })()`, returnByValue: true,
});
console.log("report 页里的 Error 元素：", r.result?.result?.value);
ws.close(); process.exit(0);
