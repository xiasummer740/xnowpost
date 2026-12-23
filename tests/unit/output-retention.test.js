import test from 'node:test';
import assert from 'node:assert/strict';
import { cutoffDate, pickOldDateDirs, isCleanable, pickDeletableDeliverables, DELIVERABLE_KEEP_DAYS, pickByPublishState, PUBLISHED_GRACE_DAYS, UNCONFIRMED_KEEP_DAYS, NEVER_PUBLISHED_KEEP_DAYS, isSessionKeeper } from '../../src/output-retention.js';

test('15 天前的分界线算得对（今天 10-19 → 10-04 之前的才清）', () => {
  assert.equal(cutoffDate({ today: '2026-10-19', days: 15 }), '2026-10-04');
  assert.equal(cutoffDate({ today: '2026-03-01', days: 15 }), '2026-02-14', '跨月要对');
  assert.equal(cutoffDate({ today: '', days: 15 }), '');
  assert.equal(cutoffDate({ today: '2026-10-19', days: 0 }), '', '0 天 = 不清理');
  assert.equal(cutoffDate({ today: '2026-10-19', days: -3 }), '');
});

test('只挑日期目录，且严格早于分界线（边界当天保留）', () => {
  const out = pickOldDateDirs(
    ['2026-06-18', '2026-10-03', '2026-10-04', '2026-10-19', 'login-shots', 'collect-1048.json'],
    { today: '2026-10-19', days: 15 }
  );
  assert.deepEqual(out, ['2026-06-18', '2026-10-03']);
});

test('中间件和调试产物要清，交付物一个都不许动', () => {
  // 该清
  assert.equal(isCleanable('expanded_debug.html'), true);
  assert.equal(isCleanable('am_0830/expanded_debug.html'), true);
  assert.equal(isCleanable('am_0830\\expanded_debug.html'), true, '反斜杠路径也要认');
  assert.equal(isCleanable('_video/voice_zh.mp3'), true);
  assert.equal(isCleanable('am_0830/_video/scene_01.mp4'), true);

  // 绝不许动
  for (const keep of [
    'video.mp4', '封面.png', '文案.txt', '描述.txt', '.published', 'cost.json',
    'browser-trace.json', 'publish.log', 'page-events.log',
    'eye-004612-01-overlay-confirm.png', 'dialog-cleanup-2026-10-19T00-46-51-028Z.png',
    'scene_01.png', 'p1_01.png',
  ]) {
    assert.equal(isCleanable(keep), false, `${keep} 是交付物/证据，不能删`);
  }
});

test('脏输入不炸', () => {
  assert.deepEqual(pickOldDateDirs(null, { today: '2026-10-19' }), []);
  assert.deepEqual(pickOldDateDirs(['2026-06-18'], { today: 'x' }), []);
  assert.equal(isCleanable(''), false);
  assert.equal(isCleanable(undefined), false);
  assert.equal(isCleanable('expanded_debug.html.bak'), false);
});

/**
 * 交付物长期保留（2026-11-15 审计 P1-7）：output 30 天 4.71 GB，视频/封面永不删。
 * 规则钉死：只删「早于 45 天 + 至少发过一个平台」的 video.mp4 / 封面.png；
 * 没发过的一律不动（可能还要发），文案/标记/证据也一律不动。
 */
test('pickDeletableDeliverables：45 天前 + 已发布 → 只删 video.mp4/封面.png', () => {
  const out = pickDeletableDeliverables(
    [
      { date: '2026-06-01', hasPublished: true, files: ['video.mp4', '封面.png', '文案.txt', '.published'] },
      { date: '2026-06-02', hasPublished: false, files: ['video.mp4', '封面.png'] },
      { date: '2026-10-01', hasPublished: true, files: ['video.mp4'] },
    ],
    { today: '2026-10-19' },
  );
  assert.deepEqual(out, [{ date: '2026-06-01', files: ['video.mp4', '封面.png'] }]);
});

test('pickDeletableDeliverables：天数可调；days<=0 不清理', () => {
  const sessions = [{ date: '2026-10-10', hasPublished: true, files: ['video.mp4'] }];
  assert.deepEqual(pickDeletableDeliverables(sessions, { today: '2026-10-19', days: 5 }), [{ date: '2026-10-10', files: ['video.mp4'] }]);
  assert.deepEqual(pickDeletableDeliverables(sessions, { today: '2026-10-19', days: 0 }), []);
  assert.equal(DELIVERABLE_KEEP_DAYS, 45);
});

/* ─────────────────────────────────────────────────────────────
 * 2026-11-29 老板口径：「发布完了，直接清除」
 * 按发布状态分三档：确认发布留 3 天 / 点了没确认留 45 天 / 从没发过留 60 天
 * ───────────────────────────────────────────────────────────── */

test('pickByPublishState：确认发成功的会话除凭证外全部清掉', () => {
  const allFiles = [
    'video.mp4', '封面.png', 'expanded_debug.html', 'browser-trace.json', 'page-events.log',
    'publish.log', 'scene_01.png', 'eye-041259-01-before-post.png', '_video',
    '.published', '文案.txt', '描述.txt', 'cost.json',   // ↓ 这 4 个必须留
  ];
  const out = pickByPublishState(
    [
      { date: '2026-11-20', dir: 'd1', publishState: 'confirmed', files: allFiles },
      { date: '2026-11-27', dir: 'd2', publishState: 'confirmed', files: allFiles },  // 2 天前：保留
      { date: '2026-11-26', dir: 'd3', publishState: 'confirmed', files: allFiles },  // 3 天前：边界保留
      { date: '2026-11-25', dir: 'd4', publishState: 'confirmed', files: allFiles },  // 4 天前：清
    ],
    { today: '2026-11-29', graceDays: 3 },   // 显式传 3 天：验证宽限期的边界判定（默认已改成 0）
  );
  assert.deepEqual(out.map((x) => x.dir), ['d1', 'd4']);
  assert.deepEqual(
    out[0].files.slice().sort(),
    ['_video', 'browser-trace.json', 'expanded_debug.html', 'eye-041259-01-before-post.png',
      'page-events.log', 'publish.log', 'scene_01.png', 'video.mp4', '封面.png'].sort(),
    '白名单外的全删',
  );
  for (const keep of ['.published', '文案.txt', '描述.txt', 'cost.json']) {
    assert.ok(!out[0].files.includes(keep), `${keep} 是凭证，绝不许删`);
  }
  assert.equal(out[0].reason, 'confirmed');
});

