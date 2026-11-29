/**
 * 封面卡底部话术按市场分两套（2026-11-05 用户口径「可以」）
 *
 * 原状：三行文案写死在 image.js 里 —— 「想知道具体价格？继续往下看」+「秒级交付 ·
 * 无需密码 · 全网最低价」+「立即注册」。这套是 C 端卖便宜的口气，海外涨粉/VPN 合适；
 * 放到国内「投放 & 互动数据」上就成了同行杀价的靶子（用户 2026-11-05 确认改）。
 * 现在：话术挂在 MARKETS[x].cover 上，`coverCopy(market)` 取，国内换成试单/一手/秒授权。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { coverCopy, MARKETS, marketKeys } from '../../src/engine/market.js';

describe('封面话术按市场分两套', () => {
  test('两个市场都有完整四行文案', () => {
    for (const k of marketKeys()) {
      const c = coverCopy(k);
      for (const field of ['soft', 'cta', 'ctaPlain', 'bottom']) {
        assert.ok(c[field] && String(c[field]).trim().length >= 4,
          `${k}.cover.${field} 缺失或过短: ${JSON.stringify(c[field])}`);
      }
    }
  });

  test('国内不许出现"最低价 / 价格"这类杀价词', () => {
    const c = coverCopy('domestic');
    const all = [c.soft, c.cta, c.ctaPlain, c.bottom].join(' ');
    assert.ok(!/最低价|全网最低|多少钱|便宜|特价/.test(all), `国内封面话术带杀价词: ${all}`);
  });

  test('国内讲试单和交付能力（一手 / 秒授权）', () => {
    const c = coverCopy('domestic');
    const all = [c.soft, c.cta, c.bottom].join(' ');
    assert.match(all, /试单|小量/);
    assert.match(all, /秒授权|一手|稳定/);
  });

  test('海外保留原来的价格钩子与免密卖点（别顺手把主力内容改掉）', () => {
    const c = coverCopy('overseas');
    assert.match(c.soft, /价格/);
    assert.match(c.bottom, /无需密码|最低价/);
    assert.match(c.cta, /立即注册/);
  });

  test('两套 CTA 措辞不同（国内是"对接"不是"注册"）', () => {
    assert.notEqual(coverCopy('domestic').ctaPlain, coverCopy('overseas').ctaPlain);
    assert.match(coverCopy('domestic').ctaPlain, /对接/);
  });

  test('未知 / 空市场回退海外口径（海外是主力，宁可用旧文案也不留空）', () => {
    const base = coverCopy('overseas');
    assert.deepEqual(coverCopy(''), base);
    assert.deepEqual(coverCopy('nope'), base);
    assert.deepEqual(coverCopy(undefined), base);
  });

  test('话术挂在 MARKETS 上，不是散落在渲染代码里', () => {
    assert.ok(MARKETS.overseas.cover && MARKETS.domestic.cover);
  });
});
