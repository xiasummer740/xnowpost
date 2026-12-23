import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  JOB_ACCOUNT_FIELDS,
  normName,
  splitNames,
  pruneAccountFromJobs,
  namesByPlatform,
  findGhostAccounts,
} from '../../src/schedule-accounts.js';

/** 现场真实配置（2026-12-06 E:\software\XNOWPost-data\config\schedule.json 的骨架） */
const realJobs = () => [
  { id: 27, time: '07:00', mode: 'batch', platform: 'tiktok', enabled: false, account: '', warmupAccounts: '02,05,07,09,10,11,12,13,14,16,17' },
  { id: 34, time: '20:36', mode: 'batch', platform: 'tiktok', enabled: false, account: '', warmupAccounts: '02,05,07,09,10,11' },
  { id: 36, time: '07:45', mode: 'warmup', platform: 'instagram', enabled: false, account: '', warmupAccounts: 'INS01,INS02,INS04,INS05,INS06,INS07,INS11' },
];

// ---------- 基础工具 ----------

test('normName 去 @、去空格、转大写', () => {
  assert.equal(normName('  02 '), '02');
  assert.equal(normName('@Probe.Check'), 'PROBE.CHECK');
  assert.equal(normName('ins01'), 'INS01');
  assert.equal(normName(null), '');
  assert.equal(normName(undefined), '');
});

test('splitNames 拆逗号串并去空项', () => {
  assert.deepEqual(splitNames('02, 05,,07 '), ['02', '05', '07']);
  assert.deepEqual(splitNames(''), []);
  assert.deepEqual(splitNames(null), []);
});

test('JOB_ACCOUNT_FIELDS 覆盖三种历史写法', () => {
  assert.deepEqual(JOB_ACCOUNT_FIELDS, ['warmupAccounts', 'account', 'collectAccounts']);
});

// ---------- pruneAccountFromJobs：删号摘名单 ----------

test('删一个号，只从含它的闹钟名单里摘掉，其它闹钟原样', () => {
  const jobs = realJobs();
  const r = pruneAccountFromJobs(jobs, ['07']);
  assert.equal(r.changed, 2); // #27、#34 各摘掉一个 07；#36 是 instagram，不含 07
  const byId = Object.fromEntries(r.jobs.map((j) => [j.id, j]));
  assert.equal(byId[27].warmupAccounts, '02,05,09,10,11,12,13,14,16,17');
  assert.equal(byId[34].warmupAccounts, '02,05,09,10,11');
  assert.equal(byId[36].warmupAccounts, 'INS01,INS02,INS04,INS05,INS06,INS07,INS11'); // 没动
});

test('没命中的闹钟返回原对象（引用不变，方便上层判等）', () => {
  const jobs = realJobs();
  const r = pruneAccountFromJobs(jobs, ['INS04']);
  assert.equal(r.jobs.find((j) => j.id === 27), jobs.find((j) => j.id === 27));
});

test('同一条闹钟的两个字段都含该号时各自摘掉', () => {
  const jobs = [{ id: 1, time: '08:00', mode: 'batch', platform: 'tiktok', account: '05', warmupAccounts: '02,05,07', collectAccounts: '05,09' }];
  const r = pruneAccountFromJobs(jobs, ['05']);
  assert.equal(r.changed, 3);
  assert.equal(r.jobs[0].account, '');
  assert.equal(r.jobs[0].warmupAccounts, '02,07');
  assert.equal(r.jobs[0].collectAccounts, '09');
});

test('名单摘空后字段变空串，闹钟本身保留', () => {
  const jobs = [{ id: 9, time: '03:00', mode: 'warmup', platform: 'tiktok', enabled: true, warmupAccounts: '01' }];
  const r = pruneAccountFromJobs(jobs, ['01']);
  assert.equal(r.jobs.length, 1);
  assert.equal(r.jobs[0].warmupAccounts, '');
  assert.equal(r.jobs[0].enabled, true); // 不替用户改开关
});

