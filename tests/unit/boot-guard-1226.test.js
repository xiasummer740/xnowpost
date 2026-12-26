/**
 * 启动守卫（boot-guard）—— 2026-12-26 B 机 1.13.180 实跑症状。
 *
 * 病根：守卫写的是「8 秒后 #app 还空就报 MOUNT EMPTY」，遮盖层 `position:fixed;inset:0;z-index:2147483647`
 * 一挂上去就再没人撤。B 机（虚拟机 + A 机抢 CPU + RDP）实测 **43 秒** 才挂载成功，
 * 主进程日志同时写着「🖥️ 渲染自检(did-finish-load)：#app 已挂载 11442 字符」，
 * 屏幕上却是红字 BOOT ERROR —— 真界面被自己的守卫盖死，用户以为崩了。
 *
 * 钉法（假 window/document/时钟，真跑源码）：
 *   ① 慢挂载 30 秒：全程不报、不留遮盖
 *   ② 真白屏：到 90 秒才报一次 MOUNT EMPTY
 *   ③ 先报后挂：遮盖自动撤掉（自愈）
 *   ④ 界面已挂载时的运行时错误：不遮盖，只 console.error
 *   ⑤ 未挂载时的运行时错误：立即遮盖（原有诊断能力不许丢）
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
// XNOW_BOOT_GUARD 指到旧快照可做反向验证（旧代码那 5 条必须红）
const SRC_PATH = process.env.XNOW_BOOT_GUARD || path.join(ROOT, 'src/renderer/public/boot-guard.js');
const SRC = fs.readFileSync(SRC_PATH, 'utf-8');

/** 造一个能推进时间的假环境，把 boot-guard.js 原样跑起来。 */
function makeHarness() {
  let now = 0;
  let seq = 0;
  const timers = [];
  const appended = [];
  const removed = [];
  const logs = [];
  const listeners = {};
  const appEl = { innerHTML: '' };

  const document = {
    body: {
      appendChild(el) {
        appended.push(el);
        el.parentNode = document.body;
      },
      removeChild(el) {
        removed.push(el);
        el.parentNode = null;
      },
    },
    createElement() {
      return { style: {}, textContent: '', parentNode: null };
    },
    getElementById(id) {
      return id === 'app' ? appEl : null;
    },
  };

  const window = {
    xnowpost: { version: '1.13.181' },
    addEventListener(name, fn) {
      (listeners[name] ||= []).push(fn);
    },
  };

  const ctx = {
    window,
    document,
    location: { href: 'file:///C:/x/resources/app.asar/dist/index.html' },
    console: {
      error(...args) {
        logs.push(args.join(' '));
      },
    },
    Date: { now: () => now },
    setTimeout(fn, ms) {
      const t = { at: now + (ms || 0), fn, done: false, id: ++seq };
      timers.push(t);
      return t.id;
    },
  };

  vm.runInNewContext(SRC, ctx, { filename: SRC_PATH });

  /** 推进假时钟到 now+ms，按到期顺序执行定时器（新的定时器也会被排进来）。 */
  function advance(ms) {
    const target = now + ms;
    for (;;) {
      let next = null;
      for (const t of timers) {
        if (t.done || t.at > target) continue;
        if (!next || t.at < next.at) next = t;
      }
      if (!next) break;
      next.done = true;
      now = next.at;
      next.fn();
    }
    now = target;
  }

  function fire(name, event) {
    for (const fn of listeners[name] || []) fn(event);
  }

  return { advance, fire, appended, removed, logs, appEl, listeners };
}

test('① 慢挂载 30 秒：不报错、不留遮盖（旧代码 8 秒必红）', () => {
  const h = makeHarness();
  h.advance(20000);
  assert.equal(h.appended.length, 0, '20 秒还没挂上时不该报错');
  h.appEl.innerHTML = '<div>真界面</div>';
  h.advance(120000);
  assert.equal(h.appended.length, 0, '挂载完成后也不许补一个遮盖');
});

test('② 真白屏：到 90 秒才报一次 MOUNT EMPTY', () => {
  const h = makeHarness();
  h.advance(60000);
  assert.equal(h.appended.length, 0, '60 秒仍空时先别报（慢机常见）');
  h.advance(40000); // 累计 100 秒
  assert.equal(h.appended.length, 1, '100 秒还空必须报一次');
  assert.match(h.appended[0].textContent, /MOUNT EMPTY/, '文案要说明 #app 仍为空');
  assert.match(h.appended[0].textContent, /秒后 #app 仍为空/, '文案要带实际秒数');
  h.advance(60000);
  assert.equal(h.appended.length, 1, '同一屏只报一次，不许刷屏');
});

test('③ 先报后挂：遮盖自动撤掉（自愈）', () => {
  const h = makeHarness();
  h.advance(100000);
  assert.equal(h.appended.length, 1);
  h.appEl.innerHTML = '<div>迟到的界面</div>';
  h.advance(5000);
  assert.equal(h.removed.length, 1, '挂载后必须把遮盖从 body 撤掉');
  assert.equal(h.removed[0], h.appended[0], '撤掉的必须是那个遮盖');
});

test('④ 界面已挂载时的运行时错误：不遮盖，只记 console.error', () => {
  const h = makeHarness();
  h.appEl.innerHTML = '<div>真界面</div>';
  h.fire('error', { message: 'boom', filename: 'a.js', lineno: 12, error: { stack: 'at a.js:12' } });
  assert.equal(h.appended.length, 0, '界面能用时不许用全屏红字盖死它');
  assert.equal(h.logs.length, 1, '必须留下 console.error 证据');
  assert.match(h.logs[0], /boot-guard/);
  assert.match(h.logs[0], /boom/);
});

test('⑤ 未挂载时的运行时错误：立即遮盖（保留原有诊断能力）', () => {
  const h = makeHarness();
  h.fire('error', { message: 'sync boom', filename: 'b.js', lineno: 3, error: { stack: 'at b.js:3' } });
  assert.equal(h.appended.length, 1, '没挂载就报错时必须画出来');
  assert.match(h.appended[0].textContent, /BOOT ERROR/);
  assert.match(h.appended[0].textContent, /sync boom/);
});

test('⑥ 源码不再用 8 秒硬判 + 遮盖必须能撤', () => {
  assert.match(SRC, /GIVE_UP_MS\s*=\s*90000/, '放弃阈值要放宽到 90 秒');
  assert.doesNotMatch(SRC, /\},\s*8000\)\s*;?\s*$/m, '不许再留 8 秒一次性判定');
  assert.match(SRC, /dropMount/, '必须有撤遮盖的路径');
  assert.match(SRC, /innerHTML\.trim\(\)\.length > 0/, '挂载判据要按内容判定');
});
