<template>
  <div class="logs-page">
    <div class="header">
      <h2>📜 运行日志</h2>
      <div class="header-right">
        <input type="date" v-model="historyDate" class="date-input" @change="loadHistory" />
        <button class="btn btn-secondary" @click="switchToLive">🔄 实时</button>
        <button class="btn btn-secondary" @click="openFolder" title="在资源管理器里打开 %APPDATA%\xnowpost\logs">📂 打开文件夹</button>
        <button class="btn btn-secondary" @click="clearScreen" title="只清当前屏幕，日志文件不动（保留 30 天）">🧹 清屏</button>
      </div>
    </div>

    <div class="stat-bar">
      <span v-if="isHistory" class="history-badge">📂 历史日志：{{ historyDate }}</span>
      <span v-else class="history-badge live">🟢 实时 · 今天（每 5 秒自动刷新）</span>
      <span class="stat-text">{{ humanSummary }}</span>
      <span v-if="hiddenByClear > 0" class="cleared-chip" @click="clearedUntil = ''">
        🧹 已清屏 {{ hiddenByClear }} 行 · 点这里恢复
      </span>
    </div>

    <div class="filter-bar">
      <span
        class="filter-chip mode"
        :class="{ active: viewMode === 'runs' }"
        @click="setViewMode('runs')"
        title="每一轮任务压成一行，点开才看细节"
      >🧩 每轮一行</span>
      <span
        class="filter-chip mode"
        :class="{ active: viewMode === 'flat' }"
        @click="setViewMode('flat')"
        title="一行一行看原始日志，排障时才用"
      >📜 原始日志</span>
      <span class="filter-sep">｜</span>
      <span
        v-for="t in filterTypes"
        :key="t.key"
        class="filter-chip"
        :class="{ active: activeFilter === t.key }"
        @click="activeFilter = t.key"
      >{{ t.label }}</span>
      <template v-if="viewMode === 'flat'">
        <span class="filter-sep">｜</span>
        <span
          v-for="s in sourceTypes"
          :key="s.key"
          class="filter-chip source"
          :class="{ active: activeSource === s.key }"
          @click="activeSource = s.key"
        >{{ s.label }}</span>
        <span v-if="hiddenCount > 0" class="more-btn" @click="visibleCount += 2000">
          ⬆️ 还有 {{ hiddenCount }} 行更早的，点这里再显示 2000 行
        </span>
      </template>
    </div>

    <!-- ===== 按任务分组：一轮一行，点开看细节 ===== -->
    <div v-if="viewMode === 'runs'" class="log-container" ref="listEl" @scroll.passive="onListScroll">
      <div v-for="run in visibleRuns" :key="run.id" class="run">
        <div class="run-hd" :class="run.result" @click="toggleRun(run.id)">
          <span class="run-caret">{{ expanded[run.id] ? '▾' : '▸' }}</span>
          <span class="run-time">{{ shortTime(run.startTime) }}</span>
          <span class="run-title">{{ friendlyTitle(run.title) }}</span>
          <span class="run-result" :class="run.result">{{ resultText(run) }}</span>
          <template v-if="!run.pre">
            <span v-if="run.durationMs > 0" class="run-meta">用了 {{ humanDuration(run.durationMs) }}</span>
            <span v-if="showAccounts(run)" class="run-meta">👤 账号 {{ run.accounts.join(',') }}</span>
            <span v-if="run.envs.length" class="run-meta">🖥 {{ run.envs.join(',') }}</span>
            <span v-if="run.published" class="run-meta ok">📤 发了 {{ run.published }} 条</span>
            <span v-if="run.cost" class="run-meta">💰 {{ costText(run.cost) }}</span>
            <span v-if="run.errors.length" class="run-meta bad">❌ {{ run.errors.length }} 条错误</span>
            <span v-if="run.warnings.length" class="run-meta warn">⚠️ {{ run.warnings.length }} 条提醒</span>
          </template>
          <span class="run-count">{{ expanded[run.id] ? run.count + ' 行原始日志' : '' }}</span>
        </div>
        <div v-if="run.failReason" class="run-fail">出错原因：{{ run.failReason }}</div>
        <div v-if="expanded[run.id]" class="run-body">
          <div v-for="(log, i) in run.lines" :key="i" class="log-line" :class="log.type">
            <span class="log-time">{{ log.time ? log.time.slice(11) : '' }}</span>
            <span class="log-src" :class="log.source">{{ log.source === 'scheduler' ? '调度' : '应用' }}</span>
            <span class="log-level">{{ levelIcon(log.type) }}</span>
            <span class="log-msg">{{ log.message }}</span>
          </div>
        </div>
      </div>
      <div v-if="visibleRuns.length === 0" class="empty">
        {{ logs.length === 0 ? '这一天还没有日志（应用没运行过，或者日志已过期清理）' : '没有符合筛选条件的任务 —— 点上面「全部」看回来' }}
      </div>
    </div>

    <!-- ===== 全部行（原始视图） ===== -->
    <div v-else class="log-container" ref="listEl" @scroll.passive="onListScroll">
      <div v-for="(log, i) in filteredLogs" :key="i" class="log-line" :class="log.type">
        <span class="log-time">{{ log.time ? log.time.slice(11) : '' }}</span>
        <span class="log-src" :class="log.source">{{ log.source === 'scheduler' ? '调度' : '应用' }}</span>
        <span class="log-level">{{ levelIcon(log.type) }}</span>
        <span class="log-msg">{{ log.message }}</span>
      </div>
      <div v-if="filteredLogs.length === 0" class="empty">
        {{ logs.length === 0 ? '这一天还没有日志（应用没运行过，或者日志已过期清理）' : '没有符合筛选条件的日志 —— 点上面「全部」看回来' }}
      </div>
    </div>
  </div>