test('其它字段一个不丢', () => {
  const jobs = [{
    id: 33, time: '02:20', mode: 'warmup', label: '养号', enabled: false,
    platform: 'tiktok', warmupAccounts: '02,05', warmupMinutesMin: 15, warmupMinutesMax: 20,
  }];
  const r = pruneAccountFromJobs(jobs, ['05']);
  assert.deepEqual(r.jobs[0], {
    id: 33, time: '02:20', mode: 'warmup', label: '养号', enabled: false,
    platform: 'tiktok', warmupAccounts: '02', warmupMinutesMin: 15, warmupMinutesMax: 20,
  });
});

test('一次摘多个号', () => {
  const r = pruneAccountFromJobs(realJobs(), ['02', '05']);
  const byId = Object.fromEntries(r.jobs.map((j) => [j.id, j]));
  assert.equal(byId[34].warmupAccounts, '07,09,10,11');
  assert.equal(byId[27].warmupAccounts, '07,09,10,11,12,13,14,16,17');
});

test('大小写 / @ / 前后空格都能命中', () => {
  const jobs = [{ id: 3, time: '09:00', mode: 'batch', platform: 'instagram', warmupAccounts: 'INS01,INS04' }];
  assert.equal(pruneAccountFromJobs(jobs, [' ins04 ']).changed, 1);
  assert.equal(pruneAccountFromJobs(jobs, ['@INS01']).changed, 1);
  assert.equal(pruneAccountFromJobs(jobs, ['ins01', 'ins04']).changed, 2);
});

test('hits 报到 id / time / mode / platform / 摘掉了什么', () => {
  const r = pruneAccountFromJobs(realJobs(), ['INF430']);
  assert.deepEqual(r.hits, []);
  const r2 = pruneAccountFromJobs(realJobs(), ['INS04']);
  assert.equal(r2.hits.length, 1);
  assert.equal(r2.hits[0].id, 36);
  assert.equal(r2.hits[0].time, '07:45');
  assert.equal(r2.hits[0].mode, 'warmup');
  assert.equal(r2.hits[0].platform, 'instagram');
  assert.deepEqual(r2.hits[0].removed, ['INS04']);
});

test('名单里没有该号时 changed=0', () => {
  const r = pruneAccountFromJobs(realJobs(), ['18']);
  assert.equal(r.changed, 0);
  assert.deepEqual(r.hits, []);
});

test('空名字 / 空数组 / 非数组都不炸', () => {
  assert.equal(pruneAccountFromJobs([], ['02']).changed, 0);
  assert.equal(pruneAccountFromJobs(null, ['02']).changed, 0);
  assert.equal(pruneAccountFromJobs(realJobs(), []).changed, 0);
  assert.equal(pruneAccountFromJobs(realJobs(), ['', '  ']).changed, 0);
  assert.equal(pruneAccountFromJobs([null, 3, 'x'], ['02']).changed, 0);
});

// ---------- namesByPlatform ----------

test('namesByPlatform 按平台收号名', () => {
  const idx = namesByPlatform([
    { name: '02', platform: 'tiktok' },
    { name: '05', platform: 'tiktok' },
    { name: 'INS01', platform: 'Instagram' },
    { name: 'YT01', platform: 'youtube' },
    { name: '', platform: 'tiktok' },      // 没名字，跳过
    { name: 'X1' },                        // 没平台，跳过
    null,
  ]);
  assert.deepEqual(idx, { tiktok: ['02', '05'], instagram: ['INS01'], youtube: ['YT01'] });
});

test('namesByPlatform 对空输入返回空对象', () => {
  assert.deepEqual(namesByPlatform(null), {});
  assert.deepEqual(namesByPlatform([]), {});
});

// ---------- findGhostAccounts：界面兜底 ----------

