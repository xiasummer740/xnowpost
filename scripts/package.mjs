/**
 * 打包脚本：先构建前端，再打包。
 *
 * 为什么不用 `"package": "npm run build && electron-builder"`：
 *   在本机（Windows + 实时防病毒）上，vite build 刚写完 dist 就立刻调用
 *   app-builder.exe，偶尔会撞上文件扫描占用，报
 *   ERR_ELECTRON_BUILDER_CANNOT_EXECUTE 直接失败 —— 每次都要手动重试。
 *   这里加一个短暂等待 + 自动重试，把这件事消化掉。
 *
 * 同时强制"先构建前端"：electron-builder 打的是 dist/ 里现成的产物，
 * 忘了 build 就会出现"引擎是新的、界面是旧的"（真实踩过：装的是 1.3.2，界面写 1.3.1）。
 */
import { spawnSync, execSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';

const isWin = process.platform === 'win32';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 把「打包用的这个 node.exe」塞进安装包根目录。
 *
 * 背景（2026-12-21 装机实录）：主进程和调度器都要 spawn node 去跑 src/index.js，
 * 它们找 node 的第一优先是 `<安装目录>\node.exe`（electron/main.js:350、
 * src/scheduler.js:92），找不到才回退 `where node`，最后回退字面量 'node'。
 * 用户机上既没有同目录 node.exe、也没有 PATH 里的 node，
 * 于是每个用户装完都是「⚠️ 调度器启动失败: spawn node ENOENT，10s 后重试」——
 * 定时任务永远不跑，界面却看不出毛病（错误只在日志里）。
 *
 * 用 process.execPath 而不是写死 C:\Node.js\node.exe：谁打包就带谁那台机器的 node，
 * 版本与测试跑过的一致，换机器也不用手改配置。
 */
async function stageNodeRuntime() {
  const src = process.execPath;
  const dir = path.join(process.cwd(), 'build', 'node-runtime');
  const dst = path.join(dir, 'node.exe');

  // 断言一：名字得对。若打包机用 volta / fnm / pkg / bun 之类，
  // process.execPath 可能指向 shim 或别的 exe —— 那样会被原样复制成 node.exe，
  // 装机后照样 spawn 不起来，而且**打包时一声不响**。宁可这里停下。
  if (path.basename(src).toLowerCase() !== 'node.exe') {
    console.error(`❌ 内置 node 运行时失败：process.execPath 不是 node.exe（${src}）`);
    process.exit(1);
  }

  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(src, dst);

  // 断言二：体积必须与源一致、且够大。名字拦不住 volta / fnm 的壳 —— 它们也叫 node.exe、
  // 转发给真 node 后 `--version` 照样打印 v24.x，只有体积能区分 88 MB 真身和几百 KB 的壳。
  // 顺带挡住「拷到半截」「被杀软换成 0 字节」。
  const srcSize = fs.statSync(src).size;
  const dstSize = fs.statSync(dst).size;
  if (dstSize !== srcSize || srcSize < 20 * 1024 * 1024) {
    console.error(`❌ 内置 node 运行时体积不对：源 ${srcSize} B / 副本 ${dstSize} B（真 node 约 88 MB，小于 20 MB 一律当壳）`);
    process.exit(1);
  }

  // 断言三：复制出来的二进制真能跑。刚 copy 完立刻执行正撞 Windows Defender 的
  // 「写入即扫描」窗口（本文件开头记过 app-builder 撞扫描的先例），偶发 EACCES，
  // 所以重试 3 次；失败时把 status/signal/error.code 全打出来，别让人对着空输出猜。
  let ver = '';
  let failure = '';
  for (let attempt = 0; attempt < 3; attempt++) {
    const probe = spawnSync(dst, ['--version'], { encoding: 'utf8', windowsHide: true, timeout: 15_000 });
    ver = (probe.stdout || '').trim();
    if (probe.status === 0 && /^v\d+\./.test(ver)) { failure = ''; break; }
    failure = `status=${probe.status} signal=${probe.signal || '-'} error=${probe.error?.code || '-'} stdout="${ver}"`;
    if (attempt < 2) await sleep(300 * (attempt + 1));
  }
  if (failure) {
    console.error(`❌ 内置 node 运行时自检失败（重试 3 次仍不行）：${dst} ${failure}`);
    process.exit(1);
  }

  const mb = (fs.statSync(dst).size / 1024 / 1024).toFixed(1);
  console.log(`▶ 0/3 内置 node 运行时：${src} → build/node-runtime/node.exe (${mb} MB, ${ver})`);
  return dst;
}

/**
 * 把浏览器内核（FoxProfile）组装进 build/kernel，随包发给用户 —— 2026-12-22 老板选 A'。
 *
 * 为什么不直接拷本机的 .venv：venv 不可重定位。实测把 pyvenv.cfg 的 home 指到不存在的
 * 路径后，`python.exe -c "import fastapi"` 直接 `No Python at '...'`（退出码 103）——
 * venv 里既没有 python311.dll 也没有标准库，全靠基座解释器。用户机上没有那套 Python，
 * 拷过去就是装完起不了内核。
 *
 * 所以用官方 embeddable 包（自带 dll + python311.zip 标准库），把依赖的 site-packages
 * 塞进去，再用 ._pth 写死搜索路径。三个坑都得处理：
 *   1. embeddable 默认不跑 site.py → 任何 .pth 都不生效，pywin32 的 win32 / win32\lib /
 *      pythonwin 必须手写进 python311._pth；
 *   2. pywin32 的 pywintypes311.dll / pythoncom311.dll 在 site-packages\pywin32_system32\，
 *      不平铺到 site-packages 根，`import pywintypes` 就失败（内核第一屏就挂）；
 *   3. 内核所有路径都是 os.path.join(os.getcwd(), FOXPROFILE_*)，
 *      运行时必须把 FOXPROFILE_DATA_DIR 等指到 AppData（见 kernel-bootstrap.js 的 kernelDataEnv）。
 *
 * 账号数据（camoufox_data / profiles.json / logs）一律不拷 —— 那是开发机上的真实环境。
 */
async function stageKernelRuntime() {
  const root = process.cwd();
  const dst = path.join(root, 'build', 'kernel');
  const pyDst = path.join(dst, 'python');
  const EMBED_URL = 'https://www.python.org/ftp/python/3.11.9/python-3.11.9-embed-amd64.zip';

  // 幂等：组装好就跳过（省 4 分钟）。要重来：删 build/kernel 或加 --refresh-kernel。
  const refresh = process.argv.includes('--refresh-kernel');
  if (!refresh && fs.existsSync(path.join(pyDst, 'python311.dll')) && fs.existsSync(path.join(dst, 'src', 'main.py'))) {
    // 短路这条路上也必须过关键断言：上一次组装可能停在「看着像好了」的半路
    // （Ctrl-C、蓝屏、Defender 扫到一半），把这种目录直接塞进安装包比重新组装更糟
    // （2026-12-22 复审 P2-3）。
    for (const bad of ['camoufox_data', 'profiles.json', 'logs']) {
      const p = path.join(dst, bad);
      if (fs.existsSync(p)) {
        fs.rmSync(p, { recursive: true, force: true });
        console.warn(`⚠️ build/kernel 里混进了 ${bad}，已清掉`);
      }
    }
    if (!fs.existsSync(path.join(pyDst, 'pythonw.exe'))) {
      console.error('❌ build/kernel 缺少 python\\pythonw.exe（组装不完整），请加 --refresh-kernel 重来');
      process.exit(1);
    }
    const siteMb = dirSize(path.join(pyDst, 'Lib', 'site-packages')) / 1024 / 1024;
    if (siteMb < 50) {
      console.error(`❌ build/kernel 的 site-packages 只有 ${siteMb.toFixed(1)} MB（组装不完整），请加 --refresh-kernel 重来`);
      process.exit(1);
    }
    const mb = (dirSize(dst) / 1024 / 1024).toFixed(1);
    console.log(`▶ 0/3 内置浏览器内核：build/kernel 已就绪（${mb} MB），跳过组装`);
    return dst;
  }

  // 内核源码从本机装好的 FoxProfile 取。顺序与 src/kernel-bootstrap.js 一致，
  // 否则「打包用的这一份」和「运行时找的那一份」可能是两个版本。
  const sources = [
    process.env.FOXPROFILE_HOME,
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'FoxProfile') : '',
    'E:/software/FoxProfile',
  ].filter(Boolean);
  const home = sources.find((p) => {
    try {
      return fs.existsSync(path.join(p, 'src', 'main.py'));
    } catch {
      return false;
    }
  });
  if (!home) {
    console.error(`❌ 内置浏览器内核失败：本机找不到 FoxProfile 源码（试过 ${sources.join(' / ')}）`);
    process.exit(1);
  }

  const siteSrc = path.join(home, '.venv', 'Lib', 'site-packages');
  if (!fs.existsSync(siteSrc)) {
    console.error(`❌ 内置浏览器内核失败：${siteSrc} 不存在（内核依赖在这个 venv 里，先按 README 装一遍 FoxProfile）`);
    process.exit(1);
  }

  console.log(`▶ 0/3 组装内置浏览器内核：${home} → build/kernel（首次 3~5 分钟，之后秒过）`);
  fs.mkdirSync(dst, { recursive: true });

  // ① embeddable Python：解压 10 MB 的 zip，缓存解压结果，避免每次重下
  const cache = path.join(root, 'build', 'python-embed');
  if (!fs.existsSync(path.join(cache, 'python311.dll'))) {
    const zip = path.join(cache, 'python-embed.zip');
    fs.mkdirSync(cache, { recursive: true });
    if (!fs.existsSync(zip)) {
      console.log(`   ↓ 下载 embeddable Python 3.11.9（约 10 MB）：${EMBED_URL}`);
      const r = spawnSync('curl.exe', ['-L', '--fail', '--silent', '--show-error', '-o', zip, EMBED_URL], {
        stdio: 'inherit',
        windowsHide: true,
        timeout: 300_000,
      });
      if (r.status !== 0 || !fs.existsSync(zip)) {
        console.error(`❌ 下载 embeddable Python 失败（curl 退出码 ${r.status}）；也可手动下 ${EMBED_URL} 存到 ${zip}`);
        process.exit(1);
      }
    }
    const u = spawnSync('tar.exe', ['-xf', zip, '-C', cache], { stdio: 'inherit', windowsHide: true, timeout: 120_000 });
    if (u.status !== 0) {
      console.error(`❌ 解压 embeddable Python 失败（tar 退出码 ${u.status}）`);
      process.exit(1);
    }
  }
  if (fs.existsSync(pyDst)) fs.rmSync(pyDst, { recursive: true, force: true });
  copyDir(cache, pyDst, (name) => name !== 'python-embed.zip');

  // ② 依赖：拷 site-packages（约 280 MB）
  const siteDst = path.join(pyDst, 'Lib', 'site-packages');
  fs.mkdirSync(siteDst, { recursive: true });
  copyDir(siteSrc, siteDst);

  // ③ pywin32 的 dll 平铺到 site-packages 根（见函数头第 2 条）
  const pywin = path.join(siteDst, 'pywin32_system32');
  if (fs.existsSync(pywin)) {
    for (const f of fs.readdirSync(pywin)) {
      if (!f.toLowerCase().endsWith('.dll')) continue;
      fs.copyFileSync(path.join(pywin, f), path.join(siteDst, f));
    }
  }

  // ④ ._pth：embeddable 下这文件就是 sys.path 全集
  fs.writeFileSync(path.join(pyDst, 'python311._pth'), [
    'python311.zip',
    '.',
    'Lib\\site-packages',
    'Lib\\site-packages\\win32',
    'Lib\\site-packages\\win32\\lib',
    'Lib\\site-packages\\pythonwin',
    '..',
  ].join('\n') + '\n', 'ascii');

  // ⑤ 内核源码
  copyDir(path.join(home, 'src'), path.join(dst, 'src'));
  for (const f of ['pyproject.toml', 'requirements.txt']) {
    const from = path.join(home, f);
    if (fs.existsSync(from)) fs.copyFileSync(from, path.join(dst, f));
  }

  // ⑥ 断言一：账号数据一个都不许进来
  for (const bad of ['camoufox_data', 'profiles.json', 'logs']) {
    const p = path.join(dst, bad);
    if (fs.existsSync(p)) {
      fs.rmSync(p, { recursive: true, force: true });
      console.warn(`⚠️  已从 build/kernel 删掉账号数据：${bad}（它不该进安装包）`);
    }
  }

  // ⑦ 断言二：自足性 —— dll 与标准库都在，不依赖任何系统 Python
  for (const f of ['python311.dll', 'python311.zip', 'pythonw.exe']) {
    if (!fs.existsSync(path.join(pyDst, f))) {
      console.error(`❌ 内置浏览器内核不自足：缺 python\\${f}（embeddable 解压不全）`);
      process.exit(1);
    }
  }
  if (!fs.existsSync(path.join(dst, 'src', 'main.py'))) {
    console.error('❌ 内置浏览器内核缺少 src\\main.py 启动入口');
    process.exit(1);
  }
  const siteMb = dirSize(siteDst) / 1024 / 1024;
  if (siteMb < 50) {
    console.error(`❌ 内置浏览器内核依赖太少：site-packages 只有 ${siteMb.toFixed(1)} MB（正常约 280 MB）`);
    process.exit(1);
  }

  // ⑧ 断言三：真能 import。刚拷完就执行会撞 Defender 的写入即扫描，重试三次；
  //    失败时把 status/stdout/stderr 全打出来，别让人对着空输出猜。
  let out = '';
  let failure = '';
  for (let attempt = 0; attempt < 3; attempt++) {
    const probe = spawnSync(
      path.join(pyDst, 'python.exe'),
      ['-c', 'import sys, fastapi, uvicorn, mcp, camoufox, pywintypes; print(sys.version.split()[0])'],
      { encoding: 'utf8', windowsHide: true, timeout: 60_000 },
    );
    const stdout = (probe.stdout || '').trim();
    const stderr = (probe.stderr || '').trim().split('\n').pop() || '';
    if (probe.status === 0) { out = stdout; failure = ''; break; }
    failure = `status=${probe.status} stdout="${stdout}" stderr="${stderr}"`;
    if (attempt < 2) await sleep(500 * (attempt + 1));
  }
  if (failure) {
    console.error(`❌ 内置浏览器内核自检失败（重试 3 次仍不行）：${failure}`);
    process.exit(1);
  }

  const mb = (dirSize(dst) / 1024 / 1024).toFixed(1);
  console.log(`▶ 0/3 内置浏览器内核就绪：build/kernel (${mb} MB, Python ${out})`);
  return dst;
}

