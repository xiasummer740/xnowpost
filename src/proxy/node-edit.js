/**
 * SK5 清单的单条编辑 / 单条删除（2026-11-21）。
 *
 * 用户口径：「粘一批进去」的清单现在只能追加，改不了错的一条、也删不掉一条。
 * 这里补上两个动作，规则是设计决策，别自行放宽：
 *
 *   编辑：只改 host / port / user / pass，**index 保持不动** ——
 *         台账（data/proxy-assign.json）靠 index 定位节点，一动就是所有环境集体指错出口。
 *         已被环境占用也允许改：内核重建后，那个环境下次开浏览器才走新出口。
 *
 *   删除：被台账占用的条目**拒绝删除**（绝不静默删掉正在用的出口）；
 *         未被占用时删除，后面所有 index 前移 1，台账 nodeIndex 同步前移 1。
 *         清单与台账属于同一笔事务：要么一起写成功，要么都不动。
 *
 * 纯函数（updateNode / removeNode）供单测；apply* 两个函数才碰磁盘，
 * dataDir 由调用方传进来（Electron 主进程传 DATA_DIR，单测传临时目录）。
 */
import { readNodes, saveNodes, readAssign, saveAssign } from './engine.js';
import { normalizeExpiry } from './expiry.js';

/**
 * 校验一条手工输入（编辑弹窗几个框）。
 * 端口规则：1–65535 的纯整数（`1.5` / `1e3` / `0x10` 一律不认，避免 Number() 猜出怪值）。
 * 账号留空 = 免认证（密码一并清掉）；密码框不传（undefined）或留空 = 沿用原密码。
 * 到期日：不传（undefined）= 不改；空串 = 清空；其它必须能认成日期。
 *
 * @returns {{ok:boolean, node?:{host:string,port:number,user:string,pass:string,expiresAt:string},
 *            hasPass?:boolean, hasExpiry?:boolean, message:string}}
 */
export function parseNodeInput(input = {}) {
  const host = String(input?.host ?? '').trim();
  if (!host) return { ok: false, message: '地址不能为空' };
  if (host.includes('://')) return { ok: false, message: '地址只填主机或 IP，不要带 socks5:// 前缀' };
  if (/[\s@/\\]/.test(host)) return { ok: false, message: '地址里不能有空格、@ 或斜杠' };

  const portText = String(input?.port ?? '').trim();
  if (!/^\d{1,5}$/.test(portText)) {
    return { ok: false, message: `端口必须是 1–65535 的整数（收到「${portText}」）` };
  }
  const port = Number(portText);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, message: `端口必须在 1–65535 之间（收到 ${portText}）` };
  }

  const user = String(input?.user ?? '').trim();
  const hasPass = input?.pass !== undefined && input?.pass !== null;
  const pass = hasPass ? String(input.pass) : '';

  // 到期日：只有调用方明确传了这个键才动它，否则沿用盘上原值（编辑地址不该顺手清掉到期日）
  const hasExpiry = input?.expiresAt !== undefined && input?.expiresAt !== null;
  let expiresAt = '';
  if (hasExpiry) {
    const raw = String(input.expiresAt).trim();
    if (raw) {
      expiresAt = normalizeExpiry(raw);
      if (!expiresAt) return { ok: false, message: `到期日看不懂（收到「${raw}」），要 2026-12-10 这种写法` };
    }
  }

  return { ok: true, node: { host, port, user, pass, expiresAt }, hasPass, hasExpiry, message: '' };
}

/** 节点原文一行（落盘带着，方便回显/排错；不是再解析的来源） */
function rawLine({ host, port, user, pass }) {
  return user ? `${host}:${port}:${user}:${pass}` : `${host}:${port}`;
}

/**
 * 编辑一条：index 不变、其它节点 index 不变、台账不碰。
 *
 * @param {Array} nodes 已落盘的节点（带 index）
 * @param {number} index 要改哪一条（0 起）
 * @param {{host:string,port:number|string,user?:string,pass?:string}} patch
 * @returns {{ok:boolean, nodes?:Array, node?:object, passKept?:boolean, message:string}}
 */
