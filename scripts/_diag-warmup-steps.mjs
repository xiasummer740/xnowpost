import { openFoxPage, closeFoxPage } from "../src/collector/foxpw.js";
const env = "INS08";
const READ = () => {
  const vids = [...document.querySelectorAll("video")];
  const cur = vids.find(v => !v.paused && v.currentTime > 0.1) || vids.find(v => { const r = v.getBoundingClientRect(); return r.width > 4; }) || vids[0];
  const r = cur ? cur.getBoundingClientRect() : null;
  return {
    n: vids.length,
    paused: cur ? cur.paused : null,
    t: cur ? Number(cur.currentTime).toFixed(2) : null,
    box: r ? `${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.width)}x${Math.round(r.height)}` : null,
    url: location.href.slice(0, 70),
  };
};
let page = null;
try {
  const o = await openFoxPage(env, process.env.FOXPROFILE_API || "", { minimize: true });
  page = o.page;
  await page.goto("https://www.instagram.com/reels/?hl=en", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(6000);
  console.log("① goto+6s:", JSON.stringify(await page.evaluate(READ)));

  // 模拟"清弹窗"那一步：找出它会不会点到视频
  const dismissed = await page.evaluate(() => {
    const norm = (s) => String(s || "").replace(/\s+/g, " ").trim().toLowerCase();
    const bad = /turn on|save|allow|get the app|open instagram/;
    for (const el of document.querySelectorAll("button,[role='button'],a")) {
      const t = norm(el.innerText);
      if (!["not now", "not now.", "later", "skip", "稍后", "取消"].includes(t)) continue;
      if (bad.test(t)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 6 || r.height < 6) continue;
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), t, raw: el.outerHTML.slice(0, 120) };
    }
    return null;
  }).catch(() => null);
  console.log("② 清弹窗会点:", dismissed ? `「${dismissed.t}」@(${dismissed.x},${dismissed.y})` : "无");
  if (dismissed) {
    await page.mouse.click(dismissed.x, dismissed.y);
    await page.waitForTimeout(1500);
    console.log("③ 点完之后:", JSON.stringify(await page.evaluate(READ)));
  }
  // 模拟 ensurePlaying 的点击坐标
  const box = await page.evaluate(() => {
    const vid = [...document.querySelectorAll("video")].find(v => { const r = v.getBoundingClientRect(); return r.width > 4; });
    if (!vid) return null;
    const r = vid.getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), w: Math.round(r.width), h: Math.round(r.height) };
  });
  console.log("④ 视频真实中心:", box ? `(${box.x},${box.y}) 尺寸 ${box.w}x${box.h}` : "无");
  console.log("   ensurePlaying 写死的点击点是 (960,480) → 是否在视频内:", box ? (960 >= box.x - box.w/2 && 960 <= box.x + box.w/2) : "?");
} catch (e) { console.log("❌", e.message); }
finally { if (page) { try { await closeFoxPage(env, process.env.FOXPROFILE_API || ""); } catch {} } }
