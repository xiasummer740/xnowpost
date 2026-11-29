import { openDB } from "../src/db.js";
import path from "path";
import fs from "fs-extra";
import { resolveDataDir } from "../src/paths.js";
const DATA = resolveDataDir();
const db = await openDB(path.join(DATA, "data", "analytics.db"), { readonly: true });
const today = new Date().toLocaleDateString("sv-SE");
console.log("① 库里今天的 Ins 行:");
for (const r of db.all("SELECT account, metric, value FROM daily_stats WHERE date = ? AND platform = 'instagram' ORDER BY account, metric", [today])) {
  console.log(`   ${r.account}: ${r.metric} = ${r.value}`);
}
db.close();
console.log("\n② 账本最后 3 条:");
const led = fs.readFileSync(path.join(DATA, "data", "publish-ledger.jsonl"), "utf8").trim().split("\n").slice(-3);
for (const l of led) { const j = JSON.parse(l); console.log(`   ${j.at} | ${j.platform} | ${j.env} | ${j.session} | confirmed=${j.confirmed}`); }
console.log("\n③ 今天的会话与标记:");
const dayDir = path.join(DATA, "output", today);
for (const s of fs.readdirSync(dayDir).filter(x=>/^p[am]_\d+/.test(x)).sort().slice(-6)) {
  const files = fs.readdirSync(path.join(dayDir, s));
  const marks = files.filter(f=>f.startsWith(".published"));
  const hasMp4 = files.some(f=>f.endsWith(".mp4"));
  const hasPic = files.some(f=>/^p1_0\d\.png$/.test(f));
  console.log(`   ${s}: ${hasMp4?"video":hasPic?"post":"text"} | 标记: ${marks.join(",")||"无"}`);
}
console.log("\n④ 养号证据:");
for (const f of fs.readdirSync(path.join(DATA, "data", "warmup")).filter(x=>x.includes("instagram")&&x.startsWith(today)).sort()) {
  const j = fs.readJsonSync(path.join(DATA,"data","warmup",f));
  const r = (j.results||[])[0]||{};
  console.log(`   ${f}: env=${r.env||"?"} ok=${r.ok} videos=${r.videos} likes=${r.likes} follows=${r.follows}`);
}
