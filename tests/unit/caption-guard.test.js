/**
 * 文案字数校验守门测试（2026-12-17）。
 *
 * 起因：剪贴板粘贴失败降级后文案不完整仍然硬发（昨夜 27 个号发出去的作品认不出来）。
 * 修完 tiktok.js 后「举一反三」查出 instagram / youtube 是同一类问题：
 *   · instagram.js 原来只要求读回 ≥10 字就算写进去了
 *   · youtube.js 原来标题读回不一致只打一行警告、描述只打字符数
 * 三处都改成「用 captionFits 判字数、不达标抛 CAPTION_INCOMPLETE」。
 *
 * 第二批复审（同日）又补了三条，都在这里守着：
 *   · 容差封顶 6 字（原 2% 到 2200 字是 44 字、5000 字是 100 字，又变回放水）
 *   · 字数口径用 visibleLen（`trim()` 不去 U+200B，4 个零宽就能把「丢了 #aigc」抬成合格）
 *   · CAPTION_INCOMPLETE 当天连续 3 次就不再重试（否则每轮重开环境 + 重传整段视频）
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { captionFits, visibleLen } from '../../src/publisher/clipboard.js';
import { publishOneItem, CAPTION_FAIL_GIVEUP } from '../../src/publisher/publish-one.js';
import { runPublishPipeline } from '../../src/publisher/base.js';
import { isCaptionIncompleteReason } from '../../src/publisher/caption-attempts.js';

const ROOT = path.resolve(import.meta.dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('captionFits：254 字文案的合格区间是 249..259（丢掉 5 字以上话题必须判不合格）', () => {
  assert.equal(captionFits(246, 254), false, '246/254 = 丢了整个 #aigc，不能算合格');
  assert.equal(captionFits(249, 254), true, '249 在容差内');
  assert.equal(captionFits(254, 254), true);
  assert.equal(captionFits(259, 254), true, '259 在容差内（慢速输入超填 5 字）');
  assert.equal(captionFits(260, 254), false);
  assert.equal(captionFits(281, 264), false, '实测过的超填样本');
  assert.equal(captionFits(201, 254), false, '实测过的截断样本');
});

test('captionFits：容差封顶 6 字，长文案不再线性放水', () => {
  assert.equal(captionFits(1006, 1000), true, '1000 字只许 ±6，1006 正好在边界');
  assert.equal(captionFits(1007, 1000), false, '1007 超了，按老 2% 的口径会放行（20 字）');
  assert.equal(captionFits(994, 1000), true);
  assert.equal(captionFits(993, 1000), false);
  assert.equal(captionFits(2207, 2200), false, '2200 字按 2% 是 44 字，封顶后只许 6');
  assert.equal(captionFits(5000 + 6, 5000), true);
  assert.equal(captionFits(5000 + 7, 5000), false);
});

test('captionFits：空文案/极短文案不会被容差放行', () => {
  assert.equal(captionFits(0, 0), true, '本来就没文案');
  assert.equal(captionFits(0, 1), false, 'want=1 时容差不能盖住「一个字都没填进去」');
  assert.equal(captionFits(0, 2), false);
  assert.equal(captionFits(1, 2), false, 'want≤3 时容差 0：极短文案必须一字不差（复审 P2）');
  assert.equal(captionFits(2, 1), false, '1 字文案读回 2 字 = 双写，不能放行');
  assert.equal(captionFits(4, 3), false, '3 字文案读回 4 字 = 双写，不能放行');
  assert.equal(captionFits(3, 3), true);
  assert.equal(captionFits(18, 20), true);
  assert.equal(captionFits(17, 20), false);
});

test('visibleLen：零宽字符不计入字数', () => {
  assert.equal(visibleLen('a\u200b'), 1);
  assert.equal(visibleLen('\ufeff文案\u200d'), 2);
  assert.equal(visibleLen('a\u2060b'), 2, 'U+2060 word joiner 也要算没');
  assert.equal(visibleLen('a\u00adb'), 2, 'U+00AD 软连字符也要算没');
  assert.equal(visibleLen('  文案  '), 2);
  assert.equal(visibleLen(''), 0);
});

test('captionFits：预期字数读不出来（NaN）时不能判合格', () => {
  assert.equal(captionFits(0, NaN), false);
  assert.equal(captionFits(50, NaN), false);
  assert.equal(captionFits(0, undefined), true, 'undefined 当「本来没文案」');
});

test('三个平台的发布器：不达标一律抛 CAPTION_INCOMPLETE，且都不再用宽松判据', () => {
  const tiktok = read('src/publisher/tiktok.js');
  const instagram = read('src/publisher/instagram.js');
  const youtube = read('src/publisher/youtube.js');

  assert.match(tiktok, /err\.code = 'CAPTION_INCOMPLETE'/);
  assert.match(tiktok, /err\?\.code === 'CAPTION_INCOMPLETE'\) return false/, 'isRetryableError 要有红线');

  assert.equal(instagram.includes('Math.min(10,'), false, 'IG 不能再用「读回 ≥10 字就算成功」');
  assert.match(instagram, /captionFits\(gotLen, wantCaption\)/);
  assert.match(instagram, /err\?\.code === 'CAPTION_INCOMPLETE'\) return false/, 'IG 的重试判定也要有红线');

  assert.match(youtube, /captionFits\(gotLen, wantLen\)/, 'YT 标题要过 captionFits');
  assert.match(youtube, /captionFits\(gotDescLen, wantDescLen\)/, 'YT 描述要过 captionFits');
  assert.match(youtube, /err\.code = 'CAPTION_INCOMPLETE'/);
});

test('base.js 把 err.code 透给调用方（否则调用方认不出确定性失败）', () => {
  const base = read('src/publisher/base.js');
  assert.match(base, /code: String\(e\?\.code \|\| ''\)/);
});

test('isCaptionIncompleteReason 认得出三平台与刹车给的文案', () => {
  assert.equal(isCaptionIncompleteReason('[youtube] 标题没填准（46/60 字），已停止发布'), true);
  assert.equal(isCaptionIncompleteReason('文案没填准（246/254 字，换过 3 种写法），已停止发布'), true);
  assert.equal(isCaptionIncompleteReason('文案今天已经连续 3 次填不准，本条先放下'), true);
  assert.equal(isCaptionIncompleteReason('element not found'), false);
  assert.equal(isCaptionIncompleteReason(''), false);
});

test('调度器见到「文案填不准」不再同轮补发（复审 P1：补发一次把 3 次机会耗掉 2 次）', () => {
  const sched = read('src/scheduler.js');
  assert.match(sched, /import \{ isCaptionIncompleteReason \} from '\.\/publisher\/caption-attempts\.js'/);
  assert.match(sched, /if \(isCaptionIncompleteReason\(firstRun\.reason\)\)/);
});

/** 造一个只够走「有没有 mp4」这一步的会话目录 */
function tmpSession(files = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'caption-guard-'));
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), content);
  return dir;
}

