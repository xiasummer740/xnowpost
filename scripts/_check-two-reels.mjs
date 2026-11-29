import { openFoxPage, closeFoxPage } from "../src/collector/foxpw.js";
const env = "INS03";
let page = null;
try {
  const o = await openFoxPage(env, process.env.FOXPROFILE_API||"", { minimize: true });
  page = o.page;
  for (const code of ["Dfq6NceN3dg", "Dfq3Kg6tqn5"]) {
    await page.goto(`https://www.instagram.com/reel/${code}/?hl=en`, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(4000);
    const body = await page.evaluate(() => String(document.body?.innerText||"").replace(/\s+/g," ").slice(0,150)).catch(()=>"");
    const gone = /isn't available|page could not|couldn't load|removed/i.test(body);
    console.log(`${code}: ${gone ? "❌ 已被删" : "✅ 还在"} | ${body.slice(0,80)}`);
  }
} finally { if (page) { try { await closeFoxPage(env, process.env.FOXPROFILE_API||""); } catch {} } }
