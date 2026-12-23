import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import {
  DEFAULT_ASSISTANT_PROMPT,
  DEFAULT_ASSISTANT_HINTS,
  normalizeAssistantConfig,
  readAssistantConfig,
  writeAssistantConfig,
  fillAssistantPrompt,
} from '../../src/assistant-config.js';

function tmpFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-'));
  return path.join(dir, 'assistant-config.json');
}

test('出厂：提示词带 4 个占位符，示例提问 10 条', () => {
  for (const ph of ['{today}', '{appVersion}', '{modelLine}', '{memBlock}']) {
    assert.ok(DEFAULT_ASSISTANT_PROMPT.includes(ph), `提示词里要有 ${ph}`);
  }
  assert.equal(DEFAULT_ASSISTANT_HINTS.length, 10);
});

test('出厂提示词里留着改造前的关键口径（不是被截断的半截话）', () => {
  // 老代码里这几句是助手的底线，搬进模板时最容易漏
  assert.ok(DEFAULT_ASSISTANT_PROMPT.includes('不许把"已启动"说成"已发布"'));
  assert.ok(DEFAULT_ASSISTANT_PROMPT.includes('各平台是**完全分开**的'));
  assert.ok(DEFAULT_ASSISTANT_PROMPT.includes('用 remember 记下来'));
});

test('示例提问：传空数组 = 真的清空（用户就是不想看这些按钮）', () => {
  assert.deepEqual(normalizeAssistantConfig({ hints: [] }).hints, []);
});

test('示例提问：字符串按行拆、去空、最多 24 条', () => {
  const many = Array.from({ length: 30 }, (_, i) => `问题 ${i + 1}`).join('\n');
  const c = normalizeAssistantConfig({ hints: many });
  assert.equal(c.hints.length, 24);
  assert.equal(normalizeAssistantConfig({ hints: 'A\n\nB\n' }).hints.length, 2);
});

test('提示词：空串回落出厂（不能真的把助手变成哑巴）', () => {
  assert.equal(normalizeAssistantConfig({ systemPrompt: '   ' }).systemPrompt, DEFAULT_ASSISTANT_PROMPT);
});

test('读写：只存改过的字段', () => {
  const f = tmpFile();
  writeAssistantConfig({ systemPrompt: '你是我的助手 {today}' }, f);
  assert.deepEqual(fs.readJsonSync(f), { systemPrompt: '你是我的助手 {today}' });
  assert.equal(readAssistantConfig(f).systemPrompt, '你是我的助手 {today}');

  writeAssistantConfig({ systemPrompt: DEFAULT_ASSISTANT_PROMPT, hints: DEFAULT_ASSISTANT_HINTS }, f);
  assert.deepEqual(fs.readJsonSync(f), {}, '与出厂一致 → 文件清空');
});

test('坏文件：读出来是出厂配置（助手照常能用）', () => {
  const f = tmpFile();
  fs.writeFileSync(f, '不是 JSON', 'utf8');
  assert.equal(readAssistantConfig(f).systemPrompt, DEFAULT_ASSISTANT_PROMPT);
});

test('占位符替换：认得的换掉，不认识的留着', () => {
  assert.equal(fillAssistantPrompt('A {today} {nope}', { today: '12-17' }), 'A 12-17 {nope}');
});

test('不传 file 时走数据目录（默认路径这条路也要能读能写）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-env-'));
  const prev = process.env.XNOWPOST_DATA_DIR;
  process.env.XNOWPOST_DATA_DIR = dir;
  try {
    writeAssistantConfig({ systemPrompt: '默认路径 {today}' });
    assert.equal(readAssistantConfig().systemPrompt, '默认路径 {today}');
  } finally {
    if (prev === undefined) delete process.env.XNOWPOST_DATA_DIR;
    else process.env.XNOWPOST_DATA_DIR = prev;
  }
});
