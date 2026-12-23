import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAccountLine, parseAccountResults, summarizeAccountResults, createAccountCollector, mergePlannedAccounts } from '../../src/run-accounts.js';

// 这些字符串全部来自真实日志（2026-11-01 那天的 scheduler-<日期>.log）
const WARM_OK = '✅ TK01 看了 40 条（真播 40 条，共 562 秒） · 赞4';
const WARM_WARN = '⚠️ TK05 看了 4 条（真播 3 条，共 38 秒） · 无动作 · 卡住11次';
const WARM_ERR = '❌ TK09 养号失败：环境 TK09 的浏览器进程起来了，但页面 150 秒都没就绪（上一轮可能还在收尾）。';
const BATCH_OK = '✅ 批量 · 账号 01（1/11） 完成';
const BATCH_ERR = '❌ 批量 · 账号 02（2/11） 失败：退出码 3';
const COLLECT_OK = '✅ 01: {"views":4,"profile_views":3,"likes":4,"shares":0} (@demo_legacy_handle)';
const COLLECT_ERR = '❌ 03: 打不开环境';

test('养号三种结论都能认出来（✅ / ⚠️ / ❌）', () => {
  assert.deepEqual(
    [parseAccountLine(WARM_OK), parseAccountLine(WARM_WARN), parseAccountLine(WARM_ERR)].map((r) => [r.env, r.level]),
    [['TK01', 'ok'], ['TK05', 'warn'], ['TK09', 'error']],
  );
});

test('批量轮「账号 NN」按图标判成败，环境名补成 TKNN', () => {
  assert.equal(parseAccountLine(BATCH_OK).env, 'TK01');
  assert.equal(parseAccountLine(BATCH_OK).level, 'ok');
  assert.equal(parseAccountLine(BATCH_ERR).env, 'TK02');
  assert.equal(parseAccountLine(BATCH_ERR).level, 'error');
});

test('采集轮的「01: {json}」也能认出账号', () => {
  assert.equal(parseAccountLine(COLLECT_OK).env, 'TK01');
  assert.equal(parseAccountLine(COLLECT_OK).level, 'ok');
  assert.equal(parseAccountLine(COLLECT_ERR).env, 'TK03');
  assert.equal(parseAccountLine(COLLECT_ERR).level, 'error');
});

test('环境开关行不算「这个号跑了什么」（否则失败会被覆盖成成功）', () => {
  assert.equal(parseAccountLine('✅ 指纹环境 TK05 已启动'), null);
  assert.equal(parseAccountLine('✅ 指纹环境 TK05 已关闭'), null);
  assert.equal(parseAccountLine('🗕 已把 TK05 的窗口缩到任务栏'), null);
});

test('没有行首图标的行一律不认（措辞变了也不会误判）', () => {
  assert.equal(parseAccountLine('ℹ️ TK01 已登录（4 个 session cookie）'), null);
  assert.equal(parseAccountLine('⚠️ 点「下一个」后内容没变'), null);   // 没有 TKxx
  assert.equal(parseAccountLine(''), null);
  assert.equal(parseAccountLine(null), null);
});

test('同一账号出现多次以最后一次为准（重试后那次才是真的）', () => {
  const out = parseAccountResults([
    BATCH_ERR,
    '✅ 批量 · 账号 02（2/11） 完成',
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].level, 'ok');
});

test('一轮 11 个号：解析成 11 条，按环境名排好序', () => {
  const lines = [];
  for (let i = 1; i <= 11; i++) {
    const env = 'TK' + String(i).padStart(2, '0');
    lines.push(i === 5 ? WARM_WARN.replace('TK05', env) : WARM_OK.replace('TK01', env));
  }
  const out = parseAccountResults(lines);
  assert.equal(out.length, 11);
  assert.equal(out[0].env, 'TK01');
  assert.equal(out[10].env, 'TK11');
  assert.deepEqual(summarizeAccountResults(out), { total: 11, ok: 10, warn: 1, error: 0 });
});

