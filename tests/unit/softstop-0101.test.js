/**
 * 2027-01-01：点「停止这一轮」= 温和停（老板定的口径）。
 *
 * A 机现场：14:38:25/26/27 三次停止都真的杀掉了 PID（9892 / 5656），但同一槽紧接着又开了
 * INS、YT，YT 14:40:45 失败收尾后，队列里下一槽「养号 1228·12:04」立刻接手 —— 界面
 * 「正在跑」从来没消失，看起来就像「点停止不停」。真因是三件事叠在一起：
 *   1. 养号被强制转成硬停（`const hard = force || isWarmup`），当前号也没保住；
 *   2. 队列里排着的槽没有清空机制，跑完一个下一个马上接；
 *   3. 组每整点还在排新槽，清完又会进来。
 *
 * 这里钉住：队列能清未轮到的项（正在跑的不动）；调度器软停分支清队列 + 暂停组；
 * 三个养号脚本每个号开跑前看一次 stop-request.json。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createSerialQueue } from '../../src/serial-queue.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf-8');

/** 可控的「闸门」：让一个任务停在半路，模拟正在跑的那一个。 */
function gate() {
  let release;
  const p = new Promise((r) => { release = r; });
  return { p, release };
}

test('cancelPending：正在跑的那个不受影响，后面排队的一次性清掉', async () => {
  const q = createSerialQueue();
  const g = gate();
  const started = [];
  const seen = [];
  const p1 = q.push(async () => { started.push(1); await g.p; return 'one-done'; });
  const p2 = q.push(async (item) => { seen.push([2, item.cancelled]); return 'two'; });
  const p3 = q.push(async (item) => { seen.push([3, item.cancelled]); return 'three'; });

  assert.equal(q.depth, 3);
  await new Promise((r) => setImmediate(r)); // 让队首真正开跑（microtask）
  assert.equal(q.pending, 2, '排队中 2 个，不含正在跑的');

  assert.equal(q.cancelPending(), 2, '清掉 2 个还没轮到的');
  assert.equal(q.cancelPending(), 0, '再清一次不重复计数');

  g.release();
  assert.deepEqual(await Promise.all([p1, p2, p3]), ['one-done', 'two', 'three']);
  assert.deepEqual(started, [1], '正在跑的那个照常跑完');
  assert.deepEqual(seen, [[2, true], [3, true]], '后面两个轮到时 cancelled=true');
  assert.equal(q.depth, 0);
  assert.equal(q.pending, 0);
});

test('cancelPending 之后新入队的任务不算被清（下次点停止才是下一次的事）', async () => {
  const q = createSerialQueue();
  const g = gate();
  const p1 = q.push(async () => { await g.p; return 1; });
  q.cancelPending();
  const p2 = q.push(async (item) => item.cancelled);
  g.release();
  await p1;
  assert.equal(await p2, false, 'cancelPending 之后才入队的不带 cancelled');
});

test('scheduler 软停分支：不再把养号转成硬停，清队列 + 暂停组', () => {
  const src = read('src/scheduler.js');
  const start = src.indexOf('async function handleStopCurrent(');
  const end = src.indexOf('function listenStdinCommands(');
  const body = src.slice(start, end);

  assert.doesNotMatch(body, /force:\s*true\s*,\s*reason|isWarmup|养号脚本不认停止信号/,
    '养号不许再被直接重定向成硬停');
  assert.match(body, /CURRENT_RUN\.stopRequested = true;/, '软停要记下已请求');
  assert.match(body, /RUN_QUEUE\.cancelPending\(\)/, '软停必须清掉后面排队的');
  assert.match(body, /pauseGroupAfterStop\(groupId\)/, '软停必须暂停组，不然下一个整点又排新槽');
  assert.match(body, /if \(already\) \{\s*\/\/[^\n]*\n\s*return handleStopCurrent\(\{ force: true \}\);/,
    '再点一次才硬停');

  const pauseStart = src.indexOf('function pauseGroupAfterStop(groupId)');
  assert.ok(pauseStart > 0, 'pauseGroupAfterStop 必须存在');
  const pauseBody = src.slice(pauseStart, pauseStart + 1200);
  assert.match(pauseBody, /g\.paused = true/, '暂停 = 组配置 paused=true');
  assert.match(pauseBody, /writeJsonAtomicSync\(GROUPS_FILE/, '走原子写，别写坏配置');
});

test('runJobTracked：排队期间被清掉的那条不执行，只回写 skipped 结论', () => {
  const src = read('src/scheduler.js');
  const start = src.indexOf('return RUN_QUEUE.push((item) => {');
  assert.ok(start > 0);
  const body = src.slice(start, start + 1400);
  assert.match(body, /if \(\(item && item\.cancelled\) \|\| STOP_SIGNALLED\)/,
    '被清掉的、以及停止后 3.5 秒空窗里新触发的，都不跑（复审 S1）');
  assert.match(body, /result: 'skipped'/);
  assert.match(body, /executeJob\(job, guard\.key\)/, '没被清掉才真跑');
  // 正在跑的任务要知道自己属于哪个组，停止时才能暂停它
  assert.match(src, /groupId: \(job\._group && job\._group\.id\) \|\| null/);
});

test('main.js：点一次停止不再因为 mode=warmup 就硬杀', () => {
  const src = read('electron/main.js');
  const start = src.indexOf("handle('schedule:stopCurrent'");
  assert.ok(start > 0);
  const body = src.slice(start, start + 2600);
  assert.match(body, /const hard = force;/, '硬停只由第二下（force）决定');
  assert.doesNotMatch(body, /const hard = [^;\n]*isWarmup/, '不许再强制升级成硬停');
  assert.match(body, /已请求停止：[\s\S]{0,80}当前这个号跑完就停/, '软停提示要说清楚是当前号跑完才停');
});

test('三个养号脚本每个号开跑前都看一次 stop-request.json（只认本轮写的）', () => {
  for (const rel of ['scripts/tk-warmup.mjs', 'scripts/yt-warmup.mjs', 'scripts/ins-warmup.mjs']) {
    const src = read(rel);
    assert.match(src, /const RUN_STARTED_MS = Date\.now\(\);/, `${rel} 要记本轮开始时间`);
    assert.match(src, /function stopRequestedByUser\(\)/, `${rel} 要有停止检查`);
    assert.match(src, /mtimeMs >= RUN_STARTED_MS - 2000/, `${rel} 只认本轮写的信号，旧残留不算`);
    assert.match(src, /stop-request\.json/, `${rel} 读的信号文件要对`);
    assert.match(src, /if \(stopRequestedByUser\(\)\) \{[\s\S]{0,260}?收到停止：当前号已养完[\s\S]{0,120}?break;/,
      `${rel} 账号循环里要 break，不是继续开下一个号`);
  }
});
