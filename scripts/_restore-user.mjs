import fs from "fs-extra";
import path from "path";
import { resolveDataDir } from "../src/paths.js";
const f = path.join(resolveDataDir(), "config", "user.json");
if (fs.existsSync(f + ".bak-autodetect")) {
  fs.copyFileSync(f + ".bak-autodetect", f);
  console.log("已恢复 user.json（INS03 username 回来了）");
}
const cfg = fs.readJsonSync(f);
const hit = (cfg.accounts||[]).find(a => String(a.bitEnvId||a.name||"").toUpperCase()==="INS03");
console.log("INS03 username =", hit ? hit.username : "(无)");
