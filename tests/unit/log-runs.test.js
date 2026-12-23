import test from 'node:test';
import assert from 'node:assert/strict';
import { groupLogRuns, filterRuns, formatDuration } from '../../src/renderer/lib/log-runs.js';
import {
  humanDuration, friendlyTitle, costText, summarizeRuns,
} from '../../src/renderer/lib/log-runs.js';

const L = (time, type, message, source = 'scheduler') => ({ time, key: time, type, message, source });

const SAMPLE = [
  L('2026-10-19 08:00:00', 'info', '[Scheduler] ready (11 tasks)'),
  L('2026-10-19 08:30:00', 'info', '🔐 TK01 已登录（4 个 session cookie）'),
  L('2026-10-19 08:30:00', 'info', '🚀 仅视频 任务开始（超时预算 1800s）'),
  L('2026-10-19 08:31:00', 'info', '📅 C:\\Temp\\output\\2026-10-19\\am_0830 | 模式: video'),
  L('2026-10-19 08:31:10', 'info', '💰 DeepSeek: 2464+658 tokens ≈ ¥0.0038'),
  L('2026-10-19 08:32:00', 'warning', '⚠️ TG 未配置，跳过视频推送'),
  L('2026-10-19 08:32:30', 'info', '🌐 打开指纹环境 TK01'),
  L('2026-10-19 08:32:31', 'info', '📤 自动发布到账号: 01'),
  L('2026-10-19 08:32:37', 'success', '✅ 审查完成，视频已公开 (约24秒)'),
  L('2026-10-19 08:32:37', 'success', '✅ 仅视频 完成'),
  L('2026-10-19 08:35:00', 'info', '🚀 仅视频 任务开始（超时预算 1800s）'),
  L('2026-10-19 08:36:00', 'info', '📅 C:\\x\\am_0835 | 模式: video'),
  L('2026-10-19 08:37:00', 'error', '❌ 仅视频 失败：Locator.click: Timeout 30000ms exceeded'),
  L('2026-10-19 10:00:00', 'info', '🚀 数据采集 + 日报 任务开始（超时预算 900s）'),
  L('2026-10-19 10:02:43', 'success', '✅ 数据采集 + 日报 完成'),
];

test('按 🚀 任务开始切轮：3 轮 + 1 个启动组', () => {
  const runs = groupLogRuns(SAMPLE);
  assert.equal(runs.length, 4);
  assert.equal(runs[0].pre, true, '第一轮之前的启动/配置行要单独一组');
  assert.deepEqual(runs.slice(1).map((r) => r.title), ['仅视频', '仅视频', '数据采集 + 日报']);
});

test('一轮的摘要：结果、耗时、账号、环境、花费、发布数', () => {
  const run = groupLogRuns(SAMPLE)[1];
  assert.equal(run.result, 'success');
  assert.equal(run.startTime, '2026-10-19 08:30:00');
  assert.equal(run.endTime, '2026-10-19 08:32:37', '取轮内最后一行的时间');
  assert.equal(run.durationText, '2 分 37 秒');
  assert.deepEqual(run.accounts, ['01']);
  assert.deepEqual(run.envs, ['TK01']);
  assert.equal(run.published, 1);
  assert.equal(run.cost, 0.0038);
  assert.equal(run.session, 'C:\\Temp\\output\\2026-10-19\\am_0830');
  assert.equal(run.warnings.length, 1);
});

test('失败的一轮要能一眼看出原因', () => {
  const run = groupLogRuns(SAMPLE)[2];
  assert.equal(run.result, 'error');
  assert.match(run.failReason, /Locator\.click: Timeout 30000ms exceeded/);
});

test('轮次边界：下一轮的 🔐 预检行会落在上一轮末尾，但不会改变上一轮结果', () => {
  const runs = groupLogRuns([
    L('2026-10-19 08:30:00', 'info', '🚀 仅视频 任务开始'),
    L('2026-10-19 08:32:37', 'success', '✅ 仅视频 完成'),
    L('2026-10-19 08:35:00', 'info', '🔐 TK02 已登录（4 个 session cookie）'),
    L('2026-10-19 08:35:00', 'info', '🚀 仅视频 任务开始'),
    L('2026-10-19 08:37:00', 'error', '❌ 仅视频 失败：超时'),
  ]);
  assert.equal(runs.length, 2);
  assert.equal(runs[0].result, 'success');
  assert.equal(runs[1].result, 'error');
});

