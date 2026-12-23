/**
 * 组任务在任务表里合并成一行的判据（electron/lib/schedule-plan-group.js）。
 *
 * 背景（2026-12-23 老板截图）：他配了「一个」任务 —— 组 1「通宵养号 1221」，
 * 里面是 tiktok 56 号 + instagram 2 号 + youtube 1 号养号。`expandGroups()` 按「槽 × 任务」
 * 展开成 3 个 job（901000/901001/901002），首页任务表逐 job 一行 → 同一时间、同一名字出现 3 行。
 * 这些用例钉住：什么该合、什么不许合、合完账号列怎么写、状态怎么取。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeGroupRows, groupAccountsText } from '../../electron/lib/schedule-plan-group.js';
import { expandGroups } from '../../src/lazy-groups.js';

const row = (over) => ({
  time: '20:47',
  day: '今天',
  status: 'pending',
  accounts: [],
  shownAccounts: [],
  accountsText: '',
  platform: '',
  group: null,
  ...over,
});

test('同一组同一槽的三个平台 → 合成一行，账号按平台汇总', () => {
  const tk = Array.from({ length: 56 }, (_, i) => String(i + 1).padStart(2, '0'));
  const ins = ['INS04', 'INS06'];
  const rows = [
    row({
      id: 901000, platform: 'tiktok', accounts: tk, shownAccounts: tk.map((n) => 'TK' + n),
      accountsText: '56 个号：' + tk.map((n) => 'TK' + n).join(','),
      group: { id: 1, slotIdx: 0, taskIdx: 0 },
    }),
    row({
      id: 901001, platform: 'instagram', accounts: ins, shownAccounts: ins,
      accountsText: '2 个号：INS04,INS06',
      group: { id: 1, slotIdx: 0, taskIdx: 1 },
    }),
    row({
      id: 901002, platform: 'youtube', accounts: ['YT01'], shownAccounts: ['YT01'],
      accountsText: '1 个号：YT01',
      group: { id: 1, slotIdx: 0, taskIdx: 2 },
    }),
  ];
  const out = mergeGroupRows(rows);
  assert.equal(out.length, 1, '三批必须合成一行，不然老板会以为发了三个任务');
  assert.equal(out[0].groupBatch, 3);
  assert.equal(out[0].accountsText, '59 个号 · TikTok 56 / Instagram 2 / YouTube 1');
  assert.equal(out[0].shownAccounts.length, 59, 'title 里要能拿到全部 59 个号');
});

test('不同槽不合并（一天跑多趟 = 多次执行，本来就该多行）', () => {
  const a = row({ id: 901000, platform: 'tiktok', accounts: ['01'], group: { id: 1, slotIdx: 0, taskIdx: 0 } });
  const b = row({ id: 901010, platform: 'tiktok', accounts: ['01'], group: { id: 1, slotIdx: 1, taskIdx: 0 } });
  b.time = '21:47';
  const out = mergeGroupRows([a, b]);
  assert.equal(out.length, 2);
});

test('不同组不合并（哪怕同一分钟）', () => {
  const a = row({ id: 901000, platform: 'tiktok', accounts: ['01'], group: { id: 1, slotIdx: 0, taskIdx: 0 } });
  const b = row({ id: 902000, platform: 'tiktok', accounts: ['02'], group: { id: 2, slotIdx: 0, taskIdx: 0 } });
  const out = mergeGroupRows([a, b]);
  assert.equal(out.length, 2);
});

test('老闹钟（没有 group）原样保留，一个任务一行', () => {
  const a = row({ id: 33, platform: 'tiktok', accounts: ['49'], accountsText: '1 个号：TK49' });
  const out = mergeGroupRows([a]);
  assert.equal(out.length, 1);
  assert.equal(out[0], a, '非组行必须原对象返回，别的字段一律不许多加');
});

test('有一批在跑 → 整行算执行中', () => {
  const rows = [
    row({ id: 901000, platform: 'tiktok', accounts: ['01'], group: { id: 1, slotIdx: 0, taskIdx: 0 } }),
    row({
      id: 901001, platform: 'instagram', accounts: ['INS04'], status: 'running',
      startedAt: '09:03:45', minsFromNow: 0, group: { id: 1, slotIdx: 0, taskIdx: 1 },
    }),
  ];
  const out = mergeGroupRows(rows);
  assert.equal(out.length, 1);
  assert.equal(out[0].status, 'running');
  assert.equal(out[0].startedAt, '09:03:45');
});

test('已跑完的几批取最坏结果：一批失败就不许显示成功', () => {
  const rows = [
    row({ id: 901000, status: 'ok', finishedAt: '09:03', accounts: ['01'], group: { id: 1, slotIdx: 0, taskIdx: 0 } }),
    row({ id: 901001, status: 'failed', finishedAt: '09:04', reason: '掉登录', accounts: ['INS04'], group: { id: 1, slotIdx: 0, taskIdx: 1 } }),
  ];
  const out = mergeGroupRows(rows);
  assert.equal(out.length, 1);
  assert.equal(out[0].status, 'failed');
  assert.equal(out[0].reason, '掉登录');
});

test('组任务没勾账号也不炸，文案降级', () => {
  const rows = [
    row({ id: 901000, accounts: [], group: { id: 1, slotIdx: 0, taskIdx: 0 } }),
    row({ id: 901001, accounts: [], group: { id: 1, slotIdx: 0, taskIdx: 1 } }),
  ];
  const out = mergeGroupRows(rows);
  assert.equal(out.length, 1);
  assert.equal(out[0].accountsText, '没勾账号');
});

test('groupAccountsText 认不出的平台名原样保留，不吞信息', () => {
  assert.equal(
    groupAccountsText([{ platform: 'kuaishou', count: 3 }], ['A', 'B', 'C']),
    '3 个号 · kuaishou 3',
  );
});

/**
 * 下面几条用**真实的 expandGroups 输出**造数据，不再自造 fixture ——
 * 复审指出：自造对象字段名对不上也照样绿，等于自己给自己判卷。
 */
