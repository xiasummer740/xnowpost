import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseSocksLine,
  parseSocksList,
  pickExpiry,
  nodeOutbound,
  describeSocks,
  publicNode,
  looksLikeHost,
  validPort,
} from '../../src/proxy/socks-list.js';

test('四种 URI 写法都能认', () => {
  for (const scheme of ['socks5', 'socks5h', 'socks', 'sk5']) {
    const n = parseSocksLine(`${scheme}://user:pass@1.2.3.4:1080`);
    assert.equal(n.host, '1.2.3.4', scheme);
    assert.equal(n.port, 1080, scheme);
    assert.equal(n.user, 'user', scheme);
    assert.equal(n.pass, 'pass', scheme);
  }
});

test('免认证 URI：host:port 只有两段', () => {
  const n = parseSocksLine('socks5://5.6.7.8:1080');
  assert.deepEqual(
    { host: n.host, port: n.port, user: n.user, pass: n.pass },
    { host: '5.6.7.8', port: 1080, user: '', pass: '' },
  );
});

test('URI 里的账号密码会做 URL 解码', () => {
  const n = parseSocksLine('socks5://u%40x:p%3Aw@1.2.3.4:1080');
  assert.equal(n.user, 'u@x');
  assert.equal(n.pass, 'p:w');
});

test('seller 最常见的 4 段冒号格式：host:port:user:pass', () => {
  const n = parseSocksLine('1.2.3.4:1080:user:pass');
  assert.equal(n.host, '1.2.3.4');
  assert.equal(n.port, 1080);
  assert.equal(n.user, 'user');
  assert.equal(n.pass, 'pass');
});

test('顺序反过来也认：user:pass:host:port', () => {
  const n = parseSocksLine('user:pass:1.2.3.4:1080');
  assert.equal(n.host, '1.2.3.4');
  assert.equal(n.port, 1080);
  assert.equal(n.user, 'user');
  assert.equal(n.pass, 'pass');
});

test('@ 形态两种顺序都认', () => {
  const a = parseSocksLine('1.2.3.4:1080@user:pass');
  assert.deepEqual({ h: a.host, p: a.port, u: a.user, w: a.pass }, { h: '1.2.3.4', p: 1080, u: 'user', w: 'pass' });
  const b = parseSocksLine('user:pass@5.6.7.8:1081');
  assert.deepEqual({ h: b.host, p: b.port, u: b.user, w: b.pass }, { h: '5.6.7.8', p: 1081, u: 'user', w: 'pass' });
});

test('逗号 / 制表符 / 空格分隔都认', () => {
  const a = parseSocksLine('1.2.3.4,1080,user,pass');
  const b = parseSocksLine('1.2.3.4\t1080\tuser\tpass');
  const c = parseSocksLine('1.2.3.4 1080 user pass');
  for (const n of [a, b, c]) {
    assert.equal(n.host, '1.2.3.4');
    assert.equal(n.port, 1080);
    assert.equal(n.user, 'user');
    assert.equal(n.pass, 'pass');
  }
});

test('host:port 免认证 + 只有账号没密码的三种形态', () => {
  assert.deepEqual(
    (({ host, port }) => ({ host, port }))(parseSocksLine('1.2.3.4:1080')),
    { host: '1.2.3.4', port: 1080 },
  );
  const u = parseSocksLine('1.2.3.4:1080:onlyuser');
  assert.equal(u.user, 'onlyuser');
  assert.equal(u.pass, '');
});

test('行尾元信息（|美国 / #备注 / (住宅)）不影响解析', () => {
  const a = parseSocksLine('1.2.3.4:1080:user:pass |美国');
  const b = parseSocksLine('1.2.3.4:1080:user:pass #洛杉矶');
  const c = parseSocksLine('1.2.3.4:1080:user:pass (住宅)');
  for (const n of [a, b, c]) {
    assert.equal(n.host, '1.2.3.4');
    assert.equal(n.user, 'user');
    assert.equal(n.pass, 'pass');
  }
});

test('域名节点也认，中文/空/垃圾行拒绝', () => {
  const d = parseSocksLine('socks5://proxy.example.com:1080');
  assert.equal(d.host, 'proxy.example.com');
  assert.equal(d.port, 1080);
  assert.ok(parseSocksLine('').error);
  assert.ok(parseSocksLine('   ').error);
  assert.ok(parseSocksLine('这不是代理').error);
  assert.ok(parseSocksLine('1.2.3.4:99999').error);
  assert.match(parseSocksLine('http://1.2.3.4:8080').error, /不是 SK5/);
});

