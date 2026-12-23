/**
 * 「我的业务」覆盖（2026-12-13 老板要求）。
 *
 * 老板的问题：「这软件通用吗、我业务没写死吧」——原来出稿卖什么是写死在 market.js 里的。
 * 这里守四条：
 *  1. **全空 = 一字不变**（老用户升级后行为零变化，这是硬要求）；
 *  2. 填了就覆盖 business / payment / 封面按钮（按钮的纯文字版自动派生）；
 *  3. **禁用词表不许被覆盖** —— 那是市场隔离的护栏，能改就等于拆护栏；
 *  4. 另一个市场不跟着被覆盖（用户的业务是他的，不是"另一个市场"的）。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs-extra';
import os from 'node:os';
import path from 'node:path';

import { MARKETS, getMarket, coverCopy, marketRuleText } from '../../src/engine/market.js';
import {
  buildOverride, readMarketOverride, ctaPlainOf, OVERRIDE_KEYS,
  buildProfile, readProfileOverride, DEFAULT_BRAND, DEFAULT_FALLBACK_TITLE,
} from '../../src/market-override.js';
import { sanitizeBrand } from '../../src/engine/brand.js';
import { pickStrategy, getStrategy, strategiesByMarket, strategyKeys } from '../../src/engine/strategy.js';

describe('我的业务：不填就完全走内置', () => {
  test('三个键全空 → null（调用方零改动）', () => {
    assert.equal(buildOverride({}), null);
    assert.equal(buildOverride({ myBusiness: '', myPayment: '   ', myCta: null }), null);
    assert.equal(buildOverride(null), null);
    assert.equal(buildOverride('不是对象'), null);
  });

  test('getMarket 不传覆盖时返回的就是内置对象本身（老路径一字不变）', () => {
    for (const key of Object.keys(MARKETS)) {
      assert.equal(getMarket(key, null), MARKETS[key], `${key} 不该被复制成新对象`);
      assert.equal(getMarket(key), MARKETS[key]);
    }
  });

  test('配置文件不存在 / 坏了 → null，不抛错', () => {
    assert.equal(readMarketOverride(path.join(os.tmpdir(), '绝对不存在的目录', 'user.json')), null);
    const bad = path.join(os.tmpdir(), `xnowpost-bad-${Date.now()}.json`);
    fs.writeFileSync(bad, '{ 这不是 json', 'utf8');
    try {
      assert.equal(readMarketOverride(bad), null);
    } finally {
      fs.removeSync(bad);
    }
  });
});

describe('我的业务：填了就覆盖这三样', () => {
  const ov = buildOverride({
    myBusiness: '  猫粮猫玩具，海外自发货  ',
    myPayment: '后台下单付 USDT',
    myCta: '立即注册 · myshop.example',
  });

  test('trim 后进覆盖对象', () => {
    assert.equal(ov.business, '猫粮猫玩具，海外自发货');
    assert.equal(ov.payment, '后台下单付 USDT');
    assert.equal(ov.cta, '立即注册 · myshop.example');
  });

  test('business / payment 真的换掉了', () => {
    const mk = getMarket('overseas', ov);
    assert.equal(mk.business, '猫粮猫玩具，海外自发货');
    assert.equal(mk.payment, '后台下单付 USDT');
    // 不能把内置对象改脏（改的是副本）
    assert.notEqual(MARKETS.overseas.business, mk.business);
    // 2026-12-15：内置默认改成中性占位（原来钉着「涨粉|VPN|代理」，出厂就带业务）
    assert.equal(/涨粉|VPN|代理计划/.test(MARKETS.overseas.business), false, '内置默认还带着刷量业务');
  });

  test('封面按钮换了，纯文字版自动派生（中点换成空格）', () => {
    const copy = coverCopy('overseas', ov);
    assert.equal(copy.cta, '立即注册 · myshop.example');
    assert.equal(copy.ctaPlain, '立即注册 myshop.example');
    // soft / bottom 跟着业务一起换（2026-12-13：原来只有 cta 换，
    // 封面卡上还贴着「想先小量试单？」「一手资源 · 24h 秒授权」这种同行黑话）
    assert.equal(copy.soft, '想看看真实效果？接着往下看');
    assert.equal(copy.bottom, '猫粮猫玩具 · 海外自发货');
  });

  test('ctaPlainOf：各种分隔符都吃掉，多余空格压成一个', () => {
    assert.equal(ctaPlainOf('立即注册 · a.com'), '立即注册 a.com');
    assert.equal(ctaPlainOf('立即对接｜b.com'), '立即对接 b.com');
    assert.equal(ctaPlainOf('  x   ·   y  '), 'x y');
    assert.equal(ctaPlainOf(''), '');
    assert.equal(ctaPlainOf(undefined), '');
  });
});

describe('我的业务：护栏不许被覆盖', () => {
  test('覆盖对象里就算塞了 forbidden / forbiddenWords 也不生效', () => {
    const evil = buildOverride({ myBusiness: '猫粮' });
    evil.forbidden = [];
    evil.forbiddenWords = [];
    const mk = getMarket('overseas', evil);
    assert.equal(mk.forbidden.length, MARKETS.overseas.forbidden.length, '禁用词表必须还是内置那套');
    assert.equal(mk.forbiddenWords.length, MARKETS.overseas.forbiddenWords.length);
  });

  test('提示词里的禁用清单仍是内置的，业务描述才是用户的', () => {
    const ov = buildOverride({ myBusiness: '猫粮猫玩具' });
    const text = marketRuleText('overseas', ov);
    assert.match(text, /猫粮猫玩具/, '业务描述应该是用户那段');
    assert.match(text, /千川|DOU\+|微信/, '禁用清单必须是内置的国内术语');
    // 另一个市场不该被用户那段顶掉（单测抓到过一次：配了海外业务，国内那条也变成猫粮）
    assert.ok(!/猫粮猫玩具/.test(marketRuleText('domestic', ov)), '国内那条不该跟着变成猫粮');
  });

  test('配的是国内业务时，海外那条保持内置', () => {
    const ov = buildOverride({ myMarket: 'domestic', myBusiness: '抖音投放代运营' });
    assert.match(marketRuleText('domestic', ov), /抖音投放代运营/);
    assert.ok(!/抖音投放代运营/.test(marketRuleText('overseas', ov)), '海外那条不该跟着变');
    assert.equal(getMarket('overseas', ov).business, MARKETS.overseas.business);
  });

  test('只填 cta 时，business / payment 保持内置', () => {
    const ov = buildOverride({ myCta: '立即注册 · shop.example' });
    const mk = getMarket('overseas', ov);
    assert.equal(mk.business, MARKETS.overseas.business);
    assert.equal(mk.payment, MARKETS.overseas.payment);
    assert.equal(mk.cover.cta, '立即注册 · shop.example');
  });

  test('受众也跟着换（不填时不许露出任何具体行业口径）', () => {
    // 2026-12-15：内置受众改成中性占位，不再固定成「做短视频的同行 / 代运营」
    assert.equal(/做短视频的同行|代运营/.test(marketRuleText('domestic')), false, '内置受众还带着行业口径');
    const ov = buildOverride({
      myMarket: 'domestic', myBusiness: '海南贵妃芒', myAudience: '想给孩子买水果的宝妈',
    });
    const text = marketRuleText('domestic', ov);
    assert.match(text, /想给孩子买水果的宝妈/, '受众必须被换掉，否则模型对着别人的客户讲');
    assert.ok(!/你自己面向的客户/.test(text), '中性占位的受众必须被顶掉');
  });

  test('未知市场 key 照旧返回 null（不会被覆盖对象救活）', () => {
    assert.equal(getMarket('不存在', buildOverride({ myBusiness: '猫粮' })), null);
  });
});

describe('我的业务：配置读写', () => {
  test('从 user.json 读出来（三个键都在才算配上）', () => {
    const f = path.join(os.tmpdir(), `xnowpost-ov-${Date.now()}.json`);
    fs.writeJsonSync(f, { deepseekApiKey: 'keep-me', myBusiness: '猫粮', [OVERRIDE_KEYS[2]]: '' }, { spaces: 2 });
    try {
      const ov = readMarketOverride(f);
      assert.equal(ov.business, '猫粮');
      assert.equal(ov.payment, '');
      assert.equal(ov.cta, '');
    } finally {
      fs.removeSync(f);
    }
  });

  test('只有别的键（老配置）→ null', () => {
    const f = path.join(os.tmpdir(), `xnowpost-ov2-${Date.now()}.json`);
    fs.writeJsonSync(f, { deepseekApiKey: 'k', accounts: [] }, { spaces: 2 });
    try {
      assert.equal(readMarketOverride(f), null);
    } finally {
      fs.removeSync(f);
    }
  });
});

/**
 * 品牌档案（2026-12-13）：把「我的牌子」也从代码里拿出来。
 * 老板原话：「做成完全通用的，我的配置都不要写死，提取出来」。
 */
