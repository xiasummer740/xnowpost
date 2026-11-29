import { openFoxPage, closeFoxPage } from "../src/collector/foxpw.js";
const env = "INS02";
let page = null;
try {
  const o = await openFoxPage(env, process.env.FOXPROFILE_API || "", { minimize: true });
  page = o.page;
  await page.goto("https://www.instagram.com/?hl=zh-cn", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(6000);
  const d = await page.evaluate(() => {
    const ls = {};
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (/lang|locale|i18n|coig/i.test(k)) ls[k] = String(localStorage.getItem(k)).slice(0, 60);
    }
    return {
      lang: document.documentElement.lang,
      cookie: document.cookie,
      lsKeys: Object.keys(localStorage).length,
      ls,
    };
  });
  console.log("html lang:", d.lang);
  console.log("cookie:", String(d.cookie).slice(0, 400));
  console.log("localStorage 键数:", d.lsKeys);
  console.log("语言相关 localStorage:", JSON.stringify(d.ls));
} catch (e) { console.log("❌", e.message); }
finally { if (page) { try { await closeFoxPage(env, process.env.FOXPROFILE_API || ""); } catch {} } }
