<template>
  <div class="report-page">
    <!--
      2026-12-10 老板口径：「现在的日报页面感觉没什么作用也看不懂，采集的数据和账号等等其它的
      可以在这展示，用户看的懂 模拟用户的视角重新做 或者重写」
      
      重写前的三个病（实测）：
       ① 首屏是一排「总粉丝 / 总播放」——那是把 22 个号相加，做矩阵的人看了没有决策价值；
       ② 满屏「—」：库里没采到的指标是「没有这一行」，页面把缺数据渲染成横杠，看不出是没采到还是真是 0；
       ③ 趋势图只认 3 个指标 × 7 天，而实际数据是断续的（52 天里只有零散几天），
          大部分时候只画出 1~2 个孤点，还得在 33 个图例 chip 里找。
      
      重写后按「人看号」的顺序排：
       ① 一句话结论：22 个号里几个有数据、几个没采到
       ② 采集提示（只在出问题时出现，说清是没登录还是数据不足）
       ③ 每个号一行：状态灯 + 平台 + 粉丝/播放/点赞 + 它到底怎么了 + 重采
       ④ 这天发了什么（原有，全页唯一不依赖账号数据、天天有真话的块）
       ⑤ 趋势（默认收起——数据稀疏时它帮不上忙，但有人要看，不删）
    -->
    <div class="x-head">
      <h1>账号日报</h1>
      <span class="x-sub">
        <template v-if="data && data.collectedAt">数据采集于 {{ data.collectedAt }}</template>
      </span>
      <span class="x-spacer"></span>
      <div v-if="data" class="date-nav">
        <button class="dnv" @click="prevDate" :disabled="curIdx <= 0" aria-label="前一天">‹</button>
        <span class="date-label">{{ data.date }}</span>
        <button class="dnv" @click="nextDate" :disabled="curIdx >= (data.availableDates || []).length - 1" aria-label="后一天">›</button>
      </div>
      <template v-if="data">
        <button class="x-mini" @click="handleRefresh" title="重读这一天的采集结果">刷新</button>
        <button class="x-mini" @click="handlePush" :disabled="pushing" title="把这一天推送到 Telegram（没配 token 会提示去配置）">{{ pushing ? '推送中…' : '推送 TG' }}</button>
        <button class="x-mini" @click="handleExport" title="导出这一天的 CSV">导出 CSV</button>
      </template>
    </div>

    <div v-if="loading" class="loading-box">
      <span class="loading-spinner"></span>
      <span>加载中…</span>
    </div>

    <div v-else-if="!data" class="x-card">
      <div class="x-empty">
        <svg viewBox="0 0 24 24">
          <path d="M4 19V9M10 19V5M16 19v-7M22 19H2" />
        </svg>
        <span class="x-empty-title">还没采到过数据</span>
        <span class="x-empty-hint">等养号或发布跑一轮，账号数据会自动记到这一天</span>
      </div>
    </div>

    <template v-else>
      <!-- ① 顶部指标：这一天的采集结果，四个数说清「几个活着、几个缺项、几个没采到」 -->
      <div class="stat-row">
        <div class="x-stat ok">
          <span class="x-stat-val">{{ verdict.alive }}</span>
          <span class="x-stat-label">个号有数据</span>
        </div>
        <div class="x-stat warn">
          <span class="x-stat-val">{{ verdict.warn }}</span>
          <span class="x-stat-label">个缺项</span>
        </div>
        <div class="x-stat danger">
          <span class="x-stat-val">{{ verdict.bad }}</span>
          <span class="x-stat-label">个没采到</span>
        </div>
        <div class="x-stat">
          <span class="x-stat-val">{{ verdict.total }}</span>
          <span class="x-stat-label">个号总数</span>
        </div>
      </div>

      <!-- 一句话判断口径（数字已在上面四张指标里，这里只留结论） -->
      <div class="verdict" :class="'tone-' + verdict.tone">
        <span class="vd-hint">{{ verdict.hint }}</span>
      </div>

      <!-- ② 采集提示：只在「这天确实出问题」时出现，说清是没登录还是数据不足 -->
      <div v-if="collectWarn" class="x-tip" :class="collectWarn.tone === 'bad' ? 'danger' : ''">
        <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" /><path d="M12 8v5M12 16h.01" /></svg>
        <div class="cw-body">
          <span class="cw-title">{{ collectWarn.title }}</span>
          <span v-if="collectWarn.hint" class="cw-hint">{{ collectWarn.hint }}</span>
        </div>
      </div>

      <!-- ③ 账号体检表：一行一个号，红→黄→绿排 -->
      <div class="x-card ac-card">
        <div class="x-card-head">
          <h2>每个号什么状态</h2>
          <span class="x-spacer"></span>
          <span class="x-hint">红 = 这天没采到数据　黄 = 采到了但缺项　绿 = 齐的</span>
        </div>
        <div class="ac-table-wrap">
          <div v-for="g in platformGroups" :key="g.platform" class="ac-group">
            <div class="ac-group-head">
              <span class="x-tag pill brand">{{ g.name }}</span>
              <span class="ag-n">{{ g.rows.length }} 个号</span>
              <span class="ag-tags">
                <span v-if="g.ok" class="x-tag ok">{{ g.ok }} 齐</span>
                <span v-if="g.warn" class="x-tag warn">{{ g.warn }} 缺项</span>
                <span v-if="g.bad" class="x-tag danger">{{ g.bad }} 没采到</span>
              </span>
            </div>
            <table class="ac-table">
              <thead>
                <tr>
                  <th style="width: 58px">状态</th>
                  <th style="width: 134px">账号</th>
                  <th v-for="m in g.metrics" :key="m" class="num" style="width: 60px">{{ metricLabels[m] || m }}</th>
                  <th style="width: 190px">它怎么了</th>
                  <th class="num" style="width: 58px">采集于</th>
                  <th style="width: 64px"></th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="row in g.rows" :key="row.accName + '|' + row.platform" :class="'row-' + row.health.tone">
                  <td>
                    <span class="x-dot" :class="row.health.tone === 'bad' ? 'err' : row.health.tone" :title="healthLabel(row.health.tone)"></span>
                  </td>
                  <td class="ac-name">
                    <div class="an-main">{{ displayName(row.accName, row.platform) }}</div>
                    <div class="an-user">
                      <span v-if="accountMeta(row.accName)?.username" @click="openProfile(row.accName)">@{{ accountMeta(row.accName).username }}</span>
                      <span v-else class="muted">—</span>
                    </div>
                  </td>
                  <td v-for="m in g.metrics" :key="m" class="num">
                    <template v-if="row.pd && row.pd.stats[m] !== undefined">
                      <!-- 0 是真数据（播放真的是 0），跟「没采到」必须分得开 -->
                      <span class="v">{{ fmt(row.pd.stats[m]) }}</span>
                      <span v-if="row.pd.yesterday && row.pd.yesterday[m] !== undefined" class="d" :class="dCls(row.pd.stats[m], row.pd.yesterday[m])">
                        {{ diffStr(row.pd.stats[m], row.pd.yesterday[m]) }}
                      </span>
                    </template>
                    <span v-else class="muted" :title="emptyTitle(row, m)">—</span>
                  </td>
                  <td class="ac-why">
                    <span v-if="row.health.reason" :title="row.health.reason">{{ row.health.reason }}</span>
                    <span v-else class="muted">—</span>
                  </td>
                  <td class="ac-at num" :title="rowAt(row) ? ('这个号最后一次采集：' + rowAt(row)) : '这天没有它的采集记录'">
                    <span v-if="rowAt(row)">{{ timeShort(rowAt(row)) }}</span>
                    <span v-else class="muted">—</span>
                  </td>
                  <td class="ac-ops">
                    <button class="x-mini" :disabled="!!recollecting" @click="recollect(row.accName, row.platform)"
                            :title="'只重采 ' + displayName(row.accName, row.platform) + ' 这一个号（约 30–60 秒）'">
                      {{ recollecting === row.accName ? '采集中…' : '重采' }}
                    </button>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
        <p v-if="recollectMsg" class="recollect-msg" :class="recollectKind">{{ recollectMsg }}</p>
      </div>

      <!-- ④ 这天发了什么：全页唯一不依赖账号采集数据的块，天天有真话 -->
      <div v-if="publishDay" class="x-card pub-day">
        <div class="x-card-head">
          <span class="x-ic">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
              <path d="M21 4 11.6 20.4l-2.1-6.9L2.6 11.4z" />
              <path d="m9.5 13.5 4.2-4.2" />
            </svg>
          </span>
          <h2>这天发了什么</h2>
          <span class="x-hint">{{ publishDay.date }} · 共 {{ publishDay.sessions }} 个生成会话</span>
          <div class="x-spacer"></div>
          <span class="x-tag" :class="publishDay.published ? 'ok' : 'mute'">已发 {{ publishDay.published }}</span>
          <span class="x-tag" :class="publishDay.failed ? 'danger' : 'mute'">失败 {{ publishDay.failed }}</span>
          <span class="x-tag" :class="publishDay.unconfirmed ? 'warn' : 'mute'">未确认 {{ publishDay.unconfirmed }}</span>
        </div>
        <ul v-if="(publishDay.accounts || []).length" class="pub-list">
          <li v-for="(a, i) in publishDay.accounts.slice(0, 10)" :key="'ok' + i">
            <span class="x-tag ok">{{ a.env || '—' }}</span>
            <span class="pub-title">{{ a.title || a.session }}</span>
          </li>
        </ul>
        <ul v-if="(publishDay.failures || []).length" class="pub-list is-bad">
          <li v-for="(f, i) in publishDay.failures.slice(0, 6)" :key="'bad' + i">
            <span class="x-tag" :class="f.unconfirmed ? 'warn' : 'danger'">{{ f.unconfirmed ? '未确认' : '失败' }}</span>
            <span class="pub-title">{{ f.session }}<template v-if="f.stage"> · {{ f.stage }}</template></span>
            <span class="pub-reason">{{ f.reason }}</span>
          </li>
        </ul>
        <p v-if="!publishDay.published && !(publishDay.failures || []).length" class="x-tip">这天还没有发布记录（也没有失败记录）。</p>
      </div>

      <!-- ⑤ 趋势：默认收起。数据是断续的，多数时候只有孤点，不该占首屏 -->
      <details v-if="trendData && trendOptions.length > 0" class="x-card trend-fold">
        <summary>
          看趋势（近 {{ trendDays }} 天<span v-if="trendRange">：{{ trendRange }}</span>）
          <span class="tf-note">{{ trendLatest ? '最近有数据的一天是 ' + trendLatest : '窗口内没有数据' }}</span>
        </summary>
        <div class="x-tabs trend-tabs">
          <button v-for="o in trendOptions" :key="o.key" type="button" class="x-tab"
                  :class="{ on: activeTrend === o.key }" @click="activeTrend = o.key">
            {{ o.label }}
          </button>
        </div>
        <div class="trend-chart" v-if="activeTrend && trendData[activeTrend]">
          <svg :viewBox="`0 0 ${chartW} ${chartH}`" class="trend-svg">
            <line v-for="gi in 4" :key="'g'+gi" :x1="padL" :y1="padT + (chartH-padT-padB)/4*gi"
                  :x2="chartW-padR" :y2="padT + (chartH-padT-padB)/4*gi"
                  class="grid-line" />
            <polyline v-for="(seg, si) in trendSegments" :key="'s'+si" :points="seg"
                      class="trend-line" fill="none" stroke-width="2"
                      stroke-linejoin="round" stroke-linecap="round" />
            <circle v-for="(pt, pi) in trendPointCoords" :key="'p'+pi"
                    :cx="pt.x" :cy="pt.y" r="3" class="trend-dot" />
            <text v-for="(pt, pi) in trendPointCoords" :key="'x'+pi"
                  :x="pt.x" :y="chartH-4" text-anchor="middle"
                  font-size="9" class="axis-label">{{ pt.label.slice(-5) }}</text>
            <text v-if="trendPointCoords.length" :x="trendPointCoords[trendPointCoords.length-1].x"
                  :y="trendPointCoords[trendPointCoords.length-1].y - 8"
                  text-anchor="middle" font-size="11" font-weight="600" class="last-val"
            >{{ trendLastVal }}</text>
          </svg>
        </div>
      </details>
    </template>

    <!-- 每天自动推日报：这是设置，不是每天要看的数据，放页面最底（2026-12-05 收口） -->
    <div v-if="!loading" class="auto-push">
      <span class="ap-title">每天自动推日报到 Telegram</span>
      <label class="ap-switch">
        <input type="checkbox" :checked="autoPushEnabled" @change="onToggleAutoPush($event)" />
        <span>{{ autoPushEnabled ? '开' : '关' }}</span>
      </label>
      <input
        class="ap-time"
        type="time"
        :value="autoPushTime"
        :disabled="!autoPushEnabled"
        @change="onChangeAutoPushTime($event)"
      />
      <span class="ap-hint">{{ autoPushHint }}</span>
      <span v-if="autoPushErr" class="ap-err">{{ autoPushErr }}</span>
    </div>

    <!-- 推给 Telegram 的那段文案：标题 / 分隔线 / 指标简称，原来是写死在代码里的（2026-12-17） -->
    <details v-if="!loading" class="tmpl-box">
      <summary>推送到 Telegram 的文案</summary>
      <div class="tmpl-body">
        <label class="tmpl-row">
          <span class="tmpl-k">标题</span>
          <input class="tmpl-input" v-model="tpl.title" />
          <span class="tmpl-tip">{brand} {date} {time}</span>
        </label>
        <label class="tmpl-row">
          <span class="tmpl-k">分隔线</span>
          <input class="tmpl-input" v-model="tpl.divider" />
        </label>
        <label class="tmpl-row">
          <span class="tmpl-k">账号行</span>
          <input class="tmpl-input" v-model="tpl.accountLine" />
          <span class="tmpl-tip">{account} {username}</span>
        </label>
        <label class="tmpl-row">
          <span class="tmpl-k">指标之间</span>
          <input class="tmpl-input" v-model="tpl.metricJoin" />
        </label>
        <div class="tmpl-labels">
          <label v-for="k in tmplMetricKeys" :key="k" class="tmpl-lab">
            <span>{{ tmplMetricNames[k] }}</span>
            <input class="tmpl-input" v-model="tpl.metricLabels[k]" />
          </label>
        </div>
        <div class="tmpl-ops">
          <button class="x-mini" :disabled="tmplSaving" @click="saveTmpl">{{ tmplSaving ? '保存中…' : '保存' }}</button>
          <button class="x-mini" @click="resetTmpl">恢复默认</button>
          <span v-if="tmplMsg" class="tmpl-msg">{{ tmplMsg }}</span>
        </div>
      </div>
    </details>
  </div>
