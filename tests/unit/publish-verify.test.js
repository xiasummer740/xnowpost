/**
 * 「确认公开」的判据：必须是**这一条**作品，而不是整页出现过「所有人」。
 * 守着 2026-10-29 审查发现（账号有历史作品时，整页判定会在 ~0 秒假成功）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { titleKey, visibilityOf, pickOwnBlock, verdictOf, freshDateRe, matchesOwnTitle } from '../../src/publisher/publish-verify.js';

test('titleKey：去掉 #标签/emoji/标点，取可识别片段', () => {
  // 标题开头那段最有辨识度（真实 文案.txt 第一行就是纯标题，不带 #）
  assert.equal(titleKey('安全上网 3 个设置，让你的账号不被盯上 🔒'), '安全上网');
  // 标签不参与定位（#安全上网 会被当成标签整段丢掉，只剩后面的正文）
  assert.equal(titleKey('#安全上网 3 个设置，让你的账号不被盯上'), '让你的账号不被盯上');
  assert.match(titleKey('Stop sharing your location right now'), /Stop|sharing|location|right/);
  assert.equal(titleKey('短标题'), '', '太短的标题不能用来定位（会撞）');
  assert.equal(titleKey(''), '');
  assert.equal(titleKey('#onlytags'), '', '只有标签时没有可用片段');
});

test('titleKey：单段过长时截断到 20 字', () => {
  const long = '这是一个非常非常长的中文标题用来测试截断逻辑是否正常工作不要超过二十个字符';
  assert.ok(titleKey(long).length <= 20);
});

test('visibilityOf：三种可见性都认得，中英都要', () => {
  assert.equal(visibilityOf('可见范围：所有人'), 'public');
  assert.equal(visibilityOf('Everyone can view this video'), 'public');
  assert.equal(visibilityOf('仅自己可见'), 'private');
  assert.equal(visibilityOf('Only me'), 'private');
  assert.equal(visibilityOf('内容审查中'), 'reviewing');
  assert.equal(visibilityOf('Under review'), 'reviewing');
  assert.equal(visibilityOf('随便一段没人认识的文字'), null);
});

test('reviewing 优先于 public：审查中同时出现「所有人」时不能判公开', () => {
  assert.equal(visibilityOf('内容审查中 · 所有人可见'), 'reviewing');
});

test('pickOwnBlock：只认包含自己标题的那一块', () => {
  const blocks = [
    '旧作品 A\n所有人\n2026-10-20',
    '安全上网 3 个设置\n仅自己\n2026-10-29',
    '旧作品 B\n所有人\n2026-10-25',
  ];
  const pick = pickOwnBlock(blocks, '安全上网');
  assert.equal(pick.found, true);
  assert.equal(pick.index, 1);
  assert.equal(pick.state, 'private', '新作品还是「仅自己」时不能因为别处有「所有人」就算公开');
  assert.equal(verdictOf(pick), 'private');
});

test('pickOwnBlock：自己的作品变成所有人 → public', () => {
  const blocks = ['别人的 所有人', '安全上网 3 个设置  所有人'];
  assert.equal(verdictOf(pickOwnBlock(blocks, '安全上网')), 'public');
});

test('pickOwnBlock：页面上全是老作品 → not-found（不能凑成功）', () => {
  const blocks = ['旧作品 A\n所有人', '旧作品 B\n所有人'];
  const pick = pickOwnBlock(blocks, '安全上网');
  assert.equal(pick.found, false);
  assert.equal(verdictOf(pick), 'not-found');
});

test('pickOwnBlock：找到了但读不到可见性 → unknown（继续等，不算成功）', () => {
  const pick = pickOwnBlock(['安全上网 3 个设置\n刚刚'], '安全上网');
  assert.equal(pick.found, true);
  assert.equal(pick.state, null);
  assert.equal(verdictOf(pick), 'unknown');
});

test('pickOwnBlock：key 为空时永不误判', () => {
  assert.equal(verdictOf(pickOwnBlock(['随便什么 所有人'], '')), 'not-found');
});

test('pickOwnBlock：坏输入不抛异常', () => {
  assert.doesNotThrow(() => pickOwnBlock(null, 'x'));
  assert.doesNotThrow(() => pickOwnBlock(['a', null, 3], 'a'));
});

test('无 key 时永远拿不到 public —— 调用方不许用整页「所有人」兜底（2026-11-21 定案）', () => {
  // 真实事故：标题太短/只有标签 → keys 为空 → 发布器退回「整页看到 Everyone 就算公开」。
  // 而内容页里每一条历史作品都带 «Everyone» → 这条路径等于无条件成功，
  // 账本写 confirmed:true，平台上根本没有这条视频。现在 keys 为空一律按「未确认」收尾。
  const wholePage = ['所有人 Everyone', '所有人 Everyone 内容审查中', '仅自己 Only me'];
  for (const t of wholePage) {
    const pick = pickOwnBlock([t], '');
    assert.equal(pick.found, false, `空 key 不该在任何块上命中：${t}`);
    assert.equal(verdictOf(pick), 'not-found', `空 key 必须 not-found：${t}`);
  }
  // 空白 key 也不能侥幸：pickOwnBlock 的 key 为空直接返回未找到
  assert.equal(pickOwnBlock(['所有人'], '   ').found, false);
  // 有 key 才允许确认 —— 对照组
  const okPick = pickOwnBlock(['运营海外账号 00:24 所有人 Everyone'], '运营海外账号');
  assert.equal(verdictOf(okPick), 'public');
});

// ───────── 历史同标题作品冒充"本条已公开"（2026-11-21 真机事故）─────────
//
// 事故现场：11-21 生成的标题和 11-20 那条一字不差；发布器按标题找块，
// 新作品还没渲染出来时扫到了 11-20 那条（Everyone），判成 public → markConfirmed()。
// 结果账本 7 个号 confirmed:true，而平台内容页 Nov 21 = 0 条（Nov 20=38/Nov 19=31）。
// 修法：候选块必须带今天的日期指纹，老作品直接出局。

test('freshDateRe：今天的常见写法都能认出来', () => {
  const now = new Date(2026, 10, 21, 15, 0, 0);   // 2026-11-21 本地
  const re = freshDateRe(now);
  for (const t of ['Nov 21, 8:12 PM', '2026-11-21 15:03', '刚刚', '5 分钟前', '2 hours ago', 'just now', '11/21/26']) {
    assert.ok(re.test(t), `没认出来：${t}`);
  }
});

test('freshDateRe：昨天的日期必须不匹配', () => {
  const re = freshDateRe(new Date(2026, 10, 21, 15, 0, 0));
  for (const t of ['Nov 20, 8:12 PM', '2026-11-20', 'Nov 1, 9:00 AM', 'Oct 31, 2026']) {
    assert.ok(!re.test(t), `不该匹配：${t}`);
  }
});

test('pickOwnBlock + freshRe：新作品没渲染时，不许拿 11-20 同标题老作品凑 public', () => {
  // 这是 11-21 的真实形态：新作品块还不在 DOM 里，只有 11-20 那条同标题老作品。
  const blocks = [
    '同样是100粉，为什么别人能接品牌合作？\n00:24\nNov 20, 8:16 PM\nEveryone',
    '同样是100粉，为什么别人能接品牌合作？\n00:24\nNov 19, 9:02 PM\nEveryone',
  ];
  const fresh = freshDateRe(new Date(2026, 10, 21, 15, 0, 0));
  const pick = pickOwnBlock(blocks, '同样是100粉', { newestOnly: true, freshRe: fresh });
  assert.equal(pick.found, false, '全是昨天/前天的作品，必须 not-found');
  assert.equal(verdictOf(pick), 'not-found');
});

test('pickOwnBlock + freshRe：今天那条出现了才认，且只认它', () => {
  const blocks = [
    '同样是100粉，为什么别人能接品牌合作？\n00:24\n刚刚\n内容审查中',
    '同样是100粉，为什么别人能接品牌合作？\n00:24\nNov 20, 8:16 PM\nEveryone',
  ];
  const fresh = freshDateRe(new Date(2026, 10, 21, 15, 0, 0));
  const pick = pickOwnBlock(blocks, '同样是100粉', { newestOnly: true, freshRe: fresh });
  assert.equal(pick.found, true);
  assert.equal(pick.index, 0);
  assert.equal(verdictOf(pick), 'reviewing', '新作品还在审查就不能算成功');
});

test('pickOwnBlock + freshRe：今天那条已公开 → public（对照组，别把正常路径也堵死）', () => {
  const blocks = ['3个技巧破千播\n00:24\nNov 21, 9:01 AM\nEveryone'];
  const fresh = freshDateRe(new Date(2026, 10, 21, 15, 0, 0));
  assert.equal(verdictOf(pickOwnBlock(blocks, '3个技巧破千播', { newestOnly: true, freshRe: fresh })), 'public');
});

test('pickOwnBlock + freshRe：日期没渲染出来，但状态是 reviewing/仅自己 → 仍然认它', () => {
  // 内容页刚跳过来时，新作品的发布时间可能还没渲染（块里只有「内容审查中」）。
  // 这时不能因为"没有今天日期"就判 not-found —— 老作品绝不会显示"审查中"，
  // 所以「状态不是 public」本身就是一个足够强的"这是新作品"的证据。
  const blocks = [
    '运营海外账号 网络卡到想砸电脑？\n00:24\n内容审查中',
    '运营海外账号 网络卡到想砸电脑？\n00:24\nNov 20, 8:16 PM\nEveryone',
  ];
  const fresh = freshDateRe(new Date(2026, 10, 21, 15, 0, 0));
  const pick = pickOwnBlock(blocks, '运营海外账号', { newestOnly: true, freshRe: fresh });
  assert.equal(pick.found, true, '日期缺失但状态是审查中，必须认');
  assert.equal(pick.index, 0);
  assert.equal(verdictOf(pick), 'reviewing');
});

test('pickOwnBlock + freshRe：日期全对不上且全是 public → not-found（唯一能假成功的那条路被堵死）', () => {
  const blocks = ['运营海外账号\n00:24\nNov 20, 8:16 PM\nEveryone', '运营海外账号\n00:24\nNov 19, 9:02 PM\nEveryone'];
  const fresh = freshDateRe(new Date(2026, 10, 21, 15, 0, 0));
  const pick = pickOwnBlock(blocks, '运营海外账号', { newestOnly: true, freshRe: fresh });
  assert.equal(pick.found, false);
  assert.equal(verdictOf(pick), 'not-found');
});

// ─────────────────────────────────────────────────────────────────────────────
// newestOnly 的**粒度**（2026-11-21 真页面数据，TK01 实采 5 块）
// ─────────────────────────────────────────────────────────────────────────────
// collectBlocksFn 返回的顺序是「外层大容器 → 内层小容器」，不是「新→旧」：
// [0] 2518 含 "Posts 43 Drafts 0" 列表头 + 第一个作品 + 第二个作品开头
// [3] 2415 第一个作品完整 + 第二个作品开头
// [4]  281 只有第一个作品自己
// 取第一块 = 取最脏的那块 = 「列表里只要有一条 public 就是 public」= 假成功。
test('newestOnly 取**最小块**：外层容器混着老作品 public，内层本条还是 reviewing → 判 reviewing', () => {
  const newest = '运营海外账号，网络卡到想砸电脑？\n00:24\nNov 21, 9:12 AM\n内容审查中';
  const blocks = [
    // 外层超级容器：列表头 + 本条 + 11-20 那条老作品（Everyone），最容易误判的一块
    `Posts 43 Drafts 0 Views Likes Comments Privacy\n${newest}\n00:23 代运营不肯说的交付内幕\nNov 20, 8:12 PM\nEveryone\n0 0 0`,
    // 中间层：本条完整 + 老作品开头
    `${newest}\n00:23 代运营不肯说的交付内幕\nNov 20, 8:12 PM`,
    // 最内层：只有本条
    newest,
  ];
  const pick = pickOwnBlock(blocks, '运营海外账号', { newestOnly: true });
  assert.equal(pick.found, true);
  assert.equal(pick.index, 2, '必须取最小那块（index 2），不是 index 0');
  assert.equal(pick.text, newest);
  assert.equal(verdictOf(pick), 'reviewing', '外层容器里的 Everyone 不许把本条污染成 public');
});

test('newestOnly 取最小块：外层 Everyone + 内层 Everyone（真已公开）→ public', () => {
  const blocks = [
    'Posts 43 Drafts 0\n本条标题\n00:24\nNov 21, 9:12 AM\nEveryone\n0 0 0',
    '本条标题\n00:24\nNov 21, 9:12 AM\nEveryone\n0 0 0',
  ];
  const pick = pickOwnBlock(blocks, '本条标题', { newestOnly: true });
  assert.equal(pick.index, 0, '两块都只有 1 个日期，取 DOM 更前的');
  assert.equal(verdictOf(pick), 'public');
});

test('newestOnly 取最小块：新作品还没进 DOM（只剩老作品块）→ 仍是 public，这是已知局限', () => {
  // 钉住行为，别以为这条已经安全了：新作品完全不在 DOM 里时，最小块就是老作品，
  // state=public 会被当成成功。这一层只能靠调用方的轮询次数/总预算兜，或者将来接日期指纹。
  const blocks = ['老标题\n00:24\nNov 20, 8:12 PM\nEveryone\n0 0 0'];
  const pick = pickOwnBlock(blocks, '老标题', { newestOnly: true });
  assert.equal(pick.found, true);
  assert.equal(verdictOf(pick), 'public');
});

test('newestOnly：多块同长时取第一个（结果稳定，不随 reduce 实现抖动）', () => {
  const a = '标题X\n00:24\n内容审查中';
  const b = '标题X\n00:24\nEveryone';
  const pick = pickOwnBlock([a, b], '标题X', { newestOnly: true });
  assert.equal(pick.index, 0);
  assert.equal(verdictOf(pick), 'reviewing');
});

test('newestOnly：空 key / 空数组不抛异常', () => {
  assert.equal(pickOwnBlock([], '标题', { newestOnly: true }).found, false);
  assert.equal(pickOwnBlock(['标题\nEveryone'], '', { newestOnly: true }).found, false);
  assert.equal(pickOwnBlock(null, '标题', { newestOnly: true }).found, false);
});

// ─────────────────────────────────────────────────────────────────────────────
// newestOnly 的第二层判据：用「块里有几个发布日期」认出单作品卡片
// （上面那 5 条测的是 fallback 路径：块里没有日期时取最短块）
// ─────────────────────────────────────────────────────────────────────────────
test('newestOnly：超级容器含 2 个日期被排除，取「只有 1 个日期的单作品块」', () => {
  const newest = '运营海外账号，网络卡到想砸电脑？\n00:24\nNov 21, 9:12 AM\n内容审查中';
  const blocks = [
    // 超级容器：本条 + 老作品，两个日期
    `Posts 43 Drafts 0\n${newest}\n00:23 代运营不肯说的交付内幕\nNov 20, 8:12 PM\nEveryone\n0 0 0`,
    // 列表头 + 本条（只有一个日期，但仍带噪声）
    `Posts (Created on) Privacy Views Likes Comments Actions\n${newest}`,
    // 本条自己（单作品块）
    newest,
  ];
  const pick = pickOwnBlock(blocks, '运营海外账号', { newestOnly: true });
  assert.equal(pick.index, 1, 'index 0 有两个日期要排除；index 1 是 DOM 最靠前的单作品块');
  assert.equal(verdictOf(pick), 'reviewing');
});

test('newestOnly：老作品的块更短，也必须取 DOM 更靠前的新作品（不是取全局最短）', () => {
  const newest = '本条标题，很长很长的标题用来撑长度\n00:24\nNov 21, 9:12 AM\n内容审查中';
  const older = '本条标题\n00:24\nNov 20, 8:12 PM\nEveryone';   // 更短
  const blocks = [newest, older];
  const pick = pickOwnBlock(blocks, '本条标题', { newestOnly: true });
  assert.equal(pick.index, 0, '不能因为老作品更短就挑它');
  assert.equal(verdictOf(pick), 'reviewing');
});

test('newestOnly：页面刚跳过来、一个日期都没渲染 → 退回最短块，state 多半 null（不会假成功）', () => {
  const blocks = [
    'Posts 43 Drafts 0 Views Likes Comments Privacy\n本条标题\n00:24',
    '本条标题\n00:24',
  ];
  const pick = pickOwnBlock(blocks, '本条标题', { newestOnly: true });
  assert.equal(pick.index, 1);
  assert.equal(pick.state, null);
  assert.equal(verdictOf(pick), 'unknown', 'null state 要判 unknown 继续等，不能判 public');
});

test('newestOnly：日期格式用 Nov 20, 这种真机写法；没有日期的块不会被当单作品块', () => {
  const blocks = [
    '本条标题\n00:24\nNov 20, 8:12 PM\nEveryone\n0 0 0',   // 单作品块
    '本条标题\n00:24\nEveryone',                            // 无日期
  ];
  const pick = pickOwnBlock(blocks, '本条标题', { newestOnly: true });
  assert.equal(pick.index, 0);
  assert.equal(verdictOf(pick), 'public');
});

// ─────────────────────────────────────────────────────────────────────────────
// matchesOwnTitle：只含前 6 个字的 titleKey 不够，必须是本次这条的标题
// ─────────────────────────────────────────────────────────────────────────────
test('matchesOwnTitle：块里有完整标题 → 认', () => {
  const block = '00:24 运营海外账号，网络卡到想砸电脑？ Overseas accounts…\nNov 21, 9:12 AM\nEveryone';
  assert.equal(matchesOwnTitle(block, '运营海外账号，网络卡到想砸电脑？'), true);
});

test('matchesOwnTitle：只撞了前 6 个字（同题材另一条）→ 不认', () => {
  // titleKey 都是「运营海外账号」，但这是另一条作品
  const block = '00:24 运营海外账号B，粉丝刷不出主页 Fans cannot load\nNov 20, 8:12 PM\nEveryone';
  assert.equal(matchesOwnTitle(block, '运营海外账号，网络卡到想砸电脑？'), false);
});

test('matchesOwnTitle：平台截断标题也能认（只比前 20 字）', () => {
  const long = '这是一条非常长的标题用来测试平台截断的情况后面还有很多很多字';
  const block = `00:24 ${long.slice(0, 20)}…\nNov 21, 9:12 AM\n内容审查中`;
  assert.equal(matchesOwnTitle(block, long), true);
});

test('matchesOwnTitle：标题里的换行被平台改成空格/单换行 → 照样认', () => {
  // 2026-12-17 夜跑实测：中文标题 + 空行 + 英文副标题，填入时是 \n\n，内容页块里只剩空格
  const title = '5个平台一起养，你还在一个个手动发？\n\n5 platforms at once, still posting manually';
  const blockBlank = '00:24 5个平台一起养，你还在一个个手动发？ 5 platforms at once, still posting manually\nNov 17\n内容审查中';
  const blockSingle = '00:24 5个平台一起养，你还在一个个手动发？\n5 platforms at once, still posting manually\nNov 17';
  assert.equal(matchesOwnTitle(blockBlank, title), true);
  assert.equal(matchesOwnTitle(blockSingle, title), true);
});

test('matchesOwnTitle：缺字（不是空白问题）→ 仍不认', () => {
  const title = '5个平台一起养，你还在一个个手动发？\n\n5 platforms at once, still posting manually';
  const block = '00:24 5个平台一起养，你还在一个个手动发\nNov 17\n内容审查中';
  assert.equal(matchesOwnTitle(block, title), false);
});

test('matchesOwnTitle：同 key + 首句相同、副标题不同 → 仍不认（复审 P1）', () => {
  // 两条作品中文首句一样，英文副标题不同；压空白后仍要能区分（不能把另一条认成本条）
  const title = '5个平台一起养，你还在一个个手动发？\n\nwhy some creators win';
  const other = '00:24 5个平台一起养，你还在一个个手动发？\nhow to find real clients\nNov 17';
  assert.equal(matchesOwnTitle(other, title), false);
});

test('matchesOwnTitle：没给标题 → 放行（无从比对，交回上层按 key 判）', () => {
  assert.equal(matchesOwnTitle('随便什么内容', ''), true);
  assert.equal(matchesOwnTitle('随便什么内容', undefined), true);
  assert.equal(matchesOwnTitle('随便什么内容', '   '), true);
});

test('matchesOwnTitle：空块 → 不认（别让 undefined 混过去）', () => {
  assert.equal(matchesOwnTitle('', '运营海外账号，网络卡到想砸电脑？'), false);
  assert.equal(matchesOwnTitle(null, '运营海外账号，网络卡到想砸电脑？'), false);
});
