import test from 'node:test';
import assert from 'node:assert/strict';
import { buildXrayConfig, buildMultiXrayConfig, findOrphanEnvs, DEFAULT_PORTS, PRIVATE_CIDRS } from '../../src/proxy/xray-config.js';

const outbound = {
  protocol: 'vless',
  tag: 'proxy',
  settings: { vnext: [{ address: 'a.com', port: 443, users: [{ id: 'u', encryption: 'none' }] }] },
  streamSettings: { network: 'tcp', security: 'none' },
};

test('默认开 128 条 socks 入口（1080–1207），每个环境一条', () => {
  // 2026-11-30 扩池：原来 30 条（1080–1109），用户要做 99+ 环境 → 扩到 128 条。
  // ⚠️ 端口只是入口，真正限环境数的是 SK5 条数（见 assign.js 的 nodeCount 校验）。
  const c = buildXrayConfig({ outbound });
  assert.equal(c.inbounds.length, 128);
  assert.equal(c.inbounds[0].port, 1080);
  assert.equal(c.inbounds[127].port, 1207);
  assert.deepEqual(
    c.inbounds.map((i) => i.port),
    DEFAULT_PORTS,
  );
  for (const i of c.inbounds) {
    assert.equal(i.protocol, 'socks');
    assert.equal(i.listen, '127.0.0.1');
    assert.equal(i.settings.auth, 'noauth');
    // UDP 关掉：Camoufox 走 TCP，开 UDP 只会让问题更难查
    assert.equal(i.settings.udp, false);
    assert.match(i.tag, /^socks-\d+$/);
  }
});

test('节点在 outbounds[0] 且 tag 固定 proxy，另有 direct/block 兜底', () => {
  const c = buildXrayConfig({ outbound });
  assert.equal(c.outbounds[0].protocol, 'vless');
  assert.equal(c.outbounds[0].tag, 'proxy');
  const tags = c.outbounds.map((o) => o.tag);
  assert.deepEqual(tags, ['proxy', 'direct', 'block']);
});

test('内网直连，其余走节点（不依赖 geoip.dat）', () => {
  const c = buildXrayConfig({ outbound });
  const [privateRule, fallback] = c.routing.rules;
  assert.deepEqual(privateRule.ip, PRIVATE_CIDRS);
  assert.equal(privateRule.outboundTag, 'direct');
  assert.equal(fallback.outboundTag, 'proxy');
  // 明确不许出现 geoip: 依赖，否则没带 geoip.dat 的安装包会起不来
  assert.ok(!JSON.stringify(c).includes('geoip:'));
});

test('端口清单可以由调用方指定，非法端口被丢掉', () => {
  const c = buildXrayConfig({ outbound, ports: [21080, 0, 70000, '21081'] });
  assert.deepEqual(
    c.inbounds.map((i) => i.port),
    [21080, 21081],
  );
});

test('没有节点 / 没有端口都明确报错', () => {
  assert.throws(() => buildXrayConfig({}), /outbound/);
  assert.throws(() => buildXrayConfig({ outbound, ports: [] }), /端口/);
});

test('原始 outbound 不被就地改写（tag 由 config 决定）', () => {
  const src = { ...outbound, tag: 'whatever' };
  const c = buildXrayConfig({ outbound: src });
  assert.equal(c.outbounds[0].tag, 'proxy');
  assert.equal(src.tag, 'whatever');
});

// ── 多节点版（SK5 一条环境一条出口） ──
const sk5 = (i) => ({
  protocol: 'socks',
  settings: { servers: [{ address: `10.0.0.${i}`, port: 1080, users: [{ user: `u${i}`, pass: `p${i}` }] }] },
  streamSettings: { network: 'tcp' },
});