</template>

<script setup>
import { ref, computed, onMounted } from 'vue'
import { PLATFORM_NAMES as platformNames, METRIC_LABELS as metricLabels, formatNum as fmt, diffFmt as dFmt } from '../constants.js'
import { envNameOf } from '../platforms.js'
import { DEFAULT_REPORT_TEMPLATE, REPORT_METRIC_KEYS, REPORT_METRIC_NAMES, normalizeReportTemplate } from '../../report-template-defaults.js'

const loading = ref(true)
const data = ref(null)

// ===== 每天自动推日报（2026-12-01）=====
// 判断逻辑在主进程（src/daily-report-push.js），这里只是开关 + 时间。
// saveConfig 是整份覆盖，所以必须先读全量再改 dailyReport 一项，别把别的配置抹了。
const autoPushEnabled = ref(false)
const autoPushTime = ref('22:30')
const autoPushErr = ref('')
const autoPushHint = computed(() => {
  if (typeof window === 'undefined' || !window.xnowpost) return '浏览器预览模式：开关不生效'
  if (!autoPushEnabled.value) return '关着：要自己点「推送 TG」'
  return `开着：每天 ${autoPushTime.value} 自动推（软件要一直开着，电脑别关机）`
})

async function loadAutoPush() {
  const api = window.xnowpost
  if (!api || typeof api.getConfig !== 'function') return
  try {
    const cfg = (await api.getConfig()) || {}
    const d = cfg.dailyReport || {}
    autoPushEnabled.value = d.enabled === true
    autoPushTime.value = (typeof d.time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(d.time)) ? d.time : '22:30'
  } catch (e) {
    autoPushErr.value = `读不到配置：${(e && e.message) || e}`
  }
}

