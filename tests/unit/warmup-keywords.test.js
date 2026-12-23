/**
 * 搜索词库（2026-12-10）：界面自定义 + 多赛道预设。
 *
 * 这套东西的用途是「别把关键词写死在脚本里」——做美妆的用户不该被逼着搜「跨境出海」。
 * 这里钉住三件事：分隔符宽容度、去重、以及预设词库本身别被改坏。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_KEYWORDS, KEYWORD_PRESETS, parseKeywords, keywordsOfPreset } from '../../src/warmup-keywords.js';

test('parseKeywords：中英文逗号、顿号、分号、换行都算分隔', () => {
  assert.deepEqual(parseKeywords('a,b，c、d；e\nf'), ['a', 'b', 'c', 'd', 'e', 'f']);
});

test('parseKeywords：去空、去首尾空格、大小写不敏感去重（保留第一次出现的写法）', () => {
  assert.deepEqual(parseKeywords('  美妆 , ,美妆, Makeup ,makeup '), ['美妆', 'Makeup']);
});

test('parseKeywords：空/非字符串 → 空数组', () => {
  assert.deepEqual(parseKeywords(''), []);
  assert.deepEqual(parseKeywords(null), []);
  assert.deepEqual(parseKeywords(undefined), []);
});

test('parseKeywords：单条截到 40 字，最多 40 条', () => {
  const long = 'x'.repeat(60);
  assert.equal(parseKeywords(long)[0].length, 40);
  const many = Array.from({ length: 60 }, (_, i) => `w${i}`).join(',');
  assert.equal(parseKeywords(many).length, 40);
});

test('DEFAULT_KEYWORDS：围绕 XNOW 自己的业务（涨粉/涨播放/账号/跨境），不是随便的商品词', () => {
  // 老板 2026-12-10：「要适应我的网站呀涨粉呀 账号呀 https://xnow.taikon.top/」
  // 这个软件的用户是"想涨粉的卖家/博主"，默认词库必须能把号的兴趣画像带到社媒增长上。
  for (const w of ['涨粉', '涨播放', '涨赞', '账号运营', '跨境电商', '独立站']) {
    assert.ok(DEFAULT_KEYWORDS.includes(w), `默认词库丢了「${w}」`);
  }
  assert.ok(DEFAULT_KEYWORDS.length >= 10, '默认词库太短，覆盖不住业务面');
});

test('KEYWORD_PRESETS：第一个就是默认词库本身（界面靠它判断当前赛道）', () => {
  assert.equal(KEYWORD_PRESETS[0].id, 'xnow');
  assert.deepEqual(KEYWORD_PRESETS[0].keywords, DEFAULT_KEYWORDS);
});

test('KEYWORD_PRESETS：每个预设都有 id/name/非空词库，id 不重复', () => {
  const ids = new Set();
  for (const p of KEYWORD_PRESETS) {
    assert.ok(p.id && p.name, '预设缺 id 或 name');
    assert.ok(Array.isArray(p.keywords) && p.keywords.length > 0, `预设 ${p.id} 词库为空`);
    assert.ok(!ids.has(p.id), `预设 id 重复：${p.id}`);
    ids.add(p.id);
  }
  // 第一个预设必须是「留空时走的默认那套」，界面靠这个判断"当前是哪个赛道"
  assert.deepEqual(KEYWORD_PRESETS[0].keywords, DEFAULT_KEYWORDS);
});

test('keywordsOfPreset：命中返回副本（改它不影响预设），未命中返回空', () => {
  const a = keywordsOfPreset('beauty');
  assert.ok(a.length > 0);
  a.push('污染');
  assert.ok(!keywordsOfPreset('beauty').includes('污染'), '返回的是引用不是副本');
  assert.deepEqual(keywordsOfPreset('不存在的赛道'), []);
});

// ── 节奏默认值（2026-12-10 二次：刷几条换词 / 号间休息 都做成了界面可调）──────
test('WARMUP_DEFAULTS.searchEvery 默认 [0,0]（纯推荐页刷，不搜词）', async () => {
  const { WARMUP_DEFAULTS } = await import('../../src/warmup.js');
  assert.deepEqual(WARMUP_DEFAULTS.searchEvery, [0, 0]);
});
test('WARMUP_DEFAULTS.accountGapSec 默认 [45,120]（两个号之间歇 45~120 秒）', async () => {
  const { WARMUP_DEFAULTS } = await import('../../src/warmup.js');
  assert.deepEqual(WARMUP_DEFAULTS.accountGapSec, [45, 120]);
});
test('WARMUP_DEFAULTS.watchSec / videosMax 没被这次改动带偏', async () => {
  const { WARMUP_DEFAULTS } = await import('../../src/warmup.js');
  assert.deepEqual(WARMUP_DEFAULTS.watchSec, [8, 25]);
  assert.equal(WARMUP_DEFAULTS.videosMax, 40);
});
