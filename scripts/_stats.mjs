/**
 * 查 analytics.db（长表 daily_stats）：每个号每个指标的历史值，
 * 用来判断"播放量全 0"是没采到（没行/全是 --）还是真 0。
 *
 * 用法：node scripts\_stats.mjs [天数]
 */
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import os from 'node:os';

const days = Number(process.argv[2] || 14);
const dbPath = path.join(
  process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'),
  'xnowpost', 'data', 'analytics.db'
);
const db = new DatabaseSync(dbPath, { readOnly: true });

const since = new Date(Date.now() - days * 86400000).toLocaleDateString('sv-SE');

console.log(`=== 近 ${days} 天（since ${since}）各指标覆盖 ===`);
const byMetric = db
  .prepare(
    `select metric, count(*) rows, count(distinct date) days, count(distinct account) accts,
            sum(case when value is null then 1 else 0 end) nulls,
            sum(case when value = 0 then 1 else 0 end) zeros,
            max(value) mx
     from daily_stats where date >= ? group by metric order by rows desc`
  )
  .all(since);
for (const r of byMetric) {
  console.log(`  ${r.metric.padEnd(14)} 行${String(r.rows).padStart(5)} 天${String(r.days).padStart(3)} 号${String(r.accts).padStart(3)} null=${r.nulls} 零=${r.zeros} 最大=${r.mx}`);
}

console.log(`\n=== 每号 views / followers 最新值 ===`);
const envs = db.prepare('select distinct account from daily_stats order by account').all().map((r) => r.account);
console.log('环境数:', envs.length);
for (const env of envs) {
  const get = (metric) =>
    db.prepare('select date, value from daily_stats where account=? and metric=? order by date desc limit 1').get(env, metric);
  const v = get('views');
  const f = get('followers');
  console.log(
    `  ${String(env).padEnd(6)} views=${v ? `${v.value} @${v.date}` : '（无记录）'}  followers=${f ? `${f.value} @${f.date}` : '（无记录）'}`
  );
}

console.log(`\n=== views 非零的记录（全部）===`);
const nz = db.prepare("select date, account, value from daily_stats where metric='views' and value > 0 order by date desc limit 20").all();
if (!nz.length) console.log('  一条都没有 —— 所有 views 记录都是 0 或 null');
else for (const r of nz) console.log(`  ${r.date} ${r.account} views=${r.value}`);

console.log(`\n=== 最近 5 个采集日的指标矩阵 ===`);
const recent = db.prepare('select distinct date from daily_stats order by date desc limit 5').all().map((r) => r.date);
for (const d of recent) {
  const rows = db
    .prepare('select account, metric, value from daily_stats where date=? order by account, metric')
    .all(d);
  const m = {};
  for (const r of rows) {
    m[r.account] = m[r.account] || {};
    m[r.account][r.metric] = r.value;
  }
  console.log(`  ${d}:`);
  for (const a of Object.keys(m)) console.log(`    ${a}: ${JSON.stringify(m[a])}`);
}
db.close();
