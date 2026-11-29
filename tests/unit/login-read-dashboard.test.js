import test from 'node:test';
import assert from 'node:assert/strict';
import { readDashboard, isUsableSnapshot } from '../../src/collector/scrapers/login.js';

// 2026-11-03 事故现场（logs/scheduler-2026-11-03.log L1749）：
// TK02 起来 9 秒、刚打完 `📡 tiktok: 开始采集...` 就抛
// `Cannot read properties of undefined (reading 'url')` —— 连 `📋 页面 N 行` 都没打，
// 说明死在 readDashboard() 里：foxpw.evaluate() 是 `d?.result`，FoxProfile 的
// /page/evaluate 响应里没有 result 时返回 undefined，下一行 raw.url 立刻炸。
// 口径：一次空读 ≠ 页面结构变了 —— 先重试一次；两次都空才抛「页面读取为空」。

const GOOD = {
  url: 'https://www.tiktok.com/tiktokstudio/analytics',
  title: 'TikTok Studio',
  lines: ['Last 7 days', 'Overview', 'Content', 'Viewers', 'Followers'],
  text: 'Last 7 days\nOverview\nContent',
};

/** 假 page：按队列依次返回 evaluate 结果（Error 实例表示抛错） */
function fakePage(queue) {
  const calls = { evaluate: 0, wait: 0 };
  const page = {
    async evaluate() {
      const next = queue.shift();
      calls.evaluate++;
      if (next instanceof Error) throw next;
      return next;
    },
    async waitForTimeout() { calls.wait++; },
  };
  return { page, calls };
}

// 被测模块自己会打重试日志；node:test 下和 stdout 序列化交错容易出乱码，统一收走
async function muteConsoleAsync(fn) {
  const orig = console.log;
  const lines = [];
  console.log = (...a) => lines.push(a.join(' '));
  try {
    const result = await fn();
    return { result, lines };
  } finally {
    console.log = orig;
  }
}

test('isUsableSnapshot：undefined / null / 非对象 / lines 不是数组 → 不可用', () => {
  for (const bad of [undefined, null, '', 0, 'abc', {}, { lines: null }, { lines: 'x' }]) {
    assert.equal(isUsableSnapshot(bad), false, `应判不可用: ${JSON.stringify(bad)}`);
  }
  assert.equal(isUsableSnapshot(GOOD), true);
});

test('evaluate 第一次 undefined、第二次正常 → 重试后成功，不抛错', async () => {
  const { page, calls } = fakePage([undefined, GOOD]);
  const { result, lines } = await muteConsoleAsync(() => readDashboard(page, 'TikTok', { retryDelayMs: 1 }));
  assert.equal(result.url, GOOD.url);
  assert.equal(result.lines.length, GOOD.lines.length);
  assert.equal(calls.evaluate, 2, '必须真的重试了一次');
  assert.equal(calls.wait, 1, '重试前应等待一次（给页面跳转的时间）');
  assert.ok(lines.some((l) => l.includes('页面读取为空')), '日志要说清是重试，不是结构变化');
});

test('两次都 undefined → 抛出带「页面读取为空」的人话，且不是 TypeError', async () => {
  const { page, calls } = fakePage([undefined, undefined]);
  await assert.rejects(
    () => muteConsoleAsync(() => readDashboard(page, 'TikTok', { retryDelayMs: 1 })),
    (err) => {
      assert.equal(err.name, 'Error');
      assert.match(err.message, /页面读取为空/);
      assert.match(err.message, /TikTok/);
      assert.doesNotMatch(err.message, /Cannot read properties of undefined/);
      return true;
    },
  );
  assert.equal(calls.evaluate, 2, '默认只重试一次，不能无限重试');
});

test('evaluate 抛错一次后成功 → 照样返回快照（抛错也当空读处理）', async () => {
  const { page, calls } = fakePage([new Error('Browser is still starting'), GOOD]);
  const { result } = await muteConsoleAsync(() => readDashboard(page, 'TikTok', { retryDelayMs: 1 }));
  assert.equal(result.url, GOOD.url);
  assert.equal(calls.evaluate, 2);
});

test('两次都抛错 → 错误信息里带上原始原因（便于区分 503 / 跳转 / 脚本报错）', async () => {
  const { page } = fakePage([new Error('503 Service Unavailable'), new Error('503 Service Unavailable')]);
  await assert.rejects(
    () => muteConsoleAsync(() => readDashboard(page, 'TikTok', { retryDelayMs: 1 })),
    (err) => {
      assert.match(err.message, /页面读取为空/);
      assert.match(err.message, /503 Service Unavailable/);
      return true;
    },
  );
});

test('正常页面只 evaluate 一次（不能给每个号凭空加 1.5 秒）', async () => {
  const { page, calls } = fakePage([GOOD]);
  const { result } = await muteConsoleAsync(() => readDashboard(page, 'TikTok'));
  assert.equal(result.url, GOOD.url);
  assert.equal(calls.evaluate, 1);
  assert.equal(calls.wait, 0);
});

test('retries:0 时一次空读即抛错（给测试/特殊场景留开关）', async () => {
  const { page, calls } = fakePage([undefined, GOOD]);
  await assert.rejects(
    () => muteConsoleAsync(() => readDashboard(page, 'TikTok', { retries: 0 })),
    /页面读取为空/,
  );
  assert.equal(calls.evaluate, 1);
});

test('页面真的空（lines 只有 1 行）仍走原来的「页面内容为空」判定，不被重试吞掉', async () => {
  const { page } = fakePage([{ url: 'https://x.test', title: '', lines: ['loading'], text: 'loading' }]);
  await assert.rejects(
    () => muteConsoleAsync(() => readDashboard(page, 'TikTok', { retryDelayMs: 1 })),
    /页面内容为空/,
  );
});

test('未登录页面照样抛「未登录」，重试逻辑不影响登录判定', async () => {
  const loginPage = {
    url: 'https://www.tiktok.com/login',
    title: 'Log in',
    lines: ['Log in', 'Sign up', 'Continue with Google'],
    text: 'Log in',
  };
  const { page } = fakePage([loginPage]);
  await assert.rejects(
    () => muteConsoleAsync(() => readDashboard(page, 'TikTok', { retryDelayMs: 1 })),
    /未登录/,
  );
});
