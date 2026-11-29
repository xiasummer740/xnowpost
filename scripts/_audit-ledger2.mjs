import fs from "fs-extra";
const f = process.env.APPDATA + "\\xnowpost\\data\\publish-ledger.jsonl";
const rows = fs.readFileSync(f, "utf8").trim().split("\n").map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
const today = rows.filter(r => (r.date || String(r.at||"").slice(0,10)) === "2026-11-14");
console.log(`账本总计 ${rows.length} 条，date=2026-11-14 的 ${today.length} 条：`);
const key = {};
for (const r of today) {
  const k = `${r.env}|${r.session}|${r.title || ""}`;
  key[k] = (key[k] || 0) + 1;
  console.log(`  env=${String(r.env||"?").padEnd(6)} session=${String(r.session||"?").padEnd(10)} date=${r.date||"(无)"} at=${String(r.at||"").slice(0,19)} title=${String(r.title||"").slice(0,24)}`);
}
console.log("\n重复的 env|session|title：");
for (const [k, n] of Object.entries(key)) if (n > 1) console.log(`  ⚠️ ${k} × ${n}`);
