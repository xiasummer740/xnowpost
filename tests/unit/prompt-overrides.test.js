/**
 * 生成指令（提示词）用户覆盖层 —— 2026-12-10
 *
 * 老板口径：「视频生成的指令现在也是写死的，可以放在养号设置里一起，
 *   不用的用户也可以自定义配置，适应不同用户」
 *
 * 这套的核心约束只有两条，测试主要钉这两条：
 *   ① 出厂原文永远不被改（用户版是另存一份）
 *   ② 删掉用户版 = 立刻回到出厂原文
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs-extra';
import os from 'os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, '..', '..');

// 必须在 import prompt-overrides 之前把数据目录指到临时目录，
// 否则会往真实 %APPDATA%\xnowpost 写东西。
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'xnp-prompt-'));
const prevDataDir = process.env.XNOWPOST_DATA_DIR;
process.env.XNOWPOST_DATA_DIR = tmpRoot;

const mod = await import('../../src/prompt-overrides.js');
const {
  PROMPT_TYPES,
  promptOverridePath,
  readFactoryPrompt,
  readPromptOverride,
  writePromptOverride,
  resetPromptOverride,
  readPromptState,
  readAllPromptStates,
} = mod;

function cleanup() {
  if (prevDataDir === undefined) delete process.env.XNOWPOST_DATA_DIR;
  else process.env.XNOWPOST_DATA_DIR = prevDataDir;
  fs.removeSync(tmpRoot);
}
process.on('exit', cleanup);

test('PROMPT_TYPES：视频脚本 + 图文文案两项，文件名对得上', () => {
  assert.equal(PROMPT_TYPES.length, 2);
  const keys = PROMPT_TYPES.map((t) => t.key);
  assert.deepEqual(keys, ['video', 'post']);
  assert.equal(PROMPT_TYPES[0].file, 'content_video.txt');
  assert.equal(PROMPT_TYPES[1].file, 'content_post.txt');
});

test('出厂原文能读到，且带占位符（说明读的是真模板不是空串）', () => {
  const v = readFactoryPrompt('video');
  assert.ok(v.length > 1000, `视频模板太短：${v.length}`);
  assert.ok(v.includes('{SCENE_COUNT}'));

  const p = readFactoryPrompt('post');
  assert.ok(p.length > 1000, `图文模板太短：${p.length}`);
});

test('出厂原文就在安装目录（config/prompts），不在数据目录', () => {
  const factory = path.join(REPO, 'config', 'prompts', 'content_video.txt');
  assert.equal(fs.existsSync(factory), true);
});

test('process.resourcesPath 存在但里面没有 config 时，仍能回落到代码目录读到原文', () => {
  // 打包后主进程的 __dirname 在 app.asar 里，config 只在 app.asar.unpacked 下；
  // 这里模拟"回落路径也不存在"的极端情况，确认不会读到空串把界面搞白。
  const prev = process.resourcesPath;
  const fake = fs.mkdtempSync(path.join(os.tmpdir(), 'xnp-res-'));
  try {
    Object.defineProperty(process, 'resourcesPath', { value: fake, configurable: true });
    const v = readFactoryPrompt('video');
    assert.ok(v.length > 1000, '回落链断了：读不到出厂原文');
  } finally {
    Object.defineProperty(process, 'resourcesPath', { value: prev, configurable: true });
    fs.removeSync(fake);
  }
});

test('覆盖文件路径落在数据目录下 config/prompts/', () => {
  const p = promptOverridePath('video');
  assert.equal(p, path.join(tmpRoot, 'config', 'prompts', 'content_video.txt'));
  assert.equal(promptOverridePath('不存在'), '');
});

test('没改过时 readPromptOverride 返回空串（= 走出厂原文）', () => {
  assert.equal(readPromptOverride('video'), '');
  assert.equal(readPromptOverride('post'), '');
});

test('写入后能读回，且不留 .tmp 残留', () => {
  writePromptOverride('video', '# 我的自定义指令\n只讲咖啡。');
  assert.equal(readPromptOverride('video'), '# 我的自定义指令\n只讲咖啡。');
  assert.equal(fs.existsSync(`${promptOverridePath('video')}.tmp`), false);
});

test('写入会自动建目录（数据目录里原本没有 config/prompts）', () => {
  const fresh = fs.mkdtempSync(path.join(os.tmpdir(), 'xnp-prompt2-'));
  const prev = process.env.XNOWPOST_DATA_DIR;
  process.env.XNOWPOST_DATA_DIR = fresh;
  try {
    const dir = path.join(fresh, 'config', 'prompts');
    assert.equal(fs.existsSync(dir), false);
    writePromptOverride('post', '临时指令');
    assert.equal(fs.existsSync(dir), true);
    assert.equal(fs.readFileSync(path.join(dir, 'content_post.txt'), 'utf-8'), '临时指令');
  } finally {
    process.env.XNOWPOST_DATA_DIR = prev;
    fs.removeSync(fresh);
  }
});

test('恢复默认：删掉用户版，readFactory 原文一个字都没动', () => {
  const before = readFactoryPrompt('video');
  writePromptOverride('video', '改坏了');
  resetPromptOverride('video');
  assert.equal(readPromptOverride('video'), '');
  assert.equal(readFactoryPrompt('video'), before);
});

test('传空/全空白给 write = 恢复默认（不写一个空文件把生成搞崩）', () => {
  writePromptOverride('video', '有内容');
  writePromptOverride('video', '');
  assert.equal(readPromptOverride('video'), '');

  writePromptOverride('video', '有内容');
  writePromptOverride('video', '   \n\t  ');
  assert.equal(readPromptOverride('video'), '');
});

test('未知类型直接抛错，不静默写到奇怪的地方', () => {
  assert.throws(() => writePromptOverride('nope', 'x'), /未知的指令类型/);
});

test('readPromptState：没改过 → modified=false，effective 是出厂原文', () => {
  resetPromptOverride('video');
  const st = readPromptState('video');
  assert.equal(st.modified, false);
  assert.equal(st.effective, st.factory);
  assert.equal(st.custom, '');
});

test('readPromptState：改过 → modified=true，effective 是用户版', () => {
  writePromptOverride('video', '我自己写的');
  const st = readPromptState('video');
  assert.equal(st.modified, true);
  assert.equal(st.effective, '我自己写的');
  assert.equal(st.factory.length > 1000, true, '出厂原文还得能取到，供「恢复默认」比对');
  resetPromptOverride('video');
});

test('readPromptState：未知类型返回 null（界面好判空）', () => {
  assert.equal(readPromptState('nope'), null);
});

test('readAllPromptStates：两项都在，顺序跟 PROMPT_TYPES 一致', () => {
  const all = readAllPromptStates();
  assert.equal(all.length, 2);
  assert.deepEqual(all.map((x) => x.key), ['video', 'post']);
});
