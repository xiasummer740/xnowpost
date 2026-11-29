import { openFoxPage, closeFoxPage } from "../src/collector/foxpw.js";
const env = "INS08";
let page = null;
try {
  const o = await openFoxPage(env, process.env.FOXPROFILE_API || "", { minimize: false });
  page = o.page;
  await page.goto("https://www.instagram.com/reels/?hl=en", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(8000);
  const d = await page.evaluate(() => {
    const sheets = document.styleSheets.length;
    let rules = 0;
    try { for (const s of document.styleSheets) rules += (s.cssRules || []).length; } catch (_) {}
    const vids = [...document.querySelectorAll("video")];
    return {
      url: location.href,
      innerW: window.innerWidth, innerH: window.innerHeight,
      outerW: window.outerWidth, outerH: window.outerHeight,
      dpr: window.devicePixelRatio,
      bodyScrollW: document.body.scrollWidth, bodyScrollH: document.body.scrollHeight,
      docScrollW: document.documentElement.scrollWidth,
      styleSheets: sheets, cssRules: rules,
      videos: vids.length,
      firstVideo: vids[0] ? (() => { const r = vids[0].getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), x: Math.round(r.x), y: Math.round(r.y), paused: vids[0].paused, dur: Number(vids[0].duration || 0).toFixed(1) }; })() : null,
      zoom: window.devicePixelRatio,
      fontsLoaded: document.fonts ? document.fonts.size : -1,
    };
  });
  console.log(JSON.stringify(d, null, 2));
} catch (e) { console.log("❌", e.message); }
finally { if (page) { try { await closeFoxPage(env, process.env.FOXPROFILE_API || ""); } catch {} } }
