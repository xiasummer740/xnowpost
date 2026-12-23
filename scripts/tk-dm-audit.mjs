/**
 * TikTok 私信能力体检（批量）
 *
 * 对每个环境打开同一个第三方主页，只读 DOM、不点击、不发消息，回答一件事：
 *   这个号对这一类目标，有没有 `[data-e2e="message-button"]`（= 有没有私信权限）
 *
 * 用法：
 *   node scripts/tk-dm-audit.mjs                          # 全部 TK* 环境，目标 @trogbe
 *   node scripts/tk-dm-audit.mjs --to '@duolingo'         # 换目标
 *   node scripts/tk-dm-audit.mjs --only TK01,TK05         # 只体检几个
 *
 * 产出：<DATA_DIR>/data/dm-audit/<时间>.json  + 控制台表格
 * 退出码：0 跑完（哪怕全都没权限）；1 一个都没跑成
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { openFoxPage, closeFoxPage } from '../src/collector/foxpw.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const API = process.env.FOXPROFILE_API || 'http://127.0.0.1:8000/api/v1';
/**
 * 2026-12-06 修（True bug，和 2026-12-02 在 tk-login-batch.mjs 修的是同一个坑，这里漏改了）：
 * 数据目录由主进程用 XNOWPOST_DATA_DIR 传下来（生产是 C:\XNOWPost-data），
 * 硬编码 %APPDATA%\xnowpost 会读到另一套**旧的空数据** ——
 * 表现就是：点「抓资料」打印「目标 0 个环境」，登录也记不进账号库。
 * 命令行手跑（没这个变量）时仍回退 %APPDATA%，方便临时调试。
 */
const APP_DATA = process.env.XNOWPOST_DATA_DIR
  ? path.resolve(String(process.env.XNOWPOST_DATA_DIR || "").trim())
  : (process.env.APPDATA ? path.join(process.env.APPDATA, 'xnowpost') : path.join(ROOT, 'runtime'));
const OUT_DIR = path.join(APP_DATA, 'data', 'dm-audit');

const argv = process.argv.slice(2);
const val = (k, d = '') => {
  const i = argv.indexOf(k);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const TARGET = (val('--to', '@trogbe') || '@trogbe').replace(/^@?/, '@');
const PROFILE_URL = `https://www.tiktok.com/${TARGET}`;
const ONLY = val('--only', '')
  .split(',')
  .map((s) => s.trim().toUpperCase())
  .filter(Boolean);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rnd = (a, b) => a + Math.round(Math.random() * (b - a));

/* 页面内：只读，不点击 */
const AUDIT_PROBE = () => {
  const q = (s) => document.querySelector(s);
  const txt = (el) => String(el?.innerText || '').replace(/\s+/g, ' ').trim();
  const body = String(document.body?.innerText || '').replace(/\s+/g, ' ');
  const mb = q('[data-e2e="message-button"]');
  const fb = q('[data-e2e="follow-button"]');
  const loggedOut = /Log in to TikTok/i.test(body) && !mb;
  return {
    url: location.href,
    title: String(document.title || '').slice(0, 60),
    // 有 message-button / 主页内容本身就能证明是登录态（侧栏可能还没渲染出来）
    loggedIn: !loggedOut && !!(mb || q('[data-e2e="nav-profile"]') || q('[data-e2e="nav-upload"]') || q('[data-e2e="nav-messages"]')),
    hasMessageButton: !!mb,
    messageBtnText: txt(mb),
    followText: txt(fb),
    hasNavMessages: !!q('[data-e2e="nav-messages"]'),
    notFound: /Couldn't find this account|无法找到该账号/i.test(body),
    hasPosts: !!q('[data-e2e="user-post-item"]'),
    bodyHead: body.slice(0, 140),
  };
};

function loadEnvs() {
  const cfg = path.join(APP_DATA, 'config', 'user.json');
  let raw = null;
  try {
    raw = JSON.parse(fs.readFileSync(cfg, 'utf8'));
  } catch (e) {
    console.error(`读不到 ${cfg}：${e.message}`);
    return [];
  }
  const list = Array.isArray(raw?.accounts) ? raw.accounts : Array.isArray(raw) ? raw : [];
  return list
    .map((a) => ({
      env: String(a.bitEnvId || a.browserEnv || a.env || '').toUpperCase(),
      username: String(a.username || a.handle || '').replace(/^@/, ''),
      name: String(a.name || ''),
    }))
    .filter((a) => /^(TK|INS|YT)\d+$/.test(a.env));
}

/** goto 重试：FoxProfile 首跳偶发 ECONNRESET / 导航被打断，不重试会误判成"没有 DM 入口" */
async function gotoRetry(page, url, times = 3) {
  let lastErr = null;
  for (let i = 0; i < times; i++) {
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
      return true;
    } catch (e) {
      lastErr = e;
      const m = String(e?.message || e);
      const transient = /ECONNRESET|ECONNREFUSED|socket hang up|ETIMEDOUT|EPIPE|NS_BINDING_ABORTED|interrupted by another navigation|navigation aborted|NS_ERROR_ABORT|ERR_ABORTED|NS_ERROR_NET/i.test(m);
      if (!transient) break;
      await sleep(rnd(1200, 2200));
    }
  }
  throw lastErr || new Error('goto 失败');
}

