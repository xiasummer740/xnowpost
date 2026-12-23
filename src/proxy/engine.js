/**
 * 内置代理内核（xray-core）的生命周期管理。
 *
 * 2026-10-28 用户口径：
 *   「最终这个软件要给到其它用户使用，用户都是小白……用户只有一个 vless:// 节点，该怎么使用呢」
 * → 安装包内置 xray.exe，用户只需粘节点；端口由本模块统一开好（1080–1109 各一条 socks），
 *   每个环境指向自己的那条，全自动。
 *
 * 取代的旧链路（只保留给命令行脚本兜底）：proxy_relay.py + SSH 隧道 + 软路由。
 * 这一层不依赖 Electron，dataDir / bin 路径全部由调用方传进来（方便单测）。
 */
import fs from 'fs-extra';
import net from 'net';
import path from 'path';
import tls from 'tls';
import { spawn, spawnSync } from 'child_process';
import { buildXrayConfig, buildMultiXrayConfig, findOrphanEnvs, DEFAULT_PORTS } from './xray-config.js';
import { parseProxyUri, describeNode } from './node.js';
import { nodeOutbound, describeSocks, publicNode } from './socks-list.js';
// 凭据文件透明加密（2026-12-01）：读自动兼容明文/密文，写只在开了开关时加密。
// 单点改这里 = SK5 清单的全部调用方（主进程/采集子进程）自动生效。
import { readSecureJson, writeSecureJson, encryptionEnabled } from '../secure-store.js';
// 到期日：落盘前统一成 YYYY-MM-DD 或空串（界面按本地日历日算剩余天数）
import { normalizeExpiry } from './expiry.js';
import { writeJsonAtomicSync } from '../fs-atomic.js';

let child = null;
let currentPorts = [];
// 2026-12-02 审查 P2-14：内核日志流必须留一个模块级句柄。
// 原来 createWriteStream 只赋给 startEngine 里的局部变量，重启 N 次就有 N 个流没关，
// 旧内核的 stdout 监听也还挂着 → 文件句柄泄漏；更麻烦的是轮转时 fs.moveSync 会因为
// 旧流还开着文件而在 Windows 上失败（占用中）。
let currentLogStream = null;

export const ENGINE_PORTS = DEFAULT_PORTS;

export const nodeFile = (dataDir) => path.join(dataDir, 'data', 'proxy-node.json');
/** SK5 清单（多条）：一次粘一批节点，一个环境分一条 */
export const nodesFile = (dataDir) => path.join(dataDir, 'data', 'proxy-nodes.json');
/** 分配台账：哪个环境用哪条端口、走第几条节点 */
export const assignFile = (dataDir) => path.join(dataDir, 'data', 'proxy-assign.json');
export const configFile = (dataDir) => path.join(dataDir, 'data', 'xray', 'config.json');
export const pidFile = (dataDir) => path.join(dataDir, 'data', 'xray', 'xray.pid');
export const logFile = (dataDir) => path.join(dataDir, 'logs', 'xray.log');

/**
 * 找 xray 可执行文件。优先安装包自带的（resources/bin/xray.exe），
 * 再退回本机常见位置 / PATH —— 开发机和打包环境都能跑起来。
 */
export function resolveXrayBin({ resourcesPath = '', devRoot = '' } = {}) {
  const cands = [];
  if (resourcesPath) {
    cands.push(path.join(resourcesPath, 'app.asar.unpacked', 'bin', 'xray.exe'));
    cands.push(path.join(resourcesPath, 'bin', 'xray.exe'));
  }
  if (devRoot) cands.push(path.join(devRoot, 'resources', 'bin', 'xray.exe'));
  if (process.env.XNOWPOST_XRAY) cands.push(process.env.XNOWPOST_XRAY);
  if (process.env.LOCALAPPDATA) cands.push(path.join(process.env.LOCALAPPDATA, 'xnowpost', 'bin', 'xray.exe'));
  cands.push('E:\\software\\xray\\xray.exe');
  for (const c of cands) {
    try {
      if (c && fs.existsSync(c)) return c;
    } catch (_) {
      /* 继续找 */
    }
  }
  return '';
}

/**
 * 给「独立脚本 / CLI」用的内核定位（2026-12-07 复审第 6 条）。
 *
 * 这些脚本自己住在 `resources/app.asar.unpacked/scripts/`（打包后）或
 * `<项目根>/scripts/`（开发时），所以传进来的 `root` 就是它们算出来的项目根：
 *   · 打包：root = …\resources\app.asar.unpacked → 上一级 + app.asar.unpacked/bin 命中
 *   · 开发：root = 项目根 → 落到 resources/bin
 *
 * 不要再用 `resolveXrayBin({ resourcesPath: '' })`：打包后它一个候选都命中不了，
 * 而调用方通常**已经先把旧内核杀掉了**，于是全机器环境的代理一起断（1.13.37 事故）。
 */
export function resolveXrayBinForScript(root) {
  const cands = [
    path.resolve(root, '..', 'app.asar.unpacked', 'bin', 'xray.exe'), // 打包：resources/app.asar.unpacked/bin
    path.join(root, 'bin', 'xray.exe'),                               // 打包：unpacked 根下
    path.join(root, 'resources', 'bin', 'xray.exe'),                  // 开发：项目根/resources/bin
    path.join(root, '..', 'resources', 'bin', 'xray.exe'),            // 脚本被拷到别处时的兜底
  ];
  for (const c of cands) {
    try {
      if (c && fs.existsSync(c)) return c;
    } catch (_) {
      /* 继续找 */
    }
  }
  return '';
}

export function readNode(dataDir) {
  try {
    const doc = readSecureJson(nodeFile(dataDir), null, { dataDir });
    if (doc && doc.outbound) return doc;
    return null;
  } catch (_) {
    return null;
  }
}

