import { openFoxPage, closeFoxPage } from "../src/collector/foxpw.js";
const env = "INS05";
let page = null;
try {
  const o = await openFoxPage(env, process.env.FOXPROFILE_API || "", { minimize: false });
  page = o.page;
  await page.goto("https://www.instagram.com/?hl=en", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(6000);
  // 1) 先看侧栏里所有 svg 的 aria-label（和它们的坐标）
  const before = await page.evaluate(() => {
    const norm = (s) => String(s || "").replace(/\s+/g, " ").trim();
    const out = [];
    for (const svg of document.querySelectorAll("svg[aria-label]")) {
      const r = svg.getBoundingClientRect();
      if (r.width < 8) continue;
      out.push({ label: svg.getAttribute("aria-label"), x: Math.round(r.x + r.width/2), y: Math.round(r.y + r.height/2) });
    }
    return { svgs: out, w: window.innerWidth, h: window.innerHeight };
  });
  console.log("窗口:", before.w + "x" + before.h);
  console.log("侧栏/页面里的 svg aria-label:");
  for (const s of before.svgs) console.log(`  ${s.label} @(${s.x},${s.y})`);

  // 2) 点左下角汉堡（一般 aria-label 含 More/更多/设置）
  const burger = before.svgs.find(s => /more|更多|设置|settings/i.test(s.label) && s.y > before.h * 0.7);
  if (burger) {
    console.log(`\n点汉堡「${burger.label}」@(${burger.x},${burger.y})`);
    await page.mouse.click(burger.x, burger.y);
    await page.waitForTimeout(3000);
    const menu = await page.evaluate(() => {
      const norm = (s) => String(s || "").replace(/\s+/g, " ").trim();
      const items = [];
      for (const el of document.querySelectorAll("[role='dialog'] *, [role='menu'] *")) {
        const t = norm(el.innerText);
        if (t && t.length < 20 && !items.includes(t)) items.push(t);
      }
      const btns = [...document.querySelectorAll("button,[role='button']")].map(b => norm(b.innerText)).filter(t => t && t.length < 20);
      return { menu: [...new Set(items)].slice(0, 20), btns: [...new Set(btns)].slice(0, 20) };
    });
    console.log("菜单项:", menu.menu.join(" | ") || "(无)");
    console.log("按钮:", menu.btns.join(" | ") || "(无)");
  } else {
    console.log("\n没找到汉堡按钮");
  }
} catch (e) { console.log("❌", e.message); }
finally { if (page) { try { await closeFoxPage(env, process.env.FOXPROFILE_API || ""); } catch {} } }
