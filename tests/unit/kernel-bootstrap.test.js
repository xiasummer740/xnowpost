/**
 * 内核探测 / 定位 / 拉起的回归测试。
 *
 * 为什么单独写：这段逻辑决定「软件说内核正常，采集却连不上」会不会重演，
 * 而且 startKernel 一旦真 spawn 就会在测试机上留下一个常驻 python 进程，
 * 所以全部走注入的 spawn / probe / sleep / now。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

import {
  probeKernel,
  resolveKernel,
  startKernel,
  buildHealthItems,
  migrateKernelData,
} from '../../src/kernel-bootstrap.js';
import { resolveFoxDataDir } from '../../src/paths.js';

const ENV_KEYS = ['FOXPROFILE_HOME', 'FOXPROFILE_DATA', 'LOCALAPPDATA', 'XNOWPOST_KERNEL_BUNDLED', 'XNOWPOST_DATA_DIR'];
const ORIGINAL_ENV = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
const tempDirs = [];

function restoreEnv() {
  for (const key of ENV_KEYS) {
    if (ORIGINAL_ENV[key] === undefined) delete process.env[key];
    else process.env[key] = ORIGINAL_ENV[key];
  }
}

/** 每个用例都从「环境变量全空」开始，否则开发机上的 FOXPROFILE_HOME 会串进来 */
function clearEnv() {
  for (const key of ENV_KEYS) delete process.env[key];
}

