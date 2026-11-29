import fs from "fs-extra";
import path from "path";
import { resolveDataDir } from "../src/paths.js";
const f = path.join(resolveDataDir(), "config", "user.json");
const cfg = fs.readJsonSync(f);
const hit = (cfg.accounts||[]).find(a => String(a.bitEnvId||a.name||"").toUpperCase()==="INS03");
hit.username = "";
fs.writeJsonSync(f, cfg, { spaces: 2 });
console.log("临时清空 INS03 username");
