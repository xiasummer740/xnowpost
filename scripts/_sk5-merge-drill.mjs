import path from 'node:path';
const DATA = path.join(process.env.APPDATA || '', 'xnowpost');
const eng = await import('../src/proxy/engine.js');
const prev = eng.readNodes(DATA);
console.log('当前磁盘清单条数:', prev.nodes.length);
console.log('节点:', prev.nodes.map(n => `#${n.index + 1} ${n.host}:${n.port}`).join(' | ') || '(空)');
// 演练：粘一条新节点走 merge（等于界面点「追加到清单」的落盘结果），但不写盘
const incoming = [{ host: '203.0.113.9', port: 18888, user: 'demo', pass: 'demo', raw: '203.0.113.9:18888:demo:demo' }];
const m = eng.mergeNodes(prev.nodes, incoming);
console.log('\n=== 走 merge（追加）===', '→ 共', m.nodes.length, '条, 新增', m.added, ', 跳过', m.skipped);
console.log('原有 #1 是否还在:', m.nodes[0] && `${m.nodes[0].host}:${m.nodes[0].port}` === `${prev.nodes[0]?.host}:${prev.nodes[0]?.port}` ? '✅ 在' : '❌ 没了');
// 对照：旧行为（replace）会剩几条
console.log('\n=== 旧行为 replace（丢弃后）= ', incoming.length, '条 —— 这就是「14 条被清空」的原因');

