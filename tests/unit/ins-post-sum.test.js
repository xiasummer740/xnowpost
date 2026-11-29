/**
 * Ins 帖子互动数累加（2026-11-29）
 *
 * 真实缺陷：`src/collector/scrapers/instagram.js` 原来自己算
 *   `Number(String(p.likes).replace(/[,KMB]/gi,''))`
 * —— 把 `'2.3K'` 算成 2.3、`'1.2M'` 算成 1.2。
 * 页面上的互动数是缩写串（Ins 只在 ≥1 万时给 K/M），所以近 3 条帖子
 * 明明上万赞，入库却是个位数，日报上的「互动数」直接失真。
 *
 * 这些用例守的就是「按后缀换算，不许删后缀」。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { sumPostCounts } from '../../src/collector/scrapers/common.js';

test('2.3K 要算 2300，不是 2.3', () => {
  const r = sumPostCounts([{ likes: '2.3K' }], 'likes');
  assert.equal(r.sum, 2300);
  assert.equal(r.any, true);
});

test('1.2M 要算 1200000', () => {
  assert.equal(sumPostCounts([{ likes: '1.2M' }], 'likes').sum, 1200000);
});

test('千分位写法 1,234 照常解析', () => {
  assert.equal(sumPostCounts([{ likes: '1,234' }], 'likes').sum, 1234);
});

test('三条混着缩写与纯数字：逐条换算后相加', () => {
  const posts = [{ likes: '2.3K' }, { likes: '1,234' }, { likes: '12' }];
  assert.equal(sumPostCounts(posts, 'likes').sum, 2300 + 1234 + 12);
});

test('0 赞是真实值：算 0，且 any=true（不能当"没读到"）', () => {
  const r = sumPostCounts([{ likes: 0 }], 'likes');
  assert.equal(r.sum, 0);
  assert.equal(r.any, true);
  const r2 = sumPostCounts([{ likes: '0' }], 'likes');
  assert.equal(r2.sum, 0);
  assert.equal(r2.any, true);
});

test('null / undefined 一律跳过，且不算 any', () => {
  const r = sumPostCounts([{ likes: null }, { likes: undefined }, {}], 'likes');
  assert.equal(r.sum, 0);
  assert.equal(r.any, false);
});

test('部分有值：any=true，只加有值的那些', () => {
  const r = sumPostCounts([{ likes: null }, { likes: '1K' }], 'likes');
  assert.equal(r.sum, 1000);
  assert.equal(r.any, true);
});

test('解析不出来的串不计入，但 any 仍为 true（确实读到了内容）', () => {
  const r = sumPostCounts([{ likes: '点赞' }], 'likes');
  assert.equal(r.sum, 0);
  assert.equal(r.any, true);
});

test('非数组不炸', () => {
  assert.deepEqual(sumPostCounts(null, 'likes'), { sum: 0, any: false });
  assert.deepEqual(sumPostCounts(undefined, 'comments'), { sum: 0, any: false });
});

test('comments 与 likes 互不串味', () => {
  const posts = [{ likes: '1K', comments: '5' }, { likes: '2K', comments: '7' }];
  assert.equal(sumPostCounts(posts, 'likes').sum, 3000);
  assert.equal(sumPostCounts(posts, 'comments').sum, 12);
});
