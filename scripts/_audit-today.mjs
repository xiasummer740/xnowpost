/**
 * 一次性审计脚本：今天所有任务的落地数据核对（analytics.db / 发布标记 / 采集证据）。
 * 用法：$env:XNOWPOST_DATA_DIR="$env:APPDATA\xnowpost"; node scripts\_audit-today.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const DATA = process.env.XNOWPOST_DATA_DIR || path.join(process.env.APPDATA || '', 'xnowpost');
const today = new Date().toLocaleDateString('sv-SE');

const db = new DatabaseSync(path.join(DATA, 'data', 'analytics.db'));
const cols = db.prepare('select * from stats limit 1').all();
console.log('stats 字段:', cols.length ? Object.keys(cols[0]).join(',') : '(空表)');
const byPlat = db.prepare('select platform, count(*) as n from stats where date = ? group by platform').all(today);
console.log('今天按平台入库行数:', JSON.stringify(byPlat));
const perAcc = db.prepare('select date, platform, account, followers, following, total_likes, views from stats where date = ? order by platform, account').all(today);
console.log(`今天逐号（${perAcc.length} 行）:`);
for (const r of perAcc) console.log('  ', JSON.stringify(r));

// 今天发布：会话目录里的 .published* 标记
const dayDir = path.join(DATA, 'output', today);
let published = [];
if (fs.existsSync(dayDir)) {
  for (const d of fs.readdirSync(dayDir)) {
    const p = path.join(dayDir, d);
    if (!fs.statSync(p).isDirectory()) continue;
    const markers = fs.readdirSync(p).filter((f) => f.startsWith('.published'));
    for (const m of markers) {
      let j = {};
      try { j = JSON.parse(fs.readFileSync(path.join(p, m), 'utf-8')); } catch { j = {}; }
      published.push({ session: d, marker: m, confirmed: j.confirmed, url: String(j.url || '').slice(0, 50), at: j.publishedAt });
    }
  }
}
console.log(`今天发布标记 ${published.length} 条:`);
for (const r of published) console.log('  ', JSON.stringify(r));

// 发布账本
const ledger = path.join(DATA, 'data', 'publish-ledger.jsonl');
if (fs.existsSync(ledger)) {
  const lines = fs.readFileSync(ledger, 'utf-8').trim().split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  const todays = lines.filter((l) => String(l.at || l.publishedAt || '').startsWith(today));
  console.log(`发布账本今天 ${todays.length} 条:`);
  for (const r of todays) console.log('  ', JSON.stringify({ env: r.env, platform: r.platform, session: r.session, url: String(r.url || '').slice(0, 50), at: r.at || r.publishedAt }));
}
