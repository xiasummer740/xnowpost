import axios from "axios";
import fs from "fs-extra";
const base = "http://127.0.0.1:8000/api/v1";
const env = "INS02";
const fp = `E:/software/FoxProfile/camoufox_data/${env}/fingerprint.json`;
const readScreen = () => {
  const raw = fs.readFileSync(fp, "utf8");
  const m = raw.match(/"screen"\s*:\s*\{([^}]*)\}/);
  if (!m) return "?";
  const aw = (m[1].match(/"availWidth"\s*:\s*(\d+)/) || [])[1];
  const ah = (m[1].match(/"availHeight"\s*:\s*(\d+)/) || [])[1];
  return `${aw}x${ah}`;
};
console.log("启动前:", readScreen());
// 这里不能直接调 electron 的 IPC，所以复现它的顺序：launch → 读 → 不一致就 stop/改/再 launch
const launch = () => axios.post(`${base}/browser/${env}/launch?wait=true&focus=true`, null, { timeout: 200000, validateStatus: () => true });
const stop = () => axios.post(`${base}/browser/${env}/stop`, null, { timeout: 60000, validateStatus: () => true });
await launch();
await new Promise(r => setTimeout(r, 5000));
let now = readScreen();
console.log("启动后:", now);
if (now !== "1292x994") {
  console.log("→ 检测到被改，执行纠正：停止 → 改回 → 再启动");
  await stop();
  await new Promise(r => setTimeout(r, 3000));
  // 用项目里的统一函数
  const { applyUniformScreen } = await import("../src/collector/uniform-screen.js");
  const r = applyUniformScreen(env);
  console.log("applyUniformScreen:", r.ok ? "ok" : r.note);
  await launch();
  await new Promise(r => setTimeout(r, 5000));
  console.log("纠正后:", readScreen());
} else {
  console.log("→ 尺寸正常，无需纠正");
}