function tempDir(prefix = 'xnow-kernel-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

/** 造一个「像内核」的家目录：入口文件 + 可选 venv 解释器 */
function makeHome({ src = 'src/main.py', pythonExe = '.venv/Scripts/pythonw.exe', root } = {}) {
  const home = root || tempDir();
  if (src) {
    const file = path.join(home, ...src.split('/'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '');
  }
  if (pythonExe) {
    const exe = path.join(home, ...pythonExe.split('/'));
    fs.mkdirSync(path.dirname(exe), { recursive: true });
    fs.writeFileSync(exe, '');
  }
  return home;
}

/** 起一个本地假内核；handler 返回 { status, body } */
async function withServer(handler, fn) {
  const hits = [];
  const server = http.createServer((req, res) => {
    hits.push(req.url);
    const out = handler(req) || {};
    const status = out.status || 200;
    const body = out.raw !== undefined ? out.raw : JSON.stringify(out.body === undefined ? {} : out.body);
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  try {
    return await fn(base, hits);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

/** 不花真实时间的假时钟：sleep 同时把 now 往前推 */
function fakeClock(start = 1_000_000) {
  let t = start;
  return {
    now: () => t,
    sleep: async (ms) => { t += ms; },
  };
}

test.after(() => {
  restoreEnv();
  for (const dir of tempDirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (_) { /* 清理失败不影响结论 */ }
  }
});

// ─────────────────────────── probeKernel ───────────────────────────

test('probeKernel：200 + running 数组 → ok:true 且名字原样带回', async () => {
  await withServer(() => ({ body: { running: ['TK01', 'TK02'] } }), async (base) => {
    const r = await probeKernel({ base });
    assert.equal(r.ok, true);
    assert.deepEqual(r.running, ['TK01', 'TK02']);
    assert.equal(r.base, base);
    assert.equal(r.error, '');
  });
});

test('probeKernel：非 2xx → ok:false，error 里带状态码（不能把 404 当健康）', async () => {
  await withServer(() => ({ status: 500, body: { detail: 'boom' } }), async (base) => {
    const r = await probeKernel({ base });
    assert.equal(r.ok, false);
    assert.match(r.error, /500/);
    assert.deepEqual(r.running, []);
  });
});

test('probeKernel：返回体缺 running → ok:false（端口被别的服务占着时就是这个形态）', async () => {
  await withServer(() => ({ body: { detail: 'Not Found' } }), async (base) => {
    const r = await probeKernel({ base });
    assert.equal(r.ok, false);
    assert.match(r.error, /running/);
  });
});

test('probeKernel：base 尾部斜杠会被吃掉，不会拼出 //browser', async () => {
  await withServer(() => ({ body: { running: [] } }), async (base, hits) => {
    const r = await probeKernel({ base: `${base}///` });
    assert.equal(r.ok, true);
    assert.equal(r.base, base, '返回的 base 必须是归一化后的值');
    assert.deepEqual(hits, ['/api/v1/browser']);
  });
});

test('probeKernel：端口没人监听 → ok:false 且不抛异常', async () => {
  const server = http.createServer(() => {});
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));

  const r = await probeKernel({ base: `http://127.0.0.1:${port}/api/v1`, timeoutMs: 1500 });
  assert.equal(r.ok, false);
  assert.ok(r.error.length > 0);
  assert.deepEqual(r.running, []);
});

test('probeKernel：null / 空串 / 缺参都安全返回（回落到默认 base 再报错）', async () => {
  for (const args of [undefined, null, {}, { base: null, timeoutMs: 'x' }, { base: '' }]) {
    const r = await probeKernel(args);
    assert.equal(typeof r.ok, 'boolean');
    assert.equal(typeof r.base, 'string');
    assert.ok(r.base.length > 0);
    assert.ok(Array.isArray(r.running));
    assert.equal(typeof r.error, 'string');
  }
});

// ─────────────────────────── resolveKernel ───────────────────────────

test('resolveKernel：FOXPROFILE_HOME 最优先，python 指向 venv 的 pythonw', () => {
  clearEnv();
  const home = makeHome();
  process.env.FOXPROFILE_HOME = home;

  const r = resolveKernel();
  assert.equal(r.home, path.resolve(home));
  assert.equal(r.source, 'env');
  assert.equal(r.hasSrc, true);
  assert.equal(r.pythonExe, path.join(home, '.venv', 'Scripts', 'pythonw.exe'));
});

test('resolveKernel：环境变量优先于调用方传入的 explicitHome', () => {
  clearEnv();
  const envHome = makeHome();
  const explicit = makeHome();
  process.env.FOXPROFILE_HOME = envHome;

  const r = resolveKernel({ explicitHome: explicit });
  assert.equal(r.home, path.resolve(envHome));
  assert.equal(r.source, 'env');
});

test('resolveKernel：环境变量没设时用 explicitHome，来源标记 explicit', () => {
  clearEnv();
  const explicit = makeHome();

  const r = resolveKernel({ explicitHome: explicit });
  assert.equal(r.home, path.resolve(explicit));
  assert.equal(r.source, 'explicit');
  assert.equal(r.hasSrc, true);
});

test('resolveKernel：环境变量都没有时用 %LOCALAPPDATA%\\FoxProfile', () => {
  clearEnv();
  const localApp = tempDir('xnow-localapp-');
  const home = makeHome({ root: path.join(localApp, 'FoxProfile') });
  process.env.LOCALAPPDATA = localApp;

  const r = resolveKernel();
  assert.equal(r.home, path.resolve(home));
  assert.equal(r.source, 'localappdata');
  assert.equal(r.hasSrc, true);
});

test('resolveKernel：src/main/__init__.py 也算入口，但没有 venv 时 pythonExe 是 null', () => {
  clearEnv();
  const home = makeHome({ src: 'src/main/__init__.py', pythonExe: '' });
  process.env.FOXPROFILE_HOME = home;

  const r = resolveKernel();
  assert.equal(r.home, path.resolve(home));
  assert.equal(r.hasSrc, true);
  assert.equal(r.pythonExe, null, '缺解释器要如实说 null，不能编一个路径');
});

test('resolveKernel：只有 src/main.js 的新版结构同样认作 hasSrc', () => {
  clearEnv();
  const home = makeHome({ src: 'src/main.js', pythonExe: '.venv/Scripts/python.exe' });
  process.env.FOXPROFILE_HOME = home;

  const r = resolveKernel();
  assert.equal(r.hasSrc, true);
  assert.equal(r.pythonExe, path.join(home, '.venv', 'Scripts', 'python.exe'));
});

test('resolveKernel：目录在但结构不对（没有启动入口）→ hasSrc:false，不抛', () => {
  clearEnv();
  const localApp = tempDir('xnow-localapp-');
  const home = path.join(localApp, 'FoxProfile');
  fs.mkdirSync(home, { recursive: true });
  process.env.LOCALAPPDATA = localApp;

  const r = resolveKernel({ explicitHome: home });
  assert.equal(r.source, 'explicit');
  assert.equal(r.hasSrc, false);
  assert.equal(r.pythonExe, null);
});

test('resolveKernel：什么都不存在时收敛成 missing 或 legacy，绝不抛', () => {
  clearEnv();
  process.env.LOCALAPPDATA = tempDir('xnow-empty-');

  // 老开发机路径 E:/software/FoxProfile 在开发机上真的存在，
  // 所以这里只能断言「落到已经存在的候选上」，不能死写 missing。
  const r = resolveKernel();
  assert.ok(['missing', 'legacy'].includes(r.source), `意外的 source: ${r.source}`);
  if (r.source === 'legacy') {
    assert.equal(fs.existsSync(r.home), true, '标 legacy 就必须是真实存在的目录');
    assert.equal(typeof r.hasSrc, 'boolean');
  } else {
    assert.equal(r.home, null);
    assert.equal(r.hasSrc, false);
  }
});

test('resolveKernel：异常入参（null/数字/空串）安全返回，不抛', () => {
  clearEnv();
  process.env.LOCALAPPDATA = tempDir('xnow-empty-');
  for (const args of [undefined, null, {}, { explicitHome: null }, { explicitHome: '' }, { explicitHome: 123 }]) {
    const r = resolveKernel(args);
    assert.ok(['env', 'explicit', 'localappdata', 'legacy', 'missing'].includes(r.source));
    assert.equal(typeof r.hasSrc, 'boolean');
  }
  // 指向一个不存在的路径也不能把「显式指定」当成功
  const r = resolveKernel({ explicitHome: 'Z:/nope/not/here' });
  assert.notEqual(r.source, 'explicit');
});

// ─────────────────────────── startKernel ───────────────────────────

test('startKernel：spawn 参数正确，probe 通了就返回 ok 与 pid', async () => {
  const clock = fakeClock();
  const calls = [];
  let probes = 0;

  const spawn = (exe, args, options) => {
    calls.push({ exe, args, options });
    return { pid: 4242, on() {}, unref() {} };
  };
  const probe = async () => {
    probes++;
    return probes >= 2 ? { ok: true, base: '', running: [], error: '' } : { ok: false, base: '', running: [], error: 'ECONNREFUSED' };
  };

  const r = await startKernel({ home: 'C:/FoxProfile', pythonExe: 'C:/FoxProfile/.venv/Scripts/pythonw.exe', timeoutMs: 9000 }, { spawn, probe, sleep: clock.sleep, now: clock.now });

  assert.equal(r.ok, true);
  assert.equal(r.pid, 4242);
  assert.equal(probes, 2, '第一次就通说明没真的等');
  // 先等一个间隔再探，所以第二次命中时已经过了 2×1.5 秒
  assert.equal(r.waitedMs, 3000);
  assert.equal(r.error, '');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].exe, 'C:/FoxProfile/.venv/Scripts/pythonw.exe');
  assert.deepEqual(calls[0].args, ['-m', 'src.main']);
  assert.equal(calls[0].options.cwd, path.resolve('C:/FoxProfile'));
  assert.equal(calls[0].options.detached, true);
  assert.equal(calls[0].options.stdio, 'ignore');
  assert.equal(calls[0].options.windowsHide, true);
});

test('startKernel：一直不通 → 超时收手，次数有上限，错误说明来源', async () => {
  const clock = fakeClock();
  let probes = 0;
  const r = await startKernel(
    { home: tempDir(), pythonExe: 'pythonw.exe', timeoutMs: 4500 },
    {
      spawn: () => ({ pid: 7, on() {}, unref() {} }),
      probe: async () => { probes++; return { ok: false, base: '', running: [], error: 'HTTP 503' }; },
      sleep: clock.sleep,
      now: clock.now,
    },
  );

  assert.equal(r.ok, false);
  assert.equal(r.pid, 7);
  assert.equal(r.waitedMs, 4500);
  assert.match(r.error, /503/);
  assert.equal(probes, 3, `不该超过预算继续空转（实际 ${probes} 次）`);
});

test('startKernel：probe 本身抛异常也不算崩，按未就绪继续等', async () => {
  const clock = fakeClock();
  const r = await startKernel(
    { home: tempDir(), pythonExe: 'pythonw.exe', timeoutMs: 3000 },
    {
      spawn: () => ({ pid: 9, on() {}, unref() {} }),
      probe: async () => { throw new Error('fetch failed'); },
      sleep: clock.sleep,
      now: clock.now,
    },
  );
  assert.equal(r.ok, false);
  assert.match(r.error, /fetch failed/);
});

test('startKernel：spawn 同步抛错 → 立刻失败，不轮询', async () => {
  const clock = fakeClock();
  let probes = 0;
  const r = await startKernel(
    { home: tempDir(), pythonExe: 'C:/gone/pythonw.exe' },
    {
      spawn: () => { throw Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }); },
      probe: async () => { probes++; return { ok: true }; },
      sleep: clock.sleep,
      now: clock.now,
    },
  );
  assert.equal(r.ok, false);
  assert.equal(r.pid, null);
  assert.match(r.error, /拉起内核失败/);
  assert.match(r.error, /ENOENT/);
  assert.equal(probes, 0);
});

