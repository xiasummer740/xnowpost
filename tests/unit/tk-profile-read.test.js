/**
 * 「改完资料，软件里的粉丝数/头像跟不跟得上」这件事的守卫。
 *
 * 背景（2026-12-20 老板现场）：
 *   TK01 在软件里改资料「✅ 成功」，回账号页粉丝数还是 2546（主页 2549）、
 *   头像还是旧标 —— 因为改资料那条路既不写 followers，头像也只读 DOM 的旧 CDN 地址。
 *
 *   修法是把主页读取逻辑收成一份（src/tk-profile-read.js），这本用例守三件事：
 *     · 头像地址一律 JSON 优先（DOM 换过头像后还在指旧图）
 *     · 计数不会被「页面没渲染完」抹空
 *     · 「头像换没换」的比较不能跨口径（DOM 缩略图 vs JSON 大图，同一张图路径本来就不同）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { avatarUrlOf, comparableAvatarUrls, keepCount } from '../../src/tk-profile-read.js';

const DOM_THUMB = 'https://p16-sign.tiktokcdn-eu.com/tos-alisg-avt-0068/8846dae0~tplv-tiktokx-cropcenter:100:100.webp';
const JSON_LARGE = 'https://p19-sign.tiktokcdn-us.com/tos-useast2a-avt-0068-euttp/ff3defa5~tplv-tiktokx-cropcenter:1080:1080.jpeg';

test('avatarUrlOf：页面 JSON 的 avatarLarger 优先，拿不到才退回 DOM', () => {
  assert.equal(avatarUrlOf({ avatar: DOM_THUMB, avatarJson: JSON_LARGE }), JSON_LARGE);
  assert.equal(avatarUrlOf({ avatar: DOM_THUMB, avatarJson: '' }), DOM_THUMB);
  assert.equal(avatarUrlOf({ avatar: '  ', avatarJson: '' }), '');
  assert.equal(avatarUrlOf(null), '');
});

test('comparableAvatarUrls：两边都有 JSON 才比 JSON（同一把尺子）', () => {
  assert.deepEqual(
    comparableAvatarUrls({ avatar: DOM_THUMB, avatarJson: JSON_LARGE }, { avatar: DOM_THUMB, avatarJson: JSON_LARGE }),
    [JSON_LARGE, JSON_LARGE],
  );
});

test('comparableAvatarUrls：一边只有 DOM 时退回 DOM 对 DOM，绝不跨口径比', () => {
  // 这正是复审 P1 的口径问题：保存前 6 秒只读到 DOM 缩略图（cropcenter:100:100），
  // 保存后 JSON 一到手是 cropcenter:1080:1080 —— 同一张图两条路径，
  // 跨口径比会误报「头像已生效」，同口径（都取 DOM）才是旧版一直用的安全比法。
  assert.deepEqual(
    comparableAvatarUrls({ avatar: DOM_THUMB, avatarJson: '' }, { avatar: DOM_THUMB, avatarJson: JSON_LARGE }),
    [DOM_THUMB, DOM_THUMB],
  );
  assert.deepEqual(
    comparableAvatarUrls({ avatar: DOM_THUMB, avatarJson: '' }, { avatar: DOM_THUMB, avatarJson: '' }),
    [DOM_THUMB, DOM_THUMB],
  );
  // 一侧完全没有地址 → 不给可比对（调用方判「没变」，交给内容哈希兜底）
  assert.deepEqual(comparableAvatarUrls({ avatar: '', avatarJson: '' }, { avatar: '', avatarJson: JSON_LARGE }), ['', '']);
});

test('keepCount：抓到值用新值，元素在但空就清空，元素不在保留旧值', () => {
  const prev = { followers: '2546', following: '9160', likes: '12' };
  assert.equal(keepCount(prev, { followers: '2549', countsSeen: { followers: true } }, 'followers'), '2549');
  // 页面还没渲染出计数元素 → 不许把已有数字抹成空
  assert.equal(keepCount(prev, { followers: '', countsSeen: { followers: false } }, 'followers'), '2546');
  // 元素在、文本空 = 平台把数字藏了（隐私设置）→ 清掉陈数据
  assert.equal(keepCount(prev, { followers: '', countsSeen: { followers: true } }, 'followers'), '');
  assert.equal(keepCount({}, null, 'followers'), '');
});
