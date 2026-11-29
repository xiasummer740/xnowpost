import { DatabaseSync } from "node:sqlite";
try {
  const db = new DatabaseSync(process.env.APPDATA + "\\xnowpost\\data\\analytics.db", { readOnly: true });
  const rows = db.prepare("SELECT date, COUNT(*) n FROM stats GROUP BY date ORDER BY date DESC LIMIT 5").all();
  console.log("  最近有数据的日期:");
  for (const r of rows) console.log(`    ${r.date}  ${r.n} 条`);
  db.close();
} catch (e) { console.log("  读不了:", e.message); }
