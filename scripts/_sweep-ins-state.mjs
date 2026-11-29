import { openFoxPage, closeFoxPage } from "../src/collector/foxpw.js";
const envs = [["INS01","ava_lin286560"],["INS03","slhldynkhrsny145"],["INS04","hdjjdjoc"],["INS06","rygkott"],["INS08","ez54502"],["INS09","bong37277"],["INS10","antony43141"]];
const out = [];
for (const [env, user] of envs) {
  let page = null;
  try {
    const o = await openFoxPage(env, process.env.FOXPROFILE_API || "", { minimize: true });
    page = o.page;
    await page.goto(`https://www.instagram.com/${user}/?hl=en`, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(5000);
    const d = await page.evaluate(() => {
      const norm = (s) => String(s || "").replace(/\s+/g, " ").trim();
      const body = norm(document.body?.innerText || "");
      const header = document.querySelector("main header") || document.querySelector("header");
      return {
        url: location.href,
        suspended: /\/accounts\/suspended/i.test(location.href),
        needVerify: /请验证你是真人|confirm it'?s you|verify your identity|需要验证/i.test(body),
        snippet: body.slice(0, 80),
        head: norm(header?.innerText || "").slice(0, 60),
      };
    });
    const state = d.suspended ? "SUSPENDED" : (d.needVerify ? "要验证" : "正常");
    out.push({ env, user, state, snippet: d.snippet });
    console.log(`${env.padEnd(6)} @${user.padEnd(18)} ${state.padEnd(10)} ${state === "正常" ? d.head : d.snippet.slice(0, 50)}`);
  } catch (e) {
    out.push({ env, user, state: "打不开", snippet: String(e.message || e).slice(0, 40) });
    console.log(`${env.padEnd(6)} @${user.padEnd(18)} 打不开     ${String(e.message || e).slice(0, 50)}`);
  } finally { if (page) { try { await closeFoxPage(env, process.env.FOXPROFILE_API || ""); } catch {} } }
}
const ok = out.filter(x => x.state === "正常").length;
console.log(`\n可用 ${ok}/${out.length}`);
