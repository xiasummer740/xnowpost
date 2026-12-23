/**
 * 把宿主 127.0.0.1:<local> 转发到虚拟机 <guest>:<remote>。
 * 用途：让 Playwright 用合法 Host(127.0.0.1) 连上虚拟机里的 CDP 端口。
 */
import net from 'node:net';

const LOCAL = Number(process.env.BRIDGE_LOCAL || 9333);
const GUEST_HOST = process.env.BRIDGE_HOST || '192.168.41.128';
const GUEST_PORT = Number(process.env.BRIDGE_PORT || 9222);

const srv = net.createServer((cli) => {
  const up = net.connect(GUEST_PORT, GUEST_HOST);
  const bail = (e) => { try { cli.destroy(); } catch (_) {} try { up.destroy(); } catch (_) {} };
  cli.on('error', bail); up.on('error', bail);
  cli.pipe(up); up.pipe(cli);
});
srv.listen(LOCAL, '127.0.0.1', () => {
  console.log(`[bridge] 127.0.0.1:${LOCAL} -> ${GUEST_HOST}:${GUEST_PORT}`);
});
setTimeout(() => { srv.close(); process.exit(0); }, Number(process.env.BRIDGE_TTL || 600000));
