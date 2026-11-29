// 模拟 main.js 的那段逻辑，用当前时间跑一遍
const now = new Date();
const nowMin = now.getHours() * 60 + now.getMinutes();
const tasks = [["02:00"],["06:00"],["07:00"],["12:51"]];
console.log("现在:", now.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" }), `(${nowMin} 分)`);
for (const [t] of tasks) {
  const [h, m] = t.split(":").map(Number);
  const at = h * 60 + m;
  let day, mins;
  if (at > nowMin) { day = "今天"; mins = at - nowMin; }
  else { day = "明天"; mins = 24*60 - nowMin + at; }
  const hh = Math.floor(mins/60), mm = mins % 60;
  const inText = hh ? `${hh} 小时 ${mm} 分` : `${mm} 分钟`;
  console.log(`  ${t} → ${day} ${inText}`);
}
