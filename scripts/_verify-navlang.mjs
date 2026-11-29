import axios from "axios";
const base = "http://127.0.0.1:8000/api/v1";
const env = "INS02";
const d = (await axios.post(`${base}/browser/${env}/page/evaluate`, {
  script: "function(){ return { navLang: navigator.language, navLangs: navigator.languages, htmlLang: document.documentElement.lang, tz: Intl.DateTimeFormat().resolvedOptions().timeZone }; }",
}, { timeout: 25000, validateStatus: () => true })).data?.result;
console.log("浏览器实际语言:", JSON.stringify(d, null, 2));
