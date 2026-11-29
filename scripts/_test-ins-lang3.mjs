import axios from "axios";
const base = "http://127.0.0.1:8000/api/v1";
const env = "INS01";
const readLang = async (label) => {
  const ev = await axios.post(`${base}/browser/${env}/page/evaluate`, {
    script: "() => { const t=document.documentElement.lang; const b=String(document.body?.innerText||'').slice(0,120).replace(/\\s+/g,' '); return { t, b }; }",
  }, { timeout: 25000, validateStatus: () => true });
  console.log(`${label}: lang=${ev.data?.result?.t} | ${String(ev.data?.result?.b).slice(0,90)}`);
};
// 不带 hl 参数再打开，看是否记住中文
await axios.post(`${base}/browser/${env}/page/navigate`, { url: "https://www.instagram.com/", wait_until: "load" }, { timeout: 60000, validateStatus: () => true });
await new Promise(r => setTimeout(r, 5000));
await readLang("不带参数打开");
