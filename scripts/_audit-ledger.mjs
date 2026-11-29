import fs from "fs-extra";
import path from "path";
const D = process.env.APPDATA + "\\xnowpost";
const led = fs.readFileSync(path.join(D, "data", "publish-ledger.jsonl"), "utf8").trim().split("\n")
  .map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean)
  .filter(j => String(j.at || "").startsWith("2026-11-13T16") || String(j.at||"").startsWith("2026-11-14T"));
console.log(`近两天发布账本 ${led.length} 条：`);
const byTitle = {};
for (const j of led) {
  const t = String(j.title || j.session || "?").slice(0, 30);
  byTitle[t] = (byTitle[t] || 0) + 1;
  console.log(`  ${j.env || "?"} ${String(j.platform||"").padEnd(9)} ${t}  ${j.url ? "有链接" : "无链接"}`);
}
console.log("\n标题重复计数：");
for (const [t, n] of Object.entries(byTitle)) if (n > 1) console.log(`  ⚠️ "${t}" × ${n}`);