/** 保存节点（原文一起留着，方便界面回显/改） */
export function saveNode(dataDir, { node, outbound, url }) {
  const singleDoc = { savedAt: new Date().toISOString(), node, outbound, url: String(url || '') };
  if (encryptionEnabled(dataDir)) {
    writeSecureJson(nodeFile(dataDir), singleDoc, { dataDir });
  } else {
    fs.ensureDirSync(path.dirname(nodeFile(dataDir)));
    fs.writeJsonSync(nodeFile(dataDir), singleDoc, { spaces: 2 });
  }
  return nodeFile(dataDir);
}

export function clearNode(dataDir) {
  try {
    fs.removeSync(nodeFile(dataDir));
  } catch (_) {
    /* 忽略 */
  }
}

/** 读 SK5 清单（没有就返回空数组，绝不 throw —— 界面要能空白显示） */
export function readNodes(dataDir) {
  try {
    const doc = readSecureJson(nodesFile(dataDir), null, { dataDir });
    const nodes = Array.isArray(doc?.nodes) ? doc.nodes.filter((n) => n && n.host && n.port) : [];
    return { savedAt: doc?.savedAt || '', raw: doc?.raw || '', nodes };
  } catch (_) {
    return { savedAt: '', raw: '', nodes: [] };
  }
}

/** 备份目录：任何一次覆盖之前先存一份 —— 2026-11-20 用户 14 条被整份覆盖后无路可退 */
export const backupDir = (dataDir) => path.join(dataDir, 'data', 'backup');

/**
 * 覆盖前备份一个文件（保留最近 keep 份）。
 * 2026-11-20 事故：`saveSk5` 整份覆盖 + 无备份 + SSD TRIM，14 条节点的账号密码永久丢失。
 * @returns {string} 备份文件路径；没备份成返回 ''
 */
