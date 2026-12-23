#!/usr/bin/env node
/**
 * 把 `data/account-profiles.json` 里的 `avatarFile` 从**绝对路径**规范成**纯文件名**。
 *
 * 为什么需要（2026-12-07 老板真机：5 个号没头像）：
 *   抓资料/改资料脚本以前把「运行期绝对路径」写进 profiles，例如
 *     C:\Users\Administrator\AppData\Roaming\xnowpost\data\avatars\TK02.jpg
 *   数据目录搬到 `C:\XNOWPost-data` 之后，这条记录就指向不存在的目录，
 *   头像文件其实早就在新目录的 `data/avatars/` 下。
 *   界面判据是 `hasAvatar = fs.existsSync(...)` → false → 前端直接跳过加载 → 显示字母占位。
 *
 *   代码侧已改成「只存文件名，读的时候按当前数据目录拼」（`electron/main.js`
 *   的 `resolveAvatarFile`）。本脚本负责把**历史记录**也洗干净，避免任何
 *   不经过 `resolveAvatarFile` 的读者（改资料脚本、探针脚本）继续拿到死路径。
 *
 * 用法：
 *   node scripts/normalize-avatar-paths.mjs --dry-run   # 只看会改什么
 *   node scripts/normalize-avatar-paths.mjs             # 真改（先备份）
 *
 * 安全：
 *   · 只动 `avatarFile` 一个字段，其它字段原样保留
 *   · 改前把原文件复制到 `data/backup/account-profiles-<时间戳>.json`
 *   · 只把「绝对路径」变「文件名」；已经是文件名的跳过
 *   · 文件名对应的文件**不存在**时只告警、仍写文件名（读方会回落标准路径）
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const APP_DATA = process.env.XNOWPOST_DATA_DIR
  ? path.resolve(String(process.env.XNOWPOST_DATA_DIR || "").trim())
  : path.join(process.env.APPDATA || path.join(ROOT, 'runtime'), 'xnowpost');

const PROFILES_FILE = path.join(APP_DATA, 'data', 'account-profiles.json');
const AVATAR_DIR = path.join(APP_DATA, 'data', 'avatars');
const BACKUP_DIR = path.join(APP_DATA, 'data', 'backup');

const DRY = process.argv.includes('--dry-run');

const readJson = (f) => {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8')) || {};
  } catch (_) {
    return null;
  }
};

function main() {
  console.log('');
  console.log('  ═══ 规范化 avatarFile（绝对路径 → 文件名）═══');
  console.log(`  数据目录：${APP_DATA}`);
  console.log(`  资料文件：${PROFILES_FILE}${DRY ? '（预演，不写盘）' : ''}`);
  console.log('');

  const profiles = readJson(PROFILES_FILE);
  if (!profiles) {
    console.log('  ❌ 读不到资料文件（路径不对或 JSON 坏了）');
    process.exit(1);
  }

  const changes = [];
  const missing = [];

  for (const [env, info] of Object.entries(profiles)) {
    const cur = info && info.avatarFile;
    if (!cur || typeof cur !== 'string') continue;
    // 已经是纯文件名（没有目录分隔符、不是盘符开头）→ 跳过
    if (!path.isAbsolute(cur) && !/[\\/]/.test(cur)) continue;

    const base = path.basename(cur);
    const target = path.join(AVATAR_DIR, base);
    changes.push({ env, before: cur, after: base });
    if (!fs.existsSync(target)) missing.push({ env, base });
  }

  console.log(`  需要改：${changes.length} 条`);
  for (const c of changes) {
    console.log(`    ${c.env.padEnd(6)} ${c.before}`);
    console.log(`    ${''.padEnd(6)} → ${c.after}`);
  }

  if (missing.length) {
    console.log('');
    console.log(`  ⚠️ 其中 ${missing.length} 条的文件在 ${AVATAR_DIR} 下**不存在**（改完界面会回落标准路径，仍无图就要重抓）：`);
    for (const m of missing) console.log(`     · ${m.env}  ${m.base}`);
  }

  if (!changes.length) {
    console.log('');
    console.log('  ✅ 已经是规范写法，不用改');
    return;
  }

  if (DRY) {
    console.log('');
    console.log('  （预演结束，没写盘。去掉 --dry-run 就真改）');
    return;
  }

  // 备份
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12);
  const bak = path.join(BACKUP_DIR, `account-profiles-${stamp}.json`);
  fs.copyFileSync(PROFILES_FILE, bak);
  console.log('');
  console.log(`  💾 已备份：${bak}`);

  for (const c of changes) {
    profiles[c.env].avatarFile = c.after;
  }
  fs.writeFileSync(PROFILES_FILE, `${JSON.stringify(profiles, null, 2)}\n`, 'utf8');
  console.log(`  ✅ 已写回 ${changes.length} 条：${PROFILES_FILE}`);
}

main();
