import fs from "fs-extra";
import path from "path";
import { resolveDataDir } from "../src/paths.js";
const f = path.join(resolveDataDir(), "config", "user.json");
const cfg = fs.readJsonSync(f);
const backup = f + ".bak-" + new Date().toISOString().slice(0,10).replace(/-/g,"");
if (!fs.existsSync(backup)) fs.copyFileSync(f, backup);
cfg.brandUrl = "xnow.taikon.top";
cfg.noPrice = false;      // 允许"0.03 元起"这类网站原话做钩子
cfg.noContact = true;     // 模型仍不许自己编微信/QQ/别的网址（官方网址由 brandUrl 统一加）
cfg.noPromise = true;     // 保留：不做"3天涨1万"这种硬承诺
fs.writeJsonSync(f, cfg, { spaces: 2 });
console.log("已写入:", f);
console.log("brandUrl =", cfg.brandUrl, "| noPrice =", cfg.noPrice, "| noContact =", cfg.noContact);
