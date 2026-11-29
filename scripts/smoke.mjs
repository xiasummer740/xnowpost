/**
 * 端到端冒烟（2026-11-15 审计 P2-14）：不起界面、不走定时，直接验证三条主链路还活着。
 *
 *   ① FoxProfile 服务在跑（不在就自动拉起，最多等 60 秒）
 *   ② 养号脚本能真的打开环境并跑起来（默认 1 分钟；用 YT01 / TK01 / INS01 里第一个存在的）
 *   ③ 发布管线能走到"点发布之前"（`--dry-run`，不真发、不写标记）
 *   ④ 配置/定时文件可读、平台映射完整（warmup-scripts / packages 白名单）
 *
 * 用法：
 *   $env:XNOWPOST_DATA_DIR="$env:APPDATA\xnowpost"
 *   node scripts\smoke.mjs                 # 默认：养号 1 分钟 + 不跑发布
 *   node scripts\smoke.mjs --with-publish  # 再加一次 dry-run 发布（约 2~3 分钟）
 *   node scripts\smoke.mjs --minutes 2 --env YT01 --platform youtube
 *
 * 退出码：0 全过 / 1 有失败项
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolveDataDir } from '../src/paths.js';
import { warmScriptFor, WARM_SCRIPTS } from '../src/warmup-scripts.js';
import { listSessionFiles } from '../src/publisher/publish-one.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = resolveDataDir();
const argv = process.argv.slice(2);
const has = (k) => argv.includes(k);
const val = (k, d = '') => {
  const i = argv.indexOf(k);
  return i >= 0 && argv[i + 1] ? String(argv[i + 1]) : d;
};

const MINUTES = Math.max(1, Math.min(30, Number(val('--minutes', '1')) || 1));
const WITH_PUBLISH = has('--with-publish');

const results = [];
const log = (m) => console.log(m);
const item = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  log(`${ok ? '✅' : '❌'} ${name}${detail ? ` —— ${detail}` : ''}`);
};

const run = (cmd, args, { timeoutMs = 10 * 60_000 } = {}) => new Promise((resolve) => {
  const child = spawn(cmd, args, { cwd: ROOT, windowsHide: true, env: { ...process.env, XNOWPOST_DATA_DIR: DATA } });
  let out = '';
  child.stdout?.setEncoding?.('utf8');
  child.stderr?.setEncoding?.('utf8');
  child.stdout?.on?.('data', (c) => { out += c; process.stdout.write(c); });
  child.stderr?.on?.('data', (c) => { out += c; process.stderr.write(c); });
  const timer = setTimeout(() => { try { child.kill(); } catch { /* ignore */ } }, timeoutMs);
  child.on('exit', (code) => { clearTimeout(timer); resolve({ code, out }); });
});

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf-8')); } catch { return fallback; }
}

/** ① 配置/定时/映射 静态检查 */
function staticChecks() {
  const cfg = readJson(path.join(DATA, 'config', 'user.json'), null);
  item('配置可读（user.json）', !!cfg && Array.isArray(cfg.accounts), cfg ? `${(cfg.accounts || []).length} 个账号` : '解析失败');
  const jobs = readJson(path.join(DATA, 'config', 'schedule.json'), []);
  item('定时可读（schedule.json）', Array.isArray(jobs), `${Array.isArray(jobs) ? jobs.length : 0} 条任务`);
  const missing = Object.entries(WARM_SCRIPTS).filter(([, s]) => !fs.existsSync(path.join(ROOT, s)));
  item('养号脚本齐全', missing.length === 0, missing.length ? `缺 ${missing.map(([, s]) => s).join(', ')}` : `${Object.keys(WARM_SCRIPTS).join(' / ')}`);
  return cfg || { accounts: [] };
}

