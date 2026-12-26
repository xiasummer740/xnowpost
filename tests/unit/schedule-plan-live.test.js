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
import { buildInterruptLine, detectInterruptedRun } from '../../electron/lib/interrupted-run.js';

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

/**
 * 2026-12-01 真机：13:03 应用重启打断批量轮，调度器写
 *   `⏸️ 上一轮「批量 · 账号 07（7/11）」（02:20 开始）被中断（应用重启）…`
 * 老实现不认这行是收尾 → 首页从 13:03 起一直显示「执行中」，
 * 而且整轮起点被回溯到 02:20 养号那一轮（用户看到的「02:20 开始」）。
 */
test('detectRunningRound：应用重启打断 → 不算还在执行', () => {
  const lines = [
    T('02:20:00', '🚀 养号 · 账号 01（1/11） 任务开始（超时预算 2700s）'),
    T('05:56:00', '✅ 养号 完成'),
    T('11:58:01', '🚀 批量 · 账号 01（1/11） 任务开始（超时预算 2700s）'),
    T('13:00:55', '🚀 批量 · 账号 07（7/11） 任务开始（超时预算 2700s）'),
    T('13:03:38', '⏸️ 上一轮「批量 · 账号 07（7/11）」（02:20 开始）被中断（应用重启）—— 已记为 interrupted，不是任务失败'),
  ];
  assert.equal(detectRunningRound(lines), null);
});

test('detectRunningRound：批量轮的起点不回溯到上一轮养号的 🚀', () => {
  const lines = [
    T('02:20:00', '🚀 养号 · 账号 01（1/11） 任务开始（超时预算 2700s）'),
    T('05:56:00', '✅ 养号 完成'),
    T('12:17:18', '🚀 批量 · 账号 03（3/11） 任务开始（超时预算 2700s）'),
    T('12:38:33', '🚀 批量 · 账号 05（5/11） 任务开始（超时预算 2700s）'),
  ];
  const r = detectRunningRound(lines);
  assert.ok(r, '批量还在跑，必须报执行中');
  assert.equal(r.at, '12:17', '整轮起点取批量自己的第一行，不能跨到 02:20 养号那轮');
});

/**
 * 2026-12-01 真机漏（界面卡「执行中 · 11:58 开始」8 小时）：
 * 中断行原来只进 app 日志，scheduler 日志里**一行收尾都没有** → 界面永远收不掉。
 * 下面三条钉住「写进 scheduler 日志的那一行」必须真的能收尾。
 */
test('buildInterruptLine：前缀是调度器同款 [YYYY-MM-DD HH:mm:ss]', () => {
  const now = new Date(2026, 11, 1, 19, 22, 30); // 本地时间，避开时区漂移
  const line = buildInterruptLine({ label: '批量 · 账号 07（7/11）', at: '11:58', now });
  assert.match(line, /^\[2026-12-01 19:22:30\] ⏸️ 上一轮/);
  assert.match(line, /「批量 · 账号 07（7\/11）」/, '要点名被打断的那一轮');
  assert.match(line, /（11:58 开始）/, '要带整轮起点');
});

/**
 * 2026-12-09 真机：17:13 的「养号 YouTube」17:24 退出码 1 失败，17:25 调度器写了
 *   `⛔ 定时任务失败 <b>养号 YouTube</b>`
 * 但 `⛔` 不在 STATUS_HEAD 里 → 这行不算收尾 → 界面从 17:25 起一直挂
 * 「执行中 · 09:48 开始」（09:48 还是往回跨过好几轮抓到的错误起点）。
 * 下面三条用今天日志的**原样形状**把这个漏钉住。
 */
test('isRoundEndLine：`⛔ 定时任务失败` 是整轮收尾（非批量）', () => {
  assert.equal(
    isRoundEndLine('[2026-12-09 17:25:14] ⛔ 定时任务失败 <b>养号 YouTube</b>', '养号 YouTube'),
    true,
  );
  assert.equal(
    isRoundEndLine('[2026-12-09 17:25:14] ⏱️ 定时任务<b>未确认</b>（按失败处理） <b>养号 YouTube</b>', '养号 YouTube'),
    true,
    '超时终态那行 label 在花括号外面，也要认',
  );
});