test('耗时取「明确的收尾行」，不被下一轮的预检行拖长', () => {
  const runs = groupLogRuns([
    L('2026-10-19 09:15:00', 'info', '🚀 仅视频 任务开始（超时预算 1800s）'),
    L('2026-10-19 09:17:43', 'success', '✅ 仅视频 完成'),
    L('2026-10-19 09:17:43', 'info', '🔐 TK01 已登录（4 个 session cookie）'),
    L('2026-10-19 10:00:00', 'info', '🔐 TK02 已登录（4 个 session cookie）'),
    L('2026-10-19 10:00:00', 'info', '🚀 数据采集 + 日报 任务开始（超时预算 900s）'),
  ]);
  assert.equal(runs[0].durationText, '2 分 43 秒');
  assert.equal(runs[0].endTime, '2026-10-19 09:17:43');
});

test('环境只认「真的打开了哪个」，不能把 10 个号的登录预检都算进来', () => {
  const runs = groupLogRuns([
    L('2026-10-19 08:30:00', 'info', '🚀 仅视频 任务开始'),
    L('2026-10-19 08:30:01', 'info', '🔐 TK01 已登录（4 个 session cookie）'),
    L('2026-10-19 08:30:02', 'info', '🔐 TK02 已登录（4 个 session cookie）'),
    L('2026-10-19 08:32:00', 'info', '🌐 打开指纹环境 TK01'),
    L('2026-10-19 08:32:37', 'success', '✅ 仅视频 完成'),
  ]);
  assert.deepEqual(runs[0].envs, ['TK01']);
});
test('没有 🚀 的日志（比如采集器单独跑）全部归到启动组，不丢行', () => {
  const runs = groupLogRuns([L('2026-10-19 09:00:00', 'info', '普通一行')]);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].pre, true);
  assert.equal(runs[0].count, 1);
});

test('筛选：按类型过滤后只留还有匹配行的轮次，并给出匹配数', () => {
  const runs = groupLogRuns(SAMPLE);
  const onlyErr = filterRuns(runs, { type: 'error' });
  assert.equal(onlyErr.length, 1);
  assert.equal(onlyErr[0].result, 'error');
  assert.equal(onlyErr[0].matched, 1);
  assert.equal(filterRuns(runs, { type: 'success' }).length >= 2, true);
});

test('formatDuration：秒/分/时 三档', () => {
  assert.equal(formatDuration(45 * 1000), '45 秒');
  assert.equal(formatDuration(120 * 1000), '2 分');
  assert.equal(formatDuration(157 * 1000), '2 分 37 秒');
  assert.equal(formatDuration(3.5 * 3600 * 1000), '3 小时 30 分');
  assert.equal(formatDuration(NaN), '');
});

// ── 人话展示层（2026-11-29 用户口径「作为小白普通人来讲，我看不懂」）──

test('humanDuration：把秒级精度抹成人话', () => {
  assert.equal(humanDuration(3 * 1000), '几秒');
  assert.equal(humanDuration(45 * 1000), '45 秒');
  // 2 分 36 秒 / 2 分 26 秒 → 都是「3 分钟 / 2 分钟」，不再让人自己换算
  assert.equal(humanDuration(156 * 1000), '3 分钟');
  assert.equal(humanDuration(146 * 1000), '2 分钟');
  assert.equal(humanDuration(11 * 60 * 1000), '11 分钟');
  assert.equal(humanDuration(3.35 * 3600 * 1000), '3 小时 21 分');
  assert.equal(humanDuration(2 * 3600 * 1000), '2 小时');
  assert.equal(humanDuration(NaN), '');
  assert.equal(humanDuration(-1), '');
});