async function saveAutoPush() {
  const api = window.xnowpost
  if (!api || typeof api.saveConfig !== 'function') return
  autoPushErr.value = ''
  try {
    const raw = (await api.getConfig()) || {}
    // 主进程下发的派生字段不是用户配置：整份回传会把它们写进 user.json（2026-12-17 复审 P2）
    const cfg = Object.fromEntries(
      Object.entries(raw).filter(([k]) => !/^has[A-Z]/.test(k)
        && !['appVersion', 'marketDefaults', 'brandDefaults', 'strategyDefaults'].includes(k)),
    )
    cfg.dailyReport = { ...(cfg.dailyReport || {}), enabled: autoPushEnabled.value === true, time: autoPushTime.value || '22:30' }
    const r = await api.saveConfig(cfg)
    if (r && r.ok === false) autoPushErr.value = r.message || '保存失败'
  } catch (e) {
    autoPushErr.value = `保存失败：${(e && e.message) || e}`
  }
}

function onToggleAutoPush(ev) {
  autoPushEnabled.value = Boolean(ev && ev.target && ev.target.checked)
  saveAutoPush()
}

function onChangeAutoPushTime(ev) {
  const v = String((ev && ev.target && ev.target.value) || '')
  if (/^([01]\d|2[0-3]):[0-5]\d$/.test(v)) autoPushTime.value = v
  saveAutoPush()
}

// ===== 推 TG 的文案模板（2026-12-17）=====
// 存在 <数据目录>/config/report-template.json，主进程渲染日报时读它（src/report-template.js）
const tpl = ref(normalizeReportTemplate(DEFAULT_REPORT_TEMPLATE))
const tmplMetricKeys = REPORT_METRIC_KEYS
const tmplMetricNames = REPORT_METRIC_NAMES
const tmplSaving = ref(false)
const tmplMsg = ref('')

async function loadTmpl() {
  try {
    const r = await window.xnowpost?.getReportTemplate?.()
    if (r) tpl.value = normalizeReportTemplate(r)
  } catch (_) {}
}

async function saveTmpl() {
  if (typeof window.xnowpost?.saveReportTemplate !== 'function') {
    tmplMsg.value = '浏览器预览模式：存不了'
    return
  }
  tmplSaving.value = true
  tmplMsg.value = ''
  try {
    // Vue 的响应式代理直接送 IPC 会抛 could not be cloned，先转成纯对象
    const plain = JSON.parse(JSON.stringify(tpl.value))
    const r = await window.xnowpost.saveReportTemplate(plain)
    tmplMsg.value = r && r.ok === false ? (r.message || '保存失败') : '已保存'
  } catch (e) {
    tmplMsg.value = '保存失败：' + ((e && e.message) || e)
  } finally {
    tmplSaving.value = false
  }
}

function resetTmpl() {
  tpl.value = normalizeReportTemplate(DEFAULT_REPORT_TEMPLATE)
  tmplMsg.value = '已恢复成出厂文案（要点保存才生效）'
}
const curIdx = ref(0)
const pushing = ref(false)

// --- 2026-12-10 重写：KPI 汇总行整块删掉 ---
// 原来首屏是一排「总粉丝 / 总播放 / 总点赞」，那是把 22 个号全部相加。
// 做矩阵的人看这个数没有决策价值：一个号废了，总量还是那么大，看不出是谁出问题。
// 现在首屏改成「22 个号里几个有数据」，见下方 verdict / healthRows。

// diff 字符串（箭头+绝对值）
function diffStr(c, p) {
  if (p === undefined) return '-'
  return (c >= p ? '↑' : '↓') + dFmt(c, p)
}

// --- 账号相关 ---
// 这天有数据的账号 + 配置里的全部账号（并集、按名字排序）：
// 只有把"没采到的号"也列出来，用户才知道 10 个号里谁有数据、谁没有
const accountNames = computed(() => {
  if (!data.value) return []
  const set = new Set(Object.keys(data.value.accounts || {}))
  for (const a of (data.value.configAccounts || [])) {
    if (a && a.name) set.add(a.name)
  }
  return [...set].sort((a, b) => String(a).localeCompare(String(b), 'zh-CN', { numeric: true }))
})

function emptyReason(acc) {
  const e = data.value?.collect || data.value?.collectToday
  if (!e) return '这天没有这个账号的采集记录（可能那天没跑采集）。'
  // 逐号原因优先：以前只有一个"第一条失败原因"，10 个号共用一句话，
  // 谁都看不出自己那个号到底怎么了（2026-11-07）。
  const f = (e.failures || []).find((x) => String(x.account) === String(acc))
  if (f && f.reason) {
    // 2026-12-05：unrendered = 分析页只出了导航条（页面没加载完），跟"账号没数据"是两件事，
    // 以前都写"数据不足"，把人指去换号。
    if (f.unrendered) return '这个号没采到：分析页只出了导航条（页面没加载完，不是账号没数据），单独重采一次通常就好。'
    return f.insufficient
      ? `这个号数据不足：${f.reason}`
      : `这个号这一轮没采到：${f.reason}`
  }
  if (e.insufficient) return '这天这个账号没采到数据：TikTok 分析页只返回「--」占位（还没有可统计的播放/粉丝）。'
  return `这天这个账号没采到数据（${e.reason || '未解析到指标'}）。`
}

/** 某格「—」的 tooltip：能分清"整号没采到"和"这个号采到了、只是这一项缺" */
function emptyTitle(row, metric) {
  const miss = missOf(row.accName, row.platform)
  if (miss.includes(metric)) {
    return `这一轮这个号缺「${metricLabels[metric] || metric}」（其余项采到了，点右边「重采」可以单独补）`
  }
  return row.pd ? '这天没采到这项' : emptyReason(row.accName)
}

