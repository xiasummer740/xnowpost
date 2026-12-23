/**
 * 文案填写校验（captionFits / splitCaption）
 *
 * 起因：2026-12-17 夜里 27 个号「已点 Post、页面提示 Video published，但确认环节认不出本条」，
 * 根子是非交互会话里剪贴板粘贴被截断（201/254）或慢速输入超填（281/264），
 * 而旧代码只打一行「文案可能不完整」就继续发布。这两个纯函数是「填不准就不发」的判据。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { captionFits, splitCaption } from '../../src/publisher/clipboard.js';

test('captionFits: 字数正好算填准', () => {
  assert.equal(captionFits(254, 254), true);
});

test('captionFits: 容差是 ±max(2, 2%)，254 字下 ±5 字（吸收换行/尾部空白差异）', () => {
  assert.equal(captionFits(249, 254), true);    // 少 5 字：边界内
  assert.equal(captionFits(259, 254), true);    // 多 5 字：边界内
  assert.equal(captionFits(250, 254), true);
});

test('captionFits: 丢掉整个话题标签就判不合格（复审反例 246/254 丢 #aigc）', () => {
  assert.equal(captionFits(246, 254), false);
});

test('captionFits: 短文案（20 字）也留 2 字容差', () => {
  assert.equal(captionFits(18, 20), true);
  assert.equal(captionFits(17, 20), false);
});

test('captionFits: 少 21% 判为没填准（夜里实测 201/254）', () => {
  assert.equal(captionFits(201, 254), false);
});

test('captionFits: 超 6% 也判为没填准（慢速输入超填，实测 281/264）', () => {
  assert.equal(captionFits(281, 264), false);
});

test('captionFits: 目标为空时不拦', () => {
  assert.equal(captionFits(0, 0), true);
});

test('splitCaption: 三段拼起来与原文完全一致', () => {
  const text = '中文标题在这里\n\nEnglish subtitle goes here\n\n#tag1 #tag2 #tag3';
  const segs = splitCaption(text, 3);
  assert.equal(segs.join(''), text);
  assert.ok(segs.length >= 2, `应切成多段，实际 ${segs.length} 段`);
});

test('splitCaption: 短文案不切', () => {
  assert.deepEqual(splitCaption('#一个人做 #小生意', 3), ['#一个人做 #小生意']);
});

test('splitCaption: 尽量在空白处断开，不把话题标签切成两半', () => {
  const text = '第一段文字比较长一些用来凑长度 #标签一 #标签二 第二段文字也不短 #标签三';
  const segs = splitCaption(text, 2);
  assert.equal(segs.join(''), text);
  for (const seg of segs.slice(0, -1)) {
    assert.ok(!/#$/.test(seg), `不该把标签开头的 # 留在段尾：${seg}`);
  }
});

test('splitCaption: 没有空白的长串也能切完，不丢字', () => {
  const text = 'a'.repeat(100);
  const segs = splitCaption(text, 3);
  assert.equal(segs.join(''), text);
  assert.equal(segs.length, 3);
});
