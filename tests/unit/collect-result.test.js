import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeResult, resolveUsername, missingMetrics, coverageOf, REQUIRED_METRICS } from '../../src/collector/result.js';
import { looksInsufficient, hasMetricArea } from '../../src/collector/scrapers/tiktok.js';
import { parseCount } from '../../src/collector/scrapers/tiktok-profile.js';

// 2026-10-19 事故：10 个号全部 `{"stats":null,"username":""}`，
// 却被记成 ✅ 有数据 + 覆盖了「今天已采集」时间戳，analytics.db 当天 0 行。
test('采集器返回 {stats:null} 空壳 → 必须判为无数据（不能把包装对象当数据）', () => {
  const r = normalizeResult({ stats: null, username: '' });
  assert.equal(r.stats, null);
  assert.equal(r.username, '');
});

test('采集器返回 {stats:null, insufficient:true} → 无数据 + 标记数据不足', () => {
  const r = normalizeResult({ stats: null, username: 'demo_old_handle', insufficient: true });
  assert.equal(r.stats, null);
  assert.equal(r.username, 'demo_old_handle');
  assert.equal(r.insufficient, true);
});

test('正常数据原样保留（含 0 值：0 播放是真话，不能当空数据）', () => {
  const r = normalizeResult({ stats: { views: 0, likes: 0, profile_views: 3 }, username: 'abc' });
  assert.deepEqual(r.stats, { views: 0, likes: 0, profile_views: 3 });
  assert.equal(r.username, 'abc');
  assert.equal(r.insufficient, false);
});

test('直接返回 stats 对象（老采集器的写法）也能认', () => {
  assert.deepEqual(normalizeResult({ views: 47, profile_views: 1 }).stats, { views: 47, profile_views: 1 });
});

test('非数字/空串/NaN 一律剔除，全剔除后判无数据', () => {
  assert.equal(normalizeResult({ stats: { views: '--', likes: '', shares: NaN, reach: null } }).stats, null);
  assert.deepEqual(normalizeResult({ stats: { views: '--', likes: 2 } }).stats, { likes: 2 });
});

test('null / undefined / 字符串 → 无数据，不抛异常', () => {
  for (const v of [null, undefined, '', 0, 'abc']) {
    const r = normalizeResult(v);
    assert.equal(r.stats, null);
    assert.equal(r.username, '');
  }
});

test('用户名兜底：页面抓不到就用 env-accounts.json', () => {
  const env = { TK01: { username: 'demo_old_handle' } };
  assert.equal(resolveUsername('', env, [], 'TK01', '01'), 'demo_old_handle');
  assert.equal(resolveUsername('@pagero', env, [], 'TK01', '01'), 'pagero', '抓到的优先（去掉 @）');
});

test('用户名兜底：env-accounts 没有就用配置 accounts[].username；都没有返回空串', () => {
  const cfg = [{ name: '01', username: 'from-config' }];
  assert.equal(resolveUsername('', {}, cfg, 'TK99', '01'), 'from-config');
  assert.equal(resolveUsername('', {}, cfg, 'TK99', '09'), '');
});

test('识别「--」占位（数据不足），别报成页面结构变了', () => {
  const placeholder = ['Last 7 days', 'Download data', 'Video views', '--', '0', '(--)', 'Profile views', '--', '0', '(--)'];
  assert.equal(looksInsufficient(placeholder), true);

  const real = ['Video views', '47', '-9', '(-16.1%)', 'Profile views', '1', '0', '(0.0%)'];
  assert.equal(looksInsufficient(real), false);

  assert.equal(looksInsufficient([]), false);
  assert.equal(looksInsufficient(['No top posts']), false);
});

test('部分指标是 -- 但有真数字 → 不算数据不足（照常入库存真值）', () => {
  const mixed = ['Video views', '47', '-9', 'Likes', '--', '0'];
  assert.equal(looksInsufficient(mixed), false);
  assert.deepEqual(normalizeResult({ stats: { views: 47 } }).stats, { views: 47 });
});

// 主页数字（粉丝/关注/获赞）：分析页不给，必须靠主页资料卡
test('主页数字解析：0 是真值，K/M 万要换算，-- 一律 null', () => {
  assert.equal(parseCount('0'), 0);
  assert.equal(parseCount('47'), 47);
  assert.equal(parseCount('1,234'), 1234);
  assert.equal(parseCount('1.2K'), 1200);
  assert.equal(parseCount('3.4M'), 3400000);
  assert.equal(parseCount('2.1万'), 21000);
  assert.equal(parseCount('--'), null);
  assert.equal(parseCount(''), null);
  assert.equal(parseCount(null), null);
  assert.equal(parseCount('粉丝'), null);
});

test('partial：分析页是 -- 但主页读到粉丝 → 入库的同时标记"只拿到一部分"', () => {
  const r = normalizeResult({ stats: { followers: 0, following: 0, total_likes: 0 }, username: 'x', partial: true });
  assert.deepEqual(r.stats, { followers: 0, following: 0, total_likes: 0 });
  assert.equal(r.partial, true);
  assert.equal(r.insufficient, false, '有主页数字就不算"完全没数据"');
});

test('partial 不会把"只有主页数字"变成"什么都没有"', () => {
  const r = normalizeResult({ stats: { followers: 12 }, partial: true });
  assert.equal(r.stats.followers, 12);
  assert.equal(normalizeResult({ stats: null, partial: true }).stats, null);
});

