import fs from "fs-extra";
import path from "path";
import { resolveDataDir } from "../src/paths.js";
const f = path.join(resolveDataDir(), "config", "user.json");
const cfg = fs.readJsonSync(f);
cfg.accounts = Array.isArray(cfg.accounts) ? cfg.accounts : [];
const exists = cfg.accounts.some(a => [a.bitEnvId, a.browserEnv, a.name].filter(Boolean).map(x=>String(x).toUpperCase()).includes("INS01"));
if (exists) { console.log("INS01 已在配置里，无需补"); }
else {
  fs.copyFileSync(f, f + ".bak-addins01");
  cfg.accounts.push({ name: "INS01", platform: "instagram", bitEnvId: "INS01", username: "" });
  fs.writeJsonSync(f, cfg, { spaces: 2 });
  console.log("已补 INS01 到配置（platform=instagram，用户名留空等识别）");
}
console.log("当前 Ins 账号:", cfg.accounts.filter(a=>String(a.platform||"").toLowerCase()==="instagram").map(a=>`${a.name}(${a.username||"未填"})`).join(", "));
