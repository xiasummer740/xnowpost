import fs from "fs-extra";
import path from "path";
import { openFoxPage, closeFoxPage } from "../src/collector/foxpw.js";
import { resolveDataDir } from "../src/paths.js";
const env = "INS03", user = "slhldynkhrsny145";
const outDir = path.join(resolveDataDir(), "output", "ins-audit");
fs.ensureDirSync(outDir);
let page = null;
try {
  const opened = await openFoxPage(env, process.env.FOXPROFILE_API || "", { minimize: false });
  page = opened.page;
  await page.goto(`https://www.instagram.com/${user}/?hl=en`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(7000);
  // 滚到底，把所有帖子都逼出来
  for (let i = 0; i < 3; i++) { await page.evaluate(() => window.scrollBy(0, 600)).catch(()=>{}); await page.waitForTimeout(1500); }
  const d = await page.evaluate(() => {
    const norm=(s)=>String(s||"").replace(/\s+/g," ").trim();
    const header = document.querySelector("main header") || document.querySelector("header");
    const links = [...document.querySelectorAll('a[href*="/p/"], a[href*="/reel/"]')]
      .map(a => a.getAttribute("href"))
      .filter((v,i,arr) => v && arr.indexOf(v) === i);
    return {
      header: norm(header?.innerText || "").slice(0, 200),
      linkCount: links.length,
      links,
    };
  });
  console.log("主页头部:", d.header);
  console.log(`帖子格子数: ${d.linkCount}`);
  for (const l of d.links) console.log("  " + l);
  fs.writeFileSync(path.join(outDir, "INS03-grid.png"), await page.screenshot());
  console.log(`截图: ${path.join(outDir, "INS03-grid.png")} (${(fs.statSync(path.join(outDir,"INS03-grid.png")).size/1024).toFixed(0)} KB)`);

  // 直接打开轮播那条看是否 404
  await page.goto("https://www.instagram.com/p/Dfqm64QG-2e/?hl=en", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(5000);
  const chk = await page.evaluate(() => {
    const norm=(s)=>String(s||"").replace(/\s+/g," ").trim();
    return { url: location.href, body: norm(document.body?.innerText || "").slice(0, 300) };
  });
  console.log("\n轮播帖 Dfqm64QG-2e:");
  console.log("  URL:", chk.url);
  console.log("  正文:", chk.body.slice(0, 200));
  const gone = /isn't available|page could not|removed|deleted/i.test(chk.body);
  console.log(`  ${gone ? "❌ 已不存在/被删" : "✅ 还在"}`);
} catch(e) { console.log("❌", e.message); }
finally { if (page) { try { await closeFoxPage(env, process.env.FOXPROFILE_API || ""); } catch {} } }