test('startKernel：子进程异步报 error（venv 被删）→ 不白等满 90 秒', async () => {
  const clock = fakeClock();
  let probes = 0;
  const child = {
    pid: 11,
    unref() {},
    // 真实 spawn 的 ENOENT 是 error 事件，同步抛不到调用方
    on(event, cb) { if (event === 'error') cb(new Error('spawn pythonw.exe ENOENT')); },
  };
  const r = await startKernel(
    { home: tempDir(), pythonExe: 'pythonw.exe' },
    {
      spawn: () => child,
      probe: async () => { probes++; return { ok: false, error: 'ECONNREFUSED' }; },
      sleep: clock.sleep,
      now: clock.now,
    },
  );
  assert.equal(r.ok, false);
  assert.equal(r.pid, 11);
  assert.match(r.error, /ENOENT/);
  assert.equal(probes, 0, '既然进程都没起来，不该再去探端口');
});

test('startKernel：缺 home 或 pythonExe → 不 spawn，直接给可读错误', async () => {
  let spawned = 0;
  for (const args of [undefined, null, {}, { home: '', pythonExe: '' }, { home: tempDir() }, { pythonExe: 'pythonw.exe' }]) {
    const r = await startKernel(args, { spawn: () => { spawned++; return {}; } });
    assert.equal(r.ok, false);
    assert.equal(r.pid, null);
    assert.equal(r.waitedMs, 0);
    assert.ok(r.error.length > 0);
  }
  assert.equal(spawned, 0);
});

