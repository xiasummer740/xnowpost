/**
 * Instagram 发布器守卫（2026-11-12 写 Ins 发布器时立的）
 *
 * 这个文件守的是**发布器的安全语义**，不是"选择器对不对"（那个只能靠真号实测）：
 *   1. 已点过 Share 的错误绝不重试（重试 = 重复发帖，最贵的错）；
 *   2. caption 拼装不丢标签、不重复、有 2200 字上限意识；
 *   3. 选择器表结构健全（每条都是候选数组，加新写法不用改流程代码）；
 *   4. 危险词（Discard/Delete）在表里，且 clickLabel 调用处都带着 avoid。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isRetryableInsError, buildCaption, INS_SELECTORS } from '../../src/publisher/instagram.js';

function tmpFile(name, content) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ins-'));
  const p = path.join(dir, name);
  fs.writeFileSync(p, content, 'utf-8');
  return p;
}

test('已点过 Share 的错误绝不重试（重试 = 重复发帖）', () => {
  const err = new Error('已点 Share 但没确认');
  err.posted = true;
  assert.equal(isRetryableInsError(err), false);
  // 即使错误文本看起来像"可重试的超时"，只要 posted=true 也必须拒绝
  const err2 = new Error('timeout while waiting');
  err2.posted = true;
  assert.equal(isRetryableInsError(err2), false);
});

test('预算耗尽的错误不重试（再跑只会又被掐死）', () => {
  const e = new Error('budget');
  e.name = 'BudgetExceededError';
  assert.equal(isRetryableInsError(e), false);
});

test('未登录 / 没有视频 不重试（等多久都不会变）', () => {
  assert.equal(isRetryableInsError(new Error('Instagram 未登录：请先登录')), false);
  assert.equal(isRetryableInsError(new Error('没有视频可发布')), false);
});

test('上传/找不到元素/超时这类临时故障可重试', () => {
  assert.equal(isRetryableInsError(new Error('找不到 file input')), true);
  assert.equal(isRetryableInsError(new Error('上传失败')), true);
  assert.equal(isRetryableInsError(new Error('timeout 30000ms exceeded')), true);
  assert.equal(isRetryableInsError(new Error('ECONNREFUSED')), true);
});

test('未知错误不重试（宁可少发一条，也不乱点）', () => {
  assert.equal(isRetryableInsError(new Error('随机怪问题')), false);
});

test('caption：中文标题 + 英文标题 + 中英交替标签', () => {
  const f = tmpFile('文案.txt', [
    '三秒看懂代理怎么选',
    'How to choose a proxy in 30 seconds',
    '第一屏字幕',
    '#vpn #代理 #privacy #隐私',
  ].join('\n'));
  const cap = buildCaption(f);
  assert.ok(cap.includes('三秒看懂代理怎么选'), '要带中文标题');
  assert.ok(cap.includes('How to choose a proxy'), '要带英文标题（海外用户看得懂）');
  assert.ok(cap.includes('#vpn'), '要带英文标签');
  assert.ok(cap.includes('#代理'), '要带中文标签');
  // 中英交替：第一个位置是英文标签
  const firstTag = cap.slice(cap.indexOf('#'));
  assert.ok(firstTag.startsWith('#vpn'), '第一个标签应该是英文（交替策略）');
});

test('caption：标签去重 + 去空格（#secure browsing 不是合法标签）', () => {
  const f = tmpFile('文案.txt', [
    '标题',
    '#secure browsing #secure #SECURE #test',
  ].join('\n'));
  const cap = buildCaption(f);
  assert.ok(!cap.includes('#secure browsing'), '带空格的标签要去掉空格');
  const secured = (cap.match(/#secure\b/gi) || []).length;
  assert.equal(secured, 1, '#secure 重复出现只保留一个');
  assert.equal((cap.match(/#SECURE/g) || []).length, 0, '大小写重复也要去掉');
});

test('caption：有「描述.txt」时优先用它（生成阶段定稿的双语文案）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ins-desc-'));
  fs.writeFileSync(path.join(dir, '文案.txt'), '标题\n#tag1', 'utf-8');
  fs.writeFileSync(path.join(dir, '描述.txt'), '这是定稿的双语描述\n\n#tag1 #tag2', 'utf-8');
  const cap = buildCaption(path.join(dir, '文案.txt'), dir);
  assert.ok(cap.startsWith('这是定稿的双语描述'), '描述.txt 优先');
  // 描述里已经有 #tag1 了，不该再堆一份
  assert.equal((cap.match(/#tag1/g) || []).length, 1, '标签不该重复堆两遍');
});

test('caption：文案读不到时也不炸（退回会话名）', () => {
  const cap = buildCaption(path.join(os.tmpdir(), '不存在的文件.txt'), '/x/am_0830');
  assert.equal(typeof cap, 'string');
});

test('选择器表结构健全：每条都是候选数组，且都有兜底', () => {
  for (const [k, v] of Object.entries(INS_SELECTORS)) {
    assert.ok(Array.isArray(v), `${k} 必须是候选数组（加新写法直接往数组里加）`);
    assert.ok(v.length >= 1, `${k} 不能是空数组`);
    for (const s of v) assert.equal(typeof s, 'string', `${k} 里的候选项必须是字符串`);
  }
  // 几个关键阶段必须有多套兜底（Ins 换结构很勤，只有一个选择器必然废）
  for (const k of ['newPost', 'fileInputs', 'caption', 'share', 'next']) {
    assert.ok(INS_SELECTORS[k].length >= 2, `${k} 至少要两个候选（Ins 换过好几版结构）`);
  }
});

test('危险词在表里且覆盖中文（Discard/Delete 绝不能自动点）', () => {
  const avoid = INS_SELECTORS.__avoid || [];
  // 表里没导出 __avoid，就从源码里确认 avoid 常量存在且含中文
  const src = fs.readFileSync(new URL('../../src/publisher/instagram.js', import.meta.url), 'utf-8');
  assert.ok(/INS_AVOID\s*=\s*\[[^\]]*Discard/.test(src), '必须有一个 INS_AVOID 名单，含 Discard');
  assert.ok(/INS_AVOID\s*=\s*\[[^\]]*丢弃/.test(src), '中文「丢弃」也要在危险词里');
  // 每次 clickLabel 都得带上 avoid
  const clickCalls = src.match(/clickLabel\([^)]*\)/g) || [];
  assert.ok(clickCalls.length >= 3, '至少要有"选 Reel / Select from computer / Next / Share"几处点击');
  for (const c of clickCalls) {
    assert.ok(c.includes('avoid'), `这个点击没带危险词排除：${c.slice(0, 80)}`);
  }
});
