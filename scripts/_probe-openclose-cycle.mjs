// 一次性探针：连续「开 → 关」两轮，验证「关闭没退干净 → 下一次启动卡 150 秒」是否被修掉
// 用法：$env:XNOWPOST_DATA_DIR="$env:APPDATA\xnowpost"; node scripts/_probe-openclose-cycle.mjs TK02 2
import path from 'node:path';
import fs from 'node:fs';
import { openFoxProfile, foxBase, closeFoxProfile, foxRunning } from '../src/collector/foxprofile.js';

const env = process.argv[2] || 'TK02';
const rounds = Number(process.argv[3]) || 2;
const dataRoot = process.env.XNOWPOST_DATA_DIR || path.join(process.env.APPDATA || '', 'xnowpost');
const cfg = JSON.parse(fs.readFileSync(path.join(dataRoot, 'config', 'user.json'), 'utf8'));
const base = foxBase(cfg.foxprofileBase);

for (let i = 1; i <= rounds; i += 1) {
  const t0 = Date.now();
  let ok = false;
  try {
    await openFoxProfile(env, base, { focus: false });
    ok = true;
  } catch (e) {
    console.log(`❌ 第 ${i} 轮启动失败（${Math.round((Date.now() - t0) / 1000)}s）: ${String(e.message || e).slice(0, 160)}`);
  }
  if (ok) {
    const run = await foxRunning(base).catch(() => []);
    console.log(`✅ 第 ${i} 轮启动成功（${Math.round((Date.now() - t0) / 1000)}s），running=${JSON.stringify(run)}`);
  }
  await closeFoxProfile(env, base);
  const left = await foxRunning(base).catch(() => []);
  console.log(`   第 ${i} 轮关闭后 running=${JSON.stringify(left)}`);
}
