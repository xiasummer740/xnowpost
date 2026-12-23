/**
 * 发布候选扫描的唯一实现 —— 单测。
 *
 * 这些用例对应的都是**真出事过**的场景（2026-10-19 审查）：
 *   - 积压 57 个未发布会话，其中 14 个带 FAILED、最老 2026-06-18；
 *   - 「发布全部」不确认就能真发；
 *   - 调度器路径把"未确认"当成功。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  DEFAULT_MAX_PER_RUN,
  sessionTime,
  classifySession,
  scanUnpublished,
  summarizeSkips,
  isDateDirName,
  envBlockedToday,
} from '../../src/output-scan.js';

/** 造一个假 output 目录树 */
function makeTree(spec) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'xnow-scan-'));
  for (const [rel, files] of Object.entries(spec)) {
    const dir = path.join(root, rel);
    fs.mkdirSync(dir, { recursive: true });
    for (const [name, body] of Object.entries(files || {})) {
      fs.writeFileSync(path.join(dir, name), body === null ? '' : String(body));
    }
  }
  return root;
}

test('sessionTime 认 am_0830 / pm_1430-2，认不出给空串（不是 undefined:undefined）', () => {
  assert.equal(sessionTime('am_0830'), '08:30');
  assert.equal(sessionTime('pm_2014'), '20:14');
  assert.equal(sessionTime('pm_1430-2'), '14:30');
  assert.equal(sessionTime('job_9999'), '');
  assert.equal(sessionTime('随便一个名字'), '');
  assert.equal(sessionTime(''), '');
});

test('isDateDirName 只认 YYYY-MM-DD', () => {
  assert.equal(isDateDirName('2026-10-19'), true);
  assert.equal(isDateDirName('2026-10-19-backup'), false);
  assert.equal(isDateDirName('am_0830'), false);
});

test('classifySession：正常会话可发', () => {
  const v = classifySession({ files: ['video.mp4', '封面.png', '文案.txt'] });
  assert.equal(v.action, 'publish');
  assert.equal(v.reason, 'ok');
});

test('classifySession：已发布的跳过（含未确认也不许重传）', () => {
  const base = { files: ['video.mp4', '文案.txt'] };
  assert.equal(classifySession({ ...base, published: { confirmed: true } }).action, 'skip');
  const unconfirmed = classifySession({ ...base, published: { confirmed: false } });
  assert.equal(unconfirmed.action, 'skip');
  assert.equal(unconfirmed.reason, 'unconfirmed');
  // 老标记没有 confirmed 字段 → 按已发布处理
  assert.equal(classifySession({ ...base, published: {} }).reason, 'published');
  // 坏标记也按已发布处理（保守）
  assert.equal(classifySession({ ...base, published: { __broken: true } }).reason, 'published');
});

test('classifySession：文案连续 3 次填不准的会话不许再当待发布（2026-12-17 复审 P2）', () => {
  const base = { files: ['video.mp4', '文案.txt'] };
  const today = '2026-12-17';
  assert.equal(classifySession({ ...base, captionFail: { day: today, count: 1 }, today }).action, 'publish', '只失败 1 次还能再试');
  const hit = classifySession({ ...base, captionFail: { day: today, count: 3 }, today });
  assert.equal(hit.action, 'skip');
  assert.equal(hit.reason, 'caption-fail');
  assert.match(hit.detail, /已停发待人工/);
  assert.equal(classifySession({ ...base, captionFail: { day: '2026-12-16', count: 3 }, today }).action, 'publish', '昨天的计数不拦今天');
  // 已发布的优先级更高：发过了就别再提什么停发
  assert.equal(classifySession({ ...base, published: {}, captionFail: { day: today, count: 3 }, today }).reason, 'published');
});

test('classifySession：FAILED（自动发布失败）+ 计数满 3 → 判停发，不许退化成「可重试」（复审 P1）', () => {
  const base = { files: ['video.mp4', '文案.txt'], captionFail: { day: '2026-12-17', count: 3 }, today: '2026-12-17' };
  // 引擎自动发布失败会写 FAILED{stage:'自动发布'}
  const r = classifySession({ ...base, failed: { stage: '自动发布' } });
  assert.equal(r.action, 'skip');
  assert.equal(r.reason, 'caption-fail');
  // 但「点过 Post 没确认」优先级最高：已经发出去了，绝不许再提停发/重发
  assert.equal(classifySession({ ...base, failed: { stage: '自动发布', published: true } }).reason, 'failed-published');
  // 计数没满时，FAILED 还是按老逻辑重试
  assert.equal(classifySession({ ...base, captionFail: { day: '2026-12-17', count: 2 }, failed: { stage: '自动发布' } }).reason, 'retry-publish');
});

