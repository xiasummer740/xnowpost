import { openDB } from "../src/db.js";
import path from "path";
import { resolveDataDir } from "../src/paths.js";
const db = await openDB(path.join(resolveDataDir(), "data", "analytics.db"), { readonly: true });
const today = new Date().toLocaleDateString("sv-SE");
console.log("今天的 Ins 行:");
for (const r of db.all("SELECT account, metric, value FROM daily_stats WHERE date = ? AND platform = 'instagram' ORDER BY account, metric", [today])) {
  console.log(`  ${r.account}: ${r.metric} = ${r.value}`);
}
db.close();
