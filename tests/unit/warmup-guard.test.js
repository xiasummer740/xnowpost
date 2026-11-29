/**
 * 养号互斥闸门的单测（2026-11-16 19:54 事故：命令行起的 TK01 把正在养号的 INS08 浏览器关了）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { checkScheduledRound } from '../../src/warmup-guard.js';
import { lockFile } from '../../src/run-lock.js';

function tmpData(lock) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'warmup-guard-'));
  if (lock) {
    fs.mkdirSync(path.dirname(lockFile(dir)), { recursive: true });
    fs.writeFileSync(lockFile(dir), JSON.stringify(lock), 'utf-8');
  }
  return dir;
}

const fresh = () => ({ pid: process.pid, kind: 'job', at: new Date().toISOString(), beatAt: Date.now() });

test('没有锁 → 放行', () => {
  const dir = tmpData(null);
  try {
    assert.equal(checkScheduledRound(dir).ok, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('锁被占 + 命令行起 → 拦住，并说明是谁在跑', () => {
  const dir = tmpData(fresh());
  try {
    const r = checkScheduledRound(dir);
    assert.equal(r.ok, false);
    assert.match(r.message, /定时任务正在跑/);
    assert.ok(r.holder);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('调度器自己起的（环境变量）→ 放行（锁本来就是它拿的）', () => {
  const dir = tmpData(fresh());
  try {
    assert.equal(checkScheduledRound(dir, { env: { XNOWPOST_FROM_SCHEDULER: '1' } }).ok, true);
    assert.equal(checkScheduledRound(dir, { fromScheduler: true }).ok, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('锁过期（死锁）→ 放行，不能把人永久挡在门外', () => {
  const dir = tmpData({ pid: 999999, kind: 'job', at: '2020-01-01T00:00:00.000Z', beatAt: Date.now() - 60 * 60 * 1000 });
  try {
    assert.equal(checkScheduledRound(dir).ok, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
