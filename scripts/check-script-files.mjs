/**
 * check-script-files.mjs —— 防止"代码里调了某个 scripts/ 文件，但打包白名单没列它"。
 *
 * 2026-11-15 真实事故：新写了 scripts/park-env.ps1 并在主进程里调用，
 * 但 electron-builder.yml 的 files 是**逐个列出的白名单**，忘了加 →
 * 打包后 IPC 报"缺少 scripts/park-env.ps1"，界面上点开关毫无反应。
 * 这类问题在开发态永远复现不出来（源码目录里文件就在），只有装了包才会炸。
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
// 可选用 `--yml <path>` 指定另一份配置（负向验证用：故意删一行，守卫必须退出码 1）
const ymlArgIdx = process.argv.indexOf('--yml');
const ymlPath = ymlArgIdx > 0 ? process.argv[ymlArgIdx + 1] : path.join(ROOT, 'electron-builder.yml');
const yml = fs.readFileSync(ymlPath, 'utf-8');
/**
 * ⚠️ 2026-11-15 审计修的真 bug：这里原来解析的是**整个 yml**，于是
 * `asarUnpack:` 段里的 `- "scripts/**"` 也被当成"已列出" → 白名单漏文件也永远报绿。
 * 结果 `scripts/yt-warmup.mjs`（调度器真会 spawn）没进 files 段，打包产物里根本没有它。
 * 现在只取 `files:` 段（到 `extraResources:` 为止）。
 */
const filesBlock = yml.split(/^extraResources:/m)[0];
const listed = new Set(
  [...filesBlock.matchAll(/^\s*-\s*"?(scripts\/[^"\s]+)"?\s*$/gm)].map((m) => m[1].replace(/\\/g, '/')),
);

/**
 * 只出现在注释/文档里的脚本不算"运行时依赖"：一次性探针以 `_` 开头，
 * 其余几个是"手动才跑"的迁移/工具脚本（不打包也能用 CLI 跑）。
 */
const RUN_IGNORE = new Set([
  'scripts/normalize-schedule-ids.mjs',   // 一次性迁移工具（只在注释里被提到）
  'scripts/set-uniform-screen-size.mjs',  // 手动批量改环境尺寸
]);
const isProbe = (r) => /^scripts\/_/.test(r);

// 扫源码里出现的 scripts/xxx 引用
const refs = new Set();
const walk = (dir) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (['node_modules', 'dist', 'release', 'output', '.git'].includes(e.name)) continue;
      walk(full);
      continue;
    }
    if (!/\.(js|mjs|cjs|vue)$/.test(e.name)) continue;
    const t = fs.readFileSync(full, 'utf-8');
    for (const m of t.matchAll(/scripts[\\/]([\w.-]+\.(?:ps1|mjs|cjs|js))/g)) refs.add(`scripts/${m[1]}`);
  }
};
for (const d of ['src', 'electron']) {
  const p = path.join(ROOT, d);
  if (fs.existsSync(p)) walk(p);
}

// 只检查"真实存在但没进白名单"的（不存在的引用可能是注释/占位）
const missing = [...refs].filter((r) => {
  const abs = path.join(ROOT, r);
  if (!fs.existsSync(abs)) return false;
  if (isProbe(r) || RUN_IGNORE.has(r)) return false;
  // files 里也可能用通配
  if (listed.has(r)) return false;
  return ![...listed].some((l) => l.includes('*') && new RegExp('^' + l.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$').test(r));
});

if (missing.length) {
  console.error('❌ 这些 scripts 文件被代码引用，但 electron-builder.yml 的 files 里没有：');
  for (const m of missing) console.error(`   · ${m}`);
  console.error('   漏了它们，打包后调用会 ENOENT（界面上表现为"点了没反应"）');
  process.exit(1);
}
console.log(`✅ scripts 白名单校验通过（引用 ${refs.size} 个，全部已列出）`);
