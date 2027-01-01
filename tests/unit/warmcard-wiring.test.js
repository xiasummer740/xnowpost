/**
 * 接线断言（2027-01-01）：两个纯函数模块光自己绿不算交付 ——
 * 必须真被 main.js / Dashboard.vue 调用，否则界面照旧看不到。
 * 这里读源码断言关键调用点，防「改了模块忘了接线」。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('main.js：任务表用槽判据决定今天/明天，不再内联四分支', () => {
  const src = read('electron/main.js');
  assert.match(src, /import \{[^}]*activeGroupSlots[^}]*upcomingRowFor[^}]*\} from '\.\/lib\/schedule-plan-group\.js'/, '两个新函数必须 import 进来');
  assert.match(src, /const activeSlots = activeGroupSlots\(jobs, \{ runningJobId, runningAt, hasRecord: \(id\) => byJob\.has\(id\) \}\)/);
  assert.match(src, /slotActive: !!slotKey && activeSlots\.has\(slotKey\)/);
  assert.ok(!/else if \(at > nowMin\) \{/.test(src), '老的「点已过 → 明天」内联分支必须删掉，否则两套判据打架');
});

test('main.js：养号进度覆盖批量 batch，且窗口不够时补读大窗', () => {
  const src = read('electron/main.js');
  assert.match(src, /import \{ parseWarmupProgress \} from '\.\/lib\/warmup-progress\.js'/);
  assert.match(src, /out\.batch = \{ \.\.\.wp, kind: 'warmup', medSec: wp\.perAccountSec \}/);
  assert.match(src, /readLogTail\(8 \* 1024 \* 1024\)/, '长轮次里本轮头行在 400KB 外，必须补读');
  // 单个号失败会命中 END_RE（「❌ … 失败」）→ 必须把 active 按养号证据补回来
  assert.match(src, /if \(\(!wp\.curFinished \|\| gapOk\) && !wp\.stopped && fresh\)/);
  assert.match(src, /wp\.index < wp\.total/);
  assert.match(src, /out\.active = true;/);
});

test('Dashboard.vue：运行卡显示「正在养哪个号」，并且只有养号才显示', () => {
  const src = read('src/renderer/views/Dashboard.vue');
  assert.match(src, /const warmupBatch = computed\(/);
  assert.match(src, /runProgress\.value\.batch\.kind === 'warmup'/);
  assert.match(src, /正在养 \{\{ warmupBatch\.account \}\}（\{\{ warmupBatch\.index \}\}\/\{\{ warmupBatch\.total \}\} 号）/);
  assert.match(src, /\.rc-who \{/, '新加的跨行文字要有样式，否则字重/等宽数字就丢了');
});
