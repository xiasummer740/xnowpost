/**
 * 「代理不通」不该等于「这个号白丢」。
 *
 * 背景（2026-11-21 12:10 那轮真实事故）：TK03 启动环境时 FoxProfile 返回
 * `Launch failed: ProxyUnreachable: no internet connection through proxy 127.0.0.1:1082`，
 * 代理内核只抖了三十秒。旧代码把它归进「其它真失败」→ 立刻返回 → 11 个号里白丢 1 个，
 * 还吃掉一份发布预算。现在这一类失败会先等代理端口就绪（最多 120 秒）再重开一次。
 *
 * 这些用例守的是三件事：
 * ① 只认「代理不可达」这一类，别把环境不存在/配置错误也拖进 120 秒等待；
 * ② 端口能从错误文本里抠出来（抠不到要有兜底）；
 * ③ 端口探测本身可靠：开着就是 true，关着就是 false，超时也返回 false 而不是抛。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';

import {
  isProxyUnreachable,
  proxyPortFromMessage,
  proxyPortOpen,
  waitProxyReady,
} from '../../src/collector/foxprofile.js';

const PROXY_ERR = {
  success: false,
  message: '无法打开指纹浏览器环境 TK03: Launch failed: ProxyUnreachable: '
    + 'no internet connection through proxy 127.0.0.1:1082',
};

test('isProxyUnreachable 认得出 ProxyUnreachable', () => {
  assert.equal(isProxyUnreachable(PROXY_ERR), true);
  assert.equal(isProxyUnreachable({ success: false, message: 'no internet connection through proxy 127.0.0.1:1090' }), true);
});

test('isProxyUnreachable 不误伤其它失败', () => {
  assert.equal(isProxyUnreachable({ success: false, message: 'Launch failed: cannot start browser' }), false);
  assert.equal(isProxyUnreachable({ success: false, message: 'Timeout 180000ms exceeded' }), false);
  assert.equal(isProxyUnreachable({ success: false, message: '环境 TK99 不存在' }), false);
  assert.equal(isProxyUnreachable(null), false);
  assert.equal(isProxyUnreachable({ success: true }), false);
});

test('proxyPortFromMessage 从真实错误文本里抠端口', () => {
  assert.equal(proxyPortFromMessage(PROXY_ERR.message), 1082);
  assert.equal(proxyPortFromMessage('through proxy 127.0.0.1:1097'), 1097);
});

test('proxyPortFromMessage 抠不到时用兜底值', () => {
  const old = process.env.XNOWPOST_PROXY_PORT;
  delete process.env.XNOWPOST_PROXY_PORT;
  assert.equal(proxyPortFromMessage('完全无关的一句话'), 1082);
  assert.equal(proxyPortFromMessage(''), 1082);
  process.env.XNOWPOST_PROXY_PORT = '1099';
  assert.equal(proxyPortFromMessage('完全无关的一句话'), 1099);
  if (old === undefined) delete process.env.XNOWPOST_PROXY_PORT;
  else process.env.XNOWPOST_PROXY_PORT = old;
});

test('proxyPortOpen：端口开着返回 true', async () => {
  // 每个连接都要吞掉 error：proxyPortOpen 一 connect 就 destroy()，内核回 RST，
  // 服务端 socket 若没有 'error' 监听器，会抛未捕获的 ECONNRESET 把整个测试进程带崩。
  // 单独跑这个文件时不复现，跑全量（1213 条并发）时稳定复现 —— 2026-11-29 修。
  const srv = net.createServer((sock) => sock.on('error', () => {}));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const { port } = srv.address();
  try {
    assert.equal(await proxyPortOpen(port), true);
  } finally {
    await new Promise((r) => srv.close(r));
  }
});

test('proxyPortOpen：端口关着返回 false，不抛异常', async () => {
  // 先占一个端口再关掉，拿到一个"确定没人监听"的端口号
  const srv = net.createServer();
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const { port } = srv.address();
  await new Promise((r) => srv.close(r));
  assert.equal(await proxyPortOpen(port, { timeoutMs: 800 }), false);
});

test('waitProxyReady：端口一直不通 → ok=false 且不超时太久', async () => {
  const srv = net.createServer();
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const { port } = srv.address();
  await new Promise((r) => srv.close(r));
  const t0 = Date.now();
  const r = await waitProxyReady(port, { maxMs: 700, pollMs: 200 });
  const elapsed = Date.now() - t0;
  assert.equal(r.ok, false);
  assert.ok(r.probes >= 2, `应该探测多次，实际 ${r.probes} 次`);
  assert.ok(elapsed < 3000, `不该等超过 maxMs 太多，实际 ${elapsed}ms`);
});

test('waitProxyReady：端口已开 → 立刻 ok=true', async () => {
  // 同上：探针连上就断，服务端要自己吞掉 RST
  const srv = net.createServer((sock) => sock.on('error', () => {}));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const { port } = srv.address();
  try {
    const r = await waitProxyReady(port, { maxMs: 5000, pollMs: 200 });
    assert.equal(r.ok, true);
    assert.equal(r.probes, 1);
  } finally {
    await new Promise((r) => srv.close(r));
  }
});
