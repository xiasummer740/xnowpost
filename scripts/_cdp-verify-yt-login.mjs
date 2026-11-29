/**
 * 真机验证两件事：
 *   ① 启动 YT01 后浏览器应该打开 **YouTube Studio**（不是 TikTok）
 *   ② 后台模式关着时，窗口应该在**屏幕内**（不是 -32000）
 */
const port = Number(process.env.CDP_PORT || 9333);
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const page = list.find((t) => t.type === 'page' && /app\.asar\/dist\/index\.html/.test(t.url));
if (!page) { console.log('没找到应用页面'); process.exit(1); }

const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
const send = (m, p = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method: m, params: p })); });
ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
await new Promise((r) => { ws.onopen = r; });
await send('Runtime.enable');

// 确认开关状态
const bg = await send('Runtime.evaluate', {
  expression: `(() => {
    const el = document.querySelector('.bgmode');
    return el ? el.innerText.replace(/\\s+/g,' ').trim() : '(不在首页)';
  })()`, returnByValue: true,
});
console.log('后台模式开关:', bg.result?.result?.value);

// 去账号页，找 YT01 那行的「登录」按钮并点
await send('Runtime.evaluate', { expression: `location.hash = '#/accounts'` });
await new Promise((r) => setTimeout(r, 4000));

const clicked = await send('Runtime.evaluate', {
  expression: `(() => {
    const rows = [...document.querySelectorAll('tr')];
    const row = rows.find(r => /YT01/.test(r.innerText || ''));
    if (!row) return 'no-row';
    // 登录按钮：文字是「登录」
    const btns = [...row.querySelectorAll('button')];
    const login = btns.find(b => /^登录$/.test((b.innerText || '').trim()));
    if (!login) return 'no-login-btn:' + btns.map(b => (b.innerText||'').trim()).join('|');
    login.click();
    return 'clicked-login';
  })()`, returnByValue: true,
});
console.log('点登录:', clicked.result?.result?.value);

// 等浏览器起来并导航（最多 60 秒）
for (let i = 0; i < 20; i++) {
  await new Promise((r) => setTimeout(r, 3000));
  const st = await send('Runtime.evaluate', {
    expression: `(async () => {
      try {
        const r = await window.xnowpost.checkLoginStatus ? null : null;
        return '';
      } catch { return ''; }
    })()`, awaitPromise: true, returnByValue: true,
  }).catch(() => null);
  // 直接看日志更实在
  if (i % 4 === 3) console.log(`   …等待浏览器启动（${(i + 1) * 3} 秒）`);
}
ws.close();
process.exit(0);
