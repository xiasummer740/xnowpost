import fs from "fs-extra";
import path from "path";
import { openFoxPage, closeFoxPage } from "../src/collector/foxpw.js";
import { resolveDataDir } from "../src/paths.js";

const env = "INS02";
const outDir = path.join(resolveDataDir(), "output", "ins-insights-probe");
fs.ensureDirSync(outDir);

const READ = () => {
  const norm = (s) => String(s || "").replace(/\s+/g, " ").trim();
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== "hidden" && cs.display !== "none";
  };
  const out = [];
  for (const el of document.querySelectorAll("button,[role=button],a,div[role=button]")) {
    if (!visible(el)) continue;
    const t = norm(el.innerText);
    if (!t || t.length > 40) continue;
    if (!out.includes(t)) out.push(t);
    if (out.length > 40) break;
  }
  return {
    url: location.href,
    body: norm(document.body?.innerText || "").slice(0, 900),
    items: out,
    // 找含 professional / insight / dashboard 的链接与文字
    hints: [...new Set(
      Array.from(document.querySelectorAll("a[href],button,[role=button]"))
        .map((el) => { const h = el.getAttribute("href") || ""; const t = norm(el.innerText); return (h + " | " + t).trim(); })
        .filter((s) => /professional|insight|dashboard|专业|数据/i.test(s))
    )].slice(0, 20),
  };
};

let page = null;
try {
  const opened = await openFoxPage(env, process.env.FOXPROFILE_API || "", { minimize: false });
  page = opened.page;

  // 1) 主页 + 侧栏菜单
  await page.goto("https://www.instagram.com/", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(6000);
  let d = await page.evaluate(READ);
  console.log("=== 首页 hints ===");
  console.log((d.hints || []).join("\n") || "(没有 professional/insights 字样)");

  // 2) 尝试打开侧栏「更多」菜单（Settings 在 ? 图标或更多菜单里）
  const more = await page.evaluate(() => {
    const norm = (s) => String(s || "").replace(/\s+/g, " ").trim();
    for (const el of document.querySelectorAll("svg[aria-label]")) {
      const l = el.getAttribute("aria-label");
      if (/settings|more|更多|设置/i.test(l)) {
        const box = el.closest("[role=button],a,button") || el;
        const r = box.getBoundingClientRect();
        if (r.width > 4) return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), label: l };
      }
    }
    return null;
  });
  if (more) {
    await page.mouse.click(more.x, more.y);
    await page.waitForTimeout(3000);
    d = await page.evaluate(READ);
    console.log(`\n=== 点了「${more.label}」之后的 hints ===`);
    console.log((d.hints || []).join("\n") || "(没有)");
    console.log("=== 菜单里的项 ===");
    console.log(d.items.join(" | "));
    fs.writeFileSync(path.join(outDir, "INS02-menu.png"), await page.screenshot());
  } else {
    console.log("\n没找到设置/更多图标");
  }

  // 3) 直接试几个 URL 变体
  for (const u of [
    "https://www.instagram.com/accounts/professional_dashboard/",
    "https://www.instagram.com/professional_dashboard/insights/",
    "https://www.instagram.com/accounts/insights/?next=%2F",
  ]) {
    await page.goto(u, { waitUntil: "domcontentloaded" }).catch(() => {});
    await page.waitForTimeout(4000);
    const r = await page.evaluate(READ).catch(() => ({}));
    const ok = !/isn't available|couldn't load|page could not|Something went wrong/i.test(r.body || "");
    console.log(`\n${ok ? "✅" : "❌"} ${u}`);
    console.log(`   → ${String(r.body || "").slice(0, 160)}`);
  }
} catch (e) {
  console.error("❌", e.message);
} finally {
  if (page) { try { await closeFoxPage(env, process.env.FOXPROFILE_API || ""); } catch {} }
}
