import axios from "axios";
const base = "http://127.0.0.1:8000/api/v1";
const list = (await axios.get(`${base}/profiles`, { timeout: 15000, validateStatus: () => true })).data?.profiles || [];
console.log(`共 ${list.length} 个环境\n`);
let changed = 0, skipped = 0;
for (const p of list) {
  const cur = String(p.locale || "");
  if (cur === "en-US") { skipped++; continue; }
  const r = await axios.patch(`${base}/profiles/${p.name}`, { locale: "en-US" }, { timeout: 30000, validateStatus: () => true });
  if (r.status < 400) { changed++; console.log(`  ${p.name.padEnd(7)} ${cur || "(自动)"} → en-US`); }
  else console.log(`  ${p.name.padEnd(7)} ❌ ${r.status}`);
}
console.log(`\n改了 ${changed} 个，本来就是 en-US 的 ${skipped} 个`);
const after = (await axios.get(`${base}/profiles`, { timeout: 15000, validateStatus: () => true })).data?.profiles || [];
const bad = after.filter(p => String(p.locale||"") !== "en-US");
console.log(bad.length ? `⚠️ 还有 ${bad.map(p=>p.name).join(",")} 不是 en-US` : "✅ 全部 en-US（和 US 出口 IP 一致）");
