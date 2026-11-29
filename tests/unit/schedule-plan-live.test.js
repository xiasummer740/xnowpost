/**
 * 「正在执行」判定的单测（electron/lib/schedule-plan-live.js）。
 *
 * 背景（2026-11-15 真机）：17:28 的批量任务正在跑（源码里 11 个号跑到第 3 个），
 * 但首页「任务表」把它显示成「明天 17:28 · 23 小时 54 分」—— 因为收尾判据
 * `✅\s*.+?完成` 命中了引擎自己打的 `✅ 配音完成: …`。
 * 这里用**真实日志形状**把两种误判都钉住：
 *   ① 引擎内部的"完成"不能算整轮结束；
 *   ② 批量的逐号完成（`✅ 批量 · 账号 01（1/11） 完成`）也不能算整轮结束。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { detectRunningRound, isRoundEndLine, matchRunningJobId, isBatchStartLabel } from '../../electron/lib/schedule-plan-live.js';

const T = (hhmmss, msg) => `[2026-11-15 ${hhmmss}] ${msg}`;

test('detectRunningRound：批量任务刚开始（只有引擎的"配音完成"）→ 仍然在执行', () => {
  const lines = [
    T('17:27:50', '🔄 检测到配置变化，重新加载定时任务...'),
    T('17:28:00', '🚀 批量 · 账号 01（1/11） 任务开始（超时预算 2700s）'),
    T('17:29:22', '✅ 配音完成: C:\\...\\voice_zh.mp3 (7段, 音频总长 22.6s)'),
    T('17:29:43', '⚠️ TG 未配置，跳过视频推送'),
    T('17:30:08', '✅ 处理完成 (约5秒)'),
    T('17:31:10', '✅ 自动发布完成 (https://www.tiktok.com/tiktokstudio/content)'),
  ];
  const r = detectRunningRound(lines);
  assert.deepEqual(r, { at: '17:28', label: '批量 · 账号 01（1/11）' });
});

test('detectRunningRound：批量跑到第 2 个号（前一号已 ✅ 完成）→ 仍在执行，但 at 报**整轮起点**', () => {
  const lines = [
    T('17:28:00', '🚀 批量 · 账号 01（1/11） 任务开始（超时预算 2700s）'),
    T('17:31:10', '✅ 批量 · 账号 01（1/11） 完成'),
    T('17:31:10', '🚀 批量 · 账号 02（2/11） 任务开始（超时预算 2700s）'),
    T('17:31:51', '✅ 配音完成: C:\\...\\voice_zh.mp3'),
  ];
  const r = detectRunningRound(lines);
  assert.equal(r?.at, '17:28', '整轮从 17:28 开始（不是第 2 个号的 17:31）');
});

test('detectRunningRound：上一轮跑完后，新一轮从自己那条 🚀 算起', () => {
  const lines = [
    T('07:00:00', '🚀 批量 · 账号 09（1/1） 任务开始（超时预算 2700s）'),
    T('07:10:00', '✅ 批量任务跑完：1 个号成功 1 个'),
    T('17:28:00', '🚀 批量 · 账号 01（1/11） 任务开始（超时预算 2700s）'),
    T('17:29:00', '✅ 配音完成: x'),
  ];
  assert.equal(detectRunningRound(lines)?.at, '17:28');
});

test('detectRunningRound：整轮跑完（批量任务跑完）→ 没有在执行', () => {
  const lines = [
    T('17:28:00', '🚀 批量 · 账号 01（1/11） 任务开始（超时预算 2700s）'),
    T('17:31:10', '✅ 批量 · 账号 01（1/11） 完成'),
    T('18:02:00', '✅ 批量任务跑完：11 个号成功 11 个'),
  ];
  assert.equal(detectRunningRound(lines), null);
});

test('detectRunningRound：养号轮次（非批量）用「✅ 养号 完成」收尾', () => {
  const running = detectRunningRound([
    T('02:00:00', '🚀 养号 任务开始（超时预算 3600s）'),
    T('02:00:30', '  ✅ TK01 看了 21 条'),
  ]);
  assert.deepEqual(running, { at: '02:00', label: '养号' });

  const done = detectRunningRound([
    T('02:00:00', '🚀 养号 任务开始（超时预算 3600s）'),
    T('02:15:00', '✅ 养号 完成'),
  ]);
  assert.equal(done, null);
});

test('detectRunningRound：进程结束 / 跳过 也算收尾', () => {
  assert.equal(detectRunningRound([
    T('06:00:00', '🚀 数据采集 + 日报 任务开始（超时预算 1800s）'),
    T('06:00:05', '进程结束（退出码 0）'),
  ]), null);
  assert.equal(detectRunningRound([
    T('06:00:00', '🚀 数据采集 + 日报 任务开始（超时预算 1800s）'),
    T('06:00:05', '⏭️ 跳过「数据采集 + 日报」：所有环境都没登录'),
  ]), null);
});

test('isRoundEndLine：引擎日志里的"完成"一律不算', () => {
  assert.equal(isRoundEndLine('✅ 配音完成: C:\\a.mp3 (7段)', '批量 · 账号 01（1/11）'), false);
  assert.equal(isRoundEndLine('✅ 自动发布完成 (https://x)', '批量 · 账号 01（1/11）'), false);
  assert.equal(isRoundEndLine('✅ 批量 · 账号 01（1/11） 完成', '批量 · 账号 01（1/11）'), false, '逐号完成不算整轮');
  assert.equal(isRoundEndLine('✅ 批量任务跑完：11 个号', '批量 · 账号 01（1/11）'), true);
});

/**
 * 2026-11-15 审计补充：`❌ 养号 第1次失败: 退出码 4294967295` 是**重试提示**，
 * 后面还会再跑一轮。把它当收尾 → 重试间隙「执行中」闪没；应用被杀在重试之间时，
 * 中断检测会误判"这一轮已经结束"（02:00 那次就是这样）。
 */