test('looksLikeHost / validPort 边界', () => {
  assert.equal(looksLikeHost('1.2.3.4'), true);
  assert.equal(looksLikeHost('256.1.1.1'), false);
  assert.equal(looksLikeHost('proxy.example.com'), true);
  assert.equal(looksLikeHost('user'), false);
  assert.equal(validPort('1080'), 1080);
  assert.equal(validPort('0'), 0);
  assert.equal(validPort('65536'), 0);
  assert.equal(validPort('abc'), 0);
});

test('整段文本：计数、index 连续、去重、跳过空行与注释', () => {
  const text = [
    '# 我的 SK5',
    '',
    'socks5://u1:p1@1.1.1.1:1080',
    '2.2.2.2:1080:u2:p2',
    '1.1.1.1:1080:u1:p1', // 与第一行重复
    '// 注释行',
    '乱码乱码',
    '3.3.3.3:1080',
  ].join('\n');
  const r = parseSocksList(text);
  assert.equal(r.ok, true);
  assert.equal(r.count, 3);
  assert.deepEqual(r.nodes.map((n) => n.index), [0, 1, 2]);
  assert.deepEqual(r.nodes.map((n) => n.host), ['1.1.1.1', '2.2.2.2', '3.3.3.3']);
  assert.equal(r.rejected.length, 2);
  assert.match(r.rejected[0].reason, /重复/);
  assert.equal(r.rejected[1].line, 7);
});

test('空文本 → ok:false / count 0', () => {
  const r = parseSocksList('');
  assert.equal(r.ok, false);
  assert.equal(r.count, 0);
  assert.equal(r.nodes.length, 0);
});

test('nodeOutbound：有认证带 users，无认证不带', () => {
  const withAuth = nodeOutbound({ host: '1.2.3.4', port: '1080', user: 'u', pass: 'p' }, 'proxy-3');
  assert.equal(withAuth.tag, 'proxy-3');
  assert.equal(withAuth.protocol, 'socks');
  assert.deepEqual(withAuth.settings.servers[0], {
    address: '1.2.3.4',
    port: 1080,
    users: [{ user: 'u', pass: 'p' }],
  });
  assert.equal(withAuth.streamSettings.network, 'tcp');

  const noAuth = nodeOutbound({ host: '1.2.3.4', port: 1080 });
  assert.equal(noAuth.tag, 'proxy');
  assert.equal('users' in noAuth.settings.servers[0], false);
});

test('describeSocks / publicNode 一律不回显密码', () => {
  const node = { index: 0, host: '1.2.3.4', port: 1080, user: 'abcdef', pass: '死都不能露' };
  const d = describeSocks(node);
  assert.match(d, /1\.2\.3\.4:1080/);
  assert.match(d, /有认证/);
  assert.equal(d.includes('死都不能露'), false);

  const p = publicNode(node);
  assert.equal('pass' in p, false);
  assert.equal(JSON.stringify(p).includes('死都不能露'), false);
  assert.equal(p.hasAuth, true);
  assert.equal(p.user, 'abcdef');

  assert.equal(describeSocks({ host: '1.1.1.1', port: 1 }), '1.1.1.1:1 · 免认证');
  assert.equal(describeSocks(null), '空');
});

test('怪账号长度也不炸，脱敏保持形如 u***n', () => {
  assert.match(describeSocks({ host: 'h', port: 1, user: 'u' }), /u\*/);
  assert.match(describeSocks({ host: 'h', port: 1, user: 'ab' }), /a\*/);
  assert.match(describeSocks({ host: 'h', port: 1, user: 'user' }), /有认证\(u\*\*r\)/);
});

// ── 分隔符无关（2026-11-21 用户问「符号不一样、带空格能不能智能识别」）──────────
const IP = '205.238.47.75';
const PT = '8491';
const UU = 'ylBuEnZ0OI5a';
const PW = 'wH84fIHtQPuG';

test('分隔符是什么都认：空格/制表/逗号/分号/竖线/斜杠/横杠/等号', () => {
  const seps = [' ', '\t', ',', ';', '|', '/', '-', '=', ', ', ' , '];
  for (const s of seps) {
    const n = parseSocksLine([IP, PT, UU, PW].join(s));
    assert.equal(n.host, IP, `分隔符 ${JSON.stringify(s)}`);
    assert.equal(n.port, 8491, `分隔符 ${JSON.stringify(s)}`);
    assert.equal(n.user, UU, `分隔符 ${JSON.stringify(s)}`);
    assert.equal(n.pass, PW, `分隔符 ${JSON.stringify(s)}`);
  }
});

