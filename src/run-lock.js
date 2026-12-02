/**
 * 跨进程互斥锁（调度器 ↔ 界面手动发布/采集）。
 *
 * 为什么需要（2026-10-29 审查发现）：
 * `publishInFlight` 只保护主进程**内部**的手动发布；调度器是独立进程，两边都可能在
 * 同一时刻开同一个浏览器内核环境 —— 而 `openFoxPage()` 会 `foxStopOthers()` 把对方的
 * 浏览器直接关掉，结果两边都失败，日志上互相甩锅（"Browser is still starting"）。
 *
 * 设计：`data/run.lock` 一个 JSON 文件（pid / kind / startedAt / beatAt）。
 *  - 抢锁：文件不存在、或持有者已死、或心跳超过 staleMs → 可以拿下；
 *  - 等待：`waitForLock()` 轮询，最多等 timeoutMs，超时就返回失败（调用方自己决定
 *    "继续跑还是报错" —— 调度器选择"继续跑并写日志"，宁可能撞也别整晚不干活）；
 *  - 心跳：长任务每 30 秒写一次 beatAt，避免被当成"死锁"抢走。
 *
 * 纯判定逻辑（isStale/canTakeOver）不碰 IO，单测在 tests/unit/run-lock.test.js。
 */
import fs from 'fs-extra';
import path from 'path';
import os from 'node:os';

export const LOCK_REL = path.join('data', 'run.lock');
export const DEFAULT_STALE_MS = 30 * 60 * 1000;   // 30 分钟没心跳视为死锁
export const BEAT_MS = 30 * 1000;

export function lockFile(dataDir) {
  return path.join(dataDir, LOCK_REL);
}

/** 锁内容是否过期（没心跳 / 心跳太旧 / 时间戳不可解析） */
export function isStale(lock, nowMs = Date.now(), staleMs = DEFAULT_STALE_MS) {
  if (!lock || typeof lock !== 'object') return true;
  // beatAt 可能是 ISO 字符串，也可能是**毫秒数字**（老版本/别的调用方）。
  // 只认字符串会让数字被 Date.parse 成 NaN → 判成「过期」→ 两个人同时开浏览器。
  const raw = lock.beatAt || lock.startedAt || '';
  const beat = typeof raw === 'number' ? raw : Date.parse(raw);
  if (!Number.isFinite(beat)) return true;
  return nowMs - beat > staleMs;
}

/** 持有者的进程还在不在（跨平台保守判断：EPERM 视为还活着） */
export function pidAlive(pid, killImpl = process.kill) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try {
    killImpl(n, 0);
    return true;
  } catch (e) {
    return e && e.code === 'EPERM';
  }
}

/**
 * 判断能不能接管这把锁。
 * @returns {{take:boolean, reason:string, holder?:object}}
 */
export function canTakeOver(lock, opts = {}) {
  const { nowMs = Date.now(), staleMs = DEFAULT_STALE_MS, alive = pidAlive, selfPid = process.pid } = opts;
  if (!lock) return { take: true, reason: 'no-lock' };
  if (Number(lock.pid) === Number(selfPid)) return { take: true, reason: 'self' };
  if (isStale(lock, nowMs, staleMs)) return { take: true, reason: 'stale', holder: lock };
  if (!alive(lock.pid)) return { take: true, reason: 'holder-dead', holder: lock };
  return { take: false, reason: 'held', holder: lock };
}

export function readLock(file, fsImpl = fs) {
  try {
    if (!fsImpl.existsSync(file)) return null;
    const raw = fsImpl.readJsonSync(file);
    return raw && typeof raw === 'object' ? raw : null;
  } catch {
    return null;   // 坏文件当没有锁：宁可两人撞一次，也不能永远卡死
  }
}

