/**
 * C 组 6 条「写死 / 假默认」修复的守门测试（2026-12-17）。
 * 这 6 条全在页面模板与主进程的默认值里，没有可 import 的纯函数，
 * 所以走源码静态断言（同 warmup-defaults.test.js 的做法）：
 * 断言「旧写法不在 + 新写法在」，任何一条被改回去都会红。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { applyEnvDefaults } from '../../src/collector/env-defaults.js';

const ROOT = path.resolve(import.meta.dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const configVue = read('src/renderer/views/Config.vue');
const scheduleVue = read('src/renderer/views/Schedule.vue');
const envsVue = read('src/renderer/views/BrowserEnvs.vue');
const accountsVue = read('src/renderer/views/Accounts.vue');
const mainJs = read('electron/main.js');
const storeJs = read('src/renderer/stores/app.js');
const dailyReportVue = read('src/renderer/views/DailyReport.vue');

test('C1 频道 ID：界面不再预填 @your_channel，保存时占位符不落盘', () => {
  assert.equal(configVue.includes("tgChannelId: '@your_channel'"), false, '表单初值不能预填假频道');
  assert.match(configVue, /tgChannelId: '',/, 'tgChannelId 初值应为空');
  assert.match(configVue, /payload\.tgChannelId = ''/, '保存时要拦下 @your_channel 占位符');
  assert.equal(mainJs.includes("tgChannelId: '@your_channel'"), false, 'DEFAULT_CONFIG 不能再用假默认');
});

test('C1 config:get 把历史写进 user.json 的 @your_channel 读成空', () => {
  assert.match(mainJs, /=== '@your_channel'\) out\.tgChannelId = ''/, 'config:get 要归一历史脏值');
});

test('C1 读取入口就归一：调度器 / 子进程 env 也不许拿到假频道', () => {
  assert.match(mainJs, /if \(String\(merged\.tgChannelId \|\| ''\)\.trim\(\) === '@your_channel'\) merged\.tgChannelId = ''/, 'loadConfig 要归一');
  assert.match(mainJs, /s !== '@your_channel'/, 'pick 只跳字面量，别把真 @频道 一起丢掉');
  assert.equal(/!s\.startsWith\('@'\)/.test(mainJs), false, '不能用 startsWith(@) 判断占位符');
  assert.equal(storeJs.includes("tgChannelId: '@your_channel'"), false, 'renderer store 也不能留假默认');
});

test('C2 品牌默认值下发：marketDefaults 之外单独回 brandDefaults', () => {
  assert.match(mainJs, /out\.brandDefaults = \{ brand: DEFAULT_BRAND, fallbackTitle: DEFAULT_FALLBACK_TITLE \}/);
  assert.match(configVue, /const brandDefaults = ref\(\{\}\)/);
  assert.match(configVue, /brandDefaults\.brand \|\| '本店'/, '品牌名输入框要显示留空时的出厂值');
  assert.match(configVue, /brandDefaults\.fallbackTitle \|\| /, '兜底标题输入框要显示留空时的出厂值');
  // brandDefaults 是下发字段，不能混进 form 被当成用户配置写回去
  assert.match(configVue, /k !== 'brandDefaults'/, 'loadConfig 时要排除 brandDefaults');
});

test('C3 跑法下拉：补上 daily / interval，interval 能填每隔几小时、一天最多几趟', () => {
  assert.match(scheduleVue, /<option value="daily">/);
  assert.match(scheduleVue, /<option value="interval">/);
  assert.match(scheduleVue, /v-model\.number="g\.strategy\.everyHours"/);
  assert.match(scheduleVue, /v-model\.number="g\.strategy\.dailyRoundsMax"/);
});

test('C4 普通闹钟能改名字：切模式只覆盖默认名，不冲掉用户起的名字', () => {
  assert.match(scheduleVue, /v-model="job\.label"/, '闹钟行要有名字输入框');
  assert.match(scheduleVue, /Object\.values\(modeLabelMap\)\.includes\(job\.label\)/, 'setMode 只应覆盖默认名');
});

test('C5 时区 / 语言可输入：不能再是 8 项写死的下拉', () => {
  assert.equal(envsVue.includes('<select v-model="form.timezone"'), false, '时区不能是固定下拉');
  assert.equal(envsVue.includes('<select v-model="form.locale"'), false, '语言不能是固定下拉');
  assert.match(envsVue, /v-model="form\.timezone"[\s\S]{0,200}list="tz-presets"/);
  assert.match(envsVue, /v-model="form\.locale"[\s\S]{0,200}list="locale-presets"/);
});

test('C5 用户手填的时区 / 语言不会被后台改回去', () => {
  /**
   * 2026-12-26 改：建环境时的时区来源从「用户填 → 国家级 geo」变成
   * 「用户填 → 出口实测城市级时区 → 国家级兜底」，所以断言跟着改。
   * 语义没变的一条是**顺序**：用户填的永远排第一。
   */
  assert.match(mainJs, /timezone: timezone \|\| exitTz \|\| fallbackTz/, '用户填的必须排在出口时区前面');
  assert.match(mainJs, /const wantLocale = locale \|\| \(loadConfig\(\)\.geoMatchLocale/, '语言同理：填了就用他填的');
  assert.match(mainJs, /const fallbackTz = String\(geo\?\.timezone \|\| ''\)\.trim\(\)/, '国家级时区只做兜底');
  // 启动：探不到出口时退回「只补空值」
  assert.match(mainJs, /\{ onlyIfEmpty: true \}/);
  // 出口校准：用户填了就不许被出口覆盖；没填才纠正
  assert.match(mainJs, /correctByExit: !timezone/);
  assert.match(mainJs, /correctByExit: true/);
});

