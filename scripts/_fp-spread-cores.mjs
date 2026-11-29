/** 一次性：把 16 个环境的 navigator.hardwareConcurrency 铺开成不同值。
 *
 *  为什么：现在 16 个环境实际读出来全是 12（宿主核数），因为 runner.py 没开
 *  pin_cpu_cores，camoufox 的 fix_hardware_concurrency 会丢弃指纹值改报宿主核数。
 *  runner.py 已改（pin_cpu_cores: True），指纹里的值现在会生效。
 *
 *  分配约束（来自 camoufox/fingerprints.py）：
 *   - 必须在 PLAUSIBLE_CORE_COUNTS = (4,6,8,10,12,14,16,18,20,22,24,28,32) 里，
 *     否则会被 snap 到表内最接近的较小值；
 *   - 必须 <= 宿主核数（12），否则 min(drawn, host) 削顶 —— 所以不用 14/16+；
 *   - 12 也能用：pin() 里 count>=12 会跳过实际绑核，但报告值仍保留 12，
 *     宿主就是 12，报告的与可测量的都是 12，自洽。
 *
 *  只改 navigator.hardwareConcurrency 一个字段，其余（含 screen/window）一字不动。
 *  用法：node scripts/_fp-spread-cores.mjs [--dry-run]
 */
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const BASE = 'E:\\software\\FoxProfile\\camoufox_data';
const DRY = process.argv.includes('--dry-run');

// 6/8/10/12 各 4 个，顺序刻意交替 —— 相邻号（TK01→TK02→TK03…）不能连续落在同一个核数上，
// 否则同一平台的号会形成"号段 → 核数"的规律，比全同更容易被串起来。
const POOL = [6, 8, 10, 12, 8, 6, 10, 12, 8, 6, 10, 12, 8, 10, 6, 12];

const envs = readdirSync(BASE, { withFileTypes: true })
  .filter((d) => d.isDirectory() && /^[A-Z]{2,5}\d+$/.test(d.name))
  .map((d) => d.name)
  .sort();

if (envs.length !== POOL.length) {
  console.error(`环境数 ${envs.length} 与分配池 ${POOL.length} 不一致，中止`);
  process.exit(1);
}

// 打散：同一平台的号不要都挤在同一个核数上，用固定规则保证可复现
const order = [...envs].sort((a, b) => (a.replace(/\d+$/, '') < b.replace(/\d+$/, '') ? -1 : 1));
const assignments = [];
let k = 0;
for (const env of order) {
  const cores = POOL[k % POOL.length];
  k++;
  assignments.push({ env, cores });
}

console.log(`模式: ${DRY ? '演练（不写盘）' : '写盘'}\n`);
console.log('env    cores  before');
console.log('-----  -----  ------');
let changed = 0;
for (const { env, cores } of assignments) {
  const p = join(BASE, env, 'fingerprint.json');
  if (!existsSync(p)) {
    console.log(`${env.padEnd(6)} SKIP   （没有 fingerprint.json）`);
    continue;
  }
  const raw = readFileSync(p, 'utf8');
  const doc = JSON.parse(raw);
  const fp = doc.fingerprint;
  if (!fp || !fp.navigator) {
    console.log(`${env.padEnd(6)} SKIP   （结构不认识）`);
    continue;
  }
  const before = fp.navigator.hardwareConcurrency;
  console.log(`${env.padEnd(6)} ${String(cores).padEnd(6)} ${before}`);
  if (before !== cores) {
    fp.navigator.hardwareConcurrency = cores;
    changed++;
    if (!DRY) writeFileSync(p, JSON.stringify(doc, null, 2), 'utf8');
  }
}
console.log(`\n改动 ${changed} 个${DRY ? '（演练，未写盘）' : ''}`);

// 复核：读回来确认
if (!DRY) {
  console.log('\n=== 复核（重新读盘） ===');
  const counts = {};
  for (const { env } of assignments) {
    const fp = JSON.parse(readFileSync(join(BASE, env, 'fingerprint.json'), 'utf8')).fingerprint;
    const c = fp.navigator.hardwareConcurrency;
    counts[c] = (counts[c] || 0) + 1;
  }
  console.log('核数分布:', JSON.stringify(counts));
  console.log(`取值个数: ${Object.keys(counts).length}（1 = 全同，仍是问题）`);
}