// --- 逐号缺失项 ---
// 两个来源，缺一不可：
//  ① 采集证据 collect-*.json 的 accounts[].missing —— 最新一轮采集自己算的（最准）；
//  ② 退回按库里这天的 stats 反推 —— 老证据（v1.9.19 及以前）没有 missing 字段，
//     不退回的话 10 号那种"只拿到主页 3 项"的号在界面上就只是空白「—」，看不出缺了什么。
// 只在这行**有数据**时才反推：整号没采到（stats 空）不该说"缺 7 项"，那是另一码事（红条会说）。
/**
 * 每个平台**自己能采到**的指标（2026-12-10 老板：「日报这里平台也没有分类」+「Ins 全部显示没数据」）。
 *
 * 事故：以前一套 REQUIRED_METRICS 通吃三个平台，而 Instagram 主页只公开
 * 粉丝 / 关注 / 帖子（scrapers/instagram.js:14-16），永远拿不到播放、转发、主页访问。
 * 结果：12-10 下午 5 个 Ins 号明明都采到了 5 项（`📊 顺手采到 INS01 的数据：5 项`），
 * 表格照样标黄「缺播放、点赞、转发、主页访问、总获赞」—— 老板看成「最新资料没同步」。
 * 口径必须跟各 scraper 的实际产出一致，否则采到了也显示成没采到。
 */
const REQUIRED_BY_PLATFORM = {
  // 与 src/collector/result.js:12-17 的 REQUIRED_METRICS 对齐（5 项）。
  // shares / profile_views 2026-11-15 已从必需项降级为 OPTIONAL（result.js:27-37：
  // 分析页明明渲染了这两项，但 extractMetrics 的置信度投票会把它们筛掉，
  // 14 天里 7 轮每轮 11 个号全报"缺 2 项"，界面一片橙）。这里再算必需项等于把那个假黄搬回来。
  tiktok: ['views', 'likes', 'followers', 'following', 'total_likes'],
  instagram: ['followers', 'following', 'posts'],
  youtube: ['followers', 'views', 'likes'],
}
/** 平台不认识时只要求粉丝数（任何平台都该给这一项，不至于误报一大串缺项） */
const REQUIRED_FALLBACK = ['followers']

function requiredOf(platform) {
  return REQUIRED_BY_PLATFORM[String(platform || '').toLowerCase()] || REQUIRED_FALLBACK
}

const missingByAcc = computed(() => {
  const e = data.value?.collect || data.value?.collectToday
  const map = {}
  for (const a of (e?.accounts || [])) {
    if (a && a.account) map[String(a.account)] = Array.isArray(a.missing) ? a.missing : []
  }
  return map
})
function missOf(acc, platform) {
  const key = String(acc)
  const p = String(platform || '').toLowerCase()
  // 优先按库里这天的数据算 —— 表格显示的数字就是库里的，缺哪列一眼可推，界面自洽。
  // （证据 collect-*.json 里 v1.9.19 以前没有 missing 字段，只信证据的话
  //   10 号那种"只拿到主页 3 项"的号永远标不出缺口，2026-11-07 实测踩到。）
  const stats = data.value?.accounts?.[key]?.[p]?.stats
  if (stats && Object.keys(stats).length) {
    return requiredOf(p).filter((m) => typeof stats[m] !== 'number')
  }
  // 库里这行没数据 → 再看证据：当天更晚一次重采的结论比库里更即时
  const fromEvidence = missingByAcc.value[key]
  return Array.isArray(fromEvidence) ? fromEvidence : []
}

// --- 单号重采 ---
// 为什么放在这一页：用户看的就是这张表，"哪个号缺了什么"只有在这能直接看见。
// 以前要补一个号得去「定时 → 采集面板 → 展开 → 勾一个号 → 开始采集」，
// 而那一页同时被 10 个号的全量采集占着 —— 等于为了补一列要去排一次全量。
const recollecting = ref('')
const recollectMsg = ref('')
const recollectKind = ref('info')

async function recollect(acc, platform) {
  if (recollecting.value) return
  if (typeof window.xnowpost?.runCollect !== 'function') {
    recollectKind.value = 'err'
    recollectMsg.value = '当前版本没有接上采集接口（preload 里缺 runCollect），请重新安装'
    return
  }
  const name = String(acc)
  recollecting.value = name
  recollectKind.value = 'info'
  recollectMsg.value = `正在重采 ${displayName(name, platform)}…（只开这一个号的环境，约 30–60 秒）`
  try {
    // 必须传纯数组（Vue 响应式代理直接送 IPC 会抛 could not be cloned）
    const r = await window.xnowpost.runCollect([name])
    if (r && r.ok) {
      recollectKind.value = 'ok'
      recollectMsg.value = `${displayName(name, platform)} 重采完成，正在刷新表格…`
      await load(data.value?.date, true)
      recollectMsg.value = `${displayName(name, platform)} 重采完成`
    } else {
      recollectKind.value = 'err'
      recollectMsg.value = `${displayName(name, platform)} 重采失败：${(r && r.message) || '未知原因'}（详见「日志」页）`
    }
  } catch (e) {
    recollectKind.value = 'err'
    recollectMsg.value = `重采没能启动：${e && e.message ? e.message : e}`
  } finally {
    recollecting.value = ''
  }
}

function accountMeta(acc) {
  return data.value?.accountMeta?.[acc] || null
}
/** 这个号属于哪个平台（displayName 没拿到 platform 时反查一次） */
function platformOfAcc(accName) {
  // 先看配置（accountMeta 由 electron/main.js:9715 从 config 的 accounts 建，恒有 platform）
  const meta = data.value?.accountMeta?.[accName]
  if (meta?.platform) return String(meta.platform).toLowerCase()
  // 兜底：翻这天有数据的平台桶
  const all = data.value?.accounts || {}
  for (const [pf, m] of Object.entries(all)) {
    if (m && typeof m === 'object' && m[accName]) return pf
  }
  return ''
}
// 显示名带平台前缀（2026-12-06 老板口径「TK02 都这样带前缀」），只改显示
/**
 * 这个号最后一次被采到的时间（老板 2026-12-10 21:52 要「最新采集时间点显示在表格里」）。
 *
 * 来源只认采集证据 `output/<日期>/collect-*.json` 里的 atLocal，不拿库里的 date 顶替：
 * daily_stats 只有天粒度（src/db.js:168-177 没有时间戳列），拿 date 充数等于每格都写「今天」，
 * 看着像采到了其实什么都说明不了。
 *
 * 匹配顺序（证据 key 是「账号|平台」，见 electron/main.js:9572）：
 *   ① 账号+平台都对得上 —— 正常情况
 *   ② 只有账号、平台空 —— v1.9.19 及以前的老证据没有 platform 字段
 *   ③ 本轮失败名单里的同号（它确实被采过，只是没采到）—— 时间照样是真的
 * 拿不到就返回空，界面显示「—」，不编时间。
 */
function rowAt(row) {
  const ev = data.value && data.value.collect
  if (!ev) return ''
  const acc = String(row.accName || '')
  if (!acc) return ''
  const p = String(row.platform || '').toLowerCase()
  const list = Array.isArray(ev.accounts) ? ev.accounts : []
  const hit =
    list.find((a) => String(a.account) === acc && String(a.platform || '').toLowerCase() === p) ||
    list.find((a) => String(a.account) === acc && !a.platform)
  if (hit && hit.at) return String(hit.at)
  const fails = Array.isArray(ev.failures) ? ev.failures : []
  const fl = fails.find((f) => String(f.account) === acc && (!f.platform || String(f.platform).toLowerCase() === p))
  if (fl && fl.at) return String(fl.at)
  // 逐号时间拿不到时退回整轮采集时间（就是页头那个值）：
  // 它是真实的采集时间，只是粒度是「整轮」，比整列空着好看也更有用
  return String((data.value && data.value.collectedAt) || '')
}

/** 只留 时:分（表格一格放不下完整日期），完整时间在 title 里 */
function timeShort(t) {
  const m = /(\d{1,2}:\d{2})/.exec(String(t || ''))
  return m ? m[1] : ''
}

