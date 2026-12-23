/**
 * YouTube Studio 渲染等待（2026-12-10 修「页面内容为空 / 采不到数据」）。
 *
 * 事故两条，都是同一处判断惹的：
 *
 * ① 第一版：goto 完死等 6 秒就读 → 只够骨架屏，报「YouTube 页面内容为空」。
 * ② 第二版：改成轮询到 `innerText` 有 ≥3 行 → **导航栏一出就有 18 行**，
 *    阈值立刻满足，数据卡片还没渲染就读了。23:57 真机抓到的样本正是这样：
 *    `["频道信息中心","跳过导航","问问 Studio","创建","我的频道","夏天","信息中心","内容",…]`
 *    频道是登录着的（有「我的频道」「夏天」），但一个指标都没有。
 *
 * 现在：行数够 **且** 出现 ≥2 个指标词，才算渲染好。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { waitForStudioContent, hasStudioData } from '../../src/collector/scrapers/youtube.js';

/** 按帧序列返回快照的假 page；`Error` 表示这一轮 evaluate 抛了（页面正在跳转） */
function fakePage(frames) {
  let calls = 0;
  return {
    get calls() {
      return calls;
    },
    async evaluate() {
      const f = frames[Math.min(calls, frames.length - 1)];
      calls += 1;
      if (f instanceof Error) throw f;
      return f;
    },
    async waitForTimeout() {},
  };
}

/** 数据卡片渲染出来了 */
const OK = (lines = 30) => ({
  url: 'https://studio.youtube.com/channel/UC1',
  lines,
  text: '频道信息中心\n我的频道\n夏天\n订阅者\n1,234\n观看次数\n56,789\n点赞\n321',
});

/** 只有导航栏，数据区还没出来（23:57 真机样本） */
const NAV_ONLY = (lines = 18) => ({
  url: 'https://studio.youtube.com/',
  lines,
  text: '频道信息中心\n跳过导航\n问问 Studio\n创建\n我的频道\n夏天\n信息中心\n内容\n数据洞察\n社区\n字幕\n内容检测\n创收\n自定义\n音频库\n设置\n发送反馈\n频道信息中心',
});

test('hasStudioData：只有导航栏（18 行）不算有数据 —— 这是第二次翻车的原因', () => {
  assert.equal(hasStudioData(NAV_ONLY().text), false);
});

test('hasStudioData：出现「订阅者 + 观看次数」才算', () => {
  assert.equal(hasStudioData(OK().text), true);
});

test('hasStudioData：只命中一个词也不认（可能是别的界面残留）', () => {
  assert.equal(hasStudioData('订阅者\n'), false);
});

test('hasStudioData：空 / undefined 不炸', () => {
  assert.equal(hasStudioData(''), false);
  assert.equal(hasStudioData(undefined), false);
  assert.equal(hasStudioData(null), false);
});

test('页面一上来就有数据：立刻返回，不多等', async () => {
  const page = fakePage([OK()]);
  const r = await waitForStudioContent(page, { timeoutMs: 2000, intervalMs: 10 });
  assert.equal(r.ok, true);
  assert.equal(r.redirectToLogin, false);
  assert.equal(page.calls, 1, '够条件就该停，反复读页面是白烧时间');
});

test('导航栏先出来（18 行）→ 不能就此收工，要等数据卡片', async () => {
  const page = fakePage([NAV_ONLY(), NAV_ONLY(), OK()]);
  const r = await waitForStudioContent(page, { timeoutMs: 3000, intervalMs: 10 });
  assert.equal(r.ok, true, '第三轮才有数据，不能在前两轮返回');
  assert.equal(page.calls, 3);
});

test('evaluate 抛错（页面正在跳转）不终止等待，下一轮继续读', async () => {
  const page = fakePage([new Error('Execution context was destroyed'), NAV_ONLY(), OK()]);
  const r = await waitForStudioContent(page, { timeoutMs: 3000, intervalMs: 10 });
  assert.equal(r.ok, true);
  assert.equal(page.calls, 3);
});

test('被踢到 Google 登录页：立刻收工，交回 readDashboard 报「未登录」', async () => {
  const page = fakePage([{ url: 'https://accounts.google.com/signin', lines: 40, text: '登录' }]);
  const r = await waitForStudioContent(page, { timeoutMs: 5000, intervalMs: 10 });
  assert.equal(r.ok, true);
  assert.equal(r.redirectToLogin, true);
  assert.equal(page.calls, 1, '登录页等不出数据，不该继续烧 60 秒');
});

test('一直只有导航栏到超时：返回 ok=false 并带上最后看到的行数/URL', async () => {
  const page = fakePage([NAV_ONLY()]);
  const r = await waitForStudioContent(page, { timeoutMs: 60, intervalMs: 10 });
  assert.equal(r.ok, false);
  assert.equal(r.lines, 18);
  assert.equal(r.url, 'https://studio.youtube.com/');
});

test('超时后仍把控制权交回调用方（不抛错），由 readDashboard 统一判定', async () => {
  const page = fakePage([NAV_ONLY(0)]);
  await assert.doesNotReject(() => waitForStudioContent(page, { timeoutMs: 50, intervalMs: 10 }));
});
