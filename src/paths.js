/**
 * 统一数据目录解析 —— 全项目唯一入口
 *
 * 约定：
 *   - 打包版：主进程通过 XNOWPOST_DATA_DIR 注入 %APPDATA%/xnowpost
 *   - 开发版：回退到项目根目录
 *
 * v1.1.4 修 collector 时只改了部分模块，导致安装版读写位置分叉
 * （dedup 的历史、trends 的库、scheduler 的 TG 配置都指到了安装目录）。
 * 这里收敛为单一实现，新代码一律用它，不要再自己拼 `path.resolve('.')`。
 */
import fs from 'fs';
import path from 'path';

/** 当前生效的数据目录（**保证是绝对路径**） */
export function resolveDataDir() {
  // 去首尾空格：`set XNOWPOST_DATA_DIR=C:\XNOWPost-data & node ...` 这种 cmd 单行写法
  // 会把尾随空格一起放进变量值（2026-12-12 实测），路径一偏全盘读不到台账，而且不报错。
  const dir = String(process.env.XNOWPOST_DATA_DIR || '').trim();
  // 统一转成绝对路径：相对值在不同模块里解释可能不同（有的直接用、有的再 join），
  // 这正是 P1-3 路径分叉的成因之一。
  return dir ? path.resolve(dir) : path.resolve('.');
}

/** 数据目录下的路径拼接 */
export function dataPath(...segments) {
  return path.join(resolveDataDir(), ...segments);
}

/**
 * 命令行脚本启动自检：数据目录没设时把话说清楚，别静默写错地方。
 *
 * 2026-12-17 实测（Win11 虚拟机里直接跑 `node scripts/tk-warmup.mjs`）：
 *   · 没设 XNOWPOST_DATA_DIR，cwd 又是 app.asar.unpacked（代码目录）
 *   → 养号证据 json 写到 `resources\app.asar.unpacked\data\warmup\`，界面里看不到；
 *   → 顺手采数全部失败，日志只有一句「查不到环境 TK01 对应的账号」，
 *     看起来像账号配置丢了，其实是路径错了。
 *
 * GUI 走主进程注入的环境变量，不会走到这里的告警分支。
 * @returns {boolean} true = 数据目录可用
 */
export function warnIfDataDirUnset(log = console.log) {
  if (String(process.env.XNOWPOST_DATA_DIR || '').trim()) return true;
  const dir = resolveDataDir();
  const cfg = path.join(dir, 'config', 'user.json');
  if (fs.existsSync(cfg)) return true;   // 开发版：cwd 就是仓库根，正常
  log(`⚠️ 没设 XNOWPOST_DATA_DIR，当前解析到代码目录：${dir}`);
  log('   这次的数据会写到代码目录、界面看不到，顺手采数也会全部跳过（日志会显示「查不到环境 xx 对应的账号」）。');
  log(`   正确跑法：先 set XNOWPOST_DATA_DIR=<数据目录> 再重跑。`);
  return false;
}

/**
 * 引擎子进程的 cwd。
 *
 * 注意：数据目录 ≠ 代码目录。打包版代码在 app.asar.unpacked，
 * 数据在 %APPDATA%，因此子进程 cwd 固定为代码根目录，
 * 数据位置只通过 XNOWPOST_DATA_DIR 传递。
 */
export function resolveCodeRoot() {
  return path.resolve('.');
}