/** 目录递归求和（精度到字节，只在打包时打日志和做体积断言用） */
function dirSize(dir) {
  let total = 0;
  const stack = [dir];
  while (stack.length) {
    const cur = stack.pop();
    let entries = [];
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const p = path.join(cur, e.name);
      if (e.isDirectory()) {
        stack.push(p);
      } else {
        try { total += fs.statSync(p).size; } catch { /* 被删/被占用，略过 */ }
      }
    }
  }
  return total;
}

/** 递归拷贝；filter(name, fullPath) 返回 false 则跳过该条目 */
function copyDir(from, to, filter) {
  let entries = [];
  try {
    entries = fs.readdirSync(from, { withFileTypes: true });
  } catch {
    return;
  }
  fs.mkdirSync(to, { recursive: true });
  for (const e of entries) {
    const srcPath = path.join(from, e.name);
    const dstPath = path.join(to, e.name);
    if (typeof filter === 'function' && !filter(e.name, srcPath)) continue;
    if (e.isDirectory()) copyDir(srcPath, dstPath, filter);
    else fs.copyFileSync(srcPath, dstPath);
  }
}

function run(cmd, args) {
  const r = spawnSync(cmd, args, {
    stdio: 'inherit',
    shell: isWin,
    windowsHide: true,   // 项目硬规则：不弹 CMD 窗口
  });
  return r.status === 0;
}