export function updateNode(nodes, index, patch = {}) {
  const list = Array.isArray(nodes) ? nodes : [];
  const idx = Number(index);
  if (!Number.isInteger(idx) || idx < 0 || idx >= list.length) {
    return { ok: false, message: `第 ${Number.isInteger(idx) ? idx + 1 : '?'} 条不存在，刷新一下再试` };
  }
  const v = parseNodeInput(patch);
  if (!v.ok) return { ok: false, message: v.message };

  const old = list[idx] || {};
  const user = v.node.user;
  // 账号留空 = 免认证，密码不能留着；账号在、密码框留空 = 沿用原密码
  const pass = user ? (v.hasPass && v.node.pass !== '' ? v.node.pass : String(old.pass || '')) : '';
  const passKept = !!user && !(v.hasPass && v.node.pass !== '');

  const next = list.map((n, i) => {
    const cur = n || {};
    return {
      ...cur,
      index: i, // 位置没动，index 自然不变；这句是为了把越界的旧 index 纠正回来
      protocol: cur.protocol || 'socks5',
      host: i === idx ? v.node.host : cur.host,
      port: i === idx ? v.node.port : Number(cur.port),
      user: i === idx ? user : cur.user || '',
      pass: i === idx ? pass : cur.pass || '',
      raw: i === idx ? rawLine({ host: v.node.host, port: v.node.port, user, pass }) : cur.raw || '',
      // 到期日：没传就沿用原值（改地址不该顺手把到期日清掉），传空串才是"清空"
      expiresAt: i === idx && v.hasExpiry ? v.node.expiresAt : normalizeExpiry(cur.expiresAt),
    };
  });
  return { ok: true, nodes: next, node: next[idx], passKept, message: '' };
}

/**
 * 删除一条：被台账占用就拒绝；否则删除并把后面的 index 与台账 nodeIndex 一起前移。
 *
 * @param {Array} nodes 已落盘的节点（带 index）
 * @param {Array<{env:string,port:number,nodeIndex:number}>} slots 台账
 * @param {number} index 要删哪一条（0 起）
 * @returns {{ok:boolean, code?:string, envs?:string[], removed?:object, nodes?:Array, slots?:Array,
 *            shifted?:number, message:string}}
 */
export function removeNode(nodes, slots, index) {
  const list = Array.isArray(nodes) ? nodes : [];
  const assign = Array.isArray(slots) ? slots : [];
  const idx = Number(index);
  if (!Number.isInteger(idx) || idx < 0 || idx >= list.length) {
    return { ok: false, code: 'missing', message: `第 ${Number.isInteger(idx) ? idx + 1 : '?'} 条不存在，刷新一下再试` };
  }

  const used = assign.filter((s) => s && Number(s.nodeIndex) === idx);
  if (used.length) {
    const envs = used.map((s) => String(s.env));
    return {
      ok: false,
      code: 'in-use',
      envs,
      message: `第 ${idx + 1} 条已被 ${envs.join('、')} 使用，先到「分到环境」里解绑再删`,
    };
  }

  const removed = list[idx];
  const nextNodes = list.filter((_, i) => i !== idx).map((n, i) => ({ ...(n || {}), index: i }));
  let shifted = 0;
  const nextSlots = assign.map((s) => {
    const ni = Number(s.nodeIndex);
    if (ni <= idx) return { ...s, nodeIndex: ni };
    shifted += 1;
    return { ...s, nodeIndex: ni - 1 };
  });

  return { ok: true, nodes: nextNodes, slots: nextSlots, removed, shifted, message: '' };
}