test('isRoundEndLine：`第N次失败` 是重试提示，不是收尾', () => {
  assert.equal(isRoundEndLine('[2026-11-15 03:05:45] ❌ 养号 第1次失败: 退出码 4294967295', '养号'), false);
  assert.equal(isRoundEndLine('❌ 养号 失败：退出码 1', '养号'), true, '最终失败（没有"第N次"）才算收尾');
  assert.equal(detectRunningRound([
    '[2026-11-15 02:00:00] 🚀 养号 任务开始（超时预算 23280s）',
    '[2026-11-15 03:05:45] ❌ 养号 第1次失败: 退出码 4294967295',
  ])?.at, '02:00', '重试间隙仍应认为在跑');
});

test('isBatchStartLabel：只认「批量 · 账号 …」', () => {
  assert.equal(isBatchStartLabel('批量 · 账号 01（1/11）'), true);
  assert.equal(isBatchStartLabel('批量生成+发布'), false);
  assert.equal(isBatchStartLabel(''), false);
});

test('matchRunningJobId：批量按计划时间对上 17:28 那条', () => {
  const jobs = [
    { id: 27, time: '07:00', mode: 'batch', label: '批量生成+发布' },
    { id: 29, time: '17:28', mode: 'batch', label: '批量生成+发布' },
    { id: 23, time: '02:00', mode: 'warmup', label: '养号' },
  ];
  assert.equal(matchRunningJobId({ at: '17:28', label: '批量 · 账号 01（1/11）' }, jobs), 29);
});

test('matchRunningJobId：批量延迟开跑（时间对不上）→ 取当天不晚于它的最近一条', () => {
  const jobs = [
    { id: 27, time: '07:00', mode: 'batch', label: '批量生成+发布' },
    { id: 29, time: '17:28', mode: 'batch', label: '批量生成+发布' },
  ];
  assert.equal(matchRunningJobId({ at: '17:35', label: '批量 · 账号 03（3/11）' }, jobs), 29);
});

test('matchRunningJobId：非批量按任务名 + 计划时间', () => {
  const jobs = [
    { id: 23, time: '02:00', mode: 'warmup', label: '养号' },
    { id: 28, time: '01:02', mode: 'warmup', label: '养号' },
  ];
  assert.equal(matchRunningJobId({ at: '01:02', label: '养号' }, jobs), 28);
  assert.equal(matchRunningJobId({ at: '02:00', label: '养号' }, jobs), 23);
  assert.equal(matchRunningJobId(null, jobs), null);
});
