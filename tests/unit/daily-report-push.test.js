/**
 * `daily-report-push.js` 的单测（日报到点自动推 TG 的判断 + 文案）。
 *
 * 这里最要紧的是**跨天**：调度的 tick 每分钟一次，判错的代价是「一天推两次」
 * 或者「这天一条都没有」。所以 now 一律注入固定时刻，不靠系统时钟。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  shouldPush,
  renderReportText,
  resolveTargets,
  pushStateFile,
  parseHHMM,
} from '../../src/daily-report-push.js';

/** 本机时区的某天某点（跟被测代码同一个口径，避免写死时区） */
const at = (y, m, d, h, min) => new Date(y, m - 1, d, h, min, 0, 0);

const opened = { enabled: true, time: '22:30', retryGapMin: 30 };

test('没开 → 不推，原因就是「没开」', () => {
  const r = shouldPush({ now: at(2026, 12, 1, 23, 0), cfg: { enabled: false, time: '22:30' } });
  assert.deepEqual(r, { push: false, reason: '没开', dueAt: null });
});

test('enabled 传字符串 "false" 也当作没开（前端手滑不能变成推）', () => {
  const r = shouldPush({ now: at(2026, 12, 1, 23, 0), cfg: { enabled: 'false', time: '22:30' } });
  assert.equal(r.push, false);
  assert.equal(r.reason, '没开');
});

test('到点前 → 不推，reason 里写还差多少分钟', () => {
  const r = shouldPush({ now: at(2026, 12, 1, 22, 0), cfg: opened });
  assert.equal(r.push, false);
  assert.match(r.reason, /还差 30 分钟/);
  assert.equal(r.dueAt, at(2026, 12, 1, 22, 30).toISOString());
});

test('到点后没推过 → 推，dueAt 是今天这个点', () => {
  const r = shouldPush({ now: at(2026, 12, 1, 22, 31), cfg: opened, lastPushAt: null });
  assert.equal(r.push, true);
  assert.match(r.reason, /22:30/);
  assert.equal(r.dueAt, at(2026, 12, 1, 22, 30).toISOString());
});

test('今天这个点之后推过了 → 不推，reason 是「今天已推过 HH:MM」', () => {
  const r = shouldPush({ now: at(2026, 12, 1, 22, 40), cfg: opened, lastPushAt: at(2026, 12, 1, 22, 31).getTime() });
  assert.equal(r.push, false);
  assert.equal(r.reason, '今天已推过 22:31');
});

test('lastPushAt 用 ISO 字符串也认（状态文件里存的就是 ISO）', () => {
  const r = shouldPush({ now: at(2026, 12, 1, 22, 40), cfg: opened, lastPushAt: at(2026, 12, 1, 22, 35).toISOString() });
  assert.equal(r.push, false);
  assert.equal(r.reason, '今天已推过 22:35');
});

test('昨天推过、今天到点了 → 照推（跨天不能当成已推过）', () => {
  const r = shouldPush({ now: at(2026, 12, 2, 22, 31), cfg: opened, lastPushAt: at(2026, 12, 1, 22, 31).getTime() });
  assert.equal(r.push, true);
  assert.equal(r.dueAt, at(2026, 12, 2, 22, 30).toISOString());
});

test('凌晨 00:10 判「今天 22:30」→ 还没到点（不能拿昨天那个点算）', () => {
  const r = shouldPush({ now: at(2026, 12, 2, 0, 10), cfg: opened, lastPushAt: at(2026, 12, 1, 22, 31).getTime() });
  assert.equal(r.push, false);
  assert.match(r.reason, /还差 1340 分钟/);
  assert.equal(r.dueAt, at(2026, 12, 2, 22, 30).toISOString());
});

test('刚失败、还没到重试间隔 → 不推，reason 里写还要等几分钟', () => {
  const r = shouldPush({
    now: at(2026, 12, 1, 22, 35),
    cfg: opened,
    lastPushAt: null,
    lastFailAt: at(2026, 12, 1, 22, 30).getTime(),
  });
  assert.equal(r.push, false);
  assert.match(r.reason, /刚推失败过（22:30），等 25 分钟后再试/);
});

test('失败已过重试间隔 → 重试', () => {
  const r = shouldPush({
    now: at(2026, 12, 1, 23, 1),
    cfg: opened,
    lastFailAt: at(2026, 12, 1, 22, 30).getTime(),
  });
  assert.equal(r.push, true);
});

