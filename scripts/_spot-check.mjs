import { openFoxPage, closeFoxPage } from "../src/collector/foxpw.js";
for (const env of ["INS03","INS05"]) {
  let page = null;
  try {
    const o = await openFoxPage(env, process.env.FOXPROFILE_API || "", { minimize: true });
    page = o.page;
    const user = env === "INS03" ? "slhldynkhrsny145" : "vbhfdxj";
    await page.goto(`https://www.instagram.com/${user}/?hl=en`, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(6000);
    const d = await page.evaluate(() => {
      const norm = (s) => String(s || "").replace(/\s+/g, " ").trim();
      const header = document.querySelector("main header") || document.querySelector("header");
      const links = [...document.querySelectorAll('a[href*="/reel/"], a[href*="/p/"]')]
        .map(a => a.getAttribute("href")).filter((v,i,arr)=>arr.indexOf(v)===i);
      return { head: norm(header?.innerText || "").slice(0, 90), posts: links.length, first: links[0] || "" };
    });
    console.log(`${env}: ${d.head}`);
    console.log(`   帖子格子 ${d.posts} 个，最新: ${d.first}`);
  } catch (e) { console.log(`${env}: ❌ ${e.message}`); }
  finally { if (page) { try { await closeFoxPage(env, process.env.FOXPROFILE_API || ""); } catch {} } }
}
