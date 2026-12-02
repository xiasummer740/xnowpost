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
  const dir = process.env.XNOWPOST_DATA_DIR;
  // 统一转成绝对路径：相对值在不同模块里解释可能不同（有的直接用、有的再 join），
  // 这正是 P1-3 路径分叉的成因之一。
  return dir ? path.resolve(dir) : path.resolve('.');
}

/** 数据目录下的路径拼接 */
export function dataPath(...segments) {
  return path.join(resolveDataDir(), ...segments);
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
 *   ② `%LOCALAPPDATA%\FoxProfile\camoufox_data`（标准安装位置，存在就用）
 *   ③ 开发机老路径（仅当它真的存在，保证这台机器行为不变）
 *   ④ 都没装：返回标准位置，让上层报「内核没装」而不是静默读空目录
 */
export function resolveFoxDataDir() {
  const fromEnv = String(process.env.FOXPROFILE_DATA || '').trim();
  if (fromEnv) return path.resolve(fromEnv);

  const localApp = String(process.env.LOCALAPPDATA || '').trim();
  const standard = localApp ? path.join(localApp, 'FoxProfile', 'camoufox_data') : '';
  const legacy = 'E:/software/FoxProfile/camoufox_data';

  for (const candidate of [standard, legacy]) {
    if (!candidate) continue;
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch (_) { /* 探不到就试下一个 */ }
  }
  return standard || legacy;
}

/** 浏览器内核的 API 根地址（默认本机 8000；内核装别处/改了端口用 FOXPROFILE_API 覆盖） */
export function resolveFoxApiBase() {
  const fromEnv = String(process.env.FOXPROFILE_API || '').trim();
  return (fromEnv || 'http://127.0.0.1:8000/api/v1').replace(/\/+$/, '');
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
