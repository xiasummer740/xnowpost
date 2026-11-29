import { openDB } from "../src/db.js";
import path from "path";
import { resolveDataDir } from "../src/paths.js";
const p = path.join(resolveDataDir(), "data", "analytics.db");
const db = await openDB(p, { readonly: true });
console.log("总行数:", db.all("SELECT COUNT(*) c FROM daily_stats")[0].c);
console.log("\n最近的日期 + 平台:");
for (const r of db.all("SELECT date, platform, COUNT(*) n FROM daily_stats GROUP BY date, platform ORDER BY date DESC LIMIT 8")) {
  console.log(`  ${r.date}  ${r.platform}  ${r.n} 行`);
}
console.log("\n今天的 Ins 行（不限日期）:");
for (const r of db.all("SELECT date, account, platform, metric, value FROM daily_stats WHERE platform='instagram' ORDER BY date DESC LIMIT 10")) {
  console.log(`  ${r.date} ${r.account} ${r.metric}=${r.value}`);
}
db.close();
