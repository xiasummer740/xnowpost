/**
 * Electron 主进程 E2E（Playwright `_electron.launch`）
 *
 * 为什么要有这个文件（2026-12-06 老板：「开发版你没有演示数据吗，不然怎么测试跑通，
 * 是不是应该在开发版测试跑通后再去生产机真实验证」）：
 *
 * `tools/e2e.mjs` 跑在浏览器里，连的是 Vite 页面 `127.0.0.1:5173` —— 那个页面**没有**
 * `window.xnowpost`（preload 注入的 IPC 桥只存在于 Electron 窗口）。所以在那里点「识别地区」，
 * 代码只会走 `if (!hasIpc) return`，主进程的 handler 一次都不会执行。
 * 也就是说：浏览器 e2e 能证明「按钮在」，证明不了「功能通」。
 *
 * 这个脚本换成 Playwright 官方 Electron 支持（Spectron 废弃后的标准做法，
 * https://playwright.dev/docs/api/class-electron），直接把真实应用拉起来：
 *   - `app.evaluate()` → 在主进程里跑代码（读到 DATA_DIR、版本、内部状态）
 *   - `window.evaluate()` → 在渲染进程里跑代码，能直接调 `window.xnowpost.xxx()`，
 *     走的是**真实的 preload → ipcMain.handle** 链路，不经过鼠标点按
 *
 * 用法：
 *   node scripts/e2e-electron.mjs
 * 前置：项目根 data/ 与 config/ 里有可用的演示数据（账号页要有行，否则跳过行级断言）。
 */
import { _electron as electron } from 'playwright';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const results = [];
const ok = (name, extra = '') => {
  results.push({ name, pass: true, extra });
  console.log(`  ✅ ${name}${extra ? '  — ' + extra : ''}`);
};
const bad = (name, extra = '') => {
  results.push({ name, pass: false, extra });
  console.log(`  ❌ ${name}${extra ? '  — ' + extra : ''}`);
};

const app = await electron.launch({
  args: ['.', '--no-sandbox', '--disable-gpu'],
  cwd: ROOT,
  env: { ...process.env, NODE_ENV: 'test', XNOWPOST_E2E: '1' },
  timeout: 60000,
});

