import fs from "fs-extra";
import path from "path";
import { resolveDataDir } from "../src/paths.js";
const f = path.join(resolveDataDir(), "config", "user.json");
const cfg = fs.readJsonSync(f);
if (cfg.uiLocale !== "zh-CN") {
  fs.copyFileSync(f, f + ".bak-uilocale");
  cfg.uiLocale = "zh-CN";
  fs.writeJsonSync(f, cfg, { spaces: 2 });
  console.log("已写入 uiLocale = zh-CN");
} else { console.log("uiLocale 已是 zh-CN"); }
