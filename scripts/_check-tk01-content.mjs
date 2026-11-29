import { openFoxPage, closeFoxPage } from "../src/collector/foxpw.js";
const ENV = "TK01";
let o = null;
try {
  o = await openFoxPage(ENV, process.env.FOXPROFILE_API || "", { minimize: true });
  const page = o.page;
  // 直接读 Studio 内容页（已登录态）
  await page.goto("https://www.tiktok.com/tiktokstudio/content?lang=en", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(12000);
  const rows = await page.evaluate(() => {
    const t = document.body.innerText || "";
    // 抓前 800 字，足够看到最新的几条
    return {
      url: location.href,
      head: t.replace(/\s+/g, " ").slice(0, 800),
    };
  }).catch(e => ({ err: e.message }));
  console.log("URL:", rows.url);
  console.log("页面文字（前 800 字）:");
  console.log(String(rows.head || rows.err || "").slice(0, 800));
} catch (e) { console.log("❌", e.message); }
finally { if (o) { try { await closeFoxPage(ENV, process.env.FOXPROFILE_API || ""); } catch {} } }
