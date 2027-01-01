/**
 * 2026-12-28 修复的固化回归：三个「界面说假话」的现场。
 *
 * 背景（12-27 那轮 56 个 TK 号）：
 *  · okCount=48 / plannedCount=56，8 个号没养成，槽状态却写「完成 1」；
 *  · TK56 只播成 26/32 条、用时 352 秒 / 计划 900 秒、中途连续 6 条放不起来熔断，
 *    却因为 352 > 900×0.25 被判 ok=true；
 *  · TK23/25/26/27/35 本地 4 条 session cookie 齐全、界面一路报「已登录」，
 *    真打开页面是登录墙。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { applyGroupOutcome } from '../../src/lazy-groups.js';
import { judgeWarmupRun } from '../../src/warmup.js';
import { describeLogin } from '../../src/login-state.js';

const DAY = '2026-12-27';
const G = { id: 3, label: '养号', slotIdx: 0, slotTime: '19:20', tasks: 1, once: false };
const jobOf = (taskIdx) => ({ id: 903000 + taskIdx, time: '19:20', label: '养号', _group: G });

const recordsOf = (n, playedN) =>
  Array.from({ length: n }, (_, i) => ({
    key: `k${i}`,
    played: i < playedN,
    watchedSec: i < playedN ? 14 : 0,
    actions: [],
  }));

test('组槽：一件 job 判 partial（8/56 个号没养成）→ 槽状态不能是 done，要列出是哪几个号', () => {
  const state = {};
  const bad = ['TK08', 'TK23', 'TK25', 'TK26', 'TK27', 'TK32', 'TK35', 'TK37'];
  const accounts = Array.from({ length: 56 }, (_, i) => {
    const env = `TK${String(i + 1).padStart(2, '0')}`;
    if (!bad.includes(env)) return { env, level: 'ok', text: '32 条' };
    // ⚠️ 真实形态：养号收尾行是 `${ok ? '✅' : '⚠️'}`（tk-warmup.mjs:1365），
    // 解析成 warn；只有抛异常那条 catch 才打 ❌ → error。
    // 12-27 那 8 个号全是 warn，所以这里混着放两种，warn 必须能被抓到。
    return { env, level: i % 2 ? 'warn' : 'error', text: '没养成' };
  });
  const r = applyGroupOutcome(state, {
    job: jobOf(0),
    runDay: DAY,
    tasks: 1,
    outcome: { result: 'partial', reason: '8 个号没养成', accounts },
  });
  assert.equal(r.status, 'partial');
  assert.equal(r.done, 1);                    // 这一件确实跑过了，不该被重跑
  assert.deepEqual(r.failedAccounts, bad);
  assert.match(r.summary, /账号没养成 8/);
  assert.match(r.summary, /TK08/);
  assert.equal(state[`${DAY}/3/0`].status, 'partial');
});

test('组槽：全部养成 → done，failedAccounts 为空', () => {
  const state = {};
  const accounts = Array.from({ length: 56 }, (_, i) => ({ env: `TK${String(i + 1).padStart(2, '0')}`, level: 'ok' }));
  const r = applyGroupOutcome(state, {
    job: jobOf(0), runDay: DAY, tasks: 1, outcome: { result: 'ok', accounts },
  });
  assert.equal(r.status, 'done');
  assert.deepEqual(r.failedAccounts, []);
  assert.match(r.summary, /^完成 1、跳过 0/);
});

test('组槽：老调用方不传 accounts → 行为与改前一致（不误报 partial）', () => {
  const state = {};
  const r = applyGroupOutcome(state, {
    job: jobOf(0), runDay: DAY, tasks: 1, outcome: { result: 'ok' },
  });
  assert.equal(r.status, 'done');
  assert.deepEqual(r.failedAccounts, []);
});

test('组槽：老状态文件没有 failedAccounts 字段 → 自动补上，不炸', () => {
  const state = {
    [`${DAY}/3/0`]: { groupId: 3, slotIdx: 0, jobIds: [], doneIds: [], skippedIds: [], status: 'running' },
  };
  const r = applyGroupOutcome(state, {
    job: jobOf(0), runDay: DAY, tasks: 1,
    outcome: { result: 'partial', accounts: [{ env: 'tk56', level: 'error', text: 'x' }] },
  });
  assert.equal(r.status, 'partial');
  assert.deepEqual(r.failedAccounts, ['TK56']);   // 统一大写，和 accounts 表口径一致
});

test('养号判定 TK56 现场：32 条只播 26 条 + 熔断 → 不再算成功', () => {
  const v = judgeWarmupRun(recordsOf(32, 26), { likes: 4, favorites: 2, follows: 2, comments: 0 }, {
    planSec: 900,
    stuck: 0,
    noBtn: 0,
    giveUp: '连续 6 条放不起来，首页不给播',
  });
  assert.equal(v.ok, false);
  assert.equal(v.videos, 32);
  assert.equal(v.playedCount, 26);
  assert.equal(v.notPlayed, 6);
  assert.ok(v.problems.some((p) => /熔断/.test(p)));
  assert.ok(v.problems.some((p) => /连续 6 条视频没能播放/.test(p)));
});

test('养号判定：正常波动（31/32 条播成）照样算成功，不误伤', () => {
  const v = judgeWarmupRun(recordsOf(32, 31), { likes: 4, favorites: 2, follows: 2, comments: 0 }, {
    planSec: 900, stuck: 0, noBtn: 0,
  });
  assert.equal(v.ok, true);
  assert.equal(v.notPlayed, 1);
});

test('养号判定：零散没播成（不连续）不算问题，连到 3 条才算', () => {
  // 正常号：全播成，中间零散抖两条 → 不该判死
  const spread = recordsOf(32, 32);
  for (const i of [5, 17]) {
    spread[i].played = false;
    spread[i].watchedSec = 0;
  }
  const a = judgeWarmupRun(spread, null, { planSec: 900, stuck: 0, noBtn: 0 });
  assert.equal(a.notPlayed, 2);
  assert.equal(a.maxNoPlayStreak, 1);
  assert.equal(a.ok, true);
  // 连续 3 条起不来 → 是毛病
  const b = judgeWarmupRun(recordsOf(32, 29), null, { planSec: 900, stuck: 0, noBtn: 0 });
  assert.equal(b.maxNoPlayStreak, 3);
  assert.equal(b.ok, false);
});

test('养号判定：样本 <8 条时不拿差额说事（短轮次/演练）', () => {
  const v = judgeWarmupRun(recordsOf(6, 3), null, { stuck: 0, noBtn: 0 });
  assert.ok(!v.problems.some((p) => /没能播放/.test(p)));
});

test('登录态文案：说清是本地预检，不替平台下结论', () => {
  const s = describeLogin({ env: 'TK23', state: 'in', session: 4 });
  assert.match(s, /已登录/);
  assert.match(s, /本地预检/);
});
