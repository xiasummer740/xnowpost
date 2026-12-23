/**
 * 评论词库 + 不重复选词 + 部分更新保存 —— 单测。
 *
 * 覆盖的分支都是真机上会咬人的：
 *  - 按逗号切评论 → 一句话被劈成两条半句（所以 parseComments 只认换行）
 *  - 整份覆盖写 → 评论页保存把养号设置冲掉（所以有 patchWarmupDefaults）
 *  - 随机抽词 → 同一句反复出现（所以先抽没用过的，再抽最久没用的）
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  DEFAULT_COMMENTS, COMMENT_PRESETS, COMMENT_MAX_LEN,
  parseComments, joinComments, commentsOfPreset,
  pickComment, markCommentUsed, pruneCommentState, freshCount,
} from '../../src/warmup-comments.js';
import { normalizeWarmupDefaults, patchWarmupDefaults, readWarmupDefaults } from '../../src/warmup-defaults.js';

// ── parseComments ──────────────────────────────────────────────
test('parseComments：只按换行切，句中的逗号不当分隔符', () => {
  const got = parseComments('讲得好，但落地真难\n学到了，谢谢分享');
  assert.deepEqual(got, ['讲得好，但落地真难', '学到了，谢谢分享']);
});

test('parseComments：兼容 \\r\\n、去空行、去重（大小写不敏感）', () => {
  const got = parseComments('Nice Take\r\n\r\nnice take\r\n\r\n  actionable  ');
  assert.deepEqual(got, ['Nice Take', 'actionable']);
});

test('parseComments：单条超长截到上限', () => {
  const long = '啊'.repeat(COMMENT_MAX_LEN + 40);
  const [one] = parseComments(long);
  assert.equal(one.length, COMMENT_MAX_LEN);
});

test('parseComments：空值/非字符串都不炸', () => {
  assert.deepEqual(parseComments(''), []);
  assert.deepEqual(parseComments(null), []);
  assert.deepEqual(parseComments(undefined), []);
});

test('parseComments：收数组也按数组元素处理', () => {
  assert.deepEqual(parseComments(['a, b', 'c']), ['a, b', 'c']);
});

test('joinComments：拼回多行文本（这是写进配置文件的形态）', () => {
  const list = ['讲得好，但落地真难', '学到了，谢谢分享'];
  assert.equal(joinComments(list), list.join('\n'));
  assert.equal(joinComments(null), '');
});

// ── 词库本身 ────────────────────────────────────────────────────
test('内置词库够大（长期养号要不重复，条数少了几轮就转回开头）', () => {
  assert.ok(DEFAULT_COMMENTS.length >= 200, `只有 ${DEFAULT_COMMENTS.length} 条，太少`);
});

test('内置词库不含生意词/引流词', () => {
  // 这些词出现在评论里就是自己交代是营销号，平台一句查重就关联到同一批号
  const banned = ['涨粉', '涨播放', '涨赞', '粉丝', '私信', '微信', 'vx', 'wx', '公众号',
    '主页', '简介', '链接', '接单', '代运营', '价格', '多少钱', '包过', '刷单', '引流'];
  const hits = [];
  for (const c of DEFAULT_COMMENTS) {
    for (const b of banned) {
      if (c.includes(b)) hits.push(`${c} ← 含「${b}」`);
    }
  }
  assert.deepEqual(hits, [], `词库里混进了生意词：\n${hits.join('\n')}`);
});

test('内置词库没有重复句', () => {
  const seen = new Set();
  const dup = [];
  for (const c of DEFAULT_COMMENTS) {
    const k = c.toLowerCase();
    if (seen.has(k)) dup.push(c);
    seen.add(k);
  }
  assert.deepEqual(dup, [], `重复：${dup.join(' / ')}`);
});

test('预设：第一个是默认，按 id 能取到，取不到返回空数组', () => {
  assert.ok(COMMENT_PRESETS.length >= 2);
  const first = commentsOfPreset(COMMENT_PRESETS[0].id);
  assert.equal(first.length, COMMENT_PRESETS[0].comments.length);
  assert.deepEqual(commentsOfPreset('no-such-preset'), []);
  // 取出来是副本，改它不该动到预设本身
  first.push('临时');
  assert.ok(!COMMENT_PRESETS[0].comments.includes('临时'));
});

// ── pickComment：不重复 ─────────────────────────────────────────
test('pickComment：有没用过的就只从没用过的里挑（前 N 次绝不重复）', () => {
  const pool = ['a', 'b', 'c'];
  const state = { used: { a: 1, b: 2 } };
  for (let i = 0; i < 20; i++) {
    assert.equal(pickComment(pool, state, () => i / 20), 'c');
  }
});

test('pickComment：全用过后挑最久没用的那一批（刚说过的不再抽到）', () => {
  const pool = ['a', 'b', 'c', 'd'];
  // a 最久没用（1），d 刚用过（4）→ 只能从 a/b/c 这前 30%（ceil(4*0.3)=2 → a,b）里抽
  const state = { used: { a: 1, b: 2, c: 3, d: 4 } };
  for (let i = 0; i < 20; i++) {
    const t = pickComment(pool, state, () => i / 20);
    assert.ok(t === 'a' || t === 'b', `抽到了刚用过的 ${t}`);
  }
});

test('pickComment：空池返回空串，不返回 undefined', () => {
  assert.equal(pickComment([], {}), '');
  assert.equal(pickComment(null, null), '');
});

test('pickComment：rng 返回 1 这种边界值不会越界', () => {
  assert.equal(typeof pickComment(['a', 'b', 'c'], {}, () => 1), 'string');
  assert.equal(typeof pickComment(['a', 'b', 'c'], {}, () => 0.999999), 'string');
});

test('pickComment：入参不被改动', () => {
  const pool = ['a', 'b'];
  const state = { used: { a: 1 } };
  const snap = JSON.stringify({ pool, state });
  pickComment(pool, state, () => 0.5);
  assert.equal(JSON.stringify({ pool, state }), snap);
});

// ── 记账 ───────────────────────────────────────────────────────
test('markCommentUsed：返回新状态，不改入参', () => {
  const before = { used: { a: 1 } };
  const after = markCommentUsed(before, 'b', 99);
  assert.deepEqual(before, { used: { a: 1 } });
  assert.deepEqual(after.used, { a: 1, b: 99 });
});

test('markCommentUsed：空文本不记账（别在记录里留个空键）', () => {
  const after = markCommentUsed({ used: {} }, '   ', 5);
  assert.deepEqual(after.used, {});
});

test('pruneCommentState：从词库删掉的词，记录里也清掉', () => {
  const st = { used: { a: 1, b: 2, gone: 3 } };
  const out = pruneCommentState(st, ['a', 'b']);
  assert.deepEqual(Object.keys(out.used).sort(), ['a', 'b']);
});

test('freshCount：数的是"一条都没用过"的条数', () => {
  const pool = ['a', 'b', 'c'];
  assert.equal(freshCount(pool, { used: { a: 1 } }), 2);
  assert.equal(freshCount(pool, {}), 3);
  assert.equal(freshCount([], {}), 0);
});

// ── 配置：多行词库 + 部分更新 ──────────────────────────────────
test('normalizeWarmupDefaults：comments 存多行而不是逗号串', () => {
  const out = normalizeWarmupDefaults({ comments: '讲得好，但落地真难\n学到了' });
  assert.equal(out.comments, '讲得好，但落地真难\n学到了');
  assert.ok(!out.comments.includes('讲得好，但落地真难,'));
});

test('normalizeWarmupDefaults：comments 收数组也行（预设直接塞进来）', () => {
  const out = normalizeWarmupDefaults({ comments: ['a，b', 'c'] });
  assert.equal(out.comments, 'a，b\nc');
});

test('normalizeWarmupDefaults：commentsPerAccount 夹在 0~10（0 要能原样留住）', () => {
  assert.equal(normalizeWarmupDefaults({ commentsPerAccount: 0 }).commentsPerAccount, 0);
  assert.equal(normalizeWarmupDefaults({ commentsPerAccount: 2 }).commentsPerAccount, 2);
  assert.equal(normalizeWarmupDefaults({ commentsPerAccount: 999 }).commentsPerAccount, 10);
  assert.equal(normalizeWarmupDefaults({ commentsPerAccount: -5 }).commentsPerAccount, 0);
});

test('patchWarmupDefaults：只动传入的键，别的字段不被冲掉', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xnow-warmup-'));
  const file = path.join(dir, 'warmup-defaults.json');
  try {
    fs.writeFileSync(file, JSON.stringify({ likes: 3, follows: 1, keywords: '跨境电商' }));
    // 评论页只传自己那一个字段
    patchWarmupDefaults({ comments: '学到了\n有道理' }, file);
    const after = readWarmupDefaults(file);
    assert.equal(after.likes, 3, 'likes 被冲掉了');
    assert.equal(after.follows, 1, 'follows 被冲掉了');
    assert.equal(after.keywords, '跨境电商', 'keywords 被冲掉了');
    assert.equal(after.comments, '学到了\n有道理');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('patchWarmupDefaults：传了但值是空的键 = 删掉（清空语义）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xnow-warmup-'));
  const file = path.join(dir, 'warmup-defaults.json');
  try {
    fs.writeFileSync(file, JSON.stringify({ keywords: '跨境电商', likes: 2 }));
    patchWarmupDefaults({ keywords: '' }, file);
    const after = readWarmupDefaults(file);
    assert.equal(after.keywords, undefined, '关键词没被清掉');
    assert.equal(after.likes, 2, '没传的字段不该被动');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
