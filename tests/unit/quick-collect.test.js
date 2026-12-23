/**
 * 即时采集（`src/collector/quick.js`）的单测。
 *
 * 这块代码挂在养号脚本的关窗前一刻，**它一旦抛错就会把整轮养号打成失败**，
 * 所以这里钉死的核心不是"能采到数"（那需要真浏览器），而是：
 *   1. 任何异常路径都返回 `{ok:false}`，绝不 throw；
 *   2. 开关关着 / 演练模式 一律跳过，不碰数据库；
 *   3. 环境名解析大小写不敏感，找不到返回 null 而不是抛错；
 *   4. 配置读不出来时**默认开**（不能因为配置坏了就悄悄不采集）。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs-extra';
import path from 'node:path';
import os from 'node:os';

// ⚠️ 必须先设数据目录、再动态 import：ESM 静态 import 会被提升到赋值之前，
// dataPath() 会算到真实用户目录上去（tests/unit/prompt-params.test.js 同款写法）
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'xnowpost-quick-'));
process.env.XNOWPOST_DATA_DIR = DIR;
const mod = await import('../../src/collector/quick.js');

const CONFIG = path.join(DIR, 'config', 'user.json');

function writeConfig(obj) {
  fs.ensureDirSync(path.join(DIR, 'config'));
  fs.writeFileSync(CONFIG, JSON.stringify(obj, null, 2), 'utf8');
}

function clearConfig() {
  try { fs.removeSync(CONFIG); } catch (_) {}
}

test('quickCollectEnabled：没有配置文件时默认开', () => {
  clearConfig();
  assert.equal(mod.quickCollectEnabled(), true);
});

test('quickCollectEnabled：显式 false 才关', () => {
  writeConfig({ quickCollect: false, accounts: [] });
  assert.equal(mod.quickCollectEnabled(), false);
  writeConfig({ quickCollect: true, accounts: [] });
  assert.equal(mod.quickCollectEnabled(), true);
  // 没写这个键 = 默认开（老板的口径是「登录启动就采」，默认关等于没做）
  writeConfig({ accounts: [] });
  assert.equal(mod.quickCollectEnabled(), true);
});

test('quickCollectEnabled：配置是半截 JSON 时默认开，不抛错', () => {
  fs.ensureDirSync(path.join(DIR, 'config'));
  fs.writeFileSync(CONFIG, '{ 坏掉的 json', 'utf8');
  assert.equal(mod.quickCollectEnabled(), true);
});

test('resolveAccountByEnv：环境名大小写/空格都不影响', () => {
  writeConfig({
    accounts: [
      { name: 'TK01', platform: 'tiktok', username: 'aaa', browserEnv: 'TK01' },
      { name: 'INS02', platform: 'instagram', username: 'bbb', bitEnvId: 'INS02' },
    ],
  });
  assert.deepEqual(mod.resolveAccountByEnv('tk01'), { name: 'TK01', platform: 'tiktok', username: 'aaa' });
  assert.deepEqual(mod.resolveAccountByEnv('  INS02 '), { name: 'INS02', platform: 'instagram', username: 'bbb' });
});

test('resolveAccountByEnv：查不到 / 空值一律返回 null', () => {
  writeConfig({ accounts: [{ name: 'TK01', platform: 'tiktok', browserEnv: 'TK01' }] });
  assert.equal(mod.resolveAccountByEnv('TK99'), null);
  assert.equal(mod.resolveAccountByEnv(''), null);
  assert.equal(mod.resolveAccountByEnv(null), null);
});

test('resolveAccountByEnv：配置坏掉返回 null，不抛错', () => {
  fs.ensureDirSync(path.join(DIR, 'config'));
  fs.writeFileSync(CONFIG, '不是 JSON', 'utf8');
  assert.equal(mod.resolveAccountByEnv('TK01'), null);
});

test('collectFromOpenPage：没有页面时返回 ok:false，不抛错', async () => {
  clearConfig();
  const r = await mod.collectFromOpenPage(null, { env: 'TK01' });
  assert.equal(r.ok, false);
  assert.match(r.reason, /没有可用的页面/);
});

test('collectFromOpenPage：演练模式跳过（dry-run 只看不点，不该写库）', async () => {
  writeConfig({ accounts: [{ name: 'TK01', platform: 'tiktok', browserEnv: 'TK01' }] });
  const r = await mod.collectFromOpenPage({}, { env: 'TK01', dry: true });
  assert.equal(r.ok, false);
  assert.equal(r.skipped, true);
});

test('collectFromOpenPage：开关关着时跳过', async () => {
  writeConfig({ quickCollect: false, accounts: [{ name: 'TK01', platform: 'tiktok', browserEnv: 'TK01' }] });
  const r = await mod.collectFromOpenPage({}, { env: 'TK01' });
  assert.equal(r.ok, false);
  assert.equal(r.skipped, true);
});

test('collectFromOpenPage：环境名查不到账号时明确报出来', async () => {
  writeConfig({ quickCollect: true, accounts: [{ name: 'TK01', platform: 'tiktok', browserEnv: 'TK01' }] });
  const r = await mod.collectFromOpenPage({}, { env: 'TK99' });
  assert.equal(r.ok, false);
  assert.match(r.reason, /TK99/);
});

test('collectFromOpenPage：平台没有对应采集器时返回 ok:false', async () => {
  writeConfig({
    quickCollect: true,
    accounts: [{ name: 'FB01', platform: 'facebook', browserEnv: 'FB01' }],
  });
  const r = await mod.collectFromOpenPage({}, { env: 'FB01' });
  assert.equal(r.ok, false);
  assert.match(r.reason, /不支持平台|facebook/);
});

test('collectFromOpenPage：页面对象不完整（采集器内部抛错）也不往外抛', async () => {
  writeConfig({ quickCollect: true, accounts: [{ name: 'TK01', platform: 'tiktok', browserEnv: 'TK01' }] });
  // 给一个没有任何 playwright 方法的假 page：采集器必然抛错 → 必须被吞成 {ok:false}
  const r = await mod.collectFromOpenPage({}, { env: 'TK01' });
  assert.equal(r.ok, false);
  assert.ok(typeof r.reason === 'string' && r.reason.length > 0);
});

test('collectAndLog：失败只记一行 ⚠️，不抛错、不返回 undefined', async () => {
  clearConfig();
  const lines = [];
  const r = await mod.collectAndLog(null, (m) => lines.push(m), { env: 'TK01' });
  assert.equal(r.ok, false);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /⚠️/);
});

test('collectAndLog：跳过时一个字都不刷（演练/关开关不该有轮次噪音）', async () => {
  writeConfig({ quickCollect: false, accounts: [{ name: 'TK01', platform: 'tiktok', browserEnv: 'TK01' }] });
  const lines = [];
  await mod.collectAndLog({}, (m) => lines.push(m), { env: 'TK01' });
  assert.deepEqual(lines, []);
});

/*
 * 落库这一段（`store.js` 的 saveStats）是即时采集链路上唯一**新写**的代码
 * （抓数还是老 scraper、归一化还是老 normalizeResult）。
 * 所以它必须单独钉住：只写真正的数字，`0` 是合法数据必须写，
 * null / NaN / undefined / 字符串一律跳过（`value INTEGER NOT NULL`，写进去就是脏数据）。
 */
