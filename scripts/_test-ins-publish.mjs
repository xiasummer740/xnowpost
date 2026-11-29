/**
 * 直接调 Ins 发布器（绕过 output 扫描），用来在真号上校准 Create 弹窗流程。
 *
 * 为什么单独一个脚本：`src/publisher/index.js` 的 CLI 会先扫描"今天未发布的会话"，
 * 而现在 output 里的会话都已经发过了 → 拿不到测试素材。这里直接指定一条视频喂给发布器。
 *
 * 用法：
 *   $env:XNOWPOST_DATA_DIR = "$env:APPDATA\xnowpost"
 *   node scripts\_test-ins-publish.mjs --env INS01 --video D:\a.mp4 --dry-run
 *   node scripts\_test-ins-publish.mjs --env INS01 --video D:\a.mp4            # 真发
 *   node scripts\_test-ins-publish.mjs --env INS01 --session am_0731 --dry-run # 从已有会话取
 */
import fs from 'fs-extra';
import path from 'path';
import { resolveDataDir } from '../src/paths.js';
import { publishToInstagram, buildCaption } from '../src/publisher/instagram.js';

const argv = process.argv.slice(2);
const val = (k, d = '') => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 && argv[i + 1] ? String(argv[i + 1]) : d;
};
const has = (k) => argv.includes(k.startsWith('--') ? k : `--${k}`);

const envId = val('env');
const dryRun = has('dry-run');
const videoArg = val('video');
const sessionArg = val('session');
/** 轮播：--images "a.png,b.png,c.png"（逗号分隔） */
const imagesArg = val('images');

const DATA = resolveDataDir();
const today = new Date().toLocaleDateString('sv-SE');

let sessionPath = '';
let videoFile = '';
let titleFile = '';
const imageFiles = [];

if (imagesArg) {
  for (const f of imagesArg.split(',').map((s) => s.trim()).filter(Boolean)) {
    const abs = path.resolve(f);
    if (!fs.existsSync(abs)) { console.error(`图片不存在: ${abs}`); process.exit(1); }
    imageFiles.push(abs);
  }
  sessionPath = path.dirname(imageFiles[0]);
  titleFile = path.join(sessionPath, '文案.txt');
  if (!fs.existsSync(titleFile)) {
    fs.writeFileSync(titleFile, 'INS 轮播测试\nINS carousel smoke test\n#test #测试\n', 'utf8');
    console.log(`  ℹ️ 没有文案.txt，已生成测试用文案: ${titleFile}`);
  }
} else if (videoArg) {
  videoFile = path.resolve(videoArg);
  sessionPath = path.dirname(videoFile);
  titleFile = path.join(sessionPath, '文案.txt');
  if (!fs.existsSync(titleFile)) {
    // 没有文案就造一个最小的（发布器读不到会退回会话名，不至于崩）
    fs.writeFileSync(titleFile, 'INS 发布测试\nINS publish smoke test\n#test #测试\n', 'utf8');
    console.log(`  ℹ️ 没有文案.txt，已生成测试用文案: ${titleFile}`);
  }
} else if (sessionArg) {
  sessionPath = path.join(DATA, 'output', today, sessionArg);
  if (!fs.existsSync(sessionPath)) {
    console.error(`找不到会话目录: ${sessionPath}`);
    process.exit(1);
  }
  const mp4 = fs.readdirSync(sessionPath).find((f) => f.endsWith('.mp4'));
  if (!mp4) {
    // 没 mp4 就把所有非调试 png 当轮播素材
    const pics = fs.readdirSync(sessionPath)
      .filter((f) => /\.(png|jpe?g)$/i.test(f))
      .filter((f) => !/^(封面|ins-stuck|ins-after-share)/i.test(f))
      .sort();
    if (pics.length < 2) {
      console.error(`${sessionArg} 里既没有 mp4，也没有 ≥2 张图片`);
      process.exit(1);
    }
    for (const p of pics) imageFiles.push(path.join(sessionPath, p));
  } else {
    videoFile = path.join(sessionPath, mp4);
  }
  titleFile = path.join(sessionPath, '文案.txt');
} else {
  console.error('用法: --env INS02 (--video D:\\a.mp4 | --images "a.png,b.png" | --session am_0731) [--dry-run]');
  process.exit(1);
}

if (!envId) {
  console.error('必须给 --env（比如 INS01）');
  process.exit(1);
}

console.log(`环境: ${envId}`);
if (videoFile) {
  console.log(`视频: ${videoFile}（${(fs.statSync(videoFile).size / 1024 / 1024).toFixed(1)} MB）`);
} else {
  const total = imageFiles.reduce((s, f) => s + fs.statSync(f).size, 0);
  console.log(`轮播: ${imageFiles.length} 张图（共 ${(total / 1024 / 1024).toFixed(1)} MB）`);
  for (const f of imageFiles) console.log(`   · ${path.basename(f)}`);
}
console.log(`会话: ${sessionPath}`);
console.log(`模式: ${dryRun ? '演练（走到点 Share 前停下，不真发）' : '⚠️ 真发'}`);
console.log(`--- 文案预览（前 200 字）---`);
console.log(buildCaption(titleFile, sessionPath).slice(0, 200));
console.log('---------------------------');

try {
  const url = await publishToInstagram({
    sessionPath,
    videoFile,
    imageFiles,
    titleFile,
    envId,
    dryRun,
    budgetMs: 20 * 60 * 1000,
  });
  console.log(dryRun ? '\n✅ 演练通过（没真发）' : `\n✅ 发布成功: ${url || '(链接未读到)'}`);
  process.exit(0);
} catch (e) {
  console.error(`\n❌ ${dryRun ? '演练' : '发布'}失败: ${e && e.message ? e.message : e}`);
  process.exit(1);
}
