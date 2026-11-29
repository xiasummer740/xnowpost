import axios from "axios";
import fs from "fs-extra";
import path from "path";
const base = "http://127.0.0.1:8000/api/v1";
const ENV = "INS07";
const dir = `E:/software/FoxProfile/camoufox_data/${ENV}`;
const exists = async () => (await axios.get(`${base}/profiles`, { timeout: 15000, validateStatus: () => true }))
  .data?.profiles?.some(p => p.name === ENV) || false;
const create = (port) => axios.post(`${base}/profiles`, {
  name: ENV, proxy: `socks5://127.0.0.1:${port}`, os_type: "windows", engine: "camoufox", locale: "zh-CN",
}, { timeout: 120000, validateStatus: () => true });
const remove = () => axios.delete(`${base}/profiles/${ENV}`, { timeout: 60000, validateStatus: () => true });

console.log("=== 第 1 轮：建 " + ENV + " ===");
console.log("建之前存在吗:", await exists());
const c1 = await create(1105);
console.log("创建:", c1.status, "→ 存在:", await exists(), "| 目录:", fs.existsSync(dir));

console.log("\n=== 删掉 ===");
const d1 = await remove();
console.log("删除:", d1.status, "→ 存在:", await exists(), "| 目录:", fs.existsSync(dir));

console.log("\n=== 第 2 轮：再用同一个名字建 ===");
const c2 = await create(1105);
console.log("创建:", c2.status, String(c2.data?.detail || "").slice(0, 80));
const ok = await exists();
console.log("→ 存在:", ok, "| 目录:", fs.existsSync(dir));
console.log(ok ? "✅ 删除后可以干净地重新使用同一个环境名" : "❌ 重建失败");

// 清理测试痕迹
if (ok) { await remove(); console.log("\n已清理测试环境（删除后存在:", await exists(), "）"); }