function displayName(acc, platform) {
  if (acc === 'default') return '默认'
  return envNameOf({ name: acc, platform: platform || platformOfAcc(acc) })
}
function openProfile(acc) {
  const meta = accountMeta(acc)
  if (meta?.profileUrl) window.xnowpost.openExternal(meta.profileUrl)
}

// 每个账号+平台唯一 key 用于缓存最大值的引用
// 2026-12-10 重写：指标列固定只放 4 个（粉丝/播放/点赞/总获赞）。
// 原来 6 列自适应 → 加上状态灯和「它怎么了」之后横向挤爆，原因列只剩一个字宽，
// 而「它怎么了」正是这页最该看的东西。少放两列，换回能读的原因。
/**
 * 每个平台固定看这几列。
 * 不再取「所有平台出现过的列的并集」—— 那样 Instagram 组里会硬塞进
 * 播放 / 转发 / 主页访问三列，每格都是「—」，看着像没采到。
 */
const PREFERRED_BY_PLATFORM = {
  tiktok: ['followers', 'views', 'likes', 'total_likes'],
  instagram: ['followers', 'following', 'posts', 'likes'],
  youtube: ['followers', 'views', 'likes', 'comments'],
}
function metricsOf(platform) {
  const p = String(platform || '').toLowerCase()
  return PREFERRED_BY_PLATFORM[p] || ['followers', 'views', 'likes']
}

// 表格数据：账号 × 平台 一行；这天没采到数据的号也要出一行（否则用户以为"只能看一个号"）
const acRows = computed(() => {
  const rows = []
  for (const acc of accountNames.value) {
    const platforms = data.value?.accounts?.[acc] || {}
    const names = Object.keys(platforms)
    if (!names.length) {
      // 这天这个号没采到数据 → 平台只能从配置里取（accountMeta.platform，见 electron/main.js:9715）。
      // 以前写死 'tiktok'：按平台分组后，所有没采到数的 Instagram / YouTube 号会全落进 TikTok 组，
      // 分组就白做了（复审 2026-12-10 指出）。
      const meta = data.value?.accountMeta?.[acc]
      rows.push({ accName: acc, platform: String(meta?.platform || 'tiktok').toLowerCase(), pd: null })
    } else {
      for (const platform of names) rows.push({ accName: acc, platform, pd: platforms[platform] })
    }
  }
  return rows
})

function dCls(c, p) { return c >= p ? 'up' : 'dn' }

// --- 2026-12-10 新增：把「这个号现在到底行不行」算成一个状态灯 ---
// 判定只看两件事，都来自真实采集结果，不做任何推测：
//   ① 库里这天有没有这个号的数字（没有 = 没采到 / 没跑）
//   ② 采到了数字，必需项齐不齐（missOf）
// 「0」是合法数据不参与判定 —— 播放 0 和没采到是两码事（result.js 注释：0 播放是真话）。
function healthOf(row) {
  if (!row.pd || !row.pd.stats || !Object.keys(row.pd.stats).length) {
    return { tone: 'bad', reason: emptyReason(row.accName) }
  }
  const miss = missOf(row.accName, row.platform)
  if (miss.length) {
    return {
      tone: 'warn',
      reason: '缺 ' + miss.map((m) => metricLabels[m] || m).join('、') + '（其余采到了，可点重采单独补）',
    }
  }
  return { tone: 'ok', reason: '' }
}

function healthLabel(tone) {
  if (tone === 'ok') return '这天数据齐的'
  if (tone === 'warn') return '采到了，但有项没采全'
  return '这天没采到这个号的数据'
}

// 表格按「红 → 黄 → 绿」排：出问题的号永远在最上面，不用往下翻
/** 平台顺序固定：TikTok → Instagram → YouTube，其它平台排最后 */
const PLATFORM_ORDER = ['tiktok', 'instagram', 'youtube']

/**
 * 按平台分组的表格数据。
 * 2026-12-10 老板：「日报这里平台也没有分类」—— 以前 22 个号混在一张表里按账号排，
 * 红黄绿到处穿插，看不出「哪个平台今天怎么样」。现在一个平台一段。
 */
const platformGroups = computed(() => {
  const weight = { bad: 0, warn: 1, ok: 2 }
  const map = new Map()
  for (const row of acRows.value) {
    const p = String(row.platform || 'tiktok').toLowerCase()
    if (!map.has(p)) map.set(p, [])
    map.get(p).push({ ...row, platform: p, health: healthOf({ ...row, platform: p }) })
  }
  const keys = [...map.keys()].sort((a, b) => {
    const ia = PLATFORM_ORDER.indexOf(a)
    const ib = PLATFORM_ORDER.indexOf(b)
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib)
  })
  return keys.map((p) => {
    // 组内仍然「红 → 黄 → 绿」：出问题的号永远在组里最上面
    const rows = map.get(p).sort((a, b) => weight[a.health.tone] - weight[b.health.tone])
    const count = (t) => rows.filter((r) => r.health.tone === t).length
    return {
      platform: p,
      name: platformNames[p] || p,
      rows,
      metrics: metricsOf(p),
      ok: count('ok'),
      warn: count('warn'),
      bad: count('bad'),
    }
  })
})

/** 摊平：首屏那句结论仍按"所有号"算，不分平台 */
const healthRows = computed(() => platformGroups.value.flatMap((g) => g.rows))

// --- 2026-12-10 新增：首屏一句话结论（替代原来的 KPI 汇总行）---
const verdict = computed(() => {
  const rows = healthRows.value
  const total = rows.length
  const bad = rows.filter((r) => r.health.tone === 'bad').length
  const warn = rows.filter((r) => r.health.tone === 'warn').length
  const alive = total - bad
  const c = data.value?.collect
  let hint = ''
  if (!total) hint = '配置里还没有账号'
  else if (!alive) hint = '这天一个号的数据都没拿到 —— 看下面「它怎么了」那列'
  else if (bad) hint = '没采到的号在表格最上面，红色那几行'
  else if (warn) hint = '黄色那几行是采到了但没采全，点「重采」可以单独补'
  else hint = '全部齐全'
  if (c && c.lastAt) hint += ` · 最后一轮采集 ${c.lastAt}`
  return {
    total,
    alive,
    warn,
    bad,
    tone: bad ? 'bad' : warn ? 'warn' : 'ok',
    hint,
  }
})

