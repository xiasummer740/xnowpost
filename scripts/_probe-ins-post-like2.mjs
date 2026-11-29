import { openFoxPage, closeFoxPage } from "../src/collector/foxpw.js";
import fs from "fs-extra";
import path from "path";
import { resolveDataDir } from "../src/paths.js";
const env = "INS03";
const outDir = path.join(resolveDataDir(), "output", "ins-post-like");
fs.ensureDirSync(outDir);
let page = null;
try {
  const opened = await openFoxPage(env, process.env.FOXPROFILE_API || "", { minimize: false });
  page = opened.page;
  await page.goto("https://www.instagram.com/p/Dfq3Kg6tqn5/?hl=en", { waitUntil: "domcontentloaded" });
  // 多次滚动 + 久等，逼懒加载
  for (let i = 0; i < 4; i++) {
    await page.waitForTimeout(4000);
    await page.evaluate(() => window.scrollBy(0, 300)).catch(() => {});
  }
  await page.waitForTimeout(4000);
  const d = await page.evaluate(() => {
    const norm=(s)=>String(s||"").replace(/\s+/g," ").trim();
    const body = norm(document.body?.innerText || "");
    const re = /.{0,50}like.{0,50}/gi; const sn=[]; let m; let n=0;
    while ((m = re.exec(body)) && n < 8) { sn.push(m[0]); n++; }
    // 也看 svg aria-label（Like 按钮）和 [aria-label*="like"]
    const ariaLikes = [...new Set(Array.from(document.querySelectorAll("[aria-label]"))
      .map(el=>el.getAttribute("aria-label")).filter(a=>/like|comment/i.test(a||"")))].slice(0,10);
    return { len: body.length, snippets: sn, ariaLikes, tail: body.slice(-300) };
  });
  console.log(`正文长度=${d.len}`);
  console.log(`含 like 片段: ${d.snippets.join(" || ") || "(没有)"}`);
  console.log(`aria-label 含 like/comment: ${d.ariaLikes.join(" | ") || "(没有)"}`);
  console.log(`正文结尾: ${String(d.tail).slice(-250)}`);
  fs.writeFileSync(path.join(outDir, "post-scrolled.png"), await page.screenshot());
  console.log(`截图: ${path.join(outDir,"post-scrolled.png")}`);
} catch (e) { console.log("❌", e.message); }
finally { if (page) { try { await closeFoxPage(env, process.env.FOXPROFILE_API || ""); } catch {} } }
