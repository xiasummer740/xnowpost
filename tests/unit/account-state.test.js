/**
 * 账号状态落盘（src/account-state.js）的单测。
 *
 * 为什么要测：这是**会覆盖用户数据文件**的写入（account-profiles.json 里还有粉丝数、
 * 头像 URL、handle 等）。写错一次就把别的字段冲掉，账号页会集体变空白。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { markAccountState, classifyInsAccountState } from '../../src/account-state.js';

function tmpFile(initial) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acct-state-'));
  const file = path.join(dir, 'account-profiles.json');
  if (initial !== undefined) fs.writeFileSync(file, JSON.stringify(initial), 'utf-8');
  return { dir, file };
}

test('markAccountState：写入 challenge，并保留其它字段', () => {
  const { dir, file } = tmpFile({
    INS03: { env: 'INS03', platform: 'instagram', followers: 12, avatarUrl: 'https://x/a.jpg' },
    YT01: { env: 'YT01', platform: 'youtube', followers: 0 },
  });
  try {
    const r = markAccountState(file, 'ins03', 'challenge', { at: '2026-11-15T10:00:00.000Z' });
    assert.equal(r.ok, true);
    assert.equal(r.changed, true);
    assert.equal(r.previous, '');
    const j = JSON.parse(fs.readFileSync(file, 'utf-8'));
    assert.equal(j.INS03.accountState, 'challenge');
    assert.equal(j.INS03.accountStateAt, '2026-11-15T10:00:00.000Z');
    assert.equal(j.INS03.followers, 12, '粉丝数不能被冲掉');
    assert.equal(j.INS03.avatarUrl, 'https://x/a.jpg', '头像不能被冲掉');
    assert.equal(j.YT01.followers, 0, '别的账号不受影响');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('markAccountState：状态没变就不写盘（mtime 不变）', () => {
  const { dir, file } = tmpFile({ INS03: { accountState: 'challenge', followers: 1 } });
  try {
    const before = fs.statSync(file).mtimeMs;
    const r = markAccountState(file, 'INS03', 'challenge');
    assert.equal(r.ok, true);
    assert.equal(r.changed, false);
    assert.equal(fs.statSync(file).mtimeMs, before);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('markAccountState：文件不存在/坏 JSON 也能建出新结构', () => {
  const { dir, file } = tmpFile();
  try {
    const r1 = markAccountState(file, 'INS04', 'suspended');
    assert.equal(r1.ok, true);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf-8')).INS04.accountState, 'suspended');
    fs.writeFileSync(file, '{ not json', 'utf-8');
    const r2 = markAccountState(file, 'INS05', 'challenge');
    assert.equal(r2.ok, true, '坏文件要重建，不是整轮失败');
    const j = JSON.parse(fs.readFileSync(file, 'utf-8'));
    assert.equal(j.INS05.accountState, 'challenge');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('markAccountState：非法状态/空环境不写', () => {
  const { dir, file } = tmpFile({});
  try {
    assert.equal(markAccountState(file, 'INS03', 'whatever').ok, false);
    assert.equal(markAccountState(file, '', 'challenge').ok, false);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf-8')), {});
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * 2026-11-15 真机：INS03 被跳到 /accounts/suspended，但页面写「Confirm you're human」。
 * 只按 URL 判会记成"已停用"（红），实际只要过人机验证 —— 这个分类错了会让人去换号。
 */
test('classifyInsAccountState：URL 是 suspended 但文案是验证 → challenge', () => {
  assert.equal(classifyInsAccountState({
    suspendedUrl: true,
    challengeUrl: false,
    bodyText: "Confirm you're human Can't read this text? Hear this code or Get a new code Next",
  }), 'challenge');
});

test('classifyInsAccountState：真停用文案 → suspended', () => {
  assert.equal(classifyInsAccountState({ suspendedUrl: true, bodyText: 'Your account has been disabled' }), 'suspended');
  assert.equal(classifyInsAccountState({ suspendedUrl: true, bodyText: '账号因违反社区规定被停用' }), 'suspended');
});

test('classifyInsAccountState：只有 URL 时按 URL 兜底；什么都没有返回空串', () => {
  assert.equal(classifyInsAccountState({ challengeUrl: true }), 'challenge');
  assert.equal(classifyInsAccountState({ suspendedUrl: true }), 'suspended');
  assert.equal(classifyInsAccountState({}), '');
});