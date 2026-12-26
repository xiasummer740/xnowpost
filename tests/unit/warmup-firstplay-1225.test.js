/**
 * 养号「本轮第一条没能播放（白屏）」—— 2026-12-25 A 机 1.13.178 实跑症状。
 *
 * 病根（已用假时钟复现）：`ensurePlaying` 原来固定试 3 次、实测只等 4.5 秒就判失败，
 * 而新开窗口的 video 节点/首帧常要 8~12 秒才就绪 → 每个号开场第 1 条几乎必报一次
 * 「⚠️ 第 N 条没能播放（可能被拦/白屏）」，随后连续计数清零。不是平台拦。
 *
 * 钉法：把 `ensurePlaying` 从源码里抽出来，注入假时钟 + 假页面真跑，钉住
 *   ① 白屏 8 秒时 14 秒预算能等到首帧（改回固定 3 次必红）
 *   ② 非第一条的 5 秒预算仍判失败（不许把每一轮都拖成 14 秒）
 *   ③ 真被拦（一直白屏）也在 14 秒内收手（不许无限轮询）
 * 再补一条源码断言，钉住调用点给第一条 14 秒。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SRC = fs.readFileSync(path.join(ROOT, 'scripts/tk-warmup.mjs'), 'utf-8');

/** 注释替换成等长空白（注释里写着 `clicks < 3`、`14000` 这类字样，不剥会假绿）。 */
function stripComments(s) {
  return s
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/^[ \t]*\/\/[^\n]*/gm, (m) => m.replace(/[^\n]/g, ' '));
}
const CODE = stripComments(SRC);

/**
 * 抽 `async function <name>` 的定义。
 * 先跳过参数表（参数里有 `{ waitMs = 5000 } = {}` 这种解构，直接数大括号会截断在参数上），
 * 再从函数体第一个 `{` 起做大括号配对。
 */
function extractFn(src, name) {
  const start = src.indexOf(`async function ${name}(`);
  if (start < 0) throw new Error(`源码里找不到 async function ${name}`);
  let i = src.indexOf('(', start);
  let paren = 0;
  for (; i < src.length; i++) {
    if (src[i] === '(') paren++;
    else if (src[i] === ')') { paren--; if (paren === 0) break; }
  }
  let depth = 0;
  let opened = false;
  for (; i < src.length; i++) {
    if (src[i] === '{') { depth++; opened = true; } else if (src[i] === '}') {
      depth--;
      if (opened && depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error(`${name} 花括号不平衡`);
}

const FACTORY = new Function('READ_VIDEO', 'Date', `${extractFn(SRC, 'ensurePlaying')}\nreturn ensurePlaying;`);

function makeClock() {
  let now = 0;
  return {
    Date: { now: () => now },
    tick(ms) { now += ms; },
    get t() { return now; },
  };
}

/** readyAt 之前读不到 video（白屏），之后正常播放；'paused' 场景永远暂停。 */
function makePage(clock, readyAt) {
  return {
    evaluate: async () => (clock.t >= readyAt
      ? { video: { paused: false, t: 1.2, cx: 100, cy: 200 } }
      : { video: null }),
    waitForTimeout: async (ms) => { clock.tick(ms); },
    mouse: { click: async () => {} },
  };
}

/** 用假时钟跑一次 ensurePlaying，返回「拿到视频没有 + 模拟耗时」。 */
async function playAt(readyAt, opts) {
  const clock = makeClock();
  const fn = FACTORY(() => ({}), clock.Date);
  const got = await fn(makePage(clock, readyAt), opts);
  return { got, ms: clock.t };
}

test('① 白屏 8 秒：第一条 14 秒预算能等到首帧（改回固定 3 次必红）', async () => {
  const r = await playAt(8000, { waitMs: 14000 });
  assert.ok(r.got, `白屏 8 秒时必须等到播放，实测判「没能播放」（模拟用时 ${r.ms}ms）`);
  assert.ok(r.ms >= 8000 && r.ms <= 16000, `应在首帧出现后立刻返回，实测 ${r.ms}ms`);
});

test('② 白屏 8 秒：非第一条的 5 秒预算仍判失败（不把整轮每条都拖成 14 秒）', async () => {
  const r = await playAt(8000, { waitMs: 5000 });
  assert.equal(r.got, null, '5 秒预算不该等到 8 秒的首帧（说明预算没生效）');
  assert.ok(r.ms < 6000, `5 秒预算不许拖到 ${r.ms}ms`);
});

test('③ 一直白屏（真被拦）：第一条也在 14 秒内收手，不会无限轮询', async () => {
  const r = await playAt(1e9, { waitMs: 14000 });
  assert.equal(r.got, null, '一直白屏必须判「没能播放」，不能假装成功');
  assert.ok(r.ms <= 16000, `等到 ${r.ms}ms 才退出，说明硬上限丢了`);
});

test('④ 调用点：每条都给 14000ms 预算（真机 16 条告警里 13 条不是「第 1 条」）', () => {
  assert.match(
    CODE,
    /ensurePlaying\(page, \{ waitMs: 14000 \}/,
    '每条都必须给足预算；只把「第 1 条」拉长不够 —— 真机第 6/12/18 条也在报没能播放',
  );
  assert.doesNotMatch(CODE, /isFirstOfRound/, '别退回「只给第一条加预算」的分支');
  assert.doesNotMatch(CODE, /ensurePlaying\(page\)/, '不许出现没带预算的调用');
});

test('⑤ 暂停且点不起来：最多点 3 次就停手（不许在页面上反复戳）', async () => {
  let clicks = 0;
  const clock = makeClock();
  const fn = FACTORY(() => ({}), clock.Date);
  const page = {
    evaluate: async () => ({ video: { paused: true, t: 0, cx: 100, cy: 200 } }),
    waitForTimeout: async (ms) => { clock.tick(ms); },
    mouse: { click: async () => { clicks++; } },
  };
  const got = await fn(page, { waitMs: 14000 });
  assert.equal(got, null, '一直暂停必须判「没能播放」，不能假装成功');
  assert.equal(clicks, 3, `暂停时点击必须封顶 3 次（2026-12-16 真机 57 次点成 5 次的教训），实测 ${clicks} 次`);
  assert.ok(clock.t <= 16000, `不许超预算，实测 ${clock.t}ms`);
});
