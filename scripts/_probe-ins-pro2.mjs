import fs from "fs-extra";
import path from "path";
import { openFoxPage, closeFoxPage } from "../src/collector/foxpw.js";
import { resolveDataDir } from "../src/paths.js";
const env = "INS03";
const outDir = path.join(resolveDataDir(), "output", "ins-pro-probe");
fs.ensureDirSync(outDir);
const READ = () => {
  const norm=(s)=>String(s||"").replace(/\s+/g," ").trim();
  const vis=(el)=>{const r=el.getBoundingClientRect();const cs=getComputedStyle(el);return r.width>4&&r.height>4&&cs.visibility!=="hidden"&&cs.display!=="none";};
  const btns=[];
  for (const el of document.querySelectorAll("button,[role=button],a")) {
    if(!vis(el))continue; const t=norm(el.innerText); if(!t||t.length>40)continue;
    if(!btns.includes(t))btns.push(t); if(btns.length>35)break;
  }
  return { url: location.href, body: norm(document.body?.innerText||"").slice(0,900), btns };
};
let page=null;
try{
  const opened=await openFoxPage(env, process.env.FOXPROFILE_API||"", {minimize:false});
  page=opened.page;
  for (const u of [
    "https://www.instagram.com/accounts/account_type_and_tools/?hl=en",
    "https://www.instagram.com/accounts/professional_account/?hl=en",
    "https://www.instagram.com/accounts/convert/?hl=en",
  ]) {
    await page.goto(u,{waitUntil:"domcontentloaded"}).catch(()=>{});
    await page.waitForTimeout(4500);
    const d=await page.evaluate(READ).catch(()=>({}));
    const bad=/isn't available|couldn't load|Something went wrong/i.test(d.body||"");
    console.log(`\n${bad?"❌":"✅"} ${u}`);
    console.log(`  → ${String(d.body||"").slice(0,200).replace(/\n/g," ⏎ ")}`);
    if(!bad && d.btns?.length) console.log(`  按钮: ${d.btns.join(" | ")}`);
  }
  // 从设置页找入口
  await page.goto("https://www.instagram.com/accounts/edit/?hl=en",{waitUntil:"domcontentloaded"});
  await page.waitForTimeout(4000);
  const d=await page.evaluate(READ).catch(()=>({}));
  const hit=(d.btns||[]).filter(b=>/account type|专业|professional/i.test(b));
  console.log(`\n设置页里含"账号类型/专业"的项: ${hit.length?hit.join(" | "):"(没有)"}`);
  fs.writeFileSync(path.join(outDir,"edit.png"), await page.screenshot());
}catch(e){console.error("❌",e.message);}
finally{if(page){try{await closeFoxPage(env, process.env.FOXPROFILE_API||"");}catch{}}}
