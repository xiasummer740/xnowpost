const port = 9223;
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const page = list.find(t => t.type === "page" && !/devtools/.test(t.url));
if (!page) { console.log("找不到页面"); process.exit(1); }
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0; const pending = new Map(); const errors = [];
const send = (m, p = {}) => new Promise(r => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method: m, params: p })); });
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  if (m.method === "Runtime.exceptionThrown") {
    const d = m.params.exceptionDetails;
    errors.push({ kind: "exception", text: String(d.exception?.description || d.text).split("\n")[0].slice(0, 200) });
  }
  if (m.method === "Runtime.consoleAPICalled" && (m.params.type === "error" || m.params.type === "warning")) {
    const txt = m.params.args.map(a => a.value ?? a.description ?? "").join(" ").slice(0, 200);
    if (txt) errors.push({ kind: m.params.type, text: txt });
  }
};
await new Promise(r => { ws.onopen = r; });
await send("Runtime.enable");
await send("Log.enable");

const routes = ["/", "/accounts", "/platforms", "/envs", "/config", "/history", "/report", "/schedule", "/logs", "/assistant"];
for (const r of routes) {
  errors.length = 0;
  await send("Runtime.evaluate", { expression: `location.hash = '#${r}'` });
  await new Promise(x => setTimeout(x, 2200));
  const st = await send("Runtime.evaluate", {
    expression: `JSON.stringify({
      route: location.hash,
      bodyLen: document.body ? document.body.innerText.length : 0,
      text: document.body ? document.body.innerText.replace(/\\s+/g,' ').slice(0, 100) : '',
      emptyMarks: (document.body ? document.body.innerText : '').match(/加载中|加载失败|出错|Error|undefined|NaN|\\[object Object\\]/g) || []
    })`, returnByValue: true,
  });
  const info = JSON.parse(st.result?.result?.value || '{}');
  const bad = [...new Set(errors)].slice(0, 3);
  console.log(`\n${r.padEnd(12)} ${info.bodyLen} 字符 ${bad.length ? '❌' : '✅'}`);
  console.log(`   ${info.text}`);
  if (info.emptyMarks?.length) console.log(`   ⚠️ 可疑文本: ${[...new Set(info.emptyMarks)].join(', ')}`);
  for (const b of bad) console.log(`   ${b.kind === 'exception' ? '💥' : '⚠️'} ${b.text}`);
}
ws.close(); process.exit(0);