test('C5 applyEnvDefaults 的 onlyIfEmpty 真不覆盖已有值', async () => {
  const patches = [];
  const axios = {
    get: async () => ({ data: { profiles: [{ name: 'TK01', locale: 'de-DE', timezone: 'Europe/Madrid' }] } }),
    patch: async (url, body) => { patches.push({ url, body }); return { status: 200 }; },
  };
  const r = await applyEnvDefaults('TK01', { base: 'http://x/api/v1', axios, onlyIfEmpty: true });
  assert.equal(patches.length, 0, '已经有值的环境不许再 PATCH');
  assert.equal(r.locale, 'de-DE');
  assert.equal(r.timezone, 'Europe/Madrid');

  // 不给 onlyIfEmpty 时保持老行为：不同就改成目标值
  const r2 = await applyEnvDefaults('TK01', { base: 'http://x/api/v1', axios, timezone: 'Asia/Tokyo', locale: 'ja-JP' });
  assert.equal(patches.length, 2, '老行为：locale / timezone 各 PATCH 一次');
  assert.equal(r2.timezone, 'Asia/Tokyo');
  assert.equal(r2.locale, 'ja-JP');
});

test('C6 账号资料弹窗：业务信息不再每次开都重置为空', () => {
  assert.match(accountsVue, /let genBizCache = \{ business: '', contact: '', site: '' \}/);
  assert.match(accountsVue, /\.\.\.genBizCache,/, 'openGen 要接着上次填的值');
  assert.match(accountsVue, /function rememberGenBiz\(f\)/, '记忆逻辑要抽成函数');
  // 「写入账号」是主出口，也必须记（只修「取消」等于没修，复审 P1-1）
  const applyBody = accountsVue.slice(accountsVue.indexOf('async function genApply'));
  assert.match(applyBody.slice(0, 4000), /rememberGenBiz\(genForm\.value\)/, 'genApply 也要记住业务信息');
});

test('派生字段不许被界面整份回传写进 user.json', () => {
  assert.match(dailyReportVue, /'brandDefaults', 'strategyDefaults'\]\.includes\(k\)/, '日报页保存时要过滤派生键');
});
