import { DatabaseSync } from "node:sqlite";
const f = process.env.APPDATA + "\\xnowpost\\data\\analytics.db";
const db = new DatabaseSync(f, { readOnly: true });
const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
console.log("表:", tables.map(t => t.name).join(", "));
for (const t of tables) {
  try {
    const n = db.prepare(`SELECT COUNT(*) c FROM "${t.name}"`).get();
    console.log(`  ${t.name}: ${n.c} 行`);
  } catch (e) { console.log(`  ${t.name}: 读不了 ${e.message}`); }
}
// 找有 date 字段的表，看最近日期
for (const t of tables) {
  try {
    const cols = db.prepare(`PRAGMA table_info("${t.name}")`).all().map(c => c.name);
    if (!cols.includes("date")) continue;
    const rows = db.prepare(`SELECT date, COUNT(*) n FROM "${t.name}" GROUP BY date ORDER BY date DESC LIMIT 4`).all();
    console.log(`\n${t.name} 最近日期:`);
    for (const r of rows) console.log(`  ${r.date}  ${r.n} 条`);
  } catch { /* ignore */ }
}
db.close();