test('多节点：N 条 SK5 各自一个出站，tag 依次 proxy-0..N-1', () => {
  const c = buildMultiXrayConfig({ outbounds: [sk5(1), sk5(2), sk5(3)], ports: [1080, 1081, 1082] });
  const tags = c.outbounds.map((o) => o.tag);
  assert.deepEqual(tags, ['proxy-0', 'proxy-1', 'proxy-2', 'direct', 'block']);
  assert.equal(c.outbounds[0].protocol, 'socks');
  assert.equal(c.inbounds.length, 3);
  assert.equal(c.inbounds[0].settings.auth, 'noauth');
});

test('多节点：每个端口一条 rule，端口 → 指定节点', () => {
  const c = buildMultiXrayConfig({
    outbounds: [sk5(1), sk5(2), sk5(3)],
    ports: [1080, 1081, 1082],
    slots: [
      { port: 1080, nodeIndex: 0 },
      { port: 1081, nodeIndex: 1 },
      { port: 1082, nodeIndex: 2 },
    ],
  });
  const rules = c.routing.rules;
  assert.deepEqual(rules[0].ip, PRIVATE_CIDRS);
  assert.equal(rules[0].outboundTag, 'direct');
  const map = {};
  for (const r of rules.slice(1, 4)) map[r.inboundTag[0]] = r.outboundTag;
  assert.deepEqual(map, { 'socks-1080': 'proxy-0', 'socks-1081': 'proxy-1', 'socks-1082': 'proxy-2' });
  assert.equal(rules[rules.length - 1].outboundTag, 'proxy-0');
});

test('多节点：台账越界/非法端口退回 0 号节点，不让环境悄悄断网', () => {
  const c = buildMultiXrayConfig({
    outbounds: [sk5(1), sk5(2)],
    ports: [1080, 1081],
    slots: [
      { port: 1080, nodeIndex: 99 },
      { port: 9999, nodeIndex: 1 },
      { port: 1081, nodeIndex: -1 },
    ],
  });
  const bound = {};
  for (const r of c.routing.rules.slice(1, 3)) bound[r.inboundTag[0]] = r.outboundTag;
  assert.deepEqual(bound, { 'socks-1080': 'proxy-0', 'socks-1081': 'proxy-0' });
});

test('多节点：台账压根没提的端口走 block，不跟别人共用 0 号出口（P0-A6）', () => {
  const c = buildMultiXrayConfig({
    outbounds: [sk5(1), sk5(2)],
    ports: [1080, 1081, 1082],
    slots: [{ port: 1080, nodeIndex: 1 }],
  });
  const map = {};
  for (const r of c.routing.rules.slice(1, 4)) map[r.inboundTag[0]] = r.outboundTag;
  assert.deepEqual(map, {
    'socks-1080': 'proxy-1',
    'socks-1081': 'block',
    'socks-1082': 'block',
  });
  // 界面靠 unassigned 提示「少分配了一个环境」，语义不能变
  assert.deepEqual(c.unassigned, [1081, 1082]);
});

test('多节点：台账提了但配错的端口仍走 proxy-0（坏得别太狠，且会被 unassigned 列出）', () => {
  const c = buildMultiXrayConfig({
    outbounds: [sk5(1), sk5(2)],
    ports: [1080, 1081],
    slots: [{ port: 1081, nodeIndex: 99 }],
  });
  const map = {};
  for (const r of c.routing.rules.slice(1, 3)) map[r.inboundTag[0]] = r.outboundTag;
  assert.deepEqual(map, { 'socks-1080': 'block', 'socks-1081': 'proxy-0' });
  assert.deepEqual(c.unassigned, [1080, 1081]);
});

test('多节点：没有节点清单 / 没有端口都明确报错', () => {
  assert.throws(() => buildMultiXrayConfig({ outbounds: [], ports: [1080] }), /清单为空/);
  assert.throws(() => buildMultiXrayConfig({ outbounds: [sk5(1)], ports: [] }), /端口/);
});

