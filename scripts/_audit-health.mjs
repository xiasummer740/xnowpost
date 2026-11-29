/**
 * 一次性体检脚本：采集证据 / analytics.db / 养号历史 / 各平台队列积压。
 * 用法：$env:XNOWPOST_DATA_DIR="$env:APPDATA\xnowpost"; node scripts\_audit-health.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { scanUnpublished } from '../src/output-scan.js';
import { resolveDataDir } from '../src/paths.js';
import { platformKeys } from '../src/platforms/index.js';

const DATA = resolveDataDir();
const OUT = path.join(DATA, 'output');
const log = (m) => console.log(m);

// ① 采集证据（最近 8 天）
const days = fs.existsSync(OUT) ? fs.readdirSync(OUT).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().slice(-8) : [];
log('== 采集证据（最近 8 天） ==');
for (const d of days) {
  const dir = path.join(OUT, d);
  for (const f of fs.readdirSync(dir).filter((x) => /^collect-.*\.json$/.test(x))) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      log(`  ${d} ${f} ok=${j.ok} total=${j.total} collected=${j.collected} insufficient=${j.insufficient} failures=${(j.failures || []).length}`);
    } catch { /* ignore */ }
  }
}

// ② analytics.db
const dbFile = path.join(DATA, 'data', 'analytics.db');
if (fs.existsSync(dbFile)) {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    const rows = db.prepare('SELECT date, COUNT(*) AS n FROM daily_stats GROUP BY date ORDER BY date DESC LIMIT 6').all();
    log(`== analytics.db 最近日期 == ${JSON.stringify(rows)}`);
    const latest = rows[0]?.date;
    if (latest) {
      const plat = db.prepare('SELECT platform, COUNT(*) AS n FROM daily_stats WHERE date = ? GROUP BY platform').all(latest);
      log(`   最新一天（${latest}）按平台: ${JSON.stringify(plat)}`);
    }
  } finally { db.close(); }
}

// ③ 养号历史 ok/失败
const wdir = path.join(DATA, 'data', 'warmup');
const wfiles = fs.existsSync(wdir) ? fs.readdirSync(wdir).filter((f) => f.endsWith('.json')) : [];
let ok = 0; let bad = 0; const badByPlat = {};
for (const f of wfiles) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(wdir, f), 'utf8'));
    const list = Array.isArray(j.results) ? j.results : (Array.isArray(j.sessions) ? j.sessions : []);
    for (const r of list) {
      if (r.ok) ok++;
      else {
        bad++;
        const p = j.platform || (String(r.env || '').startsWith('INS') ? 'instagram' : 'tiktok');
        badByPlat[p] = (badByPlat[p] || 0) + 1;
      }
    }
  } catch { /* ignore */ }
}
log(`== 养号历史 == ok=${ok} bad=${bad} ${JSON.stringify(badByPlat)}`);

// ④ 各平台待发积压
const today = new Date().toLocaleDateString('sv-SE');
log('== 各平台待发（今天范围内） ==');
for (const p of platformKeys()) {
  try {
    const r = scanUnpublished({ outputDir: OUT, today, onlyToday: true, maxCount: 0, platform: p });
    log(`  ${p}: 候选 ${(r.items || []).length} / 未发 ${(r.pending || []).length} / 跳过 ${(r.skipped || []).length}`);
  } catch (e) {
    log(`  ${p}: 扫描失败 ${String(e.message || e).slice(0, 60)}`);
  }
}

// ⑤ 配置/环境/定时任务覆盖
const cfg = JSON.parse(fs.readFileSync(path.join(DATA, 'config', 'user.json'), 'utf8'));
const accounts = Array.isArray(cfg.accounts) ? cfg.accounts : [];
const byPlat = accounts.reduce((m, a) => { const p = a.platform || 'tiktok'; m[p] = (m[p] || 0) + 1; return m; }, {});
log(`== 账号按平台 == ${JSON.stringify(byPlat)}`);
const schedFile = path.join(DATA, 'config', 'schedule.json');
if (fs.existsSync(schedFile)) {
  const jobs = JSON.parse(fs.readFileSync(schedFile, 'utf8'));
  log('== 定时任务 ==');
  for (const j of jobs) log(`  ${j.time} ${j.mode} ${j.platform || ''} enabled=${j.enabled !== false} accounts=${j.warmupAccounts || j.collectAccounts || j.account || '-'}`);
}
