import axios from "axios";
const base = "http://127.0.0.1:8000/api/v1";
const env = "INS01";
const want = "https://www.instagram.com/";
let navOk = false, lastErr = "";
for (let attempt = 1; attempt <= 30; attempt++) {
  const nr = await axios.post(`${base}/browser/${env}/page/navigate`, { url: want, wait_until: "load" }, { timeout: 30000, validateStatus: () => true });
  if (nr.status === 200) { console.log(`第 ${attempt} 次尝试: ✅ 200`); navOk = true; break; }
  lastErr = `HTTP ${nr.status} ${nr.data?.detail || ""}`.trim();
  if (attempt % 5 === 0 || attempt === 1) console.log(`第 ${attempt} 次: ${lastErr}`);
  await new Promise(r => setTimeout(r, 2000));
}
if (!navOk) { console.log("❌ 60 秒内没就绪:", lastErr); process.exit(1); }
await new Promise(r => setTimeout(r, 2500));
const u = await axios.post(`${base}/browser/${env}/page/pw`, { chain: [{ m: "url" }] }, { timeout: 20000, validateStatus: () => true });
console.log("导航后 URL:", u.data?.result || JSON.stringify(u.data).slice(0,120));
const t = await axios.post(`${base}/browser/${env}/page/pw`, { chain: [{ m: "title" }] }, { timeout: 20000, validateStatus: () => true });
console.log("页面标题:", t.data?.result || "?");
