import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import {
  DEFAULT_PERSONAS,
  DEFAULT_BANNED,
  DEFAULT_PROFILE_PROMPT,
  DEFAULT_PROFILE_CONFIG,
  normalizeProfileConfig,
  readProfileConfig,
  writeProfileConfig,
  fillProfilePrompt,
} from '../../src/profile-config.js';

function tmpFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-'));
  return path.join(dir, 'profile-config.json');
}

test('出厂：12 个原型 / 17 个禁用词 / prompt 带占位符', () => {
  assert.equal(DEFAULT_PERSONAS.length, 12);
  assert.equal(DEFAULT_BANNED.length, 17);
  for (const ph of ['{business}', '{count}', '{suggested}', '{banned}', '{bioMin}', '{bioMax}']) {
    assert.ok(DEFAULT_PROFILE_PROMPT.includes(ph), `prompt 里要有 ${ph}`);
  }
});

test('normalize：没传 → 全用出厂', () => {
  const c = normalizeProfileConfig({});
  assert.deepEqual(c.personas, DEFAULT_PERSONAS);
  assert.deepEqual(c.bannedWords, DEFAULT_BANNED);
  assert.equal(c.promptTemplate, DEFAULT_PROFILE_PROMPT);
});

test('禁用词：传空数组 = 真的不要禁用词（不是回退出厂）', () => {
  const c = normalizeProfileConfig({ bannedWords: [] });
  assert.deepEqual(c.bannedWords, []);
});

test('禁用词：字符串（换行/逗号分隔）也认，去重去空', () => {
  const c = normalizeProfileConfig({ bannedWords: '最棒\n第一，最好\n最棒\n\n' });
  assert.deepEqual(c.bannedWords, ['最棒', '第一', '最好']);
});

test('原型：缺 key/label 的条目丢掉，年龄区间写反的自动对调', () => {
  const c = normalizeProfileConfig({
    personas: [
      { key: 'a', label: 'A 型', age: [40, 30], angle: 'x', nameStyle: 'y' },
      { key: '', label: '没 key' },
      { key: 'b' },
      null,
    ],
  });
  assert.equal(c.personas.length, 1);
  assert.deepEqual(c.personas[0].age, [30, 40]);
});

test('原型：整张表被清空 → 回落出厂（不能让生成一条都挑不出人）', () => {
  assert.deepEqual(normalizeProfileConfig({ personas: [] }).personas, DEFAULT_PERSONAS);
});

test('占位符替换：认得的换掉，不认识的留着', () => {
  const s = fillProfilePrompt('A {business} B {nope}', { business: '卖茶' });
  assert.equal(s, 'A 卖茶 B {nope}');
});

test('读写：只存改过的字段，没改的不落盘（出厂更新还能生效）', () => {
  const f = tmpFile();
  writeProfileConfig({ bannedWords: ['最棒'] }, f);
  const disk = fs.readJsonSync(f);
  assert.deepEqual(disk, { bannedWords: ['最棒'] }, '只该写 bannedWords 一个键');
  assert.equal(readProfileConfig(f).bannedWords.length, 1);

  writeProfileConfig(DEFAULT_PROFILE_CONFIG, f);
  assert.deepEqual(fs.readJsonSync(f), {}, '与出厂一致 → 文件清空');
});

test('坏文件：读出来是出厂配置（生成照常能点）', () => {
  const f = tmpFile();
  fs.writeFileSync(f, '{坏', 'utf8');
  assert.deepEqual(readProfileConfig(f).personas, DEFAULT_PERSONAS);
});

test('没存过文件：读出来是出厂配置', () => {
  assert.equal(readProfileConfig(tmpFile()).promptTemplate, DEFAULT_PROFILE_PROMPT);
});

test('不传 file 时走数据目录（默认路径这条路也要能读能写）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-env-'));
  const prev = process.env.XNOWPOST_DATA_DIR;
  process.env.XNOWPOST_DATA_DIR = dir;
  try {
    writeProfileConfig({ bannedWords: ['最棒'] });
    assert.deepEqual(readProfileConfig().bannedWords, ['最棒']);
  } finally {
    if (prev === undefined) delete process.env.XNOWPOST_DATA_DIR;
    else process.env.XNOWPOST_DATA_DIR = prev;
  }
});

test('改过原型 key 之后，兜底生成不会整批塌到第一个人（复审 P1）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-run-'));
  const prev = process.env.XNOWPOST_DATA_DIR;
  process.env.XNOWPOST_DATA_DIR = dir;
  try {
    writeProfileConfig({
      personas: [
        { key: 'boss2', label: '新老板', age: [30, 45], angle: '自己开店', nameStyle: '本名' },
        { key: 'clerk2', label: '新店员', age: [22, 30], angle: '店里帮忙', nameStyle: '年轻名' },
      ],
    });
    const { presetProfiles, reloadProfileConfig } = await import('../../src/profile-gen.js');
    reloadProfileConfig();
    // 「卖茶」这个业务在行业预设里认不出，走通用池 —— 池里的 key 全是出厂那套，
    // 跟用户改名后的 key 一个都对不上，这里要能退回整池轮着来，而不是塌到 personas[0]
    const list = presetProfiles({ business: '卖茶' }, 4);
    assert.ok(list.length >= 2, '要能生成出来');
    const types = new Set(list.map((p) => p.personaType));
    assert.deepEqual([...types].sort(), ['boss2', 'clerk2'], '两个原型都要轮到');
  } finally {
    if (prev === undefined) delete process.env.XNOWPOST_DATA_DIR;
    else process.env.XNOWPOST_DATA_DIR = prev;
  }
});
