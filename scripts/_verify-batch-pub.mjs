import fs from "fs-extra";
import path from "path";
import { resolveDataDir } from "../src/paths.js";
const D = resolveDataDir();
const led = fs.readFileSync(path.join(D, "data", "publish-ledger.jsonl"), "utf8").trim().split("\n")
  .map(l => { try { return JSON.parse(l); } catch { return null; } })
  .filter(Boolean)
  .filter(j => String(j.platform||"") === "instagram" && String(j.at||"").startsWith("2026-11-13T16") || String(j.platform||"") === "instagram" && String(j.at||"").startsWith("2026-11-13T17"));
console.log(`今天（UTC 16-17 点 = 北京 00-01 点）的 Ins 发布记录 ${led.length} 条：`);
for (const j of led) {
  const ok = j.confirmed ? "✅" : "⚠️";
  console.log(`  ${ok} ${j.env.padEnd(6)} ${String(j.session||"").padEnd(10)} ${j.url || "(无链接)"}`);
}