test('startKernel：子进程没给 pid 时 pid 为 null，但成功判定照旧', async () => {
  const clock = fakeClock();
  const r = await startKernel(
    { home: tempDir(), pythonExe: 'pythonw.exe', timeoutMs: 6000 },
    {
      spawn: () => ({ pid: null, on() {}, unref() {} }),
      probe: async () => ({ ok: true, base: '', running: ['TK01'], error: '' }),
      sleep: clock.sleep,
      now: clock.now,
    },
  );
  assert.equal(r.ok, true);
  assert.equal(r.pid, null);
});

// ─────────────────────────── buildHealthItems ───────────────────────────

const GOOD_MEDIA = {
  ffmpeg: { ok: true, path: 'C:/ffmpeg/bin/ffmpeg.exe', version: 'ffmpeg version 7.0' },
  ffprobe: { ok: true, path: 'C:/ffmpeg/bin/ffprobe.exe', version: 'ffprobe version 7.0' },
  edgeTts: { ok: true, path: 'C:/Python/Scripts/edge-tts.exe', version: '7.3.1' },
  edgeTtsSpeech: { ok: true, path: 'C:/Python/Scripts/edge-tts.exe', bytes: 2048 },
};

const IDS = ['kernel', 'python', 'ffmpeg', 'ffprobe', 'edgeTts', 'sk5', 'accounts'];

