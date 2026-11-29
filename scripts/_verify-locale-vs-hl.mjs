import axios from "axios";
import { openFoxPage, closeFoxPage } from "../src/collector/foxpw.js";
const base = "http://127.0.0.1:8000/api/v1";
const env = "INS08";
// 1) 指纹语言改回 en-US（和 US IP 一致）
await axios.post(`${base}/browser/${env}/stop`, null, { timeout: 60000, validateStatus: () => true });
await new Promise(r => setTimeout(r, 3000));
const p = await axios.patch(`${base}/profiles/${env}`, { locale: "en-US" }, { timeout: 30000, validateStatus: () => true });
console.log("PATCH locale=en-US:", p.status);

// 2) 用 URL 参数切中文界面，检查 navigator.language 和页面语言
let page = null;
try {
  const o = await openFoxPage(env, process.env.FOXPROFILE_API || "", { minimize: true });
  page = o.page;
  await page.goto("https://www.instagram.com/?hl=zh-cn", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(8000);
  const d = await page.evaluate(() => ({
    navLang: navigator.language,
    navLangs: navigator.languages,
    htmlLang: document.documentElement.lang,
    sample: String(document.body?.innerText || "").replace(/\s+/g, " ").slice(0, 100),
  }));
  console.log("结果:", JSON.stringify(d, null, 2));
  console.log(d.navLang === "en-US" && /zh/.test(d.htmlLang)
    ? "✅ 指纹是 en-US（干净），页面是中文（看得懂）—— 两全"
    : "⚠️ 需要再看：指纹与界面语言的实际取值");
} catch (e) { console.log("❌", e.message); }
finally { if (page) { try { await closeFoxPage(env, process.env.FOXPROFILE_API || ""); } catch {} } }
