/**
 * SK5 分配编排（纯函数）：把「选中的环境」和「识别到的 SK5 清单」一一对上。
 *
 * 口径（2026-11-20 用户要求）：
 *   粘进 N 条 SK5 → 勾 N 个环境 → 确认 → 自动分配，一条环境一条出口，谁都不许共用。
 *
 * 端口怎么定：
 *   优先沿用环境**现在**用的本地 socks 端口（浏览器内核里已经指向它，改了反而要动两处）；
 *   没有/冲突（两个环境抢同一个端口）就拿一批里最小的空端口补上。
 *
 * 纯函数，单测 tests/unit/proxy-assign.test.js。
 */
import { localRelayPort } from '../collector/proxy-ports.js';
// 端口池必须和 xray-config.js 用同一份（2026-11-30 起 128 条 / 1080–1207）。
// 2026-12-02 审查 P2-16：原来是这里再硬写一次 `Array.from({length:128})`，
// 改一处忘另一处就会出现「台账算出一个内核里不存在的端口」，表现为该环境永远没网
// （2026-11-28 YT01 共用出口那类事故的同款土壤）。改成直接 import 那一份。
import { DEFAULT_PORTS } from './xray-config.js';

/**
 * @param {object} o
 * @param {string[]} o.envs                 用户勾选的环境，顺序 = 分到第几条节点
 * @param {Array<{name:string, proxy?:string}>} o.profiles 浏览器内核的档案（提供现用代理）
 * @param {number} o.nodeCount              清单里有几条 SK5
 * @param {number[]} [o.ports]              可用的本地端口池
 * @param {Array<{env:string, port:number}>} [o.keep] 其它环境已占用的端口（不参与本次分配）
 * @param {number[]} [o.usedNodeIndexes]    已经被其它环境占用的 SK5 序号（本次分配不许再给，避免复用）
 * @param {Array<{env:string, nodeIndex:number}>} [o.currentSlots] 本次勾选环境里「已经绑过节点」的（重排时保持原节点，不换 IP）
 * @param {number[]} [o.excludeNodeIndexes] 本轮**一个都不许挑**的节点（2026-12-12「换一条闲置 SK5」：
 *        勾选环境的老节点虽然退回闲置池，但不能再被挑中 —— 否则线性扫又会扫回同一条死节点，
 *        界面上点了没反应，老板看到的就是「换 SK5 失败」）
 */
