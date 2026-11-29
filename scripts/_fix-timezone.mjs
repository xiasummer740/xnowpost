import axios from "axios";
const base = "http://127.0.0.1:8000/api/v1";
const list = (await axios.get(`${base}/profiles`, { timeout: 15000 })).data.profiles;
const need = list.filter(p => !p.timezone);
console.log(`时区为 null 的环境 ${need.length} 个：${need.map(p => p.name).join(", ")}`);
if (!need.length) { console.log("都已设置，无需处理"); process.exit(0); }
// 按各自出口 IP 地区设时区（目前都是 US → America/Los_Angeles）
for (const p of need) {
  const r = await axios.patch(`${base}/profiles/${p.name}`, { timezone: "America/Los_Angeles" }, { timeout: 30000, validateStatus: () => true });
  console.log(`  ${p.name.padEnd(7)} timezone → America/Los_Angeles  HTTP ${r.status}`);
}
const after = (await axios.get(`${base}/profiles`, { timeout: 15000 })).data.profiles;
const bad = after.filter(p => !p.timezone);
console.log(bad.length ? `\n⚠️ 还有 ${bad.map(p => p.name).join(",")} 没设上` : `\n✅ 全部 ${after.length} 个环境都有时区了`);
