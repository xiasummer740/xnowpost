<template>
  <div class="logs-page">
    <div class="x-head">
      <h1>运行日志</h1>
      <span class="x-spacer"></span>
      <input type="date" v-model="historyDate" class="x-input date-input" @change="loadHistory" />
      <button class="x-btn" @click="switchToLive">实时</button>
      <button class="x-btn" @click="openFolder" title="在资源管理器里打开 %APPDATA%\xnowpost\logs">打开文件夹</button>
      <button class="x-mini" @click="clearScreen" title="只清当前屏幕，日志文件不动（保留 30 天）">清屏</button>
    </div>

    <div class="stat-bar">
      <span v-if="isHistory" class="x-tag brand">历史日志：{{ historyDate }}</span>
      <span v-else class="x-tag ok">实时 · 今天（每 5 秒自动刷新）</span>
      <span class="stat-text">{{ humanSummary }}</span>
      <span v-if="hiddenByClear > 0" class="cleared-chip" @click="clearedUntil = ''">
        已清屏 {{ hiddenByClear }} 行 · 点这里恢复
      </span>
    </div>

    <!--
      筛选栏（2026-12-10 重排）：原来 8 个 chip 排两行，而且「原始日志」和「每轮一行」
      平级并排 —— 普通人第一眼就会去点那个看起来"更详细"的，然后掉进 40 行技术自检里。
      现在：日常只用得上的（按任务看 / 全部 / 只看失败）在前面，
      其余筛选收进「更多筛选」，「原始日志」挪到最后并写明"排障用"。
    -->
    <div class="filter-bar">
      <span
        class="filter-chip mode"
        :class="{ active: viewMode === 'runs' }"
        @click="setViewMode('runs')"
        title="每一轮任务压成一行，点开才看细节"
      >按任务看</span>
      <span class="filter-sep"></span>
      <span
        class="filter-chip"
        :class="{ active: activeFilter === 'all' }"
        @click="activeFilter = 'all'"
      >全部</span>
      <span
        class="filter-chip"
        :class="{ active: activeFilter === 'error' }"
        @click="activeFilter = 'error'"
      >只看失败</span>
      <span
        class="filter-chip more-toggle"
        :class="{ active: showMoreFilters }"
        @click="showMoreFilters = !showMoreFilters"
      >更多筛选</span>
      <template v-if="showMoreFilters">
        <span
          v-for="t in moreFilters"
          :key="t.key"
          class="filter-chip"
          :class="{ active: activeFilter === t.key }"
          @click="activeFilter = t.key"
        >{{ t.label }}</span>
        <span class="filter-sep">｜</span>
        <span
          v-for="s in sourceTypes"
          :key="s.key"
          class="filter-chip source"
          :class="{ active: activeSource === s.key }"
          @click="activeSource = s.key"
        >{{ s.label }}</span>
      </template>
      <span class="filter-sep"></span>
      <span
        class="filter-chip mode flat-toggle"
        :class="{ active: viewMode === 'flat' }"
        @click="setViewMode('flat')"
        title="一行一行看原始日志，排障时才用"
      >原始日志</span>
      <span
        v-if="viewMode === 'flat' && startupHidden > 0"
        class="more-btn"
        @click="hideStartup = !hideStartup"
      >{{ hideStartup ? `已隐藏启动自检 ${startupHidden} 行 · 点这里看` : '重新隐藏启动自检' }}</span>
      <span v-if="viewMode === 'flat' && hiddenCount > 0" class="more-btn" @click="visibleCount += 2000">
        还有 {{ hiddenCount }} 行更早的，点这里再显示 2000 行
      </span>
    </div>

    <!-- ===== 按任务分组：一轮一行，点开看细节 ===== -->
    <div v-if="viewMode === 'runs'" class="log-container x-card" ref="listEl" @scroll.passive="onListScroll">
      <div v-for="run in visibleRuns" :key="run.id" class="run">
        <div class="run-hd" :class="run.result" @click="toggleRun(run.id)">
          <span class="run-caret">{{ isOpen(run) ? '▾' : '▸' }}</span>
          <span class="run-time">{{ shortTime(run.startTime) }}</span>
          <span class="run-title">{{ friendlyTitle(run.title) }}</span>
          <span class="run-result" :class="run.result">{{ resultText(run) }}</span>
          <template v-if="!run.pre">
            <span v-if="run.open" class="run-meta running">已跑 {{ humanDuration(run.durationMs) }}</span>
            <span v-else-if="run.durationMs > 0" class="run-meta">用了 {{ humanDuration(run.durationMs) }}</span>
            <span v-if="showAccounts(run)" class="run-meta">账号 {{ run.accounts.join(',') }}</span>
            <span v-if="run.envs.length" class="run-meta">环境 {{ run.envs.join(',') }}</span>
            <span v-if="run.published" class="run-meta ok">发了 {{ run.published }} 条</span>
            <span v-if="run.cost" class="run-meta">花费 {{ costText(run.cost) }}</span>
            <span v-if="run.errors.length" class="run-meta bad">{{ run.errors.length }} 条错误</span>
            <span v-if="run.warnings.length" class="run-meta warn">{{ run.warnings.length }} 条提醒</span>
          </template>
          <span class="run-count">{{ isOpen(run) ? run.count + ' 行原始日志' : '' }}</span>
        </div>
        <div v-if="run.failReason" class="run-fail">出错原因：{{ run.failReason }}</div>
        <div v-if="isOpen(run)" class="run-body">
          <div v-for="(log, i) in run.lines" :key="i" class="log-line" :class="log.type">
            <span class="log-time">{{ log.time ? log.time.slice(11) : '' }}</span>
            <span class="log-src" :class="log.source">{{ log.source === 'scheduler' ? '调度' : '应用' }}</span>
            <span class="log-level">{{ levelIcon(log.type) }}</span>
            <span class="log-msg">{{ log.message }}</span>
          </div>
        </div>
      </div>
      <div v-if="visibleRuns.length === 0" class="x-empty">
        <svg viewBox="0 0 24 24">
          <path d="M6 3h9l3 3v15H6z" />
          <path d="M9 9h6M9 13h6M9 17h4" />
        </svg>
        <span class="x-empty-title">{{ logs.length === 0 ? '这一天还没有日志' : '没有符合筛选条件的任务' }}</span>
        <span class="x-empty-hint">{{ logs.length === 0 ? '应用没运行过，或者日志已过期清理' : '点上面「全部」看回来' }}</span>
      </div>
    </div>

    <!-- ===== 全部行（原始视图） ===== -->
    <div v-else class="log-container x-card" ref="listEl" @scroll.passive="onListScroll">
      <div v-for="(log, i) in filteredLogs" :key="i" class="log-line" :class="log.type">
        <span class="log-time">{{ log.time ? log.time.slice(11) : '' }}</span>
        <span class="log-src" :class="log.source">{{ log.source === 'scheduler' ? '调度' : '应用' }}</span>
        <span class="log-level">{{ levelIcon(log.type) }}</span>
        <span class="log-msg">{{ log.message }}</span>
      </div>
      <div v-if="filteredLogs.length === 0" class="x-empty">
        <svg viewBox="0 0 24 24">
          <path d="M6 3h9l3 3v15H6z" />
          <path d="M9 9h6M9 13h6M9 17h4" />
        </svg>
        <span class="x-empty-title">{{ logs.length === 0 ? '这一天还没有日志' : '没有符合筛选条件的日志' }}</span>
        <span class="x-empty-hint">{{ logs.length === 0 ? '应用没运行过，或者日志已过期清理' : '点上面「全部」看回来' }}</span>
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
// 筛选栏只露两个常用项，其余收进「更多筛选」（8 个 chip 排两行，普通人根本不会去点）
const showMoreFilters = ref(false);
const moreFilters = computed(() => filterTypes.filter((t) => t.key !== 'all' && t.key !== 'error'));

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
  return { success: '✅ 成功', error: '❌ 失败', unknown: '⏸ 结果没确认', running: '▶️ 进行中', muted: '' }[run.result] || '';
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
  // 「这一天没有跑过定时任务」这句会骗人：常见情况是今天还没到点（闹钟排着队没触发），
  // 老板看到会以为软件坏了。有启动记录就说明软件是活的，得说清楚。
  if (!s.total) {
    if (s.misc > 0) return '今天还没有任务开跑（下面是软件启动时的自检记录）';
    return '这一天没有任务';
  }
  const parts = [`跑了 ${s.total} 轮任务`];
  if (s.running) parts.push(`▶️ ${s.running} 轮正在跑`);
  if (s.success) parts.push(`✅ ${s.success} 轮成功`);
  if (s.error) parts.push(`❌ ${s.error} 轮失败`);
  if (s.unknown) parts.push(`⏸ ${s.unknown} 轮没等到结果`);
  if (s.misc) parts.push(`另有 ${s.misc} 条启动杂项`);
  return parts.join(' · ');
});