export function planAssignments({ envs = [], profiles = [], nodeCount = 0, ports = DEFAULT_PORTS, keep = [], usedNodeIndexes = [], currentSlots = [], excludeNodeIndexes = [] } = {}) {
  const list = [...new Set((Array.isArray(envs) ? envs : []).map((e) => String(e || '').trim()).filter(Boolean))];
  if (!list.length) return { ok: false, message: '没有选中任何环境', slots: [] };
  if (!nodeCount) return { ok: false, message: '还没粘 SK5 清单（一条都没有）', slots: [] };

  // 被别的环境占用的节点序号：本批环境一个都不许拿（否则一条 SK5 出两个环境 = 复用）
  const usedIndexes = new Set((Array.isArray(usedNodeIndexes) ? usedNodeIndexes : []).map(Number).filter((n) => Number.isInteger(n) && n >= 0));
  // 本批环境里已经绑定的旧节点（重排时优先保留，避免账号 IP 无故变动）
  const prevByEnv = new Map(
    (Array.isArray(currentSlots) ? currentSlots : [])
      .filter((s) => s && s.env)
      .map((s) => [String(s.env).toUpperCase(), Number(s.nodeIndex)]),
  );
  // 旧台账占着的节点号：**别人正在用的节点不能被新人抢走**。
  // 2026-11-28 事故：勾全部环境重新分配时 keep 为空 → usedNodeIndexes 也是空，
  // pickNode 从 0 号开始线性扫，YT01 要是在 INS08 前面处理就会把 0 号抢走，
  // INS08 反而被挤去别的节点 —— 用户只想给 YT01 补一条，结果两个号都换了 IP。
  const reservedOld = new Set([...prevByEnv.values()].filter((n) => Number.isInteger(n) && n >= 0));
  // 本轮禁挑的节点（「换一条闲置 SK5」时传进来；不计入 usedIndexes，免得把可用数算少）
  const excluded = new Set(
    (Array.isArray(excludeNodeIndexes) ? excludeNodeIndexes : [])
      .map(Number)
      .filter((n) => Number.isInteger(n) && n >= 0 && n < nodeCount),
  );
  const freeCount = Math.max(0, nodeCount - usedIndexes.size);
  if (list.length > nodeCount) {
    return {
      ok: false,
      message: `SK5 只有 ${nodeCount} 条，选中了 ${list.length} 个环境：一条环境必须一条节点，请少选几个或再补几条`,
      slots: [],
    };
  }
  if (list.length > freeCount) {
    return {
      ok: false,
      message: `闲置 SK5 只有 ${freeCount} 条（其余 ${usedIndexes.size} 条已被别的环境占用），选中了 ${list.length} 个环境，不够分 —— 请少选几个或先补清单`,
      slots: [],
    };
  }

  const pool = (Array.isArray(ports) && ports.length ? ports : DEFAULT_PORTS).map(Number).filter(Boolean);
  const profileByEnv = new Map(
    (Array.isArray(profiles) ? profiles : []).map((p) => [String(p?.name || '').toUpperCase(), p]),
  );

  const taken = new Set();
  for (const k of Array.isArray(keep) ? keep : []) {
    if (k && k.env && !list.includes(k.env) && Number(k.port)) taken.add(Number(k.port));
  }

  const slots = [];
  const free = () => pool.find((p) => !taken.has(p));
  // 本批已拿走的节点（先前的环境占了，后面的不许再用）
  const usedThisRound = new Set();
  const pickNode = (env) => {
    const prev = prevByEnv.get(env.toUpperCase());
    if (prev != null && prev >= 0 && prev < nodeCount && !usedIndexes.has(prev) && !usedThisRound.has(prev)) {
      usedThisRound.add(prev);
      return prev;
    }
    for (let i = 0; i < nodeCount; i += 1) {
      if (usedIndexes.has(i) || usedThisRound.has(i)) continue;
      // 「换一条闲置 SK5」点名不要的那几条（自己刚退回来的死节点），再空也不挑
      if (excluded.has(i)) continue;
      // 旧台账里别的环境正在用的节点，不给新人抢（同一个人自己的旧节点已在上面处理）
      if (reservedOld.has(i) && prev !== i) continue;
      usedThisRound.add(i);
      return i;
    }
    return -1;
  };

  for (let i = 0; i < list.length; i += 1) {
    const env = list[i];
    const prof = profileByEnv.get(env.toUpperCase()) || null;
    const cur = prof ? localRelayPort(prof.proxy) : null;
    let port = 0;
    let reused = false;
    if (cur && !taken.has(cur) && pool.includes(cur)) {
      port = cur;
      reused = true;
    } else {
      port = free();
    }
    if (!port) {
      return { ok: false, message: `本地端口池用满了（${pool[0]}–${pool[pool.length - 1]}），先删掉不用的环境`, slots };
    }
    taken.add(port);
    const nodeIndex = pickNode(env);
    if (nodeIndex < 0) {
      return { ok: false, message: `闲置 SK5 不够（只有 ${freeCount} 条，本批选了 ${list.length} 个环境）`, slots };
    }
    slots.push({ env, port, nodeIndex, reused });
  }
  return { ok: true, slots, message: '' };
}

/** 环境 → 现在的出口摘要（界面表格一行一个） */
export function describeEnvProxy(profile) {
  const p = profile || {};
  const port = localRelayPort(p.proxy);
  if (port) return `本地 ${port}`;
  return String(p.proxy || '').trim() || '没配代理';
}

export default { planAssignments, describeEnvProxy };
