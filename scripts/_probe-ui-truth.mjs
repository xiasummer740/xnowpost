// 一次性验收脚本：用 CDP 直连渲染进程，抓「截图看不到的东西」
//   1) console 报错 / Vue 警告 / 未捕获异常（Page.reload 后开始监听）
//   2) 首页真实 DOM 文本：状态条、卡片副标题、任务表行、已完成表行、streak 标记、账号 chip
//   3) 切到账号页后的 KPI / 状态列 / 处理办法小字
// 用法：XNOWPost.exe --remote-debugging-port=9223 之后
//       node scripts/_probe-ui-truth.mjs 9223
const PORT = process.argv[2] || '9223';

const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const page = list.find((t) => t.type === 'page' && /index\.html/.test(t.url)) || list.find((t) => t.type === 'page');
if (!page) {
  console.log('没有页面目标：', list.map((t) => `${t.type} ${t.url}`).join('\n'));
  process.exit(1);
}
console.log('目标:', page.url);

const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const pend = new Map();
const events = [];

const clip = (s, n = 200) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);

ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pend.has(m.id)) {
    pend.get(m.id)(m);
    pend.delete(m.id);
    return;
  }
  if (m.method === 'Runtime.consoleAPICalled') {
    const p = m.params;
    const txt = (p.args || []).map((a) => (a.value !== undefined ? a.value : a.description || a.type)).join(' ');
    events.push({ kind: `console.${p.type}`, text: clip(txt) });
  } else if (m.method === 'Runtime.exceptionThrown') {
    const d = m.params.exceptionDetails;
    events.push({ kind: 'exception', text: clip(`${d.text} ${d.exception?.description || ''}`, 300) });
  } else if (m.method === 'Log.entryAdded') {
    const e = m.params.entry;
    events.push({ kind: `log.${e.level}`, text: clip(`${e.text} ${e.url || ''}`, 300) });
  }
});

const send = (method, params = {}) => new Promise((resolve) => {
  const myId = ++id;
  pend.set(myId, resolve);
  ws.send(JSON.stringify({ id: myId, method, params }));
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const evalJs = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.result?.exceptionDetails) return { __error: r.result.exceptionDetails.text, __desc: r.result.exceptionDetails.exception?.description };
  return r.result?.result?.value;
};

await new Promise((r) => ws.addEventListener('open', r, { once: true }));
await send('Runtime.enable');
await send('Log.enable');
await send('Page.enable');

// 从干净状态开始监听（旧的 console 已经过去了）
await send('Page.reload', { ignoreCache: true });
await sleep(7000);

const DASH = `(() => {
  const t = (el) => (el?.innerText || '').replace(/\\s+/g, ' ').trim();
  const strip = document.querySelector('.status-strip');
  const cards = [...document.querySelectorAll('.x-card')].map((c) => {
    const head = c.querySelector('.x-card-head');
    return head ? t(head).slice(0, 90) : '';
  }).filter(Boolean);
  const tables = [...document.querySelectorAll('table')].map((tb) => ({
    cls: tb.className,
    rows: [...tb.querySelectorAll('tr')].slice(0, 8).map((tr) => t(tr).slice(0, 170)),
  }));
  return {
    strip: t(strip),
    stripClasses: strip ? strip.className : null,
    dot: document.querySelector('.status-strip .x-dot')?.className || null,
    cards: cards.slice(0, 8),
    streakTags: [...document.querySelectorAll('.streak-tag')].map((e) => ({ text: t(e), title: e.getAttribute('title') })),
    tables,
  };
})()`;

const ACCOUNTS = `(() => {
  const t = (el) => (el?.innerText || '').replace(/\\s+/g, ' ').trim();
  const kpis = [...document.querySelectorAll('.kpi')].map((k) => t(k).slice(0, 90));
  const rows = [...document.querySelectorAll('table tr')].slice(0, 6).map((tr) => t(tr).slice(0, 170));
  const fixes = [...document.querySelectorAll('.state-fix')].map((e) => ({ text: t(e), title: e.getAttribute('title') }));
  const heads = [...document.querySelectorAll('h1,h2,h3,.x-head')].map((e) => t(e).slice(0, 90)).filter(Boolean);
  return { route: location.hash, kpis, heads: heads.slice(0, 4), rows, fixes };
})()`;

const dash = await evalJs(DASH);
console.log('\n=== 首页 DOM ===');
console.log(JSON.stringify(dash, null, 2));

await evalJs(`location.hash = '#/accounts'`);
await sleep(3500);
const acc = await evalJs(ACCOUNTS);
console.log('\n=== 账号页 DOM ===');
console.log(JSON.stringify(acc, null, 2));

await evalJs(`location.hash = '#/'`);
await sleep(1500);

console.log('\n=== console / 异常（重载后）===');
const bad = events.filter((e) => /error|warn|exception/i.test(e.kind) || /Vue warn|Uncaught|Error/i.test(e.text));
console.log(`共 ${events.length} 条，其中报错/警告 ${bad.length} 条`);
for (const e of bad.slice(0, 25)) console.log(`- [${e.kind}] ${e.text}`);

ws.close();
