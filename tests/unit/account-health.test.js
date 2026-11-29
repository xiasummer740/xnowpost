/**
 * 账号健康自检的判据（2026-11-14）
 *
 * 起因：用户报「账号刚登录就好好的，很快就卡、然后要手机号验证」。
 * 排查出的三类信号（见 src/account-health.js 顶部注释）：
 *   ① 出口 IP（机房 + 多号共用）② 指纹与 IP 矛盾 ③ 行为节奏
 *
 * 这组测试守的就是"哪些情况必须报警、哪些不该误报"。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { judgeAccountHealth, summarizeHealth, healthHeadline } from '../../src/account-health.js';

const base = {
  env: 'INS01', platform: 'instagram', username: 'x', accountState: 'ok',
  ipCountry: 'US', locale: 'en-US', timezone: 'America/Los_Angeles',
  sameIpCount: 1, todayPublish: 0, todayWarmup: 0, accountAgeDays: 10,
};

test('全部对齐 → ok，满分', () => {
  const r = judgeAccountHealth(base);
  assert.equal(r.level, 'ok');
  assert.equal(r.score, 100);
  assert.equal(r.issues.length, 0);
});

test('美国 IP + 中文浏览器语言 → 必须报 high（这是真踩到的坑）', () => {
  const r = judgeAccountHealth({ ...base, locale: 'zh-CN' });
  assert.equal(r.level, 'bad');
  assert.ok(r.issues.some((i) => i.level === 'high' && /语言.*不符/.test(i.text)));
});

test('美国 IP + en-US 但时区在欧洲 → 报 mid（跨洲矛盾）', () => {
  const r = judgeAccountHealth({ ...base, timezone: 'Europe/Berlin' });
  assert.equal(r.level, 'warn');
  assert.ok(r.issues.some((i) => /时区.*不是一个地方/.test(i.text)));
});

test('法国 IP + fr-FR → 正常（不要因为不是 en-US 就报警）', () => {
  const r = judgeAccountHealth({ ...base, ipCountry: 'FR', locale: 'fr-FR', timezone: 'Europe/Paris' });
  assert.equal(r.level, 'ok');
});

test('国别查不到时不该误报语言问题', () => {
  const r = judgeAccountHealth({ ...base, ipCountry: '', locale: 'zh-CN' });
  assert.equal(r.issues.some((i) => /语言.*不符/.test(i.text)), false);
});

test('同 IP 号数：>5 报 high，3~5 报 mid，1~2 不报', () => {
  assert.equal(judgeAccountHealth({ ...base, sameIpCount: 6 }).level, 'bad');
  assert.equal(judgeAccountHealth({ ...base, sameIpCount: 4 }).level, 'warn');
  assert.equal(judgeAccountHealth({ ...base, sameIpCount: 2 }).items, undefined);
  assert.equal(judgeAccountHealth({ ...base, sameIpCount: 2 }).issues.length, 0);
});

test('账号被停用 / 要验证 → high', () => {
  assert.ok(judgeAccountHealth({ ...base, accountState: 'suspended' }).issues.some((i) => /停用/.test(i.text)));
  assert.ok(judgeAccountHealth({ ...base, accountState: 'challenge' }).issues.some((i) => /验证/.test(i.text)));
});

test('一天发超过 2 条 → mid', () => {
  const r = judgeAccountHealth({ ...base, todayPublish: 3 });
  assert.equal(r.level, 'warn');
  assert.ok(r.issues.some((i) => /今天已经发了 3 条/.test(i.text)));
});

test('新号（≤2 天）就发内容 → mid', () => {
  const r = judgeAccountHealth({ ...base, accountAgeDays: 1, todayPublish: 1 });
  assert.ok(r.issues.some((i) => /才 1 天就发/.test(i.text)));
});

test('机房 IP → mid（能查到时才报）', () => {
  assert.ok(judgeAccountHealth({ ...base, ipType: 'datacenter' }).issues.some((i) => /机房 IP/.test(i.text)));
  assert.equal(judgeAccountHealth({ ...base, ipType: 'residential' }).issues.length, 0);
});

test('多个 high 时分数不能低于 0', () => {
  const r = judgeAccountHealth({
    ...base, accountState: 'suspended', locale: 'zh-CN', sameIpCount: 18, todayPublish: 5,
  });
  assert.equal(r.level, 'bad');
  assert.equal(r.score, 0);
});

test('summarizeHealth：整批共用 IP 要单独点名', () => {
  const list = Array.from({ length: 6 }, (_, i) => ({ ...base, env: `INS0${i}`, ipKey: 'vless-vps' }));
  const s = summarizeHealth(list);
  assert.equal(s.stats.total, 6);
  assert.ok(s.batch.some((b) => /6 个号共用出口/.test(b.text)));
  assert.equal(s.rows.length, 6);
});

test('summarizeHealth：正常分散的 IP 不该报整批风险', () => {
  const list = [
    { ...base, env: 'A', ipKey: 'ip1' },
    { ...base, env: 'B', ipKey: 'ip2' },
    { ...base, env: 'C', ipKey: 'ip3' },
  ];
  assert.equal(summarizeHealth(list).batch.length, 0);
});

test('healthHeadline 三态文案', () => {
  assert.match(healthHeadline({ total: 0 }), /还没有账号/);
  assert.match(healthHeadline({ total: 3, ok: 3, warn: 0, bad: 0 }), /全部正常/);
  assert.match(healthHeadline({ total: 3, ok: 1, warn: 1, bad: 1 }), /1 有风险/);
});

/* ═══════════════════════════════════════════════════════════════
 * 2026-11-28 回归：这批号全在美国，主进程一度用 `ip || country || env`
 * 当分组键，而 ip 读错了字段名（exit_ip 读成 ip）恒为空 → 15 个不同 IP
 * 全退成 "US" → 体检每条都报「15 个号共用同一个出口 IP」。
 * 下面四条钉住"不许再犯"。
 * ═══════════════════════════════════════════════════════════════ */

