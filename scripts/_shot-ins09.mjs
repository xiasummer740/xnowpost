import fs from "fs-extra";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { openFoxPage, closeFoxPage } from "../src/collector/foxpw.js";
// 输出目录按脚本位置算，不写死本机绝对路径（仓库是 PUBLIC 的，别把人名带出去）
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const env = "INS09";
let page = null;
try {
  const o = await openFoxPage(env, process.env.FOXPROFILE_API || "", { minimize: false });
  page = o.page;
  await page.goto("https://www.instagram.com/reels/?hl=en", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(9000);
  // 截图到文件
  const shot = await page.screenshot({ fullPage: false }).catch(e => { console.log("截图失败:", e.message); return null; });
  if (shot) {
    const out = path.join(ROOT, "output", "ins09-reels.png");
    fs.writeFileSync(out, Buffer.isBuffer(shot) ? shot : Buffer.from(shot, "base64"));
    console.log("截图:", out);
  }
  // 页面状态：URL / 文字 / 弹窗 / 按钮 / 视频
  const d = await page.evaluate(() => {
    const norm = (s) => String(s || "").replace(/\s+/g, " ").trim();
    const vids = [...document.querySelectorAll("video")];
    const dialogs = [...document.querySelectorAll('[role="dialog"]')].map(x => norm(x.innerText).slice(0, 120));
    const btns = [...document.querySelectorAll("button,[role='button']")].map(b => norm(b.innerText)).filter(t => t && t.length < 24);
    return {
      url: location.href,
      bodyHead: norm(document.body?.innerText || "").slice(0, 400),
      dialogs,
      btns: [...new Set(btns)].slice(0, 16),
      videoCount: vids.length,
      vids: vids.map(v => { const r = v.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), y: Math.round(r.y), paused: v.paused, cur: Number(v.currentTime||0).toFixed(1), dur: Number(v.duration||0).toFixed(1) }; }).slice(0, 3),
    };
  });
  console.log(JSON.stringify(d, null, 2).slice(0, 2000));
} catch (e) { console.log("❌", e.message); }
finally { if (page) { try { await closeFoxPage(env, process.env.FOXPROFILE_API || ""); } catch {} } }
