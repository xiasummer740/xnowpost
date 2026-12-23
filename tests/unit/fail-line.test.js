import test from 'node:test';
import assert from 'node:assert/strict';
import { pickFailLine, describeExit } from '../../src/fail-line.js';
import { isBalanceFailure } from '../../src/engine/api-errors.js';

/**
 * 2026-12-09 真机日志（scheduler-2026-12-09.log）：
 * 用户看到的最后一个失败原因永远只有「退出码 1」，真实原因在上一行。
 * 这两条是当天原样摘出来的，测试里不能改写成更漂亮的说法。
 */

test('pickFailLine：抓子进程最后一条 ❌ 行当主因', () => {
  let cur = '';
  cur = pickFailLine('📋 TK12 启动失败现场：等了 151s，tabs=HTTP 409', cur);
  assert.equal(cur, '', '没有 ❌ 的行不该被当成原因');
  cur = pickFailLine('❌ 自动发布失败: 无法打开浏览器环境 TK12：页面 150 秒都没就绪', cur);
  assert.equal(cur, '自动发布失败: 无法打开浏览器环境 TK12：页面 150 秒都没就绪');
});

test('pickFailLine：后一条覆盖前一条（一个子进程处理多个号时取最后失败的那个）', () => {
  let cur = pickFailLine('❌ 账号 03 失败：页面没就绪', '');
  cur = pickFailLine('❌ 账号 07 失败：翻页推不动', cur);
  assert.equal(cur, '账号 07 失败：翻页推不动');
});

test('pickFailLine：带时间戳前缀的行也认（调度器转发时是这种形状）', () => {
  const got = pickFailLine('[2026-12-09 17:24:21] ❌ 自动发布失败: 无法打开浏览器环境 INS01', '');
  assert.equal(got, '自动发布失败: 无法打开浏览器环境 INS01');
});

test('pickFailLine：太短的「❌ 失败」不采纳，宁可退回退出码', () => {
  assert.equal(pickFailLine('❌ 失败', ''), '');
  assert.equal(pickFailLine('❌ 挂', 'prev'), 'prev');
});

test('pickFailLine：超长行截断到 160 字，别把日志糊满', () => {
  const long = '❌ 自动发布失败: ' + 'a'.repeat(400);
  const got = pickFailLine(long, '');
  assert.equal(got.length, 161, '160 字 + 省略号');
  assert.ok(got.endsWith('…'));
});

test('pickFailLine：✅ / ⚠️ / 普通行都不算失败原因', () => {
  let cur = '既有原因';
  for (const l of ['✅ 账号 01 完成', '⚠️ 未确认公开', '正常输出一行', '', null, undefined]) {
    cur = pickFailLine(l, cur);
    assert.equal(cur, '既有原因');
  }
});

test('describeExit：有主因就带上，没有才只写退出码', () => {
  assert.equal(describeExit(1, '自动发布失败: 无法打开浏览器环境 TK12'), '退出码 1：自动发布失败: 无法打开浏览器环境 TK12');
  assert.equal(describeExit(1, ''), '退出码 1', '没有主因时至少说明是脚本自己退的');
  assert.equal(describeExit(4294967295, ''), '退出码 4294967295', 'Windows 被杀的真实码也要原样出来');
});

/**
 * 2026-12-09 真机原文（scheduler-2026-12-09.log 1134 → 1135），复审抓出来的反例。
 * 这条序列如果取「最后一条 ❌」，用户看到的会是「重试 3 次后仍失败」——比退出码好一点，
 * 但真因（TK16 页面 150 秒没就绪）被丢了。
 */
test('pickFailLine：空话汇总行不许盖掉上一条真因（真机 1134/1135 序列）', () => {
  let cur = '';
  cur = pickFailLine('[2026-12-09 02:36:41] ❌ 自动发布失败: 无法打开浏览器环境 TK16: 环境 TK16 的浏览器进程起来了，但页面 150 秒都没就绪（已清理残留进程并重开过一次；这一轮跳过它，下一轮会重新开）。', cur);
  const real = cur;
  cur = pickFailLine('[2026-12-09 02:36:41] ❌ 重试 3 次后仍失败', cur);
  assert.equal(cur, real, '「重试 3 次后仍失败」没有任何细节，不能顶掉上面那条');
});

test('pickFailLine：只有空话可捡时还是捡它（比什么都不给强）', () => {
  assert.equal(pickFailLine('❌ 重试 3 次后仍失败', ''), '重试 3 次后仍失败');
});

test('pickFailLine：两条都有细节时，后一条覆盖（那是更晚发生的事）', () => {
  const a = pickFailLine('❌ 环境 TK01 的页面 150 秒都没就绪', '');
  const b = pickFailLine('❌ 环境 TK02 代理 1082 不通', a);
  assert.equal(b, '环境 TK02 代理 1082 不通');
});

/**
 * 2026-12-21 04:08 真机（scheduler-2026-12-21.log L1598-L1604），原样三行。
 * 修复前这三行里没有一条命中白名单，②③把①顶掉，reason 只剩「结束但不完整：失败环节 视频」，
 * 调度器 isBalanceFailure 认不出欠费 —— 于是 TK11..TK56 共 44 个号挨个重撞一遍，
 * 每个都新开浏览器、白发 2 次接口请求、留一个失败目录，还各发一条 Telegram 告警。
 */
test('pickFailLine：欠费那行不许被后面的空话顶掉（真机 04:08 三行序列）', () => {
  let cur = '';
  cur = pickFailLine('[2026-12-21 04:08:07] ⚠️ API 调用失败（第1次）: 402 Insufficient Balance，1000ms 后重试...', cur);
  assert.equal(cur, '', '⚠️ 行不是失败行');
  cur = pickFailLine('[2026-12-21 04:08:11] ❌ 视频流程失败: 402 Insufficient Balance (request_id: 271b50c6-f6e9-4682-b472-82ff09347721)', cur);
  const real = cur;
  assert.match(real, /Insufficient Balance/);
  cur = pickFailLine('[2026-12-21 04:08:11] ❌ 视频流程失败，跳过自动发布（没有可发布的 mp4）', cur);
  assert.equal(cur, real, '「跳过自动发布」是后果，不是原因');
  cur = pickFailLine('[2026-12-21 04:08:11] ❌ 结束但不完整：失败环节 视频 📁 C:\\XNOWPost-data\\output\\2026-12-21\\am_0408', cur);
  assert.equal(cur, real, '收尾汇总行也不许顶掉欠费');
});

test('整条链路：欠费那轮拼出来的 reason 必须让批量侧认得出「收手」', () => {
  const failLine = pickFailLine('❌ 视频流程失败: 402 Insufficient Balance (request_id: 271b50c6)', '');
  const reason = describeExit(1, failLine);
  assert.equal(reason, '退出码 1：视频流程失败: 402 Insufficient Balance (request_id: 271b50c6)');
  assert.equal(isBalanceFailure(reason), true, '认不出就说明熔断是死的：剩下几十个号会挨个重撞');
  // 反例守住：真·网络抖动不许被误判成欠费（那会白白中止一整轮）
  assert.equal(isBalanceFailure(describeExit(1, pickFailLine('❌ 无法打开浏览器环境 TK12：页面 150 秒都没就绪', ''))), false);
});