test('isRoundEndLine：`⛔ 定时任务失败` 批量轮也算收尾', () => {
  // 批量轮原先在 isBatchStartLabel 就 return false，导致批量失败永远挂在执行中
  assert.equal(
    isRoundEndLine('[2026-12-09 04:30:11] ⛔ 定时任务失败 <b>批量·TK（01,03,04,06）</b>', '批量 · 账号 03（3/4）'),
    true,
  );
});

test('isRoundEndLine：引擎里的 ⛔ 不是轮次收尾', () => {
  assert.equal(isRoundEndLine('[2026-12-09 12:00:00] ⛔ 这些号平台侧已封禁/需验证，本轮养号剔除：01(已封禁)', '养号'), false);
  assert.equal(isRoundEndLine('[2026-12-09 12:00:00] ⛔ 触发风控（captcha）：不重试，已交给人工/熔断', '养号'), false);
  assert.equal(isRoundEndLine('[2026-12-09 12:00:00] ⛔ 已经有一个调度器在跑（pid 123）—— 本进程退出', '养号'), false);
  // 2026-12-09 复审（deepseek-v4-pro）抓到的误吞源：抢锁失败写的是
  //   `⛔ 定时任务（PID 1234，始于 …） 占着锁超过 20 分钟 —— 本轮跳过，不重复跑`
  // 也以「⛔ 定时任务」开头。它出现在**别的任务正在跑**的 🚀 之后，
  // 若被当成收尾就等于把正在跑的轮次判成"没在跑"，所以必须排除。
  assert.equal(
    isRoundEndLine(
      '[2026-12-09 17:20:00] ⛔ 定时任务（PID 4120，始于 2026-12-09T09:20:00.000Z） 占着锁超过 20 分钟 —— 本轮跳过，不重复跑',
      '养号 YouTube',
    ),
    false,
    '锁等待放弃不是整轮收尾（原文 src/scheduler.js:1032 + src/run-lock.js:219）',
  );
  // 「别的任务在跑」那条也一样，不能因为以 ⛔ 定时任务 开头就认
  assert.equal(
    isRoundEndLine('[2026-12-09 17:21:00] ⛔ 定时任务（PID 4120，始于 …） 占着锁超过 20 分钟 —— 本轮跳过，不重复跑', '养号'),
    false,
  );
});

test('detectRunningRound：别处抢锁失败的 ⛔ 行不许把正在跑的轮次判成已结束', () => {
  // 真实形态：07:00 的养号正在跑，07:05 另一个闹钟抢锁失败，写了「⛔ 定时任务（PID…）占着锁…」
  const lines = [
    T('07:00:00', '🚀 养号 YouTube 任务开始（超时预算 2700s）'),
    T('07:05:00', '⛔ 定时任务（PID 9001，始于 2026-12-09T23:00:00.000Z） 占着锁超过 20 分钟 —— 本轮跳过，不重复跑'),
  ];
  const r = detectRunningRound(lines);
  assert.ok(r, '07:00 那轮还在跑，界面必须显示执行中');
  assert.equal(r.at, '07:00');
  assert.equal(r.label, '养号 YouTube');
});

test('detectRunningRound：今天真实日志尾部（17:13 养号 YouTube 已 ⛔ 收尾）→ 不再显示执行中', () => {
  const lines = [
    T('09:48:00', '🚀 验证·养号单号 09:48 任务开始（超时预算 2700s）'),
    T('10:04:00', '🚀 验证·养号② 10:04 任务开始（超时预算 2700s）'),
    T('12:38:21', '🚀 养号 TK 1/4（01-04） 任务开始（超时预算 19380s）'),
    T('16:21:17', '🚀 养号 Instagram 任务开始（超时预算 6180s）'),
    T('17:13:13', '🚀 养号 YouTube 任务开始（超时预算 2700s）'),
    T('17:23:50', '❌ YT01 养号失败：TimeoutError: Page.goto: Timeout 30000ms exceeded.'),
    T('17:24:21', '❌ 养号 YouTube 第1次失败: 退出码 1'),
    T('17:25:14', '⛔ 定时任务失败 <b>养号 YouTube</b>'),
    T('19:56:41', '🔒 今天已跑过的闹钟 12 个，已登记（同日重复触发会被跳过）'),
  ];
  assert.equal(detectRunningRound(lines), null, '已彻底失败收尾，界面不许再挂「执行中」');

  // 去掉那行 TERMINAL 行 → 必须仍然判为执行中（证明是那一行收的尾）
  assert.ok(detectRunningRound(lines.filter((l) => !/⛔ 定时任务失败/.test(l))), '没有 ⛔ 行时仍应显示执行中');
});