test('buildHealthItems：全好 → 七条固定顺序、全 ok、hint 空', () => {
  const items = buildHealthItems({
    kernel: { ok: true, base: 'http://127.0.0.1:8000/api/v1', running: ['TK01'], home: 'C:/FoxProfile', pythonExe: 'C:/FoxProfile/.venv/Scripts/pythonw.exe', hasSrc: true },
    media: GOOD_MEDIA,
    sk5Count: 3,
    accountCount: 5,
  });
  assert.deepEqual(items.map((i) => i.id), IDS);
  assert.ok(items.every((i) => i.ok === true));
  assert.ok(items.every((i) => i.hint === ''));
  assert.ok(items.every((i) => i.label && i.detail));
  assert.match(items[0].detail, /1 个环境/);
});

test('buildHealthItems：全坏 → 全 !ok、hint 都有人话、detail 不是空串', () => {
  const items = buildHealthItems({
    kernel: { ok: false, base: 'http://127.0.0.1:8000/api/v1', running: [], error: 'ECONNREFUSED' },
    media: {
      ffmpeg: { ok: false, path: null, error: 'ffmpeg 未安装' },
      ffprobe: { ok: false, path: null, error: 'ffprobe 未安装' },
      edgeTts: { ok: false, path: null, error: '没有找到 edge-tts' },
    },
    sk5Count: 0,
    accountCount: 0,
  });
  assert.deepEqual(items.map((i) => i.id), IDS);
  assert.ok(items.every((i) => i.ok === false));
  assert.ok(items.every((i) => i.hint.length > 0), '每条都要告诉用户缺了怎么办');
  assert.ok(items.every((i) => i.detail.length > 0));
  assert.match(items[0].detail, /ECONNREFUSED/);
  assert.match(items[1].detail, /内核目录/);
});

test('buildHealthItems：edge-tts 版本能打印但合成失败 → 必须判成不可用', () => {
  // 事故形态：7.2.7 升级前 --version 正常，真去合成 403
  const items = buildHealthItems({
    kernel: { ok: true, running: [], home: 'C:/FoxProfile', pythonExe: 'C:/p/pythonw.exe', hasSrc: true },
    media: { ...GOOD_MEDIA, edgeTtsSpeech: { ok: false, path: 'C:/Python/Scripts/edge-tts.exe', error: '无法合成语音（403）' } },
    sk5Count: 1,
    accountCount: 1,
  });
  const tts = items.find((i) => i.id === 'edgeTts');
  assert.equal(tts.ok, false);
  assert.match(tts.detail, /403/);
});

test('buildHealthItems：空参数 / null 也返回七条，不抛', () => {
  for (const args of [undefined, null, {}, { kernel: null, media: null }, { sk5Count: 'x', accountCount: -3 }]) {
    const items = buildHealthItems(args);
    assert.equal(items.length, 7);
    assert.deepEqual(items.map((i) => i.id), IDS);
    assert.ok(items.every((i) => typeof i.ok === 'boolean' && typeof i.detail === 'string'));
  }
  const neg = buildHealthItems({ sk5Count: -3, accountCount: NaN });
  assert.equal(neg.find((i) => i.id === 'sk5').ok, false);
  assert.equal(neg.find((i) => i.id === 'accounts').ok, false);
});

