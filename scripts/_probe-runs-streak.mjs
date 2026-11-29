// 一次性排查：runs:recent 返回的记录里到底有没有 streak 字段（前端为什么没画出标记）
const PORT = process.argv[2] || '9223';
const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const page = list.find((t) => t.type === 'page' && /index\.html/.test(t.url));
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const pend = new Map();
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
});
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
await send('Runtime.enable');

const expr = `(async () => {
  try {
    const api = window.xnowpost;
    if (!api) return { err: 'no window.xnowpost' };
    const keys = Object.keys(api).filter(k => /run/i.test(k));
    if (typeof api.getRecentRuns !== 'function') return { err: 'no getRecentRuns', keys };
    const list = await api.getRecentRuns({ days: 7, limit: 40 });
    const pick = (list || []).filter(r => r.jobId === 27).map(r => ({
      file: r.file, jobId: r.jobId, result: r.result, label: r.label, streak: r.streak || null,
    }));
    return { apiKeys: keys, total: (list || []).length, withStreak: (list || []).filter(r => r.streak).length, job27: pick };
  } catch (e) { return { err: String(e && e.message || e) }; }
})()`;
const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
console.log(JSON.stringify(r.result?.result?.value ?? r, null, 2));
ws.close();
