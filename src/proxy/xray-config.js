/**
 * 生成 xray 配置：一个节点 + 一批本地 socks 入口（一个环境一条端口）。
 *
 * 为什么是「一批入口」而不是「一个入口大家共用」（2026-10-28）：
 *   现有架构就是一条环境一条端口（1080–1109），共用会让一个号的掉线/风控波及所有号，
 *   而且 FoxProfile 的每个环境要填自己的代理地址。端口固定开满 30 条的好处：
 *   新建环境时不用改配置、不用重启内核，只是把新环境指向一个还没人用的端口。
 *
 * 纯函数，单测 tests/unit/proxy-xray-config.test.js。
 */
import { localRelayPort } from '../collector/proxy-ports.js';

/** 本机/内网地址直连，不要绕代理（不依赖 geoip.dat，显式列 CIDR） */
export const PRIVATE_CIDRS = [
  '127.0.0.0/8',
  '10.0.0.0/8',
  '172.16.0.0/12',
  '192.168.0.0/16',
  '169.254.0.0/16',
  '::1/128',
  'fc00::/7',
  'fe80::/10',
];

export const DEFAULT_PORTS = Array.from({ length: 30 }, (_, i) => 1080 + i);

/**
 * @param {object} opts
 * @param {object} opts.outbound   parseProxyUri() 出来的 outbound
 * @param {number[]} [opts.ports]  要开的本地 socks 端口（默认 1080–1109）
 * @param {string} [opts.logLevel] xray 日志级别
 */
export function buildXrayConfig({ outbound, ports = DEFAULT_PORTS, logLevel = 'warning' } = {}) {
  if (!outbound || !outbound.protocol) throw new Error('没有可用的节点（outbound 为空）');
  const list = (Array.isArray(ports) ? ports : [])
    .map((p) => Number(p))
    .filter((p) => Number.isInteger(p) && p > 0 && p < 65536);
  if (!list.length) throw new Error('没有可用的本地端口');

  const inbounds = list.map((port) => ({
    tag: `socks-${port}`,
    listen: '127.0.0.1',
    port,
    protocol: 'socks',
    // udp 关掉：Camoufox 的 socks 走 TCP；开 UDP 会让 DNS 走代理解析，出问题更难查
    settings: { udp: false, auth: 'noauth' },
    sniffing: { enabled: false },
  }));

  return {
    log: { loglevel: logLevel },
    inbounds,
    outbounds: [
      { ...outbound, tag: 'proxy' },
      { protocol: 'freedom', tag: 'direct' },
      { protocol: 'blackhole', tag: 'block' },
    ],
    routing: {
      domainStrategy: 'AsIs',
      rules: [
        { type: 'field', ip: PRIVATE_CIDRS, outboundTag: 'direct' },
        // 兜底：其余全部走节点
        { type: 'field', network: 'tcp,udp', outboundTag: 'proxy' },
      ],
    },
  };
}

/**
 * 多节点版：一批 SK5 节点 + 每个环境一条本地端口，端口 → 指定节点。
 *
 * 为什么必须做「一条环境一条节点」（2026-11-20 用户口径）：
 *   「之前一直都是用一个节点，跑那么多环境不是很安全」——所有号共用一条出口 IP，
 *   TikTok 侧一眼就能把 10 个号归成一个团伙。现在每个环境走自己的 SK5，
 *   出口 IP 完全不同，互不影响。
 *
 * @param {object} opts
 * @param {Array<object>} opts.outbounds 每个节点一个 xray socks 出站（按顺序 = nodeIndex）
 * @param {number[]} [opts.ports]        本地 socks 端口（默认 1080–1109）
 * @param {Array<{port:number,nodeIndex:number}>} [opts.slots] 端口 → 节点下标
 * @param {string} [opts.logLevel]
 */