// --- 采集状态提示 ---
// 为什么要这段：2026-10-19 那轮采集 10 个号全部只拿到「--」，界面却仍显示上一版数据 +
// 今天的时间戳，看起来像"今天的数据"。现在把"这天到底采到没有"直接写在页面上。
const collectWarn = computed(() => {
  const d = data.value
  if (!d) return null
  const day = d.date || ''
  const c = d.collect
  const today = d.collectToday
  const isLatest = (d.availableDates || []).length ? d.availableDates[0] === day : true
  /**
   * 分母必须用「配置里的账号数」，不能只用证据里的 `total`。
   *
   * 2026-12-10 老板按页头判断「为什么最新的资料没同步」：那天数据其实是养号/发布
   * 顺手采的，证据只有那几个号 → 页头写「采集完成 1/22」（旧证据）或「5/5」（只有即时采集时），
   * 而下面表格 22 行全绿。分母换成全部账号数，「22 个号里今天采到了几个」就说得清了。
   *
   * ⚠️ 只在看「今天」时这么干（复审指出）：配置里的账号数是**现在**的，
   * 拿它当历史某天的分母，加过号之后那天的 22/22 会被算成 22/25 并弹出「没采到的」蓝条 ——
   * 历史该按当时那一轮自己的 total 说。
   */
  const isToday = !d.today || day === d.today
  const cfgTotal = isToday && Array.isArray(d.configAccounts) ? d.configAccounts.length : 0
  const denom = (n) => Math.max(Number(n) || 0, cfgTotal || 0)

  // ① 这一天的采集自己有记录：直说
  if (c) {
    if (!c.ok) {
      const none = !denom(c.total) ? '没有可采集的账号' : `${c.collected}/${denom(c.total)} 个账号有数据`
      return {
        tone: 'bad',
        title: `${day} 采集没拿到数据（${none}）`,
        hint: (c.notFull ?? c.insufficient)
          ? 'TikTok 分析页只返回「--」占位：这些账号还没有可统计的播放/粉丝数据，不是采集器坏了。下方展示的是这天已有的记录。'
          : `原因：${c.reason || '未解析到指标'}。下方展示的是这天已有的记录。`,
      }
    }
    if (c.collected < denom(c.total)) {
      // 2026-12-05：把"分析页只出导航条"从"没数据"里拆出来说清楚，否则用户以为是账号的问题
      const unrendered = Number(c.unrendered) || 0
      const extra = unrendered > 0
        ? `；其中 ${unrendered} 个号是分析页只出了导航条（页面没加载完，不是账号没数据），单独重采即可`
        : ''
      return {
        tone: 'info',
        title: `${day} 采集完成 ${c.collected}/${denom(c.total)} 个账号${c.lastAt || c.at ? `（${c.lastAt || c.at}）` : ''}`,
        hint: `没采到的：${c.reason || '部分账号无数据'}${extra}`,
      }
    }
    // 全部入库了，但只有主页数字（分析页仍是「--」）也要说，否则用户以为播放/点赞真的是 0
    // notFull = 数据不足 + 只拿到主页数字（老证据没有这个字段就退回 insufficient）
    const notFull = c.notFull ?? c.insufficient
    if (notFull > 0) {
      return {
        tone: 'info',
        title: `${day} 采集完成 ${c.collected}/${denom(c.total)} 个账号${c.lastAt || c.at ? `（${c.lastAt || c.at}）` : ''}`,
        hint: `其中 ${notFull} 个号只拿到主页的粉丝/关注/获赞；播放、点赞、评论 TikTok 仍返回「--」（这些号还没有播放数据）。`,
      }
    }
    return null
  }

  // ② 看的是历史日期（这页没有当天采集记录），但今天那轮采集失败了：这最容易被误读成"今天的数据"
  if (today && !today.ok && isLatest) {
    return {
      tone: 'bad',
      title: `今天（${d.today || '今天'}）${today.at ? today.at.slice(-8) : ''} 的采集没拿到数据：${today.collected}/${denom(today.total)} 个账号有数据`,
      hint: `所以这一页显示的是 ${day}（最近一次有数据的一天）的记录。${(today.notFull ?? today.insufficient) ? 'TikTok 分析页只返回「--」占位，这些账号还没有可统计的数据。' : `原因：${today.reason || '未解析到指标'}。`}`,
    }
  }
  return null
})

// --- 趋势 ---
const trendData = ref(null)
const activeTrend = ref('')
const trendDays = ref(7)
const chartW = 600, chartH = 200, padL = 40, padR = 20, padT = 30, padB = 30

const trendKeys = computed(() => trendData.value ? Object.keys(trendData.value) : [])

function metricLabel(m) { return metricLabels[m] || m }

/**
 * 图例只列「当前这份日报里的账号」的指标，并且必须带账号名前缀。
 * 旧的图例文字是 `平台·指标`（如 `tiktok·播放`），8 个号 × 多个指标会渲染出一排
 * 长得一模一样的 chip，用户根本分不清点的是哪个号（2026-10-19 用户反馈"看不懂"）。
 */
const trendOptions = computed(() => {
  const t = trendData.value
  if (!t) return []
  const accs = new Set(Object.keys(data.value?.accounts || {}))
  return Object.keys(t)
    .map((key) => {
      const s = t[key]
      return { key, account: s.account, platform: s.platform, metric: s.metric }
    })
    .filter((o) => !accs.size || accs.has(o.account))
    .map((o) => ({ ...o, label: `${o.account} · ${metricLabel(o.metric)}` }))
    .sort((a, b) => a.account.localeCompare(b.account) || a.metric.localeCompare(b.metric))
})

// 横轴范围（真实日历天，取自接口返回的 dates）
const trendRange = computed(() => {
  const s = trendData.value?.[activeTrend.value]
  if (!s || !s.dates?.length) return ''
  const a = s.dates[0], b = s.dates[s.dates.length - 1]
  return a === b ? a : `${a} ~ ${b}`
})

// 最近一个"有数字"的日期（横轴右端是今天，今天没数据时要说明白）
const trendLatest = computed(() => {
  const s = trendData.value?.[activeTrend.value]
  if (!s) return ''
  for (let i = s.values.length - 1; i >= 0; i--) {
    if (s.values[i] !== null) return s.dates[i]
  }
  return ''
})

function trendXY(s) {
  const vals = s.values
  const defined = vals.filter((v) => v !== null)
  const max = Math.max(...defined, 1)
  const min = Math.min(...defined, 0)
  const range = max - min || 1
  const stepX = (chartW - padL - padR) / Math.max(vals.length - 1, 1)
  return (v, i) => ({
    x: padL + i * stepX,
    y: padT + (chartH - padT - padB) * (1 - (v - min) / range),
  })
}

/**
 * 折线要按「连续有数据的天」分段：旧实现把 null 过滤掉再连成一条线，
 * 于是 2026-07-22 和 2026-10-18（中间隔了 3 个月）被连成一条水平线，
 * 看着像"这 7 天都是 0"（用户实际就是这么误解的）。
 */
const trendSegments = computed(() => {
  const s = trendData.value?.[activeTrend.value]
  if (!s) return []
  const xy = trendXY(s)
  const segs = []
  let cur = []
  s.values.forEach((v, i) => {
    if (v === null) {
      if (cur.length > 1) segs.push(cur.join(' '))
      cur = []
      return
    }
    const p = xy(v, i)
    cur.push(`${p.x},${p.y}`)
  })
  if (cur.length > 1) segs.push(cur.join(' '))
  return segs
})

const trendPointCoords = computed(() => {
  const s = trendData.value?.[activeTrend.value]
  if (!s) return []
  const xy = trendXY(s)
  return s.values.map((v, i) => {
    if (v === null) return null
    const p = xy(v, i)
    return { x: p.x, y: p.y, label: s.dates[i], value: v }
  }).filter(Boolean)
})

const trendLastVal = computed(() => {
  const pts = trendPointCoords.value
  if (!pts.length) return ''
  const v = pts[pts.length - 1].value
  return v >= 10000 ? (v / 10000).toFixed(1) + '万' : v >= 1000 ? (v / 1000).toFixed(1) + 'K' : String(v)
})

async function loadTrend(days) {
  try {
    trendData.value = await window.xnowpost.getTrend(days || 7)
    // 默认选中「当前日报里第一个账号的第一项」，不是 blindly 取第一个 key
    if (trendOptions.value.length) activeTrend.value = trendOptions.value[0].key
  } catch (_) {}
}

// --- 日报缓存 ---
const reportCache = new Map()

// --- 发布侧结果（2026-10-19 P0-3）---
// 数据型日报在账号没数据时全是「—」，但"今天发了 N 条、失败 M 条"永远是实话。
const publishDay = ref(null)
async function loadPublishDay(date) {
  try {
    publishDay.value = await window.xnowpost.getPublishDay(date || '')
  } catch (_) {
    publishDay.value = null
  }
}

