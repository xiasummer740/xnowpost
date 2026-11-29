/**
 * YouTube 适配器的「事实测试」（2026-11-15 真机校准后补）。
 *
 * 为什么这些断言值得钉住：
 *   · 旧版 `SEL.createBtn` 里写着 `#create-icon` —— **新版 Studio 根本没有这个 id**，
 *     探针实测 count=0。而 `upload()` 先找 `input[type=file]`（点上传前也不存在），
 *     所以整条上传路径在真机上必然失败，且报错指向"找不到 CREATE 按钮"。
 *   · 真正能用的是首页的 `#upload-button`（文字「上传视频」）；发布按钮是 `#done-button`；
 *     可见性单选是 `name=PUBLIC`。
 *   · `typeIntoBox()` 填完必须**读回比对**：TikTok 那边的教训是只 fill() 不触发 onChange，
 *     保存后等于没改。这里用假 page 证明"读回不一致会补一次 insertText"。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { SEL, pickSelector, typeIntoBox, youtubeAdapter, classifyPublishOutcome, normalizeVideoUrl } from '../../src/publisher/youtube.js';
import { getAdapter, hasAdapter, REGISTERED_ADAPTERS } from '../../src/publisher/adapters.js';

test('SEL：用的是真机校准过的入口，不是 `#create-icon`', () => {
  assert.ok(SEL.uploadBtn.includes('#upload-button'), '上传入口必须有 #upload-button');
  assert.equal(
    [...SEL.uploadBtn, ...SEL.createBtn].some((s) => s.includes('#create-icon')),
    false,
    '#create-icon 在 2026 版 Studio 不存在（探针 count=0），别再写回去',
  );
  assert.ok(SEL.publishBtn.includes('#done-button'));
  assert.ok(SEL.publicRadio.some((s) => s.includes('name="PUBLIC"')));
  assert.ok(SEL.notForKids.some((s) => s.includes('VIDEO_MADE_FOR_KIDS_NOT_MFK')));
  assert.ok(SEL.titleBox.includes('#textbox'));
});

test('适配器实现了 prepare（dry-run 才能走到发布前最后一步）', () => {
  assert.equal(typeof youtubeAdapter.prepare, 'function');
  assert.equal(youtubeAdapter.platform, 'youtube');
});

/**
 * 注册表必须**只有一份**（2026-11-15 真 bug）：
 * 注册原来写在 CLI 入口 `src/publisher/index.js` 的模块顶层，界面那条路
 * （`electron/main.js` 的 publishOne）从没导入过 → `getAdapter('youtube')` 是 null
 * → 回退到"else 就 publishToTikTok" → 拿 YT01 去跑 TikTok 发布器。
 */
test('adapters.js：导入注册表就能拿到 youtube（界面/CLI 共用同一份）', () => {
  assert.equal(hasAdapter('youtube'), true);
  assert.equal(getAdapter('youtube'), youtubeAdapter);
  assert.equal(getAdapter('YOUTUBE'), youtubeAdapter, '大小写不敏感');
});

test('adapters.js：老实现（tiktok / instagram）不在注册表里 —— 调用方要回退', () => {
  assert.equal(hasAdapter('tiktok'), false);
  assert.equal(hasAdapter('instagram'), false);
  assert.deepEqual(REGISTERED_ADAPTERS.map((a) => a.platform), ['youtube']);
});

/** 假 page：只实现 typeIntoBox 用到的那几个方法 */
function fakePage({ onType }) {
  const texts = ['旧标题', '旧描述'];
  const calls = [];
  const box = (i) => ({
    click: async () => { calls.push(`click:${i}`); },
    textContent: async () => texts[i],
  });
  return {
    calls,
    texts,
    locator: () => ({ nth: (i) => box(i), first: () => box(0), count: async () => texts.length }),
    keyboard: {
      press: async (k) => { calls.push(`press:${k}`); },
      type: async (t) => { calls.push('type'); await onType(texts, t); },
      insertText: async (t) => { calls.push('insertText'); texts[0] = t; },
    },
    waitForTimeout: async () => {},
  };
}

test('typeIntoBox：逐字输入一次成功时不补 insertText，读回等于原值', async () => {
  const page = fakePage({ onType: async (texts, t) => { texts[0] = t; } });
  const back = await typeIntoBox(page, 0, 'XNOW 新标题', () => {});
  assert.equal(back, 'XNOW 新标题');
  assert.equal(page.calls.includes('insertText'), false);
  assert.deepEqual(page.calls.slice(0, 2), ['click:0', 'press:Control+A']);
});

test('typeIntoBox：逐字输入没落地（读回不一致）→ 用 insertText 补一次', async () => {
  // 模拟 React 没收到 onChange：type 之后输入框还是旧值
  const page = fakePage({ onType: async () => {} });
  const back = await typeIntoBox(page, 0, 'XNOW 新标题', () => {});
  assert.equal(back, 'XNOW 新标题');
  assert.equal(page.calls.filter((c) => c === 'insertText').length, 1);
});

