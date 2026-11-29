import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  tailLines,
  truncateValue,
  describeLaunchFailure,
  collectLaunchDiagnostics,
  saveLaunchDiagnostics,
  captureLaunchFailure,
  localDate,
  localHhmm,
} from '../../src/collector/launch-diagnostics.js';

// 2026-11-02 14:00 那轮养号 TK01/TK02「页面 150 秒没就绪」，事后只有一行文案、
// 一点证据都没有（10-31 那次连 FoxProfile 日志都缺）→ 复盘完全靠猜。
// 这里守的是「失败现场必须落盘，而且诊断本身不能把主流程搞挂」。

const TMP = path.join(os.tmpdir(), `xnow-launch-diag-${process.pid}`);

test('tailLines：只留最后 n 行、丢空行、超长行截断', () => {
  const text = ['a', '', 'b  ', 'x'.repeat(400), 'c'].join('\r\n');
  const out = tailLines(text, 3, 50);
  // 去空行后是 ['a','b','xxx…','c']，取最后 3 条
  assert.deepEqual(out, ['b', 'x'.repeat(50) + '…', 'c']);
});

test('tailLines：空输入返回空数组（不抛错）', () => {
  for (const v of ['', null, undefined]) assert.deepEqual(tailLines(v), []);
});

test('truncateValue：短对象原样保留结构，超长值截断并注明原长', () => {
  assert.deepEqual(truncateValue({ running: ['TK01'] }), { running: ['TK01'] });
  const big = { tabs: Array.from({ length: 500 }, (_, i) => ({ i, url: 'u'.repeat(30) })) };
  const out = truncateValue(big, 200);
  assert.equal(typeof out, 'string');
  assert.match(out, /已截断/);
  assert.match(out, /原长 \d+ 字符/);
});

test('truncateValue：循环引用不抛错（降级成字符串）', () => {
  const a = { x: 1 };
  a.self = a;
  assert.doesNotThrow(() => truncateValue(a));
});

test('describeLaunchFailure：一行话说清 tabs 状态 / 是否在 running / 进程数 / 锁', () => {
  const line = describeLaunchFailure({
    env: 'TK02',
    waitedMs: 150000,
    probes: [
      { path: '/browser', status: 200, data: { running: ['TK01'] } },
      { path: '/browser/TK02/page/tabs', status: 503, data: { detail: 'Browser is still starting' } },
    ],
    processes: [{ pid: '1', cmd: 'camoufox' }, { pid: '2', cmd: 'camoufox' }],
    profile: { parentLock: true },
  });
  assert.match(line, /TK02/);
  assert.match(line, /等了 150s/);
  assert.match(line, /HTTP 503/);
  assert.match(line, /没有它/);
  assert.match(line, /camoufox 进程 2 个/);
  assert.match(line, /parent\.lock 还在/);
});

test('describeLaunchFailure：探针报错/缺字段也照样出话（不能因为没数据就崩）', () => {
  const line = describeLaunchFailure({
    env: 'TK09',
    probes: [{ path: '/browser/TK09/page/tabs', error: 'ECONNREFUSED' }],
  });
  assert.match(line, /TK09/);
  assert.match(line, /ECONNREFUSED/);
  assert.match(line, /没抓到|camoufox 进程 0 个/);
});

test('collectLaunchDiagnostics：四个探针 + 进程 + 日志尾部都在记录里（依赖全注入，不碰真网络）', async () => {
  const seen = [];
  const record = await collectLaunchDiagnostics('TK02', 'http://127.0.0.1:9999/api/v1', {
    extra: { relaunched: 1 },
    deps: {
      probe: async (_base, p) => { seen.push(p); return { path: p, status: 200, data: { ok: 1 } }; },
      listProcs: async () => [{ pid: '77', cmd: 'camoufox.exe -profile E:/.../TK02' }],
      readLog: () => ({ found: true, file: 'x.log', tail: ['boom'] }),
    },
  });
  assert.deepEqual(seen.sort(), ['/browser', '/browser/TK02/page/tabs', '/info'].sort());
  assert.equal(record.env, 'TK02');
  assert.equal(record.probes.length, 3);
  assert.equal(record.processes.length, 1);
  assert.deepEqual(record.foxLog.tail, ['boom']);
  assert.deepEqual(record.extra, { relaunched: 1 });
  assert.equal(typeof record.profile.parentLock, 'boolean');
});

test('collectLaunchDiagnostics：日志读取抛错不影响整份记录（foxLog 记下原因）', async () => {
  const record = await collectLaunchDiagnostics('TK02', 'http://x', {
    deps: {
      probe: async (_b, p) => ({ path: p, status: 200, data: {} }),
      listProcs: async () => [],
      readLog: () => { throw new Error('日志目录没权限'); },
    },
  });
  assert.equal(record.foxLog.found, false);
  assert.match(record.foxLog.error, /没权限/);
});

test('saveLaunchDiagnostics：写进 output/<日期>/launch-fail-<HHMM>-<env>.json，文件名里的环境名被清洗', async () => {
  fs.rmSync(TMP, { recursive: true, force: true });
  const file = await saveLaunchDiagnostics({ env: 'TK02', probes: [] }, { dir: TMP });
  assert.equal(path.dirname(file), TMP);
  assert.match(path.basename(file), new RegExp(`^launch-fail-\\d{4}-TK02\\.json$`));
  const body = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(body.env, 'TK02');
  assert.ok(body.capturedAtLocal, '必须同时留本地时间（复盘时按本地时间对齐日志）');

  const weird = await saveLaunchDiagnostics({ env: 'TK/02 <x>' }, { dir: TMP });
  assert.match(path.basename(weird), /^launch-fail-\d{4}-TK_02__x_\.json$/);
});

test('captureLaunchFailure：组合调用永不抛错，返回 file 与一行摘要', async () => {
  fs.rmSync(TMP, { recursive: true, force: true });
  const r = await captureLaunchFailure('TK02', 'http://127.0.0.1:9999/api/v1', {
    waitedMs: 150500,
    readySeconds: 150,
    dir: TMP,
    deps: {
      probe: async (_b, p) => ({ path: p, status: 200, data: { running: [] } }),
      listProcs: async () => [],
      readLog: () => ({ found: false, dir: 'E:/none' }),
    },
  });
  assert.ok(r.file, '必须落盘');
  assert.ok(fs.existsSync(r.file));
  assert.match(r.summary, /TK02/);
  const body = JSON.parse(fs.readFileSync(r.file, 'utf8'));
  assert.equal(body.waitedMs, 150500);
  assert.equal(body.readySeconds, 150);
  assert.equal(body.phase, 'page-not-ready');
});

test('captureLaunchFailure：连依赖都炸了也返回 error 而不是抛出（诊断不能搞挂主流程）', async () => {
  const r = await captureLaunchFailure('TK02', 'http://x', {
    dir: path.join(TMP, '\u0000bad'),
    deps: {
      probe: async () => { throw new Error('全挂了'); },
      listProcs: async () => [],
      readLog: () => ({ found: false }),
    },
  });
  assert.ok(r.error, '应降级成 {error}');
  assert.equal(r.file, undefined);
});

test('localDate / localHhmm 用本地时间（北京 00:00–08:00 不能落到前一天）', () => {
  const d = new Date(2026, 10, 3, 0, 5, 0); // 2026-11-03 00:05 本地
  assert.equal(localDate(d), '2026-11-03');
  assert.equal(localHhmm(d), '0005');
  assert.equal(localHhmm(new Date(2026, 10, 3, 19, 7)), '1907');
});
