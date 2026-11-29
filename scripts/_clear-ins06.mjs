import fs from "fs-extra";
import path from "path";
import { resolveDataDir } from "../src/paths.js";
const D = resolveDataDir();
// 1) 清 profile 缓存
const pf = path.join(D, "data", "account-profiles.json");
const prof = fs.readJsonSync(pf);
for (const env of ["INS06"]) { if (prof[env]) { delete prof[env]; } }
fs.writeJsonSync(pf, prof, { spaces: 2 });
// 2) 清配置里的 username（让它重新识别）
const cf = path.join(D, "config", "user.json");
const cfg = fs.readJsonSync(cf);
for (const a of (cfg.accounts || [])) {
  if (String(a.name || a.bitEnvId || "").toUpperCase() === "INS06") a.username = "";
}
fs.writeJsonSync(cf, cfg, { spaces: 2 });
console.log("已清掉 INS06 的错误用户名，准备重抓");
