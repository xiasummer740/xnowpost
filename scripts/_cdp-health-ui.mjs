const port = 9223;
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const page = list.find(t => t.type === "page" && !/devtools/.test(t.url));
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0; const pending = new Map(); const exceptions = [];
const send = (m, p = {}) => new Promise(r => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method: m, params: p })); });
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  if (m.method === "Runtime.exceptionThrown") exceptions.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
};
await new Promise(r => { ws.onopen = r; });
await send("Runtime.enable");
// 切到账号页
await send("Runtime.evaluate", { expression: "location.hash = '#/accounts'" });
await new Promise(r => setTimeout(r, 2500));
// 找「健康体检」按钮并点它，点完看 DOM 里有没有 .health-table / .mask
const r = await send("Runtime.evaluate", {
  expression: `(() => {
    const btns = [...document.querySelectorAll('button')];
    const b = btns.find(x => /健康体检|体检中/.test(x.innerText || ''));
    if (!b) return 'NOT_FOUND: ' + btns.map(x => (x.innerText||'').trim()).slice(0, 20).join('|');
    b.click();
    return 'clicked: ' + b.innerText.trim() + ' | disabled=' + b.disabled;
  })()`, returnByValue: true,
});
console.log("点击:", r.result?.result?.value);
await new Promise(r => setTimeout(r, 3000));
const r2 = await send("Runtime.evaluate", {
  expression: `JSON.stringify({
    maskCount: document.querySelectorAll('.mask').length,
    panelText: (document.querySelector('.mask .panel') || {}).innerText ? String(document.querySelector('.mask .panel').innerText).slice(0, 160) : '(无面板)',
    btnNow: ([...document.querySelectorAll('button')].find(x => /健康体检|体检中/.test(x.innerText||'')) || {}).innerText,
  })`, returnByValue: true,
});
console.log("3 秒后:", r2.result?.result?.value);
await new Promise(r => setTimeout(r, 12000));
const r3 = await send("Runtime.evaluate", {
  expression: `JSON.stringify({
    tbl: !!document.querySelector('.health-table'),
    rows: document.querySelectorAll('.health-table tbody tr').length,
    head: (document.querySelector('.health-head') || {}).innerText || '',
    spread: (document.querySelector('.health-batch') || {}).innerText || '',
    issues0: (document.querySelector('.health-issues') || {}).innerText || '',
  })`, returnByValue: true,
});
console.log("15 秒后:", r3.result?.result?.value);
console.log("异常:", exceptions.length ? exceptions.map(e => String(e).slice(0, 200)) : "无");
ws.close(); process.exit(0);