// 最近一次生成的花费（cost:latest）。只取一次，切日期不重取 —— 它不随日期变。
const lastCost = ref('')
let costLoaded = false
async function loadCostOnce() {
  if (costLoaded) return
  costLoaded = true
  try {
    const c = await window.xnowpost.getLatestCost()
    const total = Number(c?.total ?? c?.cost?.total ?? NaN)
    lastCost.value = Number.isFinite(total) && total > 0 ? total.toFixed(2) : ''
  } catch (_) { lastCost.value = '' }
}
async function load(date, force = false) {
  loading.value = true
  try {
    const cacheKey = date || '__latest'
    // force = 用户点了「刷新」：必须先清掉缓存，否则会直接命中旧数据返回（P2-7 空操作）
    if (force) {
      reportCache.delete(cacheKey)
      reportCache.delete('__latest')
      if (date) reportCache.delete(date)
    }
    loadPublishDay(date)
    loadCostOnce()
    if (!force && reportCache.has(cacheKey)) {
      data.value = reportCache.get(cacheKey)
      if (data.value) {
        curIdx.value = data.value.availableDates.indexOf(data.value.date)
        if (curIdx.value < 0) curIdx.value = 0
      }
      loading.value = false
      return
    }
    // 2026-12-01：浏览器预览（没有 preload 桥）时别抛 undefined 报错，按「没有数据」处理
    if (!window.xnowpost || typeof window.xnowpost.getDailyReport !== 'function') {
      data.value = null
      loading.value = false
      return
    }
    const r = await window.xnowpost.getDailyReport(date)
    data.value = r
    if (r) {
      reportCache.set(cacheKey, r)
      if (cacheKey !== r.date) reportCache.set(r.date, r)
      curIdx.value = r.availableDates.indexOf(r.date)
      if (curIdx.value < 0) curIdx.value = 0
    }
  } catch (e) {
    console.error('加载日报失败:', e)
    data.value = null
  } finally { loading.value = false }
}

function prevDate() {
  if (!data.value || curIdx.value <= 0) return
  load(data.value.availableDates[curIdx.value - 1])
}
function nextDate() {
  if (!data.value || curIdx.value >= data.value.availableDates.length - 1) return
  load(data.value.availableDates[curIdx.value + 1])
}
// 刷新：强制绕过缓存重新拉取当前日期
function handleRefresh() { if (data.value) load(data.value.date, true) }
async function handlePush() {
  if (!data.value) return
  pushing.value = true
  try {
    const r = await window.xnowpost.pushReport(data.value.date)
    if (!r.ok && r.message) console.error('推送失败:', r.message)
  } catch (e) { console.error('推送调用失败:', e)
  } finally { pushing.value = false }
}

async function handleExport() {
  if (!data.value) return
  const rows = [['date', 'account', 'platform', 'metric', 'value']]
  for (const [acc, platforms] of Object.entries(data.value.accounts)) {
    for (const [plat, pd] of Object.entries(platforms)) {
      for (const [metric, value] of Object.entries(pd.stats)) {
        rows.push([data.value.date, acc, plat, metric, value])
      }
    }
  }
  const csv = rows.map(r => r.join(',')).join('\n')
  try {
    await window.xnowpost.exportCsv(csv, `report-${data.value.date}.csv`)
  } catch (e) { console.error('导出失败:', e) }
}

// 初始化：日报 + 趋势（趋势原先定义了 loadTrend 却从未调用，图表永远不显示）
onMounted(() => {
  loadAutoPush()    // 自动推日报的开关状态
  loadTmpl()        // 推 TG 的文案模板
  load()
  loadTrend(trendDays.value)
})
</script>


<style scoped>
/*
  2026-12-13 重构（设计契约版）：
  ① 顶部指标只留 4 个 .x-stat（有数据 / 缺项 / 没采到 / 总数），原来那行「N / M 个号」的
     结论条只保留判断口径文字；
  ② 报表块统一 .x-card，表头、行高、hover、选中态全部交给 theme.css 全局规则；
  ③ 颜色全部走变量 —— 原来这一页 17 处 hex + 8 处 rgba（.dot 的绿黄、verdict 的橙绿边、
     行底色、钉住列的投影、图表色）已清零；
  ④ 数字列一律 tabular-nums。
*/
.report-page { display: flex; flex-direction: column; gap: 12px; padding-bottom: 8px; }

/* ── 日期切换（独立控件，不与操作按钮混排）──────────────────── */
.date-nav {
  display: inline-flex; align-items: center;
  height: var(--ctl-h); padding: 0 2px;
  background: var(--field-bg);
  border: 1px solid var(--border-strong);
  border-radius: var(--r-sm);
  flex: 0 0 auto;
}
.dnv {
  width: 22px; height: 22px; padding: 0;
  display: inline-flex; align-items: center; justify-content: center;
  background: none; border: 0; border-radius: 4px;
  color: var(--text-2); font-size: 14px; line-height: 1;
  cursor: pointer;
  transition: background var(--dur-1) var(--ease), color var(--dur-1) var(--ease);
}
.dnv:hover:not(:disabled) { background: var(--ctl-bg-hover); color: var(--text); }
.dnv:disabled { opacity: 0.3; cursor: default; }
.date-label {
  font-size: var(--fs-callout); font-weight: 500; color: var(--text);
  min-width: 84px; text-align: center;
  font-variant-numeric: tabular-nums;
}

/* ── 加载 ───────────────────────────────────────────────────── */
.loading-box {
  display: flex; align-items: center; justify-content: center; gap: 8px;
  padding: 32px 0; color: var(--text-3); font-size: var(--fs-body);
}
.loading-spinner {
  width: 14px; height: 14px;
  border: 2px solid var(--border-strong);
  border-top-color: var(--text-2);
  border-radius: 50%;
  animation: spin 0.6s linear infinite;
}
@keyframes spin { to { transform: rotate(360deg); } }

