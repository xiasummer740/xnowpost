/** 一次性：今天各平台每个指标的覆盖数 + 逐号条数（daily_stats 是 metric-per-row）。 */
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const DATA = process.env.XNOWPOST_DATA_DIR || path.join(process.env.APPDATA || '', 'xnowpost');
const today = new Date().toLocaleDateString('sv-SE');
const db = new DatabaseSync(path.join(DATA, 'data', 'analytics.db'));

const cov = db.prepare('select platform, metric, count(*) as n from daily_stats where date = ? group by platform, metric order by platform, metric').all(today);
console.log('今天 平台/指标 覆盖:');
for (const r of cov) console.log('  ', r.platform, r.metric, r.n);

const accs = db.prepare('select platform, account, count(*) as metrics from daily_stats where date = ? group by platform, account order by platform, account').all(today);
console.log('今天 逐号指标数:');
for (const r of accs) console.log('  ', r.platform, r.account, r.metrics);

const yt = db.prepare("select account, metric, value from daily_stats where date = ? and platform = 'youtube'").all(today);
console.log('YouTube 明细:', JSON.stringify(yt));