// ===== 2026-12-01 真机回归 =====
// media-tools 返回的是 { path, source }（ok 在顶层，不在子项里）。
// 首页体检一度只认子项的 ok 字段 → 明明找到 winget 装的 ffmpeg.exe，
// 界面还是红条「没装」。真机截图抓到的，锁一条测试防复发。
test('buildHealthItems：media-tools 的形状（只有 path、没有 ok）必须判成已装', () => {
  const items = buildHealthItems({
    kernel: {
      ok: true,
      base: 'http://127.0.0.1:8000/api/v1',
      running: [],
      home: 'C:\\FoxProfile',
      pythonExe: 'C:\\FoxProfile\\.venv\\Scripts\\pythonw.exe',
      hasSrc: true,
    },
    media: {
      ffmpeg: { path: 'C:\\bin\\ffmpeg.exe', source: 'path' },
      ffprobe: { path: 'C:\\bin\\ffprobe.exe', source: 'path' },
      edgeTts: { path: 'C:\\py\\edge-tts.exe', source: 'path' },
      python: { path: 'C:\\py\\python.exe', source: 'path' },
      ok: true,
      missing: [],
      hints: [],
    },
    sk5Count: 1,
    accountCount: 2,
  });
  const byId = Object.fromEntries(items.map((i) => [i.id, i]));
  assert.equal(byId.ffmpeg.ok, true, '有 path 就该算装好');
  assert.equal(byId.ffprobe.ok, true);
  assert.equal(byId.edgeTts.ok, true);
  assert.equal(byId.ffmpeg.hint, '', 'ok 时不该再显示修复提示');
  assert.match(byId.ffmpeg.detail, /ffmpeg\.exe/, 'detail 要能让人看出用的是哪个文件');
});

test('buildHealthItems：显式 ok:false 仍然算没装（不能因为兜底放宽就全放过）', () => {
  const items = buildHealthItems({
    media: {
      ffmpeg: { ok: false, path: 'C:\\bin\\ffmpeg.exe', error: '执行报错' },
      ffprobe: { ok: false },
      edgeTts: null,
    },
  });
  const byId = Object.fromEntries(items.map((i) => [i.id, i]));
  assert.equal(byId.ffmpeg.ok, false, '有路径但明确失败，仍要报没装');
  assert.equal(byId.ffmpeg.detail, '执行报错', '失败要把原因写出来');
  assert.equal(byId.ffprobe.ok, false);
  assert.equal(byId.edgeTts.ok, false);
});

// ─────────────────── 自带内核（A' 方案：代码随包，数据进 AppData） ───────────────────

test('resolveKernel：包内自带内核优先，pythonw 取 kernel\\python，数据目录指到 AppData', () => {
  clearEnv();
  const resRoot = tempDir('xnow-res-');
  const kernel = path.join(resRoot, 'kernel');
  fs.mkdirSync(path.join(kernel, 'src'), { recursive: true });
  fs.writeFileSync(path.join(kernel, 'src', 'main.py'), '');
  fs.mkdirSync(path.join(kernel, 'python'), { recursive: true });
  fs.writeFileSync(path.join(kernel, 'python', 'pythonw.exe'), '');
  process.env.LOCALAPPDATA = tempDir('xnow-b-');

  const saved = process.resourcesPath;
  process.resourcesPath = resRoot;
  try {
    const r = resolveKernel();
    assert.equal(r.source, 'bundled');
    assert.equal(r.bundled, true);
    assert.equal(r.hasSrc, true);
    assert.ok(r.pythonExe.endsWith('pythonw.exe'), `pythonExe=${r.pythonExe}`);
    assert.ok(r.env, '自带内核必须带数据目录环境变量');
    assert.ok(r.env.FOXPROFILE_DATA_DIR.endsWith(path.join('kernel-data', 'camoufox_data')));
    assert.ok(r.env.FOXPROFILE_PROFILES_FILE.endsWith('profiles.json'));
    assert.ok(r.env.FOXPROFILE_LOG_DIR.endsWith('logs'));
  } finally {
    if (saved === undefined) delete process.resourcesPath;
    else process.resourcesPath = saved;
  }
});