const npx = isWin ? 'npx.cmd' : 'npx';

await stageNodeRuntime();
await stageKernelRuntime();

console.log('▶ 1/3 构建前端 (vite build)');
if (!run(npx, ['vite', 'build'])) {
  console.error('❌ 前端构建失败，已中止');
  process.exit(1);
}

// 给文件系统和杀毒软件一点时间收手
await sleep(3000);

// 默认打完包自动上传到 GitHub Release（配置见 electron-builder.yml 的 publish 段）。
// 想只本地打包：node scripts/package.mjs --no-publish
// 上传凭据优先级：环境变量 GH_TOKEN / GITHUB_TOKEN → gh CLI 已登录账号 → 降级为不上传。
const NO_PUBLISH = process.argv.includes('--no-publish');
let publishMode = 'never';

if (!NO_PUBLISH) {
  if (!process.env.GH_TOKEN && !process.env.GITHUB_TOKEN) {
    try {
      const t = execSync('gh auth token', {
        encoding: 'utf8',
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
      if (t) {
        process.env.GH_TOKEN = t;
        console.log('🔑 已从 gh CLI 读取上传凭据');
      }
    } catch {
      // gh 未安装或未登录，走下面的降级分支
    }
  }
  if (process.env.GH_TOKEN || process.env.GITHUB_TOKEN) {
    publishMode = 'always';
  } else {
    console.warn('⚠️  未找到 GitHub 凭据（GH_TOKEN 或 gh auth login），本次只做本地打包');
  }
}

const builderArgs = ['electron-builder', '--publish', publishMode,
  '--config.electronDist=node_modules/electron/dist'];

for (let attempt = 1; attempt <= 3; attempt++) {
  console.log(`▶ 2/3 打包 (第 ${attempt} 次)`);
  if (run(npx, builderArgs)) {
    console.log('✅ 打包完成');
    process.exit(0);
  }
  if (attempt < 3) {
    console.log(`⏳ 打包失败（多为文件被占用），${attempt * 5} 秒后重试...`);
    await sleep(attempt * 5000);
  }
}

console.error(`❌ 打包连续 3 次失败，请检查 release/${path.sep} 目录是否被占用`);
process.exit(1);
