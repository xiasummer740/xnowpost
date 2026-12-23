/**
 * `checkCopyRisk()` 的单测。
 *
 * 样本用的是**真实被撤的标题**（2026-12-21 当天，TikTok 发布后 2 小时内被平台撤下的那几条），
 * 不是编的例子。它们必须命中 —— 否则这个预检等于没装。
 *
 * 另外几条「正常文案不许报」的断言同样重要：误报会逼着人去改本来没问题的文案，
 * 报得越多越没人看，这个功能就死了。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { checkCopyRisk, copyRiskLine } from '../../src/publisher/copy-guard.js';
import { publishOneItem } from '../../src/publisher/publish-one.js';

// 当天真实标题（中文 + 英文各 3 条），发布时都报「已公开」，2 小时后被撤
const REMOVED = [
  '冲杯咖啡的功夫，曝光涨了 3 倍？',
  '3x exposure while brewing coffee?',
  '冲咖啡的15秒，我顺手让账号涨了2000播放',
  '15s coffee break, 2k more views on my account',
  '3招让播放翻倍，第2个我藏了半年',
  '3 tips to double views, #2 I hid for months',
];

test('真实被撤的标题：中文 3 条全部要报 warn', () => {
  for (const t of ['冲杯咖啡的功夫，曝光涨了 3 倍？', '冲咖啡的15秒，我顺手让账号涨了2000播放', '3招让播放翻倍，第2个我藏了半年']) {
    const r = checkCopyRisk(t);
    assert.equal(r.level, 'warn', `该报没报：${t}`);
    assert.ok(r.hits.length > 0);
    assert.match(r.advice, /涨数据承诺/);
  }
});

test('真实被撤的标题：英文侧命中 "3x exposure" / "double views"', () => {
  assert.equal(checkCopyRisk('3x exposure while brewing coffee?').level, 'warn');
  assert.equal(checkCopyRisk('3 tips to double views, #2 I hid for months').level, 'warn');
  // "2k more views" 这种没有 x/倍 的写法规则抓不到 —— 如实记录，别假装覆盖面很广
  assert.equal(checkCopyRisk('15s coffee break, 2k more views on my account').level, 'ok');
});

test('正常文案不许误报', () => {
  for (const t of [
    '今天冲了一杯手冲，记录一下风味',
    '新的一天，从咖啡香气开始',
    '记录账号的第 100 条日常',
    '',
    '   ',
  ]) {
    assert.equal(checkCopyRisk(t).level, 'ok', `误报：${JSON.stringify(t)}`);
  }
});

test('报价 / 站外引流 / 诱导话术各自能命中', () => {
  assert.equal(checkCopyRisk('0.03 元起，量大从优').level, 'warn');
  assert.match(checkCopyRisk('0.03 元起，量大从优').advice, /报价\/变现/);
  assert.match(checkCopyRisk('想学的加微信 xnow2024').advice, /站外引流/);
  assert.match(checkCopyRisk('限时三天，名额有限').advice, /诱导\/绝对化/);
});

test('同一条规则命中多次只报一次（别把「涨粉」数三遍）', () => {
  const r = checkCopyRisk('涨粉 涨粉 涨粉 涨粉');
  assert.equal(r.hits.length, 1);
});

test('copyRiskLine：没问题时返回空串，调用方直接不打印', () => {
  assert.equal(copyRiskLine('今天冲了一杯手冲，记录一下风味'), '');
  assert.match(copyRiskLine('账号涨了2000播放'), /文案风险/);
});

test('publishOneItem：命中风险只打一条 warn，发布结果一点不变', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'copy-guard-'));
  fs.writeFileSync(path.join(dir, 'video.mp4'), 'v');
  const logs = [];
  try {
    const r = await publishOneItem({
      item: { path: dir, title: '冲咖啡的15秒，我顺手让账号涨了2000播放' },
      envId: 'YT01',
      platform: 'youtube',
      log: (level, msg) => logs.push(`${level}:${msg}`),
      deps: {
        getAdapter: () => ({ platform: 'youtube' }),
        runPublishPipeline: async () => ({ confirmed: true, url: 'https://youtu.be/x', reason: '' }),
      },
    });
    // 关键：预检不许改变返回结果
    assert.deepEqual(r, { ok: true, url: 'https://youtu.be/x' });
    assert.ok(
      logs.some((l) => l.startsWith('warn:') && l.includes('文案风险')),
      `没打出文案风险警告，实际日志：${JSON.stringify(logs)}`
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
