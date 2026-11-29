import { openFoxPage, closeFoxPage } from "../src/collector/foxpw.js";
const env = "INS05";
let page = null;
try {
  const o = await openFoxPage(env, process.env.FOXPROFILE_API || "", { minimize: true });
  page = o.page;
  await page.goto("https://www.instagram.com/?hl=en", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(7000);
  const d = await page.evaluate(() => {
    const html = document.documentElement.innerHTML;
    const out = { viewer: null, dsUserId: null, canonicals: [], title: document.title };
    // ① 内嵌 JSON 里的 viewer
    let m = html.match(/"viewer"\s*:\s*\{[^{}]{0,400}?"username"\s*:\s*"([^"]+)"/);
    if (m) out.viewer = m[1];
    // ② ds_user_id cookie
    const c = document.cookie.match(/ds_user_id=(\d+)/);
    if (c) out.dsUserId = c[1];
    // ③ 侧栏头像链接（兜底）
    for (const img of document.querySelectorAll('img[alt]')) {
      const alt = String(img.getAttribute("alt") || "");
      if (!/profile picture|头像/i.test(alt)) continue;
      const a = img.closest("a[href^='/']");
      if (a) out.canonicals.push(a.getAttribute("href"));
    }
    // ④ 有没有"验证你是真人"
    out.needsVerify = /请验证你是真人|confirm it's you|verify your identity|需要验证/i.test(document.body.innerText || "");
    return out;
  });
  console.log("结果:", JSON.stringify(d, null, 2));
  // 用 ds_user_id 查当前用户信息（内部 API）
  if (d.dsUserId) {
    const api = await page.evaluate(async (uid) => {
      try {
        const r = await fetch(`/api/v1/users/${uid}/info/`, { credentials: "include", headers: { "X-IG-App-ID": "936619743392459" } });
        const j = await r.json();
        return { status: r.status, username: j?.user?.username || null, followers: j?.user?.follower_count ?? null, posts: j?.user?.media_count ?? null };
      } catch (e) { return { err: String(e.message || e) }; }
    }, d.dsUserId);
    console.log("API 查到的当前用户:", JSON.stringify(api));
  }
} catch (e) { console.log("❌", e.message); }
finally { if (page) { try { await closeFoxPage(env, process.env.FOXPROFILE_API || ""); } catch {} } }
