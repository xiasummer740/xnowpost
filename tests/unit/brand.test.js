/**
 * 品牌归一（2026-11-04 用户口径）
 *
 *   「G:\...\26104 这个路径下的业务也可以做，不要出现上游品牌，用我的品牌 XNOW」
 *
 * 这条链有三处会漏出上游品牌：① 提示词里被写死 ② 模型从截图/素材里照抄 ③ 发布文案 txt。
 * 这个文件守的是「替换表真的管用」+「提示词模板里一个字都不许有」。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'fs-extra';

import {
  BRAND,
  sanitizeBrand,
  sanitizeBrandDeep,
  findUpstreamBrand,
  stripBrandForImage,
  brandLineFor,
} from '../../src/engine/brand.js';
import { STRATEGIES_FOR_TEST } from '../../src/engine/strategy.js';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const PROMPT_DIR = path.join(ROOT, 'config', 'prompts');

describe('上游品牌 → XNOW', () => {
  test('工作室招牌整体换掉，不留「千川工作室」这种半截', () => {
    assert.equal(sanitizeBrand('亦凡千川工作室'), 'XNOW');
    assert.equal(sanitizeBrand('来自亦凡千川工作室的一手资源'), '来自XNOW的一手资源');
    assert.equal(sanitizeBrand('亦凡千川'), 'XNOW');
    assert.equal(sanitizeBrand('千川工作室'), 'XNOW');
    assert.equal(sanitizeBrand('亦凡出品'), 'XNOW出品');
  });

  test('平台内部术语换成业务名（TikTok 观众不认识"千川"）', () => {
    assert.equal(sanitizeBrand('千川播放'), '付费流量播放');
    assert.equal(sanitizeBrand('千川点赞'), '互动点赞');
    assert.equal(sanitizeBrand('千川观场'), '直播观场');
    assert.equal(sanitizeBrand('千川'), '付费流量');
  });

  test('拼音 / 英文写法也归一（大小写都算）', () => {
    assert.equal(sanitizeBrand('qianchuan delivery'), 'XNOW delivery');
    assert.equal(sanitizeBrand('Qian Chuan'), 'XNOW');
    assert.equal(sanitizeBrand('Yifan studio'), 'XNOW studio');
    assert.equal(sanitizeBrand('YI-FAN'), 'XNOW');
  });

  test('幂等：跑两遍结果一样（发布前会再兜一次，不能越洗越乱）', () => {
    const once = sanitizeBrand('亦凡千川工作室 千川播放 yifan');
    assert.equal(sanitizeBrand(once), once);
    assert.equal(once, 'XNOW 付费流量播放 XNOW');
  });

  test('不误伤：品牌名和正常文案原样保留', () => {
    assert.equal(sanitizeBrand('XNOW 让你的社交媒体火速出圈'), 'XNOW 让你的社交媒体火速出圈');
    assert.equal(sanitizeBrand('这条视频播放量破十万'), '这条视频播放量破十万');
    assert.equal(sanitizeBrand(''), '');
  });

  test('非字符串安全（null / undefined / 数字）', () => {
    assert.equal(sanitizeBrand(null), null);
    assert.equal(sanitizeBrand(undefined), undefined);
    assert.equal(sanitizeBrand(123), 123);
  });
});

describe('sanitizeBrandDeep：整个内容对象递归归一', () => {
  test('嵌套字段都改到，并报出被改的路径', () => {
    const content = {
      title_zh: '亦凡千川工作室的投放清单',
      title_en: 'Qianchuan delivery list',
      scenes: [
        { scene_text_zh: '千川播放一天起量', scene_text_en: 'Yifan boost' },
        { scene_text_zh: '没问题的分镜', scene_text_en: 'clean scene' },
      ],
      tags_zh: ['亦凡', '投放'],
      duration: 7,
    };
    const changed = sanitizeBrandDeep(content);
    assert.equal(content.title_zh, 'XNOW的投放清单');
    assert.equal(content.title_en, 'XNOW delivery list');
    assert.equal(content.scenes[0].scene_text_zh, '付费流量播放一天起量');
    assert.equal(content.scenes[0].scene_text_en, 'XNOW boost');
    assert.equal(content.scenes[1].scene_text_zh, '没问题的分镜');
    assert.deepEqual(content.tags_zh, ['XNOW', '投放']);
    assert.equal(content.duration, 7, '数字不许动');
    assert.deepEqual(changed.sort(), [
      'scenes[0].scene_text_en',
      'scenes[0].scene_text_zh',
      'tags_zh[0]',
      'title_en',
      'title_zh',
    ].sort());
  });

  test('本来就是干净内容时返回空数组（日志里不该出现"归一"噪音）', () => {
    const content = { title_zh: 'XNOW 投放服务', scenes: [{ scene_text_zh: '一手资源秒授权' }] };
    assert.deepEqual(sanitizeBrandDeep(content), []);
  });
});

describe('stripBrandForImage：生图 prompt 一点品牌字样都不带', () => {
  test('品牌名和网址都剔掉，其余画面描述保留', () => {
    assert.equal(
      stripBrandForImage('XNOW service dashboard UI mockup, clean modern interface, no text'),
      'service dashboard UI mockup, clean modern interface, no text',
    );
    assert.equal(stripBrandForImage('xnow.taikon.top banner, city night'), 'banner, city night');
    assert.equal(stripBrandForImage('woman checking phone on couch, dim room'), 'woman checking phone on couch, dim room');
  });

  test('剔完不留多余标点/空格，幂等', () => {
    const once = stripBrandForImage('logo XNOW ,  clean scene');
    assert.equal(once, 'logo, clean scene');
    assert.equal(stripBrandForImage(once), once);
    assert.equal(stripBrandForImage(''), '');
    assert.equal(stripBrandForImage(null), null);
  });

  test('只有品牌时归空（调用方要能看出「这 prompt 没内容了」）', () => {
    assert.equal(stripBrandForImage('XNOW'), '');
  });
});

describe('findUpstreamBrand：兜底哨兵', () => {  test('命中上游写法', () => {
    assert.deepEqual(findUpstreamBrand('亦凡千川工作室'), ['亦凡', '千川']);
    assert.deepEqual(findUpstreamBrand('qianchuan'), ['qianchuan']);
    assert.deepEqual(findUpstreamBrand('yifan'), ['yifan']);
  });

  test('已归一的文案不再命中', () => {
    assert.deepEqual(findUpstreamBrand('XNOW 付费流量播放 互动点赞'), []);
    assert.deepEqual(findUpstreamBrand(''), []);
    assert.deepEqual(findUpstreamBrand(null), []);
  });
});

describe('提示词模板里不许出现上游品牌', () => {
  const files = ['content_video.txt', 'content_post.txt'];

  test('两个模板都没有上游品牌写法', () => {
    for (const f of files) {
      const tpl = fs.readFileSync(path.join(PROMPT_DIR, f), 'utf-8');
      assert.deepEqual(findUpstreamBrand(tpl), [], `${f} 里写了上游品牌：${findUpstreamBrand(tpl).join(', ')}`);
    }
  });

  test('两个模板都带「短视频投放 & 互动数据服务」方向，且品牌只写 XNOW', () => {
    for (const f of files) {
      const tpl = fs.readFileSync(path.join(PROMPT_DIR, f), 'utf-8');
      assert.match(tpl, /短视频投放 & 互动数据服务/, `${f} 缺少投放业务方向`);
      assert.match(tpl, /XNOW（唯一品牌）/, `${f} 缺少唯一品牌声明`);
      assert.match(tpl, /秒授权/, `${f} 的投放卖点没写全`);
    }
  });

  test('投放策略在抽签池里（否则永远不会被轮到）', () => {
    const s = STRATEGIES_FOR_TEST.ad_delivery;
    assert.ok(s, '缺少 ad_delivery 策略');
    assert.equal(s.label, '付费投放');
    assert.ok(s.weight > 0, '权重必须大于 0，否则永远抽不到');
    assert.deepEqual(findUpstreamBrand(s.desc), [], '策略描述里出现了上游品牌');
    assert.ok(BRAND === 'XNOW');
  });
});

describe('brandLineFor：文案末尾那行品牌网址', () => {
  test('「不留联系方式」开着 → 填了网址也一个字不拼', () => {
    assert.equal(brandLineFor({ noContact: true, brandUrl: 'xnow.taikon.top' }), '');
  });

  test('没开 + 填了网址 → 末尾一行', () => {
    assert.equal(brandLineFor({ noContact: false, brandUrl: 'xnow.taikon.top' }), '\nxnow.taikon.top');
  });

  test('没填 / 全空格 / 空对象 → 都不拼', () => {
    assert.equal(brandLineFor({ noContact: false }), '');
    assert.equal(brandLineFor({ noContact: false, brandUrl: '   ' }), '');
    assert.equal(brandLineFor({}), '');
    assert.equal(brandLineFor(), '');
  });
});