test('store.saveStats：只落真数字，0 要留，null/NaN/字符串/undefined 跳过', async () => {
  const { ensureDB, openDB } = await import('../../src/db.js');
  const { saveStats } = await import('../../src/collector/store.js');
  fs.ensureDirSync(path.join(DIR, 'data'));
  const p = path.join(DIR, 'data', 't.db');
  await ensureDB(p);
  const db = await openDB(p);

  await saveStats(db, 'TK01', 'tiktok', '2026-12-10', {
    followers: 0,
    views: 123,
    likes: null,
    comments: NaN,
    bad: '5',
    undef: undefined,
  });

  const rows = db.all('SELECT metric, value FROM daily_stats ORDER BY metric');
  const map = Object.fromEntries(rows.map((r) => [r.metric, r.value]));
  assert.deepEqual(map, { followers: 0, views: 123 });
});

test('store.saveStats：同一天同一账号重复采 → 覆盖不叠加', async () => {
  const { ensureDB, openDB } = await import('../../src/db.js');
  const { saveStats } = await import('../../src/collector/store.js');
  fs.ensureDirSync(path.join(DIR, 'data'));
  const p = path.join(DIR, 'data', 't2.db');
  await ensureDB(p);
  const db = await openDB(p);

  await saveStats(db, 'TK02', 'tiktok', '2026-12-10', { followers: 10, views: 100 });
  await saveStats(db, 'TK02', 'tiktok', '2026-12-10', { followers: 12, views: 150 });

  const rows = db.all('SELECT metric, value FROM daily_stats WHERE account = ?', ['TK02']);
  const map = Object.fromEntries(rows.map((r) => [r.metric, r.value]));
  assert.deepEqual(map, { followers: 12, views: 150 });
  assert.equal(rows.length, 2);
});

