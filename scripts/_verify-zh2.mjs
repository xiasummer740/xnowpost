import axios from "axios";
const base = "http://127.0.0.1:8000/api/v1";
const env = "INS01";
const nav = async (u) => {
  for (let i = 0; i < 20; i++) {
    const r = await axios.post(`${base}/browser/${env}/page/navigate`, { url: u, wait_until: "load" }, { timeout: 30000, validateStatus: () => true });
    if (r.status === 200) return true;
    await new Promise(x => setTimeout(x, 2000));
  }
  return false;
};
const ev = async (s) => (await axios.post(`${base}/browser/${env}/page/evaluate`, { script: s }, { timeout: 25000, validateStatus: () => true })).data?.result;
const launch = await axios.post(`${base}/browser/${env}/launch?wait=true&focus=true`, null, { timeout: 200000, validateStatus: () => true });
console.log("launch:", launch.status);
await new Promise(r => setTimeout(r, 3000));
const ok = await nav("https://www.instagram.com/?hl=zh-cn");
console.log("导航:", ok ? "成功" : "失败");
await new Promise(r => setTimeout(r, 4000));
const d = await ev("function(){ return document.documentElement.lang + ' | ' + String(document.body?document.body.innerText:'').replace(/\\s+/g,' ').slice(0,150); }");
console.log("页面语言与文字:", d);