async function main() {
  log('════════ XNOWPost 冒烟 ════════');
  log(`数据目录: ${DATA}`);
  log('');

  const cfg = staticChecks();
  const accounts = Array.isArray(cfg.accounts) ? cfg.accounts : [];

  // 选一个存在的环境/平台
  const wantEnv = String(val('--env', '')).toUpperCase();
  const wantPlat = String(val('--platform', '')).toLowerCase();
  const pick = (wantEnv && accounts.find((a) => String(a.bitEnvId || a.browserEnv || a.name).toUpperCase() === wantEnv))
    || (wantPlat && accounts.find((a) => String(a.platform || 'tiktok').toLowerCase() === wantPlat))
    || accounts.find((a) => String(a.platform || 'tiktok').toLowerCase() === 'youtube')
    || accounts.find((a) => String(a.platform || 'tiktok').toLowerCase() === 'tiktok')
    || accounts[0];
  if (!pick) {
    item('找到可用账号', false, '配置里没有账号');
    return finish();
  }
  const env = String(pick.bitEnvId || pick.browserEnv || pick.name).toUpperCase();
  const platform = String(pick.platform || 'tiktok').toLowerCase();
  item('找到可用账号', true, `${env}（${platform}）`);

  // ① FoxProfile
  try {
    const { ensureFoxProfile } = await import('../src/collector/foxprofile.js');
    const ok = await ensureFoxProfile(process.env.FOXPROFILE_API || undefined, { waitSeconds: 60 });
    item('FoxProfile 就绪', !!ok);
  } catch (e) {
    item('FoxProfile 就绪', false, String(e.message || e).slice(0, 80));
  }

  // ② 养号 1 分钟
  const script = warmScriptFor(platform);
  if (!script) {
    item('养号脚本映射', false, `${platform} 未接`);
  } else {
    log(`\n▶︎ 养号冒烟：${env} ${MINUTES} 分钟（node ${script}）`);
    const r = await run(process.execPath, [script, '--only', env, '--minutes', String(MINUTES)], { timeoutMs: (MINUTES + 5) * 60_000 });
    // 退出码 4 = 部分完成（有的号没养起来）—— 冒烟算"脚本能跑起来但结果不理想"，单独标黄
    item('养号脚本跑通', r.code === 0, `退出码 ${r.code}`);
  }

  // ③ 发布 dry-run（可选）
  if (WITH_PUBLISH) {
    const today = new Date().toLocaleDateString('sv-SE');
    const dayDir = path.join(DATA, 'output', today);
    let sessionDir = '';
    if (fs.existsSync(dayDir)) {
      const dirs = fs.readdirSync(dayDir).filter((n) => { try { return fs.statSync(path.join(dayDir, n)).isDirectory(); } catch { return false; } }).sort().reverse();
      sessionDir = dirs.find((n) => listSessionFiles(path.join(dayDir, n)).videoFile) || '';
    }
    if (!sessionDir) {
      item('发布 dry-run', false, '今天没有带 mp4 的会话，跳过');
    } else {
      log(`\n▶︎ 发布冒烟（dry-run）：${today}/${sessionDir} → ${env}（${platform}）`);
      const r = await run(process.execPath, ['src/publisher/index.js', '--platform', platform, '--env', env, '--max', '1', '--dry-run'], { timeoutMs: 12 * 60_000 });
      item('发布 dry-run 跑通（不写标记）', r.code === 0, `退出码 ${r.code}`);
    }
  } else {
    log('\n（没传 --with-publish：跳过发布演练）');
  }

  finish();
}

function finish() {
  const bad = results.filter((r) => !r.ok);
  log('\n════════ 结果 ════════');
  for (const r of results) log(`${r.ok ? '✅' : '❌'} ${r.name}${r.detail ? ` —— ${r.detail}` : ''}`);
  log(`\n${bad.length ? `❌ ${bad.length} 项失败` : '✅ 全部通过'}`);
  process.exit(bad.length ? 1 : 0);
}

main().catch((e) => {
  console.error('❌ 冒烟异常：', e && e.stack ? e.stack : e);
  process.exit(1);
});
