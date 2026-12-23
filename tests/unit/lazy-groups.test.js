/**
 * 懒人设定（任务组）纯函数单测。
 *
 * 这层的每个函数都直接决定「会不会重复发布」「会不会只跑第一槽」，
 * 所以断言全是硬数字，不做模糊匹配。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  GROUP_ID_BASE,
  toMinutes,
  fromMinutes,
  addMinutes,
  jitterFor,
  slotTimes,
  synthJobId,
  parseJobId,
  expandGroups,
  migrateLegacyJobs,
  validateGroup,
  describeGroup,
  groupSlotKey,
  countSlots,
} from '../../src/lazy-groups.js';

test('时间换算：非法输入一律 null，不猜', () => {
  assert.equal(toMinutes('08:00'), 480);
  assert.equal(toMinutes('23:59'), 1439);
  assert.equal(toMinutes('24:00'), null);
  assert.equal(toMinutes('8:5'), null);
  assert.equal(toMinutes(''), null);
  assert.equal(fromMinutes(1439), '23:59');
  assert.equal(fromMinutes(1440), null);
  assert.equal(fromMinutes(-1), null);
  assert.equal(addMinutes('08:00', 90), '09:30');
  assert.equal(addMinutes('23:00', 120), null);
});

test('抖动：同一天同一槽永远同一个值，不同天/不同槽会变', () => {
  const a = jitterFor('2026-12-12', 7, 0, 10);
  const b = jitterFor('2026-12-12', 7, 0, 10);
  assert.equal(a, b, '同一天同一槽必须稳定，否则热重载会当成「改了时间」而解锁今天已跑 → 重复发布');
  assert.ok(Math.abs(a) <= 10);
  const days = new Set();
  for (let i = 1; i <= 20; i += 1) days.add(jitterFor(`2026-12-${String(i).padStart(2, '0')}`, 7, 0, 10));
  assert.ok(days.size > 1, '不同天应该有不同抖动，避免每天同一秒打点');
  assert.equal(jitterFor('2026-12-12', 7, 0, 0), 0, 'jitterMin=0 必须精确 0');
});

test('策略 daily：一天一个槽', () => {
  const slots = slotTimes({ type: 'daily', startAt: '08:00' }, { day: '2026-12-12', groupId: 3 });
  assert.equal(slots.length, 1);
  assert.equal(slots[0].slotIdx, 0);
  assert.equal(slots[0].base, '08:00');
});

test('策略 interval：08:00 起每 6 小时到 23:00 → 08/14/20 三个槽', () => {
  const slots = slotTimes(
    { type: 'interval', everyHours: 6, startAt: '08:00', endAt: '23:00' },
    { day: '2026-12-12', groupId: 7 },
  );
  assert.deepEqual(slots.map((s) => s.base), ['08:00', '14:00', '20:00']);
  assert.deepEqual(slots.map((s) => s.slotIdx), [0, 1, 2]);
});

test('策略 interval：dailyRoundsMax 能压住槽数，间隔为 0 时一个槽都不排', () => {
  const capped = slotTimes(
    { type: 'interval', everyHours: 2, startAt: '00:00', endAt: '23:00', dailyRoundsMax: 4 },
    { day: '2026-12-12', groupId: 1 },
  );
  assert.equal(capped.length, 4);
  assert.deepEqual(slotTimes({ type: 'interval', everyHours: 0, startAt: '08:00' }, { day: '2026-12-12', groupId: 1 }), []);
});

test('jobId：一槽一 id，正整数，可反解', () => {
  const ids = new Set();
  for (let g = 1; g <= 5; g += 1) {
    for (let s = 0; s < 4; s += 1) {
      for (let t = 0; t < 3; t += 1) {
        const id = synthJobId(g, s, t);
        assert.ok(Number.isInteger(id) && id > 0);
        assert.ok(id >= GROUP_ID_BASE);
        assert.ok(!ids.has(id), `id 撞车：${id}`);
        ids.add(id);
        const back = parseJobId(id);
        assert.deepEqual(back, { groupId: g, slotIdx: s, taskIdx: t });
      }
    }
  }
  assert.equal(parseJobId(23), null, '老闹钟的 id 不能被当组任务');
});

test('展开：多平台 × 多任务 × 三槽，字段落到 runJob 认的位置', () => {
  const groups = [{
    id: 7,
    label: '全线日常',
    enabled: true,
    strategy: { type: 'interval', everyHours: 6, startAt: '08:00', endAt: '23:00' },
    staggerMin: 15,
    tasks: [
      { mode: 'warmup', platform: 'tiktok', accounts: '01,03', warmupMinutesMin: 8, gapMin: 90 },
      { mode: 'collect', platform: 'instagram', accounts: 'INS04' },
    ],
  }];
  const { jobs, warnings } = expandGroups(groups, { day: '2026-12-12' });
  assert.equal(warnings.length, 0);
  assert.equal(jobs.length, 6, '3 槽 × 2 任务 = 6 条');

  const first = jobs.find((j) => j.id === synthJobId(7, 0, 0));
  assert.equal(first.mode, 'warmup');
  assert.equal(first.platform, 'tiktok');
  assert.equal(first.warmupAccounts, '01,03', '养号读的是 warmupAccounts（scheduler.js:679）');
  assert.equal(first.warmupGapMin, 90);
  assert.equal(first.time, '08:00');
  assert.equal(first._group.id, 7);
  assert.equal(first._group.slotTime, '08:00');
  assert.equal(first._group.tasks, 2);

  const second = jobs.find((j) => j.id === synthJobId(7, 0, 1));
  assert.equal(second.collectAccounts, 'INS04', '采集读的是 collectAccounts（scheduler.js:531）');
  assert.equal(second.time, '08:15', '同槽第二个任务按 staggerMin 错峰');
  assert.equal(second.warmupAccounts, undefined);
});

test('展开：视频/发布类任务把账号落到 account 字段', () => {
  const { jobs } = expandGroups([{
    id: 2,
    label: '单号发',
    strategy: { type: 'daily', startAt: '09:00' },
    tasks: [
      { mode: 'video', platform: 'youtube', accounts: 'YT01' },
      { mode: 'publish', platform: 'tiktok', accounts: 'TK01' },
    ],
  }], { day: '2026-12-12' });
  assert.equal(jobs[0].account, 'YT01');
  assert.equal(jobs[1].account, 'TK01');
});

test('展开：缺平台 / 缺 mode 的任务跳过并告警，不静默', () => {
  const { jobs, warnings } = expandGroups([{
    id: 3,
    label: '半成品',
    strategy: { type: 'daily', startAt: '10:00' },
    tasks: [
      { mode: 'warmup', platform: '', accounts: '01' },
      { mode: '', platform: 'tiktok', accounts: '01' },
      { mode: 'warmup', platform: 'tiktok', accounts: '01' },
    ],
  }], { day: '2026-12-12' });
  assert.equal(jobs.length, 1);
  assert.equal(warnings.length, 2);
  assert.match(warnings[0], /没选平台/);
  assert.match(warnings[1], /mode/);
});

test('展开：停用的组/任务不产出任何 job', () => {
  const { jobs } = expandGroups([
    { id: 1, label: '停了', enabled: false, strategy: { startAt: '08:00' }, tasks: [{ mode: 'warmup', platform: 'tiktok', accounts: '01' }] },
    { id: 2, label: '半停', strategy: { startAt: '09:00' }, tasks: [{ mode: 'warmup', platform: 'tiktok', accounts: '01', enabled: false }] },
  ], { day: '2026-12-12' });
  assert.equal(jobs.length, 0);
});

test('展开：错峰把任务推出当天的那条要丢掉（不跨天跑）', () => {
  const { jobs, warnings } = expandGroups([{
    id: 4,
    label: '贴边',
    strategy: { type: 'daily', startAt: '23:50' },
    staggerMin: 15,
    tasks: [
      { mode: 'warmup', platform: 'tiktok', accounts: '01' },
      { mode: 'warmup', platform: 'tiktok', accounts: '02' },
    ],
  }], { day: '2026-12-12' });
  assert.equal(jobs.length, 1, '第二个 00:05 已经跨天，必须丢');
  assert.match(warnings[0], /超出当天/);
});

test('迁移：老闹钟包成 daily 单任务组，跑不了的留 leftovers', () => {
  const { groups, leftOver } = migrateLegacyJobs([
    { id: 23, time: '12:10', mode: 'warmup', label: '夜间养号', platform: 'tiktok', warmupAccounts: '01,03', warmupMinutesMin: 8 },
    { id: 24, time: '不是时间', mode: 'warmup', platform: 'tiktok' },
    { id: 25, time: '13:00', mode: '不存在', platform: 'tiktok' },
  ]);
  assert.equal(groups.length, 1);
  assert.equal(leftOver.length, 2);
  assert.equal(groups[0].id, 1);
  assert.equal(groups[0].strategy.startAt, '12:10');
  assert.equal(groups[0].tasks[0].accounts, '01,03');
  // 迁移后统一成单值（老板 2026-12-13：养号时长像闹钟一样定死，不做区间随机）
  // 迁移照搬原区间（老板：养号要在设定时间段里随机，不能定死一个值）
  assert.equal(groups[0].tasks[0].warmupMinutesMin, 8);
});

test('校验：跨平台账号 / 平台不匹配 / TikTok 图文指定账号 都要拦', () => {
  const ok = validateGroup({
    id: 1,
    label: '正常',
    strategy: { type: 'daily', startAt: '08:00' },
    tasks: [{ mode: 'warmup', platform: 'tiktok', accounts: 'TK01,INS02' }],
  }, { platformOfEnv: (env) => (env.startsWith('TK') ? 'tiktok' : 'instagram') });
  assert.equal(ok.ok, false);
  assert.ok(ok.errors.some((e) => /跨平台账号/.test(e)));

  const mismatch = validateGroup({
    id: 2,
    strategy: { type: 'daily', startAt: '08:00' },
    tasks: [{ mode: 'warmup', platform: 'tiktok', accounts: 'INS02' }],
  }, { platformOfEnv: () => 'instagram' });
  assert.equal(mismatch.ok, false);
  assert.ok(mismatch.errors.some((e) => /勾的号属于/.test(e)));

  const post = validateGroup({
    id: 3,
    strategy: { type: 'daily', startAt: '08:00' },
    tasks: [{ mode: 'post', platform: 'tiktok', accounts: 'TK01' }],
  });
  assert.equal(post.ok, false);
  assert.ok(post.errors.some((e) => /相册发布通道/.test(e)));
});

test('校验：正常的多平台多任务组能过', () => {
  const r = validateGroup({
    id: 9,
    label: '全线',
    strategy: { type: 'interval', everyHours: 6, startAt: '08:00', endAt: '23:00' },
    staggerMin: 15,
    tasks: [
      { mode: 'warmup', platform: 'tiktok', accounts: 'TK01' },
      { mode: 'collect', platform: 'instagram', accounts: 'INS02' },
      { mode: 'publish', platform: 'youtube', accounts: 'YT01' },
    ],
  });
  assert.equal(r.ok, true, r.errors.join('; '));
});

test('计划摘要：策略说成人话，槽数和任务数对得上', () => {
  const d = describeGroup({
    id: 7,
    label: '全线日常',
    strategy: { type: 'interval', everyHours: 6, startAt: '08:00', endAt: '23:00' },
    tasks: [
      { mode: 'warmup', platform: 'tiktok', accounts: '01' },
      { mode: 'collect', platform: 'instagram', accounts: 'INS02' },
    ],
  });
  assert.equal(d.slotCount, 3);
  assert.equal(d.taskCount, 2);
  assert.equal(d.times.length, 3);
  assert.match(d.strategyText, /每 6 小时/);
  assert.equal(d.tasks[0].modeText, '养号');
});

test('组状态键：天/组/槽 三段，跨天不串', () => {
  assert.equal(groupSlotKey('2026-12-12', 7, 2), '2026-12-12/7/2');
  assert.notEqual(groupSlotKey('2026-12-12', 7, 0), groupSlotKey('2026-12-13', 7, 0));
});

test('countSlots：理论槽数（未截断），用来提示「多的不会跑」', () => {
  assert.equal(countSlots({ type: 'daily', startAt: '08:00' }), 1);
  assert.equal(countSlots({ type: 'interval', everyHours: 6, startAt: '08:00', endAt: '23:00' }), 3);
  assert.equal(countSlots({ type: 'interval', everyHours: 1, startAt: '00:00', endAt: '23:00' }), 12, '受 dailyRoundsMax 默认 12 约束');
  assert.equal(countSlots({ type: 'interval', everyHours: 0, startAt: '08:00' }), 0);
});

test('槽被上限截断时必须告警，不能悄悄少跑', () => {
  const { jobs, warnings } = expandGroups([{
    id: 5,
    label: '每小时',
    strategy: { type: 'interval', everyHours: 1, startAt: '00:00', endAt: '23:00' },
    tasks: [{ mode: 'warmup', platform: 'tiktok', accounts: '01' }],
  }], { day: '2026-12-12' });
  assert.equal(jobs.length, 10, '一天最多 10 趟（id 空间所限）');
  assert.ok(warnings.some((w) => /一天最多跑 10 趟/.test(w)), warnings.join('; '));
});

test('只发布 / 仅视频 勾多个号要拦死（调度器只跑第一个，多的静默丢失）', () => {
  const r = validateGroup({
    id: 6,
    strategy: { type: 'daily', startAt: '08:00' },
    tasks: [{ mode: 'publish', platform: 'tiktok', accounts: 'TK01,TK02,TK03' }],
  });
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => /只能勾一个账号/.test(e)));

  const one = validateGroup({
    id: 7,
    strategy: { type: 'daily', startAt: '08:00' },
    tasks: [{ mode: 'video', platform: 'youtube', accounts: 'YT01' }],
  });
  assert.equal(one.ok, true, one.errors.join('; '));
});

test('策略 once：照常展开一个槽，且 job 上带 once 标记（执行端跑完会停用整组）', () => {
  const { jobs } = expandGroups([{
    id: 8,
    label: '只跑一次',
    strategy: { type: 'once', startAt: '09:30' },
    tasks: [{ mode: 'collect', platform: 'tiktok', accounts: '01' }],
  }], { day: '2026-12-12' });
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].time, '09:30');
  assert.equal(jobs[0]._group.once, true);
});

test('暂停的组不排：后面的槽不再跑，但组和配置都还在（恢复后照旧）', () => {
  const { jobs } = expandGroups([{
    id: 9,
    label: '暂停中',
    paused: true,
    strategy: { type: 'interval', everyHours: 6, startAt: '08:00', endAt: '23:00' },
    tasks: [{ mode: 'collect', platform: 'tiktok', accounts: '01' }],
  }], { day: '2026-12-12' });
  assert.equal(jobs.length, 0);

  const resumed = expandGroups([{
    id: 9,
    label: '暂停中',
    paused: false,
    strategy: { type: 'interval', everyHours: 6, startAt: '08:00', endAt: '23:00' },
    tasks: [{ mode: 'collect', platform: 'tiktok', accounts: '01' }],
  }], { day: '2026-12-12' });
  assert.equal(resumed.jobs.length, 3);
});
test('暂停只影响当天：第二天照常展开，组配置不被改写', () => {
  const groups = [{
    id: 10,
    label: '跨天暂停',
    paused: true,
    strategy: { type: 'interval', everyHours: 6, startAt: '08:00', endAt: '23:00' },
    tasks: [{ mode: 'collect', platform: 'tiktok', accounts: '01' }],
  }];
  assert.equal(expandGroups(groups, { day: '2026-12-12' }).jobs.length, 0, '暂停当天不排');
  // 第二天用户点了「恢复」：原配置原样生效，没有残留状态
  const next = expandGroups([{ ...groups[0], paused: false }], { day: '2026-12-13' });
  assert.equal(next.jobs.length, 3, '恢复后第二天照常 3 个槽');
});

// 2026-12-15 老板：批量生成+发布那行的「每号 X~Y 分随机」会误导人（改了不生效）。
// 根因是 scheduler 的 batch 分支一处都没读 warmupMinutes*，只有 warmup 分支读。
// 所以两类任务的落盘行为必须分开：养号带、批量一个都不许带。
test('养号时长只落养号任务：batch 的 warmupMinutes*/gap* 一律不进 job', () => {
  const group = {
    id: 11,
    label: '批量+养号',
    strategy: { type: 'daily', startAt: '07:00' },
    tasks: [
      { mode: 'batch', platform: 'tiktok', accounts: '01,02', warmupMinutesMin: 1, warmupMinutesMax: 2, gapMin: 30, autoPublish: true },
      { mode: 'warmup', platform: 'tiktok', accounts: '01', warmupMinutesMin: 8, warmupMinutesMax: 15, gapMin: 90 },
    ],
  };
  const { jobs, warnings } = expandGroups([group], { day: '2026-12-12' });
  assert.equal(warnings.length, 0);

  const batch = jobs.find((j) => j.mode === 'batch');
  assert.equal(batch.warmupMinutesMin, undefined, '批量不落时长下限');
  assert.equal(batch.warmupMinutesMax, undefined, '批量不落时长上限');
  assert.equal(batch.warmupGapMin, undefined, '批量不落号间休息');
  assert.equal(batch.autoPublish, true, 'autoPublish 批量仍要（决定发不发）');

  const warm = jobs.find((j) => j.mode === 'warmup');
  assert.equal(warm.warmupMinutesMin, 8);
  assert.equal(warm.warmupMinutesMax, 15);
  assert.equal(warm.warmupGapMin, 90);
});

test('老闹钟迁移：batch 不搬养号时长，warmup 照旧搬', () => {
  const { groups } = migrateLegacyJobs([
    { id: 1, time: '07:00', mode: 'batch', platform: 'tiktok', warmupAccounts: '01,02', warmupMinutesMin: 1, warmupMinutesMax: 2, warmupGapMin: 30 },
    { id: 2, time: '01:00', mode: 'warmup', platform: 'tiktok', warmupAccounts: '01', warmupMinutesMin: 8 },
  ], 1);
  const batchTask = groups.find((g) => g.tasks[0].mode === 'batch').tasks[0];
  assert.equal(batchTask.warmupMinutesMin, undefined);
  assert.equal(batchTask.warmupMinutesMax, undefined);
  assert.equal(batchTask.gapMin, undefined);
  const warmTask = groups.find((g) => g.tasks[0].mode === 'warmup').tasks[0];
  assert.equal(warmTask.warmupMinutesMin, 8);
});
