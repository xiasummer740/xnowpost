/**
 * 一次性恢复：把 2026-11-20 01:49 那次的 SK5 清单 + 台账写回去。
 *
 * 依据：output/sk5-链路实测报告.md（01:30–02:10 真机实测，含第四节外部 curl 复验、
 * 第五节「重启后 1080 出口 = 205.238.47.147 = TK01 的 #4 节点」→ 这份是最终生效的台账）。
 *
 * 用户 21:43 粘的那条（205.238.47.75:8491）不丢，作为第 15 条闲置保留。
 */
import path from 'node:path';
import { parseSocksList } from '../src/proxy/socks-list.js';
import { saveNodes, saveAssign, readNodes, readAssign } from '../src/proxy/engine.js';

const DATA = process.env.XNOWPOST_DATA_DIR || path.join(process.env.APPDATA || '', 'xnowpost');

// 用户 2026-11-20 22:1x 亲自提供的 14 条（顺序 = 当时的 #1…#14）
const TEXT = `157.238.145.123:8556:QD5zW5VCPPvZ:o3tJZpkBlmso
199.234.75.170:8649:dYXfAz2T3K9O:zidClNwpCZ6H
198.63.246.112:7571:9lllf6qkWedS:Rw1ifnOqzSVM
205.238.47.147:8491:nrKN3tvGP4Xj:1YEA8whi0evE
131.103.114.126:7797:GJGMYsRsycRO:EOOWtI2KpfqP
199.239.18.44:7388:76TO8YLTz9Xu:G4TgxEUyFgfn
205.238.47.47:8491:AF7BAHhksBnE:l5ilHIxRjOzZ
128.241.31.200:8802:WIe67aKTRRxI:hr7cJRuQuPdK
205.238.47.127:8491:BnUwIKrjpMjL:MHVFrw7exUAl
192.204.18.214:8829:QmqyBTJqwz5z:4fC3O8bpz0lg
198.65.2.3:8692:XVFadMMmA1ss:BhuLP4G3Dj8p
198.65.60.7:6837:DUamwodV82Gm:J1bHFWYXb8es
198.63.246.127:7571:tMrGO4FCcK9J:v3SybuWYDsOB
128.241.31.114:8802:hJFtM05GdIli:vSJRvKWiDcIu
205.238.47.75:8491:ylBuEnZ0OI5a:wH84fIHtQPuG`;

const parsed = parseSocksList(TEXT);
if (!parsed.ok) {
  console.error('解析失败:', parsed.message);
  process.exit(1);
}
console.log(`解析：${parsed.count} 条，未识别 ${parsed.rejected.length} 行`);

// 01:49 那次的台账（报告第三节「界面内自测结果表」逐行对照）
const ASSIGN = [
  ['INS08', 1100, 0],
  ['INS09', 1101, 1],
  ['INS10', 1102, 2],
  ['TK01', 1080, 3],
  ['TK02', 1081, 4],
  ['TK03', 1082, 5],
  ['TK04', 1083, 6],
  ['TK05', 1084, 7],
  ['TK06', 1085, 8],
  ['TK07', 1086, 9],
  ['TK08', 1087, 10],
  ['TK09', 1088, 11],
  ['TK10', 1089, 12],
  ['TK11', 1090, 13],
];

const before = readNodes(DATA);
const beforeAssign = readAssign(DATA);
console.log(`写盘前：清单 ${before.nodes.length} 条，台账 ${beforeAssign.slots.length} 个环境`);

const saved = saveNodes(DATA, { nodes: parsed.nodes, raw: TEXT });
saveAssign(DATA, { slots: ASSIGN.map(([env, port, nodeIndex]) => ({ env, port, nodeIndex })) });

const after = readNodes(DATA);
const afterAssign = readAssign(DATA);
console.log(`写盘后：清单 ${after.nodes.length} 条，台账 ${afterAssign.slots.length} 个环境`);
console.log(`备份：${saved.backup || '(首次保存，无旧文件可备份)'}`);
console.log('\n恢复后的台账：');
for (const s of afterAssign.slots.sort((a, b) => a.port - b.port)) {
  const n = after.nodes[s.nodeIndex];
  console.log(`  ${s.env.padEnd(6)} ${String(s.port).padEnd(5)} #${s.nodeIndex + 1} · ${n.host}:${n.port} · ${n.user}`);
}
const used = new Set(afterAssign.slots.map((s) => s.nodeIndex));
const idle = after.nodes.filter((n) => !used.has(n.index));
console.log(`\n闲置：${idle.length} 条 → ${idle.map((n) => `#${n.index + 1} ${n.host}:${n.port}`).join(', ')}`);
