/**
 * 任务设定「只留一个入口」守门（2026-12-24）。
 * 老板原话：「自动任务和闹钟是不是重复了，只留一个可以吗，页面优化」。
 * 事实：两套都是"到点自动跑"；组（schedule-groups.json）是新写法、功能更全，老闹钟（schedule.json）调度器照旧读。
 * 所以页面只留「自动任务」「采集」两个页签；还有开着的老闹钟就在顶部给一条提示 + 一键并入。
 * 全部是模板/源码静态断言（没有可 import 的纯函数，同 c-audit-fixes.test.js 的做法）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../..');
const src = fs.readFileSync(path.join(ROOT, 'src/renderer/views/Schedule.vue'), 'utf8');
const tpl = src.slice(0, src.indexOf('<script setup>'));

test('页签只剩「自动任务」「采集」两个，切到旧闹钟页签的按钮已撤', () => {
  assert.match(tpl, /@click="tab = 'auto'"/);
  assert.match(tpl, /@click="tab = 'collect'"/);
  assert.equal(tpl.includes(`@click="tab = 'alarm'"`), false, '旧「闹钟」页签按钮不该再出现');
});

test('顶部四个统计卡已撤：闹钟总数只数老闹钟、自动任务组与页签重复、每日采集和页签口径打架', () => {
  assert.equal(tpl.includes('class="stats"'), false);
  assert.equal(tpl.includes('闹钟总数'), false);
  assert.equal(tpl.includes('x-stat-label'), false, '四个 .x-stat 指标卡一个都不该留在任务设定页');
});

test('采集页签角标只在真有采集定时时才显示时间（不再把控件初值 21:00 当成在跑）', () => {
  assert.match(tpl, /采集<span v-if="collectSchedActive" class="tab-n">\{\{ collectSchedTime \}\}<\/span>/);
  assert.equal(tpl.includes('{{ collectTime }}</span>'), false);
});

test('还有开着的老闹钟就提示并给并入按钮；老闹钟行模板保留（数据没删，回滚只要重新启用）', () => {
  assert.match(tpl, /v-if="legacyAlarmCount && tab === 'auto'"/);
  assert.match(tpl, /@click="migrateGroups"/);
  assert.match(src, /const legacyAlarmCount = computed\(\(\) => jobs\.value\.filter\(\(j\) => j\.mode !== 'collect' && j\.enabled === true\)\.length\)/);
  assert.match(tpl, /v-model="job\.label"/, '老闹钟行模板仍在（C4 守门断言），只是不再占页签');
});

test('教学性质的「详细说明」折叠块与大 hint 已撤', () => {
  assert.equal(tpl.includes('help-toggle'), false);
  assert.equal(tpl.includes('class="help-body"'), false);
  assert.equal(tpl.includes('一个组里可以同时放多个平台'), false);
});