/** 试着拿锁（非阻塞）。成功返回 {ok:true, lock}，失败返回 {ok:false, holder} */
export function tryAcquire(file, { kind = 'job', pid = process.pid, fsImpl = fs, nowMs = Date.now(), staleMs = DEFAULT_STALE_MS, alive = pidAlive } = {}) {
  const cur = readLock(file, fsImpl);
  const verdict = canTakeOver(cur, { nowMs, staleMs, alive, selfPid: pid });
  if (!verdict.take) return { ok: false, holder: verdict.holder || cur, reason: verdict.reason };
  const lock = {
    pid,
    kind,
    startedAt: new Date(nowMs).toISOString(),
    beatAt: new Date(nowMs).toISOString(),
    host: (() => { try { return os.hostname(); } catch { return ''; } })(),
  };
  try {
    fsImpl.ensureDirSync(path.dirname(file));
    /**
     * 🔴 抢占必须是**一个原子动作**（2026-11-29 修）。
     *
     * 原来只有 tmp + rename：rename 本身是原子的，但"读过没锁 → 写"这两步之间不原子。
     * 两个进程（调度器 + 用户点的界面按钮 / 两个闹钟同时到点）会同时读到"没锁"、都判定可以接管、
     * 然后各自 rename —— **两个都成功**，两边都认为自己是持锁人，于是同时去开同一个浏览器内核
     * 环境（`foxStopOthers()` 会互相把对方的浏览器关掉）。这就是 2026-11-18 17:37/18:21
     * 两轮打架那类事故的成因。
     *
     * 现在用 `openSync(file, 'wx')` 抢"文件存在权"：`wx` = 只有文件不存在时才创建成功，
     * 是文件系统级别的原子操作，N 个进程同时来只有一个能返回 fd，其余全拿 EEXIST。
     * 抢到之后再往里写 JSON —— 内容是后写的，所以不追求"内容也原子"：
     * 万一崩在写中间，`readLock()` 解析失败会返回 null，下一轮按"没锁"处理并重新抢，
     * 代价只是多跑一次，比两个进程同时跑安全得多。
     */
    // 判定可以接管时，锁文件还在原地 —— 必须先删掉，否则下面的 `wx` 必然 EEXIST。
    // ⚠️ 两种"要删"的情况必须分开，否则会把别人**正在写**的锁删掉：
    //   ① `cur` 有内容 = 真锁（stale / 持锁进程已死）→ 删；
    //   ② `cur` 为 null 但文件在 = 内容读不出来。这可能有两种原因：
    //      · 别人刚 `openSync('wx')` 成功、还没 `writeFileSync`（文件已存在但内容空）——
    //        这时**绝对不能删**，删了等于把刚抢到的锁让出去，结果两个人都拿到锁；
    //      · 遗留的坏锁文件（上一次崩在写一半）。
    // 用 mtime 区分：刚改过（<2 秒）= 正在写，让开；老文件 = 真坏了，清掉重抢。
    // 这个窗口是实测出来的：8 个进程同时抢，改之前 5 个都"赢"了（out/verify-run-lock-race.mjs）。
    const fileExists = typeof fsImpl.existsSync === 'function' ? fsImpl.existsSync(file) : !!cur;
    if (fileExists && !cur) {
      let ageMs = Infinity;
      try {
        if (typeof fsImpl.statSync === 'function') ageMs = Date.now() - fsImpl.statSync(file).mtimeMs;
      } catch { ageMs = Infinity; }
      if (ageMs < 2000) {
        return { ok: false, holder: null, reason: 'raced: 锁文件刚被创建，另一个进程正在写，稍后重试' };
      }
    }
    if (cur || fileExists) {
      try { fsImpl.unlinkSync(file); } catch { /* 别人抢先删了也一样，继续去抢 */ }
    }
    // 有的调用方传的是精简 fs（单测里的内存实现只有最小集合）：没有 openSync 就退回
    // tmp + rename —— 不追求跨进程原子，但**不能抛**，否则调用方拿到 write-failed 后
    // 会一直重试（`waitForLock` 就是这么死循环的）。真实运行永远走下面的原子路径。
    if (typeof fsImpl.openSync !== 'function') {
      const tmp = `${file}.${pid}.tmp`;
      fsImpl.writeFileSync(tmp, JSON.stringify(lock, null, 2));
      fsImpl.renameSync(tmp, file);
      return { ok: true, lock };
    }
    let fd = null;
    try {
      fd = fsImpl.openSync(file, 'wx');
    } catch (e) {
      if (e && e.code === 'EEXIST') {
        // 上一秒别人刚抢到（或者我们判定可接管的那把锁又被别人换了）
        const now = readLock(file, fsImpl);
        return { ok: false, holder: now || cur, reason: 'raced: 另一个进程先抢到了锁' };
      }
      throw e;
    }
    try {
      fsImpl.writeFileSync(fd, JSON.stringify(lock, null, 2));
    } finally {
      try { fsImpl.closeSync(fd); } catch { /* 关不掉不影响锁已建立 */ }
    }
  } catch (e) {
    return { ok: false, holder: cur, reason: `write-failed: ${e.message}` };
  }
  return { ok: true, lock };
}

