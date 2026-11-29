import { parseAccountLine } from "../src/run-accounts.js";
const lines = [
  "✅ INS09  正常完成  看 11 条/189 秒 · 赞 1 · 关注 0",
  "❌ INS08  一条视频都没播起来  看 0 条/0 秒 · 赞 0 · 关注 0",
  "⚠️ INS03  账号被平台要求验证",
  "✅ TK01 看了 40 条（真播 40 条，共 562 秒） · 赞4",
  "✅ 批量 · 账号 01（1/11） 完成",
  "✅ 批量 · INS02 发布成功",
  "✅ 01: {\"followers\":123}",
  "🌐 打开指纹环境 INS09（Ins）...",
  "✅ 指纹环境 TK05 已关闭",
  "▶️ 第 3 条 [abc]：看 4 秒",
];
for (const l of lines) {
  const r = parseAccountLine(l);
  console.log(`  ${r ? `✅ env=${r.env.padEnd(6)} level=${r.level}` : "（不认）"} ← ${l.slice(0, 52)}`);
}
