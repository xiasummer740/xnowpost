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
    if(!btns.includes(t))btns.push(t); if(btns.length>40)break;
  }
  return { url: location.href, body: norm(document.body?.innerText||"").slice(0,700), btns };
};
let page=null;
try{
  const opened=await openFoxPage(env, process.env.FOXPROFILE_API||"", {minimize:false});
  page=opened.page;
  for (const [name,u] of [["type","https://www.instagram.com/accounts/account_type_and_tools/?hl=en"],["convert","https://www.instagram.com/accounts/convert/?hl=en"]]) {
    await page.goto(u,{waitUntil:"domcontentloaded"}).catch(()=>{});
    await page.waitForTimeout(9000);
    const d=await page.evaluate(READ).catch(()=>({}));
    console.log(`\n=== ${name} ${d.url||u} ===`);
    console.log(`  正文: ${String(d.body||"(空)").slice(0,300).replace(/\n/g," ⏎ ")}`);
    console.log(`  按钮: ${(d.btns||[]).join(" | ")||"(无)"}`);
    fs.writeFileSync(path.join(outDir,`${name}.png`), await page.screenshot());
  }
}catch(e){console.error("❌",e.message);}
finally{if(page){try{await closeFoxPage(env, process.env.FOXPROFILE_API||"");}catch{}}}
