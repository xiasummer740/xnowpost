import axios from "axios";
const base = "http://127.0.0.1:8000/api/v1";
const env = "INS02";
// 故意不带 hl 参数
for (let i = 0; i < 20; i++) {
  const r = await axios.post(`${base}/browser/${env}/page/navigate`, { url: "https://www.instagram.com/", wait_until: "load" }, { timeout: 30000, validateStatus: () => true });
  if (r.status === 200) break;
  await new Promise(x => setTimeout(x, 2000));
}
await new Promise(r => setTimeout(r, 6000));
const d = (await axios.post(`${base}/browser/${env}/page/evaluate`, {
  script: "function(){ return document.documentElement.lang + '|' + String(document.body?document.body.innerText:'').replace(/\\s+/g,' ').slice(0,200); }",
}, { timeout: 25000, validateStatus: () => true })).data?.result;
console.log("结果:", d);
