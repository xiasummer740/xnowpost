import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyFailure, failureLabel } from '../../src/failure-kind.js';

/**
 * 2026-12-09 真机日志原样摘取的失败文案。
 * 判定错一次的后果：用户以为号坏了去换号（白花钱），或者以为软件坏了白等。
 */

test('内核故障：真机上出现最多的形态都归到 kernel', () => {
  const cases = [
    '环境 TK12 的浏览器进程起来了，但页面 150 秒都没就绪（已清理残留进程并重开过一次；这一轮跳过它，下一轮会重新开）。',
    '❌ 自动发布失败: 无法打开浏览器环境 TK12: LAUNCH_FAILED: Timeout 180000ms exceeded',
    'Failed to launch the browser process: code=1',
    'Browser for "INS01" is still starting',
    '❌ 异常: 环境 INS01 的浏览器进程起来了，但页面 150 秒都没就绪',
    'read ECONNRESET',
    'page.goto: Page.goto: Timeout 60000ms exceeded',
  ];
  for (const c of cases) assert.equal(classifyFailure(c).kind, 'kernel', c);
  assert.equal(failureLabel(cases[0]), '内核故障，不是账号问题');
});

test('代理不通单独一类：不能让人以为号被封', () => {
  const cases = [
    '代理 1082 不通（等了 120 秒仍未就绪）：ProxyUnreachable —— 代理内核挂了，这一轮跳过它',
    'Launch failed: ProxyUnreachable',
  ];
  for (const c of cases) assert.equal(classifyFailure(c).kind, 'proxy', c);
  assert.equal(failureLabel(cases[0]), '代理不通，不是账号问题');
});

test('账号本身的问题：登录态/封禁/验证才算', () => {
  const cases = [
    '账号已被平台封禁/需验证',
    '未登录',
    '🔐 INS01 已登录（2 个 session cookie）→ 但页面 150 秒都没就绪',
    '人机验证没通过',
  ];
  // 最后一条故意带内核特征：内核关键词优先级更高，这类「已登录但内核起不来」必须归 kernel
  assert.equal(classifyFailure(cases[0]).kind, 'account');
  assert.equal(classifyFailure(cases[1]).kind, 'account');
  assert.equal(classifyFailure(cases[3]).kind, 'account');
  assert.equal(classifyFailure(cases[2]).kind, 'kernel', '已登录 + 内核故障 = 内核问题，别误导用户去查号');
});

test('生成环节：素材/TTS/ffmpeg 这类不算账号也不是内核', () => {
  assert.equal(classifyFailure('spawnSync edge-tts ETIMEDOUT').kind, 'engine');
  assert.equal(classifyFailure('数据不足（分析页只有「--」占位）').kind, 'engine');
  assert.equal(classifyFailure('ffmpeg 合成失败').kind, 'engine');
});

test('认不出就闭嘴：不返回空标签也不硬套一个类别', () => {
  for (const t of ['', null, undefined, '退出码 1', '有些奇怪的事情发生了']) {
    const r = classifyFailure(t);
    assert.equal(r.kind, 'unknown');
    assert.equal(r.label, '');
    assert.equal(failureLabel(t), '');
  }
});