async function auditOne(env) {
  const t0 = Date.now();
  let page = null;
  const row = { env, ok: false, ms: 0, errors: [] };
  try {
    const opened = await openFoxPage(env, API);
    page = opened?.page;
    if (!page) throw new Error('openFoxPage 没返回 page');
    await gotoRetry(page, PROFILE_URL);
    // 等 profile 骨架出来（最多 ~20s）。TikTok 分阶段渲染：侧栏和内容区先后到，
    // 只等一个信号会读到半渲染状态（侧栏有、内容没出来 → 误判没按钮；内容有、侧栏没出来 → 误判未登录）
    let probe = null;
    for (let i = 0; i < 14; i++) {
      await sleep(rnd(1100, 1600));
      probe = await page.evaluate(AUDIT_PROBE).catch(() => null);
      if (!probe) continue;
      if (probe.notFound || probe.hasMessageButton) break;
      if (probe.hasPosts && probe.hasNavMessages) break;
    }
    if (!probe) throw new Error('evaluate 一直拿不到结果');
    if (!probe.hasPosts && !probe.hasMessageButton && !probe.notFound && probe.loggedIn) {
      row.partial = true;
      row.errors.push('页面骨架没确认（没有帖子也没有按钮），结论偏保守');
    }
    Object.assign(row, probe);
    row.ok = true;
  } catch (e) {
    row.errors.push(String(e?.message || e).slice(0, 160));
  } finally {
    if (page) await closeFoxPage(env).catch(() => {});
    row.ms = Date.now() - t0;
  }
  return row;
}

async function main() {
  console.log('');
  console.log('  ═══ TikTok 私信能力体检 ═══');
  console.log(`  FoxProfile : ${API}`);
  console.log(`  数据目录   : ${APP_DATA}`);
  console.log(`  体检目标   : ${TARGET}（只读主页，不点击不发消息）`);
  console.log('');

  let envs = loadEnvs();
  if (ONLY.length) envs = envs.filter((e) => ONLY.includes(e.env));
  if (!envs.length) {
    console.error('  ❌ 没有可体检的环境（检查 config/user.json 的 accounts[].bitEnvId）');
    process.exit(1);
  }
  console.log(`  环境共 ${envs.length} 个：${envs.map((e) => e.env).join(' ')}`);
  console.log('');

  const rows = [];
  for (let i = 0; i < envs.length; i++) {
    const { env, username } = envs[i];
    const tag = `[${i + 1}/${envs.length}] ${env}`;
    process.stdout.write(`  ${tag} 开环境…`);
    const row = await auditOne(env);
    row.username = username;
    rows.push(row);
    const verdict = !row.ok
      ? '❌ 跑失败'
      : row.notFound
        ? '⚠️ 目标不存在'
        : !row.loggedIn
          ? '⚠️ 未登录'
          : row.hasMessageButton
            ? '✅ 有 DM 入口'
            : '🚫 无 DM 入口';
    console.log(`\r  ${tag} ${username.padEnd(16)} ${verdict.padEnd(14)} ${row.ms}ms${row.errors.length ? ' · ' + row.errors[0] : ''}`);
  }

  // 汇总表
  console.log('');
  console.log('  ┌──────┬──────────────────┬────────┬──────────────┬──────────┬────────────┐');
  console.log('  │ 环境 │ 用户名           │ 登录   │ message-button│ 关注按钮 │ 结论       │');
  console.log('  ├──────┼──────────────────┼────────┼──────────────┼──────────┼────────────┤');
  for (const r of rows) {
    const verdict = !r.ok ? '跑失败' : r.notFound ? '目标不存在' : !r.loggedIn ? '未登录' : r.hasMessageButton ? '有 DM 入口' : '无 DM 入口';
    console.log(
      `  │ ${r.env.padEnd(4)} │ ${String(r.username || '—').slice(0, 16).padEnd(16)} │ ${(r.ok && r.loggedIn ? '✅' : '—').padEnd(6)} │ ${(r.ok ? (r.hasMessageButton ? '✅ 存在' : '— 不存在') : '?').padEnd(12)} │ ${String(r.followText || '—').slice(0, 8).padEnd(8)} │ ${verdict.padEnd(10)} │`,
    );
  }
  console.log('  └──────┴──────────────────┴────────┴──────────────┴──────────┴────────────┘');

  const good = rows.filter((r) => r.ok && r.loggedIn && r.hasMessageButton);
  console.log('');
  console.log(`  有 DM 入口：${good.length}/${rows.length}  →  ${good.map((r) => r.env).join(' ') || '（一个都没有）'}`);
  if (good.length) console.log(`  下一步可对这些号跑真发验证：node scripts/tk-dm-send.mjs --env ${good[0].env} --to '${TARGET}' --text "..." --shot`);

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = path.join(OUT_DIR, `${stamp}.json`);
  fs.writeFileSync(file, JSON.stringify({ at: new Date().toISOString(), target: TARGET, rows }, null, 2), 'utf8');
  console.log(`  📄 ${file}`);

  if (!rows.some((r) => r.ok)) process.exit(1);
}

main().catch((e) => {
  console.error(`\n  ❌ 体检失败：${e?.message || e}`);
  process.exit(1);
});
