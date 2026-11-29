/** 指纹体检：16 个环境的指纹"分散度"审计。
 *
 *  目的不是罗列数据，而是回答一个问题：**平台看到的 16 个号，有多少个维度是一模一样的。**
 *  全同维度就是关联特征 —— 平台把不同账号串成同一台机器的依据。
 *
 *  它读三类来源：
 *    1. camoufox_data/<env>/fingerprint.json  —— 每个环境持久化的指纹
 *    2. profiles.json                        —— 每环境配的 proxy/timezone/locale/os_type
 *    3. camoufox 已装版本                     —— 决定 UA 字符串
 *  并把 camoufox 启动时会做的"矫正"也算进去（否则报表会骗人）：
 *    - screen 低于 MODERN_SCREEN_FLOOR(1366x768) 会被抬到 1366x768
 *    - UA 由已装浏览器版本重写，指纹里存的版本号不生效
 *    - hardwareConcurrency 只有开了 pin_cpu_cores 才跟随指纹，否则一律宿主核数
 *
 *  用法：
 *    node scripts/fp-audit.mjs            只读文件，秒级
 *    node scripts/fp-audit.mjs --proxy    额外查每个代理出口 IP（较慢，用于发现同 IP 多号）
 */
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

const FOX = 'E:\\software\\FoxProfile';
const FP_BASE = join(FOX, 'camoufox_data');
const PROFILES = join(FOX, 'profiles.json');
const CHECK_PROXY = process.argv.includes('--proxy');

// ── 已装 camoufox 版本（决定真实 UA）─────────────────────────────
let installedVer = 'unknown';
try {
  const out = execFileSync(
    join(FOX, '.venv', 'Scripts', 'python.exe'),
    ['-c', 'from camoufox.pkgman import installed_verstr; print(installed_verstr())'],
    // windowsHide：不加会弹出一个 python 控制台黑窗（CLAUDE.md CMD 弹窗零容忍）
    { encoding: 'utf8', timeout: 60000, windowsHide: true },
  );
  installedVer = out.trim();
} catch {
  installedVer = '读取失败';
}
const uaMajor = (installedVer.match(/(\d+)\./) || [])[1] || '?';

// ── 收集 ────────────────────────────────────────────────────────
const profiles = JSON.parse(readFileSync(PROFILES, 'utf8'));
const envs = Object.keys(profiles).sort();

const rows = [];
for (const env of envs) {
  const fpPath = join(FP_BASE, env, 'fingerprint.json');
  const p = profiles[env] || {};
  if (!existsSync(fpPath)) {
    rows.push({ env, missing: true, ...p });
    continue;
  }
  const fp = JSON.parse(readFileSync(fpPath, 'utf8')).fingerprint || {};
  const nav = fp.navigator || {};
  const scr = fp.screen || {};
  const uaRaw = String(nav.userAgent || '');

  // 模拟 camoufox 启动时的矫正
  const rawW = scr.width || 0;
  const rawH = scr.height || 0;
  const effW = Math.max(rawW, 1366);
  const effH = Math.max(rawH, 768);

  rows.push({
    env,
    // 文件里的值
    fpScreen: `${rawW}x${rawH}`,
    fpCores: nav.hardwareConcurrency,
    fpUaVer: (uaRaw.match(/Firefox\/(\d+)/) || [])[1],
    // 启动后实际会暴露的值
    screen: `${effW}x${effH}`,
    screenClipped: effW !== rawW || effH !== rawH,
    cores: nav.hardwareConcurrency, // pin_cpu_cores 已开 → 跟随指纹
    ua: `Firefox/${uaMajor}`,
    // 配置侧
    tz: p.timezone || null,
    locale: p.locale || null,
    os: p.os_type || null,
    proxy: p.proxy || null,
    // 原生差异维度
    fonts: (fp.allFonts || []).length,
    voices: (fp.voices || []).length,
    webgl: String(fp.webgl?.renderer ?? fp.gpu?.renderer ?? '-').slice(0, 42),
    touch: nav.maxTouchPoints,
  });
}

const ok = rows.filter((r) => !r.missing);

// ── 分布表 ──────────────────────────────────────────────────────
const DIMS = [
  ['screen', '屏幕分辨率', 'fixed'],
  ['ua', 'User-Agent', 'fixed'],
  ['cores', 'CPU 核数', 'varies'],
  ['tz', '时区', 'varies'],
  ['locale', '语言', 'varies'],
  ['os', '操作系统', 'fixed'],
  ['fonts', '字体数量', 'varies'],
  ['voices', '语音数量', 'varies'],
  ['webgl', 'WebGL renderer', 'varies'],
  ['touch', 'maxTouchPoints', 'varies'],
];

