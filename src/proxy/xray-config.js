/**
 * 生成 xray 配置：一个节点 + 一批本地 socks 入口（一个环境一条端口）。
 *
 * 为什么是「一批入口」而不是「一个入口大家共用」（2026-10-28）：
 *   现有架构就是一条环境一条端口（当时是 1080–1109 共 30 条，2026-11-30 已扩到 128 条，见
 *   下面 ENGINE_PORT_* 常量），共用会让一个号的掉线/风控波及所有号，
 *   而且浏览器内核的每个环境要填自己的代理地址。端口固定开满的好处：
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

/**
 * 本地 socks 端口池大小（2026-11-30 用户口径：「账号上限可能几十个，可能 99+」）。
 *
 * 原来是 30 条（1080–1109），2026-11-30 扩到 128 条（1080–1207）。
 * ⚠️ 端口只是「浏览器进内核的入口」，**真正限环境数的是 SK5 条数**：
 *    一条环境必须一条 SK5（见 assign.js 的 nodeCount 校验），端口再多也不能共用出口。
 *    所以本机最多能开多少环境 = proxy-nodes.json 里有多少条可用的 SK5。
 */
export const ENGINE_PORT_COUNT = 128;
export const ENGINE_PORT_BASE = 1080;
export const ENGINE_PORT_MIN = ENGINE_PORT_BASE;
export const ENGINE_PORT_MAX = ENGINE_PORT_BASE + ENGINE_PORT_COUNT - 1;
export const DEFAULT_PORTS = Array.from({ length: ENGINE_PORT_COUNT }, (_, i) => ENGINE_PORT_BASE + i);

/**
 * @param {object} opts
 * @param {object} opts.outbound   parseProxyUri() 出来的 outbound
 * @param {number[]} [opts.ports]  要开的本地 socks 端口（默认 1080–1207，共 128 条）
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
 * @param {number[]} [opts.ports]        本地 socks 端口（默认 1080–1207，共 128 条）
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

  // 端口 → 节点下标；越界/非法的一律退回 0 号节点（不让某个环境悄悄出不去网）
  const bound = new Map();
  // 台账里提到了这个端口、但 nodeIndex 非法（越界/负数/非整数）—— 配置写错了，
  // 和「台账压根没这个端口」是两回事，处理方式不同（见下面循环里的注释）
  const declaredInvalid = new Set();
  for (const s of Array.isArray(slots) ? slots : []) {
    const port = Number(s && s.port);
    const idx = Number(s && s.nodeIndex);
    if (!list.includes(port)) continue;
    if (!Number.isInteger(idx) || idx < 0 || idx >= outs.length) {
      declaredInvalid.add(port);
      continue;
    }
    bound.set(port, idx);
  }

  const rules = [{ type: 'field', ip: PRIVATE_CIDRS, outboundTag: 'direct' }];
  // 没绑定节点的端口 —— 必须单独记下来
  // 2026-11-28 事故：浏览器内核里 YT01 写了 socks5://127.0.0.1:1104，但台账只有 15 条、没它，
  // 于是这里静默退回 0 号节点 → 跟 INS08（显式拿了 0 号）共用同一个出口 IP。
  // 现在 unassigned 一路带到界面，少分配一个环境能被看见，不再靠健康体检撞出来。
  const unassigned = [];
  for (const port of list) {
    if (bound.has(port)) {
      rules.push({ type: 'field', inboundTag: [`socks-${port}`], outboundTag: `proxy-${bound.get(port)}` });
    } else {
      unassigned.push(port);
      // 2026-12-02 审查 P0-A6：两种「没绑上」要分开处理
      //   ① 台账里写了这个端口、但 nodeIndex 配错（越界/负数）→ 仍退回 0 号。
      //      这是配置手误，退回 0 号至少还能出网，界面也会把它列进 unassigned。
      //   ② 台账里**根本没有**这个端口 → 改成 block（黑洞），直接连不通。
      //      原来这里也是 proxy-0，等于 128 个端口里没分配的那 106 个全部指向
      //      0 号节点的同一个出口 IP；谁不小心用了空端口就跟别人撞车，且撞了看不出来。
      //      改成 block 后是**坏得明显**：一眼查出是台账漏登记，而不是悄悄共用 IP。
      rules.push({
        type: 'field',
        inboundTag: [`socks-${port}`],
        outboundTag: declaredInvalid.has(port) ? 'proxy-0' : 'block',
      });
    }
  }
  // 兜底：任何没被上面命中的流量走 0 号节点（正常不会走到 —— inbound 已覆盖全量 list）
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
 * 台账覆盖检查：浏览器内核里有环境在用、但台账没有的本地 socks 端口。
 *
 * 这是「15 个号共用出口」那类事故的直接判据 —— 台账里一个 nodeIndex 只给一个环境，
 * 但**台账之外**的环境（从没参与过分配）会走 xray 的 0 号兜底，跟别人撞车。
 * 纯函数，单测 tests/unit/proxy-xray-config.test.js。
 *
 * @param {Array<{name:string, proxy?:string}>} profiles 浏览器内核档案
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
