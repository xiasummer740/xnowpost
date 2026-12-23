/**
 * 市场隔离（2026-11-04 用户口径）
 *
 * 「注意海外的业务和国内的业务要放在不同的视频里，不要弄混了，还有 VPN 业务」
 * 用户口头确认的归属：涨粉 / 代理 / VPN = 海外；投放 & 互动数据 = 国内。
 *
 * 这里守的是三件事：
 *  1. 每条策略都带合法 market（没有 market 就锁不住市场）；
 *  2. 抽签能按市场过滤，且**一轮生成里市场不会变**（重写修串台不能换市场）；
 *  3. 出稿检测能真的抓到另一市场的词，且不误伤正常文案。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'fs-extra';

import { STRATEGIES_FOR_TEST, pickStrategy, strategiesByMarket, getStrategy, strategyKeys } from '../../src/engine/strategy.js';
import {
  MARKETS, marketKeys, getMarket, otherMarket, marketLeak, describeLeak, marketRuleText, marketFromTopic,
  replaceBusinessSections, customBusinessSection, customConstraintSection, coverCopy, swapBrandHost,
} from '../../src/engine/market.js';
import { buildOverride } from '../../src/market-override.js';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const PROMPT_DIR = path.join(ROOT, 'config', 'prompts');

describe('策略池的市场归属', () => {
  test('每条策略都有合法 market，且两个市场都非空', () => {
    for (const key of strategyKeys()) {
      const s = STRATEGIES_FOR_TEST[key];
      assert.ok(['overseas', 'domestic'].includes(s.market), `${key} 的 market 不合法: ${s.market}`);
    }
    assert.equal(strategiesByMarket('domestic').length, 1, '国内目前只有投放服务这一条');
    assert.equal(strategiesByMarket('domestic')[0].key, 'ad_delivery');
    assert.ok(strategiesByMarket('overseas').length >= 5, '海外组应包含涨粉/VPN/代理等');
    // VPN 必须在海外组（用户明确说"还有 VPN 业务"，不能落到国内组里跟投放混）
    assert.equal(STRATEGIES_FOR_TEST.vpn_promo.market, 'overseas');
    assert.equal(STRATEGIES_FOR_TEST.agent_recruit.market, 'overseas');
  });

  test('按市场抽签只会抽到那个市场（1000 次）', () => {
    for (const mk of marketKeys()) {
      for (let i = 0; i < 1000; i++) {
        const s = pickStrategy(mk);
        assert.equal(s.market, mk, `在 ${mk} 里抽到了 ${s.key}（${s.market}）`);
      }
    }
  });

  test('不传市场时全池抽签，且结果自带 market（第一条即锁定）', () => {
    for (let i = 0; i < 300; i++) {
      const s = pickStrategy();
      assert.ok(['overseas', 'domestic'].includes(s.market), `抽到没市场的策略: ${s.key}`);
    }
  });

  test('getStrategy 返回的定向策略也带 market（--strategy 也要锁市场）', () => {
    assert.equal(getStrategy('ad_delivery').market, 'domestic');
    assert.equal(getStrategy('vpn_promo').market, 'overseas');
    assert.equal(getStrategy('不存在的key'), null);
  });
});

describe('marketLeak：另一个市场的词必须被抓到', () => {
  const domesticContent = {
    title_zh: '同一条视频，为什么别人有曝光你没有？',
    title_en: 'Same video, why do they get views?',
    scenes: [
      { scene_text_zh: 'XNOW投放，日速百万级', scene_text_en: 'XNOW delivery, million a day', image_desc: 'office at night' },
      { scene_text_zh: '扫码授权，30秒上手', scene_text_en: 'scan to authorize', image_desc: 'phone screen' },
    ],
    tags_zh: ['短视频投放', '自然流推广'],
    tags_en: ['videoboost'],
  };

  test('投放视频里出现 VPN / 科学上网 → 命中（海外专属）', () => {
    const dirty = JSON.parse(JSON.stringify(domesticContent));
    dirty.scenes[1].scene_text_zh = '顺手也用 XNOW 的 VPN，解锁全球内容';
    const hits = marketLeak(dirty, 'domestic');
    assert.ok(hits.length >= 2, `只抓到 ${hits.length} 处: ${JSON.stringify(hits)}`);
    assert.ok(hits.some((h) => /vpn/i.test(h.term)), 'VPN 没抓到');
    assert.ok(hits.some((h) => /解锁全球/.test(h.term)), `解锁全球内容没抓到: ${JSON.stringify(hits)}`);
  });

  test('海外视频里出现千川 / 微信支付宝 / 扫码授权 → 命中（国内专属）', () => {
    const dirty = {
      title_zh: '千川投放怎么配合',
      scenes: [{ scene_text_zh: '扫码授权就能开，微信也能付', scene_text_en: 'pay by wechat' }],
      tags_zh: ['千川'],
    };
    const hits = marketLeak(dirty, 'overseas');
    const terms = hits.map((h) => h.term).join('|');
    assert.match(terms, /千川/);
    assert.match(terms, /微信|支付宝/);
    assert.match(terms, /扫码授权/);
  });

  test('干净文案不误报（投放说"播放量/点赞/评论/同行"都是它自己的词）', () => {
    assert.deepEqual(marketLeak(domesticContent, 'domestic'), []);
    const overseas = {
      title_zh: '3个方法让TK视频破千播',
      scenes: [{ scene_text_zh: 'XNOW涨粉，掉了自动补', scene_text_en: 'followers refill automatically' }],
      tags_zh: ['涨粉', 'TikTok'],
      tags_en: ['growth'],
    };
    assert.deepEqual(marketLeak(overseas, 'overseas'), []);
  });

  test('未知市场 / 空内容不抛错', () => {
    assert.deepEqual(marketLeak({ title_zh: '任意' }, 'nope'), []);
    assert.deepEqual(marketLeak(null, 'overseas'), []);
    assert.equal(describeLeak([]), '');
    assert.match(describeLeak([{ term: '千川', why: '国内术语' }]), /千川/);
  });
});

describe('marketRuleText / marketFromTopic', () => {
  test('两个市场的隔离块都只列出对方市场的禁用词', () => {
    const overseas = marketRuleText('overseas');
    assert.match(overseas, /海外市场/);
    assert.match(overseas, /千川/);
    assert.match(overseas, /一个字都不许出现/);
    const domestic = marketRuleText('domestic');
    assert.match(domestic, /国内市场/);
    assert.match(domestic, /VPN/i);
    // 2026-12-15：label 去业务化后海外组不再有「VPN」字样，
    // 改为断言「禁用清单确实列着国内词」+「海外可选方向里有网络工具」
    assert.ok(overseas.includes('网络工具'), '海外组的可选方向里应该有「网络工具」');
    assert.equal(/\bVPN\b/.test(overseas), false, '海外组的正文里不该再出现 VPN 业务词');
  });

  test('主题能推断市场（用户说"投放"就出国内，说"VPN"就出海外）', () => {
    assert.equal(marketFromTopic('短视频投放服务，面向同行和代运营'), 'domestic');
    assert.equal(marketFromTopic('千川怎么配合自然流'), 'domestic');
    assert.equal(marketFromTopic('海外账号涨粉技巧'), 'overseas');
    assert.equal(marketFromTopic('VPN 用起来稳不稳'), 'overseas');
    assert.equal(marketFromTopic('随便聊聊'), '');
  });
});

describe('提示词模板：业务分组 + 市场隔离占位符', () => {
  const files = ['content_video.txt', 'content_post.txt'];

  test('两份模板都按市场分组，并把隔离规则交给 {MARKET_RULE}', () => {
    for (const f of files) {
      const tpl = fs.readFileSync(path.join(PROMPT_DIR, f), 'utf-8');
      assert.match(tpl, /\{MARKET_RULE\}/, `${f} 缺少 {MARKET_RULE} —— 市场隔离不会生效`);
      assert.match(tpl, /海外市场组/, `${f} 缺少海外市场组`);
      assert.match(tpl, /国内市场组/, `${f} 缺少国内市场组`);
      assert.match(tpl, /只用其中一组|只用一个市场/, `${f} 没写清"只用一组"`);
    }
  });

  test('模板里不许再出现"任选其一或结合宣传"（那是混讲的授权）', () => {
    for (const f of files) {
      const tpl = fs.readFileSync(path.join(PROMPT_DIR, f), 'utf-8');
      assert.equal(/结合宣传/.test(tpl), false, `${f} 还有"结合宣传"字样，模型会照着混讲`);
      assert.equal(/与 XNOW \/ VPN 任选其一/.test(tpl), false, `${f} 还有旧的并列写法`);
    }
  });
});

/**
 * 模板里那两套业务清单（涨粉 / VPN / 投放）以前是硬写的，跟 marketRuleText 的
 * 「只许讲这一组业务」两条指令打架。客户填了「我卖什么」以后整段换成客户的；
 * 没填就必须**一字不动**（老板机子上正跑着 40 轮，老路径不能变）。
 */