test('isSessionKeeper：平台标记、文案、描述、成本都算凭证', () => {
  for (const k of ['.published', '.published-instagram.json', '.published-youtube', '文案.txt', '描述.txt', 'cost.json']) {
    assert.equal(isSessionKeeper(k), true, k);
  }
  for (const no of ['video.mp4', '封面.png', 'publish.log', 'eye-01.png', '_video', '']) {
    assert.equal(isSessionKeeper(no), false, no);
  }
});

test('pickByPublishState：点了发布但没确认的留 45 天（可能没真发出去）', () => {
  const sessions = [
    { date: '2026-11-25', dir: 'recent', publishState: 'unconfirmed', files: ['video.mp4'] },
    { date: '2026-10-01', dir: 'old', publishState: 'unconfirmed', files: ['video.mp4'] },
  ];
  const out = pickByPublishState(sessions, { today: '2026-11-29' });
  assert.deepEqual(out.map((x) => x.dir), ['old'], '30 天前还不删，要等 45 天');
  assert.equal(out[0].reason, 'unconfirmed');
});

test('pickByPublishState：从没发布过的留 60 天（可能还要发）', () => {
  const sessions = [
    { date: '2026-11-25', dir: 'wip', publishState: 'never', files: ['video.mp4', '封面.png'] },
    { date: '2026-09-01', dir: 'stale', publishState: 'never', files: ['video.mp4'] },
  ];
  const out = pickByPublishState(sessions, { today: '2026-11-29' });
  assert.deepEqual(out.map((x) => x.dir), ['stale']);
  assert.equal(out[0].reason, 'never');
});

test('pickByPublishState：三档互不串味（同一天的话各按各的期限走）', () => {
  // 40 天前：confirmed 早该删；unconfirmed 还差 5 天；never 还差 20 天
  const day40 = [
    { date: '2026-10-20', dir: 'pub', publishState: 'confirmed', files: ['video.mp4'] },
    { date: '2026-10-20', dir: 'unc', publishState: 'unconfirmed', files: ['video.mp4'] },
    { date: '2026-10-20', dir: 'nev', publishState: 'never', files: ['video.mp4'] },
  ];
  assert.deepEqual(pickByPublishState(day40, { today: '2026-11-29' }).map((x) => x.dir), ['pub']);

  // 120 天前：三档全到期
  const day120 = day40.map((s) => ({ ...s, date: '2026-08-01' }));
  assert.deepEqual(
    pickByPublishState(day120, { today: '2026-11-29' }).map((x) => `${x.dir}:${x.reason}`).sort(),
    ['nev:never', 'pub:confirmed', 'unc:unconfirmed'],
  );
});

test('pickByPublishState：默认当天就清（老板 2026-12-06 改口径）', () => {
  const sessions = [{ date: '2026-11-29', dir: 'today', publishState: 'confirmed', files: ['video.mp4'] }];
  // 默认 PUBLISHED_GRACE_DAYS = 0 → 当天确认发布的当天就删
  assert.deepEqual(pickByPublishState(sessions, { today: '2026-11-29' }).map((x) => x.dir), ['today']);
  // 显式传 3 天 → 今天的不删（老口径仍可用）
  assert.deepEqual(pickByPublishState(sessions, { today: '2026-11-29', graceDays: 3 }), [], '传 3 天：今天的不删');
});

test('pickByPublishState：脏数据不炸、不误删', () => {
  assert.deepEqual(pickByPublishState(null, { today: '2026-11-29' }), []);
  assert.deepEqual(pickByPublishState([], { today: '2026-11-29' }), []);
  // 没有 today：一律不删（宁可不删）
  assert.deepEqual(pickByPublishState([{ date: '2020-01-01', publishState: 'confirmed', files: ['video.mp4'] }], { today: '' }), []);
  // 日期不是日期目录：跳过
  assert.deepEqual(pickByPublishState([{ date: 'login-shots', publishState: 'confirmed', files: ['video.mp4'] }], { today: '2026-11-29' }), []);
  // publishState 缺失 → 按"从没发过"（最保守）
  const out = pickByPublishState([{ date: '2026-09-01', dir: 'x', files: ['video.mp4'] }], { today: '2026-11-29' });
  assert.equal(out[0].reason, 'never');
  // files 里没有交付物：不产生条目
  assert.deepEqual(pickByPublishState([{ date: '2020-01-01', publishState: 'confirmed', files: ['文案.txt'] }], { today: '2026-11-29' }), []);
});

test('pickByPublishState：默认值就是老板定的当天清，别被人悄悄改大', () => {
  // 2026-12-06 老板改口径：「所有生成过的视频发布完都自动清除」→ 3 天改 0（当天清）
  assert.equal(PUBLISHED_GRACE_DAYS, 0);
  assert.equal(UNCONFIRMED_KEEP_DAYS, 45);
  assert.equal(NEVER_PUBLISHED_KEEP_DAYS, 60);
});