test('friendlyTitle：调度器的机器味标题翻成人话', () => {
  assert.equal(
    friendlyTitle('批量 · 账号 INS10（3/3）'),
    '批量生成 · INS10（3 个号的第 3 个）',
  );
  assert.equal(friendlyTitle('批量 · 账号 INS09(2/3)'), '批量生成 · INS09（3 个号的第 2 个）');
  assert.equal(friendlyTitle('批量 · 账号 INS01'), '批量生成 · INS01');
  assert.equal(friendlyTitle('启动 / 配置（不属于任何一轮任务）'), '应用启动 · 开机配置');
  // 认不出来的原样输出，不许吞掉调度器以后新加的任务名
  assert.equal(friendlyTitle('数据采集 + 日报'), '数据采集 + 日报');
  assert.equal(friendlyTitle('养号'), '养号');
  assert.equal(friendlyTitle(''), '');
});

test('costText：四位小数没人读得下去', () => {
  assert.equal(costText(0.0324), '¥0.03');
  assert.equal(costText(0.346), '¥0.35');
  assert.equal(costText(1.2), '¥1.20');
  assert.equal(costText(0.004), '不到 1 分钱');
  assert.equal(costText(0), '');
  assert.equal(costText(), '');
});

test('summarizeRuns：顶部那句「今天跑了几轮、几成几败」', () => {
  const runs = [
    { pre: true, result: 'muted' },     // 启动杂项，不算任务
    { result: 'success' },
    { result: 'success' },
    { result: 'error' },
    { result: 'unknown' },
  ];
  assert.deepEqual(summarizeRuns(runs), {
    total: 4, success: 2, error: 1, unknown: 1, misc: 1, running: 0,
  });
  assert.deepEqual(summarizeRuns([]), {
    total: 0, success: 0, error: 0, unknown: 0, misc: 0, running: 0,
  });
  assert.deepEqual(summarizeRuns(null), {
    total: 0, success: 0, error: 0, unknown: 0, misc: 0, running: 0,
  });
});

test('正在进行的那一轮不能写成「用了 X」——那是「已跑 X」', () => {
  // 2026-12-10 真机：13:00 养号轮跑到 13:01，界面写「用了 1 分钟」，
  // 读起来像 16 个号已经养完了，其实才养到第 1 个。
  const lines = [
    { time: '2026-12-10 13:00:00', type: 'info', message: '🚀 养号 任务开始（超时预算 24180s）' },
    { time: '2026-12-10 13:00:01', type: 'info', message: '🏃 TK01 开始养号（14 分钟）' },
    { time: '2026-12-10 13:01:17', type: 'info', message: '▶️ 第 2 条：看 25 秒' },
  ];
  const [run] = groupLogRuns(lines);
  assert.equal(run.open, true);
  assert.equal(run.result, 'running');
  assert.equal(run.durationMs, 77 * 1000);
  assert.equal(summarizeRuns([run]).running, 1);
});

test('写了收尾行的那一轮 open=false，结果照旧按收尾行判', () => {
  const lines = [
    { time: '2026-12-10 08:30:00', type: 'info', message: '🚀 仅视频 任务开始' },
    { time: '2026-12-10 08:32:00', type: 'info', message: '✅ 仅视频 完成' },
  ];
  const [run] = groupLogRuns(lines);
  assert.equal(run.open, false);
  assert.equal(run.result, 'success');
});

test('只有最后一轮可能是进行中，中间没写完的轮次仍判「没等到结果」', () => {
  const lines = [
    { time: '2026-12-10 08:30:00', type: 'info', message: '🚀 仅视频 任务开始' },
    { time: '2026-12-10 08:31:00', type: 'info', message: '干到一半就没日志了' },
    { time: '2026-12-10 13:00:00', type: 'info', message: '🚀 养号 任务开始' },
    { time: '2026-12-10 13:01:00', type: 'info', message: '还在跑' },
  ];
  const runs = groupLogRuns(lines);
  assert.equal(runs.length, 2);
  assert.equal(runs[0].open, false);
  assert.equal(runs[0].result, 'unknown');
  assert.equal(runs[1].open, true);
  assert.equal(runs[1].result, 'running');
});
