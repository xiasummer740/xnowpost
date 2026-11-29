import axios from "axios";
const base = "http://127.0.0.1:8000/api/v1";
const env = "INS02";
const stop = () => axios.post(`${base}/browser/${env}/stop`, null, { timeout: 60000, validateStatus: () => true });
const launch = () => axios.post(`${base}/browser/${env}/launch?wait=true&focus=true`, null, { timeout: 200000, validateStatus: () => true });

await stop();
await new Promise(r => setTimeout(r, 3000));

// 改 profile 的 locale
const p = await axios.patch(`${base}/profiles/${env}`, { locale: "zh-CN" }, { timeout: 30000, validateStatus: () => true });
console.log("PATCH locale:", p.status, JSON.stringify(p.data).slice(0, 200));

// 确认列表里的值
const list = await axios.get(`${base}/profiles`, { timeout: 15000, validateStatus: () => true });
const me = (list.data?.profiles || []).find((x) => x.name === env);
console.log("profile 现在:", JSON.stringify({ locale: me?.locale, timezone: me?.timezone }));

// 重启浏览器
await launch();
await new Promise(r => setTimeout(r, 9000));

// 验证浏览器实际语言
for (let i = 0; i < 15; i++) {
  const r = await axios.post(`${base}/browser/${env}/page/navigate`, { url: "https://www.instagram.com/", wait_until: "load" }, { timeout: 30000, validateStatus: () => true });
  if (r.status === 200) break;
  await new Promise(x => setTimeout(x, 2000));
}
await new Promise(r => setTimeout(r, 5000));
const d = (await axios.post(`${base}/browser/${env}/page/evaluate`, {
  script: "function(){ return { navLang: navigator.language, navLangs: navigator.languages, htmlLang: document.documentElement.lang, sample: String(document.body?document.body.innerText:'').replace(/\\s+/g,' ').slice(0,120) }; }",
}, { timeout: 25000, validateStatus: () => true })).data?.result;
console.log("浏览器:", JSON.stringify(d, null, 2));
