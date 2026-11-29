import { openFoxPage, closeFoxPage } from "../src/collector/foxpw.js";
const envs = ["INS05","INS06","INS07"];
for (const env of envs) {
  let page = null;
  try {
    const o = await openFoxPage(env, process.env.FOXPROFILE_API || "", { minimize: true });
    page = o.page;
    // 打开「编辑资料」页：这里显示的一定是**当前登录账号**
    await page.goto("https://www.instagram.com/accounts/edit/?hl=en", { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(6000);
    const d = await page.evaluate(() => {
      const norm = (s) => String(s || "").replace(/\s+/g, " ").trim();
      // 编辑页顶部那块：头像 + 用户名 + 昵称
      const header = document.querySelector("main") || document.body;
      const txt = norm(header.innerText).slice(0, 300);
      // 页面里的 username input（如果有）
      const uIn = document.querySelector('input[name="username"]');
      // 所有指向 /xxx/ 的链接（编辑页里极少）
      const links = [...document.querySelectorAll('a[href^="/"]')]
        .map(a => a.getAttribute("href"))
        .filter(h => /^\/[A-Za-z0-9._]{2,30}\/?$/.test(h))
        .filter((v,i,arr) => arr.indexOf(v) === i).slice(0, 5);
      return { url: location.href, txt, usernameInput: uIn ? uIn.value : "", links };
    });
    console.log(`\n──── ${env} ────`);
    console.log("  编辑页文字前 200:", d.txt.slice(0, 200));
    console.log("  username input:", d.usernameInput || "(没有)");
    console.log("  个人主页链接:", d.links.join(", ") || "(无)");
  } catch (e) { console.log(`${env}: ❌ ${e.message}`); }
  finally { if (page) { try { await closeFoxPage(env, process.env.FOXPROFILE_API || ""); } catch {} } }
}