test('scanUnpublished：计数满 3 的会话进 skipped、0 进 pending（界面不许显示待发布）', () => {
  const root = makeTree({
    '2026-12-17/pm_2000': {
      '文案.txt': '第一行标题\n正文',
      'a.mp4': 'x',
      '.caption-fail.json': JSON.stringify({ day: '2026-12-17', count: 3, reason: '文案填入不准确（254/268 字）' }),
    },
  });
  const r = scanUnpublished({ outputDir: root, today: '2026-12-17' });
  assert.equal(r.items.length, 0);
  assert.equal(r.pending.length, 0);
  assert.equal(r.skipped.length, 1);
  assert.equal(r.skipped[0].reason, 'caption-fail');
  assert.match(summarizeSkips(r.skipped), /已停发待人工/);
});

test('classifySession：合成失败的 mp4 不可信，发布失败的可重试', () => {
  const base = { files: ['video.mp4', '文案.txt'] };
  assert.equal(classifySession({ ...base, failed: { stage: '视频合成' } }).reason, 'failed-synthesize');
  assert.equal(classifySession({ ...base, failed: { stage: '合成' } }).reason, 'failed-synthesize');
  const retry = classifySession({ ...base, failed: { stage: '自动发布', reason: '掉登录' } });
  assert.equal(retry.action, 'retry');
  assert.equal(retry.reason, 'retry-publish');
  // 失败标记说"发出去了" → 绝不重发
  assert.equal(classifySession({ ...base, failed: { published: true } }).reason, 'failed-published');
  // FAILED 文件坏了 → 保守跳过
  assert.equal(classifySession({ ...base, failed: { __broken: true } }).reason, 'failed-broken');
});

test('classifySession：缺文案/缺内容都跳过', () => {
  assert.equal(classifySession({ files: ['video.mp4'] }).reason, 'no-txt');
  assert.equal(classifySession({ files: ['文案.txt'] }).reason, 'no-content');
  // 只有封面.png 不算图片帖
  assert.equal(classifySession({ files: ['文案.txt', '封面.png'] }).reason, 'no-content');
});

test('默认只发当天：两个月前的老会话不进候选（本次审查的核心风险）', () => {
  const root = makeTree({
    '2026-10-19/am_0830': { 'video.mp4': 'v', '文案.txt': '今天的内容' },
    '2026-06-18/am_0927': { 'video.mp4': 'v', '文案.txt': '两个月前的内容' },
    '2026-10-18/pm_2014': { 'video.mp4': 'v', '文案.txt': '昨天的内容' },
  });
  const today = scanUnpublished({ outputDir: root, today: '2026-10-19' });
  assert.equal(today.items.length, 1);
  assert.equal(today.items[0].date, '2026-10-19');
  assert.equal(today.items[0].title, '今天的内容');
  assert.equal(today.skipped.filter((s) => s.reason === 'old-date').length, 2);
  // 但界面的"待发布"列表要能看到它们（并标 old）
  assert.equal(today.pending.length, 3);
  assert.ok(today.pending.filter((p) => p.old).length === 2);

  // 显式 includeOld 才会把它们放进来（CLI 的 --any-date）
  const all = scanUnpublished({ outputDir: root, today: '2026-10-19', onlyToday: false });
  assert.equal(all.items.length, 3);
  fs.rmSync(root, { recursive: true, force: true });
});