/** 读回校验：清单条数/地址 + 台账条数/nodeIndex 序号都对上才算写成功 */
function verifyOnDisk(dataDir, nodes, slots) {
  const afterNodes = readNodes(dataDir).nodes;
  const afterSlots = readAssign(dataDir).slots;
  if (afterNodes.length !== nodes.length) return `清单条数不对（期望 ${nodes.length}，实际 ${afterNodes.length}）`;
  if (afterSlots.length !== slots.length) return `台账条数不对（期望 ${slots.length}，实际 ${afterSlots.length}）`;
  for (let i = 0; i < nodes.length; i += 1) {
    const a = afterNodes[i];
    const b = nodes[i];
    if (!a || a.host !== b.host || Number(a.port) !== Number(b.port) || String(a.user || '') !== String(b.user || '')) {
      return `清单第 ${i + 1} 条写回后不一致`;
    }
    // 到期日是白名单字段，漏写就是"设了没保存"——必须读回比对
    if (String(a.expiresAt || '') !== String(b.expiresAt || '')) {
      return `清单第 ${i + 1} 条的到期日写回后不一致（期望 ${b.expiresAt || '空'}，实际 ${a.expiresAt || '空'}）`;
    }
  }
  for (let i = 0; i < slots.length; i += 1) {
    const a = afterSlots[i];
    const b = slots[i];
    if (!a || String(a.env) !== String(b.env) || Number(a.nodeIndex) !== Number(b.nodeIndex)) {
      return `台账第 ${i + 1} 条写回后不一致`;
    }
  }
  return '';
}

/**
 * 编辑一条并写盘（台账原样保留，只供调用方重建内核）。
 * 落盘前 saveNodes 自己会先备份一份旧清单（engine.backupBeforeOverwrite）。
 *
 * @returns {{ok:boolean, nodes?:Array, slots?:Array, node?:object, passKept?:boolean, message:string}}
 */
export function applyUpdateNode({ dataDir, index, patch } = {}) {
  const saved = readNodes(dataDir);
  const r = updateNode(saved.nodes, index, patch);
  if (!r.ok) return r;

  const slots = readAssign(dataDir).slots;
  try {
    saveNodes(dataDir, { nodes: r.nodes, raw: saved.raw });
    const bad = verifyOnDisk(dataDir, r.nodes, slots);
    if (bad) throw new Error(bad);
  } catch (e) {
    try {
      saveNodes(dataDir, { nodes: saved.nodes, raw: saved.raw });
    } catch (_) {
      /* 回滚也失败：把原始错误返回，调用方不许说成功 */
    }
    return { ok: false, message: `保存失败，清单已回滚：${e?.message || e}` };
  }
  return { ok: true, nodes: r.nodes, slots, node: r.node, passKept: r.passKept, message: '' };
}

/**
 * 删除一条并写盘：清单与台账同一笔事务（先算好两份新数据，再一起写；失败就都回滚）。
 * 被占用时**一个字节都不写** —— 单测里钉着这一条。
 *
 * @returns {{ok:boolean, code?:string, envs?:string[], nodes?:Array, slots?:Array,
 *            removed?:object, shifted?:number, message:string}}
 */
export function applyDeleteNode({ dataDir, index } = {}) {
  const saved = readNodes(dataDir);
  const assign = readAssign(dataDir);
  const r = removeNode(saved.nodes, assign.slots, index);
  if (!r.ok) return r; // 占用/不存在：直接返回，磁盘不动

  const before = { nodes: saved.nodes, raw: saved.raw, slots: assign.slots };
  try {
    saveNodes(dataDir, { nodes: r.nodes, raw: saved.raw });
    saveAssign(dataDir, { slots: r.slots });
    const bad = verifyOnDisk(dataDir, r.nodes, r.slots);
    if (bad) throw new Error(bad);
  } catch (e) {
    try {
      saveNodes(dataDir, { nodes: before.nodes, raw: before.raw });
      saveAssign(dataDir, { slots: before.slots });
    } catch (_) {
      /* 回滚也失败：保留原始错误，绝不返回成功 */
    }
    return { ok: false, message: `删除失败，清单与台账已回滚：${e?.message || e}` };
  }
  return { ok: true, nodes: r.nodes, slots: r.slots, removed: r.removed, shifted: r.shifted, message: '' };
}

