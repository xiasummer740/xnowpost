import fs from "fs-extra";
import path from "path";
import { resolveDataDir } from "../src/paths.js";
import { checkLogin } from "../src/login-state.js";
const envs = ["INS03"];
for (const e of envs) {
  const r = await checkLogin(e, { hostLike: "%instagram%", label: "Ins" }).catch((err) => ({ state: "unknown", note: String(err.message||err) }));
  console.log(`${e}: state=${r.state} ${r.note ? "| " + r.note : ""}`);
}
