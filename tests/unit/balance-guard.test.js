/**
 * 首页「批量生成」的欠费熔断（2026-12-21 真机事故的回归测试）。
 *
 * 事故：`output\2026-12-21` 下 `am_0408..am_0414-6` 共 45 个会话全 FAILED，
 * `reason` 统一是 `402 Insufficient Balance`。它们由首页「批量生成」逐条起子进程产生，
 * 而 `src/scheduler.js:1300` 的熔断只作用于调度进程内的账号队列 —— 跨不过进程边界，
 * 于是 45 条各吃一个 402，6 分 42 秒刷 45 个红叉。
 *
 * 这些用例锁的是「什么该熔断、什么绝不能熔断」，不是锁实现细节。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { isBalanceFail, balanceStopHint } from '../../src/renderer/lib/balance-guard.js';

// 真机原样抄回来的两条 reason（一条老格式、一条新话术），别改字面量
const REAL_OLD = '402 Insufficient Balance (request_id: 271b50c6-f6e9-4682-b472-82ff09347721)';
const REAL_NEW = '模型接口余额不足（HTTP 402 Insufficient Balance）—— 给 DeepSeek 账户充值后重跑，本轮不重试';

test('真机那条 reason 必须熔断（老格式）', () => {
  assert.equal(isBalanceFail({ ok: false, reason: REAL_OLD }), true);
});

test('真机那条 reason 必须熔断（新话术）', () => {
  assert.equal(isBalanceFail({ ok: false, reason: REAL_NEW }), true);
});

test('ok:true 一律不熔断 —— 成功的运行哪怕是文案里提到 402 也不许误伤', () => {
  assert.equal(isBalanceFail({ ok: true, reason: REAL_OLD }), false);
  assert.equal(isBalanceFail({ ok: true }), false);
});

test('失败但原因跟钱无关：不熔断（否则一次网络抖动就把整批掐掉）', () => {
  assert.equal(isBalanceFail({ ok: false, reason: 'ETIMEDOUT 连不上' }), false);
  assert.equal(isBalanceFail({ ok: false, reason: 'HTTP 500 Internal Server Error' }), false);
});

test('主进程回包字段换了也能认出来（stderr / message / output 兜底）', () => {
  assert.equal(isBalanceFail({ ok: false, stderr: `Error: ${REAL_OLD}` }), true);
  assert.equal(isBalanceFail({ ok: false, message: REAL_NEW }), true);
  assert.equal(isBalanceFail({ ok: false, output: `exit 1 ${REAL_OLD}` }), true);
});

test('空输入不崩：null / undefined / 空对象一律 false', () => {
  assert.equal(isBalanceFail(null), false);
  assert.equal(isBalanceFail(undefined), false);
  assert.equal(isBalanceFail({}), false);
  assert.equal(isBalanceFail({ ok: false }), false);
});

test('真机回包形状：message 只是「进程异常退出 (code: 1)」，402 字样在 output 里 —— 必须熔断', () => {
  // 这条是 electron/main.js:2288 那个 P0 的回归锁（2026-12-21 复审）。
  // 主进程手动链路一律 finish(code) 单参调用，errorMessage 恒空，失败回包原本只有
  // 「进程异常退出 (code: 1)」，而 402 的真实字样全在 stdout/stderr 累积的 output 里。
  // 少了 2288 行的 output 字段，下面的断言就会失败 —— 首页「批量生成」45 连撞就是这么来的。
  assert.equal(
    isBalanceFail({ ok: false, message: '进程异常退出 (code: 1)', output: REAL_OLD }),
    true,
  );
  assert.equal(
    isBalanceFail({ ok: false, message: '进程异常退出 (code: 1)', output: `stdout...\n${REAL_NEW}\nstderr...` }),
    true,
  );
});

test('非字符串字段不参与拼接：对象值不许被 toString 成 [object Object] 后靠运气判定', () => {
  // 保留这条是因为过滤实现被删时它会失效：不判 typeof，'[object Object]' 同样不命中正则，
  // 于是「对象里藏着 402」也会被判成不欠费，属于静默漏判。锁的是「别悄悄放宽成 String(v)」。
  assert.equal(isBalanceFail({ ok: false, reason: { msg: REAL_OLD } }), false);
  assert.equal(isBalanceFail({ ok: false, output: { text: REAL_OLD } }), false);
});

test('balanceStopHint 报出剩余条数，负数与脏值按 0 处理', () => {
  assert.match(balanceStopHint(7), /剩下 7 条/);
  assert.match(balanceStopHint(0), /剩下 0 条/);
  assert.match(balanceStopHint(-3), /剩下 0 条/);
  assert.match(balanceStopHint('abc'), /剩下 0 条/);
});
