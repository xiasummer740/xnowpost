/**
 * 一次性审计：把「代码里引用了哪些 scripts/」和「electron-builder.yml 的 files 白名单」对起来。
 *
 * 为什么不用 check-script-files.mjs 的结论：那个守卫把 `asarUnpack: scripts/**` 也算成"已列出"，
 * 于是白名单漏文件时它**不会报**（2026-11-15 审计发现的真 bug：
 * `scripts/yt-warmup.mjs` 被调度器 spawn，但打包产物里根本没有这个文件）。
 *
 * 用法：node scripts/_audit-script-files.mjs
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const yml = fs.readFileSync(path.join(ROOT, 'electron-builder.yml'), 'utf-8');
const filesBlock = yml.split(/^extraResources:/m)[0];
const listed = new Set(
  [...filesBlock.matchAll(/^\s*-\s*"?(scripts\/[^"\s*]+)"?\s*$/gm)].map((m) => m[1].replace(/\\/g, '/')),
);

const refs = new Set();
const walk = (dir) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (['node_modules', 'dist', 'release', 'output', '.git'].includes(e.name)) continue;
      walk(full);
      continue;
    }
    if (!/\.(js|mjs|cjs|vue|ps1)$/.test(e.name)) continue;
    const t = fs.readFileSync(full, 'utf-8');
    for (const m of t.matchAll(/scripts[\\/]([\w.-]+\.(?:ps1|mjs|cjs|js))/g)) refs.add(`scripts/${m[1]}`);
  }
};
for (const d of ['src', 'electron']) if (fs.existsSync(path.join(ROOT, d))) walk(path.join(ROOT, d));

const missing = [...refs].filter((r) => fs.existsSync(path.join(ROOT, r)) && !listed.has(r));
console.log(`files 段列出的 scripts: ${listed.size} 个`);
console.log(`代码引用到的 scripts: ${refs.size} 个`);
if (missing.length) {
  console.log(`❌ 打包会漏（引用存在但 files 段没列）：${missing.length} 个`);
  for (const m of missing.sort()) console.log('   ·', m);
} else {
  console.log('✅ 没有漏项');
}

// 反向：files 列了但仓库里没有（打包器会直接报错，早发现）
const ghosts = [...listed].filter((r) => !fs.existsSync(path.join(ROOT, r)));
if (ghosts.length) {
  console.log(`⚠️ files 段列了但文件不存在：${ghosts.length} 个`);
  for (const g of ghosts.sort()) console.log('   ·', g);
}