// 真实抓到的 14 个出口 IP（INS01 代理断，测不出来）
const REAL_IPS = [
  '205.238.47.147', '131.103.114.126', '199.239.18.44', '205.238.47.47',
  '128.241.31.200', '205.238.47.127', '192.204.18.214', '198.65.2.3',
  '198.65.60.7', '198.63.246.127', '128.241.31.114', '157.238.145.123',
  '199.234.75.170', '198.63.246.112',
];

test('回归：14 个不同 IP、全是 US → 一条"共用出口"都不许报', () => {
  const list = REAL_IPS.map((ip, i) => ({ ...base, env: `E${i}`, ipCountry: 'US', ipKey: ip }));
  const s = summarizeHealth(list);
  assert.equal(s.batch.filter((b) => /共用出口/.test(b.text)).length, 0,
    '同国家不等于同 IP');
  assert.ok(s.rows.every((r) => r.level === 'ok'), '每个号都该是 ok');
});

test('回归：拿不到出口 IP 时，不许按国家合并', () => {
  // 旧实现 summarizeHealth 里 `a.ipKey || a.ipCountry`：这批全 US → 算成"同一出口"
  const list = Array.from({ length: 8 }, (_, i) => {
    const { ipKey, ...noKey } = { ...base, env: `E${i}`, ipCountry: 'US' };
    return noKey;
  });
  const s = summarizeHealth(list);
  assert.equal(s.batch.filter((b) => /共用出口/.test(b.text)).length, 0,
    '没 IP 就用自己的环境名分组');
});

test('同 /24 网段只汇总一句，且不逐条扣分', () => {
  const list = [
    { ...base, env: 'TK01', ipKey: '205.238.47.147' },
    { ...base, env: 'TK04', ipKey: '205.238.47.47' },
    { ...base, env: 'TK06', ipKey: '205.238.47.127' },
    { ...base, env: 'TK05', ipKey: '128.241.31.200' },
  ];
  const s = summarizeHealth(list);
  const net = s.batch.filter((b) => /\/24 网段/.test(b.text));
  assert.equal(net.length, 1, '只有 205.238.47.x 够 3 个');
  assert.match(net[0].text, /3 个号在同一 \/24 网段（205\.238\.47\.x）/);
  assert.ok(s.rows.every((r) => r.level === 'ok'), '/24 不进单号打分');
});

test('出口 IP 测不出来 → 要报出来，不能静默当正常', () => {
  const r = judgeAccountHealth({ ...base, ipError: 'InvalidIP: Failed to get IP address' });
  assert.ok(r.issues.some((i) => i.level === 'mid' && /出口 IP 测不出来/.test(i.text)));
  assert.equal(r.level, 'warn');
});

test('机房 IP（ip-api 的 hosting=true）→ 报 mid', () => {
  const r = judgeAccountHealth({ ...base, ipType: 'datacenter' });
  assert.ok(r.issues.some((i) => /机房 IP/.test(i.text)));
});