</template>

<script setup>
import { useAppStore } from '../stores/app.js';
import { computed, nextTick, onMounted, onUnmounted, reactive, ref } from 'vue';
import {
  groupLogRuns, filterRuns,
  humanDuration, friendlyTitle, costText, summarizeRuns,
} from '../lib/log-runs.js';

const store = useAppStore();
const logs = computed(() => store.logs);
const listEl = ref(null);
const visibleCount = ref(2000);
const activeFilter = ref('all');
const activeSource = ref('all');
const historyDate = ref('');
const isHistory = ref(false);

const filterTypes = [
  { key: 'all', label: '全部' },
  { key: 'error', label: '❌ 只看失败' },
  { key: 'warning', label: '⚠️ 只看提醒' },
  { key: 'success', label: '✅ 只看成功' },
  { key: 'info', label: 'ℹ️ 信息' },
];

const sourceTypes = [
  { key: 'all', label: '来源：全部' },
  { key: 'app', label: '应用' },
  { key: 'scheduler', label: '调度' },
];

// 默认「按任务分组」：一天 11 轮任务 = 11 行，点开才是细节
const viewMode = ref('runs');
const expanded = reactive({});

/** 全部轮次（在完整日志上分组，不受"最近 2000 行"限制，避免把某一轮切成半截） */
const allRuns = computed(() => groupLogRuns(baseLogs.value));
const visibleRuns = computed(() => filterRuns(allRuns.value, {
  type: activeFilter.value,
  source: activeSource.value,
}).reverse());   // 最新的任务在最上面

function toggleRun(id) {
  expanded[id] = !expanded[id];
}

async function setViewMode(mode) {
  viewMode.value = mode
  stickTop.value = true
  stickBottom.value = true
  await nextTick()
  if (listEl.value) listEl.value.scrollTop = mode === 'runs' ? 0 : listEl.value.scrollHeight
}

function resultText(run) {
  return { success: '✅ 成功', error: '❌ 失败', unknown: '⏸ 结果没确认', muted: '' }[run.result] || '';
}

/**
 * 标题里已经写了账号名（`批量生成 · INS10`）时，别再补一条「👤 账号 INS10」——
 * 同一行里同一个名字出现两次，读的人会以为在说两个不同的东西。
 * 只有标题里压根没提账号（`养号` / `数据采集`）时才补。
 */
function showAccounts(run) {
  const accounts = run.accounts || [];
  if (!accounts.length) return false;
  const t = friendlyTitle(run.title);
  return !accounts.every((a) => t.includes(a));
}

/*
 * 时间只留「几点几分」（2026-11-29 用户口径「我看不懂」）：
 * 一行里带着 2026-11-29 07:05:37 这种完整时间戳，读的人第一眼全被日期占满，
 * 而日期已经由顶部那个日期选择器说清楚了。不是今天的日志才带上「月-日」。
 */
