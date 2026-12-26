/**
 * 出口真实时区（2026-12-26）配套单测。
 *
 * 现场：A 机 59 个环境的时区 57 个是 `America/Los_Angeles`、2 个是 `America/New_York`，
 * 但那 2 个（TK07/TK09）的出口早已漂到洛杉矶 —— ipip.la 直接扣 30 分。
 * 这里锁住三件事：
 *   ① 出口 IP → 真实时区的取数不编造（查不到就是 null）
 *   ② `exitGeo` 能压过写死的默认时区，且 `correctByExit` 能纠正过期的旧值
 *   ③ 体检对「同时区不同城」不再沉默
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseExitIp, lookupGeoByIps, resolveExitGeo, clearExitGeoCache, describeExitGeo,
} from '../../src/collector/exit-geo.js';
import { applyEnvDefaults, DEFAULT_TIMEZONE } from '../../src/collector/env-defaults.js';
import { judgeAccountHealth } from '../../src/account-health.js';

const BASE = 'http://127.0.0.1:8000/api/v1';

/** ip-api batch 的行 */
const LA_ROW = {
  status: 'success', country: 'United States', countryCode: 'US',
  regionName: 'California', city: 'Los Angeles', timezone: 'America/Los_Angeles', query: '205.238.35.13',
};
const NY_ROW = {
  status: 'success', country: 'United States', countryCode: 'US',
  regionName: 'New York', city: 'New York', timezone: 'America/New_York', query: '72.245.201.11',
};

/** 只够 applyEnvDefaults 用的 axios 替身：get 返回给定 profile，patch 记下来并改回去 */
function makeAxios(profile) {
  const patches = [];
  return {
    patches,
    async get() { return { status: 200, data: { profiles: [profile] } }; },
    async patch(_url, body) { patches.push(body); Object.assign(profile, body); return { status: 200, data: {} }; },
  };
}

/** 只够 lookupGeoByIps / resolveExitGeo 用的 axios 替身 */
function makeGeoAxios({ rows = [], ipPayload = null, postsThrow = false, ipStatus = 200 } = {}) {
  const calls = { post: 0, get: 0 };
  return {
    calls,
    async post(_url, body) {
      calls.post += 1;
      if (postsThrow) throw new Error('ETIMEDOUT');
      // 只回答问到的 IP，问不到的当作失败行
      const asked = (Array.isArray(body) ? body : []).map((b) => String(b?.query || b));
      return { status: 200, data: rows.filter((r) => asked.includes(String(r.query))) };
    },
    async get() {
      calls.get += 1;
      return { status: ipStatus, data: ipPayload || {} };
    },
  };
}

test('parseExitIp：优先 exit_ip，退回 sources[].ip，都没有给空串', () => {
  assert.equal(parseExitIp({ exit_ip: '1.1.1.1', sources: [{ ip: '9.9.9.9' }] }), '1.1.1.1');
  assert.equal(parseExitIp({ sources: [{ ip: '' }, { ip: '2.2.2.2' }] }), '2.2.2.2');
  assert.equal(parseExitIp({}), '');
  assert.equal(parseExitIp(null), '');
});

test('lookupGeoByIps：一次 batch 拿到真实时区，城市/州/国家码都带回来', async () => {
  clearExitGeoCache();
  const ax = makeGeoAxios({ rows: [LA_ROW] });
  const map = await lookupGeoByIps(['205.238.35.13'], { axios: ax });
  const g = map.get('205.238.35.13');
  assert.equal(g.timezone, 'America/Los_Angeles');
  assert.equal(g.city, 'Los Angeles');
  assert.equal(g.region, 'California');
  assert.equal(g.countryCode, 'US');
  assert.equal(ax.calls.post, 1);
});

test('lookupGeoByIps：缓存命中后不再发请求', async () => {
  clearExitGeoCache();
  const ax = makeGeoAxios({ rows: [LA_ROW] });
  await lookupGeoByIps(['205.238.35.13'], { axios: ax });
  const again = await lookupGeoByIps(['205.238.35.13'], { axios: ax });
  assert.equal(ax.calls.post, 1, '30 分钟内同一个 IP 不该再问一次');
  assert.equal(again.get('205.238.35.13').timezone, 'America/Los_Angeles');
});

