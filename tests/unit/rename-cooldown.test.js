/**
 * 改名冷却守卫的用例。
 *
 * 背景：TikTok 昵称 7 天只能改一次、用户名 30 天一次。
 * 本地档案没记录就放行，冷却期内跳过，避免白保存和触发平台限制。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  NAME_COOLDOWN_DAYS,
  USERNAME_COOLDOWN_DAYS,
  checkCooldown,
  nameAllowed,
  usernameAllowed,
} from '../../src/rename-cooldown.js';

const DAY = 24 * 60 * 60 * 1000;
const at = (iso, offsetDays = 0) => new Date(Date.parse(iso) + offsetDays * DAY);

test('常量：昵称 7 天、用户名 30 天', () => {
  assert.equal(NAME_COOLDOWN_DAYS, 7);
  assert.equal(USERNAME_COOLDOWN_DAYS, 30);
});

test('没有记录 → 允许改', () => {
  for (const v of ['', null, undefined]) {
    const r = checkCooldown(v, new Date(), 7);
    assert.equal(r.allowed, true);
    assert.equal(r.remainDays, 0);
    assert.equal(r.nextAt, '');
  }
  assert.equal(nameAllowed(undefined).allowed, true);
  assert.equal(usernameAllowed('').allowed, true);
});

test('昵称 7 天内不允许，remainDays 向上取整，nextAt 是 ISO', () => {
  const last = '2026-10-01T00:00:00.000Z';
  const r = nameAllowed(last, at(last, 1));
  assert.equal(r.allowed, false);
  assert.equal(r.remainDays, 6);
  assert.equal(r.nextAt, '2026-10-08T00:00:00.000Z');
  assert.equal(new Date(r.nextAt).toISOString(), r.nextAt);
});

test('昵称第 7 天整（边界）通过，第 8 天必然通过', () => {
  const last = '2026-10-01T00:00:00.000Z';
  const edge = nameAllowed(last, at(last, 7));
  assert.equal(edge.allowed, true);
  assert.equal(edge.remainDays, 0);
  const day8 = nameAllowed(last, at(last, 8));
  assert.equal(day8.allowed, true);
});

test('昵称差 1 秒满 7 天：不允许且 remainDays 向上取整为 1', () => {
  const last = '2026-10-01T00:00:00.000Z';
  const r = nameAllowed(last, new Date(Date.parse(last) + 7 * DAY - 1000));
  assert.equal(r.allowed, false);
  assert.equal(r.remainDays, 1);
});

test('用户名 30 天边界：第 29 天不允许、第 30 天允许', () => {
  const last = '2026-10-01T00:00:00.000Z';
  const day29 = usernameAllowed(last, at(last, 29));
  assert.equal(day29.allowed, false);
  assert.equal(day29.remainDays, 1);
  assert.equal(day29.nextAt, '2026-10-31T00:00:00.000Z');
  const day30 = usernameAllowed(last, at(last, 30));
  assert.equal(day30.allowed, true);
});

test('非法日期宽容处理 → 允许', () => {
  for (const v of ['not-a-date', '2026-13-45', {}, [], 'null']) {
    const r = nameAllowed(v, new Date('2026-10-01T00:00:00.000Z'));
    assert.equal(r.allowed, true);
    assert.equal(r.remainDays, 0);
  }
  const badNow = checkCooldown('2026-10-01T00:00:00.000Z', new Date('garbage'), 7);
  assert.equal(badNow.allowed, true);
});

test('checkCooldown 自定义天数生效', () => {
  const last = '2026-10-01T00:00:00.000Z';
  assert.equal(checkCooldown(last, at(last, 2), 3).allowed, false);
  assert.equal(checkCooldown(last, at(last, 3), 3).allowed, true);
});
