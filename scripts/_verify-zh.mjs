import axios from "axios";
const base = "http://127.0.0.1:8000/api/v1";
const env = "INS01";
const ev = async (s) => (await axios.post(`${base}/browser/${env}/page/evaluate`, { script: s }, { timeout: 30000, validateStatus: () => true })).data;
// 用 hl=zh-cn 打开，确认界面中文
await axios.post(`${base}/browser/${env}/page/navigate`, { url: "https://www.instagram.com/?hl=zh-cn", wait_until: "load" }, { timeout: 60000, validateStatus: () => true });
await new Promise(r => setTimeout(r, 6000));
const d = await ev("function(){ var t = document.documentElement.lang; var b = String(document.body ? document.body.innerText : '').replace(/\\s+/g,' ').slice(0,120); return t + ' | ' + b; }");
console.log("结果:", JSON.stringify(d).slice(0, 300));
