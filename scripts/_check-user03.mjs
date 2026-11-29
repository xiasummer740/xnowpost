import { resolveDataDir } from "../src/paths.js";
import fs from "fs-extra";
import path from "path";
const cfg = fs.readJsonSync(path.join(resolveDataDir(), "config", "user.json"));
const hit = (cfg.accounts||[]).find(a => String(a.bitEnvId||a.browserEnv||a.name||"").toUpperCase()==="INS03");
console.log("INS03 username =", hit ? hit.username : "(没找到)");
