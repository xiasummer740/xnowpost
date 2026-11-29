/**
 * Ins 主页头部解析守卫（2026-11-13 第一次跑错位后立的）
 *
 * 真实现场（INS02 @ht7vhj）header 文本：
 *   Note...
 *   ht7vhj
 *   maga
 *   0 posts / 0 followers / 0 following
 *   Edit profile ...
 *
 * 第一版把 `Note...` 当用户名、`ht7vhj` 当昵称、`maga` 当简介 —— 三条全错位。
 * 这组测试就守这件事：**有目标用户名时以它为锚点**，锚点后面才是昵称/简介。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHeader } from '../../scripts/ins-profile-sync.mjs';

// 现场真实行（英文界面 + Notes 提示）
const REAL_LINES = [
  'Note...',
  'ht7vhj',
  'maga',
  '0 posts',
  '0 followers',
  '0 following',
  'Edit profile',
  'View archive',
  'New',
];

test('现场那组行：Note... 是平台提示，不是用户名', () => {
  const r = parseHeader(REAL_LINES, 'ht7vhj');
  assert.equal(r.username, 'ht7vhj');
  assert.equal(r.nickname, 'maga');
  assert.equal(r.bio, '');
});

test('有简介时：锚点后第一行昵称、其余是简介（多行保留）', () => {
  const lines = [
    'ht7vhj',
    'Maga Studio',
    '涨粉不是玄学 起号有顺序',
    '自助涨粉网址 xnow.taikon.top',
    '2 posts',
    '0 followers',
    '0 following',
    'Edit profile',
  ];
  const r = parseHeader(lines, 'ht7vhj');
  assert.equal(r.username, 'ht7vhj');
  assert.equal(r.nickname, 'Maga Studio');
  assert.equal(r.bio, '涨粉不是玄学 起号有顺序\n自助涨粉网址 xnow.taikon.top');
});

test('昵称和用户名相同时不算昵称（Ins 新号常见）', () => {
  const lines = ['ht7vhj', 'ht7vhj', '0 posts', 'Edit profile'];
  const r = parseHeader(lines, 'ht7vhj');
  assert.equal(r.username, 'ht7vhj');
  assert.equal(r.nickname, '');
});

test('「No bio yet.」是平台占位，存成空串', () => {
  const lines = ['ht7vhj', 'maga', 'No bio yet.', '0 posts', 'Edit profile'];
  const r = parseHeader(lines, 'ht7vhj');
  assert.equal(r.bio, '');
});

test('中文界面的 stats 也要被过滤掉', () => {
  const lines = ['ht7vhj', 'maga', '2 篇帖子', '0 位粉丝', '0 个关注', '编辑主页'];
  const r = parseHeader(lines, 'ht7vhj');
  assert.equal(r.username, 'ht7vhj');
  assert.equal(r.nickname, 'maga');
  assert.equal(r.bio, '');
});

test('没有目标用户名时退回"第一段像 handle 的"（且跳过 ... 结尾的提示）', () => {
  const r = parseHeader(['Note...', 'someUser', 'Nick', '1 post'], '');
  assert.equal(r.username, 'someUser');
  assert.equal(r.nickname, 'Nick');
});

test('页面上没出现目标用户名时不会编一个出来', () => {
  const r = parseHeader(['0 posts', 'Edit profile'], 'ht7vhj');
  assert.equal(r.username, '');
});

test('空输入不抛异常', () => {
  for (const v of [[], [''], ['', '', '']]) {
    const r = parseHeader(v, 'x');
    assert.equal(r.username, '');
    assert.equal(r.nickname, '');
    assert.equal(r.bio, '');
  }
});
