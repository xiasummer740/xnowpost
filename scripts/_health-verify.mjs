/**
 * 账号健康体检验收（2026-11-28）
 *
 * 起因：用户看到「15 个号共用同一个出口 IP」问"不是用了 SK5 吗"。
 * 真相是主进程把 ip-check 的 `exit_ip` 读成 `ip`（字段名不存在）→ 恒为空 →
 * ipKey 退成 country("US") → 15 个不同 IP 被算成同一组。
 *
 * 这个脚本验三件事：
 *   ① IPC 返回的 raw[].ipKey 必须是真 IP（不是 "US"）
 *   ② batch 里不许出现"共用出口「US」"
 *   ③ 界面截图上看得到每行的出口 IP
 *
 * 用法：node scripts/_health-verify.mjs [9223]
 */
import fs from 'node:fs';
import path from 'node:path';

const PORT = process.argv[2] || '9223';
const OUT = path.join(process.cwd(), 'output');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

fs.mkdirSync(OUT, { recursive: true });

const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const page = list.find((t) => t.type === 'page' && !/devtools/.test(t.url));
if (!page) { console.error('❌ 没找到页面'); process.exit(1); }
console.log('目标页面:', page.title, page.url);

const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const pend = new Map();
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pend.has(m.id)) {
    const { resolve, reject } = pend.get(m.id);
    pend.delete(m.id);
    m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
  }
});
await new Promise((r) => ws.addEventListener('open', r, { once: true }));

function send(method, params = {}) {
  const mid = ++id;
  return new Promise((resolve, reject) => {
    pend.set(mid, { resolve, reject });
    ws.send(JSON.stringify({ id: mid, method, params }));
  });
}
async function ev(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'evaluate 抛错');
  return r.result?.value;
}
async function shot(name) {
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(OUT, name), Buffer.from(data, 'base64'));
  console.log(`  截图 → ${name}`);
}

await send('Page.enable');
await send('Runtime.enable');
await send('Page.reload', {});
await sleep(5500);
await ev(`location.hash = '#/accounts'`);
await sleep(2500);

// 控制台报错（页面白屏/脚本炸了能第一时间看到）
const errs = await ev(`(window.__probeErrors || []).slice(0, 3)`);
if (errs && errs.length) console.log('⚠️ 页面报错:', JSON.stringify(errs));

console.log('\n════ ① 直接调 IPC 看真实数据（force=true 重测出口）════');
const t0 = Date.now();
const data = await ev(`window.xnowpost.accountsHealth({ force: true })`);
console.log(`  耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s`);
if (!data || !data.ok) {
  console.log('  ❌ 失败:', JSON.stringify(data));
  ws.close();
  process.exit(1);
}

const raw = data.raw || [];
const bad = raw.filter((r) => !/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(String(r.ipKey || '')));
console.log(`  headline: ${data.headline}`);
console.log(`  stats: ${JSON.stringify(data.stats)}`);
console.log(`  行数: ${raw.length}`);
console.log('  逐行（env / ipKey / country / sameIpCount）:');
for (const r of raw) {
  const mark = /^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(String(r.ipKey || '')) ? '  ' : '❌';
  console.log(`    ${mark} ${String(r.env).padEnd(6)} ${String(r.ipKey).padEnd(16)} ${String(r.ipCountry).padEnd(4)} x${r.sameIpCount}${r.ipError ? '  (测不到: ' + String(r.ipError).slice(0, 30) + ')' : ''}`);
}
console.log(`  ipKey 不是 IP 的行数: ${bad.length}（INS01 代理断，允许 1 条）`);
console.log('  batch（整批汇总）:');
if (!data.batch?.length) console.log('    (无)');
for (const b of data.batch || []) console.log(`    [${b.level}] ${b.text}`);

const falseAlarm = (data.batch || []).some((b) => /共用出口「US」/.test(b.text));
console.log(`\n  误报检查「共用出口「US」」: ${falseAlarm ? '❌ 还在' : '✅ 已消失'}`);

const wrongSame = raw.filter((r) => r.sameIpCount > 2);
console.log(`  sameIpCount > 2 的行: ${wrongSame.length} 条${wrongSame.length ? ' → ' + wrongSame.map((r) => r.env).join(',') : '（✅ 没有）'}`);

console.log('\n════ ② 走界面：点「健康体检」按钮 ════');
const clicked = await ev(`(() => {
  const btn = [...document.querySelectorAll('button')].find(b => /健康体检|体检中/.test(b.textContent));
  if (!btn) return { ok: false, why: '没找到按钮' };
  btn.click();
  return { ok: true, label: btn.textContent.trim() };
})()`);
console.log('  点击:', JSON.stringify(clicked));

// 等面板渲染（点开后会再跑一次 IPC，用缓存秒回）
await sleep(6000);
const panel = await ev(`(() => {
  const mask = [...document.querySelectorAll('.mask')].find(m => /账号健康体检/.test(m.textContent));
  if (!mask) return null;
  const ths = [...mask.querySelectorAll('.health-table th')].map(t => t.textContent.trim());
  const rows = [...mask.querySelectorAll('.health-table tbody tr')];
  return {
    headline: mask.querySelector('.health-head')?.textContent?.trim().replace(/\\s+/g,' ') || '',
    batch: [...mask.querySelectorAll('.health-batch')].map(p => p.textContent.trim()),
    headers: ths,
    rowCount: rows.length,
    first: rows[0] ? [...rows[0].querySelectorAll('td')].map(td => td.textContent.trim().replace(/\\s+/g,' ')) : [],
    okCount: rows.filter(r => r.classList.contains('hl-ok')).length,
    warnCount: rows.filter(r => r.classList.contains('hl-warn')).length,
    badCount: rows.filter(r => r.classList.contains('hl-bad')).length,
  };
})()`);
console.log('  面板:', panel ? JSON.stringify(panel, null, 2) : '❌ 没出现');
await shot('health-10-panel.png');

ws.close();
console.log('\n完成。');