test('resolveKernel：没有 resourcesPath 时不认包内内核（单测/开发不受 build 目录影响）', () => {
  clearEnv();
  process.env.LOCALAPPDATA = tempDir('xnow-nb-');
  const saved = process.resourcesPath;
  delete process.resourcesPath;
  try {
    const r = resolveKernel();
    assert.notEqual(r.source, 'bundled');
    assert.equal(r.bundled, false);
    assert.equal(r.env, null);
  } finally {
    if (saved !== undefined) process.resourcesPath = saved;
  }
});

test('startKernel：传了 env 就合并进子进程环境（保留 PATH），没传则不带 env', async () => {
  const clock = fakeClock();
  const seen = [];
  const spawn = (_exe, _args, opts) => {
    seen.push(opts);
    return { pid: 4321, unref() {} };
  };
  const probe = async () => ({ ok: true, running: [] });

  await startKernel(
    { home: 'C:/FoxProfile', pythonExe: 'C:/FoxProfile/python/pythonw.exe', timeoutMs: 3000, env: { FOXPROFILE_DATA_DIR: 'D:/kernel-data/camoufox_data' } },
    { spawn, probe, sleep: clock.sleep, now: clock.now },
  );
  assert.equal(seen[0].env.FOXPROFILE_DATA_DIR, 'D:/kernel-data/camoufox_data');
  // Windows 上环境变量键名保留系统给的大小写（实测是 Path 而不是 PATH），
  // 所以按大小写不敏感找一次 —— 要证明的是「父进程的 PATH 没在合并时丢掉」。
  const pathKey = Object.keys(seen[0].env).find((k) => k.toLowerCase() === 'path');
  assert.ok(pathKey, '合并 env 时不能把父进程的 PATH 弄丢');
  assert.equal(seen[0].env[pathKey], process.env[pathKey]);

  seen.length = 0;
  await startKernel(
    { home: 'C:/FoxProfile', pythonExe: 'C:/FoxProfile/python/pythonw.exe', timeoutMs: 3000 },
    { spawn, probe, sleep: clock.sleep, now: clock.now },
  );
  assert.equal(seen[0].env, undefined, '没传 env 时沿用 spawn 默认（继承父进程）');
});

test('migrateKernelData：老 FoxProfile 的 profiles.json 拷过来，camoufox_data 用 junction 接上', () => {
  clearEnv();
  const localApp = tempDir('xnow-mig-');
  const legacy = path.join(localApp, 'FoxProfile');
  fs.mkdirSync(path.join(legacy, 'camoufox_data', 'TK01'), { recursive: true });
  fs.writeFileSync(path.join(legacy, 'profiles.json'), '{"TK01":{}}');
  process.env.LOCALAPPDATA = localApp;

  const dataRoot = tempDir('xnow-kdata-');
  const r = migrateKernelData({ bundled: true, dataRoot });
  assert.equal(r.ok, true);
  assert.equal(r.migrated, true);
  assert.equal(fs.readFileSync(path.join(dataRoot, 'profiles.json'), 'utf8'), '{"TK01":{}}');
  // junction 能穿透读到老目录里的环境
  assert.deepEqual(fs.readdirSync(path.join(dataRoot, 'camoufox_data')), ['TK01']);
});

