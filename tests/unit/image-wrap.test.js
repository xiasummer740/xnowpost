/**
 * 封面标题折行：末行不许只剩一个孤字（2026-11-04 抽帧发现的排版缺陷）
 *
 * 实测「做海外号最怕的网络卡顿」在 1080 宽的封面卡上折成
 *   `做海外号最怕的网络卡` / `顿`
 * —— 最后一行只有一个大字居中，比折成两行更难看。
 * 现在末行 ≤2 字就把最后两行重新对半折（宽度仍校验，超宽则保持原样）。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createCanvas } from '@napi-rs/canvas';

import { wrapTextForTest as wrapText } from '../../src/engine/image.js';
import { registerCjkFont, FONT } from '../../src/engine/fonts.js';

// 用**封面卡真实参数**：1080x1920 竖屏、字号 = h*0.042（≈81px）、maxW = w*0.82（≈885）
// —— 用别的宽度测会得到"一行放得下"，测了等于没测（第一版就是这么假绿的）。
registerCjkFont();
const ctx = createCanvas(1080, 1920).getContext('2d');
ctx.font = `bold ${Math.round(1920 * 0.042)}px ${FONT}`;
const MAX_W = 1080 * 0.82;

describe('wrapText 孤字修复', () => {
  test('末行只剩 1 个字 → 重新对半折（"做海外号最怕的网络卡顿"）', () => {
    const lines = wrapText(ctx, '做海外号最怕的网络卡顿', MAX_W);
    assert.ok(lines.length >= 2, `应当至少两行，实际: ${JSON.stringify(lines)}`);
    const last = [...lines[lines.length - 1]].length;
    assert.ok(last > 2, `末行还有 ${last} 个字: ${JSON.stringify(lines)}`);
    // 内容不能丢字
    assert.equal(lines.join(''), '做海外号最怕的网络卡顿');
  });

  test('末行不许太短（"稳、快、不掉链子的涨粉方案" 不许出现 9+3）', () => {
    const lines = wrapText(ctx, '稳、快、不掉链子的涨粉方案', MAX_W);
    assert.ok(lines.length >= 2, JSON.stringify(lines));
    // 视觉焦点在最后一行：末行不得短于上一行的一半
    const last = [...lines[lines.length - 1]].length;
    const prev = [...lines[lines.length - 2]].length;
    assert.ok(last >= Math.ceil(prev / 2), `末行太短: ${JSON.stringify(lines)}`);
    assert.equal(lines.join(''), '稳、快、不掉链子的涨粉方案');
  });

  test('行首不许是"的/了"或标点（避头点）', () => {
    const lines = wrapText(ctx, '做海外号最怕的网络卡顿', MAX_W);
    for (const l of lines.slice(1)) {
      assert.ok(!'，。、；：！？,.;:!?的了地得'.includes([...l][0]), `行首禁排字: ${JSON.stringify(lines)}`);
    }
  });

  test('标点优先断行（"同行都在铺量，你的曝光被摊薄了" 不许把"曝光"劈开）', () => {
    const lines = wrapText(ctx, '同行都在铺量，你的曝光被摊薄了', MAX_W);
    assert.ok(lines.length >= 2, JSON.stringify(lines));
    // 断点挂在逗号后面，而不是硬切到"曝 / 光"
    assert.ok(lines[0].endsWith('，') || lines[0].endsWith(', '), `首行没在标点后断: ${JSON.stringify(lines)}`);
    assert.equal(lines.join('').replace(/\s/g, ''), '同行都在铺量，你的曝光被摊薄了');
  });

  test('正常折行不动（末行够长就原样返回）', () => {
    const lines = wrapText(ctx, '同行一天铺500条你还在等自然流', MAX_W);
    const last = [...lines[lines.length - 1]].length;
    assert.ok(last > 2, `末行 ${last} 字: ${JSON.stringify(lines)}`);
    assert.equal(lines.join('').replace(/\s/g, ''), '同行一天铺500条你还在等自然流');
  });

  test('超长标题（3 行以上）末行 1 字也能并回上一行', () => {
    const long = '运营海外账号最容易踩的五个网络坑到底都是什么';
    const lines = wrapText(ctx, long, MAX_W * 0.8);
    assert.ok([...lines[lines.length - 1]].length > 2, `末行孤字未修: ${JSON.stringify(lines)}`);
    assert.equal(lines.join('').replace(/\s/g, ''), long);
  });

  test('空标题 / 单行不抛错', () => {
    assert.deepEqual(wrapText(ctx, '', MAX_W), []);
    const one = wrapText(ctx, '卡顿', MAX_W);
    assert.deepEqual(one, ['卡顿']);
  });
});