test('待发布列表标出 FAILED 与可重试性', () => {
  const root = makeTree({
    '2026-10-19/am_0835': { 'video.mp4': 'v', '文案.txt': 'A', FAILED: JSON.stringify({ stage: '自动发布' }) },
    '2026-10-19/am_0840': { 'video.mp4': 'v', '文案.txt': 'B', FAILED: JSON.stringify({ stage: '视频合成' }) },
  });
  const r = scanUnpublished({ outputDir: root, today: '2026-10-19' });
  const byTitle = Object.fromEntries(r.pending.map((p) => [p.title, p]));
  assert.equal(byTitle.A.failed, true);
  assert.equal(byTitle.A.retryable, true);
  assert.equal(byTitle.B.failed, true);
  assert.equal(byTitle.B.retryable, false);
  // 只有"发布阶段失败"的进候选
  assert.deepEqual(r.items.map((i) => i.title), ['A']);
  fs.rmSync(root, { recursive: true, force: true });
});

test('maxCount 截断并写进跳过原因（默认 3 条）', () => {
  const spec = {};
  for (let i = 0; i < 5; i++) {
    spec[`2026-10-19/am_08${30 + i * 5}`] = { 'video.mp4': 'v', '文案.txt': `内容${i}` };
  }
  const root = makeTree(spec);
  const r = scanUnpublished({ outputDir: root, today: '2026-10-19', maxCount: DEFAULT_MAX_PER_RUN });
  assert.equal(r.items.length, 3);
  assert.equal(r.skipped.filter((s) => s.reason === 'over-limit').length, 2);
  // 不限（0）= 全给
  const all = scanUnpublished({ outputDir: root, today: '2026-10-19', maxCount: 0 });
  assert.equal(all.items.length, 5);
  fs.rmSync(root, { recursive: true, force: true });
});

test('按日期/会话新→旧排序（先发最新的）', () => {
  const root = makeTree({
    '2026-10-19/am_0830': { 'video.mp4': 'v', '文案.txt': '早' },
    '2026-10-19/pm_2014': { 'video.mp4': 'v', '文案.txt': '晚' },
  });
  const r = scanUnpublished({ outputDir: root, today: '2026-10-19', onlyToday: false });
  assert.deepEqual(r.items.map((i) => i.title), ['晚', '早']);
  fs.rmSync(root, { recursive: true, force: true });
});

test('坏标记不抛异常、目录不存在返回空', () => {
  const root = makeTree({
    '2026-10-19/am_0830': { 'video.mp4': 'v', '文案.txt': 'A', '.published': '{坏 json' },
  });
  const r = scanUnpublished({ outputDir: root, today: '2026-10-19' });
  assert.equal(r.items.length, 0);
  assert.equal(r.skipped[0].reason, 'published');
  assert.deepEqual(scanUnpublished({ outputDir: path.join(root, '不存在'), today: '2026-10-19' }).items, []);
  fs.rmSync(root, { recursive: true, force: true });
});

test('summarizeSkips 聚合成一句话', () => {
  const s = summarizeSkips([
    { reason: 'published' },
    { reason: 'published' },
    { reason: 'old-date' },
  ]);
  assert.ok(s.includes('已发布 2'));
  assert.ok(s.includes('旧日期会话 1'));
  assert.equal(summarizeSkips([]), '');
});

// ─────────────────────────────────────────────────────────────────────────────
// 2026-11-21：被拒时视频可能已发出，必须判 skip（防一条变四条）
// ─────────────────────────────────────────────────────────────────────────────
test('FAILED 带 published:true（被拒但点过 Post）→ skip，不重发', () => {
  const r = classifySession({
    files: ['video.mp4', '文案.txt', '.published-partial'],
    published: null,
    failed: { stage: '发布被拒', reason: 'TikTok 拒绝发布：Upload failed', published: true, note: 'post-clicked-unconfirmed' },
  });
  assert.equal(r.action, 'skip');
  assert.equal(r.reason, 'failed-published');
});

test('FAILED(published:false) 且是发布阶段失败 → retry（代理不通这种真没发出的要重发）', () => {
  const r = classifySession({
    files: ['video.mp4', '文案.txt'],
    published: null,
    failed: { stage: '自动发布', reason: '无法打开指纹浏览器环境 TK03: ProxyUnreachable', published: false },
  });
  assert.equal(r.action, 'retry');
  assert.equal(r.reason, 'retry-publish');
});