test('lookupGeoByIps：失败行 / 没有 timezone 的行一律丢弃，不编', async () => {
  clearExitGeoCache();
  const ax = makeGeoAxios({
    rows: [
      { status: 'fail', message: 'private range', query: '10.0.0.1' },
      { status: 'success', country: 'United States', countryCode: 'US', city: 'X', query: '8.8.8.8' },
    ],
  });
  const map = await lookupGeoByIps(['10.0.0.1', '8.8.8.8'], { axios: ax });
  assert.equal(map.size, 0);
});

test('lookupGeoByIps：网络挂了返回空 Map，不抛', async () => {
  clearExitGeoCache();
  const ax = makeGeoAxios({ postsThrow: true });
  const map = await lookupGeoByIps(['1.2.3.4'], { axios: ax });
  assert.equal(map.size, 0);
});

test('resolveExitGeo：传入 ipCheckData 时不再调 ip-check，直接给出口时区', async () => {
  clearExitGeoCache();
  const ax = makeGeoAxios({ rows: [NY_ROW] });
  const r = await resolveExitGeo('TK25', {
    axios: ax,
    base: BASE,
    ipCheckData: { exit_ip: '72.245.201.11', country: 'US' },
  });
  assert.equal(ax.calls.get, 0);
  assert.equal(r.timezone, 'America/New_York');
  assert.equal(r.ip, '72.245.201.11');
});

test('resolveExitGeo：ip-check 报错 → null；ip-check 没给出口 IP → null', async () => {
  clearExitGeoCache();
  const ax1 = makeGeoAxios({ rows: [LA_ROW], ipStatus: 500 });
  assert.equal(await resolveExitGeo('TK01', { axios: ax1, base: BASE }), null);
  const ax2 = makeGeoAxios({ rows: [LA_ROW], ipPayload: { country: 'US', sources: [] } });
  assert.equal(await resolveExitGeo('TK01', { axios: ax2, base: BASE }), null);
});

test('resolveExitGeo：出口 IP 查不到时区 → null（绝不拿猜的值改指纹）', async () => {
  clearExitGeoCache();
  const ax = makeGeoAxios({ rows: [] });
  const r = await resolveExitGeo('TK01', { axios: ax, ipCheckData: { exit_ip: '9.9.9.9' } });
  assert.equal(r, null);
});

test('applyEnvDefaults：出口时区压过写死的默认值（洛杉矶出口不再被写成别的）', async () => {
  const profile = { name: 'TK07', locale: 'en-US', timezone: '' };
  const ax = makeAxios(profile);
  const exitGeo = { timezone: 'America/Los_Angeles', countryCode: 'US', city: 'Los Angeles' };
  const r = await applyEnvDefaults('TK07', { base: BASE, axios: ax, locale: 'en-US', exitGeo, correctByExit: true });
  assert.equal(r.timezone, 'America/Los_Angeles');
  assert.ok(ax.patches.some((p) => p.timezone === 'America/Los_Angeles'));
  assert.notEqual(DEFAULT_TIMEZONE, undefined);
});

test('applyEnvDefaults：只有 exitGeo、没有 timezone 传参时，DEFAULT 不再抢戏', async () => {
  const profile = { name: 'TK25', locale: 'en-US', timezone: '' };
  const ax = makeAxios(profile);
  const exitGeo = { timezone: 'America/New_York', countryCode: 'US', city: 'Washington' };
  const r = await applyEnvDefaults('TK25', { base: BASE, axios: ax, locale: 'en-US', exitGeo, correctByExit: true });
  assert.equal(r.timezone, 'America/New_York');
});

