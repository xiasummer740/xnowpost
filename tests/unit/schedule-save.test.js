/**
 * 定时页保存逻辑的单测（2026-11-15 真机事故：点一次「保存全部」丢了 4 条定时任务）。
 *
 * 事故经过：界面只画「一个采集面板 + 非 collect 闹钟」，`save()` 又把所有 collect 过滤掉
 * 再生成一条 —— 于是 06:10 YouTube 采集 / 06:20 Instagram 采集 / 08:40 YouTube 发布 /
 * 09:00 Instagram 发布 全部消失（其中 publish 压根渲染不出来）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  stripUiFields,
  preserveUnmanagedCollectJobs,
  preserveUnknownModeJobs,
  dedupeById,
} from '../../src/renderer/lib/schedule-save.js';

const jobs = [
  { id: 11, time: '06:00', mode: 'collect', collectAccounts: '01,02', platform: 'tiktok' },
  { id: 31, time: '06:10', mode: 'collect', collectAccounts: 'YT01', platform: 'youtube' },
  { id: 32, time: '06:20', mode: 'collect', collectAccounts: 'INS01', platform: 'instagram' },
  { id: 33, time: '08:40', mode: 'publish', account: 'YT01', platform: 'youtube' },
  { id: 23, time: '02:00', mode: 'warmup', warmupAccounts: '01', platform: 'tiktok' },
];

test('stripUiFields：`_` 开头的界面临时字段不能写盘', () => {
  const out = stripUiFields({ id: 1, time: '08:00', _showDropdown: true, _dropStyle: { top: 1 }, _selByPlat: {} });
  assert.deepEqual(out, { id: 1, time: '08:00' });
});

test('preserveUnmanagedCollectJobs：面板管的那条之外的 collect 全部原样保留', () => {
  const keep = preserveUnmanagedCollectJobs(jobs, 11);
  assert.deepEqual(keep.map((j) => j.id), [31, 32], '06:10 / 06:20 两条按平台的采集不能被删');
});

test('preserveUnmanagedCollectJobs：id 用字符串也能对上（IPC 里偶发字符串）', () => {
  assert.deepEqual(preserveUnmanagedCollectJobs(jobs, '11').map((j) => j.id), [31, 32]);
});

test('preserveUnknownModeJobs：界面不认识的模式也要保留（auto/post/未来新模式）', () => {
  const all = [...jobs, { id: 40, time: '10:00', mode: 'auto' }, { id: 41, time: '11:00', mode: 'future-mode' }];
  const keep = preserveUnknownModeJobs(all, ['batch', 'video', 'publish', 'warmup', 'collect']);
  assert.deepEqual(keep.map((j) => j.id), [40, 41]);
});

test('脏输入不炸', () => {
  assert.deepEqual(preserveUnmanagedCollectJobs(null, 1), []);
  assert.deepEqual(preserveUnmanagedCollectJobs([null, {}, { mode: 'collect' }], 1).length, 1);
  assert.deepEqual(preserveUnknownModeJobs(undefined, []), []);
});

test('dedupeById：同一条任务只留一次（11/31/32 vs 36/37/38 那种重复）', () => {
  const raw = [
    { id: 11, mode: 'collect' }, { id: 31, mode: 'collect' }, { id: 11, mode: 'collect' },
    { id: 31, mode: 'collect' }, { id: 33, mode: 'publish' },
  ]
  assert.deepEqual(dedupeById(raw).map((j) => j.id), [11, 31, 33])
  assert.equal(dedupeById([{ id: 1 }, { id: '1' }]).length, 1, '字符串/数字 id 也要算同一个');
});