test('.published(note=post-clicked-unconfirmed) 优先于 FAILED → skip unconfirmed', () => {
  // 真机 pm_1226 / pm_1253 的形态：FAILED 写着"未发出"，但账本记了 4 次点击、内容页有作品。
  // .published 一旦存在就沿这条路走，不看 FAILED。
  const r = classifySession({
    files: ['video.mp4', '文案.txt'],
    published: { confirmed: false, note: 'post-clicked-unconfirmed', unconfirmedReason: 'TikTok 报拒绝' },
    failed: { stage: '发布被拒', published: true },
  });
  assert.equal(r.action, 'skip');
  assert.equal(r.reason, 'unconfirmed');
});

// ─────────────────────────────────────────────────────────────────────────────
// 2026-12-21 #26：同一个号只要有一条「点过 Post 未确认」，整号当天暂停
// 复审 review-26 P0：原判据只看该会话自己的 `.published.env`，而未发布的会话没有标记，
// 规则对目标场景恒为假 —— 下面第 1 条用例就是照那个漏洞写的。
// ─────────────────────────────────────────────────────────────────────────────

test('#26：同号有「点过 Post 未确认」→ 该号下一条也不许发（复审 P0）', () => {
  const today = '2026-12-21';
  const root = makeTree({
    [`${today}/am_1000`]: {
      'video.mp4': 'v',
      '文案.txt': 'A',
      '.published': JSON.stringify({ publishedAt: `${today}T02:00:00.000Z`, note: 'post-clicked-unconfirmed', env: 'TK54', confirmed: false }),
    },
    [`${today}/am_1100`]: { 'video.mp4': 'v', '文案.txt': 'B' },
  });
  // 不传 env：老行为，B 照旧进候选（不能因为加了规则就把没人传 env 的调用方全改了）
  assert.deepEqual(scanUnpublished({ outputDir: root, today }).items.map((i) => i.title), ['B']);
  // 传 env=TK54：整号暂停，B 也不许发
  const r = scanUnpublished({ outputDir: root, today, env: 'TK54' });
  assert.equal(r.items.length, 0);
  assert.ok(r.skipped.some((s) => s.reason === 'env-unconfirmed'));
  assert.match(summarizeSkips(r.skipped), /该号已暂停/);
  // 别的号不受影响
  assert.deepEqual(scanUnpublished({ outputDir: root, today, env: 'TK55' }).items.map((i) => i.title), ['B']);
  // env 大小写/空白不敏感
  assert.equal(scanUnpublished({ outputDir: root, today, env: ' tk54 ' }).items.length, 0);
  fs.rmSync(root, { recursive: true, force: true });
});

test('#26：昨天以前的「未确认」不拦今天（跨天自愈）', () => {
  const root = makeTree({
    '2026-12-20/am_1000': {
      'video.mp4': 'v',
      '文案.txt': 'A',
      '.published': JSON.stringify({ publishedAt: '2026-12-20T02:00:00.000Z', note: 'post-clicked-unconfirmed', env: 'TK54', confirmed: false }),
    },
    '2026-12-21/am_1100': { 'video.mp4': 'v', '文案.txt': 'B' },
  });
  const r = scanUnpublished({ outputDir: root, today: '2026-12-21', env: 'TK54' });
  assert.deepEqual(r.items.map((i) => i.title), ['B']);
  fs.rmSync(root, { recursive: true, force: true });
});

test('#26：Instagram 的 share-clicked-unconfirmed 同样触发整号暂停（复审 P1）', () => {
  const today = '2026-12-21';
  const root = makeTree({
    [`${today}/am_1000`]: {
      'video.mp4': 'v',
      '文案.txt': 'A',
      '.published-instagram.json': JSON.stringify({ publishedAt: `${today}T02:00:00.000Z`, note: 'share-clicked-unconfirmed', env: 'INS04', confirmed: false }),
    },
    [`${today}/am_1100`]: { 'video.mp4': 'v', '文案.txt': 'B' },
  });
  const r = scanUnpublished({ outputDir: root, today, env: 'INS04', platform: 'instagram' });
  assert.equal(r.items.length, 0);
  assert.ok(r.skipped.some((s) => s.reason === 'env-unconfirmed'));
  fs.rmSync(root, { recursive: true, force: true });
});