test('pickSelector：跳过不可见的候选，返回第一个可见的', async () => {
  const make = (visibleMap) => ({
    locator: (sel) => ({
      first: () => ({ isVisible: async () => visibleMap[sel] === true }),
    }),
  });
  const page = make({ '#a': false, '#b': true, '#c': true });
  const hit = await pickSelector(page, ['#a', '#b', '#c']);
  assert.equal(hit.sel, '#b');
  assert.equal(await pickSelector(page, ['#a']), null);
});

/**
 * 2026-11-15 真发复盘：第一次真发**成功**（/shorts/lpOw7tfCBTc 公开可看），
 * 但 verify() 只认「视频已发布」→ 判"未确认"、标记写 confirmed:false。
 * 下面这几条钉住 2026 版 Studio 的成功文案长什么样。
 */
test('classifyPublishOutcome：真机「正在处理视频 + 上传完毕 + 公开范围：公开」= 成功', () => {
  const real = '正在处理视频 视频的标准 (SD) 版处理完毕后，你的视频才会在 YouTube 上线（公开范围：公开） '
    + '5个平台发到手软，播放还是2位数？ 上传完毕 … 即将开始处理 关闭';
  assert.equal(classifyPublishOutcome(real), 'processing');
});

/**
 * 第二次真发（2026-11-15 16:20，am_0739 → /shorts/TyObb_2d0X0）实测的**另一种**成功 UI：
 *   `视频发布时间 / <标题> / 发布于 2026年11月15日 / 分享链接 / 视频链接 <url> / 关闭`
 * 同一个动作两种收尾界面，只认一种就会有一半被判"未确认"。
 */
test('classifyPublishOutcome：「视频发布时间 / 分享链接」弹窗 = 成功', () => {
  const real = '视频发布时间 代理计划：API自己定价躺赚差价 发布于 2026年11月15日 分享链接 '
    + 'WhatsApp Facebook X 电子邮件 Reddit Pinterest 视频链接 '
    + 'https://youtube.com/shorts/TyObb_2d0X0?feature=share 宣传此视频 推流 关闭';
  assert.equal(classifyPublishOutcome(real), 'public');
});

test('classifyPublishOutcome：旧文案「视频已发布」= 成功', () => {
  assert.equal(classifyPublishOutcome('视频已发布 链接已复制'), 'public');
  assert.equal(classifyPublishOutcome('Video published'), 'public');
});

test('classifyPublishOutcome：还在上传（有百分比）= uploading，不能算成功', () => {
  assert.equal(classifyPublishOutcome('正在上传 37% …'), 'uploading');
  assert.equal(classifyPublishOutcome('Uploading 82%'), 'uploading');
});

test('classifyPublishOutcome：向导页本身（只有「公开范围」标签 + 公开单选）不能算成功', () => {
  const wizard = '详细信息 视频元素 检查 公开范围 选择视频的发布时间以及哪些人可以看到你的视频 '
    + '保存或发布 将视频设为公开、不公开列出或私享 私享 不公开列出 公开 所有用户都能观看你的视频';
  assert.equal(classifyPublishOutcome(wizard), 'unknown');
});

test('classifyPublishOutcome：处理中但看不见"公开范围：公开"→ 不确认（可能被设成私享）', () => {
  const privateOne = '正在处理视频 上传完毕 即将开始处理（公开范围：私享）';
  assert.equal(classifyPublishOutcome(privateOne), 'unknown');
});

test('classifyPublishOutcome：空文本 → unknown（不能凭空空报成功）', () => {
  assert.equal(classifyPublishOutcome(''), 'unknown');
  assert.equal(classifyPublishOutcome(null), 'unknown');
});

/**
 * 第三次真发（2026-11-15 16:25，am_0728）踩到的：分享弹窗里那个链接是多行输入框的 value，
 * 出来带换行和缩进 → 直接写进标记，历史页/日报里就是坏链接。
 */
test('normalizeVideoUrl：去掉换行/缩进和 ?feature=share', () => {
  const dirty = '\n          https://youtube.com/shorts/EbAEhR-K040?feature=share\n        ';
  assert.equal(normalizeVideoUrl(dirty), 'https://youtube.com/shorts/EbAEhR-K040');
  assert.equal(normalizeVideoUrl('https://youtu.be/abc123?feature=share'), 'https://youtu.be/abc123');
  assert.equal(normalizeVideoUrl('  https://www.youtube.com/watch?v=xyz  '), 'https://www.youtube.com/watch?v=xyz');
  assert.equal(normalizeVideoUrl(''), '');
  assert.equal(normalizeVideoUrl(null), '');
});
