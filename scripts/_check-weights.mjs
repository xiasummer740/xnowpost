import { pickStrategy } from "../src/engine/strategy.js";
const counts = {};
for (let i = 0; i < 2000; i++) {
  const s = pickStrategy("overseas");
  counts[s.label] = (counts[s.label] || 0) + 1;
}
const total = Object.values(counts).reduce((a,b)=>a+b,0);
for (const [k,v] of Object.entries(counts).sort((a,b)=>b[1]-a[1])) {
  console.log(`  ${k}: ${(v/total*100).toFixed(1)}%`);
}
