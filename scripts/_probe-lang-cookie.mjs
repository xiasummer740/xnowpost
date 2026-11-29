import axios from "axios";
const base = "http://127.0.0.1:8000/api/v1";
const env = "INS01";
const ev = async (script) => (await axios.post(`${base}/browser/${env}/page/evaluate`, { script }, { timeout: 25000, validateStatus: () => true })).data?.result;
// 先按西语打开，记录 cookie/localStorage
await axios.post(`${base}/browser/${env}/page/navigate`, { url: "https://www.instagram.com/", wait_until: "load" }, { timeout: 60000, validateStatus: () => true });
await new Promise(r => setTimeout(r, 5000));
const before = await ev("() => ({ lang: document.documentElement.lang, cookies: document.cookie, ls: Object.keys(localStorage).filter(k=>/lang|locale|i18n/i.test(k)).map(k=>k+'='+localStorage.getItem(k)) })");
console.log("改之前:", JSON.stringify(before).slice(0, 400));
// 带 hl 打开
await axios.post(`${base}/browser/${env}/page/navigate`, { url: "https://www.instagram.com/?hl=zh-cn", wait_until: "load" }, { timeout: 60000, validateStatus: () => true });
await new Promise(r => setTimeout(r, 5000));
const after = await ev("() => ({ lang: document.documentElement.lang, cookies: document.cookie, ls: Object.keys(localStorage).filter(k=>/lang|locale|i18n/i.test(k)).map(k=>k+'='+localStorage.getItem(k)) })");
console.log("改之后:", JSON.stringify(after).slice(0, 400));
