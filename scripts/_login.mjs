import { checkLogins } from '../src/login-state.js';

const envs = ['TK01','TK02','TK03','TK04','TK05','TK06','TK07','TK08','TK09','TK10','TK11'];
const map = await checkLogins(envs);
let ok = 0, out = 0, unk = 0;
console.log('环境   状态        说明');
console.log('-'.repeat(70));
for (const [env, r] of Object.entries(map)) {
  const st = r.state === 'in' ? '✅ 已登录' : r.state === 'out' ? '❌ 未登录' : '⚠️ 未知';
  if (r.state === 'in') ok++;
  else if (r.state === 'out') out++;
  else unk++;
  const extra = r.cookie || r.name || r.detail || r.reason || '';
  console.log(`${env.padEnd(6)} ${st.padEnd(11)} ${String(extra).slice(0, 50)}`);
}
console.log('-'.repeat(70));
console.log(`已登录 ${ok} / 未登录 ${out} / 未知 ${unk}（共 ${Object.keys(map).length}）`);
