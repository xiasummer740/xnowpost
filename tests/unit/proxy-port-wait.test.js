import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { waitPortsFree, portListening } from '../../src/proxy/engine.js';

// 2026-12-02 审查 P0-A4：stopEngine 杀完内核必须等端口真的腾出来，
// 否则 restartEngine 紧接着起来会撞 EADDRINUSE → 所有环境瞬间断网。
// 这里用真实 socket 占端口，验证等待逻辑本身。

function listenOnEphemeral() {
  return new Promise((resolve) => {
    const srv = net.createServer();
    // 连接进来立刻关掉时对端会收到 ECONNRESET，服务端自己也得吞掉，
    // 否则测试进程被未捕获异常打断（生产里 xray 同理，靠 portListening 的 on('error') 兜住）
    srv.on('connection', (sock) => sock.on('error', () => {}));
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
}

test('waitPortsFree：端口本来就空 → 立刻 true', async () => {
  const srv = await listenOnEphemeral();
  const port = srv.address().port;
  await new Promise((r) => srv.close(r)); // 先关掉，模拟「已经腾出来了」
  const t0 = Date.now();
  const ok = await waitPortsFree([port], 1000);
  assert.equal(ok, true);
  assert.ok(Date.now() - t0 < 400, `空闲端口不该等，实测 ${Date.now() - t0}ms`);
});

test('waitPortsFree：端口一直被占 → 等满超时后 false', async () => {
  const srv = await listenOnEphemeral();
  const port = srv.address().port;
  const t0 = Date.now();
  const ok = await waitPortsFree([port], 700);
  const cost = Date.now() - t0;
  assert.equal(ok, false);
  assert.ok(cost >= 600, `应等够超时，实测 ${cost}ms`);
  await new Promise((r) => srv.close(r));
});

test('waitPortsFree：等待期间端口释放 → 提前 true（这正是 restart 需要的）', async () => {
  const srv = await listenOnEphemeral();
  const port = srv.address().port;
  setTimeout(() => srv.close(), 350); // 模拟内核被 SIGKILL 后端口晚一点才回收
  const t0 = Date.now();
  const ok = await waitPortsFree([port], 5000);
  const cost = Date.now() - t0;
  assert.equal(ok, true);
  assert.ok(cost < 4000, `端口一释放就该返回，实测 ${cost}ms`);
});

test('waitPortsFree：空数组/非法端口 → 直接 true，不白等', async () => {
  assert.equal(await waitPortsFree([], 5000), true);
  assert.equal(await waitPortsFree(null, 5000), true);
  assert.equal(await waitPortsFree([0, -1, 'x'], 5000), true);
});

test('waitPortsFree：多个端口里只要还有一个在听就不算腾出来', async () => {
  const s1 = await listenOnEphemeral();
  const s2 = await listenOnEphemeral();
  const p1 = s1.address().port;
  const p2 = s2.address().port;
  await new Promise((r) => s1.close(r)); // 只放掉一个
  const ok = await waitPortsFree([p1, p2], 600);
  assert.equal(ok, false);
  assert.equal(await portListening(p2), true); // 另一个确实还在听
  await new Promise((r) => s2.close(r));
});
