/**
 * 一次性验收脚本（CDP）：确认「新建环境」的平台下拉里真的有 YouTube，
 * 以及账号页/平台页的 YouTube 入口都在。
 *
 * 为什么需要它：原生 `<select>` 的下拉**不会**出现在 PrintWindow 截图里，
 * 光看截图无法证明"能选到 YouTube"。这里直接读渲染进程的 DOM 事实。
 *
 * 用法：
 *   Start-Process E:\software\XNOWPost\XNOWPost.exe --remote-debugging-port=9333
 *   node scripts/_cdp-verify-youtube-ui.mjs 9333
 */
const PORT = process.argv[2] || '9333';
const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
// ⚠️ 别按 title 过滤：本机网易云音乐也有 #/platforms 这种 URL（2026-11-15 踩过）
const target = list.find((t) => t.type === 'page' && /app\.asar[\\/]dist|index\.html/.test(t.url));
if (!target) {
  console.log('没有找到应用页面：', list.map((t) => `${t.type} ${t.url}`).join('\n'));
  process.exit(1);
}
console.log('目标:', target.url);

const ws = new WebSocket(target.webSocketDebuggerUrl);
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
const evalJs = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) return { error: r.result.exceptionDetails.text };
  return r.result?.result?.value;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const out = {};

// ① 账号页：平台筛选 chip
await evalJs("location.hash = '#/accounts'");
await sleep(2500);
out.accountFilterChips = await evalJs(`
  Array.from(document.querySelectorAll('.tabs button, .filter button, .x-seg button'))
    .map((b) => b.innerText.replace(/\\s+/g, ' ').trim())
    .filter((t) => t && /全部|TikTok|Instagram|YouTube|小红书/.test(t))
`);

// ② 环境页 → 新建环境 → 平台下拉的 options
await evalJs("location.hash = '#/envs'");
await sleep(2500);
out.openPanel = await evalJs(`(() => {
  const btn = Array.from(document.querySelectorAll('button')).find((b) => /新建环境/.test(b.innerText));
  if (!btn) return '没找到「新建环境」按钮';
  btn.click();
  return 'clicked';
})()`);
await sleep(1200);
out.platformSelects = await evalJs(`(() => {
  const sels = Array.from(document.querySelectorAll('select'));
  return sels.map((s, i) => ({
    index: i,
    label: (s.closest('.field')?.querySelector('label')?.innerText || '').trim(),
    value: s.value,
    options: Array.from(s.options).map((o) => o.textContent.trim()),
  }));
})()`);
out.envNameValue = await evalJs(`(() => {
  const inp = document.querySelector('.drawer input.x-input, .panel input.x-input, input.x-input');
  return inp ? inp.value : '';
})()`);

// ③ 切到 YouTube，看默认名是否变 YTxx（联动是否真的生效）
out.afterPickYoutube = await evalJs(`(() => {
  const sel = Array.from(document.querySelectorAll('select')).find((s) => Array.from(s.options).some((o) => o.textContent.includes('YouTube')));
  if (!sel) return '没有含 YouTube 的下拉';
  sel.value = 'youtube';
  sel.dispatchEvent(new Event('change', { bubbles: true }));
  return 'selected youtube';
})()`);
await sleep(800);
out.envNameAfterYoutube = await evalJs(`(() => {
  const inp = document.querySelector('input.x-input');
  return inp ? inp.value : '';
})()`);

// ④ 平台页：卡片
await evalJs("location.hash = '#/platforms'");
await sleep(2000);
out.platformCards = await evalJs(`
  Array.from(document.querySelectorAll('.plat-card, .platform-card, .p-card'))
    .map((c) => c.innerText.replace(/\\s+/g, ' ').trim().slice(0, 60))
`);

console.log(JSON.stringify(out, null, 2));
ws.close();
process.exit(0);