console.log(`环境 ${envs.length} 个（有指纹 ${ok.length}）· 已装 camoufox ${installedVer}`);
console.log('打码规则：distinct=1 表示所有环境一模一样，是最硬的关联特征\n');

const sameDims = [];
for (const [key, label, kind] of DIMS) {
  const vals = ok.map((r) => String(r[key] ?? 'null'));
  const uniq = new Set(vals);
  const counts = {};
  for (const v of vals) counts[v] = (counts[v] || 0) + 1;
  const top = Object.entries(counts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([v, n]) => (n > 1 ? `${v} ×${n}` : v))
    .join('  |  ');
  const flag = uniq.size === 1 ? '全同' : `${uniq.size} 种`;
  console.log(`  ${label.padEnd(16)} ${flag.padEnd(6)} ${top}`);
  if (uniq.size === 1) sameDims.push({ key, label, value: [...uniq][0], kind });
}

// ── 诊断 ────────────────────────────────────────────────────────
console.log('\n=== 全同维度逐条判读 ===');
const KNOWN = {
  screen: '文件里各环境不同也可能被 floor 抬成同一个 —— 这个系统里已确认全部落 1366x1024。改它要铺开 ≥1366 的分辨率。',
  ua: '由已装浏览器版本重写，指纹里的版本号无效。分散只能靠装多个 camoufox 版本 + 按环境指定。',
  cores: '没开 pin_cpu_cores 时一律退回宿主核数 —— 检查 runner.py 里的 pin_cpu_cores 是否还在。',
  tz: '时区必须跟随代理出口。全同时要核对每个环境代理的实际出口城市。',
  locale: '语言跟随 locale 配置，全 en-US 对美国号是正常的。',
  os: 'os_type 全 windows 是配置选择；混布 macos/linux 要与出口地区和字体集匹配，改错反而更假。',
};
for (const d of sameDims) {
  console.log(`\n  ⚠ ${d.label} = ${d.value}`);
  console.log(`    ${KNOWN[d.key] || '需要人工判断。'}`);
}

// ── 逐环境明细 ──────────────────────────────────────────────────
console.log('\n=== 逐环境明细（启动后预计实际值）===');
console.log('env    screen      cores  ua              tz                        fonts voices touch');
console.log('-----  ----------  -----  --------------  ------------------------  ----- ------ -----');
for (const r of ok) {
  console.log(
    `${r.env.padEnd(6)} ${r.screen.padEnd(11)} ${String(r.cores).padEnd(6)} ` +
      `${r.ua.padEnd(15)} ${String(r.tz).padEnd(25)} ${String(r.fonts).padEnd(5)} ` +
      `${String(r.voices).padEnd(6)} ${r.touch}`,
  );
}

// ── 代理出口重复检查 ────────────────────────────────────────────
if (CHECK_PROXY) {
  console.log('\n=== 代理出口 IP（重复 = 多个号共用一个出口，比指纹重复更严重）===');
  const seen = new Map();
  for (const r of ok) {
    if (!r.proxy) continue;
    const port = (r.proxy.match(/:(\d+)$/) || [])[1];
    if (!port) continue;
    try {
      const out = execFileSync(
        join(FOX, '.venv', 'Scripts', 'python.exe'),
        [
          '-c',
          `import requests,json
try:
    r=requests.get("http://ip-api.com/json/?fields=status,query,regionName,city,timezone",proxies={"http":"socks5h://127.0.0.1:${port}","https":"socks5h://127.0.0.1:${port}"},timeout=12)
    print(json.dumps(r.json()))
except Exception as e:
    print(json.dumps({"status":"fail","err":str(e)[:60]}))`,
        ],
        // windowsHide：同上一处，不加会闪 python 控制台
        { encoding: 'utf8', timeout: 40000, windowsHide: true },
      );
      const d = JSON.parse(out.trim());
      if (d.status === 'success') {
        const tag = seen.has(d.query) ? `  ⚠ 与 ${seen.get(d.query)} 同 IP` : '';
        seen.set(d.query, seen.has(d.query) ? seen.get(d.query) : r.env);
        console.log(`  ${r.env.padEnd(6)} :${port.padEnd(5)} ${d.query.padEnd(16)} ${d.city.padEnd(16)} tz=${d.timezone}${tag}`);
      } else {
        console.log(`  ${r.env.padEnd(6)} :${port.padEnd(5)} 查询失败 ${d.err || ''}`);
      }
    } catch (e) {
      console.log(`  ${r.env.padEnd(6)} :${port.padEnd(5)} 失败 ${String(e.message).slice(0, 60)}`);
    }
  }
}
