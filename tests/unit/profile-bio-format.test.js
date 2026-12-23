/**
 * 简介格式（2026-12-18 老板真机反馈）：
 *  - 联系方式、网址各占最后一行，不要跟正文挤在同一行
 *  - 每个号都带，不再按 i 奇偶抽样
 *  - 总长压到 TikTok 上限 80 字（以前 BIO_MAX=120，保存时被平台截断）
 *  - 尾行不算正文句子，不能害 strict 去重把整批号判成共用句
 *  - 覆盖模式（槽位清空）下用户名也重新生成
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  fillProfiles,
  presetProfiles,
  composeBio,
  bioSentences,
  stripBioTail,
  bioFingerprint,
  bioMentionsBusiness,
  classifyIndustry,
  attachBioTail,
  INDUSTRY_PRESETS,
  BIO_MAX,
} from '../../src/profile-gen.js';
import { DEFAULT_PROFILE_PROMPT } from '../../src/profile-config.js';

const INPUT = {
  business: '帮中国工厂做出海网站推广',
  contact: 'WeChat：demo_wechat_01',
  site: 'xnow.taikon.top',
};

test('简介：联系方式 / 网址固定占最后两行，不再用 | 挤在正文同一行', () => {
  const list = presetProfiles(INPUT, 5);
  assert.equal(list.length, 5);
  for (const p of list) {
    const lines = p.bio.split('\n');
    assert.equal(lines.length, 3, `应该正好三行：${JSON.stringify(p.bio)}`);
    assert.equal(lines[1], INPUT.contact);
    assert.equal(lines[2], INPUT.site);
    assert.ok(!p.bio.includes(' | '), '不许再回到 | 拼接');
    assert.ok(p.bio.length <= BIO_MAX, `超 TikTok 上限 ${BIO_MAX}：${p.bio.length}`);
  }
});

test('简介：每一条都带联系方式 / 网址（不再按 i 取样）', () => {
  const list = presetProfiles(INPUT, 12);
  assert.equal(list.filter((p) => p.bio.includes(INPUT.contact)).length, 12);
  assert.equal(list.filter((p) => p.bio.includes(INPUT.site)).length, 12);
});

test('简介：正文末尾补句号（词库句本身不带标点）', () => {
  for (const p of presetProfiles(INPUT, 3)) {
    assert.match(p.bio.split('\n')[0], /[。！？.!?]$/);
  }
});

test('签名句子去重：尾行联系方式 / 网址不算正文句子（新格式、无句号、旧 | 格式都一样）', () => {
  const want = ['接单为生，做不完的会推掉，不硬接，也不拖到最后一刻'];
  assert.deepEqual(
    bioSentences('接单为生，做不完的会推掉，不硬接，也不拖到最后一刻。\nWeChat：demo_wechat_01\nxnow.taikon.top'),
    want,
  );
  assert.deepEqual(
    bioSentences('接单为生，做不完的会推掉，不硬接，也不拖到最后一刻\nWeChat：demo_wechat_01\nxnow.taikon.top'),
    want,
  );
  assert.deepEqual(
    bioSentences('接单为生，做不完的会推掉，不硬接，也不拖到最后一刻 | WeChat：demo_wechat_01 · xnow.taikon.top'),
    want,
  );
});

test('composeBio：正文超长按句边界裁，尾部两行原样保留、总长不超 80', () => {
  const long = '第一句话很长很长很长很长很长很长很长很长。第二句话也很长很长很长很长很长很长很长。第三句也很长很长很长。';
  const bio = composeBio(long, [INPUT.contact, INPUT.site]);
  const lines = bio.split('\n');
  assert.equal(lines[lines.length - 2], INPUT.contact);
  assert.equal(lines[lines.length - 1], INPUT.site);
  assert.ok(bio.length <= BIO_MAX, `超长：${bio.length}`);
  assert.ok(!lines[0].includes('第三句'), `没按句裁：${lines[0]}`);
});

test('strict 档：多行简介 20 个号两两不共用句子、全带联系与网址、都不超 80', async () => {
  const slots = Array.from({ length: 20 }, (_, i) => ({ env: `T${i}` }));
  const r = await fillProfiles(slots, { ...INPUT, level: 'strict' });
  assert.equal(r.shortage, 0);
  const bios = r.slots.map((s) => s.bio);
  assert.equal(bios.filter((b) => b.length > BIO_MAX).length, 0);
  assert.equal(bios.filter((b) => b.includes(INPUT.contact)).length, 20);
  assert.equal(bios.filter((b) => b.includes(INPUT.site)).length, 20);
  const owner = new Map();
  let shared = 0;
  for (const b of bios) {
    for (const sent of bioSentences(b)) {
      if (owner.has(sent) && owner.get(sent) !== b) shared += 1;
      else owner.set(sent, b);
    }
  }
  assert.equal(shared, 0);
});

test('长网址（>60 字）也认得是尾行：剥得掉、不挡 strict 去重', async () => {
  const longSite = 'https://www.example.com/very/long/path/with/tracking?utm_source=tiktok&utm_medium=bio&id=1234567890';
  assert.ok(longSite.length > 60);
  const body = '接单为生，做不完的会推掉，不硬接，也不拖到最后一刻。交付周期我说几天就是几天';
  assert.deepEqual(
    bioSentences(`${body}\nWeChat：demo_wechat_01\n${longSite}`),
    ['接单为生，做不完的会推掉，不硬接，也不拖到最后一刻', '交付周期我说几天就是几天'],
  );
  const r = await fillProfiles([{ env: 'A' }, { env: 'B' }], {
    business: '帮工厂做出海网站',
    contact: 'WeChat：demo_wechat_01',
    site: longSite,
    level: 'strict',
  });
  assert.equal(r.shortage, 0);
  for (const s of r.slots) assert.ok(s.bio.length <= BIO_MAX, `超长 ${s.bio.length}`);
});

test('composeBio：尾部超长时按行截短，总长恒 ≤ 80', () => {
  const longContact = `WeChat：${'a'.repeat(60)}`;
  const bio = composeBio('干这行八年，靠回头客吃饭。', [longContact, 'xnow.taikon.top']);
  assert.ok(bio.length <= BIO_MAX, `超长：${bio.length}`);
  const lines = bio.split('\n');
  assert.equal(lines.length, 3);
  assert.ok(lines[0].length >= 10, `正文被挤没了：${bio}`);
});

test('stripBioTail：带句号的多行正文不会被当尾行剥掉，只剥后面两行尾缀', () => {
  const body = '我做这行八年了，靠回头客吃饭，从来不接急单。\n客户从三个人做到现在排到下个月。';
  const bio = `${body}\nWeChat：demo_wechat_01\nxnow.taikon.top`;
  assert.equal(stripBioTail(bio), body);
  assert.equal(bioSentences(body).length, 2);
});

test('覆盖模式：槽位清空后用户名也重新生成，跟全库已占用的不撞', async () => {
  // 被排除的名字/用户名从生成器自己前两个候选现取：写死一个生成器根本产不出的名字，断言会恒真
  const [first, second] = presetProfiles(INPUT, 2);
  const r = await fillProfiles([{ env: 'A' }], {
    ...INPUT,
    level: 'strict',
    exclude: { names: [first.name, 'James Miller'], usernames: [first.username, second.username], bios: [] },
  });
  const s = r.slots[0];
  // 第一个候选（名字和用户名都被占用）必须整条跳过，落到第二个候选
  assert.notEqual(s.name, first.name);
  assert.ok(s.name && s.name !== 'James Miller');
  assert.ok(s.username && s.username !== first.username);
  // 第二个候选的名字没被排除，但用户名被占用 → 必须改名成同前缀加后缀的变体，而不是照用
  assert.equal(s.name, second.name);
  assert.notEqual(s.username, second.username);
  assert.ok(s.username.startsWith(second.username), `应留原用户名加后缀：${s.username}`);
  assert.equal(r.filled.username, 1);
  assert.equal(r.filled.name, 1);
  assert.equal(r.filled.bio, 1);
});

test('签名第一句带「做什么」业务身份：20 个号全带、不共句、不超 80', async () => {
  const r = await fillProfiles(
    Array.from({ length: 20 }, (_, i) => ({ env: `I${i}` })),
    { ...INPUT, level: 'strict' }
  );
  assert.equal(r.shortage, 0);
  const owner = new Map();
  for (const s of r.slots) {
    const first = s.bio.split('\n')[0];
    assert.ok(first.includes(INPUT.business), `首句没带业务：${first}`);
    assert.ok(s.bio.length <= BIO_MAX, `超长 ${s.bio.length}：${s.bio}`);
    for (const sent of bioSentences(s.bio)) {
      if (owner.has(sent) && owner.get(sent) !== s.bio) assert.fail(`共句：${sent}`);
      owner.set(sent, s.bio);
    }
  }
});

test('bioFingerprint：同一业务身份开头、后半句不同的两条不算同一条', () => {
  const a = `${INPUT.business}，接单为生，做不完的会推掉。`;
  const b = `${INPUT.business}，只做一件事，做熟了就开始挑客户。`;
  assert.notEqual(bioFingerprint(a), bioFingerprint(b));
  // 换序仍算同一条
  const x = '接单为生，做不完的会推掉。只做一件事，做熟了就开始挑客户。';
  const y = '只做一件事，做熟了就开始挑客户。接单为生，做不完的会推掉。';
  assert.equal(bioFingerprint(x), bioFingerprint(y));
});

test('AI 提示词硬规则要求第一句说清是做什么的，且不再让 AI 自己写联系方式', () => {
  assert.match(DEFAULT_PROFILE_PROMPT, /第一句必须让陌生人一眼看出这个号是做什么的/);
  assert.ok(!DEFAULT_PROFILE_PROMPT.includes('只在约一半的签名里出现'));
});

test('长业务 + 长网址（正文空间被压小）不塌 0 条：每条仍带业务、指纹互不相同', () => {
  const longSite = 'https://www.example.com/very/long/path/with/tracking?utm_source=tiktok&utm_medium=bio&id=1234567890';
  const biz = '帮中国工厂做出海网站推广和建站';
  // 联系方式也长：尾部两行被 fit 到 23+23 字，正文只剩 31 字 → 首句「身份+种子」放不下，走 fallback 分支
  const longContact = 'WhatsApp：+86 138-0000-0000';
  const list = presetProfiles({ business: biz, contact: longContact, site: longSite }, 8);
  assert.equal(list.length, 8);
  assert.equal(new Set(list.map((p) => bioFingerprint(p.bio))).size, 8);
  for (const p of list) {
    assert.ok(p.bio.split('\n')[0].includes(biz.slice(0, 14)), `首句没带业务：${p.bio}`);
    assert.ok(p.bio.length <= BIO_MAX, `超长：${p.bio.length}`);
  }
});

test('业务以「做」开头时模板不叠词（做做 / 在做做）', () => {
  const list = presetProfiles({ ...INPUT, business: '做德国留学代办' }, 6);
  assert.ok(list.length > 0);
  for (const p of list) {
    assert.ok(p.bio.includes('德国留学代办'));
    assert.ok(!/做做|在做做/.test(p.bio), p.bio);
  }
});

test('bioMentionsBusiness：看得出业务才算，英文签名放行', () => {
  assert.equal(bioMentionsBusiness('帮中国工厂做出海网站推广，接单为生。', INPUT.business), true);
  assert.equal(bioMentionsBusiness('靠回头客吃饭，慢慢做。', INPUT.business), false);
  assert.equal(bioMentionsBusiness('I help factories build overseas sites.', INPUT.business), true);
});

test('bioFingerprint：词库种子句两两不碰撞（首6…尾6 取样不改坏去重）', () => {
  const seen = new Map();
  for (const p of INDUSTRY_PRESETS) {
    for (const s of p.seeds || []) {
      const fp = bioFingerprint(`${s}。`);
      assert.ok(!seen.has(fp), `碰撞：${s} ↔ ${seen.get(fp)}`);
      seen.set(fp, s);
    }
  }
  assert.ok(seen.size > 300, `种子句太少：${seen.size}`);
});

test('bioFingerprint：旧格式「正文 | 微信」与新格式「正文\\n微信\\n网址」同正文算同一条', () => {
  const body = '帮中国工厂做出海网站推广，接单为生，做不完的我会提前说。';
  const oldFmt = `${body} | WeChat：demo_wechat_01 · xnow.taikon.top`;
  const newFmt = `${body}\nWeChat：demo_wechat_01\nxnow.taikon.top`;
  assert.equal(bioFingerprint(oldFmt), bioFingerprint(newFmt));
  // 正文不同仍要判不同
  assert.notEqual(bioFingerprint(newFmt), bioFingerprint(`帮中国工厂做出海网站推广，只做一件事。\nWeChat：demo_wechat_01\nxnow.taikon.top`));
});

// ─────────── 复审缺陷回归（2026 复审：5 项，逐项一条）───────────

test('回归1 stripBioTail：多行正文最后一行没句末标点、又短于 BIO_MIN 时不许当尾行剥掉', () => {
  // 两行正文（第二行 14 字、没有句末标点）——以前会被当尾行整行剥掉，正文只剩半句
  const body = '我做这行八年了，靠回头客吃饭，从来不接急单\n客户从三个人做到现在排到下个月';
  assert.equal(stripBioTail(body), body, '正文最后一行被当尾行吃了');
  // 剥掉之后只剩第一行（21 字，短于 BIO_MIN=30）：这正是长度保护该拦住的情形
  assert.ok(body.split('\n')[0].replace(/\s+/g, '').length < 30);
  // 两行正文都还在，都要进句子去重
  assert.equal(bioSentences(body).length, 2);
  // 链接 / 联系方式行不受这条长度保护：短正文的尾行照样剥得掉
  assert.equal(stripBioTail('八年了\nWeChat：demo_wechat_01\nxnow.taikon.top'), '八年了');
});

test('回归2 bioFingerprint：正文退化到极短时退回整条原文，不许整批算成同一个指纹', () => {
  // 剥掉尾行只剩「短正文」3 个字：首 6 + 尾 6 取样对每条都算出同一个值
  const a = bioFingerprint('短正文\nhttps://a.example.com/1');
  const b = bioFingerprint('短正文\nhttps://b.example.com/2');
  assert.ok(a && b, '指纹不许为空');
  assert.notEqual(a, b, '两条不同签名算出同一个指纹，standard 档会把整批判成同一条');
  assert.equal(a, a.toLowerCase());
  // 正文短到首尾取样重叠时同理
  const set = new Set(
    ['明白。\nWeChat：aa111', '明白。\nWeChat：bb222', '明白。\nWeChat：cc333'].map((x) => bioFingerprint(x)),
  );
  assert.equal(set.size, 3);
});

test('回归3 attachBioTail：AI 自己写的 📍地区 尾行要留住，且不许拼出第四条尾行', () => {
  const body = '帮工厂做出海网站，做了八年，回头单最多，一单一单我自己盯。';
  const list = [{ bio: `${body}\n📍德国` }];
  attachBioTail(list, ['WeChat：demo_wechat_01', 'xnow.taikon.top']);
  const bio = list[0].bio;
  assert.ok(bio.includes('📍德国'), `地区行被重拼丢了：${bio}`);
  assert.equal(bio.split('📍').length - 1, 1, `地区行重复：${bio}`);
  assert.equal(bio.split('\n')[0], body, `正文被改动：${bio}`);
  assert.ok(bio.length <= BIO_MAX, `超 TikTok 上限 ${BIO_MAX}：${bio.length}`);
  // 尾部最多三行（联系方式 / 网址 / 地区），正文 + 3 行
  assert.ok(bio.split('\n').length <= 4, `尾行拼多了：${bio}`);
  // 调用方自己已经给了地区行时也不重复
  const list2 = [{ bio: `${body}\n📍德国` }];
  attachBioTail(list2, ['WeChat：demo_wechat_01', 'xnow.taikon.top', '📍德国']);
  assert.equal(list2[0].bio, bio);
});

test('回归4 presetProfiles：候选被丢掉时句子要回滚，不许把词库吃空（否则后面 shortage）', () => {
  const preset = classifyIndustry(INPUT.business);
  // 只留 4 句可用：词库被「已用句子」挤到最紧，任何一句被白吃掉都会少出一条
  const keep = new Set(preset.seeds.slice(0, 4));
  const exclude = { sentences: preset.seeds.filter((s) => !keep.has(s)) };
  const plain = presetProfiles(INPUT, 4, { exclude });
  assert.equal(plain.length, 4);
  // 用一个已有指纹挡掉第一条候选：它拼过的句子必须退回，后面候选还能接着用
  const blockedFp = bioFingerprint(plain[0].bio);
  const blocked = presetProfiles(INPUT, 4, { exclude: { ...exclude, bios: [blockedFp] } });
  assert.equal(blocked.length, 4, `被丢掉的候选吃掉了句子 → 少出 ${4 - blocked.length} 条`);
  assert.ok(
    !blocked.some((p) => bioFingerprint(p.bio) === blockedFp),
    '被挡掉的指纹又出现在结果里',
  );
});