/**
 * 浏览器内核（FoxProfile / Camoufox）的环境数据目录 —— 每个环境一个子目录。
 *
 * 2026-12-01 全流程审查 P0-1：原来 5 个文件各自写死
 * `E:/software/FoxProfile/camoufox_data` —— 那是**开发机的绝对路径**。
 * 客户机装在别处（常规是 %LOCALAPPDATA%\FoxProfile）时，采集 / 养号 / 发布
 * 全部找不到 profile，报「浏览器内核里没有名为 TK07 的环境」，而且没人知道是路径问题。
 *
 * 解析顺序：
 *   ① `FOXPROFILE_DATA`（运维/测试可以指到任意位置）
 *   ② `%APPDATA%\xnowpost\kernel-data\camoufox_data`（安装包自带内核时的固定落点，
 *      仅当这个目录已经存在才算数 —— 内核代码随包放在只读的 resources 下，数据必须另存）
 *   ③ `%LOCALAPPDATA%\FoxProfile\camoufox_data`（标准安装位置，存在就用）
 *   ④ 开发机老路径（仅当它真的存在，保证这台机器行为不变）
 *   ⑤ 都没有：装了自带内核的机器回落到 ②（内核第一次跑就会往那儿写），
 *      否则维持标准位置，让上层报「内核没装」而不是静默读空目录
 */
export function resolveFoxDataDir() {
  const fromEnv = String(process.env.FOXPROFILE_DATA || '').trim();
  if (fromEnv) return path.resolve(fromEnv);

  // 自带内核（2026-12-22 A' 方案）：程序和数据分家，数据永远在 %APPDATA%\xnowpost\kernel-data。
  // 判据只看 camoufox_data 这一项目录，**不看 profiles.json**：
  // 迁移时「拷 profiles.json」和「建 camoufox_data 链接」不是原子的，链接失败（权限/杀软/跨卷）
  // 而 profiles.json 已落盘时，旧判据会把 node 侧指到一个根本不存在的目录 —— 表现就是
  // 「账号环境全部不见」，日志却写着「内核数据已接入」。2026-12-22 复审 P0-1 就是这么炸的。
  const bundledRoot = resolveKernelDataRoot();
  const bundledData = path.join(bundledRoot, 'camoufox_data');
  const isDirPath = (p) => {
    try { return fs.statSync(p).isDirectory(); } catch (_) { return false; }
  };
  if (isDirPath(bundledData)) return bundledData;

  const localApp = String(process.env.LOCALAPPDATA || '').trim();
  const standard = localApp ? path.join(localApp, 'FoxProfile', 'camoufox_data') : '';
  const legacy = 'E:/software/FoxProfile/camoufox_data';

  for (const candidate of [standard, legacy]) {
    if (!candidate) continue;
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch (_) { /* 探不到就试下一个 */ }
  }
  // 都没有：装了自带内核的机器，内核第一次跑起来就会往 kernel-data 写，跟着它走；
  // 否则维持标准位置，让上层报「内核没装」而不是静默读空目录。
  if (String(process.resourcesPath || '').trim()) return bundledData;
  return standard || legacy;
}

/** 浏览器内核的 API 根地址（默认本机 8000；内核装别处/改了端口用 FOXPROFILE_API 覆盖） */
export function resolveFoxApiBase() {
  const fromEnv = String(process.env.FOXPROFILE_API || '').trim();
  return (fromEnv || 'http://127.0.0.1:8000/api/v1').replace(/\/+$/, '');
}

/**
 * 自带内核的可写数据根（`%APPDATA%\xnowpost\kernel-data`）。
 *
 * 内核代码随安装包放在 `resources\kernel`（Program Files 下只读），
 * 而它所有路径都是 `os.path.join(os.getcwd(), FOXPROFILE_<KEY>)`。
 * 所以拉起时把 `FOXPROFILE_DATA_DIR` / `FOXPROFILE_PROFILES_FILE` / `FOXPROFILE_LOG_DIR`
 * 全指到这里，cwd 保持只读的内核目录也能正常读写。
 */
export function resolveKernelDataRoot() {
  return dataPath('kernel-data');
}

/**
 * 浏览器内核的安装根目录（数据目录的上一级，即 `.../FoxProfile`）。
 * 内核自带的 relay 脚本 / 日志目录都在它下面，同一批硬编码一起收口。
 */
export function resolveFoxHome() {
  const fromEnv = String(process.env.FOXPROFILE_HOME || '').trim();
  if (fromEnv) return path.resolve(fromEnv);
  return path.dirname(resolveFoxDataDir());
}
