/**
 * 「定时轮次结果」记录的单测。
 *
 * 这一层守的是三件事（都是踩过 / 明确立过规矩的）：
 *   1. 结果码只能来自 `runWithRetry()` 的返回值 —— 不许靠搜日志文字猜成败；
 *   2. 汇报文案不许把"进程正常退出"说成"已发布"，`confirmed:false` 不算成功；
 *   3. 记录文件的读/写/标记已回报/清理不会把已回报的再说一遍、也不会把老记录灌进对话。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  RUN_MODE_LABEL,
  RUN_RESULTS,
  buildRunRecord,
  describeScheduledRun,
  fmtCost,
  fmtDuration,
  listPendingRunRecords,
  localHHMM,
  markRunReported,
  mergePublishedEvidence,
  parseSessionLine,
  pickSession,
  pruneRunRecords,
  publishedText,
  resultFromRunWithRetry,
  runRecordFileName,
  shouldWriteOwnRunRecord,
  takeDropped,
  writeRunRecord,
} from '../../src/scheduled-run.js';

function tmpDir(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `xnow-run-${tag}-`));
}

// ───────────────────────── 1. 会话行解析 ─────────────────────────

test('parseSessionLine：从引擎的 📅 行取日期 + 会话 + 模式（Windows 路径）', () => {
  const line = '📅 D:\\xnowpost\\output\\2026-10-19\\am_0830 | 模式: video | 主题: 测试';
  assert.deepEqual(parseSessionLine(line), { date: '2026-10-19', session: 'am_0830', mode: 'video' });
});

test('parseSessionLine：不是会话行就返回 null（普通日志不能误判）', () => {
  assert.equal(parseSessionLine('📅 2026/10/19 10:45:07 日报已生成'), null);
  assert.equal(parseSessionLine('🎬 开始合成视频'), null);
  assert.equal(parseSessionLine(''), null);
  assert.equal(parseSessionLine(null), null);
});

test('pickSession：一轮里有多次重试时取最后一条（那才是真正落地的产物）', () => {
  const lines = [
    '📅 F:\\x\\output\\2026-10-19\\am_0830 | 模式: video',
    '❌ 失败：退出码 1',
    '📅 F:\\x\\output\\2026-10-19\\am_0840 | 模式: video',
  ];
  assert.equal(pickSession(lines).session, 'am_0840');
  assert.equal(pickSession([]), null);
  assert.equal(pickSession(['nothing']), null);
});

// ───────────────────────── 2. 结果码映射 ─────────────────────────

test('resultFromRunWithRetry：五个返回值各映射到一个结果码', () => {
  assert.equal(resultFromRunWithRetry({ ok: true }), 'ok');
  assert.equal(resultFromRunWithRetry({ ok: false, insufficient: true }), 'insufficient');
  assert.equal(resultFromRunWithRetry({ ok: false, unconfirmed: true }), 'unconfirmed');
  assert.equal(resultFromRunWithRetry({ ok: false, timeout: true }), 'timeout');
  assert.equal(resultFromRunWithRetry({ ok: false }), 'failed');
  // 拿不到返回值（异常路径）也算失败，绝不当成成功
  assert.equal(resultFromRunWithRetry(null), 'failed');
  assert.equal(resultFromRunWithRetry(undefined), 'failed');
});

test('养号部分成功 = partial，不能记成整轮失败，也不能记成完全成功', () => {
  // 2026-10-23 凌晨真实数据：10 个号里 8 个养成了、TK04/TK05 被拦，脚本退出码 1 →
  // 记录写成「已重试 2 次均失败」，用户以为整晚白跑。
  assert.equal(resultFromRunWithRetry({ ok: true, partial: true }), 'partial');
  assert.notEqual(resultFromRunWithRetry({ ok: true, partial: true }), 'failed');
  assert.notEqual(resultFromRunWithRetry({ ok: true, partial: true }), 'ok');
  const text = describeScheduledRun(
    buildRunRecord({
      job: { id: 23, label: '养号', mode: 'warmup' },
      result: 'partial',
      reason: '有账号没养成（播放被拦或白屏）',
      date: '2026-10-23',
    }),
    {},
  );
  assert.match(text, /部分完成/);
  assert.match(text, /没养成/);
});

test('结果码常量与文案分支对齐（新增结果码必须同时加文案分支）', () => {
  for (const code of RUN_RESULTS) {
    const text = describeScheduledRun(
      buildRunRecord({ job: { id: 1, label: '仅视频' }, result: code, date: '2026-10-19' }),
      {},
    );
    assert.ok(text.length > 8, `${code} 没有对应文案`);
  }
  assert.deepEqual(Object.keys(RUN_MODE_LABEL).sort(), ['auto', 'batch', 'collect', 'post', 'text', 'video', 'warmup']);
});

// ───────────────────────── 3. 记录组装 ─────────────────────────

test('buildRunRecord：字段齐全、耗时正确、非法结果码回落到 failed', () => {
  const rec = buildRunRecord({
    job: { id: 12, label: '仅视频', mode: 'video', account: ' 01 ' },
    startedAtMs: Date.parse('2026-10-19T00:30:00+08:00'),
    finishedAtMs: Date.parse('2026-10-19T00:34:12+08:00'),
    result: 'ok',
    date: '2026-10-19',
    session: 'am_0030',
    logFile: 'C:\\d\\logs\\scheduler-2026-10-19.log',
  });
  assert.equal(rec.jobId, 12);
  assert.equal(rec.account, '01');                 // 账号两端空格要去掉
  assert.equal(rec.result, 'ok');
  assert.equal(rec.durationMs, 4 * 60 * 1000 + 12 * 1000);
  assert.equal(rec.startedAt, '2026-10-18T16:30:00.000Z');   // 存的是 ISO，显示时才转本地
  assert.equal(localHHMM(rec.startedAtMs), '00:30');          // 本地时间，不许是 UTC 的 16:30

  const bad = buildRunRecord({ result: 'weird' });
  assert.equal(bad.result, 'failed');
});

test('buildRunRecord：逐号结论落进 accounts，脏数据被清洗（首页「已完成任务」表靠它）', () => {
  const rec = buildRunRecord({
    job: { id: 23, label: '养号', mode: 'warmup' },
    accounts: [
      { env: 'TK01', level: 'ok', text: '✅ TK01 看了 40 条' },
      { env: 'TK05', level: 'warn', text: '⚠️ TK05 看了 4 条 · 卡住11次' },
      { env: 'TK09', level: 'error', text: '❌ TK09 养号失败：页面没就绪' },
      { env: '', level: 'ok', text: '没有环境名的丢掉' },        // 丢
      { env: 'TK10', level: 'weird', text: '级别非法回落 ok' },   // 回落
      null,                                                     // 丢
    ],
    date: '2026-11-01',
  });
  assert.equal(rec.accounts.length, 4);
  assert.deepEqual(rec.accounts.map((a) => a.env), ['TK01', 'TK05', 'TK09', 'TK10']);
  assert.equal(rec.accounts[3].level, 'ok');
  assert.deepEqual(buildRunRecord({}).accounts, [], '没传就是空数组，不要 undefined');
});

// 用户 2026-11-03：「还有其它账号呢，什么状态也没说呀」——只存 accounts 时，
// 「01/02/03 是没让它跑，还是跑了记录丢了」在界面上无法区分。所以记录要存 planned。
test('buildRunRecord：planned 落进记录（去重、去空、截断），界面靠它把缺的号灰着列出来', () => {
  const rec = buildRunRecord({
    job: { id: 26, label: '养号', mode: 'warmup' },
    accounts: [{ env: 'TK04', level: 'ok', text: '✅ TK04 看了 40 条' }],
    planned: ['TK01', 'TK02', ' TK01 ', '', null, 'TK03'],
    date: '2026-11-03',
  });
  assert.deepEqual(rec.planned, ['TK01', 'TK02', 'TK03']);
  assert.equal(rec.accounts.length, 1);
  assert.deepEqual(buildRunRecord({}).planned, [], '没传就是空数组');
  // 超长环境名截断，别让一个脏字段把记录撑大
  assert.deepEqual(buildRunRecord({ planned: ['T'.repeat(40)] }).planned, ['T'.repeat(12)]);
});

test('buildRunRecord：账号/计划/跳过三列的行数上限是 200（老板 2026-12-13 拍「抬」，超过才截断）', () => {
  // 200 个号（TK001..号码两位数不够，用 T001 这种形式）——不截断
  const many = Array.from({ length: 200 }, (_, i) => `T${String(i + 1).padStart(3, '0')}`);
  const accs = many.map((env) => ({ env, level: 'ok', text: '✅' }));
  const dropped = many.map((env) => ({ env, reason: '未登录' }));
  const rec = buildRunRecord({ job: { id: 1, mode: 'warmup' }, accounts: accs, planned: many, dropped });
  assert.equal(rec.accounts.length, 200, '200 个号必须一个不少（30/60 时代的截断会造成假缺号）');
  assert.equal(rec.planned.length, 200);
  assert.equal(rec.dropped.length, 200);
  // 只断言长度会被 `slice(-200)` 这类误写骗过 → 首尾成员都点一遍
  assert.equal(rec.planned[0], 'T001', '从头开始留，不是从尾部截');
  assert.equal(rec.planned[199], 'T200');
  assert.equal(rec.accounts[0].env, 'T001');
  assert.equal(rec.accounts[199].env, 'T200');
  assert.equal(rec.dropped[0].env, 'T001');
  assert.equal(rec.dropped[199].env, 'T200');
  // 201 个才截到 200
  const over = [...many, 'T201'];
  const rec2 = buildRunRecord({
    job: { id: 1, mode: 'warmup' },
    accounts: over.map((env) => ({ env, level: 'ok', text: '✅' })),
    planned: over,
    dropped: over.map((env) => ({ env, reason: '未登录' })),
  });
  assert.equal(rec2.accounts.length, 200, '超出部分截断，不让单条记录无限涨');
  assert.equal(rec2.planned.length, 200);
  assert.equal(rec2.dropped.length, 200);
  // 关键：超限时也必须从**头部**留（留 T001..T200，丢掉 T201）。
  // 写成 `slice(-MAX_ROWS)` 会留 T002..T201 —— 首元素与尾元素两条断言都能抓住。
  assert.equal(rec2.planned[0], 'T001', '超限时从头留，不能把最早的号挤掉');
  assert.equal(rec2.planned[199], 'T200', '第 201 个（T201）要被截掉');
  assert.equal(rec2.accounts[0].env, 'T001');
  assert.equal(rec2.accounts[199].env, 'T200');
  assert.equal(rec2.dropped[0].env, 'T001');
  assert.equal(rec2.dropped[199].env, 'T200');
});

test('runRecordFileName：按名字排序 = 按时间排序，且带任务 id', () => {
  const mk = (ms) => buildRunRecord({ job: { id: 7 }, startedAtMs: ms, date: '2026-10-19' });
  const a = runRecordFileName(mk(Date.parse('2026-10-19T00:30:00+08:00')));
  const b = runRecordFileName(mk(Date.parse('2026-10-19T09:05:00+08:00')));
  assert.equal(a, '2026-10-19-0030-7.json');
  assert.equal(b, '2026-10-19-0905-7.json');
  assert.ok(a < b);
  assert.match(runRecordFileName(buildRunRecord({ job: {} })), /-x\.json$/);
});

// ───────────────────────── 4. 文案：只说实话 ─────────────────────────

test('describeScheduledRun：成功 + 已发布 → 带环境、标题、用时、花费', () => {
  const rec = buildRunRecord({
    job: { id: 1, label: '仅视频', mode: 'video', account: '01' },
    startedAtMs: Date.parse('2026-10-19T08:30:00+08:00'),
    finishedAtMs: Date.parse('2026-10-19T08:34:12+08:00'),
    result: 'ok',
    session: 'am_0830',
  });
  const text = describeScheduledRun(rec, {
    published: [{ env: 'TK01', title: '矩阵打法', at: '2026-10-19T00:34:00.000Z' }],
    cost: 0.0237,
  });
  assert.match(text, /^✅ 定时轮次完成/);
  assert.match(text, /08:30 · 仅视频 · 账号 01/);
  assert.match(text, /已发布 → TK01《矩阵打法》/);
  assert.match(text, /用时 4 分 12 秒/);
  assert.match(text, /¥0\.024/);          // <¥0.1 保留三位，别写成 ¥0.02
});

test('describeScheduledRun：进程正常退出但没产物 → 绝不说「已发布」', () => {
  const rec = buildRunRecord({
    job: { id: 2, label: '仅视频', mode: 'video' },
    startedAtMs: Date.parse('2026-10-19T08:35:00+08:00'),
    finishedAtMs: Date.parse('2026-10-19T08:36:00+08:00'),
    result: 'ok',
    session: 'am_0835',
  });
  const text = describeScheduledRun(rec, {});
  assert.match(text, /^⚠️ 定时轮次完成/);
  assert.ok(!text.includes('已发布'));
  assert.ok(text.includes('没看到成片也没看到发布记录'));
});

test('describeScheduledRun：手动停掉的轮次 → 不许说「其余账号已正常养完」', () => {
  // 2026-12-23 22:17 实测踩到：组「通宵养号 1221」计划 56 个号，22:16:59 点了「立刻停止」，
  // 实际只跑完 TK01–TK06；AI 回报却写「其余账号已正常养完」—— 50 个号压根没跑。
  const planned = Array.from({ length: 56 }, (_, i) => `TK${String(i + 1).padStart(2, '0')}`);
  const accounts = planned.slice(0, 6).map((env) => ({ env, level: 'ok', text: '✅' }));
  const rec = buildRunRecord({
    job: { id: 901000, label: '通宵养号 1221', mode: 'warmup' },
    startedAtMs: Date.parse('2026-12-23T20:47:00+08:00'),
    finishedAtMs: Date.parse('2026-12-23T22:16:59+08:00'),
    result: 'interrupted',
    reason: '用户手动停止',
    accounts,
    planned,
  });
  const text = describeScheduledRun(rec, {});
  assert.ok(!text.includes('其余账号已正常养完'), `不能说剩下的养完了：${text}`);
  assert.match(text, /已跑 6\/56 个号/, text);
  assert.match(text, /剩下 50 个没跑/, text);
  assert.match(text, /用户手动停止/, text);
  assert.match(text, /不自动补跑/, text);

  // 反向保护：号码全跑完时不能凭空编一个「剩下 N 个没跑」
  const full = buildRunRecord({
    job: { id: 1, mode: 'warmup' },
    result: 'interrupted',
    reason: '用户手动停止',
    accounts: planned.map((env) => ({ env, level: 'ok', text: '✅' })),
    planned,
  });
  const t2 = describeScheduledRun(full, {});
  assert.ok(!/剩下 \d+ 个没跑/.test(t2), t2);
});

test('describeScheduledRun：超时被强杀的轮次也不许说「其余账号已正常跑完」', () => {
  // 复审（2026-12-24）指出同一个口子：accounts 只装跑完的号、planned 是全量，
  // 超时强杀/失败早退降级成 partial 时，旧话术同样把「还没跑到」说成「已正常跑完」。
  const planned = Array.from({ length: 16 }, (_, i) => `TK${String(i + 1).padStart(2, '0')}`);
  const accounts = planned.slice(0, 9).map((env) => ({ env, level: 'ok', text: '✅' }));
  const rec = buildRunRecord({
    job: { id: 901010, label: '批量 16 号', mode: 'video' },
    result: 'timeout',
    reason: '子进程超时被强制结束',
    accounts,
    planned,
  });
  const text = describeScheduledRun(rec, {});
  assert.ok(!text.includes('其余账号已正常跑完'), `不能说剩下的跑完了：${text}`);
  assert.match(text, /已跑 9\/16 个号/, text);
  assert.match(text, /剩下 7 个没跑/, text);
  assert.match(text, /子进程超时被强制结束/, '超时标注不能丢');
  assert.match(text, /^⚠️ 定时轮次提前收尾/, text);

  // 反向保护：16 个号全跑完、只是个别号没成 → 仍用「其余账号已正常跑完」
  const full = buildRunRecord({
    job: { id: 1, mode: 'video' },
    result: 'failed',
    reason: '有 2 个号发布失败',
    accounts: planned.map((env, i) => ({ env, level: i < 14 ? 'ok' : 'error', text: i < 14 ? '✅' : '❌' })),
    planned,
  });
  const t2 = describeScheduledRun(full, {});
  // 2026-12-24 复审 Q4：口径从写死的「其余账号已正常跑完」改成实数「其余 14 个号已正常跑完」。
  assert.match(t2, /其余 14 个号已正常跑完/, t2);
  assert.match(t2, /2 个号没成（TK15、TK16）/, t2);
  assert.ok(!/剩下 \d+ 个没跑/.test(t2), t2);
});

test('describeScheduledRun：预检跳过的号（dropped）不算「没跑」，分母用实际下发', () => {
  // 2026-12-24：planned 是「闹钟原本要养的整批」，未登录/封禁/要验证的号挂在 dropped 上，
  // 从来就没让它跑。旧代码拿 planned 当分母 —— 56 个号里 3 个没登录、实发 53、只跑 50，
  // 会说「已跑 50/56，剩下 6 个没跑」，老板会以为漏跑想补跑（那 3 个号补多少次都跑不了）。
  const planned = Array.from({ length: 56 }, (_, i) => `TK${String(i + 1).padStart(2, '0')}`);
  const dropped = [
    { env: 'TK05', reason: '未登录' },
    { env: 'TK08', reason: '未登录' },
    { env: 'TK11', reason: '账号要验证' },
  ];
  const sent = planned.filter((env) => !dropped.some((d) => d.env === env));
  const accounts = sent.slice(0, 50).map((env) => ({ env, level: 'ok', text: '✅' }));
  const rec = buildRunRecord({
    job: { id: 901020, label: '通宵养号 1225', mode: 'warmup' },
    result: 'timeout',
    reason: '子进程超时被强制结束',
    accounts,
    planned,
    dropped,
  });
  const text = describeScheduledRun(rec, {});
  assert.match(text, /已跑 50\/53 个号/, text);
  assert.match(text, /剩下 3 个没跑/, text);
  assert.match(text, /另有 3 个号预检跳过/, text);
  assert.match(text, /不算没跑/, text);
  assert.ok(!/50\/56/.test(text), `分母不能把跳过的号算进去：${text}`);
  assert.ok(!/剩下 6 个没跑/.test(text), text);

  // 反向保护：没有 dropped 时文本不能凭空冒出「跳过」
  const plain = describeScheduledRun(
    buildRunRecord({
      job: { id: 1, mode: 'video' },
      result: 'timeout',
      reason: '子进程超时被强制结束',
      accounts: planned.slice(0, 9).map((env) => ({ env, level: 'ok', text: '✅' })),
      planned: planned.slice(0, 16),
    }),
    {},
  );
  assert.ok(!/跳过/.test(plain), plain);
});

test('describeScheduledRun：dropped 去重 + 只算计划内的号（复审 2026-12-24 边界）', () => {
  // 复审指出：直接 planned.length - dropped.length 会被脏数据扣穿 ——
  // dropped 带重复项、或带了根本不在 planned 里的 env（换过组的残留），分母会少扣。
  const planned = Array.from({ length: 10 }, (_, i) => `TK${String(i + 1).padStart(2, '0')}`);
  const accounts = planned.slice(0, 8).map((env) => ({ env, level: 'ok', text: '✅' }));
  const rec = buildRunRecord({
    job: { id: 901021, mode: 'warmup' },
    result: 'interrupted',
    reason: '用户手动停止',
    accounts,
    planned,
    dropped: [
      { env: 'TK09', reason: '未登录' },
      { env: 'TK09', reason: '未登录' },   // 重复项只能算一次
      { env: 'TK99', reason: '已从配置删除' }, // 计划外的号不占分母
    ],
  });
  const text = describeScheduledRun(rec, {});
  assert.match(text, /已跑 8\/9 个号/, text);
  assert.match(text, /剩下 1 个没跑/, text);
  assert.match(text, /另有 1 个号预检跳过/, text);
  assert.ok(!/TK99/.test(text), `计划外的号不该出现在跳过名单里：${text}`);
});

test('describeScheduledRun：ok 轮次也要说清跳过的号（跳过 ≠ 没跑）', () => {
  // 复审 2026-12-24 Q2：ok 分支的「养号跑完了」同样不提 dropped —— 27 个号里 2 个没登录时，
  // 只说「养号跑完了」，老板会以为 27 个号全养过。
  const planned = Array.from({ length: 5 }, (_, i) => `TK${String(i + 1).padStart(2, '0')}`);
  const accounts = planned.slice(0, 4).map((env) => ({ env, level: 'ok', text: '✅' }));
  const rec = buildRunRecord({
    job: { id: 901022, mode: 'warmup' },
    result: 'ok',
    accounts,
    planned,
    dropped: [{ env: 'TK05', reason: '未登录' }],
  });
  const text = describeScheduledRun(rec, {});
  assert.match(text, /养号跑完了/, text);
  assert.match(text, /另有 1 个号预检跳过/, text);
  assert.match(text, /不算没跑/, text);
  assert.ok(!/剩下/.test(text), `ok 轮次不该冒出「剩下」：${text}`);
});

test('describeScheduledRun：result=ok 但逐号有失败 → 不许说「✅ 养号跑完了」', () => {
  // 2026-12-24：脚本对个别号失败照样退出 0（result='ok'）。旧话术照说「✅ 完成 · 养号跑完了」，
  // 16 个号里 5 个没养成一个字不提，而界面那边早就是黄牌（run-level.js 视图层判 partial）——
  // AI 回报必须跟界面同一口径。
  const planned = Array.from({ length: 16 }, (_, i) => `TK${String(i + 1).padStart(2, '0')}`);
  const accounts = planned.map((env, i) => ({ env, level: i < 11 ? 'ok' : 'error', text: i < 11 ? '✅' : '❌' }));

  const warm = describeScheduledRun(
    buildRunRecord({ job: { id: 1, mode: 'warmup' }, result: 'ok', accounts, planned }),
    {},
  );
  assert.match(warm, /^⚠️/, warm);
  assert.match(warm, /5 个号没成（TK12、TK13、TK14、TK15、TK16）/, warm);
  assert.ok(!/✅ 定时轮次完成/.test(warm), `有号没成就不许打绿勾：${warm}`);

  // 发布轮同样：发了 1 条也不能把 5 个失败号吞掉
  const vid = describeScheduledRun(
    buildRunRecord({ job: { id: 2, mode: 'video' }, result: 'ok', accounts, planned }),
    { published: [{ env: 'TK01', title: 'x', at: Date.now() }] },
  );
  assert.match(vid, /已发布/, vid);
  assert.match(vid, /5 个号没成/, vid);
  assert.ok(!/✅/.test(vid), `有号没成就不许打绿勾：${vid}`);

  // 反向保护：全 ok 时一个字都不许多（文本与 1.13.162 一致）
  const allOk = describeScheduledRun(
    buildRunRecord({ job: { id: 3, mode: 'warmup' }, result: 'ok', accounts: planned.map((env) => ({ env, level: 'ok', text: '✅' })), planned }),
    {},
  );
  assert.match(allOk, /^✅ 定时轮次完成/, allOk);
  assert.ok(!/没成|其余正常/.test(allOk), allOk);
});

test('describeScheduledRun：warn 号与缺号（没跑到）都不许冒充正常', () => {
  // 复审 2026-12-24 第二轮 Q5：上一版测试只构造 level='error'，warn 与「实发 56 只记 6 条」两条边界没人管。
  // warn = 号跑了但动作出问题（run-accounts.js 里卡住多次），视图层判黄牌；缺号 = 实发 N 个只记到 M 条结论。
  const planned = ['TK01', 'TK02', 'TK03', 'TK04'];
  const rec = buildRunRecord({
    job: { id: 910000, mode: 'warmup' },
    result: 'ok',
    planned,
    accounts: [
      { env: 'TK01', level: 'ok' },
      { env: 'TK02', level: 'warn' },
      { env: 'TK03', level: 'error' },
    ],
  });
  const text = describeScheduledRun(rec, {});
  assert.match(text, /^⚠️/, text);
  assert.match(text, /1 个号没成（TK03）/, text);
  assert.match(text, /1 个号有异常（TK02）/, text);
  assert.match(text, /1 个号没跑到（没记到结论）/, text);
  assert.ok(!/其余正常/.test(text), text);

  // 只有 warn 也必须降 ⚠️，不能打绿勾
  const warnOnly = describeScheduledRun(
    buildRunRecord({ job: { id: 2, mode: 'warmup' }, result: 'ok', planned: ['TK01', 'TK02'], accounts: [{ env: 'TK01', level: 'ok' }, { env: 'TK02', level: 'warn' }] }),
    {},
  );
  assert.match(warnOnly, /^⚠️/, warnOnly);
  assert.match(warnOnly, /1 个号有异常（TK02）/, warnOnly);

  // 采集轮不参与「没跑到」的算法：采集器逐号信息走 evidence.collect，accounts 本来就不记
  const collect = describeScheduledRun(
    buildRunRecord({ job: { id: 3, mode: 'collect' }, result: 'ok', planned: Array.from({ length: 10 }, (_, i) => `TK${String(i + 1).padStart(2, '0')}`), accounts: [] }),
    // 真实形状（src/collector/index.js:305-319）：failures 条目是 {account, platform, reason, insufficient?, unrendered?}
    {
      collect: {
        ok: 7, total: 10, collected: 7, insufficient: 1, unrendered: 1,
        failures: [
          { account: 'TK08', platform: 'tiktok', reason: '数据不足（页面显示 --）', insufficient: true },
          { account: 'TK09', platform: 'tiktok', reason: '分析页只出导航条（指标区没渲染）', unrendered: true },
          { account: 'TK10', platform: 'tiktok', reason: '未解析到指标' },
        ],
      },
    },
  );
  assert.ok(!/没跑到/.test(collect), `采集轮不许报「没跑到」：${collect}`);
  assert.match(collect, /采集到 7\/10 个账号的数据/, collect);
  assert.match(collect, /1 个数据不足/, collect);
  assert.match(collect, /1 个只出导航条/, collect);
  // 「数据不足」那条不能再被算成失败（否则同一个号又说不足又说失败）
  assert.match(collect, /1 个失败/, collect);
  assert.ok(!/2 个失败|3 个失败/.test(collect), collect);
  assert.match(collect, /^⚠️/, collect);
});

test('describeScheduledRun：确认不到公开 → 说「未确认」，不说成功、不说失败', () => {
  const rec = buildRunRecord({
    job: { id: 3, mode: 'video', account: '02' },
    result: 'ok',
    session: 'am_0840',
  });
  const text = describeScheduledRun(rec, { unconfirmedPublish: true, hasVideo: true });
  assert.match(text, /没确认到公开/);
  assert.ok(!text.includes('✅'));
});

test('describeScheduledRun：成片在但没发 → 说成片好了', () => {
  const rec = buildRunRecord({ job: { id: 4, mode: 'video' }, result: 'ok', session: 'am_0845' });
  const text = describeScheduledRun(rec, { hasVideo: true });
  assert.match(text, /^📦/);
  assert.match(text, /am_0845 成片好了（video\.mp4），这次没发布/);
});

test('describeScheduledRun：失败带原因与卡住的阶段，并指向调度器日志', () => {
  const rec = buildRunRecord({
    job: { id: 5, mode: 'video', account: '03' },
    finishedAtMs: Date.now(),
    result: 'failed',
    reason: '已重试 2 次均失败：退出码 1',
    session: 'am_0850',
    logFile: 'C:\\d\\logs\\scheduler-2026-10-19.log',
  });
  const text = describeScheduledRun(rec, { failed: { stage: '上传视频', reason: '' } });
  assert.match(text, /^❌ 定时轮次失败/);
  assert.match(text, /已重试 2 次均失败/);
  assert.match(text, /卡在「上传视频」/);
  assert.match(text, /日志 scheduler-2026-10-19\.log/);
});

test('describeScheduledRun：超时 / 未确认 / 数据不足 / 跳过 各有各的说法', () => {
  const base = { job: { id: 6, mode: 'video', account: '04' }, session: 'am_0855' };

  const timeout = describeScheduledRun(buildRunRecord({ ...base, result: 'timeout' }), {});
  assert.match(timeout, /^⏱️ 定时轮次超时/);
  assert.match(timeout, /请人工确认/);

  const unconfirmed = describeScheduledRun(buildRunRecord({ ...base, result: 'unconfirmed' }), {});
  assert.match(unconfirmed, /^⚠️ 定时轮次未确认/);
  assert.match(unconfirmed, /不重试、不重发/);

  const insufficient = describeScheduledRun(buildRunRecord({ ...base, result: 'insufficient' }), {});
  assert.match(insufficient, /^ℹ️ 定时轮次结束/);
  assert.match(insufficient, /数据不足/);

  const skipped = describeScheduledRun(
    buildRunRecord({ ...base, result: 'skipped', reason: '账号 04 的环境没登录' }),
    {},
  );
  assert.match(skipped, /^⏭️ 定时轮次跳过/);
  assert.match(skipped, /账号 04 的环境没登录/);
});

test('describeScheduledRun：采集轮次报「采到几个号」，不报成片/发布', () => {
  const rec = buildRunRecord({ job: { id: 11, mode: 'collect', label: '数据采集 + 日报' }, result: 'ok' });
  const text = describeScheduledRun(rec, {
    collect: { total: 10, collected: 8, insufficient: 1, failures: ['05'] },
  });
  assert.match(text, /数据采集/);
  assert.match(text, /采集到 8\/10 个账号的数据/);
  assert.match(text, /1 个数据不足/);
  assert.match(text, /1 个失败/);
  assert.ok(!text.includes('已发布'));
});

test('publishedText：单条带标题，多条带条数和环境去重', () => {
  assert.equal(publishedText([{ env: 'TK01', title: 'A' }]), '已发布 → TK01《A》');
  assert.equal(
    publishedText([{ env: 'TK01', title: 'A' }, { env: 'TK01', title: 'B' }, { env: 'TK05' }]),
    '已发布 3 条 → TK01、TK05（含《A》）',
  );
  assert.equal(publishedText([]), '');
  assert.equal(publishedText(null), '');
});

// ───── 4b. 证据合并：同一次发布不能算成两条（2026-10-19 实测差 1 毫秒） ─────

test('mergePublishedEvidence：.published 与账本差 1 毫秒 → 只算 1 条，字段互补', () => {
  // 真实数据形状（pm_2257 / TK05，2026-10-19 22:59）
  const merged = mergePublishedEvidence([
    // 会话 .published（没有 at 字段，标题在标记里）
    { env: 'TK05', session: 'pm_2257', at: '', title: '' },
    // 账本行（时间戳差 1 毫秒）
    { env: 'TK05', session: 'pm_2257', at: '2026-10-19T14:59:12.422Z', title: '矩阵打法' },
  ]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].at, '2026-10-19T14:59:12.422Z');
  assert.equal(merged[0].title, '矩阵打法');
  // 说人话：1 条，不是 2 条
  assert.match(publishedText(merged), /^已发布 → TK05《矩阵打法》$/);
});

test('mergePublishedEvidence：不同会话 / 不同环境不合并（publish 轮次真发多条）', () => {
  const merged = mergePublishedEvidence([
    { env: 'TK01', session: 'am_0830', at: 't1', title: 'A' },
    { env: 'TK01', session: 'am_0840', at: 't2', title: 'B' },
    { env: 'TK05', session: 'am_0830', at: 't3', title: 'C' },
    { env: 'TK01', session: 'am_0830', at: 't4', title: 'A2' },   // 重复来源
  ]);
  assert.equal(merged.length, 3);
  assert.equal(merged[0].title, 'A');           // 先到的字段保留，不被后来的覆盖
  assert.match(publishedText(merged), /已发布 3 条 → TK01、TK05（含《A》）/);
});

test('mergePublishedEvidence：空数组/坏输入不抛异常', () => {
  assert.deepEqual(mergePublishedEvidence([]), []);
  assert.deepEqual(mergePublishedEvidence(null), []);
  assert.deepEqual(mergePublishedEvidence([null, undefined]), []);
  assert.deepEqual(mergePublishedEvidence([{}]), [{ env: '', session: '', at: '', title: '' }]);
});

test('fmtDuration / fmtCost：小数值不说成 0（11 秒、¥0.004）', () => {
  assert.equal(fmtDuration(11_000), '11 秒');
  assert.equal(fmtDuration(89_000), '89 秒');
  assert.equal(fmtDuration(90_000), '1 分 30 秒');
  assert.equal(fmtDuration(120_000), '2 分钟');
  assert.equal(fmtDuration(0), '');
  assert.equal(fmtCost(0.0039), '¥0.004');
  assert.equal(fmtCost(0.0237), '¥0.024');
  assert.equal(fmtCost(1.236), '¥1.24');
  assert.equal(fmtCost(0), '');
  assert.equal(fmtCost(NaN), '');
});

// ───────────────────────── 5. 落盘：写 / 读未回报 / 标记 / 清理 ─────────────────────────

test('记录落盘：写 → 列出未回报 → 标记已回报 → 不再列出', () => {
  const dir = tmpDir('pending');
  try {
    const rec = buildRunRecord({
      job: { id: 8, mode: 'video', account: '05' },
      startedAtMs: Date.now() - 60_000,
      finishedAtMs: Date.now() - 30_000,
      result: 'ok',
      session: 'am_0830',
    });
    const file = writeRunRecord(dir, rec);
    assert.ok(fs.existsSync(file));

    const pending = listPendingRunRecords(dir);
    assert.equal(pending.length, 1);
    assert.equal(pending[0].record.jobId, 8);

    assert.equal(markRunReported(pending[0]), true);
    assert.equal(listPendingRunRecords(dir).length, 0);
    // 标记后记录本身还在（留证据，只是不再重复说）
    assert.ok(fs.existsSync(file));
    assert.ok(JSON.parse(fs.readFileSync(file, 'utf8')).reportedAt);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('记录落盘：6 小时前的记录不再灌进对话（重装/迁移后不会刷屏）', () => {
  const dir = tmpDir('stale');
  try {
    const old = buildRunRecord({
      job: { id: 9 },
      startedAtMs: Date.now() - 8 * 3600 * 1000,
      finishedAtMs: Date.now() - 8 * 3600 * 1000,
      result: 'ok',
    });
    writeRunRecord(dir, old);
    assert.equal(listPendingRunRecords(dir).length, 0);
    // 但记录文件还在，人工排查时能看到
    assert.equal(fs.readdirSync(dir).filter((f) => f.endsWith('.json')).length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('记录落盘：坏 JSON 跳过不抛异常；空目录返回空数组', () => {
  const dir = tmpDir('bad');
  try {
    fs.writeFileSync(path.join(dir, 'bad.json'), '{ 坏文件');
    assert.deepEqual(listPendingRunRecords(dir), []);
    assert.deepEqual(listPendingRunRecords(path.join(dir, '不存在')), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('记录落盘：多条按结束时间正序（老的一轮先说）', () => {
  const dir = tmpDir('order');
  try {
    const now = Date.now();
    writeRunRecord(dir, buildRunRecord({
      job: { id: 2 }, startedAtMs: now - 60_000, finishedAtMs: now - 50_000, result: 'ok',
    }));
    writeRunRecord(dir, buildRunRecord({
      job: { id: 1 }, startedAtMs: now - 20_000, finishedAtMs: now - 10_000, result: 'ok',
    }));
    assert.deepEqual(listPendingRunRecords(dir).map((x) => x.record.jobId), [2, 1]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('pruneRunRecords：删 7 天前的记录，7 天内一个不动；days<=0 不清理', () => {
  const dir = tmpDir('prune');
  try {
    const now = Date.now();
    const day = 24 * 3600 * 1000;
    writeRunRecord(dir, buildRunRecord({
      job: { id: 1 }, startedAtMs: now - 30 * day, finishedAtMs: now - 30 * day, result: 'ok', date: '2026-09-01',
    }));
    writeRunRecord(dir, buildRunRecord({
      job: { id: 2 }, startedAtMs: now - 2 * day, finishedAtMs: now - 2 * day, result: 'ok',
    }));
    assert.equal(fs.readdirSync(dir).filter((f) => f.endsWith('.json')).length, 2);

    assert.equal(pruneRunRecords(dir, { days: 0 }), 0);      // days<=0 = 不清理
    assert.equal(pruneRunRecords(dir), 1);                    // 默认 7 天
    const left = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
    assert.equal(left.length, 1);
    assert.match(left[0], /-2\.json$/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('buildRunRecord：deferred 只在为 true 时落盘（P1-8，老记录不多出 false 字段）', () => {
  const base = { job: { id: 9 }, result: 'skipped', reason: '等锁超时' };
  const deferred = buildRunRecord({ ...base, deferred: true });
  assert.equal(deferred.deferred, true);
  // catch-up 靠这个字段判断「今天其实没跑」
  assert.equal(deferred.result, 'skipped');

  const normal = buildRunRecord(base);
  assert.ok(!('deferred' in normal), '普通记录不该凭空多一个 deferred 键');

  const explicitFalse = buildRunRecord({ ...base, deferred: false });
  assert.ok(!('deferred' in explicitFalse), 'deferred:false 也不写');
});

test('定时任务发起的养号轮次：脚本不再自己写第二条轮次记录', () => {
  // 2026-12-13 现场：同一天 01:00 在「已完成任务」里出现两行 ——
  //   `2026-12-13-0100-38.json`（调度器写，label「养号」）
  //   `2026-12-13-0100-0.json`（tk-warmup.mjs 自己写，label「养号 TK 27 个号（命令行）」）
  // 结束时间到秒相同 = 同一轮被写了两遍。门控就是下面这个判断。
  assert.equal(shouldWriteOwnRunRecord({}), true, '人从命令行起的 → 脚本自己要写');
  assert.equal(shouldWriteOwnRunRecord({ XNOWPOST_FROM_SCHEDULER: '1' }), false, '定时任务起的 → 交给调度器写');
  assert.equal(shouldWriteOwnRunRecord({ XNOWPOST_FROM_SCHEDULER: '0' }), true, '只有 1 才算定时任务');
  assert.equal(shouldWriteOwnRunRecord(null), true, '没传 env 也不能崩');
  // 第二条双写路径（复审 2026-12-13 抓出）：主进程助手的 run_warmup 自己也写一条
  // writeManualRunRecord，所以它交给脚本的 env 也必须带标记，否则助手叫的 TikTok 养号照样双写。
  assert.equal(shouldWriteOwnRunRecord({ XNOWPOST_PARENT_RECORDS_RUN: '1' }), false, '主进程自己写记录时，脚本不许再写');
  assert.equal(shouldWriteOwnRunRecord({ XNOWPOST_PARENT_RECORDS_RUN: '0' }), true, '只有 1 才算「调用方会写」');

  // 门控必须真的接在脚本上（纯函数写对了、脚本没用等于没修）
  const script = fs.readFileSync(new URL('../../scripts/tk-warmup.mjs', import.meta.url), 'utf8');
  const gateAt = script.indexOf('if (!shouldWriteOwnRunRecord())');
  const writeAt = script.indexOf("writeRunRecord(dataPath(RUNS_REL), record)");
  assert.ok(gateAt > 0, 'tk-warmup.mjs 必须调用 shouldWriteOwnRunRecord()');
  assert.ok(writeAt > gateAt, '门控必须挡在写记录之前');

  // 发起方也真的把标记传下去了（标记写在对的字符串里、但 spawn 时没带 = 等于没修）
  const mainSrc = fs.readFileSync(new URL('../../electron/main.js', import.meta.url), 'utf8');
  assert.ok(mainSrc.includes('XNOWPOST_PARENT_RECORDS_RUN'), 'main.js 助手起养号时必须带这个标记');
  const schedSrc = fs.readFileSync(new URL('../../src/scheduler.js', import.meta.url), 'utf8');
  // 断言到「赋值处」而不是光出现这个名字：scheduler.js 的注释里也写过
  // XNOWPOST_FROM_SCHEDULER，只查 includes 会被注释骗过（复审判出）。
  assert.ok(schedSrc.includes("XNOWPOST_FROM_SCHEDULER: '1'"), '调度器起养号时必须真的带这个标记（不是只在注释里）');
  // 轮次记录的 planned 必须走闹钟名单（静态，不会跨轮残留）、跳过名单必须走 takeDropped（取完清空）
  assert.ok(/planned:\s*plannedEnvs\(job\)/.test(schedSrc), 'planned 必须按闹钟名单写，不能写实际下发（否则被跳过的号在界面上消失）');
  assert.ok(/dropped:\s*takeDropped\(job\)/.test(schedSrc), 'dropped 必须用 takeDropped(job) 取用后清空');
  // 跳过名单的**组装**要真的接上：三类来源缺一类就冒出假缺号（复审 A1）
  assert.ok(/job\._dropped\s*=\s*\[/.test(schedSrc), 'scheduler.js 必须组装 job._dropped');
  assert.ok(schedSrc.includes('已从配置删除'), '已删除的账号也要进 dropped —— 否则 planned 有它却无结论，界面报假的「缺 1」');
  assert.ok(schedSrc.includes('removedDropped'), '删除号要先归一成环境名（TK07）再并入 dropped');
  // 挂载位置必须在「预检全灭」早退之前：那一轮没有逐号结论，跳过原因就是唯一的真信息
  const dropAt = schedSrc.indexOf('job._dropped = [');
  const bailAt = schedSrc.indexOf('所有账号都不可用');
  assert.ok(dropAt > 0 && bailAt > dropAt, '跳过名单必须在「预检全灭」早退之前挂上');
});

test('takeDropped：取一次就清空，下一轮早退不会把上一轮的跳过名单写进去', () => {
  // cron 闭包复用同一个 job 对象 → 残留的 _dropped 会污染下一轮（复审判出的坑）
  const job = { id: 38, _dropped: [{ env: 'TK05', reason: '未登录' }] };
  assert.deepEqual(takeDropped(job), [{ env: 'TK05', reason: '未登录' }], '第一次取到本轮跳过名单');
  assert.equal(job._dropped, null, '取完必须清空');
  assert.deepEqual(takeDropped(job), [], '第二轮（还没赋值就早退）返回空 = 一个都没跳过');

  // 边界：没有/非数组/null 都不许抛
  assert.deepEqual(takeDropped({ id: 1 }), [], '没有 _dropped');
  assert.deepEqual(takeDropped({ id: 1, _dropped: 'TK05' }), [], '不是数组就当没有');
  assert.deepEqual(takeDropped(null), [], 'null job 不许崩');

  // 返回的是副本（不是 job 上那个数组本身）；job 上的引用必须已被清空
  const raw = [{ env: 'TK03', reason: '已封禁' }];
  const job2 = { _dropped: raw };
  const got = takeDropped(job2);
  assert.deepEqual(got, [{ env: 'TK03', reason: '已封禁' }], '取到的跳过名单');
  assert.notEqual(got, raw, '必须返回副本，不能把 job 上那个数组直接交出去');
  assert.equal(job2._dropped, null, 'job 上的跳过名单已清空');
  got.push({ env: 'TK09', reason: '要验证' });
  assert.equal(raw.length, 1, '调用方改返回值不能反写原数组');
});

test('buildRunRecord：dropped 只在有跳过时才落盘，且和 accounts 分开存', () => {
  // 一条都没跳过 → 老记录结构不变（别凭空多一个空数组字段）
  const none = buildRunRecord({ job: { id: 1 }, planned: ['TK01'], accounts: [{ env: 'TK01', level: 'ok' }] });
  assert.equal('dropped' in none, false, '没跳过就不写这个键');

  // 有跳过：原因要落盘、要被截断保护，且**不能**混进 accounts
  const rec = buildRunRecord({
    job: { id: 1 },
    planned: ['TK01', 'TK05'],
    accounts: [{ env: 'TK01', level: 'ok', text: '看了 40 条' }],
    dropped: [{ env: 'TK05', reason: '未登录' }, { env: '', reason: '空号要丢掉' }, 'TK06'],
  });
  assert.deepEqual(rec.dropped, [{ env: 'TK05', reason: '未登录' }, { env: 'TK06', reason: '' }], '跳过名单（字符串形式也认，空 env 丢掉）');
  assert.deepEqual(rec.accounts.map((a) => a.env), ['TK01'], '跳过号绝不能塞进 accounts（会判成部分完成）');
  assert.deepEqual(rec.planned, ['TK01', 'TK05'], 'planned 保留闹钟原本要养的整批');
});

test('手动停止的轮次记 interrupted，不被归一化成 failed', () => {
  // 界面上点「停止这一轮」后，runWithRetry 回的是 { stopped: true }
  assert.equal(resultFromRunWithRetry({ stopped: true }), 'interrupted');
  // 停止优先于其他标志：就算同时带 timeout/ok，也按用户意图记
  assert.equal(resultFromRunWithRetry({ stopped: true, timeout: true, ok: false }), 'interrupted');
  // 空值仍旧是 failed，别把没跑记成「被中断」
  assert.equal(resultFromRunWithRetry(null), 'failed');
  // buildRunRecord 的白名单里必须有 interrupted，否则写盘时被打回 failed
  const rec = buildRunRecord({ job: { id: 11 }, result: 'interrupted', reason: '用户手动停止' });
  assert.equal(rec.result, 'interrupted');
  assert.equal(rec.reason, '用户手动停止');
});