export function buildMultiXrayConfig({ outbounds = [], ports = DEFAULT_PORTS, slots = [], logLevel = 'warning' } = {}) {
  const list = (Array.isArray(ports) ? ports : [])
    .map((p) => Number(p))
    .filter((p) => Number.isInteger(p) && p > 0 && p < 65536);
  if (!list.length) throw new Error('没有可用的本地端口');
  const outs = (Array.isArray(outbounds) ? outbounds : []).filter((o) => o && o.protocol);
  if (!outs.length) throw new Error('没有可用的节点（SK5 清单为空）');

  const inbounds = list.map((port) => ({
    tag: `socks-${port}`,
    listen: '127.0.0.1',
    port,
    protocol: 'socks',
    settings: { udp: false, auth: 'noauth' },
    sniffing: { enabled: false },
  }));

  const outboundsOut = outs.map((o, i) => ({ ...o, tag: `proxy-${i}` }));
  outboundsOut.push({ protocol: 'freedom', tag: 'direct' });
  outboundsOut.push({ protocol: 'blackhole', tag: 'block' });

  // 端口 → 节点下标；越界/重复的一律退回 0 号节点（不让某个环境悄悄出不去网）
  const bound = new Map();
  for (const s of Array.isArray(slots) ? slots : []) {
    const port = Number(s && s.port);
    const idx = Number(s && s.nodeIndex);
    if (!list.includes(port) || !Number.isInteger(idx) || idx < 0 || idx >= outs.length) continue;
    bound.set(port, idx);
  }

  const rules = [{ type: 'field', ip: PRIVATE_CIDRS, outboundTag: 'direct' }];
  // 没绑定节点的端口（台账里没有它）—— 必须单独记下来
  // 2026-11-28 事故：FoxProfile 里 YT01 写了 socks5://127.0.0.1:1104，但台账只有 15 条、没它，
  // 于是这里静默退回 0 号节点 → 跟 INS08（显式拿了 0 号）共用同一个出口 IP。
  // 现在 unassigned 一路带到界面，少分配一个环境能被看见，不再靠健康体检撞出来。
  const unassigned = [];
  for (const port of list) {
    if (bound.has(port)) {
      rules.push({ type: 'field', inboundTag: [`socks-${port}`], outboundTag: `proxy-${bound.get(port)}` });
    } else {
      unassigned.push(port);
      rules.push({ type: 'field', inboundTag: [`socks-${port}`], outboundTag: 'proxy-0' });
    }
  }
  // 兜底：任何没被上面命中的流量走 0 号节点（正常不会走到）
  rules.push({ type: 'field', network: 'tcp,udp', outboundTag: 'proxy-0' });

  return {
    unassigned,
    log: { loglevel: logLevel },
    inbounds,
    outbounds: outboundsOut,
    routing: { domainStrategy: 'AsIs', rules },
  };
}

/**
 * 台账覆盖检查：FoxProfile 里有环境在用、但台账没有的本地 socks 端口。
 *
 * 这是「15 个号共用出口」那类事故的直接判据 —— 台账里一个 nodeIndex 只给一个环境，
 * 但**台账之外**的环境（从没参与过分配）会走 xray 的 0 号兜底，跟别人撞车。
 * 纯函数，单测 tests/unit/proxy-xray-config.test.js。
 *
 * @param {Array<{name:string, proxy?:string}>} profiles FoxProfile 档案
 * @param {Array<{env:string, port:number}>} slots       台账
 * @returns {{orphans: Array<{env:string, port:number}>, covered: number, total: number}}
 */
export function findOrphanEnvs(profiles = [], slots = []) {
  const boundPorts = new Map();
  for (const s of Array.isArray(slots) ? slots : []) {
    const p = Number(s && s.port);
    if (p) boundPorts.set(p, String((s && s.env) || ''));
  }
  const rows = (Array.isArray(profiles) ? profiles : [])
    .map((p) => ({ env: String((p && p.name) || ''), port: localRelayPort(p && p.proxy) }))
    .filter((r) => r.env && r.port);
  const orphans = rows.filter((r) => !boundPorts.has(r.port));
  return { orphans, covered: rows.length - orphans.length, total: rows.length };
}

export default { buildXrayConfig, buildMultiXrayConfig, findOrphanEnvs, DEFAULT_PORTS, PRIVATE_CIDRS };
