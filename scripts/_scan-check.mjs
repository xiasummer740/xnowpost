import path from 'node:path';
const DATA = path.join(process.env.APPDATA || '', 'xnowpost');
process.env.XNOWPOST_DATA_DIR = DATA;
const { scanUnpublished } = await import('../src/output-scan.js');
const out = scanUnpublished({ outputDir: path.join(DATA, 'output'), today: '2026-11-20', maxPerRun: 99 });
const items = out.items || [];
console.log('判定明细:');
for (const it of items) console.log(`  ${String(it.session).padEnd(14)} ${it.action === 'retry' ? 'retry  ' : 'skip   '} ${it.reason || it.detail || ''}`);
console.log('\npending:', JSON.stringify((out.pending || []).map(p => p.session)));
console.log('retryable:', JSON.stringify((out.pending || []).filter(p => p.retryable).map(p => p.session)));