function shortTime(t) {
  const s = String(t || '');
  const m = s.match(/^\d{4}-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);
  if (!m) return s;
  let today = '';
  try { today = new Date().toLocaleDateString('sv-SE'); } catch (_) {}
  return s.startsWith(today) ? `${m[3]}:${m[4]}` : `${m[1]}-${m[2]} ${m[3]}:${m[4]}`;
}

/** 顶部那句「今天到底怎么样」：跑了几轮、几成几败，不看行数 */
const humanSummary = computed(() => {
  const s = summarizeRuns(allRuns.value);
  if (!s.total) return '这一天没有跑过定时任务';
  const parts = [`跑了 ${s.total} 轮任务`];
  if (s.success) parts.push(`✅ ${s.success} 轮成功`);
  if (s.error) parts.push(`❌ ${s.error} 轮失败`);
  if (s.unknown) parts.push(`⏸ ${s.unknown} 轮没等到结果`);
  if (s.misc) parts.push(`另有 ${s.misc} 条启动杂项`);
  return parts.join(' · ');
});

const filteredLogs = computed(() => {
  let list = baseLogs.value
  if (activeFilter.value !== 'all') list = list.filter(l => l.type === activeFilter.value)
  if (activeSource.value !== 'all') list = list.filter(l => (l.source || 'app') === activeSource.value)
  // 默认只渲染最近 2000 行（一天能写 6000+ 行，全塞进 DOM 会明显卡）；
  // 想看更早的点筛选栏右边那个按钮（每次再加 2000 行）
  return visibleCount.value > 0 ? list.slice(-visibleCount.value) : list
})

const hiddenCount = computed(() => {
  let total = baseLogs.value.length
  if (activeFilter.value !== 'all') total = baseLogs.value.filter(l => l.type === activeFilter.value).length
  if (activeSource.value !== 'all') total = baseLogs.value.filter(l => (l.source || 'app') === activeSource.value).length
  return Math.max(0, total - visibleCount.value)
})

function levelIcon(type) {
  return { success: '✅', error: '❌', warning: '⚠️', info: 'ℹ️' }[type] || 'ℹ️';
}

// 初始化：拉取实时日志 + 设定历史日志默认日期
// 日期默认值（实时日志的加载与轮询放在下面的 onMounted 里统一做，别重复拉两遍）
onMounted(() => {
  try {
    historyDate.value = new Date().toLocaleDateString('sv-SE');
  } catch (_) {}
});

/*
 * 「清屏」（2026-10-19 修）：以前的按钮叫「清空」，实际只清了内存里那 500 行缓冲，
 * 而实时视图是每 5 秒重读日志文件的 —— 点完 5 秒原样回来，等于一个假按钮。
 * 现在按"清屏水位线"来：记住当前最新一行的时间，只显示比它更新的行，
 * 日志文件一个字都不删（30 天保留策略照旧），点统计条上的「恢复」就能看回来。
 */
const clearedUntil = ref('');

