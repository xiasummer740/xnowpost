/**
 * 生成指令的「常用参数」层 —— 2026-12-10
 *
 * 老板口径：「这个版块太专业了，站在普通用户的角度不会用也不会改，模拟用户视角去优化」
 *
 * 这套要钉住的约束：
 *   ① 参数文件坏了 / 没有 / 半截 → 一律回落默认值，绝不能因为参数文件让生成挂掉
 *   ② 用户整份手改过指令（正文里没占位符）时，替换必须落空返回原文 —— 不能把用户的内容搞乱
 *   ③ 出厂原文里我们自己定义的占位符，换完之后一个都不许留在提示词里（留着就是发给模型看）
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs-extra';
import os from 'os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, '..', '..');

// 必须在 import 之前把数据目录指到临时目录，否则会往真实数据目录写
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'xnp-params-'));
const prevDataDir = process.env.XNOWPOST_DATA_DIR;
process.env.XNOWPOST_DATA_DIR = tmpRoot;

const mod = await import('../../src/prompt-params.js');
const {
  PROMPT_PARAM_SPECS,
  promptParamsPath,
  defaultPromptParams,
  normalizePromptParams,
  readPromptParams,
  writePromptParams,
  resetPromptParams,
  applyPromptParams,
  readPromptParamState,
  specsForType,
} = mod;

process.on('exit', () => {
  if (prevDataDir === undefined) delete process.env.XNOWPOST_DATA_DIR;
  else process.env.XNOWPOST_DATA_DIR = prevDataDir;
  try {
    fs.removeSync(tmpRoot);
  } catch {
    /* 清理失败不影响结论 */
  }
});

test('默认值：规格里的每一项都有键，值等于 def', () => {
  const d = defaultPromptParams();
  for (const s of PROMPT_PARAM_SPECS) {
    assert.ok(s.key in d, `缺默认值: ${s.key}`);
    if (Array.isArray(s.def)) assert.deepEqual(d[s.key], s.def);
    else assert.equal(d[s.key], s.def);
  }
});

test('normalize：未知键丢掉、越界夹住、pair 填反自动排正', () => {
  const n = normalizePromptParams({
    priceText: '0.05 元',
    subZh: [13, 8], // 填反了
    shotSec: [0.1, 99], // 超出 1~15
    tagCount: 999, // 超出 3~15
    不存在的键: 'x',
  });
  assert.equal(n.priceText, '0.05 元');
  assert.deepEqual(n.subZh, [8, 13], '反着填要自动排正，不能出现「13-8 字」');
  assert.deepEqual(n.shotSec, [1, 15]);
  assert.equal(n.tagCount, 15);
  assert.ok(!('不存在的键' in n));
});

test('normalize：空 / null / 非数字一律回落默认，不抛异常', () => {
  for (const bad of [undefined, null, 'abc', 42, [], { subZh: 'x' }]) {
    const n = normalizePromptParams(bad);
    assert.deepEqual(n.subZh, [8, 13]);
    assert.equal(n.priceText, '0.03 元');
  }
});

test('读写往返：写进去什么读出来就是什么', () => {
  writePromptParams({ priceText: '0.05 元', subZh: [10, 16], tagCount: 5 });
  const r = readPromptParams();
  assert.equal(r.priceText, '0.05 元');
  assert.deepEqual(r.subZh, [10, 16]);
  assert.equal(r.tagCount, 5);
  // 没传的键保持默认（这里是「合并」，不是「覆盖整份」）
  assert.deepEqual(r.shotSec, [2.4, 3.6]);
});

test('参数文件是坏 JSON：读出来是默认值，不抛', () => {
  const p = promptParamsPath();
  fs.ensureDirSync(path.dirname(p));
  fs.writeFileSync(p, '{ 这不是 json', 'utf-8');
  const r = readPromptParams();
  assert.deepEqual(r.subZh, [8, 13]);
  assert.equal(r.priceText, '0.03 元');
});

test('reset：删掉参数文件，回到全默认', () => {
  writePromptParams({ tagCount: 9 });
  assert.equal(readPromptParams().tagCount, 9);
  const r = resetPromptParams();
  assert.equal(r.tagCount, 7);
  assert.equal(fs.existsSync(promptParamsPath()), false);
});

test('applyPromptParams：占位符全部换成值', () => {
  const tpl = '起价 {PRICE_TEXT}；字幕 {SUB_ZH_MIN}-{SUB_ZH_MAX} 字；镜头 {SHOT_SEC_MIN}-{SHOT_SEC_MAX} 秒；正文 {BODY_ZH_MIN}-{BODY_ZH_MAX} 字 / {BODY_EN_MIN}-{BODY_EN_MAX} 词；标签 {TAG_COUNT} 个';
  const out = applyPromptParams(tpl, {
    priceText: '0.05 元',
    subZh: [10, 16],
    shotSec: [3, 4.5],
    bodyZh: [150, 260],
    bodyEn: [120, 180],
    tagCount: 5,
  });
  assert.equal(out, '起价 0.05 元；字幕 10-16 字；镜头 3-4.5 秒；正文 150-260 字 / 120-180 词；标签 5 个');
  assert.ok(!/\{[A-Z_]+\}/.test(out), '换完不该再有占位符');
});