const tmpDeps = () => ({
  getAdapter: () => ({ platform: 'youtube', open: async () => {}, upload: async () => {}, fillMeta: async () => {}, prepare: async () => {}, post: async () => {}, verify: async () => 'public', close: async () => {} }),
  now: () => new Date().toISOString(),
});

test('文案当天连续失败到上限 → 直接停手，不再开环境重传视频', async () => {
  const dir = tmpSession({ 'video.mp4': 'v', '文案.txt': '标题\n正文' });
  try {
    fs.writeFileSync(path.join(dir, '.caption-fail.json'), JSON.stringify({
      day: new Date().toLocaleDateString('sv-SE'),
      count: CAPTION_FAIL_GIVEUP,
      lastAt: new Date().toISOString(),
      reason: '文案没填准（201/254 字）',
    }));
    let pipelineCalls = 0;
    const r = await publishOneItem({
      item: { path: dir, title: '标题' },
      envId: 'ENV01',
      platform: 'youtube',
      deps: {
        ...tmpDeps(),
        runPublishPipeline: async () => { pipelineCalls++; return { ok: true, confirmed: true, url: '' }; },
      },
      log: () => {},
    });
    assert.equal(pipelineCalls, 0, '到上限后不许再跑发布管线');
    assert.equal(r.ok, false);
    assert.match(r.message, /连续/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** 只会「上传成功、填文案失败」的假适配器：用来跑真的 runPublishPipeline */
const captionFailAdapter = (probe = {}) => ({
  platform: 'youtube',
  open: async () => { probe.opened = (probe.opened || 0) + 1; return { page: { url: () => 'about:blank' } }; },
  upload: async () => true,
  fillMeta: async () => {
    const e = new Error('文案没填准（201/254 字）');
    e.code = 'CAPTION_INCOMPLETE';
    throw e;
  },
  prepare: async () => {},
  post: async () => 'clicked',
  verify: async () => 'public',
  close: async () => {},
});

const pipeOpts = (dir, adapter) => ({
  adapter, sessionPath: dir, files: {}, meta: { title: '标题' }, envId: 'ENV01', log: () => {},
});

test('同一次文案失败只记一次：连跑两次 → count 1、2（不是 2、4）', async () => {
  const dir = tmpSession({ 'video.mp4': 'v', '文案.txt': '标题\n正文' });
  try {
    const r1 = await runPublishPipeline(pipeOpts(dir, captionFailAdapter()));
    assert.equal(r1.ok, false);
    assert.equal(r1.code, 'CAPTION_INCOMPLETE', 'base 要把 code 透出来');
    assert.equal(r1.clicked, false, '没点过发布按钮');
    let m = JSON.parse(fs.readFileSync(path.join(dir, '.caption-fail.json'), 'utf-8'));
    assert.equal(m.count, 1);
    assert.equal(m.day, new Date().toLocaleDateString('sv-SE'));

    await runPublishPipeline(pipeOpts(dir, captionFailAdapter()));
    m = JSON.parse(fs.readFileSync(path.join(dir, '.caption-fail.json'), 'utf-8'));
    assert.equal(m.count, 2, '第二次是 2，不是 4');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('base 里也装了刹车：当天到上限后连环境都不打开', async () => {
  const dir = tmpSession({ 'video.mp4': 'v', '文案.txt': '标题\n正文' });
  try {
    fs.writeFileSync(path.join(dir, '.caption-fail.json'), JSON.stringify({
      day: new Date().toLocaleDateString('sv-SE'), count: CAPTION_FAIL_GIVEUP,
    }));
    const probe = {};
    const r = await runPublishPipeline(pipeOpts(dir, captionFailAdapter(probe)));
    assert.equal(probe.opened, undefined, '早退时不许 open()');
    assert.equal(r.ok, false);
    assert.equal(r.clicked, false);
    assert.match(r.reason, /连续/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('演练（dryRun）不占用当天的真实机会', async () => {
  const dir = tmpSession({ 'video.mp4': 'v', '文案.txt': '标题\n正文' });
  try {
    await runPublishPipeline({ ...pipeOpts(dir, captionFailAdapter()), dryRun: true });
    assert.equal(fs.existsSync(path.join(dir, '.caption-fail.json')), false, '演练失败不计数');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
test('昨天的失败次数不会拖到今天（跨天重新给机会）', async () => {
  const dir = tmpSession({ 'video.mp4': 'v', '文案.txt': '标题\n正文' });
  try {
    const y = new Date(Date.now() - 86400000).toLocaleDateString('sv-SE');
    fs.writeFileSync(path.join(dir, '.caption-fail.json'), JSON.stringify({ day: y, count: 9 }));
    let pipelineCalls = 0;
    await publishOneItem({
      item: { path: dir, title: '标题' },
      envId: 'ENV01',
      platform: 'youtube',
      deps: {
        ...tmpDeps(),
        runPublishPipeline: async () => { pipelineCalls++; return { ok: true, confirmed: true, url: '' }; },
      },
      log: () => {},
    });
    assert.equal(pipelineCalls, 1, '换了一天要重新尝试');
    const m = JSON.parse(fs.readFileSync(path.join(dir, '.caption-fail.json'), 'utf-8'));
    assert.equal(m.count, 9, '不是当天的计数不该被改动');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('没点过发布按钮的失败不许标成「已发布待核对」（否则内容永久跳过）', async () => {
  const dir = tmpSession({ 'video.mp4': 'v', '文案.txt': '标题\n正文' });
  try {
    const r = await publishOneItem({
      item: { path: dir, title: '标题' },
      envId: 'ENV01',
      platform: 'youtube',
      deps: {
        ...tmpDeps(),
        runPublishPipeline: async () => ({
          ok: false, confirmed: false, url: '', clicked: false, reason: '上传失败', code: '',
        }),
      },
      log: () => {},
    });
    assert.equal(r.ok, false);
    assert.equal(r.unconfirmed, false, 'clicked=false 时 unconfirmed 必须为 false');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('真的点过发布按钮、只是没确认 → 才算 unconfirmed', async () => {
  const dir = tmpSession({ 'video.mp4': 'v', '文案.txt': '标题\n正文' });
  try {
    const r = await publishOneItem({
      item: { path: dir, title: '标题' },
      envId: 'ENV01',
      platform: 'youtube',
      deps: {
        ...tmpDeps(),
        runPublishPipeline: async () => ({
          ok: false, confirmed: false, url: '', clicked: true, reason: '已点击发布按钮但无法确认公开', code: '',
        }),
      },
      log: () => {},
    });
    assert.equal(r.unconfirmed, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