test('日志时间戳前缀会被去掉再解析', () => {
  assert.equal(parseAccountLine('[2026-11-01 02:12:08] ✅ TK01 看了 40 条 · 赞4').env, 'TK01');
});

// 2026-11-03 实测：11-02 / 11-03 两轮批量的轮次记录 accounts 都是空数组，
// 首页「已完成任务」表显示「这轮没记逐号结论」，而日志里 11 条 `✅ 批量 · 账号 NN 完成` 一条不少。
// 根因：调度器只留最近 400 行输出（开头固定 40 行），一个号几百行 → 前面的完成行被滚动淘汰，
// 事后 parseAccountResults(captureLines) 自然是空。逐号结论必须边跑边收。
test('流式收集：批量轮每号几百行、总量超过 400 行缓冲，11 个号一条都不丢', () => {
  const collector = createAccountCollector();
  const NOISE_LINE = '🔊 配音 3/7: 方法一：黄金3秒钩子。';
  for (let i = 1; i <= 11; i++) {
    const n = String(i).padStart(2, '0');
    collector.push(`🚀 批量 · 账号 ${n}（${i}/11） 任务开始（超时预算 2700s）`);
    for (let k = 0; k < 400; k++) collector.push(NOISE_LINE);   // 一个号的正常输出量
    collector.push(`✅ 批量 · 账号 ${n}（${i}/11） 完成`);
  }
  const out = collector.list();
  assert.equal(out.length, 11);
  assert.deepEqual(out.map((r) => r.env), Array.from({ length: 11 }, (_, i) => 'TK' + String(i + 1).padStart(2, '0')));
  assert.ok(out.every((r) => r.level === 'ok'));

  // 对照：把同样的行只留最后 400 行（调度器 captureLines 的行为），解析出来就是空的 —— 这就是当时的 bug
  const all = [];
  for (let i = 1; i <= 11; i++) {
    const n = String(i).padStart(2, '0');
    all.push(`🚀 批量 · 账号 ${n}（${i}/11） 任务开始（超时预算 2700s）`);
    for (let k = 0; k < 400; k++) all.push(NOISE_LINE);
    all.push(`✅ 批量 · 账号 ${n}（${i}/11） 完成`);
  }
  const trimmed = all.slice(-400);
  const trimmedParsed = parseAccountResults(trimmed);
  assert.equal(trimmedParsed.length, 1, '只留最后 400 行时 11 个号只剩 1 个（这就是当时的 bug）');
  assert.equal(trimmedParsed[0].env, 'TK11');
});

test('流式收集：同一号重试后以最后一次为准，且按环境名排序', () => {
  const collector = createAccountCollector();
  collector.push(BATCH_ERR);                       // 账号 02 第一次失败
  collector.push(BATCH_OK);                        // 账号 01 完成
  collector.push('✅ 批量 · 账号 02（2/11） 完成');  // 账号 02 重试后成功 → 覆盖前一条
  const out = collector.list();
  assert.equal(collector.size, 2);
  assert.deepEqual(out.map((r) => [r.env, r.level]), [['TK01', 'ok'], ['TK02', 'ok']]);
});

test('流式收集：非逐号行返回 null（不污染结果），空收集器 list() 是空数组', () => {
  const collector = createAccountCollector();
  assert.equal(collector.push('⚠️ TG 未配置，跳过视频推送'), null);
  assert.equal(collector.push('📅 C:\\...\\am_0700 | 模式: video'), null);
  assert.equal(collector.size, 0);
  assert.deepEqual(collector.list(), []);
});