test('全角标点也认：全角冒号/全角逗号', () => {
  for (const line of [
    `${IP}：${PT}：${UU}：${PW}`,
    `${IP}，${PT}，${UU}，${PW}`,
  ]) {
    const n = parseSocksLine(line);
    assert.equal(n.host, IP);
    assert.equal(n.port, 8491);
    assert.equal(n.user, UU);
    assert.equal(n.pass, PW);
  }
});

test('冒号两侧带空格不影响', () => {
  const n = parseSocksLine(`${IP} : ${PT} : ${UU} : ${PW}`);
  assert.deepEqual(
    { h: n.host, p: n.port, u: n.user, w: n.pass },
    { h: IP, p: 8491, u: UU, w: PW },
  );
});

test('全角括号备注不许混进密码', () => {
  const n = parseSocksLine(`${IP}:${PT}:${UU}:${PW}（美国）`);
  assert.equal(n.pass, PW);
  assert.equal(n.user, UU);
});

test('竖线歧义：行尾地区是备注，四段是分隔符', () => {
  const note = parseSocksLine(`${IP}:${PT} |美国`);
  assert.equal(note.host, IP);
  assert.equal(note.user, ''); // 备注不许被当成账号
  assert.equal(note.pass, '');

  const sep = parseSocksLine(`${IP}|${PT}|${UU}|${PW}`);
  assert.equal(sep.user, UU);
  assert.equal(sep.pass, PW);
});

test('有凭据就一定带上：纯十六进制账号不会被误判成主机', () => {
  const n = parseSocksLine('abcd:1234:1.2.3.4:1080');
  assert.equal(n.host, '1.2.3.4');
  assert.equal(n.port, 1080);
  assert.equal(n.user, 'abcd');
  assert.equal(n.pass, '1234');
});

test('横杠兜底不切坏含横杠的域名（免认证节点）', () => {
  const n = parseSocksLine('proxy-host.example.com:1080');
  assert.equal(n.host, 'proxy-host.example.com');
  assert.equal(n.port, 1080);
  assert.equal(n.user, '');
});

test('密码里带裸 % 不让整段清单崩', () => {
  const n = parseSocksLine(`socks5://${UU}:ab%zz@${IP}:${PT}`);
  assert.equal(n.host, IP);
  assert.equal(n.user, UU);
  assert.equal(n.pass, 'ab%zz');
});

/* ── 2026-12-12 老板：「SK5 添加的时候能不能直接可以设置好到期时间」 ── */

test('粘清单时行尾带到期日：冒号 / 空格 / 井号 / 竖线四种写法都认', () => {
  const cases = [
    `${IP}:${PT}:${UU}:pw2027:2027-03-15`,
    `${IP}:${PT}:${UU}:pw2027 2027/03/15`,
    `${IP}:${PT}:${UU}:pw2027#2027.03.15`,
    `${IP}:${PT}:${UU}:pw2027|2027-03-15`,
  ];
  for (const line of cases) {
    const r = parseSocksList(line);
    assert.equal(r.count, 1, `没解析出来：${line}`);
    assert.equal(r.nodes[0].expiresAt, '2027-03-15', `到期日没认出来：${line}`);
    // 关键：日期不能被当成账号/密码
    assert.equal(r.nodes[0].user, UU, `账号被日期挤掉了：${line}`);
    assert.equal(r.nodes[0].pass, 'pw2027', `密码被日期挤掉了：${line}`);
    assert.equal(r.nodes[0].port, Number(PT));
  }
});

test('不带日期时 expiresAt 是空串，不瞎猜', () => {
  const r = parseSocksList(`${IP}:${PT}:${UU}:pw2027`);
  assert.equal(r.count, 1);
  assert.equal(r.nodes[0].expiresAt, '');
  assert.equal(r.nodes[0].user, UU);
  assert.equal(r.nodes[0].pass, 'pw2027');
});

test('不带年的 03-15 不当到期日（跨年猜错更糟）', () => {
  const r = parseSocksList(`${IP}:${PT}:${UU}:pw2027`);
  assert.equal(r.nodes[0].expiresAt, '');
});

test('免认证节点也能带到期日', () => {
  const r = parseSocksList(`${IP}:${PT} #2027-01-31`);
  assert.equal(r.count, 1);
  assert.equal(r.nodes[0].expiresAt, '2027-01-31');
  assert.equal(r.nodes[0].user, '');
});

test('月份日期越界不认（2027-13-45 当备注扔掉）', () => {
  const r = parseSocksList(`${IP}:${PT}:${UU}:pw2027`);
  assert.equal(r.nodes[0].expiresAt, '');
  assert.equal(pickExpiry(`${IP}:${PT} 2027-13-45`), '');
});