test('migrateKernelData：目标已存在就不动（用户在新版里建的环境不能被老数据顶掉）', () => {
  clearEnv();
  const localApp = tempDir('xnow-mig2-');
  const legacy = path.join(localApp, 'FoxProfile');
  fs.mkdirSync(legacy, { recursive: true });
  fs.writeFileSync(path.join(legacy, 'profiles.json'), '{"OLD":1}');
  process.env.LOCALAPPDATA = localApp;

  const dataRoot = tempDir('xnow-kdata2-');
  fs.writeFileSync(path.join(dataRoot, 'profiles.json'), '{"NEW":2}');
  const r = migrateKernelData({ bundled: true, dataRoot });
  assert.equal(fs.readFileSync(path.join(dataRoot, 'profiles.json'), 'utf8'), '{"NEW":2}');
  assert.equal(r.migrated, false);
});

test('migrateKernelData：不是包内内核时什么都不做', () => {
  const r = migrateKernelData({ bundled: false });
  assert.equal(r.ok, false);
  assert.equal(r.migrated, false);
});

test('migrateKernelData 之后 resolveFoxDataDir 真的切到 kernel-data（这条联动是 P0-1 的防线）', () => {
  clearEnv();
  const localApp = tempDir('xnow-mig5-');
  const legacy = path.join(localApp, 'FoxProfile');
  fs.mkdirSync(path.join(legacy, 'camoufox_data', 'TK09'), { recursive: true });
  fs.writeFileSync(path.join(legacy, 'profiles.json'), '{"TK09":{}}');
  process.env.LOCALAPPDATA = localApp;
  const dataDir = tempDir('xnow-data5-');
  process.env.XNOWPOST_DATA_DIR = dataDir;

  // 迁移前：老目录里有数据，node 侧读的就是老目录
  assert.equal(resolveFoxDataDir(), path.join(legacy, 'camoufox_data'));

  // 不传 dataRoot，走真联动（传了就把这条最危险的链路绕过去了 —— 复审 P1-3）
  const r = migrateKernelData({ bundled: true });
  assert.equal(r.ok, true);
  const after = resolveFoxDataDir();
  assert.equal(after, path.join(dataDir, 'kernel-data', 'camoufox_data'));
  // junction 建对了才会看到老环境
  assert.deepEqual(fs.readdirSync(after), ['TK09']);
});

test('migrateKernelData：kernel-data 下已有一个空的 camoufox_data 时先删再 link（复审 P1-2）', () => {
  clearEnv();
  const localApp = tempDir('xnow-mig6-');
  const legacy = path.join(localApp, 'FoxProfile');
  fs.mkdirSync(path.join(legacy, 'camoufox_data', 'TK07'), { recursive: true });
  process.env.LOCALAPPDATA = localApp;
  const dataRoot = tempDir('xnow-kdata6-');
  // 内核自己跑过一次就会建出这个空目录：只判「存在」的话老数据永远接不进来
  fs.mkdirSync(path.join(dataRoot, 'camoufox_data'), { recursive: true });

  const r = migrateKernelData({ bundled: true, dataRoot });
  assert.equal(r.ok, true);
  assert.deepEqual(fs.readdirSync(path.join(dataRoot, 'camoufox_data')), ['TK07']);
});

test('XNOWPOST_KERNEL_BUNDLED=1 时开发目录 build/kernel 也算包内内核（复审 P1-3，全仓此前 0 覆盖）', () => {
  clearEnv();
  const built = path.join(process.cwd(), 'build', 'kernel');
  // 没组装过内核的机器（CI）上跳过；有的话必须认出来
  if (!fs.existsSync(path.join(built, 'src', 'main.py')) || !fs.existsSync(path.join(built, 'python', 'pythonw.exe'))) {
    return;
  }
  assert.notEqual(resolveKernel().source, 'bundled', '不设开关时不认开发目录，否则单测语义会被磁盘上的 build/kernel 改掉');
  process.env.XNOWPOST_KERNEL_BUNDLED = '1';
  const r = resolveKernel();
  assert.equal(r.source, 'bundled');
  assert.equal(r.bundled, true);
  assert.ok(String(r.env?.FOXPROFILE_DATA_DIR || '').endsWith(path.join('kernel-data', 'camoufox_data')));
});
