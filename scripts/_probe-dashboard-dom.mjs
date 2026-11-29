// 一次性排查脚本：读首页「内容生成 → 业务方向」下拉的真实 DOM 选项
// 用法：先 XNOWPost.exe --remote-debugging-port=9223，再 node scripts/_probe-dashboard-dom.mjs 9223
// 为什么需要它：原生 <select> 的弹出层是独立窗口，PrintWindow 截图抓不到，
// 只能靠 DOM 证明"选项真的渲染出来了、value 和引擎的 strategy key 对得上"。
const PORT = process.argv[2] || '9223';

const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const page = list.find((t) => t.type === 'page' && /index\.html/.test(t.url)) || list.find((t) => t.type === 'page');
if (!page) {
  console.log('没有找到页面目标：', list.map((t) => `${t.type} ${t.url}`).join('\n'));
  process.exit(1);
}
console.log('目标:', page.url);

const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const send = (method, params = {}) => new Promise((resolve) => {
  const myId = ++id;
  const onMsg = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id === myId) {
      ws.removeEventListener('message', onMsg);
      resolve(m);
    }
  };
  ws.addEventListener('message', onMsg);
  ws.send(JSON.stringify({ id: myId, method, params }));
});

await new Promise((r) => ws.addEventListener('open', r, { once: true }));
await send('Runtime.enable');

const expr = `(() => {
  const selects = [...document.querySelectorAll('select.x-select')];
  const sel = selects.find((s) => [...s.options].some((o) => o.value === 'ad_delivery'));
  if (!sel) return { found: false, count: selects.length, labels: selects.map((s) => s.previousElementSibling?.innerText) };
  return {
    found: true,
    value: sel.value,
    options: [...sel.options].map((o) => ({ v: o.value, t: o.textContent.trim() })),
  };
})()`;

const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: false });
console.log(JSON.stringify(r.result?.result?.value ?? r.result, null, 2));
ws.close();
