import { openFoxPage, closeFoxPage } from "../src/collector/foxpw.js";
const env = "INS03";
let page = null;
try {
  const o = await openFoxPage(env, process.env.FOXPROFILE_API || "", { minimize: false });
  page = o.page;
  for (const url of ["https://www.instagram.com/reels/", "https://www.instagram.com/reels/?hl=en"]) {
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(7000);
    const d = await page.evaluate(() => {
      const norm = (s) => String(s || "").replace(/\s+/g, " ").trim();
      const vids = [...document.querySelectorAll("video")].map((v) => {
        const r = v.getBoundingClientRect();
        return { w: Math.round(r.width), h: Math.round(r.height), y: Math.round(r.y), paused: v.paused, dur: Number(v.duration || 0).toFixed(1), src: (v.currentSrc || v.src || "").slice(0, 60) };
      });
      return {
        url: location.href,
        lang: document.documentElement.lang,
        videoCount: vids.length,
        vids: vids.slice(0, 3),
        body: norm(document.body?.innerText || "").slice(0, 120),
      };
    });
    console.log(`\n=== ${url} ===`);
    console.log("  跳转到:", d.url, "| lang:", d.lang);
    console.log("  video 元素:", d.videoCount, JSON.stringify(d.vids));
    console.log("  页面文字:", d.body);
  }
} catch (e) { console.log("❌", e.message); }
finally { if (page) { try { await closeFoxPage(env, process.env.FOXPROFILE_API || ""); } catch {} } }
