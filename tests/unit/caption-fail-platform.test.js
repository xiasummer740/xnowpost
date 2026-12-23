/**
 * 文案刹车（`.caption-fail.json`）的口径测试 —— 2026-12-17 复审 review-113113 P2 三条。
 *
 * 复审抓到的问题：
 *   ① 计数只按会话目录存，payload 里没有 platform → 一次 TikTok 填不准，同一会话的
 *      YouTube/Instagram 也一起被停掉。可各平台字数上限并不一样（TikTok 254/268、
 *      Ins 246/254、YouTube 标题 46/60），短文案在 YouTube 本来能成。
 *   ② `today` 传空就不比对日期 → 调用方漏传时，昨天的计数能永久拦住这条内容。
 *   ③ `Number(count)` 口径乱：`3.5` 会在详情里写「已连续 3.5 次」，`'abc'` / `null` / `-1`
 *      一律放行（fail-open），和「坏标记要保守」的项目口径相反。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { classifySession, scanUnpublished } from '../../src/output-scan.js';
import {
  bumpCaptionFail, captionFailToday, CAPTION_FAIL_FILE, CAPTION_FAIL_GIVEUP, localDay,
} from '../../src/publisher/caption-attempts.js';

const mk = () => fs.mkdtempSync(path.join(os.tmpdir(), 'capfail-'));
const err = Object.assign(new Error('文案填入不准确（254/268 字）'), { code: 'CAPTION_INCOMPLETE' });
const today = '2026-12-17';

test('bumpCaptionFail 记下是哪个平台填不准的', () => {
  const dir = mk();
  bumpCaptionFail(dir, err, { platform: 'tiktok' });
  const payload = JSON.parse(fs.readFileSync(path.join(dir, CAPTION_FAIL_FILE), 'utf-8'));
  assert.equal(payload.platform, 'tiktok', 'payload 必须带 platform，否则没法按平台隔离刹车');
  assert.equal(payload.count, 1);
  assert.equal(payload.day, localDay());
  assert.equal(captionFailToday(dir), 1, '总数口径不变（同一天累加）');
  bumpCaptionFail(dir, err, { platform: 'tiktok' });
  assert.equal(captionFailToday(dir), 2);
});

test('classifySession：TikTok 填不准 3 次不许连累同一会话的 YouTube / Instagram', () => {
  const base = { files: ['video.mp4', '文案.txt'], today };
  const cf = { day: today, count: CAPTION_FAIL_GIVEUP, platform: 'tiktok' };
  assert.equal(classifySession({ ...base, captionFail: cf, platform: 'tiktok' }).reason, 'caption-fail');
  assert.equal(classifySession({ ...base, captionFail: cf, platform: 'youtube' }).action, 'publish', 'YouTube 字数上限不同，短文案能填进去');
  assert.equal(classifySession({ ...base, captionFail: cf, platform: 'instagram' }).action, 'publish');
  // 老数据（没有 platform 字段）= 不知道是哪个平台填不准的 → 保守全停
  assert.equal(classifySession({ ...base, captionFail: { day: today, count: CAPTION_FAIL_GIVEUP }, platform: 'youtube' }).reason, 'caption-fail');
});

test('classifySession：today 缺省时按本地当天兜底，昨天的计数不许拦今天', () => {
  const base = { files: ['video.mp4', '文案.txt'] };
  assert.equal(classifySession({ ...base, captionFail: { day: localDay(), count: CAPTION_FAIL_GIVEUP } }).reason, 'caption-fail');
  assert.equal(classifySession({ ...base, captionFail: { day: '2000-01-01', count: CAPTION_FAIL_GIVEUP } }).action, 'publish',
    '漏传 today 不能变成「永久拦」');
  // 平台维度也钉一条：回滚平台隔离时这条会红（复审 review-113115 P2-5）
  assert.equal(classifySession({ ...base, captionFail: { day: localDay(), count: CAPTION_FAIL_GIVEUP, platform: 'instagram' }, platform: 'youtube' }).action, 'publish',
    'Instagram 的计数不该拦住 YouTube');
});

test('classifySession：计数不是正整数时按「没满」处理，且详情不写小数', () => {
  const base = { files: ['video.mp4', '文案.txt'], today };
  const r = classifySession({ ...base, captionFail: { day: today, count: '3' } });
  assert.equal(r.reason, 'caption-fail', '字符串数字要认');
  assert.match(r.detail, /连续 3 次/, '不许把 3 写成分数');
  assert.equal(classifySession({ ...base, captionFail: { day: today, count: 3.5 } }).reason, 'caption-fail');
  assert.match(classifySession({ ...base, captionFail: { day: today, count: 3.5 } }).detail, /连续 3 次/, '3.5 向下取整成 3，不写成 3.5 次');
  for (const bad of ['abc', null, undefined, -1, 0, true]) {
    assert.equal(classifySession({ ...base, captionFail: { day: today, count: bad } }).action, 'publish', `count=${String(bad)} 不该拦`);
  }
  // 平台维度也钉一条（复审 P2-5）：数字口径与平台隔离互不掩盖
  assert.equal(classifySession({ ...base, captionFail: { day: today, count: 3, platform: 'tiktok' }, platform: 'youtube' }).action, 'publish');
});

test('bumpCaptionFail：忘传 platform 时写进 __any，所有平台一起停（退化路径要有人守）', () => {
  const dir = mk();
  // 真实场景：某个新调用点忘了传 platform
  for (let i = 0; i < 3; i++) bumpCaptionFail(dir, err);
  const m = JSON.parse(fs.readFileSync(path.join(dir, CAPTION_FAIL_FILE), 'utf-8'));
  assert.deepEqual(m.counts, { __any: 3 }, `实际=${JSON.stringify(m.counts)}`);
  assert.equal(m.platform, undefined, '不知道平台就别写 platform 字段');
  // 保守口径：不知道来源 → 三个平台都按 3 次算（宁可不发，不硬发）
  for (const p of ['tiktok', 'youtube', 'instagram']) {
    assert.equal(captionFailToday(dir, { platform: p }), 3, `${p} 应该也算 3`);
  }
});

test('scanUnpublished：按 platform 分开算刹车，TikTok 满 3 次不影响 YouTube 候选', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'capscan-'));
  const dir = path.join(root, today, 'pm_2000');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '文案.txt'), '标题\n正文');
  fs.writeFileSync(path.join(dir, 'a.mp4'), 'x');
  fs.writeFileSync(path.join(dir, CAPTION_FAIL_FILE), JSON.stringify({ day: today, count: 3, platform: 'tiktok' }));
  const tk = scanUnpublished({ outputDir: root, today, platform: 'tiktok' });
  assert.equal(tk.pending.length, 0);
  assert.equal(tk.skipped[0].reason, 'caption-fail');
  const yt = scanUnpublished({ outputDir: root, today, platform: 'youtube' });
  assert.equal(yt.pending.length, 1, 'YouTube 这条还能发');
  assert.equal(yt.skipped.length, 0);
});

test('captionFailToday：按平台分开累计，TikTok 3 次不许把 YouTube 的早退也点着', () => {
  const dir = mk();
  // TikTok 连填不准 3 次
  for (let i = 0; i < 3; i++) bumpCaptionFail(dir, err, { platform: 'tiktok' });
  assert.equal(captionFailToday(dir, { platform: 'tiktok' }), 3, 'TikTok 自己必须是 3');
  assert.equal(captionFailToday(dir, { platform: 'youtube' }), 0, 'YouTube 一次都没失败，不能被 TikTok 连累');
  // YouTube 失败 1 次 → 两个平台各算各的
  bumpCaptionFail(dir, err, { platform: 'youtube' });
  assert.equal(captionFailToday(dir, { platform: 'youtube' }), 1);
  assert.equal(captionFailToday(dir, { platform: 'tiktok' }), 3, 'TikTok 的计数不许被 YouTube 覆盖');
  // 不传平台 = 老行为（所有平台相加）
  assert.equal(captionFailToday(dir), 4);
  // 老格式（只有 count、无 counts）仍然读得出来，且不区分平台 → 三个平台都算满
  const old = mk();
  fs.writeFileSync(path.join(old, CAPTION_FAIL_FILE), JSON.stringify({ day: localDay(), count: 3, reason: '旧版写的' }));
  for (const p of ['tiktok', 'youtube', 'instagram']) {
    assert.equal(captionFailToday(old, { platform: p }), 3, `老格式对 ${p} 也算 3（保守）`);
  }
});

test('bumpCaptionFail：payload 结构按平台分键，count 仍是本平台次数', () => {
  const dir = mk();
  bumpCaptionFail(dir, err, { platform: 'tiktok' });
  bumpCaptionFail(dir, err, { platform: 'youtube' });
  bumpCaptionFail(dir, err, { platform: 'tiktok' });
  const m = JSON.parse(fs.readFileSync(path.join(dir, CAPTION_FAIL_FILE), 'utf-8'));
  assert.equal(m.day, localDay());
  assert.equal(m.platform, 'tiktok', '最后一次是 TikTok');
  assert.deepEqual(m.counts, { tiktok: 2, youtube: 1 }, `分平台计数，实际=${JSON.stringify(m.counts)}`);
});

test('scanUnpublished：老格式 payload（无 platform、无 counts）对所有平台保守停发', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'capscan2-'));
  const dir = path.join(root, today, 'pm_2100');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '文案.txt'), '标题\n正文');
  fs.writeFileSync(path.join(dir, 'a.mp4'), 'x');
  fs.writeFileSync(path.join(dir, CAPTION_FAIL_FILE), JSON.stringify({ day: today, count: 3 }));
  for (const p of ['tiktok', 'youtube', 'instagram']) {
    const r = scanUnpublished({ outputDir: root, today, platform: p });
    assert.equal(r.pending.length, 0, `${p} 不该把它当待发布`);
    assert.equal(r.skipped[0]?.reason, 'caption-fail', `${p} 应标成已停发`);
  }
});
