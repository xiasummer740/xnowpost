import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTasklistCsv, decideSingleInstance, hiddenHolders, shouldEscalate } from '../../src/single-instance.js';

// 2026-12-24 虚拟机 B「双击 XNOWPost 没反应」事故的回放：
// 一个跑在服务会话（session 0 / Services）的不可见实例持着单实例锁，
// 用户在桌面（Console）连点三次，新进程全部「拿不到锁 → 静默退出」。
// launch.log 三条：pid=1296/1604/7200 session=Console；持有者 pid=4244 session=Services。

const TASKLIST = [
  '"XNOWPost.exe","4244","Services","0","109,744 K"',
  '"XNOWPost.exe","5008","Services","0","52,696 K"',
  '"XNOWPost.exe","4920","Services","0","54,020 K"',
  '"XNOWPost.exe","9576","Services","0","91,932 K"',
  '"XNOWPost.exe","7200","Console","1","41,208 K"',
  '"node.exe","5768","Services","0","46,360 K"',
  '"vmtoolsd.exe","3440","Services","0","32,320 K"',
].join('\r\n');

test('parseTasklistCsv：解析出 name/pid/session/sessionId，内存列带逗号不串列', () => {
  const rows = parseTasklistCsv(TASKLIST);
  assert.equal(rows.length, 7);
  assert.deepEqual(rows[0], { name: 'XNOWPost.exe', pid: 4244, session: 'Services', sessionId: 0, mem: '109,744 K' });
  assert.deepEqual(rows[4], { name: 'XNOWPost.exe', pid: 7200, session: 'Console', sessionId: 1, mem: '41,208 K' });
});

test('parseTasklistCsv：无匹配提示行/空/脏输入一律忽略且不抛错', () => {
  assert.deepEqual(parseTasklistCsv('信息: 没有运行的任务匹配指定标准。'), []);
  assert.deepEqual(parseTasklistCsv('INFO: No tasks are running which match the specified criteria.'), []);
  for (const v of ['', null, undefined, 123, ',,,,\r\n"x","abc","Console","1"']) {
    assert.doesNotThrow(() => parseTasklistCsv(v));
    assert.deepEqual(parseTasklistCsv(v), []);
  }
});

test('自检（--selfcheck）永远放行，不受锁和会话影响', () => {
  for (const gotLock of [true, false]) {
    for (const selfSession of ['Console', 'Services', '']) {
      const d = decideSingleInstance({ gotLock, isSelfcheck: true, selfPid: 7200, selfSession, procs: parseTasklistCsv(TASKLIST) });
      assert.equal(d.action, 'run');
    }
  }
});

test('正常启动：Console 会话拿到锁 → 常驻运行', () => {
  const d = decideSingleInstance({ gotLock: true, selfPid: 7200, selfSession: 'Console', procs: [] });
  assert.equal(d.action, 'run');
  assert.deepEqual(d.kill, []);
});

test('服务会话里抢到锁不再常驻：让出锁退出（否则又会挡住桌面双击）', () => {
  const d = decideSingleInstance({ gotLock: true, selfPid: 4244, selfSession: 'Services', procs: [] });
  assert.equal(d.action, 'leave');
  assert.deepEqual(d.kill, []);
  assert.match(d.reason, /服务会话|session 0/);
});

test('事故回放：Console 双击遇 Services 持锁实例 → 接管，只杀不可见会话的 XNOWPost', () => {
  const rows = parseTasklistCsv(TASKLIST);
  const d = decideSingleInstance({ gotLock: false, selfPid: 7200, selfSession: 'Console', procs: rows });
  assert.equal(d.action, 'takeover');
  assert.deepEqual([...d.kill].sort((a, b) => a - b), [4244, 4920, 5008, 9576]);
  assert.match(d.reason, /4244/);
  assert.ok(!d.kill.includes(7200), '不能把自己算进击杀名单');
  assert.ok(!d.kill.includes(5768), 'node.exe 不是 XNOWPost 主进程，交给 taskkill /T 连带清');
});

test('接管后不会死循环：不可见实例清掉后只剩自己 → 不再接管', () => {
  const left = parseTasklistCsv('"XNOWPost.exe","8888","Console","1","40,000 K"');
  const d = decideSingleInstance({ gotLock: false, selfPid: 8888, selfSession: 'Console', procs: left });
  assert.equal(d.action, 'exit');
  assert.deepEqual(d.kill, []);
});

test('真的已有另一个可见实例（Console）在跑 → 照旧退出，绝不杀可见实例', () => {
  const rows = parseTasklistCsv([
    '"XNOWPost.exe","7001","Console","1","88,000 K"',
    '"XNOWPost.exe","7200","Console","1","41,208 K"',
  ].join('\r\n'));
  const d = decideSingleInstance({ gotLock: false, selfPid: 7200, selfSession: 'Console', procs: rows });
  assert.equal(d.action, 'exit');
  assert.deepEqual(d.kill, []);
});