/*
 * 位置守卫（2026-12-10 复审 reviewer3 抓到的真 bug）。
 *
 * 事故：`collectAndLog` 写在了 `} finally {` 之前 —— 肉眼看是"try 末尾"，
 * 实际那个文件里 finally 前面先有一个 `} catch (`，于是这行落进了 **catch 块**：
 *   · 养号成功 → 永远不采集；
 *   · 养号异常 → 反倒去采集，而 `ins-warmup.mjs` 里根本没有 `log` 函数 → ReferenceError，
 *     把原本要报的异常顶掉，再被 withOneRetry 重试放大。
 *
 * 这条测试直接扫源码：从 `collectAndLog(` 往回找最近的块边界，
 * 必须是 `} finally {`/`try {`（在 try 里），不能是 `} catch (`（在 catch 里）。
 */
test('三个养号脚本：collectAndLog 必须写在 try 里（不能落进 catch）', () => {
  const root = process.cwd();
  const files = ['tk-warmup.mjs', 'ins-warmup.mjs', 'yt-warmup.mjs'];
  for (const f of files) {
    const src = fs.readFileSync(path.join(root, 'scripts', f), 'utf8');
    const lines = src.split(/\r?\n/);
    const hit = lines.findIndex((l) => l.includes('collectAndLog(page,'));
    assert.notEqual(hit, -1, `${f}：找不到 collectAndLog 调用`);

    // 只看**同级或更浅**的行：内层（视频处理/截图）自己也有 catch，
    // 那是别人的块，不能拿它当 collectAndLog 的边界（第一版守卫就误判过 yt）
    const hitIndent = lines[hit].search(/\S/);
    let boundary = '';
    for (let i = hit - 1; i >= 0; i--) {
      const l = lines[i];
      if (!l.trim()) continue;
      const ind = l.search(/\S/);
      if (ind > hitIndent) continue;              // 更深层，跳过
      if (/^\s*\} catch\s*\(/.test(l)) { boundary = 'catch'; break; }
      if (/^\s*\} finally\s*\{/.test(l)) { boundary = 'finally'; break; }
      if (/^\s*(try|\} try)\s*[\{(]/.test(l)) { boundary = 'try'; break; }
    }
    assert.ok(boundary, `${f}：找不到 collectAndLog 所在的块边界`);
    assert.notEqual(
      boundary, 'catch',
      `${f}：collectAndLog 落在 catch 块里了（最近的块边界是 catch）—— 结果是「成功不采、失败才采」，必须挪回 try 末尾`,
    );
  }
});

test('三个养号脚本：传给 collectAndLog 的日志函数必须真的存在', () => {
  const root = process.cwd();
  for (const f of ['tk-warmup.mjs', 'ins-warmup.mjs', 'yt-warmup.mjs']) {
    const src = fs.readFileSync(path.join(root, 'scripts', f), 'utf8');
    const m = src.match(/collectAndLog\(page,\s*([A-Za-z_$][\w$.]*)\s*,/);
    assert.ok(m, `${f}：读不到 collectAndLog 的日志参数`);
    const callee = m[1];
    if (callee === 'console.log') continue;   // 永远合法
    // 脚本里必须真的定义了这个函数，否则 ReferenceError 会顶掉真正的异常
    const defined = new RegExp(`(^|\\n)\\s*(export\\s+)?(async\\s+)?function\\s+${callee}\\b`).test(src)
      || new RegExp(`(^|\\n)\\s*const\\s+${callee}\\s*=`).test(src);
    assert.ok(defined, `${f}：传了 ${callee}()，但脚本里没有定义这个函数`);
  }
});

/*
 * 2026-12-10 晚扩展：登录 / 发布也要顺手采集（老板：「账号登陆后，发布视频，养号 等等都会完成采集动作吗」）。
 *
 * 这几条是**源码守卫**，不是行为测试 —— 挂载点都在「窗口还开着、马上就要关」的位置，
 * 单元测试没法造出真实浏览器。它们钉住的是三件靠肉眼很容易改错的事：
 *   ① 发布器必须**先采集再关窗**（顺序颠倒 = 页面已经没了，采到的必然是空）；
 *   ② keepWindow 分支不许采（那是留给人工看失败现场的，一导航现场就没了）；
 *   ③ quick.js 必须真的把结果写进日报读的那份证据（否则页头永远说"没同步"）。
 */
test('发布器：三个平台都在关窗之前采集（顺序不能颠倒）', () => {
  const root = process.cwd();
  const cases = [
    { file: 'src/publisher/tiktok.js', close: 'await closeWindow();' },
    { file: 'src/publisher/instagram.js', close: "await closeFoxPage(envId, process.env.FOXPROFILE_API || '');" },
    { file: 'src/publisher/base.js', close: 'await adapter.close({ envId, log, page });' },
  ];
  for (const c of cases) {
    const src = fs.readFileSync(path.join(root, c.file), 'utf8');
    const iCollect = src.indexOf('await collectAndLog(page,');
    const iClose = src.indexOf(c.close);
    assert.notEqual(iCollect, -1, `${c.file}：找不到发布后采集调用`);
    assert.notEqual(iClose, -1, `${c.file}：找不到关窗调用，守卫需要跟着改`);
    assert.ok(
      iCollect < iClose,
      `${c.file}：采集写在关窗之后了 —— 那时页面已经没了，采到的只会是空`,
    );
  }
});

test('发布器：keepWindow 分支不许采集（那是留给人工排查的现场）', () => {
  const root = process.cwd();
  // tiktok：`if (!keepWindow) { 采集; closeWindow(); }`
  const tk = fs.readFileSync(path.join(root, 'src/publisher/tiktok.js'), 'utf8');
  const tkBlock = tk.slice(tk.search(/if \(!keepWindow[^{]*\{/), tk.indexOf('await closeWindow();'));
  assert.ok(tkBlock.includes('collectAndLog('), 'tiktok.js：采集不在 !keepWindow 分支里');
  // instagram：`if (options.keepWindow !== true) { 采集; closeFoxPage(...) }`
  const ins = fs.readFileSync(path.join(root, 'src/publisher/instagram.js'), 'utf8');
  const insBlock = ins.slice(ins.search(/if \(options\.keepWindow !== true[^{]*\{/), ins.indexOf('await closeFoxPage(envId'));
  assert.ok(insBlock.includes('collectAndLog('), 'instagram.js：采集不在 keepWindow!==true 分支里');
});

test('quick.js：采到/没采到都要写日报读的那份证据', () => {
  const root = process.cwd();
  const src = fs.readFileSync(path.join(root, 'src/collector/quick.js'), 'utf8');
  assert.ok(src.includes('collect-quick.json'), 'quick.js：没有写 collect-quick.json，日报页头永远看不到即时采集');
  const calls = src.match(/recordQuickEvidence\(/g) || [];
  assert.ok(calls.length >= 3, `quick.js：recordQuickEvidence 只被调 ${calls.length - 1} 次（定义 1 次 + 成功 1 次 + 失败 1 次才算齐）`);
});

test('主进程：readCollectEvidence 必须合并 collect-quick.json', () => {
  const root = process.cwd();
  const src = fs.readFileSync(path.join(root, 'electron/main.js'), 'utf8');
  assert.ok(
    src.includes("'collect-quick.json'"),
    'electron/main.js：readCollectEvidence 没读 collect-quick.json —— 即时采集进了库，页头仍显示旧数字',
  );
  // ⚠️ 只断言「字符串出现」挡不住真 bug：复审抓到过 readOne 定义在 quickEv 之后
  // （`const` 不提升 → TDZ → 有即时采集记录的那天整段 catch 成 null，页头连原来的数字一起没有）
  const iDef = src.indexOf('const readOne = (f) =>');
  const iUse = src.indexOf("readOne('collect-quick.json')");
  assert.notEqual(iDef, -1, 'electron/main.js：找不到 readOne 定义');
  assert.notEqual(iUse, -1, 'electron/main.js：找不到 readOne 读取 collect-quick.json');
  assert.ok(iDef < iUse, 'electron/main.js：readOne 定义在调用之后 —— TDZ 会让 readCollectEvidence 永远返回 null');
});