test('多节点：原始出站不被就地改 tag', () => {
  const src = { ...sk5(1), tag: 'keep-me' };
  const c = buildMultiXrayConfig({ outbounds: [src], ports: [1080] });
  assert.equal(c.outbounds[0].tag, 'proxy-0');
  assert.equal(src.tag, 'keep-me');
  assert.ok(!JSON.stringify(c).includes('geoip:'));
});

test('多节点：没绑定节点的端口会进 unassigned，且走 block（不再兜底共用 0 号）', () => {
  const c = buildMultiXrayConfig({
    outbounds: [sk5(1), sk5(2)],
    ports: [1080, 1081, 1082],
    slots: [{ port: 1080, nodeIndex: 1 }],
  });
  assert.deepEqual(c.unassigned, [1081, 1082]);
  // 绑上的那个照旧用指定节点
  const rule = c.routing.rules.find((r) => r.inboundTag && r.inboundTag[0] === 'socks-1080');
  assert.equal(rule.outboundTag, 'proxy-1');
  // 没绑的走 block。
  // 2026-12-02 审查 P0-A6：原来这里断言的是「兜底到 proxy-0」—— 那正是 bug 本身：
  // 128 端口里没分配的 106 个全部指向 0 号节点的同一个出口 IP，谁用了就和别人撞车，
  // 且撞了看不出来。现在改成黑洞，坏得明显。
  const fallback = c.routing.rules.find((r) => r.inboundTag && r.inboundTag[0] === 'socks-1081');
  assert.equal(fallback.outboundTag, 'block');
});

test('多节点：全部分配时 unassigned 为空数组', () => {
  const c = buildMultiXrayConfig({
    outbounds: [sk5(1), sk5(2)],
    ports: [1080, 1081],
    slots: [
      { port: 1080, nodeIndex: 0 },
      { port: 1081, nodeIndex: 1 },
    ],
  });
  assert.deepEqual(c.unassigned, []);
});

// 2026-11-28 真事：INS08 显式拿了 0 号节点，YT01 从来没进过台账、端口 :1104 没被绑定，
// xray 把它兜底到 0 号 → 两号出口都是 157.238.145.123。用户看台账（15 条一对一）
// 完全看不出「重复」，因为重复发生在台账之外。下面这条就是那个现场。
test('findOrphanEnvs：台账外的环境会被点名（INS08/YT01 共用出口的现场）', () => {
  const profiles = [
    { name: 'TK01', proxy: 'socks5://127.0.0.1:1080' },
    { name: 'INS08', proxy: 'socks5://127.0.0.1:1100' },
    { name: 'YT01', proxy: 'socks5://127.0.0.1:1104' },
  ];
  const slots = [
    { env: 'TK01', port: 1080, nodeIndex: 3 },
    { env: 'INS08', port: 1100, nodeIndex: 0 },
  ];
  const r = findOrphanEnvs(profiles, slots);
  assert.equal(r.total, 3);
  assert.equal(r.covered, 2);
  assert.deepEqual(r.orphans, [{ env: 'YT01', port: 1104 }]);
});

test('findOrphanEnvs：全部覆盖时 orphans 为空', () => {
  const profiles = [{ name: 'TK01', proxy: 'socks5://127.0.0.1:1080' }];
  const slots = [{ env: 'TK01', port: 1080, nodeIndex: 0 }];
  const r = findOrphanEnvs(profiles, slots);
  assert.deepEqual(r.orphans, []);
  assert.equal(r.covered, 1);
});

test('findOrphanEnvs：没配代理的环境不算孤儿（不虚构缺号）', () => {
  const profiles = [
    { name: 'TK01', proxy: '' },
    { name: 'TK02' },
    { name: 'TK03', proxy: 'http://10.0.0.1:8080' }, // 不是本地 relay 端口
  ];
  const r = findOrphanEnvs(profiles, []);
  assert.deepEqual(r.orphans, []);
  assert.equal(r.total, 0);
});
