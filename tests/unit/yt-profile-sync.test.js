/**
 * `scripts/yt-profile-sync.mjs` 的解析函数测试（2026-11-15 真机数据）。
 *
 * 这轮新增两件事，都必须有测试：
 *   · `extractHandle()`   —— Studio 首页不显示 @handle，只能从频道页头部读；
 *     handle 允许中文（实测 `@夏天-j8o7j`），所以正则不能只写 `[A-Za-z0-9._-]`。
 *   · `extractChannelId()` —— Studio 的 URL 里带 `/channel/UC…`，没有它就打不开频道页。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { extractHandle, extractChannelId, extractFromText, extractVideoCount } from '../../scripts/yt-profile-sync.mjs';

test('extractHandle：真机频道页头部文本（含中文 handle）', () => {
  const head = '夏天\n@夏天-j8o7j\n详细了解此频道';
  assert.equal(extractHandle(head), '夏天-j8o7j');
});

test('extractHandle：英文 handle / 带点号和下划线', () => {
  assert.equal(extractHandle('Some Channel @some.channel_1 详细了解此频道'), 'some.channel_1');
});

test('extractHandle：从整页文本里也能取（兜底路径）', () => {
  const body = '跳过导航 创建 首页 Shorts 订阅 我 夏天 @夏天-j8o7j 详细了解此频道 …更多 自定义频道';
  assert.equal(extractHandle(body), '夏天-j8o7j');
});

test('extractHandle：没有 @ 就是空串（不能瞎猜）', () => {
  assert.equal(extractHandle('夏天 详细了解此频道'), '');
  assert.equal(extractHandle(''), '');
  assert.equal(extractHandle(null), '');
});

test('extractHandle：句尾标点要剔掉', () => {
  assert.equal(extractHandle('频道 @abc.def，'), 'abc.def');
});

test('extractChannelId：从 Studio URL 取频道 id', () => {
  const url = 'https://studio.youtube.com/channel/UCe1laEkVoKl3KWJ0amn8V9Q?hl=zh-CN';
  assert.equal(extractChannelId(url), 'UCe1laEkVoKl3KWJ0amn8V9Q');
  assert.equal(extractChannelId('https://studio.youtube.com/'), '');
  assert.equal(extractChannelId(''), '');
});

test('extractFromText：0 订阅的新频道（真机文案，按行）仍能解析出 0', () => {
  // ⚠️ 必须是**按行**的文本（innerText 原样），压成一行会让解析器一行都认不出来
  const text = [
    '频道分析', '当前订阅人数', '0', '查看实时统计', '摘要', '过去 28 天',
    '观看次数', '0', '—', '观看时长（小时）', '0.0', '—',
  ].join('\n');
  const got = extractFromText(text);
  assert.equal(got.subscribers, 0);
  assert.equal(got.views, 0);
  assert.equal(got.videos, undefined, '0 视频的新频道没有「视频」标签，不能瞎给 0');
});

/**
 * 真机 innerText 是**制表符分隔**的（2026-11-15 抓到）：
 *   `观看次数\t0\t`、`观看时长（小时）\t0.0\t`
 * 第一版按 \n 切 → 标签和值挤一行 → views 永远是 null（订阅因为是两行所以能读到）。
 */
test('extractFromText：真机制表符排版（观看次数\\t0\\t）要读得到', () => {
  const text = [
    '频道分析', '当前订阅人数', '0', '查看实时统计',
    '摘要', '过去 28 天', '观看次数\t0\t', '—', '观看时长（小时）\t0.0\t', '—',
  ].join('\n');
  const got = extractFromText(text);
  assert.equal(got.views, 0, '制表符排版下 views 必须能读到 0');
  assert.equal(got.subscribers, 0);
});

test('extractFromText：有视频数时三个数都能落位（订阅/观看/视频各自不串）', () => {
  const text = [
    '频道分析', '当前订阅人数', '1.2K',
    '摘要', '过去 28 天', '观看次数\t34,567\t', '观看时长（小时）\t120\t', '视频\t42\t',
  ].join('\n');
  const got = extractFromText(text);
  assert.equal(got.subscribers, 1200);
  assert.equal(got.views, 34567);
  assert.equal(got.videos, 42, '观看时长那 120 不能被当成视频数');
});

/**
 * 视频数的唯一来源（2026-11-15 真发三条之后才发现）：Studio 首页摘要卡里**没有**这一项，
 * 公开频道页头部写的是 `@夏天-j8o7j · 3 个视频`。
 */
test('extractVideoCount：频道页头部「· 3 个视频」→ 3', () => {
  assert.equal(extractVideoCount('夏天\n@夏天-j8o7j · 3 个视频\n详细了解此频道'), 3);
  assert.equal(extractVideoCount('Some Channel @x · 1.2K videos'), 1200);
  assert.equal(extractVideoCount('三个视频'), 3);
  assert.equal(extractVideoCount('@x · 12 个短视频'), 12);
});

test('extractVideoCount：没有视频数就返回 null（别拿观看次数充数）', () => {
  assert.equal(extractVideoCount('当前订阅人数 0 观看次数 0 观看时长（小时）0.0'), null);
  assert.equal(extractVideoCount(''), null);
});