const groupWith = (staggerMin, tasks) => ({
  id: 1,
  label: '通宵养号 1221',
  enabled: true,
  strategy: { type: 'once', startAt: '20:47' },
  staggerMin,
  tasks,
});

const PREFIX = { tiktok: 'TK', instagram: 'INS', youtube: 'YT' };
const rowsFrom = (groups, day = '2026-12-23') => expandGroups(groups, { day }).jobs.map((j) => {
  const accs = String(j.warmupAccounts || j.account || '').split(',').map((s) => s.trim()).filter(Boolean);
  const pre = PREFIX[j.platform] || '';
  const shown = accs.map((n) => (pre && !n.toLowerCase().startsWith(pre.toLowerCase()) ? pre + n : n));
  return {
    id: j.id,
    time: j.time,
    day: '今天',
    status: 'pending',
    label: j.label,
    platform: j.platform,
    accounts: accs,
    shownAccounts: shown,
    accountsText: shown.length ? `${shown.length} 个号：${shown.join(',')}` : '没勾账号',
    group: { id: j._group.id, slotIdx: j._group.slotIdx, taskIdx: j._group.taskIdx, tasks: j._group.tasks },
  };
});

const threeTasks = [
  { mode: 'warmup', platform: 'tiktok', accounts: '01,02' },
  { mode: 'warmup', platform: 'instagram', accounts: 'INS04' },
  { mode: 'warmup', platform: 'youtube', accounts: 'YT01' },
];

test('错峰（staggerMin>0）时同组同槽仍然合并成一行，时间保留最早那批', () => {
  const rows = rowsFrom([groupWith(5, threeTasks)]);
  assert.deepEqual(rows.map((r) => r.time), ['20:47', '20:52', '20:57'], '前提：错峰必须真的把时间拆开');
  const out = mergeGroupRows(rows);
  assert.equal(out.length, 1, '键里带 time 会退回三行 —— 复审实测过的坑');
  assert.equal(out[0].time, '20:47', '显示老板设的原时间，不是最后一批错峰后的时间');
  assert.equal(out[0].groupBatch, 3);
  assert.equal(out[0].groupTotal, 3);
});

test('running 那批排在第一行时，整行也要归零倒计时', () => {
  const rows = rowsFrom([groupWith(0, threeTasks)]);
  rows[0] = { ...rows[0], status: 'running', minsFromNow: 7, startedAt: '20:47:01' };
  const out = mergeGroupRows([rows[0], { ...rows[1], minsFromNow: 7 }, rows[2]]);
  assert.equal(out[0].status, 'running');
  assert.equal(out[0].minsFromNow, 0, '不归零的话页首会写「还有 7 分钟」却说执行中');
});

test('只跑完一批：那一行必须说清是 1/3，不能冒充整个任务完成', () => {
  const rows = rowsFrom([groupWith(0, threeTasks)]);
  const done = mergeGroupRows([{ ...rows[0], status: 'ok', finishedAt: '20:52' }]);
  assert.equal(done.length, 1);
  assert.equal(done[0].groupBatch, 1);
  assert.equal(done[0].groupTotal, 3, '总数得留着，界面才会写「1/3 批」');
  const rest = mergeGroupRows(rows.slice(1));
  assert.equal(rest.length, 1);
  assert.equal(rest[0].groupBatch, 2);
  assert.equal(rest[0].groupTotal, 3);
});

test('老闹钟和组任务混在一张表里：只合并组任务，老闹钟原对象返回', () => {
  const legacy = row({ id: 33, time: '20:47', platform: 'tiktok', accounts: ['49'], accountsText: '1 个号：TK49' });
  const rows = rowsFrom([groupWith(0, threeTasks)]);
  const out = mergeGroupRows([legacy, ...rows]);
  assert.equal(out.length, 2);
  assert.equal(out[0], legacy);
  assert.equal(out[1].groupBatch, 3);
});
