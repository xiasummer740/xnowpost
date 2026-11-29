/**
 * 一次性探测：当前「待发布」清单是什么（18:00 那轮会发哪些）。
 * 用完可删。用法：
 *   $env:XNOWPOST_DATA_DIR="$env:APPDATA\xnowpost"; node scripts\_check-unpublished.mjs
 */
import { scanUnpublished, summarizeSkips } from '../src/output-scan.js';
import { dataPath } from '../src/paths.js';

const outputDir = dataPath('output');
const r = scanUnpublished({ outputDir, onlyToday: false, platform: 'tiktok' });

console.log(`outputDir: ${outputDir}`);
console.log(`\n=== pending（未发布/失败可重试，全部日期）共 ${r.pending.length} 条 ===`);
for (const p of r.pending) {
  console.log(`${p.date} ${p.session.padEnd(9)} ${p.type.padEnd(5)} failed=${p.failed ? 'Y' : '-'} retry=${p.retryable ? 'Y' : '-'}  ${String(p.title).slice(0, 34)}`);
}

console.log(`\n=== items（本轮真正候选）共 ${r.items.length} 条 ===`);
for (const i of r.items) {
  console.log(`${i.date} ${i.session.padEnd(9)} video=${i.hasVideo ? 'Y' : '-'} retry=${i.retry ? 'Y' : '-'}  ${String(i.title).slice(0, 34)}`);
}

console.log(`\n=== 跳过汇总 ===\n${summarizeSkips(r.skipped) || '(无)'}`);