test('#26：没有 env 的老标记不触发整号暂停（不误伤历史数据）', () => {
  const today = '2026-12-21';
  const root = makeTree({
    [`${today}/am_1000`]: {
      'video.mp4': 'v',
      '文案.txt': 'A',
      '.published': JSON.stringify({ publishedAt: `${today}T02:00:00.000Z`, note: 'post-clicked-unconfirmed', confirmed: false }),
    },
    [`${today}/am_1100`]: { 'video.mp4': 'v', '文案.txt': 'B' },
  });
  const r = scanUnpublished({ outputDir: root, today, env: 'TK54' });
  assert.deepEqual(r.items.map((i) => i.title), ['B']);
  fs.rmSync(root, { recursive: true, force: true });
});

test('#26：整号暂停不吞原有跳过原因（复审 P2 —— 缺文案仍是缺文案）', () => {
  const today = '2026-12-21';
  const root = makeTree({
    // 触发整号暂停的那条
    [`${today}/am_1000`]: {
      'video.mp4': 'v',
      '文案.txt': 'A',
      '.published': JSON.stringify({ publishedAt: `${today}T02:00:00.000Z`, note: 'post-clicked-unconfirmed', env: 'TK53', confirmed: false }),
    },
    // 缺文案：本来就不发，原因必须还是 no-txt
    [`${today}/am_1100`]: { 'video.mp4': 'v' },
    // 已发布：原因必须还是 published
    [`${today}/am_1200`]: {
      'video.mp4': 'v',
      '文案.txt': 'C',
      '.published': JSON.stringify({ publishedAt: `${today}T03:00:00.000Z`, note: 'confirmed-public', env: 'TK53' }),
    },
    // 本来能发：才记成 env-unconfirmed
    [`${today}/am_1300`]: { 'video.mp4': 'v', '文案.txt': 'D' },
  });
  const r = scanUnpublished({ outputDir: root, today, env: 'TK53' });
  assert.deepEqual(r.items.map((i) => i.title), []);
  const reasonOf = (s) => (r.skipped.find((x) => x.session === s) || {}).reason;
  assert.equal(reasonOf('am_1100'), 'no-txt', '缺文案不该被改写成 env-unconfirmed');
  assert.equal(reasonOf('am_1200'), 'published', '已发布不该被改写成 env-unconfirmed');
  assert.equal(reasonOf('am_1300'), 'env-unconfirmed', '本来能发的才记成整号暂停');
  // 待发布列表里也不能留被暂停的会话
  assert.equal(r.pending.some((p) => p.session === 'am_1300'), false);
  // 日志要能看出是哪个号被暂停（只写「该号」时几十条混在一起没法核对）
  assert.match((r.skipped.find((x) => x.session === 'am_1300') || {}).detail || '', /TK53/);
  fs.rmSync(root, { recursive: true, force: true });
});

test('#26 复审 P0：CLI 自动发布（不走 scanUnpublished 挑候选）要能单独问到「这个号今天被暂停没」', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-envblocked-'));
  const day = '2026-12-21';
  const sess = path.join(root, day, 'am_0100');
  fs.mkdirSync(sess, { recursive: true });
  fs.writeFileSync(path.join(sess, '文案.txt'), '随便一个标题\n');
  fs.writeFileSync(path.join(sess, '.published'), JSON.stringify({
    publishedAt: `${day}T03:00:00.000Z`,
    platform: 'tiktok',
    env: 'TK54',
    note: 'post-clicked-unconfirmed',
    confirmed: false,
  }));

  // 命中：这个号今天有一次点过 Post 没确认 → 自动发布必须先停手
  assert.equal(envBlockedToday({ outputDir: root, env: 'TK54', platform: 'tiktok', today: day }), true);
  // 大小写/空白不敏感
  assert.equal(envBlockedToday({ outputDir: root, env: ' tk54 ', platform: 'tiktok', today: day }), true);
  // 别的号不受牵连
  assert.equal(envBlockedToday({ outputDir: root, env: 'TK55', platform: 'tiktok', today: day }), false);
  // 没给号 → 不拦（宁可放行也别把发布卡死在一个空参数上）
  assert.equal(envBlockedToday({ outputDir: root, env: '', platform: 'tiktok', today: day }), false);
  // 目录不存在 → 不拦，且不抛
  assert.equal(envBlockedToday({ outputDir: path.join(root, '不存在'), env: 'TK54', platform: 'tiktok', today: day }), false);

  fs.rmSync(root, { recursive: true, force: true });
});