test('buildInterruptLine：写出的行被 isRoundEndLine 认成整轮收尾（批量轮也一样）', () => {
  const line = buildInterruptLine({
    label: '批量 · 账号 07（7/11）',
    at: '11:58',
    now: new Date(2026, 11, 1, 19, 22, 30),
  });
  assert.equal(isRoundEndLine(line, '批量 · 账号 07（7/11）'), true);
});

test('buildInterruptLine：接在今天真实日志尾部 → 界面不再显示执行中', () => {
  // 形状照抄 scheduler-2026-12-01.log：11:58 批量跑到 07 时被掐死，之后一条收尾都没有
  const lines = [
    T('02:20:00', '🚀 养号 任务开始（超时预算 16680s）'),
    T('05:56:00', '✅ 养号 完成'),
    T('11:58:01', '🚀 批量 · 账号 01（1/11） 任务开始（超时预算 2700s）'),
    T('12:51:40', '🚀 批量 · 账号 06（6/11） 任务开始（超时预算 2700s）'),
    T('13:00:55', '🚀 批量 · 账号 07（7/11） 任务开始（超时预算 2700s）'),
    T('13:01:07', '✂️ 1 镜中文超过 16 字（最长 18 字），重写中...'),
  ];
  const before = detectRunningRound(lines);
  assert.deepEqual(before, { at: '11:58', label: '批量 · 账号 07（7/11）' }, '掐死前确实是执行中，起点 11:58');

  const after = detectRunningRound([
    ...lines,
    buildInterruptLine({ label: before.label, at: before.at, now: new Date(2026, 11, 1, 13, 3, 38) }),
  ]);
  assert.equal(after, null, '补了中断行就必须收尾；否则界面会一直挂「执行中」');
});

/**
 * 2026-12-23 真机（VM A / 1.13.159）：老板 22:16:59 点「立刻停止」停掉「通宵养号 1221·20:47」，
 * 调度器写了 4 行 ⏹️，而 STATUS_HEAD 里没有 ⏹️ → 一行都不算整轮收尾。
 * 于是 23:10 升级重启时 `markInterruptedRuns()` 判「上一轮还在跑」，补写了一条
 *   `2026-12-23-2047-0.json`（jobId=0 / mode=auto / accounts=[]）
 * 与已经正常收尾的 `2026-12-23-2047-901000.json`（jobId=901000 / 6 个号有结果）同名同样，
 * 首页「已完成任务」里同一个 20:47 出现两条。
 *
 * A 机原样日志（scheduler-2026-12-23.log 22:16:59 那 4 行）：
 *   ⏹️ 收到「立刻停止」：…（PID 10912），正在结束进程树（当前号不发完）
 *   ⏹️ 已停止（PID 10912），浏览器一起关掉了
 *   ⏹️ 通宵养号 1221·20:47·养号 已被手动停止
 *   ⏹️ 通宵养号 1221·20:47·养号 被手动停止：这一轮不算失败，也不再自动补跑
 * 复跑脚本：`.tmp/vmA-watch/repro-interrupted.mjs`
 */
const D = (hhmmss, msg) => `[2026-12-23 ${hhmmss}] ${msg}`;
const STOPPED_LABEL = '通宵养号 1221·20:47·养号';

