import test from 'node:test';
import assert from 'node:assert/strict';

import { runPlatformText } from '../../src/run-platforms.js';

test('runPlatformText：单平台只写平台名，一行一个平台才分得清批次', () => {
  assert.equal(runPlatformText(['TK01', 'TK02', 'TK03']), 'TikTok');
  assert.equal(runPlatformText(['INS04', 'INS06']), 'Instagram');
  assert.equal(runPlatformText(['YT01']), 'YouTube');
});

test('runPlatformText：多平台带数量，与任务表同款文案', () => {
  const planned = ['TK01', 'TK02', 'TK03', 'INS04', 'INS06', 'YT01'];
  assert.equal(runPlatformText(planned), 'TikTok 3 / Instagram 2 / YouTube 1');
});

test('runPlatformText：planned 为空时退回逐号结论里的 env', () => {
  assert.equal(runPlatformText([], [{ env: 'INS04' }, { env: 'INS06' }]), 'Instagram');
  assert.equal(runPlatformText(undefined, [{ env: 'TK09' }]), 'TikTok');
});

test('runPlatformText：什么都判不出来时给空串（界面不显示，不猜）', () => {
  assert.equal(runPlatformText([]), '');
  assert.equal(runPlatformText(undefined), '');
  assert.equal(runPlatformText(['', '  ']), '');
  assert.equal(runPlatformText(['XX99', 'QQ01']), '');
});

test('runPlatformText：纯数字环境名按历史 TikTok 号段处理', () => {
  assert.equal(runPlatformText(['01', '02']), 'TikTok');
});

test('runPlatformText：平台顺序按计划里的出现顺序，不重排', () => {
  assert.equal(runPlatformText(['YT01', 'TK01']), 'YouTube 1 / TikTok 1');
});

test('runPlatformText：环境名大小写不敏感（记录里可能就是小写）', () => {
  assert.equal(runPlatformText(['tk01', 'Tk02']), 'TikTok');
  assert.equal(runPlatformText(['ins04']), 'Instagram');
});

test('runPlatformText：认识的前缀照算，不认识的号不参与统计也不报错', () => {
  assert.equal(runPlatformText(['TK01', 'QQ99', 'INS04']), 'TikTok 1 / Instagram 1');
});

test('runPlatformText：accounts 里有脏项（null、空 env）时跳过，不当成号', () => {
  assert.equal(runPlatformText([], [null, { env: '' }, { env: 'YT01' }, {}]), 'YouTube');
});

test('runPlatformText：planned 有重复项时按实际条数计（记录本应去重，这里不静默合并）', () => {
  assert.equal(runPlatformText(['TK01', 'TK01']), 'TikTok');
  assert.equal(runPlatformText(['TK01', 'TK01', 'INS04']), 'TikTok 2 / Instagram 1');
});