/**
 * 批量设置到期日（2026-11-28 用户口径）：
 *   「比方说其中 10 几个 SK5 是一起买的，到期时间可以是多选设置的」
 *
 * 规则：
 *   - 只改 expiresAt，host/port/账号密码一个字不碰；
 *   - index 全都不动（台账靠它定位）；
 *   - **不重建内核** —— 到期日是纯元数据，不进 xray 配置。
 *     逐条走 updateNode 会重启 15 次内核，那才是真正的时间与风险成本。
 *   - 越界的 index 跳过并在 message 里说清楚，不静默吞掉。
 *
 * @param {Array} nodes 已落盘的节点
 * @param {number[]} indexes 要改哪几条（0 起）
 * @param {string} expiresAt `YYYY-MM-DD` 或空串（清空）
 * @returns {{ok:boolean, nodes?:Array, changed?:number, skipped?:number, expiresAt?:string, message:string}}
 */
export function setExpiry(nodes, indexes, expiresAt) {
  const list = Array.isArray(nodes) ? nodes : [];
  const raw = String(expiresAt ?? '').trim();
  let iso = '';
  if (raw) {
    iso = normalizeExpiry(raw);
    if (!iso) return { ok: false, message: `到期日看不懂（收到「${raw}」），要 2026-12-10 这种写法` };
  }
  if (!list.length) return { ok: false, message: '清单是空的，没有可改的节点' };

  const wanted = new Set(
    (Array.isArray(indexes) ? indexes : [])
      .map((i) => Number(i))
      .filter((i) => Number.isInteger(i) && i >= 0 && i < list.length),
  );
  if (!wanted.size) return { ok: false, message: '没有选中任何一条' };

  let changed = 0;
  const next = list.map((n, i) => {
    if (!wanted.has(i)) return { ...(n || {}), index: i };
    changed += 1;
    return { ...(n || {}), index: i, expiresAt: iso };
  });
  const skipped = (Array.isArray(indexes) ? indexes.length : 0) - changed;
  return {
    ok: true,
    nodes: next,
    changed,
    skipped: Math.max(0, skipped),
    expiresAt: iso,
    message: '',
  };
}

/**
 * 批量设置到期日并写盘（不碰内核）。
 * 写盘后读回逐条比对；不一致就整份回滚 —— 不能出现"一半改了一半没改"。
 *
 * @returns {{ok:boolean, changed?:number, skipped?:number, expiresAt?:string, nodes?:Array, message:string}}
 */
export function applySetExpiry({ dataDir, indexes, expiresAt } = {}) {
  const saved = readNodes(dataDir);
  const r = setExpiry(saved.nodes, indexes, expiresAt);
  if (!r.ok) return r;

  try {
    saveNodes(dataDir, { nodes: r.nodes, raw: saved.raw });
    const after = readNodes(dataDir).nodes;
    for (const i of indexes.map(Number)) {
      if (!Number.isInteger(i) || i < 0 || i >= r.nodes.length) continue;
      if (String(after[i]?.expiresAt || '') !== String(r.expiresAt || '')) {
        throw new Error(`第 ${i + 1} 条到期日写回后不一致`);
      }
    }
  } catch (e) {
    try {
      saveNodes(dataDir, { nodes: saved.nodes, raw: saved.raw });
    } catch (_) {
      /* 回滚也失败：保留原始错误 */
    }
    return { ok: false, message: `保存失败，清单已回滚：${e?.message || e}` };
  }
  return { ok: true, changed: r.changed, skipped: r.skipped, expiresAt: r.expiresAt, nodes: r.nodes, message: '' };
}

/**
 * 批量删掉一批节点，并把它占着的环境一并解绑（2026-12-12 老板口径：
 *   「加个按钮，可以一键删除不通的 SK5，并且一键解绑环境，不留痕迹」）。
 *
 * 与逐条 removeNode 的区别（这也是不能直接循环调它的原因）：
 *   - 逐条删的话，每删一条后面整批 index 前移，第二遍的 index 就全错位；
 *   - 逐条删会撞上"被环境占用不许删"，而这里老板要的就是**连占用一起解绑**；
 *   - 一次算好新清单 + 新台账，一笔事务写盘；重建内核也只重启一次（54 条删 22 条重启 22 次 = 分钟级）。
 *
 * 台账处理：被删节点占着的 slot **整条移除**（环境回到没代理的直连状态），
 * 其余 slot 的 nodeIndex 按"删完后还剩哪些"重新映射，绝不指错出口。
 *
 * @param {Array} nodes 已落盘节点
 * @param {Array<{env:string,port:number,nodeIndex:number}>} slots 台账
 * @param {number[]} indexes 要删的下标（0 起）
 * @returns {{ok:boolean, code?:string, nodes?:Array, slots?:Array, removed?:number,
 *            unbound?:string[], kept?:number, message:string}}
 */
