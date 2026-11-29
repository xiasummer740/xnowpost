/**
 * 台账外环境（orphan）验证脚本。
 *
 * 2026-11-28 事故：INS08 显式拿 node#0，YT01 从没进台账、端口 :1104 没被绑定
 * → xray 兜底到 0 号 → 两个号出口同 IP 157.238.145.123。
 * 台账表（15 条一对一）看不出重复，重复发生在台账之外。
 *
 * 用法：先起应用带 --remote-debugging-port=9223，再
 *   node scripts/_orphan-verify.mjs 9223
 */
import fs from 'node:fs';
import path from 'node:path';

const PORT = process.argv[2] || '9223';
const OUT = 'output';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function targets() {
  const r = await fetch(`http://127.0.0.1:${PORT}/json/list`);
  return r.json();
}

/** 最小 CDP 客户端（Electron 自带 WebSocket 的 Node 24） */
function cdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let id = 0;
  const pending = new Map();
  const ready = new Promise((res, rej) => {
    ws.addEventListener('open', () => res());
    ws.addEventListener('error', (e) => rej(new Error(`WS 连接失败：${e.message || e}`)));
  });
  ws.addEventListener('message', (ev) => {
    let msg;
    try {
      msg = JSON.parse(ev.data);
    } catch (_) {
      return;
    }
    if (msg.id && pending.has(msg.id)) {
      const { res, rej } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) rej(new Error(JSON.stringify(msg.error)));
      else res(msg.result);
    }
  });
  const send = (method, params = {}) =>
    new Promise((res, rej) => {
      const mid = ++id;
      pending.set(mid, { res, rej });
      ws.send(JSON.stringify({ id: mid, method, params }));
    });
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'evaluate 抛错');
    return r.result?.value;
  };
  return { ready, send, evaluate, close: () => ws.close() };
}

const main = async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const list = await targets();
  const page = list.find((t) => t.type === 'page' && !String(t.url).startsWith('devtools://'));
  if (!page) throw new Error('找不到渲染进程页面，应用是不是没带 --remote-debugging-port 起？');
  console.log(`页面：${page.title} ${page.url}`);

  const c = cdp(page.webSocketDebuggerUrl);
  await c.ready;
  await c.send('Runtime.enable');
  await c.send('Page.enable');

  // ① 直接问主进程：台账覆盖检查算出来什么
  const st = await c.evaluate(`
    (async () => {
      const s = await window.xnowpost.proxyStatus();
      const sk5 = s?.sk5 || {};
      return {
        ok: s?.ok,
        running: s?.running,
        nodeCount: sk5.count,
        slotCount: (sk5.slots || []).length,
        orphans: sk5.orphans || [],
        orphanCount: sk5.orphanCount,
        covered: sk5.covered,
        profileCount: sk5.profileCount,
      };
    })()
  `);
  console.log('proxyStatus:', JSON.stringify(st, null, 2));

  // ② 台账里有没有重复的 nodeIndex（用户问的第一件事）
  const dup = await c.evaluate(`
    (async () => {
      const s = await window.xnowpost.proxyStatus();
      const slots = s?.sk5?.slots || [];
      const by = new Map();
      for (const x of slots) {
        const k = Number(x.nodeIndex);
        if (!Number.isInteger(k)) continue;
        if (!by.has(k)) by.set(k, []);
        by.get(k).push(x.env);
      }
      return [...by.entries()].filter(([, envs]) => envs.length > 1).map(([k, envs]) => ({ nodeIndex: k, envs }));
    })()
  `);
  console.log('台账重复 nodeIndex:', JSON.stringify(dup));

  // ③ 切到 /sk5 页，看界面真的画出来了
  await c.evaluate(`location.hash = '#/sk5'`);

  // 页面 mount 后要拉 proxyStatus + envs:list（后者走 FoxProfile，重启后首次可能几秒）
  // 抢在 load() 完成前截图只会看到「读不到环境列表」+ 台账 0 条 —— 那是假象
  let mountMs = 0;
  const deadline = Date.now() + 25000;
  while (Date.now() < deadline) {
    await sleep(500);
    mountMs += 500;
    const ready = await c.evaluate(`
      (() => {
        const hasEnvs = document.querySelectorAll('.env-item').length > 0;
        const hasTable = document.querySelectorAll('.res-table tbody tr').length > 0;
        const loading = /加载|读取/.test(document.body.innerText) && !hasEnvs;
        return { hasEnvs, hasTable, loading };
      })()
    `);
    if (ready.hasEnvs && ready.hasTable) break;
  }
  console.log(`等页面加载：${mountMs}ms`);

  const ui = await c.evaluate(`
    (() => {
      const err = [...document.querySelectorAll('.res-line.err')].map((e) => e.textContent.replace(/\\s+/g, ' ').trim());
      const tags = [...document.querySelectorAll('.x-tag.danger')].map((e) => e.textContent.trim());
      const items = [...document.querySelectorAll('.env-item')].map((el) => ({
        env: el.querySelector('.en')?.textContent?.trim() || '',
        tag: el.querySelector('.x-tag')?.textContent?.trim() || '',
      }));
      return { err, tags, items, title: document.querySelector('h1')?.textContent?.trim() || '' };
    })()
  `);
  console.log('界面红字:', JSON.stringify(ui.err, null, 2));
  console.log('「未分配」标签数:', ui.tags.length, JSON.stringify(ui.tags.slice(0, 8)));
  console.log('环境格:', JSON.stringify(ui.items.map((x) => `${x.env}=${x.tag}`)));

  // 红字在「分到环境」卡片里，不在首屏 —— 滚到它再截，否则截图证明不了什么
  await c.evaluate(`
    (() => {
      const el = document.querySelector('.res-line.err') || document.querySelector('.env-item');
      if (el) el.scrollIntoView({ block: 'center' });
      return true;
    })()
  `);
  await sleep(600);

  const shot = await c.send('Page.captureScreenshot', { format: 'png' });
  const file = path.join(OUT, 'orphan-10-sk5.png');
  fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
  console.log(`截图：${file}`);

  c.close();

  const bad = [];
  if (!st?.ok) bad.push('proxyStatus 返回 ok=false');
  if (st?.orphanCount == null) bad.push('status 没带 orphanCount（旧代码？）');
  if (dup.length) bad.push(`台账本身就有重复 nodeIndex：${JSON.stringify(dup)}`);
  if (st?.orphanCount > 0 && !ui.err.some((t) => t.includes('没用上 SK5'))) bad.push('界面没画台账外环境的红字');
  console.log(bad.length ? `❌ ${bad.join('；')}` : '✅ 台账无重复；台账外环境已被点名');
  process.exit(bad.length ? 1 : 0);
};

main().catch((e) => {
  console.error('失败：', e.message);
  process.exit(1);
});
