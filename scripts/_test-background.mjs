import { ffmpegThreads, ffmpegThreadArgs, lowerPriority, readBackgroundMode } from "../src/background-mode.js";
console.log("后台模式线程数（默认开）:", ffmpegThreads(true), "→ 参数:", ffmpegThreadArgs(true).join(" "));
console.log("全力模式:", ffmpegThreads(false), "→ 参数:", ffmpegThreadArgs(false).join(" ") || "(不传)");
console.log("读配置（APPDATA 下的 user.json）:", readBackgroundMode(process.env.APPDATA + "\\xnowpost"));
// 实测降优先级：启动一个 sleep 子进程改优先级再读回来
const { spawn, execSync } = await import("node:child_process");
const c = spawn(process.execPath, ["-e", "setTimeout(()=>{},4000)"], { windowsHide: true });
await new Promise(r => setTimeout(r, 300));
const ok = await lowerPriority(c.pid, "Idle");
const actual = execSync(`powershell -NoProfile -Command "(Get-Process -Id ${c.pid}).PriorityClass"`, { windowsHide: true, encoding: "utf-8" }).trim();
console.log(`降优先级结果: 调用=${ok}  实际=${actual}  (期望 Idle)`);
c.kill();