describe('业务清单可换（2026-12-13 自查：模板原来只换品牌名，业务清单没换）', () => {
  const FRUIT = {
    business: '果园直发，山东烟台红富士，坏果包赔',
    audience: '想给孩子买水果的宝妈，25-40 岁',
    payment: '加微信下单，顺丰包邮',
    cta: '点我领 5 元券',
  };

  test('填了业务 → 两套业务清单整段被换掉，锚点都留着', () => {
    const tpl = fs.readFileSync(path.join(PROMPT_DIR, 'content_video.txt'), 'utf-8');
    const out = replaceBusinessSections(tpl, MARKETS.domestic, FRUIT);
    assert.ok(out.includes('果园直发'), '客户业务没进提示词');
    assert.equal(/### 海外市场组/.test(out), false, '海外业务清单还在');
    assert.equal(/### 国内市场组/.test(out), false, '国内业务清单还在');
    assert.equal(/VPN 网络服务: 高速网络代理/.test(out), false, 'VPN 那条还在');
    assert.ok(out.includes('{MARKET_RULE}'), '锚点丢了 → marketRuleText 填不进去');
    assert.ok(out.includes('## 本次任务参数'), '锚点丢了 → 后面整段结构被吃掉');
    assert.ok(out.includes('{STRATEGY_DESC}'), '策略占位符被吃掉');
  });

  test('没填业务 → 换成中性兜底段，绝不放本项目业务进模型', () => {
    // 2026-12-15（复审 B1）：原来是「一字不动」，结果是全新安装的出厂默认
    // 直接拿 XNOW 刷量模板去出片。现在必须换成中性段。
    for (const f of ['content_video.txt', 'content_post.txt']) {
      const tpl = fs.readFileSync(path.join(PROMPT_DIR, f), 'utf-8');
      for (const ov of [{}, { business: '   ' }, { audience: '宝妈' }]) {
        const label = JSON.stringify(ov);
        const out = replaceBusinessSections(tpl, MARKETS.overseas, ov);
        assert.notEqual(out, tpl, `${f}/${label}: 空 override 必须换成中性段`);
        assert.equal(/xnow\.taikon\.top/.test(out), false, `${f}/${label}: 还留着本项目网址`);
        assert.ok(out.includes('本次任务参数'), `${f}/${label}: 锚点丢了 → 后面整段结构被吃掉`);
        assert.ok(out.includes('{MARKET_RULE}'), `${f}/${label}: MARKET_RULE 锚点丢了`);
      }
    }
  });

  test('content_post 也裁得掉，且不残留 VPN / 代理计划', () => {
    const tpl = fs.readFileSync(path.join(PROMPT_DIR, 'content_post.txt'), 'utf-8');
    const out = replaceBusinessSections(tpl, MARKETS.domestic, FRUIT);
    assert.ok(out.includes('果园直发'));
    assert.equal(/代理计划: 开 API/.test(out), false, '代理计划那条还在');
    assert.ok(out.includes('{MARKET_RULE}'));
  });

  test('硬约束换成客户口径，并明确禁止标签用别的行业词', () => {
    const sec = customConstraintSection(MARKETS.domestic, FRUIT);
    assert.ok(sec.includes('果园直发'));
    assert.ok(sec.includes('加微信下单'));
    assert.ok(/tags_zh.*这行的词/.test(sec), '少了标签护栏，模型会继续出"涨粉"标签');
    assert.ok(sec.includes('结构示范'), '少了"示例只是结构示范"那条，模型会照抄示例里的行业词');
  });

  test('业务段只有客户自己那一组，且明写只许讲这一组', () => {
    const sec = customBusinessSection(MARKETS.domestic, FRUIT);
    assert.ok(sec.includes('果园直发'));
    assert.ok(sec.includes('想给孩子买水果的宝妈'));
    assert.ok(/只讲这一组里的东西/.test(sec), '少了"只讲这一组"的收口，模型会回到模板里的老业务');
  });

  test('品牌参考段跟客户走：不再说"社交媒体增长专家"/"火速出圈"', () => {
    const tpl = fs.readFileSync(path.join(PROMPT_DIR, 'content_video.txt'), 'utf-8');
    const pf = { brand: '果园直发', brandUrl: 'guoyuan.com', fallbackTitle: 'x', strategies: {} };
    const out = replaceBusinessSections(tpl, MARKETS.domestic, FRUIT, pf);
    assert.equal(/社交媒体火速出圈/.test(out), false, '口号还是"让你的社交媒体火速出圈"');
    assert.equal(/社交媒体增长专家/.test(out), false, '角色还是"社交媒体增长专家"');
    assert.ok(out.includes('果园直发（唯一品牌）'), '品牌没换成客户的');
    assert.ok(out.includes('guoyuan.com'), '网址没换成客户的');
  });

  test('不传 profile 时品牌段也要换掉（不能把本项目品牌送进模型）', () => {
    // 2026-12-15（复审 B1）：原来是「保持原文一字不变」，结果所有没传 profile 的调用路径
    // 都把「品牌: **XNOW**」「网站: xnow.taikon.top」原样送进模型，出厂默认等于没改。
    const tpl = fs.readFileSync(path.join(PROMPT_DIR, 'content_video.txt'), 'utf-8');
    const out = replaceBusinessSections(tpl, MARKETS.domestic, FRUIT);
    assert.equal(out.includes('社交媒体火速出圈'), false, '品牌段还是本项目口号');
    assert.equal(/xnow\.taikon\.top/.test(out), false, '品牌段还留着本项目网址');
    assert.ok(out.includes('（唯一品牌）'), '没传 profile 也要用默认品牌名兜底');
  });
});

describe('封面卡上的话术跟着业务走', () => {
  const OV = { market: 'domestic', business: '本地装修、旧房翻新、厨卫改造', audience: '同城业主', cta: '同城免费量房 · 私信预约' };

  test('填了业务：「一手资源 / 小量试单」这类同行黑话不再出现在封面上', () => {
    const c = coverCopy('domestic', OV);
    assert.equal(c.soft.includes('小量试单'), false, '封面还有"想先小量试单"');
    assert.equal(c.bottom.includes('一手资源'), false, '封面还有"一手资源 · 秒授权"');
    assert.equal(c.bottom, '本地装修 · 旧房翻新 · 厨卫改造', 'bottom 应该是客户的服务清单前三项');
    assert.notEqual(c.bottom, c.cta, 'bottom 不能和 cta 一模一样，否则封面同一句出现两次');
    assert.equal(c.cta, '同城免费量房 · 私信预约');
  });

  test('只填了封面按钮、没填业务：soft/bottom 保持原样（老路径）', () => {
    const base = coverCopy('domestic');
    const c = coverCopy('domestic', { market: 'domestic', cta: '免费量房' });
    assert.equal(c.soft, base.soft);
    assert.equal(c.bottom, base.bottom);
    assert.equal(c.cta, '免费量房');
  });
});

// 2026-12-13：客户填了「我卖什么」以后，{MARKET_RULE} 那一段还在用 getMarket() 继承来的
// 内置受众/付款口径 —— 卖装修的客户，提示词里照样写着「受众是国内做短视频的同行、代运营」
// 「付款只许用微信/支付宝/USDT」。另外两个换业务的函数早就是"填了才写那行"，只漏了这里。
describe('只填「我卖什么」时，内置的同行受众/付款话术不许跟进提示词', () => {
  const onlyBiz = { market: 'domestic', business: '新房整装、老房翻新、厨卫改造' };

  test('不再继承「同行、代运营」和「微信/支付宝/USDT」', () => {
    const out = marketRuleText('domestic', onlyBiz);
    assert.equal(/做短视频的同行|代运营/.test(out), false, '还在讲同行/代运营');
    assert.equal(/微信|支付宝|USDT/.test(out), false, '还在讲微信/支付宝/USDT');
    assert.equal(out.includes('受众是'), false, '受众那句应该整句不出现，不是留个空壳');
    assert.equal(out.includes('付款/联系口径'), false, '付款那行应该整行不出现');
    assert.match(out, /新房整装、老房翻新、厨卫改造/, '客户自己的业务必须在');
  });

  test('三样都填 → 三行都在（填全的机器不受影响）', () => {
    const out = marketRuleText('domestic', { market: 'domestic', business: '猫粮猫玩具', audience: '养猫的人', payment: '后台下单付 USDT' });
    assert.match(out, /受众是 养猫的人/);
    assert.match(out, /只许讲这一组业务：猫粮猫玩具/);
    assert.match(out, /付款\/联系口径只许用：后台下单付 USDT/);
  });

  test('一项没填 → 走中性内置兜底（不再是某家的业务口径）', () => {
    // 2026-12-15：出厂默认改成中性占位，不再固定成「做短视频的同行 / 微信支付宝」
    const out = marketRuleText('domestic', null);
    assert.equal(/做短视频的同行|代运营/.test(out), false, `内置还带行业口径: ${out}`);
    assert.match(out, /你自己卖的商品或服务/, '内置必须是中性占位，提示用户去填');
  });
});

// 2026-12-13：通用性审计抓到的两个真问题
describe('只改「这套业务属于」下拉也要生效（原来 hasBiz 不含 myMarket，存成空串 = 白改）', () => {
  test('四个业务框全空、只填 myMarket=domestic → 覆盖对象必须带 market', () => {
    const o = buildOverride({ myMarket: 'domestic' });
    assert.ok(o, '不能返回 null，否则下拉等于没存');
    assert.equal(o.market, 'domestic');
  });

  test('只填 myMarket=overseas 也认', () => {
    const o = buildOverride({ myMarket: 'overseas' });
    assert.ok(o);
    assert.equal(o.market, 'overseas');
  });

  test('一项都没填 → null，仍然完全走内置', () => {
    assert.equal(buildOverride({ myMarket: '', myBusiness: '' }), null);
  });
});

describe('七条策略的 weight 不能有重复键（原来 ad_delivery 写了两次，后一个 15 覆盖了注释要的 5）', () => {
  test('ad_delivery 的权重是 5', () => {
    const s = getStrategy('ad_delivery');
    assert.ok(s, '策略必须存在');
    assert.equal(s.weight, 5, '权重被重复键顶成 15 了');
  });
});

// 2026-12-13 第二轮复审：装到别人机器上不能印本项目的域名
describe('封面按钮：没填网址时不许出现 xnow.taikon.top', () => {
  test('只填业务、不填网址 → 封面文案里没有本项目域名，也不是空按钮', () => {
    const c = coverCopy('overseas', { business: '果园直发' });
    assert.equal(/xnow\.taikon\.top/i.test(c.cta), false, 'cta 还带着本项目域名');
    assert.equal(/xnow\.taikon\.top/i.test(c.ctaPlain), false, 'ctaPlain 还带着本项目域名');
    assert.ok(String(c.cta).trim().length > 0, '摘域名不能摘成空按钮');
    assert.ok(String(c.ctaPlain).trim().length > 0);
  });

  test('填了客户网址 → 换成客户的网址', () => {
    const c = coverCopy('overseas', { business: '果园直发', brandUrl: 'myfruit.shop' });
    assert.match(c.cta, /myfruit\.shop/);
    assert.equal(/xnow\.taikon\.top/i.test(c.cta), false);
  });

  test('swapBrandHost 传空 url 必须原样返回（提示词模板靠这条不被挖空）', () => {
    const tpl = '网站: {brandUrl} | 口号: 全网最省';
    assert.equal(swapBrandHost(tpl, ''), tpl);
    const tpl2 = '海外市场组（xnow.taikon.top 主站）';
    assert.equal(swapBrandHost(tpl2, ''), tpl2, '模板里的域名不能被摘，否则会挖出残句');
  });

  test('市场不匹配时即使填了网址，封面也不许残留本项目域名', () => {
    // override.market=domestic，但抽到的是海外封面 → getMarket 走 :104 直接返回 base，
    // 域名换不掉。旧逻辑只看 brandUrl 非空就原样返回，照样印 xnow.taikon.top。
    const c = coverCopy('overseas', { market: 'domestic', business: '新房整装', brandUrl: 'myreno.cn' });
    assert.equal(/xnow\.taikon\.top/i.test(c.cta), false, 'cta 残留本项目域名');
    assert.equal(/xnow\.taikon\.top/i.test(c.ctaPlain), false, 'ctaPlain 残留本项目域名');
  });
});