test('retryGapMin 配 0 → 失败后下一步就能再试', () => {
  const r = shouldPush({
    now: at(2026, 12, 1, 22, 30),
    cfg: { enabled: true, time: '22:30', retryGapMin: 0 },
    lastFailAt: at(2026, 12, 1, 22, 30).getTime(),
  });
  assert.equal(r.push, true);
});

test('失败时间还是昨天的 → 不算刚失败，照推', () => {
  const r = shouldPush({
    now: at(2026, 12, 2, 22, 31),
    cfg: opened,
    lastFailAt: at(2026, 12, 1, 22, 45).getTime(),
  });
  assert.equal(r.push, true);
});

test('时间没配/写错 → 不推，提示要写成 HH:MM', () => {
  const bad = shouldPush({ now: at(2026, 12, 1, 23, 0), cfg: { enabled: true } });
  assert.equal(bad.push, false);
  assert.match(bad.reason, /没设好/);
  assert.equal(bad.dueAt, null);
  assert.equal(shouldPush({ now: at(2026, 12, 1, 23, 0), cfg: { enabled: true, time: '25:00' } }).push, false);
  assert.equal(parseHHMM('22:30'), 1350);
  assert.equal(parseHHMM('7:05'), 425);
  assert.equal(parseHHMM('24:00'), -1);
  assert.equal(parseHHMM(''), -1);
});

test('renderReportText：完整数据渲染成老板看得懂的一段', () => {
  const text = renderReportText({
    date: '2026-12-01',
    accounts: { total: 12, active: 8, rest: 4 },
    publish: { ok: 6, fail: 1, skipped: 2 },
    warmup: { ok: 5, fail: 0 },
    collect: { ok: 3, fail: 0, newItems: 27 },
    topAccounts: [{ name: 'TK01', published: 3, note: '' }],
    problems: ['TK03 登录失效'],
    exitIps: [],
  });
  assert.equal(
    text,
    [
      '📊 XNOW 日报 12-01',
      '账号 12 个（在跑 8 / 休息 4）',
      '发布 成功 6 失败 1 跳过 2',
      '养号 成功 5 失败 0 ｜ 采集 成功 3 新增 27 条',
      '🏆 最活跃：TK01 发了 3 条',
      '⚠️ 问题：TK03 登录失效',
    ].join('\n'),
  );
});

test('renderReportText：数据全缺也不出现 undefined，一律「—」', () => {
  const text = renderReportText();
  assert.ok(!/undefined|null|NaN/.test(text), text);
  assert.match(text, /📊 XNOW 日报 —/);
  assert.match(text, /账号 — 个（在跑 — \/ 休息 —）/);
});

test('renderReportText：没异常写平安，采集失败有才写，出口多行缩进', () => {
  const text = renderReportText({
    date: '2026-12-01',
    collect: { ok: 3, fail: 2, newItems: 27 },
    warmup: { ok: 5, fail: 0 },
    problems: [],
    topAccounts: [{ name: 'TK01', published: 3 }, { name: 'TK02', published: 2, note: '含 1 条视频' }],
    exitIps: [{ env: 'JP', ip: '1.2.3.4', country: '日本' }, { env: 'US', ip: '5.6.7.8', country: '美国' }],
  });
  assert.match(text, /采集 成功 3 失败 2 新增 27 条/);
  assert.match(text, /✅ 今天没有异常/);
  assert.match(text, /🏆 最活跃：TK01 发了 3 条/);
  assert.match(text, /\n {2}TK02 发了 2 条（含 1 条视频）/);
  assert.match(text, /🌍 出口：JP 1\.2\.3\.4（日本）/);
  assert.match(text, /\n {2}US 5\.6\.7\.8（美国）/);
});

test('renderReportText：最活跃最多 5 条、问题最多 5 条、出口最多 10 条', () => {
  const mk = (i) => ({ name: `TK${i}`, published: i });
  const text = renderReportText({
    date: '2026-12-01',
    topAccounts: Array.from({ length: 9 }, (_, i) => mk(i)),
    problems: Array.from({ length: 9 }, (_, i) => `问题${i}`),
    exitIps: Array.from({ length: 15 }, (_, i) => ({ env: `E${i}`, ip: `1.2.3.${i}`, country: 'X' })),
  });
  assert.equal((text.match(/发了/g) || []).length, 5);
  assert.equal((text.match(/问题：|^ {2}问题\d/gm) || []).length, 5);
  assert.equal((text.match(/（X）/g) || []).length, 10);
});

