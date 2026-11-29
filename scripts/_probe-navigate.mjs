import axios from "axios";
const base = "http://127.0.0.1:8000/api/v1";
const env = "INS01";
async function tryReq(name, fn) {
  try { const r = await fn(); console.log(`✅ ${name}: ${r.status} ${JSON.stringify(r.data).slice(0,160)}`); }
  catch (e) { console.log(`❌ ${name}: ${e.response?.status || ""} ${e.response?.data?.detail || e.message}`); }
}
// 1) 环境在跑吗
await tryReq("GET /browser", () => axios.get(`${base}/browser`, { timeout: 8000, validateStatus: () => true }));
// 2) 正确端点 navigate
await tryReq("POST /browser/INS01/page/navigate", () => axios.post(`${base}/browser/INS01/page/navigate`, { url: "https://www.instagram.com/", wait_until: "load" }, { timeout: 45000, validateStatus: () => true }));
// 3) 用 pw 链调 url 属性（采集器就是这条路）
await tryReq("POST /browser/INS01/page/pw [{m:url}]", () => axios.post(`${base}/browser/INS01/page/pw`, { chain: [{ m: "url" }] }, { timeout: 20000, validateStatus: () => true }));
