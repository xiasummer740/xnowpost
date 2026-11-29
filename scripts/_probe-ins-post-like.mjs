import { openFoxPage, closeFoxPage } from "../src/collector/foxpw.js";
const env = "INS03";
for (const mini of [true, false]) {
  let page = null;
  try {
    const opened = await openFoxPage(env, process.env.FOXPROFILE_API || "", { minimize: mini });
    page = opened.page;
    await page.goto("https://www.instagram.com/p/Dfq3Kg6tqn5/?hl=en", { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(9000);
    const d = await page.evaluate(() => {
      const norm=(s)=>String(s||"").replace(/\s+/g," ").trim();
      const body = norm(document.body?.innerText || "");
      const hasLike = /be the first to like this/i.test(body);
      const likeM = body.match(/([\d.,]+[KMB]?)\s+likes?\b/i);
      const cmtM = body.match(/([\d.,]+[KMB]?)\s+comments?\b/i);
      // 找所有含 like 的片段
      const snippets = [];
      const re = /.{0,40}like.{0,40}/gi;
      let m; let n = 0;
      while ((m = re.exec(body)) && n < 5) { snippets.push(m[0]); n++; }
      return { len: body.length, hasLike, like: likeM?likeM[1]:null, cmt: cmtM?cmtM[1]:null, snippets, head: body.slice(0,300) };
    });
    console.log(`\n=== minimize=${mini} ===`);
    console.log(`  正文长度=${d.len} beFirst=${d.hasLike} like=${d.like} cmt=${d.cmt}`);
    console.log(`  含 like 片段: ${d.snippets.join(" || ") || "(没有)"}`);
    console.log(`  开头: ${String(d.head).slice(0,200)}`);
  } catch (e) { console.log(`❌ minimize=${mini}: ${e.message}`); }
  finally { if (page) { try { await closeFoxPage(env, process.env.FOXPROFILE_API || ""); } catch {} } }
}