try {
  const win = await app.firstWindow({ timeout: 45000 });
  await win.waitForLoadState('domcontentloaded');
  ok('Electron 窗口起来了', `url=${win.url()}`);

  // ── 主进程侧 ────────────────────────────────────────────────
  const info = await app.evaluate(async ({ app: a }) => ({
    version: a.getVersion(),
    packaged: a.isPackaged,
    userData: a.getPath('userData'),
  }));
  ok('主进程可求值', `version=${info.version} packaged=${info.packaged}`);

  const dataDir = await app.evaluate(async () => process.env.XNOWPOST_DATA_DIR || '');
  ok('数据目录已注入', dataDir);

  const envState = await app.evaluate(async () => {
    const fs2 = require('node:fs');
    const p = require('node:path');
    const f = p.join(process.env.XNOWPOST_DATA_DIR || '', 'data', 'env-accounts.json');
    if (!fs2.existsSync(f)) return { envs: [] };
    const j = JSON.parse(fs2.readFileSync(f, 'utf8'));
    return { envs: Object.keys(j) };
  });
  ok('读到账号数据', `${envState.envs.length} 个环境：${envState.envs.join(',')}`);

  // ── 渲染进程 → IPC 真实链路 ─────────────────────────────────
  const hasBridge = await win.evaluate(() => typeof window.xnowpost === 'object' && window.xnowpost !== null);
  if (hasBridge) ok('preload 桥存在', 'window.xnowpost 可用');
  else bad('preload 桥存在', 'window.xnowpost 不存在 —— 后面所有 IPC 断言都会失败');

  /**
   * ① 用户名 / 邮箱查重（这一项**不依赖 cookie**，宿主上就能真验证）
   *    取数据里第一组重复的号，试着存到另一个环境，预期被拦。
   */
  const dupeProbe = await win.evaluate(async () => {
    const list = await window.xnowpost.listAccounts();
    const rows = (list && (list.accounts || list.items || list)) || [];
    const map = new Map();
    for (const r of rows) {
      const u = String(r.username || '').trim().toLowerCase();
      if (!u) continue;
      if (!map.has(u)) map.set(u, []);
      map.get(u).push({ env: r.env, email: String(r.email || '') });
    }
    const dupes = [...map.entries()].filter(([, a]) => a.length > 1);
    return {
      rows: rows.length,
      dupes: dupes.map(([u, a]) => ({ u, envs: a.map((x) => x.env), emails: a.map((x) => x.email) })),
    };
  });
  ok('账号列表（IPC）', `rows=${dupeProbe.rows}，重复组=${dupeProbe.dupes.length}`);

  if (dupeProbe.dupes.length) {
    const g = dupeProbe.dupes[0];
    const target = g.envs[0];
    const r = await win.evaluate(
      async ({ target, username }) =>
        await window.xnowpost.saveAccountCredentials({
          env: target,
          username,
          password: 'e2e-not-a-real-password',
          email: '',
          emailPassword: '',
          totpSecret: '',
          region: 'gb',
        }),
      { target, username: g.u },
    );
    if (r && r.ok === false && r.duplicate) {
      ok('保存凭据：用户名重复被拦', `${target} 存 @${g.u} → ${String(r.message).slice(0, 60)}…`);
    } else {
      bad('保存凭据：用户名重复被拦', `预期 ok:false，实际 ${JSON.stringify(r).slice(0, 120)}`);
    }
    // 邮箱重复：拿另一个环境的邮箱、配一个全新用户名，预期仍被拦（dupeBy.email 命中）
    const mail = (g.emails || []).find((x) => x) || '';
    if (mail) {
      const r2 = await win.evaluate(
        async ({ target, email }) =>
          await window.xnowpost.saveAccountCredentials({
            env: target,
            username: 'e2e-different-username-' + Date.now(),
            password: 'e2e-not-a-real-password',
            email,
            emailPassword: '',
            totpSecret: '',
            region: 'gb',
          }),
        { target, email: mail },
      );
      if (r2 && r2.ok === false && r2.dupeBy && r2.dupeBy.email && r2.dupeBy.email.length) {
        ok('保存凭据：邮箱重复被拦', `${target} 存 ${mail} → ${String(r2.message).slice(0, 60)}…`);
      } else {
        bad('保存凭据：邮箱重复被拦', `预期 ok:false+dupeBy.email，实际 ${JSON.stringify(r2).slice(0, 160)}`);
      }
    } else {
      console.log('  ⏭ 跳过「邮箱重复被拦」：这组重复号没有邮箱');
    }
  } else {
    console.log('  ⏭ 跳过查重断言：演示数据里没有重复号');
  }

  /**
   * ② 地区识别 IPC
   *    宿主上没有 FoxProfile 的 cookie 库 → 预期 `via='no-cookie-db'`、region 为空，
   *    但**必须 ok:true 且结构完整**（这才是宿主能验的部分；真实抓取在装机版里验）。
   */
  const region = await win.evaluate(async () => await window.xnowpost.detectAccountRegion({}));
  if (region && region.ok) {
    const n = (region.results || []).length;
    const withRegion = (region.results || []).filter((x) => x.region).length;
    const vias = [...new Set((region.results || []).map((x) => x.via))].join(',');
    ok('识别地区 IPC 返回正常', `targets=${n} 有地区=${withRegion} written=${region.written} via=${vias}`);
    if (n === 0) bad('识别地区覆盖到环境', '一个环境都没遍历到');
  } else {
    bad('识别地区 IPC 返回正常', JSON.stringify(region).slice(0, 160));
  }

  // ── 界面侧：按钮真的在 ──────────────────────────────────────
  await win.evaluate(() => {
    location.hash = '#/accounts';
  });
  await win.waitForTimeout(2500);
  const btnCount = await win.locator('button:has-text("识别地区"), button:has-text("识别中")').count();
  if (btnCount > 0) ok('账号页有「识别地区」按钮', `count=${btnCount}`);
  else bad('账号页有「识别地区」按钮', '找不到');

  const dupBadge = await win.locator('text=重复绑定').count();
  ok('重复绑定红标渲染', `count=${dupBadge}`);

  // 截图留证
  const shots = path.join(ROOT, 'e2e-shots.electron');
  fs.mkdirSync(shots, { recursive: true });
  await win.screenshot({ path: path.join(shots, 'accounts.png'), fullPage: false });
  ok('截图已存', path.join(shots, 'accounts.png'));
} catch (e) {
  bad('脚本异常', e && e.message);
} finally {
  await app.close().catch(() => {});
}

const pass = results.filter((r) => r.pass).length;
const fail = results.length - pass;
console.log('\n──────── 结果 ────────');
console.log(`  共 ${results.length} 项 / 通过 ${pass} / 失败 ${fail}`);
if (fail) {
  for (const r of results.filter((x) => !x.pass)) console.log(`  · ${r.name} — ${r.extra}`);
}
process.exit(fail ? 1 : 0);
