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
} from '../../src/engine/market.js';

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
    // 自己的词表不能出现在自己的禁用清单里
    assert.equal(/\bVPN\b/.test(overseas.replace(/高速 VPN|VPN 网络服务/g, '')), true, '海外组本来就该讲 VPN');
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
