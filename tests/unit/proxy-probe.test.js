import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { probeNode, probeNodes } from '../../src/proxy/engine.js';

// 起一个假 SOCKS5 服务器，按 mode 演出不同的失败/成功剧本 ——
// 真节点不能进单测（网络不稳 + 密码会过期），但协议对话能完整演。
function fakeSocks5(mode) {
  return new Promise((resolve) => {
    const srv = net.createServer((sock) => {
      let stage = 0;
      sock.on('error', () => {});
      sock.on('data', (b) => {
        if (mode === 'hang') return; // 什么都不回，等客户端超时
        if (stage === 0) {
          stage = 1;
          if (mode === 'authfail') sock.write(Buffer.from([0x05, 0x02])); // 要求账号密码
          else sock.write(Buffer.from([0x05, 0x00])); // 免认证
          return;
        }
        if (stage === 1 && mode === 'authfail') {
          stage = 2;
          sock.write(Buffer.from([0x01, 0xff])); // RFC1929：认证失败
          return;
        }
        if (stage === 1) {
          stage = 2;
          // CONNECT 应答：拒绝（rep=5）或成功
          if (mode === 'refused') sock.write(Buffer.from([0x05, 0x05, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
          else sock.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
          return;
        }
        if (stage === 2) {
          stage = 3;
          // 再收到 GET / 就回一段带 IP 的 HTTP
          sock.write('HTTP/1.1 200 OK\r\nContent-Length: 13\r\n\r\n203.0.113.77\n');
          sock.end();
        }
      });
    });
    srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port }));
  });
}

test('probeNode：节点正常 → 通，带回实测出口 IP', async () => {
  const { srv, port } = await fakeSocks5('ok');
  try {
    const r = await probeNode({ index: 7, host: '127.0.0.1', port }, { host: 'example.test', port: 80, timeout: 3000 });
    assert.equal(r.ok, true);
    assert.equal(r.ip, '203.0.113.77');
    assert.equal(r.index, 7);
  } finally {
    srv.close();
  }
});

test('probeNode：用户名密码被拒 → 不通，原因是「认证失败」', async () => {
  const { srv, port } = await fakeSocks5('authfail');
  try {
    const r = await probeNode(
      { index: 0, host: '127.0.0.1', port, user: 'u', pass: 'p' },
      { host: 'example.test', port: 80, timeout: 3000 },
    );
    assert.equal(r.ok, false);
    assert.equal(r.reason, '认证失败');
    assert.match(r.detail, /账号没开通或密码不对/);
  } finally {
    srv.close();
  }
});

test('probeNode：节点活着但连不到目标 → 不通，原因是「出口不通」', async () => {
  const { srv, port } = await fakeSocks5('refused');
  try {
    const r = await probeNode({ index: 0, host: '127.0.0.1', port }, { host: 'example.test', port: 80, timeout: 3000 });
    assert.equal(r.ok, false);
    assert.equal(r.reason, '出口不通');
    assert.match(r.detail, /拒绝连接/);
  } finally {
    srv.close();
  }
});

test('probeNode：端口没人听 → 不通，原因是「连不上」', async () => {
  // 先拿一个确定空着的端口（listen 后立刻关掉）
  const tmp = net.createServer();
  await new Promise((r) => tmp.listen(0, '127.0.0.1', r));
  const deadPort = tmp.address().port;
  await new Promise((r) => tmp.close(r));

  const r = await probeNode({ index: 0, host: '127.0.0.1', port: deadPort }, { timeout: 2000 });
  assert.equal(r.ok, false);
  assert.equal(r.reason, '连不上');
});

test('probeNodes：混合好坏一起跑，顺序与下标对得上（并发不打乱结果）', async () => {
  const ok1 = await fakeSocks5('ok');
  const bad = await fakeSocks5('authfail');
  try {
    const list = [
      { index: 0, host: '127.0.0.1', port: ok1.port },
      { index: 1, host: '127.0.0.1', port: bad.port, user: 'x', pass: 'y' },
      { index: 2, host: '127.0.0.1', port: ok1.port },
    ];
    const rs = await probeNodes(list, { concurrency: 3, host: 'example.test', port: 80, timeout: 3000 });
    assert.equal(rs.length, 3);
    assert.deepEqual(rs.map((r) => r.index), [0, 1, 2]);
    assert.deepEqual(rs.map((r) => r.ok), [true, false, true]);
    assert.equal(rs[1].reason, '认证失败');
  } finally {
    ok1.srv.close();
    bad.srv.close();
  }
});

test('probeNodes：空清单直接返回空数组，不发任何连接', async () => {
  assert.deepEqual(await probeNodes([]), []);
  assert.deepEqual(await probeNodes(null), []);
});

test('probeNode：对端握手中途断开 → 判定为不通，绝不许挂死不 resolve', async () => {
  // 复审严重①：stage 0/1/2 被优雅 FIN 时若 close 不给结论，Promise 永不 settle，界面永远「测速中」
  const srv = net.createServer((sock) => {
    sock.on('error', () => {});
    sock.once('data', () => sock.end()); // 收到握手就关
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  try {
    const r = await Promise.race([
      probeNode({ index: 0, host: '127.0.0.1', port }, { host: 'example.test', port: 80, timeout: 5000 }),
      new Promise((res) => setTimeout(() => res({ hung: true }), 4000)),
    ]);
    assert.equal(r.hung, undefined, '4 秒内必须给结论，不能挂死');
    assert.equal(r.ok, false);
    assert.equal(r.reason, '连不上');
    assert.match(r.detail, /握手/);
  } finally {
    srv.close();
  }
});

test('probeNode：响应头和响应体分两次到，不许因为先看到 \\r\\n\\r\\n 就判死', async () => {
  // 复审严重②：曾经一看到空行就判「没回 IP」，健康慢节点 4ms 被判不通
  const srv = net.createServer((sock) => {
    let stage = 0;
    sock.on('error', () => {});
    sock.on('data', () => {
      if (stage === 0) {
        stage = 1;
        sock.write(Buffer.from([0x05, 0x00]));
        return;
      }
      if (stage === 1) {
        stage = 2;
        sock.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
        return;
      }
      if (stage === 2) {
        stage = 3;
        sock.write('HTTP/1.1 200 OK\r\nContent-Length: 14\r\n\r\n');
        setTimeout(() => sock.end('203.0.113.91\n'), 120); // 头先到，体后到
      }
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  try {
    const r = await probeNode({ index: 0, host: '127.0.0.1', port }, { host: 'example.test', port: 80, timeout: 5000 });
    assert.equal(r.ok, true);
    assert.equal(r.ip, '203.0.113.91');
  } finally {
    srv.close();
  }
});

test('probeNodes：一条端口非法不该拖死整批 12 条', async () => {
  // 复审严重③：net.connect 对坏端口是同步抛，会把整个 Promise.all 炸掉
  const ok = await fakeSocks5('ok');
  try {
    const list = [
      { index: 0, host: '127.0.0.1', port: ok.port },
      { index: 1, host: '127.0.0.1', port: 999999 },
      { index: 2, host: '127.0.0.1', port: ok.port },
      { index: 3, host: '', port: 1080 },
    ];
    const rs = await probeNodes(list, { concurrency: 4, host: 'example.test', port: 80, timeout: 4000 });
    assert.equal(rs.length, 4);
    assert.deepEqual(rs.map((r) => r.ok), [true, false, true, false]);
    assert.equal(rs[1].reason, '连不上');
    assert.equal(rs[3].reason, '连不上');
  } finally {
    ok.srv.close();
  }
});
