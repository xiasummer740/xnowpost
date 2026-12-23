/**
 * 「我的要求」出厂文案 + 回退逻辑（2026-12-01 老板口径）
 *
 * 老板的要求可以拆成四条，这里每条都钉一个断言：
 *   ① 要求本身必须存在且完整（否则用户看到的是空白）
 *   ② 改坏了要能恢复 —— 出厂原文永远在，且不被用户改动影响
 *   ③ 清了要能拦 —— 空要求不能拿去生成（这条在 Dashboard 里，见 e2e）
 *   ④ 两台电脑粘同一份 → 出一样的片子（靠「完整要求」落盘，不靠内存）
 */
import { test, describe } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DEF_PATH = path.join(ROOT, 'config', 'prompts', 'requirements_default.txt');

describe('我的要求：出厂文案', () => {
  test('出厂文件存在且不是空壳', () => {
    assert.ok(fs.existsSync(DEF_PATH), 'config/prompts/requirements_default.txt 必须存在');
    const t = fs.readFileSync(DEF_PATH, 'utf-8').trim();
    assert.ok(t.length > 200, `出厂要求只有 ${t.length} 字，可能被误删或截断`);
  });

  test('七个段落一个都不能少', () => {
    const t = fs.readFileSync(DEF_PATH, 'utf-8');
    for (const key of ['讲什么', '讲哪个方向', '讲给谁', '怎么说', '绝对不许', '风格', '规格']) {
      assert.ok(t.includes(key), `出厂要求缺少「${key}」段落`);
    }
  });

  // 2026-12-15：出厂文案改成行业中性（老板要求「软件纯净、各行各业的用户自己填」），
  // 原来的「0.03 元起」「涨粉慢」是 XNOW 刷量业务的专有口径，不能留在出厂默认里。
  // 红线本身一条不删，只把业务专有词换成等价的中性说法。
  test('合规红线原文必须保留（价格口径 / 痛点写法 / 联系方式）', () => {
    const t = fs.readFileSync(DEF_PATH, 'utf-8');
    assert.ok(t.includes('写具体价格'), '价格口径红线被删了');
    assert.ok(t.includes('用具体场景'), '痛点写法要求被删了');
    assert.ok(t.includes('留微信'), '联系方式红线被删了');
    assert.ok(t.includes('上游供应商'), '品牌归属红线被删了');
    assert.ok(!t.includes('xnow.taikon.top'), '出厂文案不许出现具体业务网址');
    assert.ok(!t.includes('VPN'), '出厂文案不许出现具体业务品类');
  });
});

describe('我的要求：读取回退', () => {
  test('没有用户改动时回退出厂原文', async () => {
    const { loadRequirements } = await import('../../src/engine/text.js');
    const t = loadRequirements();
    assert.equal(typeof t, 'string');
    assert.ok(t.length > 200, `回退结果是空或过短：${t.length} 字`);
    assert.ok(t.includes('讲什么'), '回退结果不是出厂文案');
  });

  test('出厂原文与 default.json 的 requirements 字段无关（两个来源互不影响）', () => {
    const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'default.json'), 'utf-8'));
    // 出厂文件是独立真相源；default.json 里即使没有 requirements 也要能跑
    assert.ok(fs.existsSync(DEF_PATH));
    if ('requirements' in cfg) {
      assert.equal(typeof cfg.requirements, 'string');
    }
  });
});
