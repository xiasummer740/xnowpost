import axios from "axios";
const base = "http://127.0.0.1:8000/api/v1";
const env = "INS01";
const post = (p, body) => axios.post(`${base}/browser/${env}/page/pw`, { chain: body }, { timeout: 30000, validateStatus: () => true });
// 1) 带 hl 参数打开
await axios.post(`${base}/browser/${env}/page/navigate`, { url: "https://www.instagram.com/?hl=zh-cn", wait_until: "load" }, { timeout: 60000, validateStatus: () => true });
await new Promise(r => setTimeout(r, 4000));
let t = await post("pw", [{ m: "title" }]);
console.log("标题:", t.data?.result);
// 2) 读页面顶部导航文字（看是中文还是英文）
const txt = await axios.post(`${base}/browser/${env}/page/text`, { max_chars: 400 }, { timeout: 20000, validateStatus: () => true });
const body = String(txt.data?.text || txt.data?.result || JSON.stringify(txt.data)).slice(0, 300);
console.log("页面文字前 300:", body.replace(/\s+/g, " "));