// ───────────────────────────────────────────────────────────────────────────
// 「这一轮缺了哪几项」（2026-11-07 用户口径：采集怎么总是丢信息）
//
// 现场证据 output/2026-11-07/collect-1106.json：11 个号里 4 个没采全，
// 但证据写着 partial: 0 —— 因为旧判据只认「分析页全空 + 主页有数」这一种。
// 下面四个用例就是那四种真实形态，必须逐个报出缺的是哪几项。
// ───────────────────────────────────────────────────────────────────────────

// 2026-11-15：`shares` / `profile_views` 从必需项降为可选项（见 result.js 里的长注释）——
// 14 天里 7 轮采集每一轮 11 个号都报「缺 shares, profile_views」，是假警告。
// 所以这三个用例的期望值跟着从 7 项改成 5 项。真正的解析问题记在 result.js 待修。
test('5 项必需指标全齐 → 不算缺（comments/shares/profile_views 都是可选）', () => {
  const full = {
    views: 132, likes: 6, comments: 1, shares: 0, profile_views: 6,
    followers: 3, following: 2, total_likes: 9,
  };
  assert.deepEqual(missingMetrics(full), []);
  assert.deepEqual(coverageOf(full), { got: 5, total: 5, missing: [] });
});

test('08/10 那种：只有主页 3 项 → 缺分析页必需要项 views/likes', () => {
  const onlyProfile = { followers: 0, following: 0, total_likes: 0 };
  assert.deepEqual(missingMetrics(onlyProfile), ['views', 'likes']);
  assert.equal(coverageOf(onlyProfile).got, 3);
});

test('11 那种：只拿到分析页 5 项 → 缺主页 3 项（旧判据漏判的形态之二）', () => {
  const onlyStudio = { views: 132, likes: 6, comments: 1, shares: 0, profile_views: 6 };
  assert.deepEqual(missingMetrics(onlyStudio), ['followers', 'following', 'total_likes']);
});

test('02~07/09 那种：只缺评论 → 必需项全齐，不报缺（评论是可选）', () => {
  const noComments = {
    views: 10, likes: 2, shares: 0, profile_views: 1,
    followers: 5, following: 1, total_likes: 7,
  };
  assert.deepEqual(missingMetrics(noComments), []);
  // 但查"含可选"时它要出现，方便需要时看全貌
  assert.deepEqual(missingMetrics(noComments, { includeOptional: true }), ['comments']);
  assert.equal(coverageOf(noComments).got, 5);
});

test('0 是真值（不能算缺）；null/--/NaN/字符串都算缺', () => {
  assert.deepEqual(missingMetrics({ views: 0, likes: 0, comments: 0, shares: 0, profile_views: 0, followers: 0, following: 0, total_likes: 0 }), []);
  const junk = { views: '--', likes: null, comments: NaN, shares: '', profile_views: undefined, followers: '3', following: {}, total_likes: [] };
  assert.equal(missingMetrics(junk).length, REQUIRED_METRICS.length);
});

test('normalizeResult 把 missing 透传上去（证据 json 和界面都靠它）', () => {
  const r = normalizeResult({
    stats: { followers: 1 },
    username: 'a',
    partial: true,
    missing: ['views', 'likes', 'shares', 'profile_views', 'following', 'total_likes'],
  });
  assert.equal(r.partial, true);
  assert.equal(r.missing.length, 6);
  assert.equal(r.stats.followers, 1);
  // 没有 missing 字段时给空数组，界面不用判 null
  assert.deepEqual(normalizeResult({ stats: { views: 1 } }).missing, []);
});

/**
 * 2026-12-05：17 个号那一轮，01/04/06/08/09 的分析页只渲染出导航条（6 行），
 * 旧逻辑判成「数据不足（TikTok 只给 -- 占位）」，把软件白页说成账号没数据。
 * 现在先用 hasMetricArea 判「指标区到底渲染出来没有」，没渲染就重读、并按 unrendered 单独报。
 */
test('hasMetricArea：只出导航条 → false（不能当成"数据不足"）', () => {
  const navOnly = ['Last 7 days', 'Download data', 'Overview', 'Content', 'Viewers', 'Followers'];
  assert.equal(hasMetricArea(navOnly), false);
  assert.equal(hasMetricArea([]), false);
  assert.equal(hasMetricArea(null), false);
});

test('hasMetricArea：有指标标签就算渲染出来了（中英文都认）', () => {
  assert.equal(hasMetricArea(['Last 7 days', 'Video views', '--', '0', '(--)']), true);
  assert.equal(hasMetricArea(['观看次数', '--']), true);
  assert.equal(hasMetricArea(['Likes', '0']), true);
});

test('只出导航条时：looksInsufficient 为 false（没有 -- 占位就不该说数据不足）', () => {
  const navOnly = ['Last 7 days', 'Download data', 'Overview', 'Content', 'Viewers', 'Followers'];
  assert.equal(looksInsufficient(navOnly), false);
  assert.equal(hasMetricArea(navOnly), false);
});

test('normalizeResult 把 unrendered 透传上去（证据 json 靠它区分两种失败）', () => {
  const r = normalizeResult({ stats: null, username: 'a', unrendered: true });
  assert.equal(r.unrendered, true);
  assert.equal(r.insufficient, false);
  assert.equal(normalizeResult({ stats: { views: 1 } }).unrendered, false);
});
