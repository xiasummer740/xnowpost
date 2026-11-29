/**
 * 18:00 批量的发布前预检：11 个号的登录态（和调度器 precheckLogin 同一份实现）。
 *
 * 用法：node scripts\_preflight-1800.mjs
 * 退出码：0 全部已登录 / 1 有号掉登录（18:00 会被跳过，白瞎这一轮）
 */
import { checkLogins, describeLogin } from '../src/login-state.js';

const envs = Array.from({ length: 11 }, (_, i) => `TK${String(i + 1).padStart(2, '0')}`);
const map = await checkLogins(envs);

const out = [];
const unknown = [];
for (const env of envs) {
  const one = map[env];
  out.push(describeLogin(one));
  if (one.state === 'out') unknown.push(env);
}

console.log(out.join('\n'));
console.log('');
if (unknown.length) {
  console.log(`❌ ${unknown.length} 个号掉登录：${unknown.join(', ')}（18:00 会跳过它们）`);
  process.exitCode = 1;
} else {
  console.log(`✅ ${envs.length} 个号全部已登录`);
}
