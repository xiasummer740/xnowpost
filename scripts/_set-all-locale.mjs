import axios from "axios";
const base = "http://127.0.0.1:8000/api/v1";
const list = await axios.get(`${base}/profiles`, { timeout: 15000, validateStatus: () => true });
const profiles = list.data?.profiles || [];
console.log(`共 ${profiles.length} 个环境`);
for (const p of profiles) {
  const cur = String(p.locale || "");
  if (cur === "zh-CN") { console.log(`  ${p.name}: 已是 zh-CN`); continue; }
  const r = await axios.patch(`${base}/profiles/${p.name}`, { locale: "zh-CN" }, { timeout: 30000, validateStatus: () => true });
  console.log(`  ${p.name}: ${cur || "(自动)"} → zh-CN  ${r.status < 400 ? "✅" : "❌ " + r.status}`);
}
const after = await axios.get(`${base}/profiles`, { timeout: 15000, validateStatus: () => true });
const bad = (after.data?.profiles || []).filter(p => String(p.locale||"") !== "zh-CN");
console.log(`\n核对：${bad.length === 0 ? "全部 zh-CN ✅" : "还有 " + bad.map(p=>p.name).join(",") + " 没改"}`);