function normLogTime(t) {
  return String(t || '').trim().replace(/\//g, '-');
}

function clearScreen() {
  const last = logs.value[logs.value.length - 1];
  if (!last) return;
  clearedUntil.value = normLogTime(last.time);
  // 顺手清掉内存缓冲（重启应用后也不会再冒出来）
  store.clearLogs();
}

/** 清屏之后的日志（水位线之前的一律不显示） */
const baseLogs = computed(() => {
  if (!clearedUntil.value) return logs.value;
  return logs.value.filter((l) => normLogTime(l.time) > clearedUntil.value);
});

/** 被清屏藏起来的行数（用于「恢复」提示） */
const hiddenByClear = computed(() => logs.value.length - baseLogs.value.length);

async function openFolder() {
  try {
    const r = await window.xnowpost.openLogFolder()
    if (r && r.ok === false) store.addLog('error', '打开日志文件夹失败：' + r.message)
  } catch (e) {
    store.addLog('error', '打开日志文件夹失败：' + (e.message || e))
  }
}

/*
 * 刷新时要不要动滚动条（2026-10-30 修）：
 * 以前 loadLive 每 5 秒都把 scrollTop 强行拉回顶/底，人一套滑到中间就被拽回去，
 * 看起来像「鼠标一动就弹回顶部」。现在的规则：
 *   - 只有你本来就停在顶（分组视图）/ 底（行视图）时，才继续跟着最新一条走；
 *   - 你一旦自己滑开了，就记住位置不动 —— 分组视图新日志插在最上面，
 *     按"高度增量"补偿 scrollTop，眼里的内容一行都不跳。
 * 关掉浏览器原生 scroll-anchoring（CSS overflow-anchor: none），避免和我们手算的补偿叠加。
 */
const stickTop = ref(true)
const stickBottom = ref(true)

function onListScroll() {
  const el = listEl.value
  if (!el) return
  stickTop.value = el.scrollTop <= 24
  stickBottom.value = el.scrollTop + el.clientHeight >= el.scrollHeight - 32
}

/**
 * @param {'top'|'bottom'|'keep'} [anchor] 不传 = 按你当前是否停在最新处自动决定
 */
async function loadLive({ anchor } = {}) {
  const before = listEl.value
  const prevTop = before ? before.scrollTop : 0
  const prevHeight = before ? before.scrollHeight : 0
  try {
    await store.loadLogs()
  } catch (_) { /* ignore */ }
  await nextTick()
  const box = listEl.value
  if (!box) return

  const isRuns = viewMode.value === 'runs'
  const mode = anchor || (isRuns
    ? (stickTop.value ? 'top' : 'keep')
    : (stickBottom.value ? 'bottom' : 'keep'))

  if (mode === 'top') box.scrollTop = 0
  else if (mode === 'bottom') box.scrollTop = box.scrollHeight
  else if (mode === 'keep' && isRuns) {
    // 新的轮次插在最上面 → 内容整体下移了 delta，scrollTop 同步加上去，视野不动
    const delta = box.scrollHeight - prevHeight
    if (delta > 0) box.scrollTop = prevTop + delta
  }
  // keep + 行视图：新行加在底部，scrollTop 不用动
}

async function loadHistory() {
  if (!historyDate.value) return
  isHistory.value = true
  try {
    store.logs = await window.xnowpost.getLogsByDate(historyDate.value)
  } catch (_) { store.logs = [] }
  await nextTick()
  if (listEl.value) listEl.value.scrollTop = 0   // 历史日志从头看
}

function switchToLive() {
  isHistory.value = false
  historyDate.value = ''
  loadLive({ anchor: viewMode.value === 'runs' ? 'top' : 'bottom' })
}

// 实时模式每 5 秒重读一次今天的日志文件：
// 调度器是**另一个进程**在写 scheduler-<日期>.log，主进程不会转发它的每一行，
// 不轮询的话界面永远停在打开这一页的那一刻（用户实际反馈「只有这几行」就是这么来的）。
let liveTimer = null
onMounted(() => {
  loadLive()
  liveTimer = setInterval(() => {
    if (isHistory.value) return
    if (document.visibilityState !== 'visible') return
    loadLive()
  }, 5000)
})
onUnmounted(() => { if (liveTimer) clearInterval(liveTimer) })
</script>

<style scoped>
.header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; }
h2 { font-size: 24px; }
.btn-secondary { padding: 8px 16px; background: #334155; color: #e2e8f0; border: none; border-radius: 6px; cursor: pointer; font-size: 13px; }
.btn-secondary:hover { background: #475569; }
.header-right { display: flex; gap: 8px; align-items: center; }
.date-input {
  padding: 6px 10px; border: 1px solid #334155; border-radius: 6px;
  background: #1e293b; color: #e2e8f0; font-size: 13px; outline: none;
}
.date-input:focus { border-color: #f59e0b; }
.history-badge {
  font-size: 12px; color: #60a5fa; background: #1e3a5f33; border: 1px solid #2563eb33;
  padding: 4px 10px; border-radius: 6px; display: inline-block;
}
.history-badge.live { color: #22c55e; background: #052e1633; border-color: #22c55e33; }
.stat-bar { display: flex; gap: 12px; align-items: center; margin-bottom: 10px; flex-wrap: wrap; }
.cleared-chip {
  margin-left: 10px;
  padding: 2px 9px;
  border-radius: 999px;
  font-size: 11.5px;
  color: var(--brand);
  background: var(--brand-soft);
  cursor: pointer;
}
.cleared-chip:hover { filter: brightness(1.1); }
/* 这一行现在是「今天到底怎么样」的结论，不是行数统计，所以要比辅助文字醒目 */
.stat-text { font-size: 13px; color: #cbd5e1; }

.filter-bar { display: flex; gap: 6px; margin-bottom: 10px; flex-wrap: wrap; align-items: center; }
.filter-sep { color: #334155; margin: 0 2px; }
.filter-chip {
  padding: 4px 12px; border-radius: 6px; font-size: 12px; font-weight: 600;
  background: #1e293b; color: #64748b; border: 1px solid #334155;
  cursor: pointer; transition: all 0.15s; user-select: none;
}
.filter-chip:hover { color: #94a3b8; border-color: #475569; }
.filter-chip.active { background: #334155; color: #f59e0b; border-color: #f59e0b44; }
.filter-chip.source.active { color: #60a5fa; border-color: #60a5fa44; }
.filter-chip.mode.active { color: #a78bfa; border-color: #a78bfa44; }

/* ---- 按任务分组 ---- */
.run { border-bottom: 1px solid #1e293b; }
.run-hd {
  display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
  /* 标题行用正文字体（等宽体是给原始日志用的，读起来一股技术味） */
  padding: 9px 8px; cursor: pointer; font-size: 13.5px;
}
.run-hd:hover { background: #1e293b55; }
.run-caret { color: #64748b; width: 12px; flex: none; }
.run-time { color: #94a3b8; font-variant-numeric: tabular-nums; }
.run-title { color: #e2e8f0; font-weight: 600; }
.run-result { font-weight: 700; }
.run-result.success { color: #22c55e; }
.run-result.error { color: #ef4444; }
.run-result.unknown { color: #f59e0b; }
.run-result.muted { color: #64748b; }
.run-meta { color: #64748b; }
.run-meta.ok { color: #22c55e; }
.run-meta.bad { color: #ef4444; }
.run-meta.warn { color: #f59e0b; }
.run-count { margin-left: auto; color: #475569; }
.run-fail {
  color: #f87171; font-size: 12px; font-family: monospace;
  padding: 0 6px 8px 34px; word-break: break-all;
}
.run-body { border-left: 2px solid #1e293b; margin: 0 0 8px 12px; padding-left: 6px; }
.more-btn {
  margin-left: auto; font-size: 12px; color: #60a5fa; cursor: pointer;
  border: 1px dashed #2563eb55; border-radius: 6px; padding: 3px 10px;
}
.more-btn:hover { background: #1e3a5f33; }

.log-container {
  border-radius: 8px; padding: 12px; max-height: calc(100vh - 230px); overflow-y: auto;
  /* 关掉浏览器原生 scroll-anchoring：我们自己在 loadLive 里按高度增量补偿，
     两套同时生效会互相打架（表现成「有时候跳一格」）。 */
  overflow-anchor: none;
  /* 日志区保持深底（等宽字要看得清），但描边走品牌渐变，和别的卡片是一套 */
  background:
    linear-gradient(rgba(10, 16, 27, 0.86), rgba(10, 16, 27, 0.86)) padding-box,
    linear-gradient(135deg, rgba(168, 85, 247, 0.5), rgba(59, 130, 246, 0.35) 50%, rgba(20, 184, 166, 0.45)) border-box;
  border: 1px solid transparent;
}
.log-line { display: flex; gap: 8px; padding: 3px 0; font-size: 13px; font-family: monospace; border-bottom: 1px solid #1e293b22; }
.log-time { color: #64748b; min-width: 74px; font-variant-numeric: tabular-nums; }
.log-src {
  min-width: 34px; text-align: center; font-size: 10px; line-height: 16px;
  border-radius: 3px; padding: 0 4px; height: 16px; margin-top: 1px;
  background: #1e293b; color: #64748b; flex: none;
}
.log-src.scheduler { background: #1e3a5f; color: #93c5fd; }
.log-level { min-width: 20px; flex: none; }
.log-msg { color: #94a3b8; word-break: break-all; }
.log-line.success .log-msg { color: #22c55e; }
.log-line.error .log-msg { color: #ef4444; }
.log-line.warning .log-msg { color: #f59e0b; }
.empty { padding: 40px; text-align: center; color: #64748b; }
</style>
