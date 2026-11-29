import { openFoxPage, closeFoxPage } from "../src/collector/foxpw.js";
const env = "INS03";
let page = null;
try {
  const opened = await openFoxPage(env, process.env.FOXPROFILE_API || "", { minimize: false });
  page = opened.page;
  for (const url of [
    "https://www.instagram.com/slhldynkhrsny145/",
    "https://www.instagram.com/slhldynkhrsny145/?hl=en",
    "https://www.instagram.com/slhldynkhrsny145/?hl=en&__coig_ufac=1",
  ]) {
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(5000);
    const d = await page.evaluate(() => {
      const header = document.querySelector("main header") || document.querySelector("header");
      const t = String(header?.innerText || "").split("\n").map(s=>s.trim()).filter(Boolean).slice(0, 10);
      return { url: location.href, lang: navigator.language, lines: t };
    });
    console.log(`\n${url}`);
    console.log(`  redirected: ${d.url}`);
    console.log(`  navigator.language: ${d.lang}`);
    console.log(`  行: ${d.lines.join(" | ")}`);
  }
} finally {
  if (page) { try { await closeFoxPage(env, process.env.FOXPROFILE_API || ""); } catch {} }
}
