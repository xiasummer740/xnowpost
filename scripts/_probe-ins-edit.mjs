import fs from "fs-extra";
import path from "path";
import { openFoxPage, closeFoxPage } from "../src/collector/foxpw.js";
import { resolveDataDir } from "../src/paths.js";
const env = "INS03";
const outDir = path.join(resolveDataDir(), "output", "ins-edit-probe");
fs.ensureDirSync(outDir);
const READ = () => {
  const norm = (s) => String(s || "").replace(/\s+/g, " ").trim();
  const vis = (el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width>4&&r.height>4&&cs.visibility!=="hidden"&&cs.display!=="none"; };
  const inputs = [];
  for (const el of document.querySelectorAll("input,textarea,select")) {
    if (!vis(el)) continue;
    const r = el.getBoundingClientRect();
    inputs.push({ tag: el.tagName.toLowerCase(), type: el.type||"", name: el.name||"", aria: el.getAttribute("aria-label")||"", ph: el.placeholder||"", val: el.type==="password"?"***":String(el.value||"").slice(0,50), y: Math.round(r.y) });
  }
  const btns = [];
  for (const el of document.querySelectorAll("button,[role=button],a")) {
    if (!vis(el)) continue;
    const t = norm(el.innerText); if (!t || t.length>30) continue;
    if (!btns.includes(t)) btns.push(t);
    if (btns.length>30) break;
  }
  const files = Array.from(document.querySelectorAll('input[type=file]')).map((f)=>({accept:f.getAttribute("accept")||"", multiple:f.multiple}));
  return { url: location.href, body: norm(document.body?.innerText||"").slice(0,700), inputs, btns, files };
};
let page = null;
try {
  const opened = await openFoxPage(env, process.env.FOXPROFILE_API||"", { minimize: false });
  page = opened.page;
  await page.goto("https://www.instagram.com/accounts/edit/?hl=en", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(6000);

  // 点 Edit profile
  const clicked = await page.evaluate(() => {
    const norm=(s)=>String(s||"").replace(/\s+/g," ").trim().toLowerCase();
    for (const el of document.querySelectorAll("button,[role=button],a,div[class*='Button']")) {
      const t = norm(el.innerText);
      if (t !== "edit profile") continue;
      const r = el.getBoundingClientRect();
      if (r.width<6||r.height<6) continue;
      return { x: Math.round(r.x+r.width/2), y: Math.round(r.y+r.height/2) };
    }
    return null;
  });
  if (clicked) {
    await page.mouse.click(clicked.x, clicked.y);
    console.log("点了 Edit profile @", clicked.x, clicked.y);
    await page.waitForTimeout(5000);
  } else { console.log("❌ 没找到 Edit profile"); }

  const d = await page.evaluate(READ);
  console.log("\nURL:", d.url);
  console.log("\n输入框（y 排序）:");
  for (const i of d.inputs.sort((a,b)=>a.y-b.y)) console.log(`  y=${i.y} <${i.tag}> type=${i.type} name=${i.name} aria="${i.aria}" ph="${i.ph}" val="${i.val}"`);
  console.log("\n按钮:", d.btns.join(" | "));
  console.log("\nfile inputs:", JSON.stringify(d.files));
  console.log("\n正文前 500:", d.body.slice(0,500).replace(/\n/g," ⏎ "));
  fs.writeFileSync(path.join(outDir, "edit-form.png"), await page.screenshot());
} catch(e) { console.error("❌", e.message); }
finally { if (page) { try { await closeFoxPage(env, process.env.FOXPROFILE_API||""); } catch {} } }
