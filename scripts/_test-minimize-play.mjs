import { openFoxPage, closeFoxPage } from "../src/collector/foxpw.js";
const env = "INS08";
for (const mini of [true, false]) {
  let page = null;
  try {
    const o = await openFoxPage(env, process.env.FOXPROFILE_API || "", { minimize: mini });
    page = o.page;
    await page.goto("https://www.instagram.com/reels/?hl=en", { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(8000);
    const d = await page.evaluate(() => {
      const vids = [...document.querySelectorAll("video")];
      const cur = vids.find(v => !v.paused && v.currentTime > 0.1) || vids.find(v => { const r = v.getBoundingClientRect(); return r.width > 4; }) || vids[0];
      return {
        count: vids.length,
        paused: cur ? cur.paused : null,
        curTime: cur ? Number(cur.currentTime).toFixed(2) : null,
        dur: cur ? Number(cur.duration || 0).toFixed(1) : null,
        allPaused: vids.map(v => v.paused),
      };
    });
    console.log(`minimize=${mini}: video=${d.count} 选中那条 paused=${d.paused} currentTime=${d.curTime} dur=${d.dur}`);
    console.log(`   所有视频的 paused: [${d.allPaused.join(", ")}]`);
  } catch (e) { console.log(`minimize=${mini}: ❌ ${e.message}`); }
  finally { if (page) { try { await closeFoxPage(env, process.env.FOXPROFILE_API || ""); } catch {} } }
}
