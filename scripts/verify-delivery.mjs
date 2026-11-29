#!/usr/bin/env node
/**
 * verify-delivery.mjs —— 交付前的硬检查（L4 层）
 *
 * 2026-11-14 祥哥要求：「每次解决完问题后，都要前端窗口或者浏览器，真实验证整条链路，
 * 截图确认真实结果已解决……这个要求适用本机所有项目包括后续新建项目」
 *
 * 规则写在 CLAUDE.md / my-profile 里只能让 AI"知道"，这个脚本让机器**真的挡住**：
 * 没有本次改动后的**前端界面截图**，`npm run verify` 就 exit 1，打包前直接失败。
 *
 * 判据（宁可漏报也不误伤，但"漏"的代价比"误"大，所以偏严）：
 *   ✅ 算数：output/ 或 screenshots/ 下，最近 N 分钟内生成，
 *            扩展名 png/jpg/jpeg/webp，**尺寸 ≥ 800×500**，且文件名不含排除词
 *   ❌ 不算：文件名含 api / json / log / debug / raw / ascii / console / stdout
 *            （这些是辅助证据，祥哥明确说过「我要的是前端截图，不是其它的」）
 *
 * 用法：
 *   node scripts/verify-delivery.mjs                 # 跑测试 + 查截图
 *   node scripts/verify-delivery.mjs --skip-tests    # 只查截图（快速）
 *   VERIFY_WINDOW_MIN=1 node ...                     # 只认 1 分钟内的（自测用）
 *   SKIP_DELIVERY_SHOT=1 node ...                    # 跳过截图检查（纯文档改动时手动用）
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = process.cwd();
const WINDOW_MIN = Number(process.env.VERIFY_WINDOW_MIN || 120);
const SKIP_SHOT = process.env.SKIP_DELIVERY_SHOT === '1';
const SKIP_TESTS = process.argv.includes('--skip-tests');

const EXCLUDE = /(^|[-_.])(api|json|log|debug|raw|ascii|console|stdout|stderr|dump)([-_.]|$)/i;
const EVIDENCE_DIRS = ['output', 'screenshots', 'shots', 'captures'];
const MIN_W = 800;
const MIN_H = 500;

const say = (s = '') => console.log(s);
const ok = (s) => console.log(`  ✅ ${s}`);
const bad = (s) => console.log(`  ❌ ${s}`);
const warn = (s) => console.log(`  ⚠️  ${s}`);

/** 读 PNG 的宽高（只解析前 24 字节的 IHDR，不依赖任何图像库） */
function pngSize(file) {
  try {
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(24);
    fs.readSync(fd, buf, 0, 24, 0);
    fs.closeSync(fd);
    // 签名 8 字节 + 长度4 + 'IHDR'4 + width4 + height4
    if (buf.toString('ascii', 12, 16) !== 'IHDR') return null;
    return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
  } catch {
    return null;
  }
}

/** 非 PNG 的（jpg/webp）读不出尺寸就判"未知"，按尺寸通过处理（不因读不出就毙掉） */
function sizeOf(file) {
  if (/\.png$/i.test(file)) return pngSize(file);
  return null;
}

function findEvidence() {
  const cutoff = Date.now() - WINDOW_MIN * 60 * 1000;
  const hits = [];
  const rejected = [];
  for (const d of EVIDENCE_DIRS) {
    const dir = path.join(ROOT, d);
    if (!fs.existsSync(dir)) continue;
    const walk = (p) => {
      let entries = [];
      try { entries = fs.readdirSync(p, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        const full = path.join(p, e.name);
        if (e.isDirectory()) { walk(full); continue; }
        if (!/\.(png|jpe?g|webp)$/i.test(e.name)) continue;
        let st;
        try { st = fs.statSync(full); } catch { continue; }
        if (st.mtimeMs < cutoff) continue;
        const rel = path.relative(ROOT, full).replace(/\\/g, '/');
        if (EXCLUDE.test(e.name)) { rejected.push({ rel, why: '文件名像辅助证据（api/json/log/debug…）' }); continue; }
        const dim = sizeOf(full);
        if (dim && (dim.w < MIN_W || dim.h < MIN_H)) {
          rejected.push({ rel, why: `尺寸 ${dim.w}×${dim.h} 小于 ${MIN_W}×${MIN_H}` });
          continue;
        }
        hits.push({ rel, w: dim?.w ?? 0, h: dim?.h ?? 0, at: new Date(st.mtimeMs), kb: Math.round(st.size / 1024) });
      }
    };
    walk(dir);
  }
  hits.sort((a, b) => b.at - a.at);
  return { hits, rejected };
}

function runTests() {
  const pkgFile = path.join(ROOT, 'package.json');
  let script = null;
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
    script = pkg.scripts?.test;
  } catch { /* 没 package.json 就跳过 */ }
  if (!script) { warn('没有 npm test 脚本，跳过单元测试'); return true; }
  say(`\n▶ 单元测试（npm test）…`);
  const r = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['test'], {
    cwd: ROOT, stdio: 'inherit', windowsHide: true, shell: false,
  });
  const pass = r.status === 0;
  pass ? ok('单元测试全绿') : bad(`单元测试失败（退出码 ${r.status}）`);
  return pass;
}

// ───────────────────────── main ─────────────────────────
say('════════ 交付检查 verify-delivery ════════');
say(`项目：${ROOT}`);
say(`证据窗口：最近 ${WINDOW_MIN} 分钟`);

let failed = false;

if (!SKIP_TESTS) {
  if (!runTests()) failed = true;
} else {
  warn('已跳过单元测试（--skip-tests）');
}

say('\n▶ 前端界面截图…');
if (SKIP_SHOT) {
  warn('已跳过截图检查（SKIP_DELIVERY_SHOT=1）—— 只在纯文档/配置改动时这么用');
} else {
  const { hits, rejected } = findEvidence();
  if (hits.length) {
    ok(`找到 ${hits.length} 张符合要求的前端截图：`);
    for (const h of hits.slice(0, 8)) {
      const dim = h.w ? `${h.w}×${h.h}` : '尺寸未知';
      say(`     ${h.rel}   ${dim}   ${h.kb} KB   ${h.at.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}`);
    }
    if (hits.length > 8) say(`     …还有 ${hits.length - 8} 张`);
  } else {
    bad(`最近 ${WINDOW_MIN} 分钟内没有符合要求的前端界面截图`);
    if (rejected.length) {
      say(`     （有 ${rejected.length} 个文件被排除：）`);
      for (const r of rejected.slice(0, 5)) say(`       · ${r.rel} —— ${r.why}`);
    }
    say('');
    say('  按第一铁律，交付前必须做到：');
    say('   ① 打包+部署+重启  ② 真实操作走完整链路');
    say('   ③ 截前端界面图（应用窗口 / 浏览器渲染的页面）');
    say('   ④ 自己看图确认   ⑤ 截图给祥哥看');
    say('');
    say('  截图要求：output/ 下、png/jpg/webp、≥800×500、文件名不含 api/json/log/debug。');
    say('  纯文档/配置改动可用：SKIP_DELIVERY_SHOT=1 npm run verify');
    failed = true;
  }
}

say('\n════════ 结果 ════════');
if (failed) {
  bad('交付检查未通过 —— 不能打包/交付');
  process.exit(1);
}
ok('交付检查通过');
process.exit(0);