// 2026-11-04 07:00 实测：批量轮 11 个号全成功、日志 11 条 `✅ 批量 · 账号 NN 完成`，
// 记录 accounts 却是 0 —— 因为那些行是调度器自己 log() 的汇总行，不经 forward()（只吃子进程 stdout）。
// 批量分支必须用 collector.set() 自己登记，否则首页显示「11 个号 · 缺 11」而结果写「全部成功」。
test('流式收集：非日志来源的结论用 set() 登记，级别非法回落 ok、空环境名忽略', () => {
  const collector = createAccountCollector();
  collector.set('TK03', 'ok', '✅ 账号 03（3/11） 完成');
  collector.set('TK04', 'warn', '⏭️ 账号 04（4/11） 未登录，跳过');
  collector.set('TK05', 'weird', '❌ 账号 05（5/11） 失败');
  assert.equal(collector.set('', 'ok', '没有环境名'), null);
  assert.equal(collector.size, 3);
  assert.deepEqual(collector.list().map((a) => [a.env, a.level]), [
    ['TK03', 'ok'], ['TK04', 'warn'], ['TK05', 'ok'],
  ]);
  // 同一环境后写的覆盖前面的（重试/跳过都在后面）
  collector.set('TK03', 'error', '❌ 账号 03（3/11） 失败——退出码 3');
  assert.equal(collector.list().find((a) => a.env === 'TK03').level, 'error');
});

// 用户 2026-11-03 的原话：「还有其它账号呢，什么状态也没说呀」——
// 14:00 养号配置 11 个号，记录里只有 8 个（旧 400 行缓冲把 01/02/03 挤掉了），表格就只画 8 个，
// 用户没法判断那 3 个是"没让它跑"还是"跑了没记录"。现在按 planned 补位，缺的号灰着列出来。
test('按计划补位：缺的号也要画出来，并说清"缺几个、缺哪几个"', () => {
  const planned = ['TK01', 'TK02', 'TK03', 'TK04'];
  const accounts = [
    { env: 'TK03', level: 'warn', text: '⚠️ TK03 看了 4 条' },
    { env: 'TK04', level: 'ok', text: '✅ TK04 看了 40 条' },
  ];
  const { rows, missing } = mergePlannedAccounts(accounts, planned);
  assert.deepEqual(rows.map((r) => [r.env, r.level]), [
    ['TK01', 'none'], ['TK02', 'none'], ['TK03', 'warn'], ['TK04', 'ok'],
  ]);
  assert.deepEqual(missing, ['TK01', 'TK02']);
  // 缺的那条必须自带人话，展开明细时别只留一个空行
  assert.match(rows[0].text, /没有这个号的结论/);
  assert.equal(rows[0].missing, true);
});

test('按计划补位：计划外但有结论的号照画（老记录没有 planned 字段）', () => {
  const { rows, missing } = mergePlannedAccounts([
    { env: 'TK07', level: 'error', text: '❌ TK07 养号失败：…' },
  ], []);
  assert.deepEqual(rows.map((r) => r.env), ['TK07']);
  assert.deepEqual(missing, []);
});

test('按计划补位：计划里有重复/空值不会画出两个一样的号', () => {
  const { rows } = mergePlannedAccounts(
    [{ env: 'TK01', level: 'ok', text: '✅' }],
    ['TK01', ' TK01 ', '', null, undefined],
  );
  assert.deepEqual(rows.map((r) => r.env), ['TK01']);
});

test('按计划补位：一条结论都没有时**不铺灰牌**（全缺 ≠ 缺某几个号，别和"全部成功"打架）', () => {
  const { rows, missing, empty } = mergePlannedAccounts([], ['TK05', 'TK06']);
  assert.deepEqual(rows, [], '全缺时不补位，界面改说「没记逐号结论」');
  assert.deepEqual(missing, ['TK05', 'TK06']);
  assert.equal(empty, true);
  // 有结论时才是"缺某几个"，此时才铺灰牌
  const partial = mergePlannedAccounts([{ env: 'TK05', level: 'ok', text: '✅' }], ['TK05', 'TK06']);
  assert.equal(partial.empty, false);
  assert.deepEqual(partial.rows.map((r) => [r.env, r.level]), [['TK05', 'ok'], ['TK06', 'none']]);
});