export function backupBeforeOverwrite(dataDir, file, prefix, keep = 10) {
  try {
    if (!fs.existsSync(file)) return '';
    const dir = backupDir(dataDir);
    fs.ensureDirSync(dir);
    const d = new Date();
    const p2 = (n) => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`;
    const dest = path.join(dir, `${prefix}-${stamp}.json`);
    // 同一秒内多次保存也要各留一份（用户连点/脚本连跑）
    let final = dest;
    let seq = 2;
    while (fs.existsSync(final)) {
      final = path.join(dir, `${prefix}-${stamp}-${seq}.json`);
      seq += 1;
    }
    fs.copySync(file, final);
    const olds = fs
      .readdirSync(dir)
      .filter((f) => f.startsWith(`${prefix}-`) && f.endsWith('.json'))
      .sort();
    while (olds.length > keep) {
      const victim = path.join(dir, olds.shift());
      try {
        fs.removeSync(victim);
      } catch (_) {
        /* 忽略 */
      }
    }
    return dest;
  } catch (_) {
    return '';
  }
}

/** 保存 SK5 清单（密码要留给内核用，落盘不清除；界面一律走 publicNode 脱敏） */
export function saveNodes(dataDir, { nodes = [], raw = '' } = {}) {
  const list = (Array.isArray(nodes) ? nodes : []).map((n, i) => ({
    index: i,
    protocol: 'socks5',
    host: n.host,
    port: Number(n.port),
    user: n.user || '',
    pass: n.pass || '',
    raw: n.raw || '',
    // ⚠️ 这个字段必须在这里显式列出：saveNodes 是白名单式重建，漏一个就等于
    // 每次保存都把到期日清空（界面上"设过的日期一刷新就没了"，极难查）。
    expiresAt: normalizeExpiry(n.expiresAt),
  }));
  const file = nodesFile(dataDir);
  fs.ensureDirSync(path.dirname(file));
  // 先备份再覆盖：这是唯一的后悔药
  const backup = backupBeforeOverwrite(dataDir, file, 'proxy-nodes');
  const nodesDoc = { savedAt: new Date().toISOString(), raw: String(raw || ''), nodes: list };
  if (encryptionEnabled(dataDir)) writeSecureJson(file, nodesDoc, { dataDir });
  else fs.writeJsonSync(file, nodesDoc, { spaces: 2 });
  return backup ? { file, backup } : { file };
}

/** 列出清单备份（新的在前，带条数，供界面「恢复上一份」用） */
export function listNodeBackups(dataDir) {
  const dir = backupDir(dataDir);
  try {
    return fs
      .readdirSync(dir)
      .filter((f) => /^proxy-nodes-\d{8}-\d{6}(-\d+)?\.json$/.test(f))
      .sort()
      .reverse()
      .map((f) => {
        const p = path.join(dir, f);
        let count = 0;
        try {
          count = (fs.readJsonSync(p)?.nodes || []).length;
        } catch (_) {
          count = -1;
        }
        let mtime = '';
        try {
          mtime = fs.statSync(p).mtime.toISOString();
        } catch (_) {
          mtime = '';
        }
        return { name: f, count, mtime };
      });
  } catch (_) {
    return [];
  }
}

/** 从备份恢复清单（覆盖前会把当前那份也备份掉） */
export function restoreNodeBackup(dataDir, name) {
  const safe = path.basename(String(name || ''));
  if (!/^proxy-nodes-\d{8}-\d{6}(-\d+)?\.json$/.test(safe)) return { ok: false, message: '备份名不合法' };
  const src = path.join(backupDir(dataDir), safe);
  if (!fs.existsSync(src)) return { ok: false, message: '这份备份不在了' };
  let doc = null;
  try {
    doc = fs.readJsonSync(src);
  } catch (e) {
    return { ok: false, message: `备份文件读不出来：${e.message}` };
  }
  const nodes = Array.isArray(doc?.nodes) ? doc.nodes : [];
  if (!nodes.length) return { ok: false, message: '这份备份里一条节点都没有' };
  const r = saveNodes(dataDir, { nodes, raw: doc.raw || '' });
  return { ok: true, count: nodes.length, backup: safe, file: r.file };
}


/** 节点唯一键：同地址 + 同账号算同一条（端口/账号不同就是不同出口） */
export function nodeKey(n) {
  const h = String(n?.host || '').trim().toLowerCase();
  const p = Number(n?.port) || 0;
  const u = String(n?.user || '').trim().toLowerCase();
  return `${h}:${p}:${u}`;
}

/**
 * 合并 SK5 清单（2026-11-20 用户口径：「我添加一条，之前的 14 条怎么清空了」）。
 * 旧实现是整份覆盖，粘一条新节点就把历史清单全冲掉、台账跟着越界丢失。
 * 现在：新节点按 nodeKey 去重追加到末尾，已存在的跳过（保留原 index，台账不动）。
 *
 * 纯函数，单测 tests/unit/proxy-merge.test.js。
 * @param {Array} prev     已落盘的节点（带 index）
 * @param {Array} incoming 刚解析出来的节点（host/port/user/pass/raw）
 * @returns {{nodes:Array, added:number, skipped:number}}
 */
export function mergeNodes(prev = [], incoming = [], opts = {}) {
  // opts.expiresAt：粘贴区「这批到期日」——只落到本次新加进来的节点上，
  // 已有清单的到期日一个字不动（老板 2026-12-12：加新节点时顺手把到期日带上，别加完再逐条设）
  const defaultExpiry = normalizeExpiry(opts.expiresAt);
  const list = (Array.isArray(prev) ? prev : [])
    .filter((n) => n && n.host && n.port)
    .map((n) => ({
      host: n.host,
      port: Number(n.port),
      user: n.user || '',
      pass: n.pass || '',
      raw: n.raw || '',
      // 到期日必须原样带过去（2026-11-29 修）：旧实现只挑 5 个字段，
      // 「粘一条新节点」= 整份清单重写 → 之前逐条设好的到期日全被抹掉，
      // 台账回到「未设置到期日」，续费提醒跟着失效。
      expiresAt: normalizeExpiry(n.expiresAt),
    }));
  const seen = new Set(list.map(nodeKey));
  let added = 0;
  let skipped = 0;
  for (const n of Array.isArray(incoming) ? incoming : []) {
    if (!n || !n.host || !n.port) continue;
    const k = nodeKey(n);
    if (seen.has(k)) {
      skipped += 1;
      continue;
    }
    seen.add(k);
    added += 1;
    list.push({
      host: n.host,
      port: Number(n.port),
      user: n.user || '',
      pass: n.pass || '',
      raw: n.raw || '',
      // 新粘进来的节点也可能自带到期日（订阅链接的 expires 注释 / 手动填），别丢；
      // 自己没带就用粘贴区填的「这批到期日」
      expiresAt: normalizeExpiry(n.expiresAt) || defaultExpiry,
    });
  }
  const nodes = list.map((n, i) => ({
    index: i,
    protocol: 'socks5',
    host: n.host,
    port: n.port,
    user: n.user || '',
    pass: n.pass || '',
    raw: n.raw || '',
    expiresAt: n.expiresAt || '',
  }));
  return { nodes, added, skipped };
}

export function clearNodes(dataDir) {
  for (const f of [nodesFile(dataDir), assignFile(dataDir)]) {
    try {
      fs.removeSync(f);
    } catch (_) {
      /* 忽略 */
    }
  }
  return true;
}

/** 分配台账：`slots: [{env, port, nodeIndex}]` */
export function readAssign(dataDir) {
  try {
    const doc = fs.readJsonSync(assignFile(dataDir));
    const slots = Array.isArray(doc?.slots) ? doc.slots.filter((s) => s && s.env && s.port) : [];
    return { savedAt: doc?.savedAt || '', slots };
  } catch (_) {
    return { savedAt: '', slots: [] };
  }
}

export function saveAssign(dataDir, { slots = [] } = {}) {
  const file = assignFile(dataDir);
  fs.ensureDirSync(path.dirname(file));
  backupBeforeOverwrite(dataDir, file, 'proxy-assign');
  fs.writeJsonSync(
    file,
    {
      savedAt: new Date().toISOString(),
      slots: (Array.isArray(slots) ? slots : []).map((s) => ({
        env: String(s.env),
        port: Number(s.port),
        nodeIndex: Number(s.nodeIndex),
      })),
    },
    { spaces: 2 },
  );
  return file;
}

export function isRunning() {
  return !!(child && !child.killed && child.exitCode === null);
}

export function enginePid() {
  return isRunning() ? child.pid : 0;
}

/**
 * 这个 PID 现在还是不是 xray？（2026-12-02 审查 P1-10）
 *
 * 为什么必须有这一步：pid 文件记录的是**上一次**内核进程的 PID。内核退出后 PID 被系统
 * 回收，下一个拿到同一个号的可能是 Electron 子进程、camoufox、甚至 PowerShell。
 * 原来这里 `process.kill(pid, 0)` 探到「还在」就直接 SIGKILL —— 等于**随机打死一个无关进程**。
 *
 * Windows 用 tasklist 查进程名（约 50ms，只在启动内核时跑一次）；
 * 其它平台读 /proc/<pid>/cmdline。查不出来一律返回 false（宁可留下孤儿，也不误杀）。
 */
function looksLikeXray(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try {
    if (process.platform === 'win32') {
      const r = spawnSync('tasklist', ['/FI', `PID eq ${n}`, '/NH', '/FO', 'CSV'], {
        encoding: 'utf8',
        timeout: 3000,
        windowsHide: true,
      });
      return /xray/i.test(String((r && r.stdout) || ''));
    }
    return /xray/i.test(fs.readFileSync(`/proc/${n}/cmdline`, 'utf8'));
  } catch (_) {
    return false;
  }
}

function killStaleByPidFile(dataDir) {
  try {
    const pid = Number(fs.readFileSync(pidFile(dataDir), 'utf8').trim());
    if (pid > 0) {
      // 先确认这个 PID 现在真的是 xray，再动手（PID 会被系统复用，见 looksLikeXray 注释）
      if (looksLikeXray(pid)) {
        try {
          process.kill(pid, 0); // 还在 → 上一个实例没退干净
          process.kill(pid, 'SIGKILL');
        } catch (_) {
          /* 已经不在了 */
        }
      } else {
        console.warn(`[engine] pid 文件里记的 ${pid} 已经不是 xray 进程（PID 被系统复用），不杀它，只清掉记录`);
      }
    }
  } catch (_) {
    /* 没有 pid 文件 */
  }
  try {
    fs.removeSync(pidFile(dataDir));
  } catch (_) {
    /* 忽略 */
  }
}

/**
 * 起内核。重复调用是安全的（已在跑就直接返回）。
 *
 * 两种模式：
 *   ① 单节点（老链路）：传 `outbound` 或读 `data/proxy-node.json`，全部端口走同一条节点；
 *   ② 多节点（2026-11-20 SK5 清单）：传 `nodes`（或读 `data/proxy-nodes.json`）+ `slots`，
 *      每条端口按台账走自己的节点 —— 一个环境一条出口。
 *
 * @returns {Promise<{ok:boolean, pid?:number, ports?:number[], message?:string, mode?:string}>}
 */
export async function startEngine({ dataDir, bin, ports = ENGINE_PORTS, outbound, nodes, slots } = {}) {
  if (isRunning()) return { ok: true, pid: child.pid, ports: currentPorts, message: '已在运行' };
  const exe = bin || resolveXrayBin({});
  if (!exe) return { ok: false, message: '找不到代理内核 xray.exe（安装包里丢了 resources/bin）' };

  const savedNodes = Array.isArray(nodes) && nodes.length ? nodes : readNodes(dataDir).nodes;
  const useMulti = savedNodes.length > 0;
  const node = outbound || readNode(dataDir)?.outbound;
  if (!useMulti && !node) return { ok: false, message: '还没配置节点' };

  const useSlots = Array.isArray(slots) ? slots : readAssign(dataDir).slots;

  let doc;
  try {
    doc = useMulti
      ? buildMultiXrayConfig({
          outbounds: savedNodes.map((n, i) => nodeOutbound(n, `proxy-${i}`)),
          ports,
          slots: useSlots,
        })
      : buildXrayConfig({ outbound: node, ports });
  } catch (e) {
    return { ok: false, message: `生成配置失败：${e?.message || e}` };
  }

  const cfg = configFile(dataDir);
  fs.ensureDirSync(path.dirname(cfg));
  fs.ensureDirSync(path.dirname(logFile(dataDir)));
  // 2026-12-02 审查 P2-15：项目里其它状态文件全走 writeJsonAtomicSync，唯独内核配置
  // 用裸 writeFileSync。宿主超时/power loss 期间正在写这 128 个 inbound 的大 JSON，
  // 很容易留下截断文件 → 下次 xray run -c 直接解析失败、内核全灭，还没有上一份可退。
  writeJsonAtomicSync(cfg, doc, 2);

  // 台账没覆盖的端口会被 xray 兜底到 0 号节点（= 跟别人共用出口）。
  // 2026-11-28：YT01 的 :1104 不在台账里，静默跟 INS08 共用 157.238.145.123，
  // 只有健康体检撞出来才看得见。这里启动就报，别等它变成"15 个号共用出口"。
  const unassigned = Array.isArray(doc?.unassigned) ? doc.unassigned : [];

  // 日志只追加不清理会越滚越大（每次重启一行 + xray 自己的 warn），超过 5MB 就轮转一次
  try {
    const lf = logFile(dataDir);
    if (fs.existsSync(lf) && fs.statSync(lf).size > 5 * 1024 * 1024) {
      fs.moveSync(lf, `${lf}.1`, { overwrite: true });
    }
  } catch (_) {
    /* 轮转失败不影响启动 */
  }

  killStaleByPidFile(dataDir);

  // xray 自己会写日志；这里再兜一层 stdout/stderr（配置错时错误只在 stderr）
  // 2026-12-02 审查 P2-14：开新流之前先把上一次的关掉，否则重启 N 次就是 N 个句柄
  closeLogStream();
  const logStream = fs.createWriteStream(logFile(dataDir), { flags: 'a' });
  currentLogStream = logStream;
  logStream.write(
    useMulti
      ? `\n===== ${new Date().toISOString()} 启动内核：SK5 清单 ${savedNodes.length} 条，已分配 ${
          Array.isArray(useSlots) ? useSlots.length : 0
        } 个环境 =====\n`
      : `\n===== ${new Date().toISOString()} 启动内核：${describeNode(readNode(dataDir)?.node)} =====\n`,
  );
  if (unassigned.length) {
    // 2026-11-29 纠正：上一版把「台账没覆盖的端口」一律写成"会跟别人共用出口 IP"，
    // 实际上这里绝大多数只是**多开出来的空转监听**（DEFAULT_PORTS 30 条，台账 15 条），
    // 根本没有环境指向它们 —— 于是每次启动都刷一条假警告，把真正的事故埋掉
    // （YT01 指向 :1104 却没进台账，就藏在这 15 个端口里）。
    // 现在的口径：只陈述事实 + 给出核对手段，不再断言"共用出口"。
    logStream.write(
      `ℹ️ socks 监听 ${ports.length} 条，台账覆盖 ${
        (useSlots || []).filter((s) => ports.includes(Number(s && s.port))).length
      } 条；`
      + `另 ${unassigned.length} 条（${unassigned.slice(0, 12).join(',')}${unassigned.length > 12 ? ' …' : ''}）`
      + '没有环境指向，空转不占出口\n',
    );
    logStream.write(
      '   注意：若有环境是手动把代理写成这些端口（新加号时手填 socks5://127.0.0.1:xxxx 就会出现），\n'
      + '   它会走 0 号节点的兜底出口、与拿到 0 号的环境共用 IP —— 用「环境」页的「健康体检」核对每个号的实际出口 IP。\n',
    );
  }

  const p = spawn(exe, ['run', '-c', cfg], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  child = p;
  currentPorts = ports.slice();
  p.stdout.on('data', (b) => logStream.write(b));
  p.stderr.on('data', (b) => logStream.write(b));
  p.on('exit', (code, sig) => {
    logStream.write(`\n===== ${new Date().toISOString()} 内核退出 code=${code} sig=${sig} =====\n`);
    if (child === p) {
      child = null;
      currentPorts = [];
    }
    // 2026-12-02 审查 P2-14：这个内核的日志流在这里收尾（上面那行写完再 end，队列会 flush）。
    // 不收尾的话，重启一次就多一个悬挂的句柄 + 一个还挂在旧 stdout 上的监听。
    try { logStream.end(); } catch (_) { /* 忽略 */ }
    if (currentLogStream === logStream) currentLogStream = null;
    // 2026-12-02 审查 P1-10：内核走了就把 pid 文件删掉。
    // 不删的话下次启动会读到这个历史 PID，而它可能已经属于别的进程
    // （PID 被系统复用）—— 见 looksLikeXray 的注释。
    try { fs.removeSync(pidFile(dataDir)); } catch (_) { /* 忽略 */ }
  });
  try {
    fs.writeFileSync(pidFile(dataDir), String(p.pid), 'utf8');
  } catch (_) {
    /* 忽略 */
  }

  // 等端口真的起来（最多 15 秒），别让上层"以为起来了"其实还没监听
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (!isRunning()) return { ok: false, message: '内核启动后立刻退出了，去「日志」页看 logs/xray.log' };
    if (await portListening(ports[0])) {
      return { ok: true, pid: p.pid, ports: currentPorts, unassigned };
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  return { ok: false, message: `内核起来了但 ${ports[0]} 端口没监听（配置可能有问题）` };
}

/**
 * 关掉当前内核日志流（重复调用安全）。
 * 2026-12-02 审查 P2-14：开新流前、停内核时、轮转前都要调 —— 否则句柄与 stdout 监听会累积。
 */
function closeLogStream() {
  if (!currentLogStream) return;
  try { currentLogStream.end(); } catch (_) { /* 忽略 */ }
  currentLogStream = null;
}

export async function stopEngine() {
  const p = child;
  // 停之前记下在听的端口，杀完要等它们真的释放（见函数末尾）
  const portsToFree = Array.isArray(currentPorts) ? [...currentPorts] : [];
  if (!p) return { ok: true };
  try {
    p.kill('SIGTERM');
  } catch (_) {
    /* 忽略 */
  }
  // 给它 3 秒优雅退出，再强杀
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline && isRunning()) await new Promise((r) => setTimeout(r, 200));
  if (isRunning()) {
    try {
      p.kill('SIGKILL');
    } catch (_) {
      /* 忽略 */
    }
  }
  child = null;
  currentPorts = [];
  // 2026-12-02 审查 P1-10：主动停的时候也要清掉 pid 文件（p.on('exit') 里那份可能因为
  // 进程被 SIGKILL、事件来不及触发而漏掉）。留着 = 下次启动拿它去 kill 一个无关进程。
  try { fs.removeSync(pidFile(dataDir)); } catch (_) { /* 忽略 */ }
  // 2026-12-02 审查 P0-A4：原来到这里就直接返回了。但 SIGKILL 发出 ≠ 进程已退出、
  // 端口已释放 —— Windows 上内核回收要几十到几百毫秒。restartEngine 紧接着
  // startEngine 绑同一批端口就会 EADDRINUSE，表现是「换完节点内核起不来、
  // 所有环境一瞬间全部断网」，而且日志只说「没监听」，看不出是端口没腾出来。
  // 这里显式等到端口空出来（最多再等 3 秒）。
  const portsFreed = await waitPortsFree(portsToFree, 3000);
  // 2026-12-02 审查 P2-14：等 p.on('exit') 走完，再兜底关流。
  // 顺序很重要 —— **不能**在 kill 之后立刻关：exit 回调里还要写「内核退出」那行，
  // 提前 end 会把那行吞掉（第一次真起内核验证时就是这么发现的）。
  closeLogStream();
  return { ok: true, portsFreed };
}

/** 重启（换节点、改端口后调用） */
export async function restartEngine({ dataDir, bin, ports = ENGINE_PORTS, outbound, nodes, slots }) {
  /**
   * 2026-12-07 复审 P0（同 1.13.37 事故同型，换了个入口）：
   * 旧实现无条件 `await stopEngine()` 再 `startEngine()`，而 bin 校验在
   * `startEngine:409-410` —— bin 为空/失效时内核已经被杀，startEngine 才
   * 返回 `{ ok:false }`，结果**全机器环境代理一起断**。
   * 现在：入口先解析内核，拿不到就一个进程都不杀，直接返回失败。
   */
  const exe =
    (bin && fs.existsSync(bin) ? bin : '') ||
    resolveXrayBin({ resourcesPath: process.resourcesPath || '' });
  if (!exe) {
    return { ok: false, message: '找不到代理内核 xray.exe（没有停掉现有内核，代理还在跑）' };
  }
  await stopEngine();
  return startEngine({ dataDir, bin: exe, ports, outbound, nodes, slots });
}

export function portListening(port, host = '127.0.0.1', timeout = 1500) {
  return new Promise((resolve) => {
    const s = net.connect({ port, host });
    let done = false;
    const fin = (v) => {
      if (done) return;
      done = true;
      try {
        s.destroy();
      } catch (_) {
        /* 忽略 */
      }
      resolve(v);
    };
    s.setTimeout(timeout);
    s.once('connect', () => fin(true));
    s.once('timeout', () => fin(false));
    // 用 on 而不是 once：对端在连接建立后立刻 reset 时会连发 error（ECONNRESET），
    // 用 once 只能接住第一个，后面的会变成**未捕获异常直接崩主进程**。
    // 2026-12-02 审查 P0-A4 验证时实测踩到（server 端 close 时）。
    // fin 里有 done 守卫，重复回调只会 resolve 一次。
    s.on('error', () => fin(false));
  });
}

/**
 * 等到这批端口全部没人监听（最多 timeoutMs）。
 * 2026-12-02 审查 P0-A4：stopEngine 杀完内核后调它，避免 restartEngine 立刻
 * startEngine 撞 EADDRINUSE。并发探测（127.0.0.1，连接被拒会立刻返回），
 * 128 个端口一起探也不会拖慢。
 * @returns {Promise<boolean>} true = 都腾出来了；false = 等到超时还有人在听
 */
export async function waitPortsFree(ports, timeoutMs = 3000) {
  const list = Array.isArray(ports) ? ports.filter((p) => Number.isInteger(p) && p > 0) : [];
  if (!list.length) return true;
  const deadline = Date.now() + timeoutMs;
  do {
    const hits = await Promise.all(list.map((p) => portListening(p, '127.0.0.1', 300)));
    if (!hits.some(Boolean)) return true;
    await new Promise((r) => setTimeout(r, 150));
  } while (Date.now() < deadline);
  return false;
}

/**
 * 走本机 socks 端口实测出口 IP（走 TLS 到 api.ipify.org）。
 * 这是"节点到底能不能用"的唯一硬证据 —— 不看内核进程在不在，只看能不能出网。
 */
export function probeExitIp(port, { host = 'api.ipify.org', timeout = 12000 } = {}) {
  return new Promise((resolve) => {
    const sock = net.connect({ port, host: '127.0.0.1' });
    let done = false;
    const fin = (r) => {
      if (done) return;
      done = true;
      try {
        sock.destroy();
      } catch (_) {
        /* 忽略 */
      }
      resolve(r);
    };
    sock.setTimeout(timeout);
    sock.once('timeout', () => fin({ ok: false, error: `socks ${port} 超时` }));
    sock.once('error', (e) => fin({ ok: false, error: `socks ${port} 连不上：${e.message}` }));
    sock.once('connect', () => {
      // SOCKS5 无认证握手
      sock.write(Buffer.from([0x05, 0x01, 0x00]));
      sock.once('data', (b) => {
        if (b[0] !== 0x05 || b[1] !== 0x00) return fin({ ok: false, error: 'socks 握手被拒绝' });
        const hostBuf = Buffer.from(host, 'utf8');
        const req = Buffer.concat([
          Buffer.from([0x05, 0x01, 0x00, 0x03, hostBuf.length]),
          hostBuf,
          Buffer.from([0x01, 0xbb]), // 443
        ]);
        sock.write(req);
        sock.once('data', (r) => {
          if (r[1] !== 0x00) return fin({ ok: false, error: `socks CONNECT 失败（code ${r[1]}）` });
          // 换成 TLS，再发一条最小 HTTP 请求
          const t = tls.connect({ socket: sock, servername: host }, () => {
            t.write(`GET / HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`);
          });
          let buf = '';
          t.setTimeout(timeout, () => fin({ ok: false, error: '出口响应超时' }));
          t.on('data', (d) => {
            buf += d.toString('utf8');
            if (buf.length > 8192) buf = buf.slice(0, 8192);
          });
          t.on('end', () => {
            const ip = (buf.match(/(\d{1,3}(?:\.\d{1,3}){3})/) || [])[1] || '';
            fin(ip ? { ok: true, ip } : { ok: false, error: '出口有响应但没读到 IP' });
          });
          t.on('error', (e) => fin({ ok: false, error: `TLS 失败：${e.message}` }));
        });
      });
    });
  });
}

// SOCKS5 CONNECT 应答码 → 用户能看懂的一句话（RFC1928 §6）
const CONNECT_REP = {
  1: '节点内部一般性失败',
  2: '节点规则不允许这条连接',
  3: '节点到目标网络不可达',
  4: '节点到目标主机不可达',
  5: '目标主机拒绝连接',
  6: 'TTL 过期',
  7: '节点不支持 CONNECT 命令',
  8: '节点不支持目标地址类型',
};

/**
 * 直连一条 SK5 节点体检（2026-12-12 老板：「打开这个页面都要自动测试通不通，不通是什么问题」）。
 *
 * 和 probeExitIp 的分工：那条要经过本机 socks 端口，只能测"当前正在用的"出口；
 * 这条直接跟节点本身握手 —— 清单里每一条都能单独验，用没用都行，**不动内核、不写盘**。
 *
 * 失败原因分三类，界面原样显示，用户照这行就能去问卖家：
 *   认证失败 → 服务器明确拒了用户名/密码（RFC1929 应答码非 0，等于账号没开通或密码不对）
 *   连不上   → 端口没响应 / 拒绝连接 / 被墙
 *   出口不通 → 节点活着，但它连不到目标站（CONNECT 码非 0，附码表解释）
 */
export function probeNode(node, { host = 'api.ipify.org', port = 80, timeout = 9000 } = {}) {
  const t0 = Date.now();
  const nHost = String(node?.host || '');
  const nPort = Number(node?.port || 0);
  const nIndex = node && node.index !== undefined ? Number(node.index) : -1;
  const bad = (detail) =>
    Promise.resolve({ index: nIndex, ok: false, ip: '', reason: '连不上', detail, ms: Date.now() - t0 });
  // 端口/地址不合法时 net.connect 是**同步抛** ERR_SOCKET_BAD_PORT，
  // 上层 await 拿不到结果会整批 reject —— 一条坏数据不能拖死整批 12 条
  if (!nHost) return bad('这条没有地址');
  if (!Number.isFinite(nPort) || nPort <= 0 || nPort > 65535) return bad('端口号不合法');
  return new Promise((resolve) => {
    let done = false;
    let buf = Buffer.alloc(0);
    let stage = 0; // 0 等握手方式 / 1 等认证结果 / 2 等 CONNECT 结果 / 3 等出口 IP
    let sock = null;
    try {
      sock = net.connect({ host: nHost, port: nPort });
    } catch (e) {
      return resolve({ index: nIndex, ok: false, ip: '', reason: '连不上', detail: String(e.message || e), ms: Date.now() - t0 });
    }
    const fin = (r) => {
      if (done) return;
      done = true;
      try {
        sock.destroy();
      } catch (_) {
        /* 忽略 */
      }
      resolve({
        index: nIndex,
        ok: !!r.ok,
        ip: r.ip || '',
        reason: r.reason || '',
        detail: r.detail || '',
        ms: Date.now() - t0,
      });
    };
    sock.setTimeout(timeout);
    sock.once('timeout', () =>
      fin({ ok: false, reason: '连不上', detail: `端口 ${nPort} 无响应（${timeout}ms 超时）` }),
    );
    sock.once('error', (e) =>
      fin({
        ok: false,
        reason: '连不上',
        detail:
          e.code === 'ECONNREFUSED'
            ? `端口 ${nPort} 拒绝连接`
            : e.code === 'ENOTFOUND'
              ? '地址解析不了'
              : String(e.code || e.message || '连接失败'),
      }),
    );
    sock.once('connect', () => {
      const needAuth = !!(node?.user || node?.pass);
      // 同时报两种方式：服务器自己挑，它不认认证也不会因为我们报了就说不行
      sock.write(needAuth ? Buffer.from([0x05, 0x02, 0x00, 0x02]) : Buffer.from([0x05, 0x01, 0x00]));
    });
    const sendConnect = () => {
      const h = Buffer.from(host, 'utf8');
      sock.write(
        Buffer.concat([
          Buffer.from([0x05, 0x01, 0x00, 0x03, h.length]),
          h,
          Buffer.from([(port >> 8) & 0xff, port & 0xff]),
        ]),
      );
    };
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      if (stage === 0) {
        if (buf.length < 2) return;
        const method = buf[1];
        buf = buf.subarray(2);
        if (method === 0x02) {
          const u = Buffer.from(String(node?.user || ''), 'utf8');
          const p = Buffer.from(String(node?.pass || ''), 'utf8');
          sock.write(Buffer.concat([Buffer.from([0x01, u.length]), u, Buffer.from([p.length]), p]));
          stage = 1;
          return;
        }
        if (method === 0x00) {
          stage = 2;
          sendConnect();
          return;
        }
        return fin({
          ok: false,
          reason: '握手失败',
          detail: !needAuth && method === 0xff ? '这条没配账号密码，但节点要求认证' : '节点不接受免认证也不接受账号密码',
        });
      }
      if (stage === 1) {
        if (buf.length < 2) return;
        const status = buf[1];
        buf = buf.subarray(2);
        if (status !== 0x00) {
          return fin({
            ok: false,
            reason: '认证失败',
            detail: `节点拒绝了这组用户名/密码（应答码 ${status}）—— 账号没开通或密码不对`,
          });
        }
        stage = 2;
        sendConnect();
        return;
      }
      if (stage === 2) {
        if (buf.length < 4) return;
        const rep = buf[1];
        if (rep !== 0x00) {
          return fin({
            ok: false,
            reason: '出口不通',
            detail: CONNECT_REP[rep] || `CONNECT 应答码 ${rep}`,
          });
        }
        stage = 3;
        buf = Buffer.alloc(0);
        sock.write(`GET / HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`);
        return;
      }
      if (buf.length > 16384) buf = buf.subarray(0, 16384);
      const text = buf.toString('utf8');
      const m = text.match(/(\d{1,3}(?:\.\d{1,3}){3})/);
      if (m) return fin({ ok: true, ip: m[1] });
      // 故意不拿「收到 \r\n\r\n 就算没回 IP」收尾：响应头和响应体分两次到的健康节点
      // 会在 4ms 内被判死（复审实测踩到过）。只有对端断开或绝对超时才判负。
    });
    // 对端优雅断开也必须给结论 —— 少了这一条，stage 0/1/2 被 FIN 时 Promise 永不 resolve，
    // 界面就永远卡在「测速中」（复审严重①）
    sock.once('close', () => {
      if (done) return;
      if (stage === 3) return fin({ ok: false, reason: '出口不通', detail: '节点通了但目标站没回 IP 就断了' });
      return fin({ ok: false, reason: '连不上', detail: '节点没走完握手就把连接断了' });
    });
  });
}

/**
 * 批量体检：并发跑，但限制在 concurrency 条 —— 54 条一起冲会把节点服务器当扫描打，
 * 表现就是一批假"认证失败"，比不测更误导人。
 */
export async function probeNodes(nodes = [], { concurrency = 8, timeout = 9000, host, port } = {}) {
  const list = Array.isArray(nodes) ? nodes : [];
  if (!list.length) return [];
  const out = new Array(list.length);
  let cursor = 0;
  const worker = async () => {
    while (cursor < list.length) {
      const i = cursor;
      cursor += 1;
      const node = list[i];
      try {
        out[i] = await probeNode(node, { host, port, timeout });
      } catch (e) {
        // 单条炸了不能把整批 12 条一起带走（复审严重③）
        out[i] = {
          index: node && node.index !== undefined ? Number(node.index) : -1,
          ok: false,
          ip: '',
          reason: '连不上',
          detail: String((e && e.message) || e || '探测异常'),
          ms: 0,
        };
      }
    }
  };
  const workers = Math.max(1, Math.min(Number(concurrency) || 8, list.length));
  await Promise.all(Array.from({ length: workers }, worker));
  return out;
}

/** 界面用的一句话状态 */
export async function status({ dataDir, bin, profiles = [] }) {
  const saved = readNode(dataDir);
  const multi = readNodes(dataDir);
  const assign = readAssign(dataDir);
  const running = isRunning();
  const ports = running ? currentPorts : [];
  const first = ports[0] || ENGINE_PORTS[0];
  let probe = null;
  if (running && (await portListening(first))) {
    probe = await probeExitIp(first);
  }
  // 台账覆盖检查：浏览器内核里有环境在用、但台账没有的端口
  const orphan = findOrphanEnvs(profiles, assign.slots);
  return {
    configured: !!saved || multi.nodes.length > 0,
    node: saved?.node || null,
    url: saved?.url || '',
    describe: multi.nodes.length
      ? `SK5 清单 ${multi.nodes.length} 条（已分配 ${assign.slots.length} 个环境）`
      : saved?.node
        ? describeNode(saved.node)
        : '未配置',
    savedAt: multi.savedAt || saved?.savedAt || '',
    bin: bin || resolveXrayBin({}),
    running,
    pid: enginePid(),
    ports,
    /** 多节点模式的界面数据（密码一律脱敏） */
    sk5: {
      count: multi.nodes.length,
      // ⚠️ 这里原来手写了一份字段清单，加到期日时又漏了一遍 ——
      // 结果是"保存成功、日志显示到期日、界面一刷新回到未设置"。
      // 一律走 publicNode：脱敏与字段口径只有一处真源。
      nodes: multi.nodes.map((n) => publicNode(n)),
      slots: assign.slots,
      savedAt: multi.savedAt,
      /**
       * 台账覆盖检查（2026-11-28）：
       * 台账里一个 nodeIndex 只给一个环境，但**台账之外**的环境会走 xray 的 0 号兜底，
       * 跟显式拿了 0 号的环境共用出口 IP（INS08 与 YT01 就是这么撞的）。
       * 界面据此把「未分配 SK5」画成红字，不等于要扣分。
       */
      orphans: orphan.orphans,
      orphanCount: orphan.orphans.length,
      covered: orphan.covered,
      profileCount: orphan.total,
    },
    exitIp: probe?.ok ? probe.ip : '',
    probeError: probe && !probe.ok ? probe.error : '',
    logFile: logFile(dataDir),
  };
}

/** 粘一条链接就用：解析 → 保存 → 重启内核 → 实测出口 */
export async function importNode({ dataDir, bin, url, ports = ENGINE_PORTS }) {
  const parsed = parseProxyUri(url);
  if (!parsed.ok) return { ok: false, message: parsed.error };
  saveNode(dataDir, { node: parsed.node, outbound: parsed.outbound, url });
  const r = await restartEngine({ dataDir, bin, ports, outbound: parsed.outbound });
  if (!r.ok) return { ok: false, message: r.message, node: parsed.node };
  // 2026-11-20：SK5 清单非空时 startEngine 走多节点（useMulti），这条单节点根本不进配置。
  // 此时 ports[0] 是 SK5 台账的端口，探到的 IP 是 SK5 的 —— 不能拿它冒充"这条节点通了"。
  const takeover = describeTakeover(dataDir);
  if (takeover.active) {
    return {
      ok: true,
      node: parsed.node,
      describe: describeNode(parsed.node),
      ports: r.ports || ports,
      exitIp: '',
      probeError: '',
      takeover,
      warning: takeover.message,
    };
  }
  const probe = await probeExitIp(ports[0]);
  return {
    ok: true,
    node: parsed.node,
    describe: describeNode(parsed.node),
    ports: r.ports || ports,
    exitIp: probe.ok ? probe.ip : '',
    probeError: probe.ok ? '' : probe.error,
    takeover,
  };
}

/**
 * 单节点是不是正被 SK5 清单接管（= `startEngine` 里 `useMulti` 为真）。
 * 界面拿它决定要不要显示"这条节点保存了但不生效"的黄条。
 * @returns {{active:boolean, count:number, assigned:number, message:string}}
 */
export function describeTakeover(dataDir) {
  const count = readNodes(dataDir).nodes.length;
  const assigned = readAssign(dataDir).slots.length;
  if (!count) return { active: false, count: 0, assigned, message: '' };
  return {
    active: true,
    count,
    assigned,
    message:
      `当前有 ${count} 条 SK5 清单在接管出口（已分配 ${assigned} 个环境），` +
      '内核按台账一个环境走一条 SK5，这条单节点只存了下来、没有生效，' +
      '它也不会被拿去测出口。要改回单节点：到「SK5 分配」页点「清空清单与台账」再来这里保存。',
  };
}

export default {
  ENGINE_PORTS,
  resolveXrayBin,
  readNode,
  saveNode,
  clearNode,
  readNodes,
  saveNodes,
  mergeNodes,
  nodeKey,
  backupDir,
  backupBeforeOverwrite,
  listNodeBackups,
  restoreNodeBackup,
  clearNodes,
  readAssign,
  saveAssign,
  startEngine,
  stopEngine,
  restartEngine,
  importNode,
  describeTakeover,
  status,
  probeExitIp,
  portListening,
  enginePid,
  isRunning,
  nodeFile,
  nodesFile,
  assignFile,
  configFile,
  logFile,
};
