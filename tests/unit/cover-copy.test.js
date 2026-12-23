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

  // 2026-12-15：出厂文案改成行业中性（老板口径「软件要纯净，各行各业的用户自己填」）。
  // 原来这里钉着「无需密码 / 全网最低价 / 立即注册」——那是刷量业务的卖点，
  // 卖装修、卖水果的客户装完第一眼就贴别人的口号。改成钉「中性 + 按钮不空」。
  test('海外封面是中性文案，不带任何行业卖点', () => {
    const c = coverCopy('overseas');
    const all = [c.soft, c.cta, c.ctaPlain, c.bottom].join(' ');
    assert.equal(/无需密码|最低价|免密|涨粉|播放|点赞|VPN/.test(all), false, `海外封面还带业务卖点: ${all}`);
    assert.ok(String(c.cta).trim().length > 0, '摘业务词不能摘成空按钮');
    assert.ok(String(c.bottom).trim().length > 0, 'bottom 不能空');
  });

  test('两套 CTA 措辞不同，但都不带行业词', () => {
    assert.notEqual(coverCopy('domestic').ctaPlain, coverCopy('overseas').ctaPlain, '两套话术不能合并成一句');
    const all = ['domestic', 'overseas'].map((k) => coverCopy(k).ctaPlain).join(' ');
    assert.equal(/xnow|涨粉|VPN|投放|播放/.test(all), false, `CTA 还带业务词: ${all}`);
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
