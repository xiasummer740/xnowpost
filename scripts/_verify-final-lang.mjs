import { openFoxPage, closeFoxPage } from "../src/collector/foxpw.js";
const env = "INS09";
let page = null;
try {
  const o = await openFoxPage(env, process.env.FOXPROFILE_API || "", { minimize: true });
  page = o.page;
  // 模拟用户点「启动」看到的页面（HOME_URL 带的参数）
  await page.goto("https://www.instagram.com/?hl=zh-cn", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(8000);
  const d = await page.evaluate(() => ({
    navLang: navigator.language,
    navLangs: navigator.languages,
    htmlLang: document.documentElement.lang,
    sample: String(document.body?.innerText || "").replace(/\s+/g, " ").slice(0, 90),
  }));
  console.log(`指纹语言: ${d.navLang} (${d.navLangs.join(",")})`);
  console.log(`页面语言: ${d.htmlLang}`);
  console.log(`页面文字: ${d.sample}`);
  console.log(d.navLang === "en-US" && /zh/.test(d.htmlLang) ? "\n✅ 指纹干净 + 界面中文" : "\n⚠️ 检查取值");
} catch (e) { console.log("❌", e.message); }
finally { if (page) { try { await closeFoxPage(env, process.env.FOXPROFILE_API || ""); } catch {} } }
