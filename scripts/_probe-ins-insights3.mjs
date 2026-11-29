import fs from "fs-extra";
import path from "path";
import { openFoxPage, closeFoxPage } from "../src/collector/foxpw.js";
import { resolveDataDir } from "../src/paths.js";
const env = "INS03";
const user = "slhldynkhrsny145";
const outDir = path.join(resolveDataDir(), "output", "ins-insights2");
fs.ensureDirSync(outDir);

const DUMP = () => {
  const norm=(s)=>String(s||"").replace(/\s+/g," ").trim();
  const vis=(el)=>{const r=el.getBoundingClientRect();const cs=getComputedStyle(el);return r.width>4&&r.height>4&&cs.visibility!=="hidden"&&cs.display!=="none";};
  const btns=[];
  for (const el of document.querySelectorAll("button,[role=button],a")) {
    if(!vis(el))continue; const t=norm(el.innerText); if(!t||t.length>40)continue;
    if(!btns.includes(t))btns.push(t); if(btns.length>40)break;
  }
  return { url: location.href, body: norm(document.body?.innerText||"").slice(0,1400), btns };
};

let page=null;
try{
  const opened=await openFoxPage(env, process.env.FOXPROFILE_API||"", {minimize:false});
  page=opened.page;

  // 1) 打开自己的主页，找 "View insights"
  await page.goto(`https://www.instagram.com/${user}/?hl=en`,{waitUntil:"domcontentloaded"});
  await page.waitForTimeout(6000);
  let d = await page.evaluate(DUMP);
  console.log("=== 主页按钮 ===");
  console.log(d.btns.join(" | "));
  const hit = (d.btns||[]).find(b=>/view insights/i.test(b));
  console.log(`\n有 View insights: ${hit || "没有"}`);

  // 点第一张帖子（打开帖子详情），那里通常有 View insights
  const postHit = await page.evaluate(() => {
    for (const a of document.querySelectorAll('a[href*="/p/"], a[href*="/reel/"]')) {
      const r = a.getBoundingClientRect();
      if (r.width < 20 || r.height < 20) continue;
      return { href: a.getAttribute("href"), x: Math.round(r.x+r.width/2), y: Math.round(r.y+r.height/2) };
    }
    return null;
  });
  console.log(`第一张帖子: ${postHit ? postHit.href : "没找到"}`);
  if (postHit) {
    await page.mouse.click(postHit.x, postHit.y);
    await page.waitForTimeout(6000);
    d = await page.evaluate(DUMP);
    console.log(`\n=== 帖子详情 (${d.url}) ===`);
    console.log(`按钮: ${d.btns.join(" | ")}`);
    console.log(`正文: ${String(d.body).slice(0,600).replace(/\n/g," ⏎ ")}`);
    fs.writeFileSync(path.join(outDir,"post.png"), await page.screenshot());

    // 点 View insights
    const vi = await page.evaluate(() => {
      const norm=(s)=>String(s||"").replace(/\s+/g," ").trim().toLowerCase();
      for (const el of document.querySelectorAll("button,[role=button],div[class*='Button']")) {
        if (norm(el.innerText) !== "view insights") continue;
        const r = el.getBoundingClientRect();
        if (r.width < 6 || r.height < 6) continue;
        return { x: Math.round(r.x+r.width/2), y: Math.round(r.y+r.height/2) };
      }
      return null;
    });
    if (vi) {
      console.log(`\n点了 View insights @${vi.x},${vi.y}`);
      await page.mouse.click(vi.x, vi.y);
      await page.waitForTimeout(6000);
      d = await page.evaluate(DUMP);
      console.log(`\n=== Insights (${d.url}) ===`);
      console.log(`正文: ${String(d.body).slice(0,900).replace(/\n/g," ⏎ ")}`);
      console.log(`按钮: ${d.btns.join(" | ")}`);
      fs.writeFileSync(path.join(outDir,"insights.png"), await page.screenshot());
    } else {
      console.log("\n帖子详情里没有 View insights");
    }
  }
}catch(e){console.error("❌",e.message);}
finally{if(page){try{await closeFoxPage(env, process.env.FOXPROFILE_API||"");}catch{}}}
