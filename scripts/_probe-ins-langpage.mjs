import axios from "axios";
const base = "http://127.0.0.1:8000/api/v1";
const env = "INS01";
const nav = (u) => axios.post(`${base}/browser/${env}/page/navigate`, { url: u, wait_until: "load" }, { timeout: 60000, validateStatus: () => true });
const ev = async (script) => (await axios.post(`${base}/browser/${env}/page/evaluate`, { script }, { timeout: 25000, validateStatus: () => true })).data?.result;
for (const u of ["https://www.instagram.com/accounts/language/?hl=en", "https://www.instagram.com/accounts/edit/?hl=en"]) {
  await nav(u);
  await new Promise(r => setTimeout(r, 5000));
  const d = await ev("() => { const n=(s)=>String(s||'').replace(/\\s+/g,' ').trim(); const sels=[...document.querySelectorAll('select')].map(s=>({aria:s.getAttribute('aria-label'), val:s.value, opts:[...s.options].slice(0,6).map(o=>o.text)})); return { url: location.href, body: n(document.body?.innerText||'').slice(0,300), sels }; }");
  console.log(`\n=== ${u} ===`);
  console.log("URL:", d?.url);
  console.log("正文:", String(d?.body).slice(0,180));
  console.log("下拉框:", JSON.stringify(d?.sels).slice(0,400));
}