test('自己是服务会话里被拉起的第二个实例 → 直接退出，不去杀任何 Console 实例', () => {
  const rows = parseTasklistCsv([
    '"XNOWPost.exe","7001","Console","1","88,000 K"',
    '"XNOWPost.exe","4244","Services","0","109,744 K"',
    '"XNOWPost.exe","4300","Services","0","40,000 K"',
  ].join('\r\n'));
  const d = decideSingleInstance({ gotLock: false, selfPid: 4300, selfSession: 'Services', procs: rows });
  assert.equal(d.action, 'exit');
  assert.deepEqual(d.kill, []);
});

test('读不到自己会话名（tasklist 失败/环境变量为空）→ 保守退出，不接管', () => {
  const rows = parseTasklistCsv(TASKLIST);
  for (const selfSession of ['', undefined, null]) {
    const d = decideSingleInstance({ gotLock: false, selfPid: 7200, selfSession, procs: rows });
    assert.equal(d.action, 'exit');
    assert.deepEqual(d.kill, []);
  }
});

test('拿到锁但读不到会话名 → 照常运行（不能因为探测失败把正常实例退了）', () => {
  for (const selfSession of ['', undefined, null]) {
    const d = decideSingleInstance({ gotLock: true, selfPid: 7200, selfSession, procs: [] });
    assert.equal(d.action, 'run');
  }
});

test('接管过仍被挡 → giveup 不再重启（防无限重启风暴）', () => {
  const rows = parseTasklistCsv(TASKLIST);
  const d = decideSingleInstance({ gotLock: false, selfPid: 7200, selfSession: 'Console', procs: rows, takeoverTried: true });
  assert.equal(d.action, 'giveup');
  assert.deepEqual([...d.kill].sort((a, b) => a - b), [4244, 4920, 5008, 9576]);
  assert.match(d.reason, /已接管过一次/);
});

test('giveup 只对 Console 生效：服务会话被拉起仍走老路 exit', () => {
  const rows = parseTasklistCsv(TASKLIST);
  const d = decideSingleInstance({ gotLock: false, selfPid: 4300, selfSession: 'Services', procs: rows, takeoverTried: true });
  assert.equal(d.action, 'exit');
  assert.deepEqual(d.kill, []);
});

test('脏参数不炸：procs 为空/含 null/名字大小写混杂都能拿结论', () => {
  const d = decideSingleInstance({
    gotLock: false, selfPid: 7200, selfSession: 'Console',
    procs: [null, {}, { name: 'xnowPOST.EXE', pid: 4244, session: 'Services' }, { name: 'other.exe', pid: 1, session: 'Services' }],
  });
  assert.equal(d.action, 'takeover');
  assert.deepEqual(d.kill, [4244]);
  assert.doesNotThrow(() => decideSingleInstance());
  assert.doesNotThrow(() => decideSingleInstance({ gotLock: false, selfPid: 1, selfSession: 'Console', procs: null }));
});

// hiddenHolders 是「清场之后再点名」用的：还剩谁在服务会话里，就决定要不要提权再杀一次。
// 2026-12-24 实测现场：接管杀掉两个子进程、主进程 pid=10024 没杀掉，靠这个函数才发现没清干净。
test('hiddenHolders：只认服务会话里的 XNOWPost，排除自己/可见实例/别的进程', () => {
  const rows = parseTasklistCsv(TASKLIST);
  assert.deepEqual([...hiddenHolders(rows, 7200)].sort((a, b) => a - b), [4244, 4920, 5008, 9576]);
  assert.deepEqual([...hiddenHolders(rows, 4244)].sort((a, b) => a - b), [4920, 5008, 9576]);   // 自己不算
  assert.deepEqual(hiddenHolders(rows, 0).filter((pid) => pid === 7200), []);                  // Console 里的可见实例不算
  assert.deepEqual(hiddenHolders([{ name: 'node.exe', pid: 5768, session: 'Services' }], 0), []); // 调度器子进程不算
});

test('hiddenHolders：清干净/脏输入一律给空数组（清干净了就别再弹 UAC）', () => {
  assert.deepEqual(hiddenHolders([], 0), []);
  assert.deepEqual(hiddenHolders(null, 0), []);
  assert.deepEqual(hiddenHolders(undefined), []);
  assert.deepEqual(hiddenHolders([null, {}, { name: 'xnowPOST.EXE', pid: 9, session: 'Services' }], 9), []);
});

// 提权清理会弹一个「没人点就一直挂在桌面上」的 UAC 框（2026-12-24 虚拟机 B 实测：30 秒超时后
// 对话框仍留在桌面）。开机自启是登录瞬间、没人守着，所以那条路一律不弹。
test('shouldEscalate：只在「还有残留 + 不是开机自启」时提权', () => {
  assert.equal(shouldEscalate({ left: [10024], autoStart: false }), true);
  assert.equal(shouldEscalate({ left: [10024], autoStart: true }), false);
  assert.equal(shouldEscalate({ left: [], autoStart: false }), false);
  assert.equal(shouldEscalate(), false);
  assert.equal(shouldEscalate({ left: null }), false);
});
