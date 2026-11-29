import fs from "fs-extra";
import path from "path";
import { resolveDataDir } from "../src/paths.js";
const cfg = fs.readJsonSync(path.join(resolveDataDir(), "config", "user.json"));
for (const a of (cfg.accounts||[]).filter(x=>String(x.platform||"").toLowerCase()==="instagram")) {
  console.log(`  ${a.name || a.bitEnvId}: platform=${a.platform} username=${a.username || "(空)"}`);
}