const filteredLogs = computed(() => {
  let list = effLogs.value
  if (activeFilter.value !== 'all') list = list.filter(l => l.type === activeFilter.value)
  if (activeSource.value !== 'all') list = list.filter(l => (l.source || 'app') === activeSource.value)
  // 默认只渲染最近 2000 行（一天能写 6000+ 行，全塞进 DOM 会明显卡）；
  // 想看更早的点筛选栏右边那个按钮（每次再加 2000 行）
  return visibleCount.value > 0 ? list.slice(-visibleCount.value) : list
})

const hiddenCount = computed(() => {
  let total = effLogs.value.length
  if (activeFilter.value !== 'all') total = effLogs.value.filter(l => l.type === activeFilter.value).length
  if (activeSource.value !== 'all') total = effLogs.value.filter(l => (l.source || 'app') === activeSource.value).length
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

/*
 * 「启动自检」降噪（2026-12-10 老板：这个页面对普通用户太难懂）。
 *
 * 实测一天 40+ 行里，真正有信息量的是那几行任务记录，其余全是软件启动时的自检：
 * 浏览器内核拉起、ffmpeg 版本号、edge-tts 版本、代理端口、凭据备份……
 * 这些是排障时要的，不是"今天干了什么"要的。
 *
 * 规则刻意保守：
 *   - 只在**今天真的跑过任务**时才隐藏启动段（否则整天只有启动记录，隐藏完页面一片空白）；
 *   - 只在原始日志视图生效（分组视图本来就把它们收成一行了）；
 *   - 随时能点开看回来，日志文件一个字不动。
 */
const hideStartup = ref(true)
const START_RE = /🚀\s*.+?\s*任务开始/

/** 今天有没有真正跑过的任务轮次 */
const hasTaskRuns = computed(() => allRuns.value.some((r) => !r.pre))

/**
 * 一组是否展开。启动组特殊：今天**一次任务都没跑**时默认展开 ——
 * 不然页面只剩一行「应用启动 · 开机配置」，看着像坏了（2026-12-10 老板截图就是这个观感）。
 */
function isOpen(run) {
  return !!expanded[run.id] || (run.pre && !hasTaskRuns.value)
}

/** 启动段的真实行数（第一个任务开始之前的行） */
const startupHidden = computed(() => {
  if (!hideStartup.value) return 0
  const list = baseLogs.value
  const i = list.findIndex((l) => START_RE.test(String(l.message || '')))
  return i > 0 ? i : 0
})

/** 真正参与筛选/显示的日志（原始视图会剥掉启动自检段） */
const effLogs = computed(() => {
  const n = startupHidden.value
  return n > 0 ? baseLogs.value.slice(n) : baseLogs.value
})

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
/* 2026-12-13 重构：日志正文统一等宽（--font-mono）+ 20px 行高；
   正文只用 --text / --text-2 / --text-3，级别色只用 --ok / --warn / --danger。
   容器改 .x-card，滚动交给容器自己（不撑破页面）。硬编码颜色 0 hex / 0 rgba。 */
.logs-page { height: 100%; display: flex; flex-direction: column; min-height: 0; gap: 10px; }

/* ── 顶部日期控件 ────────────────────────────────────────── */
.date-input { width: 156px; flex: 0 0 auto; height: var(--ctl-h); }

/* ── 状态条 ──────────────────────────────────────────────── */
.stat-bar { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
.stat-text {
  font-size: var(--fs-callout);
  color: var(--text-2);
  min-width: 0;
  overflow: hidden; text-overflow: ellipsis;
}
.cleared-chip {
  display: inline-flex; align-items: center;
  height: 22px; padding: 0 9px;
  border-radius: var(--r-pill);
  font-size: var(--fs-subhead);
  color: var(--brand);
  background: var(--brand-soft);
  border: 1px solid var(--brand-line);
  cursor: pointer;
  white-space: nowrap;
}
.cleared-chip:hover { color: var(--brand-hover); }

/* ── 筛选条 ──────────────────────────────────────────────── */
.filter-bar { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
.filter-sep { display: none; }
.filter-chip {
  display: inline-flex; align-items: center;
  height: var(--ctl-h-sm);
  padding: 0 10px;
  border-radius: var(--r-sm);
  background: transparent;
  border: 1px solid var(--border);
  color: var(--text-2);
  font-size: var(--fs-subhead);
  line-height: 1;
  font-weight: 500;
  cursor: pointer;
  user-select: none;
  white-space: nowrap;
  transition: background var(--dur-1) var(--ease), color var(--dur-1) var(--ease),
              border-color var(--dur-1) var(--ease);
}
.filter-chip:hover { background: var(--surface-2); color: var(--text); border-color: var(--border-strong); }
.filter-chip.active { background: var(--surface-3); color: var(--text); border-color: var(--border-strong); }
.filter-chip.mode.active {
  color: var(--brand);
  background: var(--brand-soft);
  border-color: var(--brand-line);
}
.filter-chip.source.active {
  color: var(--brand);
  background: var(--brand-soft);
  border-color: var(--brand-line);
}
/* 「更多筛选」「原始日志」是低频入口：常态虚线，选中才实线 */
.filter-chip.more-toggle,
.filter-chip.flat-toggle { border-style: dashed; color: var(--text-3); }
.filter-chip.more-toggle.active,
.filter-chip.flat-toggle.active { border-style: solid; }
.more-btn {
  display: inline-flex; align-items: center;
  height: var(--ctl-h-sm); padding: 0 10px;
  font-size: var(--fs-subhead);
  color: var(--brand);
  border: 1px dashed var(--brand-line);
  border-radius: var(--r-sm);
  cursor: pointer;
}
.more-btn:hover { background: var(--brand-soft); }

/* ── 按任务分组：一轮一行 ───────────────────────────────── */
.run { border-bottom: 1px solid var(--border); }
.run:last-child { border-bottom: 0; }
.run-hd {
  display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
  /* 标题行用正文字体（等宽体是给日志正文用的，读起来一股技术味） */
  padding: 9px 12px;
  font-size: var(--fs-callout);
  font-family: var(--font-ui);
  cursor: pointer;
}
.run-hd:hover { background: var(--surface-2); }
.run-caret { color: var(--text-3); width: 12px; flex: none; }
.run-time { color: var(--text-3); font-variant-numeric: tabular-nums; }
.run-title { color: var(--text); font-weight: 600; }
.run-result { font-weight: 600; font-size: var(--fs-subhead); }
.run-result.success { color: var(--ok); }
.run-result.error { color: var(--danger); }
.run-result.unknown { color: var(--warn); }
.run-result.muted { color: var(--text-3); }
.run-meta { color: var(--text-3); font-size: var(--fs-subhead); }
.run-meta.running { color: var(--ok); font-weight: 600; }
.run-meta.ok { color: var(--ok); }
.run-meta.bad { color: var(--danger); }
.run-meta.warn { color: var(--warn); }
.run-count { margin-left: auto; color: var(--text-3); font-size: var(--fs-subhead); }
.run-fail {
  color: var(--danger);
  font-size: var(--fs-subhead);
  line-height: 20px;
  font-family: var(--font-mono);
  padding: 0 12px 8px 34px;
  word-break: break-all;
}
.run-body { border-left: 2px solid var(--border); margin: 0 0 8px 20px; padding-left: 8px; }

/* ── 日志容器：卡片自己滚，不撑破页面 ───────────────────── */
.log-container {
  flex: 1; min-height: 0;
  overflow: hidden auto;
  padding: 8px 12px 10px;
  /* 关掉浏览器原生 scroll-anchoring：我们自己在 loadLive 里按高度增量补偿，
     两套同时生效会互相打架（表现成「有时候跳一格」）。 */
  overflow-anchor: none;
}

/* ── 日志正文：等宽 + 20px 行高 ─────────────────────────── */
.log-line {
  display: flex; gap: 10px; align-items: baseline;
  padding: 3px 0;
  min-height: 20px;
  font-family: var(--font-mono);
  font-size: var(--fs-callout);
  line-height: 20px;
  color: var(--text-2);
  border-bottom: 1px solid var(--border);
}
.log-line:last-child { border-bottom: 0; }
.log-time {
  color: var(--text-3);
  min-width: 74px;
  font-variant-numeric: tabular-nums;
  flex: none;
}
.log-src {
  min-width: 34px; text-align: center;
  font-size: var(--fs-footnote); line-height: 16px;
  border-radius: 3px; padding: 0 4px;
  background: var(--surface-2);
  color: var(--text-3);
  flex: none;
}
.log-src.scheduler { background: var(--brand-soft); color: var(--brand); }
.log-level { min-width: 18px; flex: none; }
.log-msg { color: var(--text-2); word-break: break-all; }
.log-line.success .log-msg { color: var(--ok); }
.log-line.error .log-msg { color: var(--danger); }
.log-line.warning .log-msg { color: var(--warn); }
.log-line.info .log-msg { color: var(--text); }

/* x-empty 在滚动容器里给足留白，不贴着边缘 */
.log-container .x-empty { padding: 48px 12px; }
</style>
