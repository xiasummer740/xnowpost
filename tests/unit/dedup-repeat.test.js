// 标题去重 + 重试换策略的守卫（2026-11-21 事故定案）
//
// 事故：11-21 12:13 那轮标题重试 4 次全被判重复，第 5 次 `attempt < MAX-1` 不成立
// 就硬放行，发出去的标题「同样是100粉，为什么别人能接品牌合作？」和 11-20 那条
// similarity 1.000 —— 平台侧等于重复上传。
// 根因两条：① 重试只"换策略"但不排除已撞过的策略，抽回同一族就一路吐近义句；
//          ② 重试耗尽后无条件放行，重复内容照样推上平台。
// 这两条现在分别由 pickStrategy(exclude) 和 text.js 的 throw 守住。

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { similarity, findDuplicate } from '../../src/engine/dedup.js';
import { pickStrategy, STRATEGIES_FOR_TEST as STRATEGIES } from '../../src/engine/strategy.js';

const OVERSEAS = Object.keys(STRATEGIES).filter((k) => STRATEGIES[k].market === 'overseas');
const DOMESTIC = Object.keys(STRATEGIES).filter((k) => STRATEGIES[k].market === 'domestic');

test('similarity：一字不差必须是 1.0', () => {
  const t = '同样是100粉，为什么别人能接品牌合作？';
  assert.equal(similarity(t, t), 1);
});

test('similarity：只差一个虚词也在阈值之上（这类改动算重复，不算换说法）', () => {
  // 11-21 真实出现过的一对：「你还死磕内容？」/「你还在死磕内容？」
  const s = similarity('同行都在悄悄铺量，你还死磕内容？', '同行都在悄悄铺量，你还在死磕内容？');
  assert.ok(s > 0.45, `只差一个「在」被算成 ${s.toFixed(3)}，会被当成新内容放出去`);
});

test('findDuplicate：空标题不比历史，不制造"重复"', () => {
  const r = findDuplicate('');
  assert.equal(r.dup, false);
  assert.equal(r.sim, 0);
});

test('findDuplicate：返回值必须带上"撞到的那条原文"，重试才有东西回灌给模型', () => {
  const r = findDuplicate('');
  assert.deepEqual(Object.keys(r).sort(), ['dup', 'sim', 'title']);
});

test('pickStrategy：排除的策略一次都不许抽到', () => {
  const banned = OVERSEAS[0];
  for (let i = 0; i < 2000; i++) {
    const s = pickStrategy('overseas', [banned]);
    assert.notEqual(s.key, banned, `排除 ${banned} 之后仍抽到了它`);
  }
});

test('pickStrategy：按市场抽签时，排除列表不许把市场隔离搞坏', () => {
  // domestic 只有 ad_delivery 一条：把它排除了要回退成本市场全池，
  // 绝不能"因为没有候选就跨市场抽一个 overseas 的回来"。
  for (let i = 0; i < 500; i++) {
    const s = pickStrategy('domestic', DOMESTIC);
    assert.ok(DOMESTIC.includes(s.key), `domestic 里抽到了 ${s.key}`);
  }
});

test('pickStrategy：排除整池也不许返回 undefined（重试次数比策略多时会这样）', () => {
  const s = pickStrategy('overseas', OVERSEAS);
  assert.ok(s && s.key, '排除整池后必须回退到本市场全池');
  assert.ok(OVERSEAS.includes(s.key));
});

test('pickStrategy：不传市场 = 全池，仍返回合法策略', () => {
  const s = pickStrategy();
  assert.ok(STRATEGIES[s.key], `返回了不存在的策略 ${s.key}`);
  assert.ok(s.label && s.market);
});

test('pickStrategy：exclude 传 null / undefined / 空集都能正常抽', () => {
  for (const ex of [null, undefined, [], new Set()]) {
    const s = pickStrategy('overseas', ex);
    assert.ok(OVERSEAS.includes(s.key));
  }
});
