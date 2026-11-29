import { openFoxPage, closeFoxPage } from "../src/collector/foxpw.js";
const env = "INS05";
let page = null;
try {
  const o = await openFoxPage(env, process.env.FOXPROFILE_API || "", { minimize: false });
  page = o.page;
  for (const u of ["https://www.instagram.com/create/select/?hl=en", "https://www.instagram.com/create/select/"]) {
    await page.goto(u, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(6000);
    const d = await page.evaluate(() => {
      const norm = (s) => String(s || "").replace(/\s+/g, " ").trim();
      const btns = [...document.querySelectorAll("button,[role='button']")]
        .map(b => norm(b.innerText)).filter(t => t && t.length < 30);
      const fileInputs = document.querySelectorAll('input[type="file"]').length;
      return { url: location.href, title: document.title, btns: [...new Set(btns)].slice(0, 12), fileInputs, body: norm(document.body?.innerText || "").slice(0, 160) };
    });
    console.log(`\n=== ${u} ===`);
    console.log("  跳转后 URL:", d.url);
    console.log("  标题:", d.title);
    console.log("  按钮:", d.btns.join(" | ") || "(无)");
    console.log("  file input 数量:", d.fileInputs);
    console.log("  正文:", d.body);
  }
} catch (e) { console.log("❌", e.message); }
finally { if (page) { try { await closeFoxPage(env, process.env.FOXPROFILE_API || ""); } catch {} } }
