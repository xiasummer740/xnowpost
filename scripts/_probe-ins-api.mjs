import { openFoxPage, closeFoxPage } from "../src/collector/foxpw.js";
const env = "INS06";
let page = null;
try {
  const o = await openFoxPage(env, process.env.FOXPROFILE_API || "", { minimize: true });
  page = o.page;
  await page.goto("https://www.instagram.com/?hl=en", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(6000);
  const r = await page.evaluate(async () => {
    const uid = (document.cookie.match(/ds_user_id=(\d+)/) || [])[1] || "";
    const csrf = (document.cookie.match(/csrftoken=([^;]+)/) || [])[1] || "";
    const H = {
      "X-IG-App-ID": "936619743392459",
      "X-CSRFToken": csrf,
      "X-Requested-With": "XMLHttpRequest",
    };
    const out = { uid, endpoints: {} };
    const tryFetch = async (name, url) => {
      try {
        const res = await fetch(url, { credentials: "include", headers: H });
        const text = await res.text();
        let j = null;
        try { j = JSON.parse(text); } catch (_) {}
        out.endpoints[name] = { status: res.status, len: text.length, sample: j ? JSON.stringify(j).slice(0, 220) : text.slice(0, 120) };
      } catch (e) { out.endpoints[name] = { err: String(e.message || e) }; }
    };
    await tryFetch("current_user", "/api/v1/accounts/current_user/");
    await tryFetch("web_form_data", "/api/v1/accounts/edit/web_form_data/");
    if (uid) await tryFetch("user_info", `/api/v1/users/${uid}/info/`);
    return out;
  });
  console.log(JSON.stringify(r, null, 2).slice(0, 1600));
} catch (e) { console.log("❌", e.message); }
finally { if (page) { try { await closeFoxPage(env, process.env.FOXPROFILE_API || ""); } catch {} } }