/* ── 顶部指标：最多 4 个 .x-stat（数字等宽由 .x-stat-val 提供） ── */
.stat-row {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
}
@media (max-width: 760px) {
  .stat-row { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}

/* 一句话判断口径：只留一条细的说明条，数字已经在上面四张卡里 */
.verdict {
  display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
  padding: 8px 12px;
  border: 1px solid var(--border);
  border-left-width: 3px;
  border-radius: var(--r-md);
  background: var(--surface);
  font-size: var(--fs-callout);
}
.verdict.tone-ok { border-left-color: var(--ok); }
.verdict.tone-warn { border-left-color: var(--warn); }
.verdict.tone-bad { border-left-color: var(--danger); }
.vd-hint { color: var(--text-2); font-size: var(--fs-callout); }

/* 采集提示条：外观由全局 .x-tip / .x-tip.danger 提供，这里只排内部两行 */
.cw-body { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.cw-title { font-weight: 600; color: var(--text); font-size: var(--fs-callout); }
.cw-hint { color: var(--text-2); font-size: var(--fs-subhead); line-height: 1.6; }

/* ── 账号体检表（卡 + 表，背景/边框/表头/行高都由全局规则给） ── */
.ac-table-wrap { overflow: auto; }
.ac-group + .ac-group { border-top: 1px solid var(--border); }
.ac-group-head {
  display: flex; align-items: center; gap: 8px;
  padding: 10px 12px 8px;
  background: var(--surface);
}
.ag-n { font-size: var(--fs-subhead); color: var(--text-3); }
/* 组状态整组右对齐。别用 :first-of-type —— 组头第一个 span 是平台徽章，
   :first-of-type 会选中它而不是第一个状态徽章，margin-left:auto 永远不生效。 */
.ag-tags { margin-left: auto; display: inline-flex; gap: 6px; align-items: center; }

.ac-card .ac-table { width: 100%; }
.ac-card .ac-table th.num,
.ac-card .ac-table td.num { text-align: right; font-variant-numeric: tabular-nums; }
.ac-card .ac-table td.ac-name { color: var(--text); }
.ac-card .ac-table .muted { color: var(--text-3); }
.ac-card .ac-table .v { color: var(--text); font-weight: 500; }
.ac-card .ac-table .d {
  margin-left: 5px;
  font-size: var(--fs-footnote);
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
}
.ac-card .ac-table .d.up { color: var(--ok); }
.ac-card .ac-table .d.dn { color: var(--danger); }

/* 账号列两行：上面环境名，下面 @用户名（各占一列会把「它怎么了」挤没） */
.an-main { font-weight: 500; line-height: 1.35; color: var(--text); }
.an-user {
  font-size: var(--fs-footnote);
  line-height: 1.35;
  color: var(--text-3);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.an-user span { cursor: pointer; }
.an-user span:hover { color: var(--brand); }

.ac-card .ac-table td.ac-at {
  white-space: nowrap;
  color: var(--text-3);
  font-size: var(--fs-footnote);
  font-variant-numeric: tabular-nums;
}
/* 原因列允许两行：截成「这天这个账号没采到数据（2 个账…」等于没说 */
.ac-why { font-size: var(--fs-subhead); color: var(--text-2); max-width: 190px; }
.ac-why span {
  display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical;
  overflow: hidden; line-height: 1.35; word-break: break-all;
}

/* 行底色只做极轻的语义提示，不抢数字 */
.ac-card tbody tr.row-bad { background: color-mix(in srgb, var(--danger) 7%, transparent); }
.ac-card tbody tr.row-warn { background: color-mix(in srgb, var(--warn) 7%, transparent); }

/* 操作列钉在右侧：账号 × 指标十几列，窄窗口下「重采」会被切到视野外。
   原来用 inset box-shadow 做渐隐（rgba 硬编码），改成一条左边框。 */
.ac-card .ac-table th:last-child,
.ac-card .ac-table td.ac-ops {
  position: sticky; right: 0; z-index: 1;
  background: var(--surface);
  border-left: 1px solid var(--border);
}
.ac-card .ac-table th:last-child { z-index: 3; background: var(--surface-2); }
.ac-card .ac-table td.ac-ops { text-align: right; white-space: nowrap; }
/* 钉住的单元格自带底色会盖住行级 hover，单独补一次 */
.ac-card tbody tr:hover td.ac-ops { background: color-mix(in srgb, var(--surface) 97%, var(--text)); }

.recollect-msg {
  margin: 0; padding: 8px 16px;
  font-size: var(--fs-callout);
  border-top: 1px solid var(--border);
  background: var(--surface-2);
  color: var(--text-2);
}
.recollect-msg.ok { color: var(--ok); }
.recollect-msg.err { color: var(--danger); }

/* ── 「这天发了什么」 ───────────────────────────────────────── */
.pub-list {
  list-style: none; margin: 0;
  padding: 10px 16px 4px;
  display: flex; flex-direction: column; gap: 6px;
}
.pub-list li {
  display: flex; align-items: center; gap: 8px;
  font-size: var(--fs-callout); color: var(--text);
}
.pub-list.is-bad li { color: var(--text-2); }
.pub-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 56%; }
.pub-reason {
  color: var(--text-3); font-size: var(--fs-subhead);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.pub-day .x-tip { margin: 10px 16px 14px; }

/* ── 趋势（默认收起，数据稀疏时它帮不上忙） ────────────────── */
.trend-fold > summary {
  display: flex; align-items: center; gap: 8px;
  padding: 13px 16px;
  cursor: pointer; user-select: none;
  font-size: var(--fs-headline);
  color: var(--text);
  border-bottom: 1px solid transparent;
  transition: color var(--dur-1) var(--ease), border-color var(--dur-1) var(--ease);
}
.trend-fold > summary:hover { color: var(--brand); }
.trend-fold[open] > summary { border-bottom-color: var(--border); }
.tf-note {
  color: var(--text-3);
  font-size: var(--fs-subhead);
  font-weight: 400;
  margin-left: 4px;
}
/* 图例可能非常多（22 个号 × 多项指标），必须换行而不是溢出 */
.trend-tabs {
  display: flex; flex-wrap: wrap; gap: 4px;
  padding: 12px 16px 2px;
  background: transparent;
  border: 0;
}
.trend-chart { padding: 8px 16px 16px; }
.trend-svg { width: 100%; height: auto; display: block; }
/* SVG 属性里写不了 var()，颜色一律走 class */
.trend-svg .grid-line { stroke: var(--border); stroke-width: 1; }
.trend-svg .trend-line { stroke: var(--brand); }
.trend-svg .trend-dot { fill: var(--brand); }
.trend-svg .axis-label { fill: var(--text-3); }
.trend-svg .last-val { fill: var(--text); }

/* ── 页面底部：每天自动推日报（设置项，不占首屏）────────────── */
.auto-push {
  display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
  padding: 12px 16px;
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  background: var(--surface);
  font-size: var(--fs-callout); color: var(--text-2);
}
.ap-title { font-weight: 500; color: var(--text-2); }
.ap-switch { display: inline-flex; align-items: center; gap: 5px; cursor: pointer; }
.ap-switch input {
  width: 14px; height: 14px;
  accent-color: var(--brand-fill);
  cursor: pointer;
}
.ap-time {
  height: var(--ctl-h-sm);
  background: var(--field-bg);
  color: var(--text);
  border: 1px solid var(--border-strong);
  border-radius: var(--r-sm);
  padding: 0 8px;
  font-size: var(--fs-callout);
  font-family: var(--font-ui);
  font-variant-numeric: tabular-nums;
}
.ap-time:disabled { opacity: 0.45; }
.ap-hint { color: var(--text-3); font-size: var(--fs-subhead); }
.ap-err { color: var(--danger); font-size: var(--fs-subhead); }

/* ── 推 TG 的文案模板 ───────────────────────────────────── */
.tmpl-box {
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  background: var(--surface);
}
.tmpl-box > summary {
  padding: 11px 16px;
  cursor: pointer; user-select: none;
  font-size: var(--fs-callout); font-weight: 500;
  color: var(--text-2);
}
.tmpl-box[open] > summary { border-bottom: 1px solid var(--border); }
.tmpl-body { display: flex; flex-direction: column; gap: 8px; padding: 12px 16px 14px; }
.tmpl-row { display: flex; align-items: center; gap: 8px; }
.tmpl-k { width: 68px; flex: 0 0 auto; font-size: var(--fs-subhead); color: var(--text-3); }
.tmpl-input {
  flex: 1 1 auto; min-width: 0;
  height: var(--ctl-h-sm);
  background: var(--field-bg); color: var(--text);
  border: 1px solid var(--border-strong); border-radius: var(--r-sm);
  padding: 0 8px; font-size: var(--fs-callout); font-family: var(--font-ui);
}
.tmpl-tip { font-size: var(--fs-footnote); color: var(--text-3); white-space: nowrap; }
.tmpl-labels {
  display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 8px; padding-top: 4px;
}
.tmpl-lab { display: flex; align-items: center; gap: 6px; font-size: var(--fs-subhead); color: var(--text-3); }
.tmpl-lab .tmpl-input { flex: 1 1 auto; }
.tmpl-ops { display: flex; align-items: center; gap: 8px; padding-top: 4px; }
.tmpl-msg { font-size: var(--fs-subhead); color: var(--text-3); }
</style>