test('找出配置里已经不存在的号', () => {
  const idx = namesByPlatform([
    { name: '02', platform: 'tiktok' },
    { name: '05', platform: 'tiktok' },
    { name: 'INS01', platform: 'instagram' },
  ]);
  const jobs = realJobs();
  const r = findGhostAccounts(jobs, idx);
  // #27 摘 9 个、#34 摘 4 个、#36 摘 6 个
  assert.equal(r.changed, 19);
  assert.equal(r.ghosts.length, 3);
});

test('幽灵号逐条摘掉，且只摘属于该平台账号表的', () => {
  const idx = { tiktok: ['02', '07'], instagram: ['INS01'] };
  const jobs = realJobs();
  const r = findGhostAccounts(jobs, idx);
  const byId = Object.fromEntries(r.jobs.map((j) => [j.id, j]));
  assert.equal(byId[27].warmupAccounts, '02,07');
  assert.equal(byId[34].warmupAccounts, '02,07');
  assert.equal(byId[36].warmupAccounts, 'INS01');
  assert.equal(r.ghosts.length, 3);
  const g27 = r.ghosts.find((g) => g.id === 27);
  assert.deepEqual(g27.ghosts, ['05', '09', '10', '11', '12', '13', '14', '16', '17']);
});

test('平台一个账号都没有时整体跳过（账号表没加载完不能清空名单）', () => {
  const jobs = realJobs();
  const r = findGhostAccounts(jobs, { instagram: ['INS01'] }); // 没有 tiktok 这一项
  assert.equal(r.jobs.find((j) => j.id === 27), jobs.find((j) => j.id === 27));
  assert.equal(r.changed, 6); // 只有 instagram 那条被清理（INS02/04/05/06/07/11）
  assert.equal(r.ghosts.length, 1);
  assert.equal(r.ghosts[0].platform, 'instagram');
});

test('任务没写 platform 时不动它', () => {
  const jobs = [{ id: 41, time: '10:00', mode: 'batch', warmupAccounts: 'ZZ01,ZZ02' }];
  const r = findGhostAccounts(jobs, { tiktok: ['02'] });
  assert.equal(r.changed, 0);
  assert.equal(r.jobs[0], jobs[0]);
});

test('全部有效时 changed=0 且不改引用', () => {
  const jobs = [{ id: 27, time: '07:00', mode: 'batch', platform: 'tiktok', warmupAccounts: '02,05' }];
  const r = findGhostAccounts(jobs, { tiktok: ['02', '05'] });
  assert.equal(r.changed, 0);
  assert.equal(r.jobs[0], jobs[0]);
});

test('幽灵清理也认大小写 / 空格', () => {
  const jobs = [{ id: 36, time: '07:45', mode: 'warmup', platform: 'INSTAGRAM', warmupAccounts: ' ins01 , ins02 ' }];
  const r = findGhostAccounts(jobs, { Instagram: ['INS01'] });
  assert.equal(r.changed, 1);
  assert.equal(r.jobs[0].warmupAccounts, 'ins01'); // 保留原写法
  assert.deepEqual(r.ghosts[0].ghosts, ['ins02']);
});

test('幽灵清理对空输入不炸', () => {
  assert.equal(findGhostAccounts(null, { tiktok: ['02'] }).changed, 0);
  assert.equal(findGhostAccounts([], null).changed, 0);
  assert.equal(findGhostAccounts([{ id: 1, platform: 'tiktok', warmupAccounts: '02' }], {}).changed, 0);
});

test('幽灵清理不动任务本身的时间 / 开关 / 分钟数', () => {
  const jobs = [{
    id: 33, time: '02:20', mode: 'warmup', label: '养号', enabled: true,
    platform: 'tiktok', warmupAccounts: '02,GHOST', warmupMinutesMin: 15, warmupMinutesMax: 20,
  }];
  const r = findGhostAccounts(jobs, { tiktok: ['02'] });
  assert.deepEqual(r.jobs[0], {
    id: 33, time: '02:20', mode: 'warmup', label: '养号', enabled: true,
    platform: 'tiktok', warmupAccounts: '02', warmupMinutesMin: 15, warmupMinutesMax: 20,
  });
});
