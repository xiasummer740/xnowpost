import axios from "axios";
const base = "http://127.0.0.1:8000/api/v1";
const env = "INS01";
await axios.post(`${base}/browser/${env}/page/navigate`, { url: "https://www.instagram.com/accounts/edit/?hl=en", wait_until: "load" }, { timeout: 60000, validateStatus: () => true });
await new Promise(r => setTimeout(r, 5000));
const d = (await axios.post(`${base}/browser/${env}/page/evaluate`, {
  script: `() => {
    const s = document.querySelector('select[aria-label="Switch Display Language"]');
    if (!s) return { err: 'no select' };
    return { current: s.value, all: [...s.options].map(o => ({ v: o.value, t: o.text })) };
  }`,
}, { timeout: 25000, validateStatus: () => true })).data?.result;
console.log("当前值:", d?.current);
const zh = (d?.all || []).filter(o => /中文|Chinese|zh/i.test(o.t + o.v));
console.log("中文选项:", JSON.stringify(zh));
console.log("总选项数:", (d?.all || []).length);