test('applyEnvDefaults：onlyIfEmpty 且没开 correctByExit → 旧值留得住（2026-12-17 C5 口径）', async () => {
  const profile = { name: 'TK09', locale: 'en-US', timezone: 'America/New_York' };
  const ax = makeAxios(profile);
  const exitGeo = { timezone: 'America/Los_Angeles', countryCode: 'US', city: 'Los Angeles' };
  const r = await applyEnvDefaults('TK09', { base: BASE, axios: ax, locale: 'en-US', exitGeo, onlyIfEmpty: true });
  assert.equal(r.timezone, 'America/New_York');
  assert.equal(ax.patches.length, 0, '没授权纠正就不许动');
});

test('applyEnvDefaults：correctByExit 打开 → 出口与现状不符就纠正，并记下旧值', async () => {
  const profile = { name: 'TK09', locale: 'en-US', timezone: 'America/New_York' };
  const ax = makeAxios(profile);
  const exitGeo = { timezone: 'America/Los_Angeles', countryCode: 'US', city: 'Los Angeles' };
  const r = await applyEnvDefaults('TK09', {
    base: BASE, axios: ax, locale: null, exitGeo, correctByExit: true,
  });
  assert.equal(r.timezone, 'America/Los_Angeles');
  assert.ok(r.changed.some((s) => s.includes('America/New_York') && s.includes('America/Los_Angeles')));
  assert.equal(ax.patches.length, 1, '只改时区一项');
  assert.equal(ax.patches[0].timezone, 'America/Los_Angeles');
});

test('applyEnvDefaults：locale 传 null → 完全不碰语言（启动前只校准时区）', async () => {
  const profile = { name: 'TK01', locale: 'en-US', timezone: 'America/Los_Angeles' };
  const ax = makeAxios(profile);
  const exitGeo = { timezone: 'America/Los_Angeles', countryCode: 'US', city: 'Los Angeles' };
  const r = await applyEnvDefaults('TK01', { base: BASE, axios: ax, locale: null, exitGeo, correctByExit: true });
  assert.equal(r.locale, '');
  assert.equal(profile.locale, 'en-US');
  assert.ok(!ax.patches.some((p) => 'locale' in p));
});

test('applyEnvDefaults：出口探不到（exitGeo=null）→ 仍按老规矩走默认值，不炸', async () => {
  const profile = { name: 'TK02', locale: 'en-US', timezone: '' };
  const ax = makeAxios(profile);
  const r = await applyEnvDefaults('TK02', { base: BASE, axios: ax, locale: 'en-US', exitGeo: null });
  assert.equal(r.timezone, DEFAULT_TIMEZONE);
});

test('体检：时区纽约但出口在洛杉矶 → 报 HIGH（老的大洲判据看不见这种）', () => {
  const h = judgeAccountHealth({
    env: 'TK07', platform: 'tiktok', ipCountry: 'US', locale: 'en-US',
    timezone: 'America/New_York', exitTimezone: 'America/Los_Angeles',
  });
  assert.ok(h.issues.some((i) => i.text.includes('出口实际时区')), '必须点出出口实际时区');
  assert.ok(h.issues.some((i) => i.level === 'high'));
});

test('体检：时区与出口时区一致 → 不报时区问题', () => {
  const h = judgeAccountHealth({
    env: 'TK01', platform: 'tiktok', ipCountry: 'US', locale: 'en-US',
    timezone: 'America/Los_Angeles', exitTimezone: 'America/Los_Angeles',
  });
  assert.ok(!h.issues.some((i) => i.text.includes('出口实际时区')));
});

test('体检：没有出口时区时退回大洲判据（东京时区配美国出口仍会报）', () => {
  const h = judgeAccountHealth({
    env: 'TK03', platform: 'tiktok', ipCountry: 'US', locale: 'en-US',
    timezone: 'Asia/Tokyo', exitTimezone: '',
  });
  assert.ok(h.issues.some((i) => i.text.includes('不是一个地方')));
});

test('describeExitGeo：界面用的一句话', () => {
  assert.equal(
    describeExitGeo({ city: 'Los Angeles', region: 'California', countryCode: 'US', timezone: 'America/Los_Angeles' }),
    'Los Angeles, California / US / America/Los_Angeles',
  );
  assert.equal(describeExitGeo(null), '');
});