describe('品牌档案：品牌名 / 网址 / 兜底标题 / 七条角度', () => {
  test('不填 → 全默认（品牌 XNOW、网址空、内置兜底标题、无角度覆盖）', () => {
    const p = buildProfile({});
    assert.equal(p.brand, DEFAULT_BRAND);
    assert.equal(p.brandUrl, '');
    assert.equal(p.fallbackTitle, DEFAULT_FALLBACK_TITLE);
    assert.deepEqual(p.strategies, {});
    assert.equal(p.customized, false);
  });

  test('填了品牌名 → 文案归一真的换成新品牌（上游招牌一律归到我的牌子）', () => {
    const p = buildProfile({ myBrand: '果园直发' });
    assert.equal(p.brand, '果园直发');
    assert.equal(sanitizeBrand('亦凡千川工作室出品的涨粉服务', p.brand), '果园直发出品的涨粉服务');
    assert.equal(sanitizeBrand('yifan 出的方案', p.brand), '果园直发 出的方案');
    assert.equal(p.customized, true);
  });

  test('品牌名首尾空格削掉；纯空白 = 没填', () => {
    assert.equal(buildProfile({ myBrand: '  果园直发  ' }).brand, '果园直发');
    assert.equal(buildProfile({ myBrand: '   ' }).brand, DEFAULT_BRAND);
  });

  test('品牌名不传参数时行为与以前一字不差（老路径）', () => {
    assert.equal(sanitizeBrand('千川工作室 亦凡'), 'XNOW');   // 两处招牌替换后会连写成「XNOW XNOW」，收成一份
    assert.equal(sanitizeBrand('亦凡千川'), 'XNOW');
  });

  test('七条角度：只留真写了字段的键，脏数据丢掉', () => {
    const p = buildProfile({
      myStrategies: { price_hook: { desc: '  讲产地  ' }, vpn_promo: {}, ad_delivery: '不是对象' },
    });
    assert.deepEqual(p.strategies.price_hook, { label: '', desc: '讲产地', tag: '', market: '' });
    assert.equal(p.strategies.vpn_promo, undefined, '全空的键要丢掉（= 用内置）');
    assert.equal(p.strategies.ad_delivery, undefined, '不是对象的脏数据要丢掉');
  });

  test('角度覆盖只改措辞：抽到谁都带用户的词，但权重和市场不许动', () => {
    const ov = { price_hook: { label: '价格实测', desc: '讲明码标价' } };
    let hit = 0;
    for (let i = 0; i < 60; i++) {
      const s = pickStrategy('overseas', null, ov);
      if (s.key !== 'price_hook') continue;
      hit++;
      assert.equal(s.label, '价格实测');
      assert.equal(s.desc, '讲明码标价');
      assert.equal(s.weight, 30, '覆盖不许改权重');
      assert.equal(s.market, 'overseas', '覆盖不许改市场');
    }
    assert.ok(hit > 0, '60 次都没抽到 price_hook，权重 30/95 这个概率不对');
  });

  test('getStrategy / strategiesByMarket 也认角度覆盖（界面下拉用得上）', () => {
    const ov = { growth_tips: { label: '果园日常' } };
    assert.equal(getStrategy('growth_tips', ov).label, '果园日常');
    assert.equal(getStrategy('growth_tips').label, '运营干货');
    assert.equal(strategiesByMarket('overseas', ov).find((s) => s.key === 'growth_tips').label, '果园日常');
    assert.equal(strategiesByMarket('overseas').find((s) => s.key === 'growth_tips').label, '运营干货');
  });

  test('市场规则的「可选方向」跟着角度名走（不再硬写涨粉/VPN/投放）', () => {
    const txt = marketRuleText('overseas', null, { price_hook: { label: '果园直发' } });
    assert.ok(txt.includes('果园直发'), '改过的角度名要出现在可选方向里');
    assert.ok(!txt.includes('涨粉 / VPN / 投放'), '原来那句硬写的必须消失');
    // 不传覆盖时仍列出内置的七条角度名（不再是那三个词）
    const def = marketRuleText('overseas');
    assert.ok(def.includes('价格引爆') && def.includes('网络工具'));
  });

  test('换了网址 → 默认封面按钮的域名跟着换；给了整句按钮就以整句为准', () => {
    const ov = buildOverride({ brandUrl: 'guoyuan.com' });
    const mk = getMarket('overseas', ov);
    // 2026-12-15：出厂按钮文案中性化后是「立即了解」，客户网址直接接在后面
    assert.equal(mk.cover.cta, '立即了解 · guoyuan.com');
    assert.equal(mk.cover.ctaPlain, '立即了解 guoyuan.com');
    const ov2 = buildOverride({ myCta: '立即下单 · 果园直发', brandUrl: 'guoyuan.com' });
    assert.equal(getMarket('overseas', ov2).cover.cta, '立即下单 · 果园直发');
  });

  test('readProfileOverride：文件不存在 / 坏了 → 全默认，不抛错', () => {
    const p = readProfileOverride(path.join(os.tmpdir(), '绝对不存在的目录', 'user.json'));
    assert.equal(p.brand, DEFAULT_BRAND);
    assert.equal(p.fallbackTitle, DEFAULT_FALLBACK_TITLE);
    assert.equal(p.customized, false);
  });

  test('换品牌时，提示词模板里写死的 XNOW 也一起换掉（复审 P1）', () => {
    assert.equal(sanitizeBrand('品牌: **XNOW（唯一品牌）**', '果园直发'), '品牌: **果园直发（唯一品牌）**');
    assert.equal(sanitizeBrand('结尾必须落到 XNOW PRO 和官网', '果园直发'), '结尾必须落到 果园直发 PRO 和官网');
    // 品牌还是 XNOW 时一个字都不许动（老路径，老板现在这台机器就吃这条）
    assert.equal(sanitizeBrand('品牌: **XNOW（唯一品牌）**', 'XNOW'), '品牌: **XNOW（唯一品牌）**');
    assert.equal(sanitizeBrand('品牌: **XNOW（唯一品牌）**'), '品牌: **XNOW（唯一品牌）**');
  });

  test('连写收敛不误伤相邻字母（复审 P4）', () => {
    // 「aXNOW XNOWb」两边的 XNOW 不是独立的词，不许被收敛成一个
    assert.equal(sanitizeBrand('aXNOW XNOWb'), 'aXNOW XNOWb');
    assert.equal(sanitizeBrand('XNOW XNOW 工作室'), 'XNOW 工作室');
  });

  test('OVERRIDE_KEYS 覆盖界面会写的所有键（漏一个就存不进去）', () => {
    for (const k of ['myBrand', 'brandUrl', 'myFallbackTitle', 'myStrategies']) {
      assert.ok(OVERRIDE_KEYS.includes(k), `${k} 不在 OVERRIDE_KEYS 里`);
    }
  });
});

