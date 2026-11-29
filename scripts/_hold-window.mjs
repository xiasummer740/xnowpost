import { openFoxPage } from "../src/collector/foxpw.js";
const o = await openFoxPage("INS08", process.env.FOXPROFILE_API || "");
await o.page.goto("https://www.instagram.com/?hl=en", { waitUntil: "domcontentloaded" });
console.log("窗口已开（不关，留着截图）");
// 挂着 90 秒等外部截图
await new Promise(r => setTimeout(r, 90000));