export function purgeNodes(nodes, slots, indexes) {
  const list = Array.isArray(nodes) ? nodes : [];
  const assign = Array.isArray(slots) ? slots : [];
  if (!list.length) return { ok: false, code: 'empty', message: '清单是空的，没得删' };

  const drop = new Set(
    (Array.isArray(indexes) ? indexes : [])
      // null / undefined / 空串先剔掉：Number(null) === 0，不剔就会把第 1 条当成"要删"
      .filter((v) => v !== null && v !== undefined && v !== '' && v !== false)
      .map((i) => Number(i))
      .filter((i) => Number.isInteger(i) && i >= 0 && i < list.length),
  );
  if (!drop.size) return { ok: false, code: 'nothing', message: '这次没有要删的条目' };
  // 全删也允许：老板点的是"删掉不通的 N 条"，N 恰好等于总数就是清空，
  // 界面上弹窗已经把"清单会空"说清楚了。这里只负责算对，不替他揣测。 

  const unbound = [];
  const keptSlots = [];
  for (const s of assign) {
    if (!s) continue;
    if (drop.has(Number(s.nodeIndex))) unbound.push(String(s.env));
    else keptSlots.push(s);
  }

  // 旧下标 → 新下标（删掉的不在表里，指向它们的 slot 已在上面摘掉）
  const remap = new Map();
  const nextNodes = [];
  for (let i = 0; i < list.length; i += 1) {
    if (drop.has(i)) continue;
    remap.set(i, nextNodes.length);
    nextNodes.push({ ...(list[i] || {}), index: nextNodes.length });
  }
  const nextSlots = keptSlots.map((s) => {
    const ni = Number(s.nodeIndex);
    return remap.has(ni) ? { ...s, nodeIndex: remap.get(ni) } : { ...s };
  });

  return {
    ok: true,
    nodes: nextNodes,
    slots: nextSlots,
    removed: drop.size,
    unbound,
    kept: nextNodes.length,
    message: '',
  };
}

/**
 * 批量删除并写盘：清单与台账同一笔事务，写后读回校验，不一致整份回滚。
 * 不重建内核（调用方拿到 nodes/slots 自己去 restartEngine，列表为空时去 stopEngine）。
 *
 * @returns {{ok:boolean, code?:string, nodes?:Array, slots?:Array, removed?:number,
 *            unbound?:string[], kept?:number, message:string}}
 */
export function applyPurgeNodes({ dataDir, indexes } = {}) {
  const saved = readNodes(dataDir);
  const assign = readAssign(dataDir);
  const r = purgeNodes(saved.nodes, assign.slots, indexes);
  if (!r.ok) return r;

  const before = { nodes: saved.nodes, raw: saved.raw, slots: assign.slots };
  try {
    saveNodes(dataDir, { nodes: r.nodes, raw: saved.raw });
    saveAssign(dataDir, { slots: r.slots });
    const bad = verifyOnDisk(dataDir, r.nodes, r.slots);
    if (bad) throw new Error(bad);
  } catch (e) {
    try {
      saveNodes(dataDir, { nodes: before.nodes, raw: before.raw });
      saveAssign(dataDir, { slots: before.slots });
    } catch (_) {
      /* 回滚也失败：保留原始错误，绝不返回成功 */
    }
    return { ok: false, message: `删除失败，清单与台账已回滚：${e?.message || e}` };
  }
  return { ok: true, nodes: r.nodes, slots: r.slots, removed: r.removed, unbound: r.unbound, kept: r.kept, message: '' };
}

export default {
  parseNodeInput,
  updateNode,
  removeNode,
  applyUpdateNode,
  applyDeleteNode,
  setExpiry,
  applySetExpiry,
  purgeNodes,
  applyPurgeNodes,
};
