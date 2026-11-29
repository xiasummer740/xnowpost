/** 一次性：今天有哪些平台的采集数据入库、YouTube/Ins 有没有行。 */
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const DATA = process.env.XNOWPOST_DATA_DIR || path.join(process.env.APPDATA || '', 'xnowpost');
const today = new Date().toLocaleDateString('sv-SE');
const db = new DatabaseSync(path.join(DATA, 'data', 'analytics.db'));

const cols = db.prepare('select * from daily_stats limit 1').all();
console.log('daily_stats 字段:', cols.length ? Object.keys(cols[0]).join(', ') : '(空)');

const byPlat = db.prepare('select platform, count(*) as n from daily_stats where date = ? group by platform').all(today);
console.log('今天按平台:', JSON.stringify(byPlat));

const rows = db.prepare('select date, platform, account, followers, following, total_likes, views from daily_stats where date = ? order by platform, account').all(today);
console.log(`今天逐号 ${rows.length} 行:`);
for (const r of rows) console.log('  ', JSON.stringify(r));

const recent = db.prepare('select distinct date from daily_stats order by date desc limit 4').all();
console.log('最近有数据的日期:', recent.map((r) => r.date).join(', '));