test('isRoundEndLine：手动停止的 ⏹️ 收尾行算整轮结束（A 机 2026-12-23 原样 4 行）', () => {
  const cases = [
    [D('22:16:59', '⏹️ 收到「立刻停止」：通宵养号 1221·20:47·养号（PID 10912），正在结束进程树（当前号不发完）'), false, '中间态，后面紧跟「已停止」'],
    [D('22:16:59', '⏹️ 已停止（PID 10912），浏览器一起关掉了'), true, ''],
    [D('22:16:59', `⏹️ ${STOPPED_LABEL} 已被手动停止`), true, ''],
    [D('22:16:59', `⏹️ ${STOPPED_LABEL} 被手动停止：这一轮不算失败，也不再自动补跑`), true, ''],
  ];
  for (const [line, want, why] of cases) {
    assert.equal(isRoundEndLine(line, STOPPED_LABEL), want, `${why} | ${line}`);
  }
});

test('isRoundEndLine：⏹️ 里「没真停下来」的三种不许当收尾', () => {
  // 软停：当前号跑完才停，这一轮还要继续 → 当收尾会让「执行中」在轮次中途闪没
  assert.equal(
    isRoundEndLine(D('03:00:00', '⏹️ 收到「停止这一轮」：发布 TikTok（PID 700），当前这个号跑完就停，不再开下一个'), '发布 TikTok'),
    false,
  );
  // 停不掉：进程树没杀干净，这一轮会自己跑完
  assert.equal(
    isRoundEndLine(D('03:00:10', '⏹️ 停止不完全（PID 700）：访问被拒绝 —— 这一轮会按超时自己收尾'), '发布 TikTok'),
    false,
  );
  // 空转：根本没有在跑的任务时点停止
  assert.equal(
    isRoundEndLine(D('03:00:20', '⏹️ 收到「停止这一轮」，但现在没有在跑的任务（可能是刚好跑完了）'), '发布 TikTok'),
    false,
  );
});

test('detectRunningRound：A 机 2026-12-23 22:16:59 手动停止后 → 不再判为执行中', () => {
  const lines = [
    D('20:47:00', '🚀 通宵养号 1221·20:47·养号 任务开始（超时预算 19380s）'),
    D('20:47:01', '▶️ 第 1 条 「b11a9055c28」：看 23 秒（还剩约 7 分钟）'),
    D('22:16:59', '⏹️ 收到「立刻停止」：通宵养号 1221·20:47·养号（PID 10912），正在结束进程树（当前号不发完）'),
    D('22:16:59', '⏹️ 已停止（PID 10912），浏览器一起关掉了'),
    D('22:16:59', `⏹️ ${STOPPED_LABEL} 已被手动停止`),
    D('22:16:59', `⏹️ ${STOPPED_LABEL} 被手动停止：这一轮不算失败，也不再自动补跑`),
  ];
  assert.equal(detectRunningRound(lines), null, '手动停了就是这一轮的终点');

  // 反向保护：只留中间态那两行（进程树正在被杀）→ 仍然算执行中，别提前收尾
  assert.ok(
    detectRunningRound(lines.slice(0, 3)),
    '只到「正在结束进程树」时轮次还没真的结束，仍要显示执行中',
  );
});

test('detectInterruptedRun：手动停止过的一轮，重启不许再补一条孤儿记录', () => {
  const lines = [
    D('20:47:00', '🚀 通宵养号 1221·20:47·养号 任务开始（超时预算 19380s）'),
    D('22:16:59', `⏹️ ${STOPPED_LABEL} 被手动停止：这一轮不算失败，也不再自动补跑`),
  ];
  // 这一轮已经正常写了 run 记录（A 机 2026-12-23-2047-901000.json）
  const runsToday = [{ jobId: 901000, label: STOPPED_LABEL, finishedAt: '2026-12-23T14:16:59.773Z', result: 'interrupted' }];
  const jobs = [{ id: 1, label: '养号 TikTok', time: '08:30', mode: 'warmup', enabled: false }];
  assert.equal(
    detectInterruptedRun({ lines, jobs, runsToday }),
    null,
    '手动停止是正常终态；补写 jobId=0 的孤儿记录会让首页同一个 20:47 出现两条',
  );
});