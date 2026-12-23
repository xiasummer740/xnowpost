/**
 * 自定义市场注册表（2026-12-22 老板口径：「市场改成可自定义列表（行业词库可编辑，
 * 不再只有海外/国内）」）。
 *
 * 这里守四件事：
 *  1. 没有 markets.json（老机器）时，市场清单**恰好**是内置两个 —— 行为一字不变；
 *  2. 脏文件不炸、脏 key 不落盘（撞内置 overseas/domestic 的整项丢掉）；
 *  3. isolate 编译成 marketLeak 吃的 {re, why}，且正则元字符不把检测拼坏；
 *  4. 自定义项的 market 定义形状跟内置一致（cover 四件套 + forbidden + forbiddenWords），
 *     getMarket / coverCopy / marketLeak 一行逻辑都不用改就能用。
 *
 * ⚠️ 本文件只 import src/market-registry.js 也跑得通 —— 这也是「它和 engine/market.js
 * 的循环 import 不会死锁」的活证据（见该文件头部的说明）。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs-extra';
import os from 'node:os';
import path from 'node:path';

import {
  readCustomMarkets, allMarketKeys, marketDef, isKnownMarket, saveCustomMarkets, marketOptions,
} from '../../src/market-registry.js';

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'xnowpost-markets-'));
}

function writeMarkets(markets) {
  const dir = tmpDir();
  const file = path.join(dir, 'config', 'markets.json');
  fs.ensureDirSync(path.dirname(file));
  fs.writeJsonSync(file, { markets });
  return file;
}

describe('读不到 / 读坏 → 空列表', () => {
  test('文件不存在返回 []，allMarketKeys 恰为内置两个', () => {
    const file = path.join(tmpDir(), 'config', 'markets.json');
    assert.deepEqual(readCustomMarkets(file), []);
    assert.deepEqual(allMarketKeys(file), ['overseas', 'domestic']);
  });

  test('文件内容不是 JSON 返回 []（不能让坏配置挡住出片）', () => {
    const dir = tmpDir();
    const file = path.join(dir, 'markets.json');
    fs.writeFileSync(file, '{ 这不是 JSON', 'utf-8');
    assert.deepEqual(readCustomMarkets(file), []);
  });

  test('markets 不是数组返回 []', () => {
    const dir = tmpDir();
    const file = path.join(dir, 'markets.json');
    fs.writeJsonSync(file, { markets: 'petfood' });
    assert.deepEqual(readCustomMarkets(file), []);
  });
});

describe('规范化', () => {
  test('key 撞内置整项丢弃，非法 key 也丢', () => {
    const file = writeMarkets([
      { key: 'overseas', label: '想改海外', isolate: ['千川'] },
      { key: 'domestic', label: '想改国内' },
      { key: 'PetFood', label: '大写开头' },        // 合法：会先 toLowerCase
      { key: '9lives', label: '数字开头' },         // 非法
      { key: 'a', label: '太短' },                  // 非法（至少 2 位）
      { key: 'pet_food-2', label: '宠物食品' },
    ]);
    const list = readCustomMarkets(file);
    assert.deepEqual(list.map((m) => m.key), ['petfood', 'pet_food-2']);
    assert.deepEqual(allMarketKeys(file), ['overseas', 'domestic', 'petfood', 'pet_food-2']);
    // 内置的 label 一个字节都没被改到
    assert.equal(marketDef('overseas', file).label, '海外市场');
  });

  test('label 空且其它字段全空 → 丢弃；同 key 只认第一个', () => {
    const file = writeMarkets([
      { key: 'empty', label: '  ', business: '', isolate: [] },
      { key: 'petfood', label: '宠物食品' },
      { key: 'petfood', label: '重复的' },
    ]);
    assert.deepEqual(readCustomMarkets(file).map((m) => m.label), ['宠物食品']);
  });

  test('isolate 去重、trim、去空串', () => {
    const file = writeMarkets([{ key: 'petfood', label: '宠物食品', isolate: [' 千川 ', '千川', '', 42, 'VPN'] }]);
    assert.deepEqual(readCustomMarkets(file)[0].isolate, ['千川', 'VPN']);
  });
});

describe('marketDef：自定义项转成内置同形状', () => {
  const file = writeMarkets([{
    key: 'petfood',
    label: '宠物食品',
    business: '猫粮猫玩具',
    isolate: ['千川', 'VPN', 'DOU+'],
  }]);

  test('形状与内置一致：label / cover 四件套 / forbidden / forbiddenWords', () => {
    const def = marketDef('petfood', file);
    assert.equal(def.key, 'petfood');
    assert.equal(def.label, '宠物食品');
    assert.equal(def.business, '猫粮猫玩具');
    assert.deepEqual(Object.keys(def.cover).sort(), ['bottom', 'cta', 'ctaPlain', 'soft']);
    assert.ok(def.cover.cta && def.cover.ctaPlain, '没填封面按钮也要有兜底，不能出空按钮');
    assert.deepEqual(def.forbiddenWords, ['千川', 'VPN', 'DOU+']);
    assert.equal(def.forbidden.length, 3);
    assert.equal(typeof def.forbidden[0].re.test, 'function');
    assert.ok(def.forbidden.every((r) => typeof r.why === 'string' && r.why));
  });

  test('isolate 编译成正则，且正则元字符被转义（DOU+ 不会拼坏）', () => {
    const def = marketDef('petfood', file);
    const hit = def.forbidden.find((r) => r.re.test('这个 DOU+ 套餐'));
    assert.ok(hit, 'DOU+ 应该能命中');
    assert.ok(def.forbidden.find((r) => r.re.test('我们的千川账户')));
    assert.ok(def.forbidden.find((r) => r.re.test('稳定 vpn')), '英文隔离词大小写都该命中');
    // 反过来：没填的词不该命中，且自定义市场不继承内置的禁用词表
    assert.ok(!def.forbidden.some((r) => r.re.test('星图')), '自定义市场不该继承内置禁用词');
  });

  test('isolate 空 = 不检测串台（forbidden 空数组）', () => {
    const f2 = writeMarkets([{ key: 'petfood', label: '宠物食品' }]);
    const def = marketDef('petfood', f2);
    assert.deepEqual(def.forbidden, []);
    assert.deepEqual(def.forbiddenWords, []);
  });

  test('未知 key 返回 null，内置 key 返回 MARKETS 原件', () => {
    assert.equal(marketDef('nope', file), null);
    assert.equal(marketDef('', file), null);
    assert.equal(marketDef('overseas', file).label, '海外市场');
    assert.equal(marketDef('domestic', file).label, '国内市场');
  });
});

describe('保存', () => {
  test('saveCustomMarkets 规范化后落盘，回读一致', () => {
    const file = path.join(tmpDir(), 'config', 'markets.json');
    const saved = saveCustomMarkets([
      { key: 'petfood', label: ' 宠物食品 ', isolate: ['千川', ' 千川 ', ''] },
      { key: 'overseas', label: '撞内置' },
    ], file);
    assert.deepEqual(saved.map((m) => m.key), ['petfood']);
    assert.equal(fs.readJsonSync(file).markets[0].label, '宠物食品');
    assert.deepEqual(readCustomMarkets(file), saved);
  });

  test('保存空列表 = 清空（用户把自定义市场全删了）', () => {
    const file = writeMarkets([{ key: 'petfood', label: '宠物食品' }]);
    saveCustomMarkets([], file);
    assert.deepEqual(readCustomMarkets(file), []);
    assert.deepEqual(marketOptions(file).map((o) => o.key), ['overseas', 'domestic']);
  });
});

describe('给界面用的 marketOptions / isKnownMarket', () => {
  test('内置两项带 builtin=true 且排在最前', () => {
    const file = writeMarkets([{ key: 'petfood', label: '宠物食品' }]);
    const opts = marketOptions(file);
    assert.deepEqual(opts.map((o) => o.key), ['overseas', 'domestic', 'petfood']);
    assert.deepEqual(opts.map((o) => !!o.builtin), [true, true, false]);
    assert.equal(opts[2].label, '宠物食品');
  });

  test('isKnownMarket：内置认、当前自定义认、别的都不认', () => {
    const file = writeMarkets([{ key: 'petfood', label: '宠物食品' }]);
    assert.equal(isKnownMarket('overseas', file), true);
    assert.equal(isKnownMarket('petfood', file), true);
    assert.equal(isKnownMarket(' PETFOOD ', file), true);
    assert.equal(isKnownMarket('nope', file), false);
    assert.equal(isKnownMarket('', file), false);
    assert.equal(isKnownMarket(null, file), false);
  });
});

describe('端到端：数据目录里放了 markets.json，引擎侧就认得（getMarket / marketLeak）', () => {
  test('未配置时市场清单与串台检测跟改动前一致；配置后自定义市场参与检测', async () => {
    const dir = tmpDir();
    const old = process.env.XNOWPOST_DATA_DIR;   // dataPath() 每次调用都重新解析，改完立即生效
    process.env.XNOWPOST_DATA_DIR = dir;
    try {
      const market = await import('../../src/engine/market.js');
      // ① 没有 markets.json：清单不多不少两个，海外照样把千川当串台
      assert.deepEqual(market.marketKeys(), ['overseas', 'domestic']);
      assert.equal(market.getMarket('overseas').label, '海外市场');
      assert.equal(market.otherMarket('petfood'), '');
      assert.deepEqual(market.marketLeak({ t: '千川投放' }, 'overseas').length >= 1, true);
      assert.deepEqual(market.marketLeak({ t: '千川投放' }, 'domestic'), []);

      // ② 建一个自定义市场：隔离词里填「千川」
      saveCustomMarkets([{ key: 'petfood', label: '宠物食品', business: '猫粮', isolate: ['千川'] }]);
      assert.deepEqual(market.marketKeys(), ['overseas', 'domestic', 'petfood']);
      assert.equal(market.getMarket('petfood').label, '宠物食品');
      const hits = market.marketLeak({ title: '千川投放经验' }, 'petfood');
      assert.equal(hits.length, 1);
      assert.equal(hits[0].term, '千川');
      // 不填 isolate 的自定义市场 = 不检测串台
      saveCustomMarkets([{ key: 'petfood', label: '宠物食品' }]);
      assert.deepEqual(market.marketLeak({ title: '千川投放经验' }, 'petfood'), []);
      // ③ 内置两个市场的隔离词不受影响（护栏还在）
      assert.ok(market.MARKETS.overseas.forbidden.length > 0);
      assert.ok(market.getMarket('overseas').forbidden.some((r) => r.re.test('千川')));
    } finally {
      if (old === undefined) delete process.env.XNOWPOST_DATA_DIR;
      else process.env.XNOWPOST_DATA_DIR = old;
    }
  });
});
