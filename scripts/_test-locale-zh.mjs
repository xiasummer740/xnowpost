import axios from "axios";
import fs from "fs-extra";
const base = "http://127.0.0.1:8000/api/v1";
const env = "INS02";
const fp = `E:/software/FoxProfile/camoufox_data/${env}/fingerprint.json`;
const readLocale = () => {
  const raw = fs.readFileSync(fp, "utf8");
  const m = raw.match(/"locale"\s*:\s*"([^"]*)"/);
  return m ? m[1] : "?";
};
const stop = () => axios.post(`${base}/browser/${env}/stop`, null, { timeout: 60000, validateStatus: () => true });
await stop();
await new Promise(r => setTimeout(r, 3000));
console.log("改前 locale:", readLocale());
let raw = fs.readFileSync(fp, "utf8");
fs.copyFileSync(fp, fp + ".bak-locale");
raw = raw.replace(/"locale"\s*:\s*"[^"]*"/, '"locale": "zh-CN"');
fs.writeFileSync(fp, raw, "utf8");
console.log("已写入 zh-CN:", readLocale());
// 启动
const l = await axios.post(`${base}/browser/${env}/launch?wait=true&focus=true`, null, { timeout: 200000, validateStatus: () => true });
console.log("launch:", l.status);
await new Promise(r => setTimeout(r, 8000));
console.log("启动后 locale:", readLocale(), readLocale() === "zh-CN" ? "✓ 保持住了" : "❌ 被 Camoufox 改回");