test('renderReportText：超长从尾部截断并在末尾写「…已截断」，总长 ≤3500', () => {
  const text = renderReportText({
    date: '2026-12-01',
    problems: Array.from({ length: 5 }, (_, i) => `第${i}个问题 `.repeat(200)),
    exitIps: Array.from({ length: 10 }, (_, i) => ({ env: `E${i}`, ip: '1.2.3.4'.repeat(100), country: '日本'.repeat(200) })),
  });
  assert.ok(text.length <= 3500, `长度 ${text.length}`);
  assert.ok(text.endsWith('…已截断'), text.slice(-30));
  assert.match(text, /^📊 XNOW 日报 12-01/); // 头还在，只砍尾巴
});

test('resolveTargets：中英文逗号/分号/空格都能拆，去重且保序', () => {
  assert.deepEqual(resolveTargets({ chatIds: '123, 456，789;456 123' }), ['123', '456', '789']);
  assert.deepEqual(resolveTargets({ chatIds: ['-100123', '456'] }), ['-100123', '456']);
  assert.deepEqual(resolveTargets({ chatId: '-100999' }), ['-100999']);
  assert.deepEqual(resolveTargets({}), []);
  assert.deepEqual(resolveTargets(), []);
  assert.deepEqual(resolveTargets({ chatIds: ' , , ' }), []);
});

test('pushStateFile：空状态给出固定文件名和四个默认字段', () => {
  const r = pushStateFile();
  assert.equal(r.rel, 'data/daily-report-push.json');
  assert.deepEqual(r.obj, { lastPushAt: null, lastFailAt: null, lastDate: null, failCount: 0 });
});

test('pushStateFile：成功 → 记时刻和日期、清掉失败痕迹', () => {
  const prev = { lastPushAt: null, lastFailAt: at(2026, 12, 1, 22, 30).getTime(), lastDate: null, failCount: 2 };
  const r = pushStateFile(prev, { ok: true, at: at(2026, 12, 1, 22, 33).getTime() });
  assert.equal(r.obj.lastPushAt, at(2026, 12, 1, 22, 33).getTime());
  assert.equal(r.obj.lastFailAt, null);
  assert.equal(r.obj.failCount, 0);
  assert.equal(r.obj.lastDate, '2026-12-01');
});

test('pushStateFile：失败 → 只累加失败次数，不动上次成功时间', () => {
  const pushed = at(2026, 12, 1, 22, 33).getTime();
  const r = pushStateFile({ lastPushAt: pushed, lastFailAt: null, lastDate: '2026-12-01', failCount: 0 },
    { ok: false, at: at(2026, 12, 2, 22, 31).getTime() });
  assert.equal(r.obj.lastPushAt, pushed);
  assert.equal(r.obj.lastFailAt, at(2026, 12, 2, 22, 31).getTime());
  assert.equal(r.obj.failCount, 1);
});

test('pushStateFile：ISO 字符串入参也转成毫秒；坏数据不炸、清零', () => {
  const r = pushStateFile({ lastPushAt: at(2026, 12, 1, 22, 33).toISOString(), failCount: 'x', lastDate: 42 }, {});
  assert.equal(r.obj.lastPushAt, at(2026, 12, 1, 22, 33).getTime());
  assert.equal(r.obj.failCount, 0);
  assert.equal(r.obj.lastDate, null);
});

test('全链路：推成功一次 → 后面每分钟 tick 都判「今天已推过」', () => {
  const cfg = opened;
  const first = shouldPush({ now: at(2026, 12, 1, 22, 30), cfg, lastPushAt: null, lastFailAt: null });
  assert.equal(first.push, true);
  const state = pushStateFile(null, { ok: true, at: at(2026, 12, 1, 22, 30).getTime() });
  for (const m of [31, 45, 59]) {
    const next = shouldPush({
      now: at(2026, 12, 1, 22, m),
      cfg,
      lastPushAt: state.obj.lastPushAt,
      lastFailAt: state.obj.lastFailAt,
    });
    assert.equal(next.push, false);
    assert.equal(next.reason, '今天已推过 22:30');
  }
  // 第二天同一时刻重新推
  assert.equal(shouldPush({ now: at(2026, 12, 2, 22, 30), cfg, lastPushAt: state.obj.lastPushAt }).push, true);
});