test('applyPromptParams：同一个占位符出现多次，每一处都要换（价格在正文里出现 4 次）', () => {
  const out = applyPromptParams('{PRICE_TEXT} 起，{PRICE_TEXT} 起，{PRICE_TEXT} 起', { priceText: '0.09 元' });
  assert.equal(out, '0.09 元 起，0.09 元 起，0.09 元 起');
});

test('applyPromptParams：用户手改过的正文（没有占位符）原样返回，一个字都不动', () => {
  const custom = '我自己写的指令，没有占位符。8-13 字，2.4-3.6 秒。';
  assert.equal(applyPromptParams(custom, { subZh: [10, 20] }), custom);
});

test('applyPromptParams：空文本 / undefined 返回空串，不抛', () => {
  assert.equal(applyPromptParams(''), '');
  assert.equal(applyPromptParams(undefined), '');
  assert.equal(applyPromptParams(null, {}), '');
});

test('小数不留零尾巴：2.40 要显示成 2.4', () => {
  const out = applyPromptParams('{SHOT_SEC_MIN}~{SHOT_SEC_MAX}', { shotSec: [2.4, 3.6] });
  assert.equal(out, '2.4~3.6');
});

test('价格里带 $ 不会被当成替换模式吃掉（$& / $$ / $1 都是 String.replace 的特殊符号）', () => {
  // 2026-12-10 复审指出：replace 第二个参数传字符串时，$ 开头会被解析成替换模式，
  // 用户填「$0.05」结果被换成占位符本身。现在一律走函数形式替换。
  for (const v of ['$0.05', '0.03$$', 'a$&b', '$1 元', '$`x']) {
    const out = applyPromptParams('报价 {PRICE_TEXT} 起', { priceText: v });
    assert.equal(out, `报价 ${v} 起`, `「${v}」被替换模式吃掉了`);
  }
});

test('specsForType：视频有字幕/镜头，图文有正文，标签两边都有', () => {
  const v = specsForType('video').map((s) => s.key);
  const p = specsForType('post').map((s) => s.key);
  assert.ok(v.includes('subZh') && v.includes('shotSec'));
  assert.ok(!v.includes('bodyZh'), '视频页不该出现图文的正文参数');
  assert.ok(p.includes('bodyZh') && p.includes('bodyEn'));
  assert.ok(!p.includes('subZh'), '图文页不该出现视频的字幕参数');
  assert.ok(v.includes('tagCount') && p.includes('tagCount'));
});

test('readPromptParamState：带出规格和当前值，改过的打标', () => {
  resetPromptParams();
  writePromptParams({ tagCount: 9 });
  const st = readPromptParamState();
  assert.equal(st.params.tagCount, 9);
  const spec = st.specs.find((s) => s.key === 'tagCount');
  assert.equal(spec.label, '带几个话题标签');
  assert.equal(spec.modified, true);
  const dflt = st.specs.find((s) => s.key === 'priceText');
  assert.equal(dflt.modified, false);
});

// ── 出厂原文的完整性：占位符写进去了，换完不能留残 ──────────────────
test('出厂原文：我们自己定义的占位符换完一个不剩（留一个就是让模型读占位符）', () => {
  const ours = /\{(PRICE_TEXT|SUB_ZH_MIN|SUB_ZH_MAX|SHOT_SEC_MIN|SHOT_SEC_MAX|BODY_ZH_MIN|BODY_ZH_MAX|BODY_EN_MIN|BODY_EN_MAX|TAG_COUNT)\}/;
  for (const f of ['content_video.txt', 'content_post.txt']) {
    const p = path.join(REPO, 'config', 'prompts', f);
    const raw = fs.readFileSync(p, 'utf-8');
    const out = applyPromptParams(raw, defaultPromptParams());
    const left = out.match(new RegExp(ours.source, 'g'));
    assert.equal(left, null, `${f} 换完还残留占位符: ${left && left.join(',')}`);
  }
});

test('出厂原文：运行时占位符（策略/主题/市场）仍然在，没被我们误删', () => {
  for (const f of ['content_video.txt', 'content_post.txt']) {
    const raw = fs.readFileSync(path.join(REPO, 'config', 'prompts', f), 'utf-8');
    for (const ph of ['{STRATEGY_LABEL}', '{STRATEGY_DESC}', '{USER_TOPIC}', '{MARKET_RULE}']) {
      assert.ok(raw.includes(ph), `${f} 少了运行时占位符 ${ph}`);
    }
  }
});

test('出厂原文：视频有 {SCENE_COUNT}，标签数在两边都有', () => {
  const v = fs.readFileSync(path.join(REPO, 'config', 'prompts', 'content_video.txt'), 'utf-8');
  const p = fs.readFileSync(path.join(REPO, 'config', 'prompts', 'content_post.txt'), 'utf-8');
  assert.ok(v.includes('{SCENE_COUNT}'));
  assert.ok(v.includes('{TAG_COUNT}'), '视频脚本也要说清带几个标签');
  assert.ok(p.includes('{TAG_COUNT}'));
});
