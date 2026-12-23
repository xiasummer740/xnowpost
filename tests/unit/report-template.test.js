import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import {
  DEFAULT_REPORT_TEMPLATE,
  REPORT_METRIC_KEYS,
  normalizeReportTemplate,
  renderDailyReportText,
  readReportTemplate,
  writeReportTemplate,
} from '../../src/report-template.js';

function tmpFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-'));
  return path.join(dir, 'report-template.json');
}

const SAMPLE = {
  accounts: {
    TK01: { tiktok: { stats: { followers: 12000, views: 300 }, yesterday: { followers: 11800 } } },
  },
  meta: { TK01: 'xn' },
  brand: '本店',
  date: '2026-12-17',
  time: '22:10',
  platformNames: { tiktok: 'TikTok' },
};

test('默认渲染：跟改造前写死的那套一模一样', () => {
  const text = renderDailyReportText(SAMPLE);
  const lines = text.split('\n');
  assert.equal(lines[0], '━━━━━━━━━━━━━━━━━━━━━━━━', '第一行是分隔线');
  assert.equal(lines[1], '📊 本店 数据日报 · 2026-12-17 🕐22:10', '标题行沿用老格式');
  assert.ok(text.includes('🎵 TikTok | 粉 1.2万 ↑200 | 播 300'), '平台行：图标 + 简称 + 万缩写 + 涨跌箭头');
  assert.ok(text.trimEnd().endsWith('━━━━━━━━━━━━━━━━━━━━━━━━'), '结尾是分隔线');
});

test('只有一个号时不重复写账号名，多个号才写（跟老逻辑一致）', () => {
  assert.ok(!renderDailyReportText(SAMPLE).includes('👤'), '单号不写账号行');
  const two = { ...SAMPLE, accounts: { ...SAMPLE.accounts, TK02: { tiktok: { stats: { views: 1 }, yesterday: {} } } } };
  assert.ok(renderDailyReportText(two).includes('👤 TK01 · xn'), '多号要写账号行');
});

test('改了指标简称 → 日报里真的用新的（这是这个模块存在的理由）', () => {
  const template = normalizeReportTemplate({ metricLabels: { followers: '粉丝', views: '播放' } });
  const text = renderDailyReportText({ ...SAMPLE, template });
  assert.ok(text.includes('粉丝 1.2万'), '粉丝要替掉「粉」');
  assert.ok(text.includes('播放 300'), '播放要替掉「播」');
  assert.ok(!text.includes('粉 1.2万'), '老简称不能还留着');
});

test('改了标题模板 → 占位符要真的换掉', () => {
  const template = normalizeReportTemplate({ title: '{brand}｜{date} 战报' });
  const text = renderDailyReportText({ ...SAMPLE, template });
  assert.ok(text.includes('本店｜2026-12-17 战报'));
  assert.ok(!text.includes('数据日报'), '老标题不能还留着');
});

test('未知占位符原样留着（不吞字符，用户看得到自己写错了）', () => {
  const template = normalizeReportTemplate({ title: '{brand} {whatever}' });
  assert.ok(renderDailyReportText({ ...SAMPLE, template }).includes('{whatever}'));
});

test('分隔线清空 → 真的不出分隔线', () => {
  const template = normalizeReportTemplate({ divider: '' });
  const text = renderDailyReportText({ ...SAMPLE, template });
  assert.ok(!text.includes('━'), '分隔线不该再出现');
  assert.ok(text.includes('📊 本店 数据日报'), '标题还在');
});

test('normalize：坏字段各自回落默认，不连累别的字段', () => {
  const t = normalizeReportTemplate({ title: 123, metricLabels: { followers: '粉丝' } });
  assert.equal(t.title, DEFAULT_REPORT_TEMPLATE.title, '标题坏了回默认');
  assert.equal(t.metricLabels.followers, '粉丝', '改好的那个要保住');
  assert.equal(t.metricLabels.views, DEFAULT_REPORT_TEMPLATE.metricLabels.views, '没改的用默认');
  assert.deepEqual(Object.keys(t.metricLabels), REPORT_METRIC_KEYS, '指标键要齐');
});

test('读写：存了能读回来；文件坏了读出厂默认', () => {
  const f = tmpFile();
  writeReportTemplate({ title: '我的标题 {brand}', metricLabels: { likes: '红心' } }, f);
  const back = readReportTemplate(f);
  assert.equal(back.title, '我的标题 {brand}');
  assert.equal(back.metricLabels.likes, '红心');

  fs.writeFileSync(f, '{坏掉的 JSON', 'utf8');
  const fallback = readReportTemplate(f);
  assert.equal(fallback.title, DEFAULT_REPORT_TEMPLATE.title, '坏文件回出厂文案，日报照常能推');
});

test('没存过配置 → 读出来就是出厂文案（老用户升上来行为不变）', () => {
  const back = readReportTemplate(tmpFile());
  assert.deepEqual(back, normalizeReportTemplate(DEFAULT_REPORT_TEMPLATE));
});

test('不传 file 时走数据目录（复审 P0：export * 不建本地绑定 → 默认路径 ReferenceError）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-env-'));
  const prev = process.env.XNOWPOST_DATA_DIR;
  process.env.XNOWPOST_DATA_DIR = dir;
  try {
    assert.equal(readReportTemplate().title, DEFAULT_REPORT_TEMPLATE.title, '默认路径能读');
    writeReportTemplate({ title: '默认路径 {brand}' });
    assert.equal(readReportTemplate().title, '默认路径 {brand}', '默认路径能写能读回');
  } finally {
    if (prev === undefined) delete process.env.XNOWPOST_DATA_DIR;
    else process.env.XNOWPOST_DATA_DIR = prev;
  }
});