test('预检跳过的号：画灰牌带原因、**不算缺**，也不进 accounts（2026-12-13）', () => {
  // 老板口径：闹钟配 28 个号、预检判死 1 个（未登录）、实养 27 个全成功 ——
  // 界面要能看出「少了哪个号、为什么少」，但不能把它算成漏跑（那会变黄牌/假缺号）。
  const planned = ['TK01', 'TK02', 'TK05'];
  const accounts = [
    { env: 'TK01', level: 'ok', text: '✅ TK01 看了 40 条' },
    { env: 'TK02', level: 'ok', text: '✅ TK02 看了 38 条' },
  ];
  const { rows, missing, skipped } = mergePlannedAccounts(accounts, planned, [{ env: 'TK05', reason: '未登录' }]);
  assert.deepEqual(skipped, ['TK05'], '跳过的号单独报出来');
  assert.deepEqual(missing, [], '跳过 ≠ 缺：missing 必须是空的（否则界面写「缺 1」）');
  const row = rows.find((r) => r.env === 'TK05');
  assert.equal(row.level, 'none', '灰牌，不染黄/红');
  assert.equal(row.skipped, true);
  assert.match(row.text, /本轮跳过：未登录/, '原因要写进牌面，展开就看得到');
  assert.deepEqual(rows.map((r) => r.env), ['TK01', 'TK02', 'TK05'], '跳过的号仍然要画出来（不能从界面消失）');

  // 真缺（没结论、也没跳过记录）和跳过要分开数：两个号同时出现时各归各的
  const both = mergePlannedAccounts(accounts, ['TK01', 'TK02', 'TK05', 'TK09'], [{ env: 'TK05', reason: '已封禁' }]);
  assert.deepEqual(both.skipped, ['TK05']);
  assert.deepEqual(both.missing, ['TK09'], 'TK09 才是真缺');

  // 原因缺失也要能画（老记录/空原因）
  const noReason = mergePlannedAccounts(accounts, planned, [{ env: 'TK05' }]);
  assert.match(noReason.rows.find((r) => r.env === 'TK05').text, /预检未通过/);
  // 字符串形式也认（调度器日志里就是纯环境名）
  const asString = mergePlannedAccounts(accounts, planned, ['TK05']);
  assert.deepEqual(asString.skipped, ['TK05']);

  // 一条逐号结论都没有时：跳过名单仍然要说出来，且不能算进 missing
  const emptyRun = mergePlannedAccounts([], planned, [{ env: 'TK05', reason: '未登录' }]);
  assert.deepEqual(emptyRun.skipped, ['TK05']);
  assert.deepEqual(emptyRun.missing, ['TK01', 'TK02'], '整轮没结论时，只有没被跳过的号才算缺');
});

/* ── 环境名前缀不再写死 TK|INS（2026-11-29）────────────────────────────────
 * 项目已经有第三个平台（YouTube，环境 YT01）。解析正则原来只认 `TK`/`INS`，
 * 于是 YouTube 那一轮的逐号结论一条都收不到 →「已完成任务」表写"这轮没记逐号结论"，
 * 实际每个号都跑了。加平台就得改解析代码，是不可能记得住的约定，所以放宽成
 * 「2~5 个字母 + 1~3 位数字」，并保留行首图标这个前提（措辞变了也不会误判）。 */

test('YouTube 批量轮的逐号结论也能认（不再是 TK|INS 写死）', () => {
  const yt = parseAccountLine('✅ 批量 · YT01 完成');
  assert.deepEqual([yt.env, yt.level], ['YT01', 'ok']);
  assert.equal(parseAccountLine('❌ YT02 发布失败：上传超时').env, 'YT02');
  assert.equal(parseAccountLine('⚠️ 批量 · YT03 未确认').level, 'warn');
});

test('放宽前缀不会把普通正文认成账号行', () => {
  // 没有行首图标的行一律不认（这条比"认得出"更重要，否则任何含 MP4 的行都会变成账号）
  assert.equal(parseAccountLine('MP4 文件 3 个'), null);
  assert.equal(parseAccountLine('4K60 已经导出完毕'), null);
  // 图标在行首但后面不是「字母+数字」的，也不认
  assert.equal(parseAccountLine('✅ 全部完成'), null);
});
