import axios from "axios";
const base = "http://127.0.0.1:8000/api/v1";
const env = "INS01";
// 用 evaluate 读界面文字（这是最可靠的）
const ev = await axios.post(`${base}/browser/${env}/page/evaluate`, {
  script: "() => { const n = (s)=>String(s||'').replace(/\\s+/g,' ').trim(); return { url: location.href, lang: document.documentElement.lang, body: n(document.body?.innerText||'').slice(0,400) }; }",
}, { timeout: 25000, validateStatus: () => true });
console.log(JSON.stringify(ev.data, null, 2).slice(0, 900));