/**
 * 2026-12-13：客户 7 条角度可能**全属同一个市场**（本地装修 7 个方向全是国内业务）。
 * 以前 `mergeStrategy` 硬不给改 market —— 客户选国内只剩 `ad_delivery` 一条能抽，
 * 7 个角度退化 1 个，等于换业务后出稿一半还是别的行业。
 */
describe('角度可以改市场（客户全部业务属同一市场时）', () => {
  test('7 条全填国内 → 选国内 7 条都能抽到', () => {
    const keys = strategyKeys();
    const ov = {};
    for (const k of keys) ov[k] = { label: `装修·${k}`, desc: '讲本地装修', market: 'domestic' };
    const seen = new Set();
    for (let i = 0; i < 400; i++) seen.add(pickStrategy('domestic', null, ov).key);
    assert.equal(seen.size, keys.length, `只抽到 ${[...seen].join(',')}，7 条都应该能抽`);
  });

  test('不填 market 时行为不变（老机器 / 只改措辞）', () => {
    const ov = { price_hook: { label: '价格实测', desc: '讲明码标价' } };
    for (let i = 0; i < 200; i++) {
      const s = pickStrategy('overseas', null, ov);
      assert.equal(s.market, 'overseas', `${s.key} 的市场被改了`);
    }
    assert.equal(strategiesByMarket('domestic', ov).length, 1, '国内内置池仍然只有 ad_delivery');
  });

  test('脏 market 值被丢掉，回到内置市场', () => {
    const ov = { price_hook: { label: '价格实测', market: '火星' } };
    assert.equal(getStrategy('price_hook', ov).market, 'overseas');
    assert.equal(getStrategy('price_hook', ov).label, '价格实测');
  });
});
