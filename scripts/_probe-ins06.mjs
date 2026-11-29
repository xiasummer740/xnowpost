import { openFoxPage, closeFoxPage } from "../src/collector/foxpw.js";
for (const env of ["INS06","INS07"]) {
  let page = null;
  try {
    const o = await openFoxPage(env, process.env.FOXPROFILE_API || "", { minimize: true });
    page = o.page;
    await page.goto("https://www.instagram.com/?hl=en", { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(7000);
    const d = await page.evaluate(() => {
      const norm = (s) => String(s || "").replace(/\s+/g, " ").trim();
      const out = { dsUserId: null, firstAvatar: null, allAvatars: [], verify: "", body: "" };
      const c = document.cookie.match(/ds_user_id=(\d+)/);
      if (c) out.dsUserId = c[1];
      // 侧栏头像（alt 含 profile picture）的链接
      for (const img of document.querySelectorAll('img[alt]')) {
        const alt = String(img.getAttribute("alt") || "");
        if (!/profile picture|头像/i.test(alt)) continue;
        const a = img.closest("a[href^='/']");
        const href = a ? a.getAttribute("href") : "";
        if (href) out.allAvatars.push(href);
      }
      out.firstAvatar = out.allAvatars[0] || null;
      out.body = norm(document.body.innerText).slice(0, 200);
      out.verify = /请验证|确认是本人|confirm it'?s you|verify|验证/i.test(out.body) ? out.body.slice(0, 100) : "";
      return out;
    });
    console.log(`\n──── ${env} ────`);
    console.log("  ds_user_id:", d.dsUserId || "(无)");
    console.log("  头像链接（前 3）:", d.allAvatars.slice(0, 3).join(", ") || "(无)");
    console.log("  页面:", d.body.slice(0, 150));
  } catch (e) { console.log(`${env}: ❌ ${e.message}`); }
  finally { if (page) { try { await closeFoxPage(env, process.env.FOXPROFILE_API || ""); } catch {} } }
}
