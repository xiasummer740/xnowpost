/**
 * 出口地区 → 时区/语言（2026-12-01 全流程审查 P0-8 的配套单测）
 *
 * 结论先行：只要环境出口在哪个国家，浏览器时区就必须是那个国家的，
 * 否则平台侧一条「IP 在东京、时区在洛杉矶」就能判伪装。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { geoForCountry, timezoneRegion, checkTimezoneMatchesCountry, countryFromTimezone, COUNTRY_GEO } from '../../src/collector/geo-defaults.js';

test('geoForCountry：常见出口国家都能给出时区 + 语言', () => {
  assert.deepEqual(geoForCountry('JP'), { country: 'JP', timezone: 'Asia/Tokyo', locale: 'ja-JP' });
  assert.equal(geoForCountry('de').timezone, 'Europe/Berlin');
  assert.equal(geoForCountry('BR').timezone, 'America/Sao_Paulo');
  assert.equal(geoForCountry('US').timezone, 'America/New_York');
});

test('geoForCountry：认不出来就返回 null，绝不瞎猜', () => {
  for (const bad of ['', '..', null, undefined, 'ZZZ', 'X', '12']) {
    assert.equal(geoForCountry(bad), null, `不该给 ${JSON.stringify(bad)} 编一个时区`);
  }
});

test('COUNTRY_GEO：每条都是「地区 + 语言」成对出现，且时区带大洲前缀', () => {
  for (const [code, geo] of Object.entries(COUNTRY_GEO)) {
    assert.match(code, /^[A-Z]{2}$/);
    assert.ok(geo.timezone.includes('/'), `${code} 的时区要带大洲前缀`);
    assert.match(geo.locale, /^[a-z]{2}-[A-Z]{2}$/, `${code} 的语言格式要是 xx-XX`);
  }
});

test('timezoneRegion：大洲判定', () => {
  assert.equal(timezoneRegion('America/Los_Angeles'), 'americas');
  assert.equal(timezoneRegion('Europe/Berlin'), 'europe');
  assert.equal(timezoneRegion('Asia/Tokyo'), 'asia');
  assert.equal(timezoneRegion('Australia/Sydney'), 'oceania');
  assert.equal(timezoneRegion(''), '');
});

test('checkTimezoneMatchesCountry：出口日本 + 洛杉矶时区 = 明显矛盾（这正是现在的默认值）', () => {
  const r = checkTimezoneMatchesCountry('JP', 'America/Los_Angeles');
  assert.equal(r.mismatch, true);
  assert.equal(r.tzRegion, 'americas');
  assert.equal(r.countryRegion, 'asia');
});

test('checkTimezoneMatchesCountry：出口美国 + 洛杉矶时区 = 不矛盾', () => {
  assert.equal(checkTimezoneMatchesCountry('US', 'America/Los_Angeles').mismatch, false);
});

test('checkTimezoneMatchesCountry：国家或时区有一边认不出时不下结论（不能误报）', () => {
  assert.equal(checkTimezoneMatchesCountry('', 'Asia/Tokyo').mismatch, false);
  assert.equal(checkTimezoneMatchesCountry('JP', '').mismatch, false);
  assert.equal(checkTimezoneMatchesCountry('ZZ', 'Asia/Tokyo').mismatch, false);
});

test('countryFromTimezone：能从时区反推常见出口国家', () => {
  assert.equal(countryFromTimezone('Asia/Tokyo'), 'JP');
  assert.equal(countryFromTimezone('America/Los_Angeles'), 'US');
  assert.equal(countryFromTimezone('Antarctica/Troll'), '');
});

test('改完后「按出口国家设时区」不会退回到默认的洛杉矶时区', () => {
  const DEFAULT_TZ = 'America/Los_Angeles';
  const same = Object.entries(COUNTRY_GEO).filter(([, g]) => g.timezone === DEFAULT_TZ).map(([c]) => c);
  // 默认值是美国西岸；表里 US 用的是纽约（东岸，覆盖更多号）。
  // 只要没有任何国家复用这个默认值，就说明「统一洛杉矶」这条老路彻底断了。
  assert.deepEqual(same, [], '不该有任何国家继续用默认的洛杉矶时区');
});