/**
 * 心跳（续约）。返回 true = 已续上。
 *
 * 2026-12-01 实测故障：`data/run.lock` 变成 **146 字节全 0x00**（应用被强杀时 NTFS 留下的空洞），
 * `readLock()` 解析失败返回 null，于是 beat 每次都静默 `return false` —— 调度器进程（pid 8716）
 * 明明活着，beatAt 却停在 5 小时前，锁形同死锁，日志里一个字都没有。
 *
 * 现在：文件还在、但**内容不可解析**时，持锁进程用自己知道的 pid/kind 把锁重建回来。
 * 这不会去抢别人的有效锁 —— 别人的有效锁 `readLock()` 能正常解析，走下面常规分支。
 */
export function beat(file, { pid = process.pid, kind = 'job', fsImpl = fs, nowMs = Date.now() } = {}) {
  const cur = readLock(file, fsImpl);
  if (!cur) {
    let exists = false;
    try { exists = fsImpl.existsSync(file); } catch { exists = false; }
    if (!exists) return false;   // 锁已被正常释放，不复活
    try {
      const now = new Date(nowMs).toISOString();
      const lock = {
        pid: Number(pid),
        kind: String(kind || 'job'),
        startedAt: now,
        beatAt: now,
        host: (() => { try { return os.hostname(); } catch { return ''; } })(),
        repaired: 'unreadable-lock',   // 让日志/排查能看出这是自愈重建的
      };
      const tmp = `${file}.${pid}.repair.tmp`;
      fsImpl.writeFileSync(tmp, JSON.stringify(lock, null, 2));
      fsImpl.renameSync(tmp, file);
      return true;
    } catch {
      return false;
    }
  }
  if (Number(cur.pid) !== Number(pid)) return false;
  try {
    /**
     * 心跳也必须**原子写**（2026-11-29 修）：原来直接 `writeJsonSync(file, …)` 覆盖原文件，
     * 写一半崩掉 = 锁文件变成半截 JSON → `readLock()` 解析失败返回 null → 别的进程判定
     * "没锁"直接抢走 → 同一时刻两个进程跑同一批账号。心跳 30 秒一次，撞上概率不高但代价很大。
     * 改成 tmp + rename（rename 覆盖已存在文件是原子的，读者要么看到旧内容要么看到新内容）。
     */
    const tmp = `${file}.${pid}.beat.tmp`;
    fsImpl.writeFileSync(tmp, JSON.stringify({ ...cur, beatAt: new Date(nowMs).toISOString() }, null, 2));
    fsImpl.renameSync(tmp, file);
    return true;
  } catch {
    return false;
  }
}

export function release(file, { pid = process.pid, fsImpl = fs } = {}) {
  const cur = readLock(file, fsImpl);
  if (cur && Number(cur.pid) !== Number(pid)) return false;   // 别人的锁不删
  try {
    if (fsImpl.existsSync(file)) fsImpl.unlinkSync(file);
    return true;
  } catch {
    return false;
  }
}

export function describeHolder(holder) {
  if (!holder) return '未知';
  const kindMap = { job: '定时任务', publish: '手动发布', collect: '手动采集', warmup: '养号' };
  const kind = kindMap[holder.kind] || holder.kind || '任务';
  return `${kind}（PID ${holder.pid}，始于 ${holder.startedAt || '?'}）`;
}

/**
 * 轮询等锁。拿到返回 {ok:true, lock}；超时返回 {ok:false, holder}。
 * @param {(msg:string)=>void} [onWait] 每次等待时可写一行日志（只在第一次和新持有者变化时调用）
 */
export async function waitForLock(file, {
  kind = 'job',
  pid = process.pid,
  timeoutMs = 15 * 60 * 1000,
  pollMs = 3000,
  fsImpl = fs,
  nowMs = () => Date.now(),
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  staleMs = DEFAULT_STALE_MS,
  alive = pidAlive,
  onWait,
} = {}) {
  const deadline = nowMs() + timeoutMs;
  let waitedFor = '';
  for (;;) {
    const r = tryAcquire(file, { kind, pid, fsImpl, nowMs: nowMs(), staleMs, alive });
    if (r.ok) return r;
    const who = describeHolder(r.holder);
    if (typeof onWait === 'function' && who !== waitedFor) {
      waitedFor = who;
      onWait(`⏳ ${who} 正在运行，本轮排队等它结束（最多等 ${Math.round(timeoutMs / 60000)} 分钟）`);
    }
    if (nowMs() >= deadline) return { ok: false, holder: r.holder };
    await sleep(pollMs);
  }
}
