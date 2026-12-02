<template>
  <div class="page">
    <!-- 标题栏 -->
    <div class="x-head">
      <h1>定时</h1>
      <span class="x-sub">
        {{ jobs.filter(j => j.mode !== 'collect').length }} 个闹钟 · 已开启
        {{ jobs.filter(j => j.mode !== 'collect' && j.enabled).length }} 个<template v-if="collectSchedActive"> · 采集 {{ collectTime }}</template>
      </span>
      <span class="x-spacer"></span>
      <button class="x-btn" @click="toggleAll(true)">
        <svg viewBox="0 0 24 24"><path d="m5 13 4 4L19 7" /></svg>
        全部开启
      </button>
      <button class="x-btn" @click="toggleAll(false)">
        <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" /><path d="m8 12 8 0" /></svg>
        全部关闭
      </button>
      <button class="x-btn primary" :disabled="saving" @click="save">
        <svg viewBox="0 0 24 24"><path d="M5 4h11l3 3v13H5z" /><path d="M9 4v5h6V4" /><path d="M9 15h6" /></svg>
        {{ saving ? '保存中…' : '保存全部' }}
      </button>
    </div>

    <!-- 保存反馈 -->
    <div v-if="saveError" class="x-tip warn" style="margin-bottom: 14px">
      <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></svg>
      <span>{{ saveError }}</span>
    </div>
    <div v-else-if="saved" class="x-tip ok" style="margin-bottom: 14px">
      <svg viewBox="0 0 24 24"><path d="m5 13 4 4L19 7" /></svg>
      <span>已保存，调度器已重新加载（1 分钟内生效）</span>
    </div>

    <!-- 采集面板（独立于闹钟） -->
    <div class="x-card">
      <div class="x-card-head">
        <span class="x-ic">
          <svg viewBox="0 0 24 24"><path d="M12 3v10" /><path d="m8 9 4 4 4-4" /><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" /></svg>
        </span>
        <h2>采集面板</h2>
        <span class="x-hint">
          已选 {{ collectSelection.length }} 个账号<template v-if="collectSchedActive"> · 每天 {{ collectTime }} 自动采集</template>
        </span>
        <span class="x-spacer"></span>
        <button class="x-mini" @click="collectExpanded = !collectExpanded">
          {{ collectExpanded ? '收起' : '展开' }}
        </button>
      </div>

      <div v-if="collectExpanded" class="x-card-body">
        <div class="acc-grid">
          <label
            v-for="acc in uniqueAccounts"
            :key="acc.name"
            class="acc-chip"
            :class="{ on: collectSelection.includes(acc.name), bad: !acc.bitEnvId }"
          >
            <input type="checkbox" :value="acc.name" v-model="collectSelection" />
            <span class="an">{{ acc.name }}</span>
            <span class="ap">{{ platformLabel(acc.platform) }}</span>
            <i class="x-dot" :class="acc.bitEnvId ? 'ok' : 'warn'"></i>
          </label>
          <div v-if="uniqueAccounts.length === 0" class="acc-empty">暂无账号，请先到「配置」添加</div>
        </div>

        <div class="crow">
          <button class="x-mini" @click="selectAllCollect">全选</button>
          <button class="x-mini" @click="collectSelection = []">清空</button>
          <button class="x-btn primary sm" :disabled="collectRunning || collectSelection.length === 0" @click="startCollect">
            <svg viewBox="0 0 24 24"><path d="M7 5l10 7-10 7z" /></svg>
            {{ collectRunning ? '采集中…' : '开始采集' }}
          </button>
          <button v-if="collectRunning" class="x-btn sm danger" @click="stopCollect">取消采集</button>
          <span v-if="collectDone" class="x-tag ok">采集完成</span>
        </div>
        <div v-if="collectMsg" class="collect-msg" :class="collectMsgKind">{{ collectMsg }}</div>

        <!-- 采集定时：和闹钟共用顶部「保存全部」（这里以前有个独立「保存」，会用磁盘旧数据盖掉未保存的闹钟改动） -->
        <div class="crow top-line">
          <span class="lbl">每日定时采集</span>
          <TimePicker v-model="collectTime" @update:model-value="collectManaged = true" />
          <label class="auto-toggle">
            <input type="checkbox" v-model="collectAuto" @change="collectManaged = true" />
            <span>启用</span>
          </label>
          <span v-if="collectSchedActive" class="x-tag brand">每天 {{ collectTime }} 执行</span>
          <span v-else class="x-hint">改了这里也要点右上角「保存全部」</span>
        </div>

        <!--
          按平台分开的采集闹钟（2026-11-15）：YouTube 06:10 / Instagram 06:20 是**独立任务**，
          以前这里不显示、保存时又被 filter 掉 → 点一次「保存全部」就消失。
          现在列出来，开关就地可改；保存时原样带回（src/renderer/lib/schedule-save.js）。
        -->
        <div v-if="otherCollectJobs.length" class="crow top-line oc-row">
          <span class="lbl">按平台的采集</span>
          <label
            v-for="j in otherCollectJobs"
            :key="j.id"
            class="oc-item"
            :title="`${j.label || ''}｜账号：${j.collectAccounts || '全部'}`"
          >
            <input type="checkbox" v-model="j.enabled" />
            <b>{{ j.time }}</b>
            <span class="plat" :class="'p-' + (j.platform || 'tiktok')">{{ platformLabel(j.platform) }}</span>
            <span class="oc-n">{{ (j.collectAccounts || '').split(',').filter(Boolean).length }} 个号</span>
          </label>
        </div>
      </div>
    </div>

    <!-- 按账号分组的闹钟 -->
    <div v-for="(group, gIdx) in groupedJobs" :key="gIdx" class="x-card grp">
      <div class="x-card-head">
        <span v-if="group.account" class="gacc">{{ group.account }}</span>
        <span v-else class="x-ic">
          <svg viewBox="0 0 24 24"><path d="M4 7h16M4 12h16M4 17h10" /></svg>
        </span>
        <!-- 养号/批量闹钟没有"发布到哪个号"，别被归到「未指定账号（仅生成，不发布）」那一组去 -->
        <h2>{{ group.title }}</h2>
        <span class="x-spacer"></span>
        <span class="x-hint">{{ group.jobs.length }} 个闹钟</span>
      </div>

      <div class="x-card-body grid">
        <!--
          一个闹钟 = 一行（2026-10-19 收口）。
          以前每张卡 3 排 9 个控件（开关/时间/复制/删除/模式×3/账号/自动发布/名称），
          20 个闹钟就是 180 个控件、整页要滚十几屏。
          名称那排删了：它的默认值就是模式名，而 setMode() 本来就会覆盖它 ——
          可编辑却会被切模式改掉，属于"看着能改、改了不算"。
        -->
        <div
          v-for="(job, jIdx) in group.jobs"
          :key="`${job.id}::${gIdx}-${jIdx}`"
          class="alarm"
          :class="{ off: !job.enabled }"
        >
          <button class="x-switch" :class="{ on: job.enabled }" :title="job.enabled ? '点击暂停' : '点击启用'" @click="job.enabled = !job.enabled">
            <i></i>
          </button>
          <TimePicker v-model="job.time" />

          <div class="seg">
            <button
              v-for="opt in modeOptions"
              :key="opt.value"
              class="segbtn"
              :class="{ on: job.mode === opt.value }"
              @click="setMode(globalIndex(group, jIdx), opt.value)"
            >
              {{ opt.label }}
            </button>
          </div>

          <!-- 养号 / 批量：一个闹钟管一批账号，多选即可，不用一个个填 -->
          <div v-if="job.mode === 'warmup' || job.mode === 'batch'" class="warm-picker">
            <button
              class="x-input warm-acc"
              :class="{ empty: !warmCount(job), mixed: !!mixWarn(job) }"
              :title="warmTitle(job)"
              @click.stop="toggleWarmDrop(globalIndex(group, jIdx), $event.currentTarget)"
            >
              {{ warmCount(job) ? `已选 ${warmCount(job)} 个号` : (job.mode === 'batch' ? '选择要处理的账号' : '选择要养的账号') }}
              <span class="warm-caret">▾</span>
            </button>
            <!-- 跨平台就直接挂在行上：用户不一定展开下拉，但一定要看见这个闹钟到点会被跳过 -->
            <span
              v-if="mixWarn(job)"
              class="mix-flag"
              :title="mixWarn(job)"
            >⚠️ 跨平台</span>
            <!--
              平台切换（2026-11-15 祥哥：「这个切换平台的方式不好用」）。
              以前是一个小药丸「Instagram ⇄」，点一下**轮换**到下一个平台 ——
              看不出有几个平台、也看不出下一个是谁，点错了还得再点两次转回来。
              现在改成一行分段按钮：每个平台的号都列出来（带数量），点哪个就是哪个。
            -->
            <div class="platseg" role="group" aria-label="平台">
              <button
                v-for="p in platformChoices(job)"
                :key="p.key"
                class="platseg-btn"
                :class="[{ on: effectivePlatform(job) === p.key }, 'p-' + p.key]"
                :title="p.count ? `${p.label}：${p.count} 个号可选` : `${p.label}：还没有配置账号`"
                @click.stop="setJobPlatform(globalIndex(group, jIdx), p.key)"
              >
                {{ p.label }}<em v-if="p.count">{{ p.count }}</em>
              </button>
            </div>
            <Teleport to="body">
              <div v-if="warmOpen === globalIndex(group, jIdx)" class="acc-drop warm-drop" :style="warmStyle">
                <div class="warm-head">
                  <button class="warm-link" @click.stop="warmAll(globalIndex(group, jIdx), true)">全选</button>
                  <button class="warm-link" @click.stop="warmAll(globalIndex(group, jIdx), false)">清空</button>
                  <span class="warm-tip">{{ warmCount(job) }} / {{ accountsForJob(job).length }}</span>
                </div>
                <label
                  v-for="acc in accountsForJob(job)"
                  :key="acc.name"
                  class="warm-item"
                  :class="{ on: isWarmSel(job, acc.name) }"
                  @click.prevent="toggleWarmAcc(globalIndex(group, jIdx), acc.name)"
                >
                  <span class="warm-box">{{ isWarmSel(job, acc.name) ? '✓' : '' }}</span>
                  <span class="an">{{ acc.name }}</span>
                  <span class="env" :class="{ bad: !acc.bitEnvId }">{{ acc.bitEnvId || '未配置环境' }}</span>
                  <span class="plat" :class="'p-' + (acc.platform || 'tiktok')">{{ platformLabel(acc.platform) }}</span>
                </label>
                <div v-if="!accountsForJob(job).length" class="warm-item empty">还没有配置账号</div>
                <div v-if="mixWarn(job)" class="warm-mix">⚠️ {{ mixWarn(job) }}</div>
              </div>
            </Teleport>
          </div>
          <div v-else class="acc-picker">
            <input
              class="x-input"
              :value="displayAccountName(job.account)"
              @input="onAccSearch($event, globalIndex(group, jIdx))"
              @focus="onAccFocus(globalIndex(group, jIdx), $event.target)"
              @click="onAccClick(globalIndex(group, jIdx), $event.target)"
              @blur="onAccBlur(globalIndex(group, jIdx))"
              @keydown.down.prevent="onAccArrow(globalIndex(group, jIdx), 1)"
              @keydown.up.prevent="onAccArrow(globalIndex(group, jIdx), -1)"
              @keydown.enter.prevent="onAccEnter(globalIndex(group, jIdx))"
              placeholder="留空 = 仅生成不发布 / 发布类的闹钟选一个号"
            />
            <!-- 单账号模式（只发布 / 仅视频）也要能选平台：下拉只列该平台的号 -->
            <div class="platseg" role="group" aria-label="平台">
              <button
                v-for="p in platformChoices(job)"
                :key="p.key"
                class="platseg-btn"
                :class="[{ on: effectivePlatform(job) === p.key }, 'p-' + p.key]"
                :title="p.count ? `${p.label}：${p.count} 个号可选` : `${p.label}：还没有配置账号`"
                @click.stop="setJobPlatform(globalIndex(group, jIdx), p.key)"
              >
                {{ p.label }}<em v-if="p.count">{{ p.count }}</em>
              </button>
            </div>
            <!-- 下拉挂到 body 上（卡片 overflow 会把它裁掉），fixed 定位跟着输入框 -->
            <Teleport to="body">
              <div v-if="job._showDropdown" class="acc-drop" :style="job._dropStyle || {}">
                <div
                  v-for="(acc, ai) in filteredAccs(globalIndex(group, jIdx))"
                  :key="acc.name"
                  class="acc-opt"
                  :class="{ hi: ai === job._highlightIdx }"
                  @mousedown.prevent="selectAcc(globalIndex(group, jIdx), acc.name)"
                >
                  <span class="an">{{ acc.name }}</span>
                  <span class="env" :class="{ bad: !acc.bitEnvId }">{{ acc.bitEnvId || '未配置环境' }}</span>
                  <span class="plat" :class="'p-' + (acc.platform || 'tiktok')">{{ platformLabel(acc.platform) }}</span>
                </div>
                <div v-if="filteredAccs(globalIndex(group, jIdx)).length === 0" class="acc-opt empty">无匹配账号</div>
              </div>
            </Teleport>
          </div>

          <!-- 养号模式：「每号随机多久」；其它模式仍显示自动发布/仅生成 -->
          <div v-if="job.mode === 'warmup'" class="warm-dur" :title="warmEta(job)">
            <select
              class="x-select warm-min"
              :value="warmMin(job)"
              @change="setWarmRange(globalIndex(group, jIdx), Number($event.target.value), null)"
            >
              <option v-for="m in WARM_MIN_CHOICES" :key="'a' + m" :value="m">{{ m }} 分</option>
            </select>
            <span class="warm-tilde">~</span>
            <select
              class="x-select warm-min"
              :value="warmMax(job)"
              @change="setWarmRange(globalIndex(group, jIdx), null, Number($event.target.value))"
            >
              <option v-for="m in WARM_MAX_CHOICES" :key="'b' + m" :value="m">{{ m }} 分</option>
            </select>
            <span class="warm-unit">随机/号</span>
          </div>
          <span v-else-if="job.mode === 'batch'" class="auto-tag on" :title="batchEta(job)">
            {{ batchTag(job) }}
          </span>
          <span v-else class="auto-tag" :class="{ on: !!job.account }" :title="job.account ? '生成完自动发到这个账号' : '没选账号 = 只生成不发布'">
            {{ job.account ? '自动发布' : '仅生成' }}
          </span>

          <button class="x-mini" title="复制这个闹钟" @click="cloneJob(globalIndex(group, jIdx))">
            <svg viewBox="0 0 24 24"><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M6 15H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v1" /></svg>
          </button>
          <button class="x-mini danger" title="删除这个闹钟" @click="removeJob(globalIndex(group, jIdx))">
            <svg viewBox="0 0 24 24"><path d="M4 7h16" /><path d="M9 7V4h6v3" /><path d="M6 7l1 13h10l1-13" /></svg>
          </button>
        </div>
      </div>
    </div>

    <button class="add-alarm" @click="addJob">
      <svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14" /></svg>
      添加闹钟
    </button>

    <div class="x-tip">
      <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></svg>
      <span>
        关闭开关 = 暂停（配置保留）· 选了账号 = 生成后自动发布到该账号，不选 = 仅生成内容 ·
        定时由后台调度器执行，应用需要保持运行；出发前会先查登录态，账号掉登录会跳过这一轮并写日志。
      <br /><b>养号</b>：任何一行把模式切成「养号」，这一行的账号框就会变成「勾选要养的账号 + 随机时长」，可一次勾多个号按顺序养；切回发布模式会把原来的账号还回去。
      <br /><b>批量生成+发布</b>：勾几个号就按顺序全做完（每个号：生成 → 自动发布），跑完自己结束；中间某个号失败只跳过它，不影响后面的号。
      </span>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, onUnmounted } from 'vue'

import TimePicker from '../components/TimePicker.vue'
import { MODE_OPTIONS as modeOptions, MODE_LABEL_MAP as modeLabelMap, LEGACY_MODE_LABELS } from '../constants.js'
import { preserveUnmanagedCollectJobs, preserveUnknownModeJobs, dedupeById } from '../lib/schedule-save.js'
import { reconcileJobIds, nextJobId as nextJobIdFrom } from '../../job-ids.js'
// 平台名/清单的唯一来源（2026-11-15：以前这里写死 tiktok ↔ instagram 两个平台来回切）
import { platformOf } from '../platforms.js'

const jobs = ref([])
const accounts = ref([])
const saving = ref(false)
const saved = ref(false)
const saveError = ref('')
const searchTexts = ref({})  // 每个闹钟的账号搜索文本

// ===== 闹钟 id 分配 =====
// 旧实现是模块级 `let nextId = 100`，每次组件挂载都重置，且 load() 不与磁盘数据对账，
// 于是每次会话都重新发 100/101…，config/schedule.json 里出现了 2,101,101 这样的重复 id。
// 更早的版本还用过 `Date.now()` 当 id，留下 1783852240727 这种 13 位数字，和 1/2/102 混在一份配置里
// （用户 2026-10-19 反馈「编码能统一一下吗」）。
// 现在规则只有一份，在 `src/job-ids.js`：id 是 1~999 的纯序号、只增不改、重复/越界自动重发号；
// 历史 13 位 id 已由 `scripts/normalize-schedule-ids.mjs` 一次性迁移（08:30–09:15 → 1–10）。
let idSeq = 0

function nextJobId() {
  return nextJobIdFrom(jobs.value, idSeq)
}

// 采集面板
// 采集定时的唯一保存入口是顶部「保存全部」（save()），这里只放"想怎么采"的状态。
const collectExpanded = ref(false)
const collectSelection = ref([])
const collectRunning = ref(false)
const collectDone = ref(false)
// 采集的结果/失败原因必须写在界面上：以前只有 console.error，点了没反应 = 用户以为按钮坏了
// （2026-10-24 用户实测「点击开始采集 没有反应吗」，日志里连请求都没进来）
const collectMsg = ref('')
const collectMsgKind = ref('info') // info | ok | err
const collectTime = ref('21:00')
const collectAuto = ref(true)
/**
 * 采集面板是否**真的在管一条 collect 任务**（2026-12-02 审查 P0 修）。
 *
 * 事故：以前 `save()` 的判据是 `if (collectTime.value)`，而 `collectTime` 初值是
 * `'21:00'`（TimePicker 的 modelValue 是 required，不能给空串，否则按钮显示空白）——
 * 于是这个条件**恒真**。用户只是去改一条普通闹钟、点了「保存全部」，
 * 就凭空多出一条「每天 21:00 自动采集全部账号」，白占带宽、白开 22 个浏览器。
 *
 * 现在的口径：磁盘上本来有 collect（加载时回填）→ 真；用户在面板上动了时间/开关 → 真。
 * 两者都不是 → 保存时不生成 collect 任务。
 */
const collectManaged = ref(false)
// 采集任务在 jobs 里是否存在，决定「每天自动采集」是否真的在跑
const collectSchedActive = computed(() => {
  const j = jobs.value.find((x) => x.mode === 'collect')
  return !!j && j.enabled !== false
})
// 采集面板只管"第一条 collect"；其余按平台分开的 collect 任务单独列出来（2026-11-15）
const managedCollectId = computed(() => {
  const j = jobs.value.find((x) => x.mode === 'collect')
  return j ? j.id : null
})
const otherCollectJobs = computed(() =>
  jobs.value.filter((j) => j.mode === 'collect' && j.id !== managedCollectId.value),
)

// 去重后的账号列表（按名称去重，保留第一个）
const uniqueAccounts = computed(() => {
  const seen = new Set()
  return sortedAccounts.value.filter(a => {
    if (seen.has(a.name)) return false
    seen.add(a.name)
    return true
  })
})

function platformLabel(val) {
  return platformOf(val).name
}

/**
 * 卡片上「平台」标签点一下切到**下一个真有账号的平台**。
 * 2026-11-15：以前写死 `tiktok ? instagram : tiktok`，
 * 有了 YouTube 之后点它永远切不到 YT，用户只能手动去配置页改 platform 字段。
 */
const platformCycle = computed(() => {
  const order = []
  for (const a of uniqueAccounts.value) {
    const p = String(a.platform || 'tiktok').toLowerCase()
    if (!order.includes(p)) order.push(p)
  }
  return order.length ? order : ['tiktok']
})

function selectAllCollect() {
  collectSelection.value = uniqueAccounts.value.map(a => a.name)
}
async function startCollect() {
  if (collectRunning.value) return
  if (collectSelection.value.length === 0) {
    collectMsgKind.value = 'err'
    collectMsg.value = '先勾选要采集的账号（或点「全选」）'
    return
  }
  // 接口缺失要明说，不能静默 —— 这是「点了没反应」最常见的原因
  if (typeof window.xnowpost?.runCollect !== 'function') {
    collectMsgKind.value = 'err'
    collectMsg.value = '❌ 当前版本没有接上采集接口（preload 里缺 runCollect），请重新安装'
    return
  }
  collectRunning.value = true
  collectDone.value = false
  collectMsgKind.value = 'info'
  collectMsg.value = `正在采集 ${collectSelection.value.length} 个账号…（逐个开环境，约 2–6 分钟，别关应用）`
  try {
    // ⚠️ 必须转成**纯数组**再送 IPC：collectSelection 是 Vue 的响应式代理（Proxy），
    //    直接把 .value 传过去，Electron 43 的结构化克隆会抛 `An object could not be cloned.`
    //    —— 错误只在 console 里，界面看起来就是「点了没反应」（2026-10-24 用户实际踩到）。
    const accounts = [...collectSelection.value].map((s) => String(s))
    const result = await window.xnowpost.runCollect(accounts)
    if (result && result.ok) {
      collectDone.value = true
      collectMsgKind.value = 'ok'
      collectMsg.value = '✅ 采集完成，去「日报」看数据'
      setTimeout(() => { collectDone.value = false }, 3000)
    } else {
      collectMsgKind.value = 'err'
      collectMsg.value = `❌ 采集失败：${(result && result.message) || '未知原因'}（详见「日志」页）`
    }
  } catch (e) {
    collectMsgKind.value = 'err'
    collectMsg.value = `❌ 采集没能启动：${e && e.message ? e.message : e}`
  } finally {
    collectRunning.value = false
  }
}
// 采集能取消：主进程有 collect:cancel（killProcessTree），以前界面从来没调过 ——
// 误点一次要等 10 个环境跑完（2~3 分钟）才能干别的。
async function stopCollect() {
  try {
    const r = await window.xnowpost.cancelCollect()
    if (r && r.ok === false) console.warn('取消采集:', r.message)
  } catch (e) {
    console.error('取消采集失败:', e)
  }
}

// 加载时检查是否有 collect 的定时任务
onMounted(async () => {
  // 首个 await 抛错不能阻断后面的初始化（P2-3）
  try {
    await load()
  } catch (e) {
    console.error('加载闹钟失败:', e)
  }
  // 检测现有 collect 定时任务（失败不影响闹钟卡片本身）
  try {
    // 2026-12-01：预览模式（无 preload 桥）下按「没有定时任务」处理，别抛 undefined 报错
    const sched = (!window.xnowpost || typeof window.xnowpost.getSchedules !== 'function')
      ? []
      : await window.xnowpost.getSchedules()
    const collectJob = (sched || []).find(j => j.mode === 'collect')
    if (collectJob) {
      collectTime.value = collectJob.time || '21:00'
      collectAuto.value = collectJob.enabled !== false
      // 磁盘上已有 collect 任务 → 采集面板从这一刻起真的在管它，保存时要原样写回
      collectManaged.value = true
      // 恢复上一次勾选的账号
      if (collectJob.collectAccounts) {
        collectSelection.value = collectJob.collectAccounts.split(',').filter(Boolean)
      }
    }
  } catch (e) {
    console.error('读取采集定时任务失败:', e)
  }
  // 下拉是 fixed 定位，滚动/改窗口大小就收起来，免得飘在错位置
  window.addEventListener('scroll', hideAllDrops, true)
  window.addEventListener('resize', hideAllDrops)
  window.addEventListener('click', onDocClick)
})

function hideAllDrops(e) {
  // 下拉自己内部滚动（10 个账号放不下要滚）不能把下拉关掉
  const t = e && e.target
  if (t && t.closest && t.closest('.acc-drop')) return
  for (const job of jobs.value) {
    if (job && job._showDropdown) job._showDropdown = false
  }
  warmOpen.value = -1
}

onUnmounted(() => {
  window.removeEventListener('scroll', hideAllDrops, true)
  window.removeEventListener('resize', hideAllDrops)
  window.removeEventListener('click', onDocClick)
})

// modeOptions imported from constants.js

// 账号按名称排序
const sortedAccounts = computed(() =>
  [...accounts.value].sort((a, b) => a.name.localeCompare(b.name))
)

// 账号颜色映射（基于名称的稳定色）
const accColors = {}
function accountColor(name) {
  if (!accColors[name]) {
    const palette = ['#f59e0b','#22c55e','#3b82f6','#ef4444','#8b5cf6','#ec4899','#14b8a6','#f97316','#6366f1','#84cc16','#06b6d4','#d946ef']
    let h = 0
    for (const c of name) h = (h * 31 + c.charCodeAt(0)) % palette.length
    accColors[name] = palette[h]
  }
  return accColors[name]
}

// 显示账号名
function displayAccountName(accName) {
  if (!accName || !sortedAccounts.value.find(a => a.name === accName)) return accName || ''
  return accName
}

// 当前闹钟的过滤后账号列表
function filteredAccs(jobIdx) {
  const q = (searchTexts.value[jobIdx] || '').toLowerCase()
  if (!q) return sortedAccounts.value
  return sortedAccounts.value.filter(a => a.name.toLowerCase().includes(q))
}

// 搜索输入
function onAccSearch(e, i) {
  searchTexts.value[i] = e.target.value
  jobs.value[i]._showDropdown = true
  jobs.value[i]._highlightIdx = 0
  placeDrop(i, e.target)
}

// 点击输入框：下拉若被滚动/ resize 收起过，输入框仍然有焦点，
// 不会再触发 focus 事件 → 必须靠 click 兜底重新打开
function onAccClick(i, el) {
  if (!jobs.value[i]._showDropdown) {
    jobs.value[i]._showDropdown = true
    jobs.value[i]._highlightIdx = 0
  }
  placeDrop(i, el)
}

// 聚焦→显示下拉
function onAccFocus(i) {
  searchTexts.value[i] = ''
  jobs.value[i]._showDropdown = true
  jobs.value[i]._highlightIdx = 0
  placeDrop(i, arguments[1])
}

// 下拉浮层的定位：挂到 body 后要用 fixed 坐标跟着输入框走，
// 空间不够时往上翻（否则列表底部那几个账号还是看不到）
function placeDrop(i, el) {
  if (!el || typeof el.getBoundingClientRect !== 'function') return
  const r = el.getBoundingClientRect()
  const width = Math.max(r.width, 190)
  const count = Math.max(filteredAccs(i).length, 1)
  const height = Math.min(232, count * 30 + 10)
  const below = window.innerHeight - r.bottom
  const flipUp = below < height + 14 && r.top > height + 14
  const top = flipUp ? r.top - height - 4 : r.bottom + 4
  const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8))
  jobs.value[i]._dropStyle = {
    position: 'fixed',
    left: `${Math.round(left)}px`,
    top: `${Math.round(Math.max(8, top))}px`,
    width: `${Math.round(width)}px`,
    maxHeight: `${Math.round(height)}px`,
  }
}

// 失焦→隐藏下拉（延迟给点击选项留时间）
function onAccBlur(i) {
  setTimeout(() => { jobs.value[i]._showDropdown = false }, 150)
}

// 上下箭头
function onAccArrow(i, dir) {
  const list = filteredAccs(i)
  const cur = jobs.value[i]._highlightIdx ?? 0
  jobs.value[i]._highlightIdx = Math.max(0, Math.min(list.length - 1, cur + dir))
}

// 回车选中
function onAccEnter(i) {
  const list = filteredAccs(i)
  const idx = jobs.value[i]._highlightIdx ?? 0
  if (list[idx]) selectAcc(i, list[idx].name)
}

// 选中账号
function selectAcc(i, name) {
  jobs.value[i].account = name
  jobs.value[i]._showDropdown = false
  searchTexts.value[i] = ''
}

/* ===== 养号：多选账号 + 每号随机时长（2026-10-22 用户口径：
   「一个账号一个账号设置比较麻烦，我选要养的账号，选随机时长，你就按顺序一个个养」） ===== */

// 可选的随机区间（分钟）。默认 8~15：既不会一上来刷太久像机器，也不会短到看不出在干活。
const WARM_MIN_CHOICES = [3, 5, 8, 10, 15, 20]
const WARM_MAX_CHOICES = [5, 8, 10, 15, 20, 30]
const warmOpen = ref(-1)
const warmStyle = ref({})

function warmList(job) {
  return String((job && (job.warmupAccounts || job.account)) || '')
    .split(',').map((s) => s.trim()).filter(Boolean)
}
function warmCount(job) { return warmList(job).length }
function isWarmSel(job, name) { return warmList(job).includes(name) }

/* ── 平台（2026-11-13 用户口径「每个不同的平台是要分开的，不要混在一起」）──
   定时页必须让人一眼看出"这个闹钟跑的是哪个平台的号"，
   并且在勾了跨平台账号时**当场拦住** —— 调度器那边也会拒绝，但等到点保存/到点跑才知道就太晚了。 */
function platformOfAccount(name) {
  const a = sortedAccounts.value.find((x) => String(x.name) === String(name))
  return a ? String(a.platform || 'tiktok').toLowerCase() : ''
}
/** 这个闹钟涉及的平台（去重） */
function jobPlatforms(job) {
  const list = (job.mode === 'warmup' || job.mode === 'batch') ? warmList(job) : (job.account ? [String(job.account)] : [])
  const set = new Set()
  for (const n of list) {
    const p = platformOfAccount(n)
    if (p) set.add(p)
  }
  return [...set]
}
/** 混合平台时返回那句话，用它做警告；单平台返回空串 */
function mixWarn(job) {
  const ps = jobPlatforms(job)
  if (ps.length <= 1) return ''
  const names = ps.map((p) => platformLabel(p)).join('、')
  return `这批账号跨了 ${ps.length} 个平台（${names}）—— 养号/批量不能混平台，请按平台分开建闹钟`
}

/**
 * 这个闹钟应该看到哪些账号（2026-11-14 用户口径「这个地方也要按平台分开」）。
 *
 * 以前养号/批量的账号列表**把 21 个号全列出来**（TikTok 11 个 + Ins 10 个混在一起），
 * 任务明明是 Instagram 的，下拉里全是 TK01–TK11 —— 挑账号要靠记环境名。
 * 现在：
 *   · 已经选了账号 → 按已选账号的平台过滤（保证同一批不混平台）；
 *   · 还没选（新闹钟）→ 按 `job.platform`（用户在卡片上选的平台）过滤；
 *   · 两个都没有 → 才显示全部（老数据没 platform 字段时不能把号藏起来）。
 */
/**
 * 这个闹钟当前"算哪个平台"（2026-11-14）：
 *   · 卡片上显式选过 → 就是它；
 *   · 没选但已勾的号都是同一个平台 → 那个平台（老数据兼容）；
 *   · 都没有 → tiktok（新闹钟默认）。
 */
function effectivePlatform(job) {
  const explicit = String((job && job.platform) || '').toLowerCase()
  if (explicit) return explicit
  const ps = jobPlatforms(job)
  if (ps.length === 1) return ps[0]
  return 'tiktok'
}

/**
 * 卡片上要显示那几个平台按钮（2026-11-15 祥哥「这个切换平台的方式不好用」）。
 *
 * 以前是一个药丸「Instagram ⇄」循环切换：看不出有几个平台、下一个是谁。
 * 现在把**配置里真实有账号的平台**都列出来，带账号数；当前平台永远在（哪怕是 0 个号，
 * 否则「切到 YouTube 之后按钮消失」会让人以为坏了）。
 */
function platformChoices(job) {
  const counts = new Map()
  for (const a of accounts.value || []) {
    const p = String(a.platform || 'tiktok').toLowerCase()
    counts.set(p, (counts.get(p) || 0) + 1)
  }
  const cur = effectivePlatform(job)
  if (!counts.has(cur)) counts.set(cur, 0)
  return [...counts.entries()]
    .map(([key, count]) => ({ key, count, label: platformLabel(key) }))
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key))
}

/**
 * 点平台按钮切平台（2026-11-15）。
 *
 * 比"轮换"多做一件事：**每个平台各记各的选择**（`_selByPlat`，`_` 开头不写盘）。
 * 从 TikTok 切到 Instagram 再切回来，11 个 TK 号还在 —— 以前是直接清空，
 * 用户切一下就得重选 11 个号。
 */
function setJobPlatform(i, key) {
  const job = jobs.value[i]
  if (!job) return
  const next = String(key || '').toLowerCase()
  const cur = effectivePlatform(job)
  if (!next || next === cur) return
  const isList = job.mode === 'warmup' || job.mode === 'batch'
  job._selByPlat = job._selByPlat || {}
  job._selByPlat[cur] = isList ? warmList(job) : (job.account ? [job.account] : [])
  const back = Array.isArray(job._selByPlat[next]) ? job._selByPlat[next].slice() : []
  job.platform = next
  if (isList) setWarmList(i, back)
  else job.account = back[0] || ''
  saveError.value = `已切到 ${platformLabel(next)}：${back.length ? `这个平台上次选了 ${back.length} 个号` : '还没选号，点账号框挑'}`
  setTimeout(() => { saveError.value = '' }, 6000)
}

/** 点平台标签切换（**旧实现**，保留给脚本/测试引用；界面已改用上面的分段按钮） */
function toggleJobPlatform(i) {
  const job = jobs.value[i]
  if (!job) return
  const cycle = platformCycle.value
  const cur = effectivePlatform(job)
  const next = cycle[(cycle.indexOf(cur) + 1) % cycle.length]
  setJobPlatform(i, next)
}

function accountsForJob(job) {
  const all = sortedAccounts.value || []
  // 平台优先：卡片上显式选的平台 > 已选账号反推的平台 > 不过滤
  const target = String((job && job.platform) || '').toLowerCase()
    || (jobPlatforms(job).length === 1 ? jobPlatforms(job)[0] : '')
  if (!target) return all
  const filtered = all.filter((a) => String(a.platform || 'tiktok').toLowerCase() === target)
  // 过滤后一个都不剩就别硬撑（配置可能还没填对），回退成全量避免"下拉空的选不了"
  return filtered.length ? filtered : all
}

function warmTitle(job) {
  const l = warmList(job)
  return l.length ? `按这个顺序养：${l.join(' → ')}` : '点一下勾选要养的账号（可多选，会按勾选顺序一个号一个号养）'
}
function setWarmList(i, list) {
  const job = jobs.value[i]
  job.warmupAccounts = list.join(',')
  // 养号不需要 job.account（那是「生成完发到哪个号」），清掉免得被当成发布目标
  job.account = ''
}
function toggleWarmAcc(i, name) {
  const cur = warmList(jobs.value[i])
  const next = cur.includes(name) ? cur.filter((x) => x !== name) : [...cur, name]
  setWarmList(i, next.sort())
}
function warmAll(i, on) {
  // 只全选**当前平台可见的**那些（下拉已经按平台过滤，全选不能再把别的平台带进来）
  setWarmList(i, on ? accountsForJob(jobs.value[i]).map((a) => a.name) : [])
}
function warmMin(job) {
  const v = Number(job && job.warmupMinutesMin)
  if (v > 0) return v
  const old = Number(job && job.warmupMinutes)
  return old > 0 ? old : 8
}
function warmMax(job) {
  const v = Number(job && job.warmupMinutesMax)
  if (v > 0) return Math.max(v, warmMin(job))
  const old = Number(job && job.warmupMinutes)
  return old > 0 ? old : 15
}
function setWarmRange(i, min, max) {
  const job = jobs.value[i]
  let lo = min === null ? warmMin(job) : min
  let hi = max === null ? warmMax(job) : max
  // 拖出「15~3」这种反区间时互相顶一下，别让界面上出现不可能的配置
  if (hi < lo) { if (min !== null) hi = lo; else lo = hi }
  job.warmupMinutesMin = lo
  job.warmupMinutesMax = hi
  delete job.warmupMinutes
}
function fmtSpan(mins) {
  const h = Math.floor(mins / 60)
  const m = Math.round(mins % 60)
  return h ? `${h} 小时 ${m} 分` : `${m} 分钟`
}
function warmEta(job) {
  const n = warmCount(job)
  if (!n) return '还没选账号：先点「选择要养的账号」'
  const lo = warmMin(job)
  const hi = warmMax(job)
  // 脚本里每个号之间还会歇 45~120 秒（避免两个号紧挨着活动）
  return `${n} 个号依次养 · 每号随机 ${lo}~${hi} 分钟 · 预计 ${fmtSpan(n * lo + (n - 1) * 0.75)}~${fmtSpan(n * hi + (n - 1) * 2)}`
}

// 批量：一个闹钟把选中的号按顺序做完（生成 → 发布），跑完就结束。
// 实测单个号「生成 + 发布」5~10 分钟（生成 3~6 分钟，发布 1~3 分钟），所以按 10 分钟/号估。
function batchTag(job) {
  const n = warmCount(job)
  return n ? `按顺序跑 ${n} 个号` : '未选账号'
}
function batchEta(job) {
  const n = warmCount(job)
  if (!n) return '还没选账号：先点「选择要处理的账号」'
  return `${n} 个号依次生成+发布 · 每号约 5~10 分钟 · 预计 ${fmtSpan(n * 5)}~${fmtSpan(n * 10)}，跑完自己结束`
}
function toggleWarmDrop(i, el) {
  if (warmOpen.value === i) { warmOpen.value = -1; return }
  warmOpen.value = i
  placeWarmDrop(el)
}
function placeWarmDrop(el) {
  if (!el || typeof el.getBoundingClientRect !== 'function') return
  const r = el.getBoundingClientRect()
  const width = 232
  // 高度按全量算（过滤后的条数只会更少，算大一点只是底部多留白，不会截断）
  const height = Math.min(300, Math.max(60, accounts.value.length * 28 + 46))
  const below = window.innerHeight - r.bottom
  const flipUp = below < height + 14 && r.top > height + 14
  const top = flipUp ? r.top - height - 4 : r.bottom + 4
  const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8))
  warmStyle.value = {
    position: 'fixed',
    left: `${Math.round(left)}px`,
    top: `${Math.round(Math.max(8, top))}px`,
    width: `${width}px`,
    maxHeight: `${height}px`,
  }
}
// 点空白处收起（按钮上用了 @click.stop，所以不会刚开就被关）
function onDocClick(e) {
  if (warmOpen.value < 0) return
  const t = e && e.target
  if (t && t.closest && (t.closest('.warm-drop') || t.closest('.warm-acc'))) return
  warmOpen.value = -1
}

// ===== 闹钟管理 =====

async function load() {
  // 2026-12-01：浏览器里预览（没有 preload 桥）时别抛 undefined 报错，直接按「没有闹钟」处理
  if (!window.xnowpost || typeof window.xnowpost.getSchedules !== 'function') {
    jobs.value = []
    resetDefaults()
    return
  }
  try {
    jobs.value = await window.xnowpost.getSchedules()
  } catch (e) {
    console.error('读取定时任务失败:', e)
    jobs.value = []
  }
  if (!Array.isArray(jobs.value)) jobs.value = []
  if (!jobs.value.length) resetDefaults()
  // 与磁盘数据对账：修复历史遗留的重复 id，并把发号器对齐到当前最大 id
  idSeq = reconcileJobIds(jobs.value)
  // 只把**历史默认标签**对齐到当前模式名（"早间内容"→"视频+图文"）。
  // 不能无条件覆盖："发布（YouTube）" 这种带平台的标签每次打开页面都会被改成 "只发布"，
  // 平台信息就丢了（2026-11-15）。
  for (const job of jobs.value) {
    if (!modeLabelMap[job.mode]) continue
    if (!job.label || LEGACY_MODE_LABELS.includes(job.label)) job.label = modeLabelMap[job.mode]
  }
  // 加载账号列表（用于闹钟的账号选择器）
  try {
    const config = await window.xnowpost.getConfig()
    accounts.value = config.accounts || []
  } catch (_) {}
}

function resetDefaults() {
  // 默认排一个「批量生成+发布」：一个闹钟一串账号，最省心（2026-10-29 用户口径）。
  jobs.value = [
    { id: 1, time: '08:30', mode: 'batch', label: '批量生成+发布', enabled: false, account: '', warmupAccounts: '' },
    { id: 2, time: '02:00', mode: 'warmup', label: '养号', enabled: false, account: '', warmupAccounts: '', warmupMinutesMin: 8, warmupMinutesMax: 15 },
  ]
}

function addJob() {
  jobs.value.push({
    id: nextJobId(),
    time: '12:00',
    mode: 'video',
    label: '仅视频',
    enabled: true,
    account: '',
    platform: 'tiktok',   // 新闹钟默认 TikTok；卡片上点平台标签可切（2026-11-14）
  })
}

/**
 * 同一分钟的两个闹钟会互相抢同一个指纹环境（P1-6，2026-12-01 审查）。
 *
 * 为什么不能只靠调度器的串行队列：串行只保证不"同时跑"，不保证不互相打断——
 * 前一个跑到一半，后一个在同一分钟进队，前一个的浏览器环境会被 openFoxPage 关掉。
 * 保存时把同一分钟的成对闹钟挑出来，让用户错开。
 */
function findTimeConflicts (list) {
  const on = (list || []).filter((j) => j && j.enabled === true && j.time)
  const bad = []
  for (let i = 0; i < on.length; i += 1) {
    for (let k = i + 1; k < on.length; k += 1) {
      const a = on[i]
      const b = on[k]
      if (a.time !== b.time) continue
      const namesOf = (j) => String(j.account || j.warmupAccounts || j.collectAccounts || '')
        .split(',').map((s) => s.trim()).filter(Boolean)
      const sa = new Set(namesOf(a))
      const overlap = namesOf(b).filter((x) => sa.has(x))
      const samePlat = a.platform && a.platform === b.platform
      if (overlap.length || samePlat) {
        bad.push({ time: a.time, accounts: overlap, labels: [a.label || a.mode, b.label || b.mode] })
      }
    }
  }
  return bad
}

// modeLabelMap imported from constants.js

// 设置模式 + 自动更新标签。
// 2026-10-22 用户口径：「添加闹钟应该都是一样的，选择的功能不一样，就变换不一样」——
// 所以每一行都是同一套 4 个模式按钮，只是选完之后下面出现的控件不同；
// 切换必须**可逆**：切到养号时把原来的账号带进养号名单，切回发布时把账号还回去，
// 不许出现「点了一下，08:30 那个号当天就不发了」这种事。
function setMode(i, val) {
  const job = jobs.value[i]
  const wasWarmup = job.mode === 'warmup'
  const wasBatch = job.mode === 'batch'
  job.mode = val
  // 标签始终跟随模式选择
  job.label = modeLabelMap[val] || val

  if (val === 'warmup') {
    if (!wasWarmup) job._prevAccount = job.account || ''      // _ 开头的字段不会写盘
    // 第一次切过来：原来选的账号直接进名单；没有就默认全选。时长默认 8~15 分钟随机。
    if (!job.warmupAccounts) {
      job.warmupAccounts = job._prevAccount || accounts.value.map((a) => a.name).join(',')
    }
    if (!(Number(job.warmupMinutesMin) > 0)) job.warmupMinutesMin = 8
    if (!(Number(job.warmupMinutesMax) > 0)) job.warmupMinutesMax = 15
    delete job.warmupMinutes
    job.account = ''
  } else if (val === 'batch') {
    // 批量：一个闹钟按顺序把选中的号全做完（生成 → 发布），跑完就结束。
    // 没有「发布到哪个号」这回事，所以 job.account 清空；名单共用 warmupAccounts 字段
    // （同样是"一串账号"的语义，存盘/热重载/跨重启都能还原）。
    if (!wasBatch && !wasWarmup) job._prevAccount = job.account || ''
    if (!warmList(job).length) {
      job.warmupAccounts = job._prevAccount || accounts.value.map((a) => a.name).join(',')
    }
    job.account = ''
    delete job.warmupMinutesMin
    delete job.warmupMinutesMax
  } else if (wasWarmup && !job.account) {
    // 切回发布：把账号还回去。名单里只有一个号就用它（跨重启也能还原，靠 warmupAccounts）
    const list = warmList(job)
    job.account = job._prevAccount || (list.length === 1 ? list[0] : '')
  }
}

function cloneJob(i) {
  const orig = jobs.value[i]
  jobs.value.splice(i + 1, 0, {
    ...JSON.parse(JSON.stringify(orig)),
    id: nextJobId(),
    label: orig.label + ' (复制)',
  })
}

function removeJob(i) {
  jobs.value.splice(i, 1)
  // searchTexts 是按全局下标存的，删除后下标整体前移，必须清空重建，
  // 否则会把上一个闹钟的搜索词套到错误的下一个闹钟上
  searchTexts.value = {}
}

function toggleAll(enabled) {
  jobs.value.forEach(j => (j.enabled = enabled))
}

// 按账号分组（同账号闹钟排一起，无账号的放最后，过滤掉采集任务）
const groupedJobs = computed(() => {
  const groups = {}
  for (const job of jobs.value) {
    // 采集任务已有独立面板，不在闹钟卡片区域重复展示
    if (job.mode === 'collect') continue
    const key = job.account || ''
    if (!groups[key]) groups[key] = { account: job.account || '', jobs: [] }
    groups[key].jobs.push(job)
  }
  // 有账号的组在前，无账号在后
  const hasAccount = Object.entries(groups).filter(([k]) => k)
  const noAccount = Object.entries(groups).filter(([k]) => !k)
  hasAccount.sort(([a], [b]) => a.localeCompare(b))
  return [...hasAccount, ...noAccount].map(([, v]) => ({
    ...v,
    title: groupTitle(v),
  }))
})

/**
 * 分组标题。
 * 为什么不能只看 mode：一个「不指定账号」的组里可能同时有养号和批量闹钟（今天就是这样）。
 * 「未指定账号（仅生成，不发布）」这句话对养号/批量是**错的** —— 它们照样会发布，
 * 只是"发到哪个号"写在名单里，不写在单行上。
 */
function groupTitle(v) {
  if (v.account) return `账号 ${v.account}`
  const modes = new Set(v.jobs.map((x) => x.mode))
  const listOnly = modes.has('warmup') || modes.has('batch')      // 账号写在名单里，照样会发布
  const hasPlain = [...modes].some((m) => m !== 'warmup' && m !== 'batch')  // 没选号 = 只生成不发布
  if (listOnly && !hasPlain) {
    if (modes.size === 1 && modes.has('warmup')) return '养号队列（不发布）'
    if (modes.size === 1 && modes.has('batch')) return '批量队列（按顺序生成+发布）'
    return '养号 / 批量队列（账号在名单里）'
  }
  // 混着"没选号的仅视频"时，不能整组都说"仅生成"，也不能整组说"会发布"
  if (listOnly && hasPlain) return '不选账号的闹钟（批量/养号会发布，其余仅生成）'
  return '未指定账号（仅生成，不发布）'
}

// 获取组内闹钟在全局 jobs 中的索引
function globalIndex(group, jIdx) {
  return jobs.value.indexOf(group.jobs[jIdx])
}

async function save() {
  saving.value = true
  try {
    // ⚠️ 送进 IPC 的必须是能结构化克隆的纯数据：
    //    ① 以 _ 开头的都是界面临时字段（_showDropdown / _highlightIdx / _dropStyle…），
    //       其中 _dropStyle 是响应式对象，直接传会报
    //       "Failed to execute 'structuredClone' on 'Window': #<Object> could not be cloned."
    //    ② Vue 的响应式代理本身也克隆不了 → 统一走一遍 JSON 往返拿纯对象。
    //    按前缀过滤而不是白名单，避免以后新增的调度字段被悄悄丢掉。
    const raw = JSON.parse(
      JSON.stringify(
        jobs.value
          // 采集定时任务由下面的 collectJob 统一生成，内存里那份不作数（防止出现两条）
          .filter((j) => j.mode !== 'collect')
          .map((j) => {
            const plain = {}
            for (const [k, v] of Object.entries(j)) {
              if (k.startsWith('_')) continue
              plain[k] = v
            }
            /**
             * 平台随闹钟一起存下来（2026-11-13 用户口径「每个不同的平台是要分开的」）。
             * 为什么要在界面算：调度器只能按"账号名反查配置"猜平台，
             * 而账号可能被改名/删掉；存下来就是**当时的意图**，不会因为后来改配置而跑错平台。
             * 混平台时**不写** platform（留空 = 让调度器按账号再判一次并拒绝执行）。
             */
            const ps = jobPlatforms(j)
            // 卡片上显式选的平台优先（2026-11-14）；没选才按已勾账号反推，混平台留空让调度器拒绝
            // ⚠️ 这里的循环变量叫 `j`（不是 job）—— 写成 job 会报 "job is not defined"（已踩）
            const explicitPlat = String(j.platform || '').toLowerCase()
            plain.platform = explicitPlat || (ps.length === 1 ? ps[0] : '')
            return plain
          }),
      ),
    )

    /*
     * 采集定时也走这一处保存（2026-10-19 收口）。
     * 以前采集面板有独立的「保存」：它自己 getSchedules() 读**磁盘**再写回，
     * 用户在闹钟卡片上的改动还在内存里没保存 → 被磁盘旧数据整体盖掉，改动静默丢失。
     * 现在只有一个「保存全部」，两边一起写。
     *
     * ⚠️ 2026-12-02 审查 P0：判据以前是 `if (collectTime.value)`，而 collectTime 初值
     * `'21:00'` 非空 → 恒真 → 改任何闹钟点保存都凭空建一条采集。改看 collectManaged
     * （磁盘上已有 collect，或用户在采集面板上动过）。
     */
    if (collectManaged.value && collectTime.value) {
      const existing = jobs.value.find((j) => j.mode === 'collect')
      /**
       * 采集也要记平台（2026-11-13）：没勾具体账号时，调度器靠 `job.platform` 决定
       * `--platform` 参数（否则会把两个平台混在一轮里采）。
       * 勾了账号就按账号算 —— 混平台时留空，让调度器拒绝执行。
       */
      const selPlats = [...new Set(
        (collectSelection.value || []).map((n) => platformOfAccount(n)).filter(Boolean),
      )]
      raw.push({
        id: (existing && Number(existing.id)) || nextJobId(),
        time: collectTime.value,
        mode: 'collect',
        label: '数据采集 + 日报',
        enabled: collectAuto.value !== false,
        collectAccounts: collectSelection.value.join(','),
        platform: selPlats.length === 1 ? selPlats[0] : '',
      })

      /**
       * 2026-11-15 真机事故：这条 `filter(mode !== 'collect')` 把**按平台分开的采集任务**
       * （06:10 YouTube / 06:20 Instagram）一起过滤掉了，而保存时只重新生成一条 ——
       * 祥哥点了一次「保存全部」，那两条当场消失。现在把面板不管的 collect 原样带回。
       */
      raw.push(...preserveUnmanagedCollectJobs(jobs.value, existing && existing.id))
    }

    // 界面完全不认识的模式（老数据的 auto/post、以后可能新增的）也原样带回，不静默删
    // ⚠️ 'collect' 必须算「认识」的：漏了它，采集任务会被上面和这里各保留一次
    //    （2026-11-15 自测踩到：点一次保存 → 13 条，11/31/32 外面多出 36/37/38）
    raw.push(...preserveUnknownModeJobs(
      jobs.value,
      ['batch', 'video', 'publish', 'warmup', 'collect', ...modeOptions.map((o) => o.value)],
    ))

    // 最后一道闸：同一个 id 只留一条（重复 = 同一个闹钟每天跑两次）
    const finalJobs = dedupeById(raw)
    const result = await window.xnowpost.saveSchedules(finalJobs)
    if (!result || !result.ok) {
      saveError.value = result?.message || '保存失败'
      saved.value = false
    } else {
      // 混平台的闹钟：调度器那边会拒绝执行，但不能等到点跑了才知道 —— 存完就直说。
      // 用 warn 样式（不是红错误）：保存本身是成功的，只是这个闹钟到点会跳过。
      const mixed = raw.filter((j) => (j.mode === 'warmup' || j.mode === 'batch' || j.mode === 'collect')
        && !j.platform
        && (j.mode === 'collect' ? String(j.collectAccounts || '').split(',').filter(Boolean).length : warmList(j).length) > 1)
      /**
       * 2026-12-01 审查补的两道闸（P1-5 / P1-6）：
       *   ① 全部关着 = 配了也永远不会跑。老实现只回一句「已保存」，用户第二天发现什么都没发生。
       *   ② 两个闹钟卡在同一分钟会互相抢同一个指纹环境（openFoxPage 会关掉对方浏览器）。
       */
      const enabledCount = finalJobs.filter((j) => j.enabled === true).length
      const nearDup = findTimeConflicts(finalJobs)
      const warns = []
      if (mixed.length) {
        warns.push(`${mixed.length} 个闹钟混了多个平台的账号（${mixed.map((j) => j.time).join('、')}）—— 到点会被跳过，请按平台分开建闹钟`)
      }
      if (!enabledCount) {
        warns.push('所有闹钟都是关闭状态 —— 到点不会跑。打开开关后再保存一次')
      }
      if (nearDup.length) {
        warns.push(`${nearDup.length} 组闹钟卡在同一分钟（${nearDup.map((d) => d.time).join('、')}）—— 会互相抢同一个环境，请错开至少 30 分钟`)
      }
      /**
       * P1-3（2026-12-01 审查）：图文 + 指定账号 = **整轮跳过**。
       * scheduler.js:788 那里已经拦住了（TikTok 没有相册/图片自动发布通道），
       * 但用户是"配完第二天发现什么都没发生"才知道。保存时就直说。
       */
      const postJobs = finalJobs.filter((j) => j.mode === 'post' && String(j.account || '').trim() && j.enabled === true)
      if (postJobs.length) {
        warns.push(`${postJobs.length} 个「仅图文 + 指定账号」的闹钟会整轮跳过 —— 图文没有自动发布通道，请把账号去掉（只生成）或删掉这个闹钟`)
      }
      saveError.value = warns.join('；')
      saved.value = warns.length === 0
      // 保存成功后把内存里的 collect 条目对齐磁盘，避免下次保存重复发号
      const collectJob = raw.find((j) => j.mode === 'collect')
      const idx = jobs.value.findIndex((j) => j.mode === 'collect')
      if (collectJob) {
        if (idx >= 0) jobs.value.splice(idx, 1, { ...collectJob })
        else jobs.value.push({ ...collectJob })
      } else if (idx >= 0) {
        jobs.value.splice(idx, 1)
      }
      setTimeout(() => { saved.value = false; saveError.value = ''; }, mixed.length ? 8000 : 3000)
    }
  } catch (err) {
    saveError.value = err.message || '保存异常'
  } finally {
    saving.value = false
  }
}

</script>

<style scoped>
.page {
  padding-bottom: 8px;
}

.x-tip.ok {
  color: var(--ok);
  background: var(--ok-soft);
  border-color: rgba(45, 212, 167, 0.3);
}

/* ── 采集面板 ── */
.x-card + .x-card,
.x-card + .grp {
  margin-top: 12px;
}

.acc-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(132px, 1fr));
  gap: 7px;
  padding: 10px 0 4px;
}

.acc-chip {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 7px 9px;
  border-radius: var(--r-sm);
  background: var(--bg1);
  border: 1px solid var(--stroke);
  cursor: pointer;
  font-size: 12px;
  color: var(--text-2);
  transition: border-color 0.15s, background 0.15s, color 0.15s;
}
.acc-chip:hover {
  border-color: var(--stroke-2);
  color: var(--text);
}
.acc-chip.on {
  border-color: color-mix(in srgb, var(--brand) 55%, transparent);
  background: var(--brand-soft);
  color: var(--text);
}
.acc-chip input {
  display: none;
}
.acc-chip .an {
  font-weight: 640;
  font-family: var(--font-mono);
  color: var(--text);
}
.acc-chip .ap {
  font-size: 10.5px;
  color: var(--text-3);
}
.acc-chip .x-dot {
  margin-left: auto;
}
.acc-empty {
  grid-column: 1 / -1;
  font-size: 12px;
  color: var(--text-3);
  padding: 6px 2px;
}

.crow {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding-top: 10px;
}
/* 采集的状态/失败原因（点了必须有回声，不能只写 console） */
.collect-msg {
  margin-top: 8px;
  padding: 7px 10px;
  border-radius: 8px;
  font-size: 12px;
  line-height: 1.5;
  border: 1px solid var(--stroke);
  color: var(--text-2);
  background: rgba(10, 16, 23, 0.45);
}
.collect-msg.err { color: var(--danger); border-color: color-mix(in srgb, var(--danger) 45%, transparent); }
.collect-msg.ok { color: var(--ok); border-color: color-mix(in srgb, var(--ok) 45%, transparent); }
.crow.top-line {
  margin-top: 10px;
  border-top: 1px dashed var(--stroke);
}
.crow .lbl {
  font-size: 12px;
  color: var(--text-2);
  font-weight: 600;
}

.x-btn.sm {
  padding: 5px 11px;
  font-size: 12px;
}

/* ── 闹钟分组 ── */
.gacc {
  width: 26px;
  height: 26px;
  flex: 0 0 26px;
  border-radius: 8px;
  background: var(--brand-soft);
  color: var(--brand);
  border: 1px solid color-mix(in srgb, var(--brand) 35%, transparent);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 11.5px;
  font-weight: 700;
  font-family: var(--font-mono);
}

.grid {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 12px;
}

/* 一个闹钟 = 一行：开关 / 时间 / 模式 / 账号 / 自动发布 / 复制 / 删除 */
.alarm {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 12px;
  border-radius: var(--r-md);
  background: var(--bg1);
  border: 1px solid var(--stroke);
  transition: border-color 0.15s, opacity 0.15s;
}
.alarm:hover {
  border-color: var(--stroke-2);
}
.alarm.off {
  opacity: 0.55;
}
.alarm .seg {
  flex: 0 0 auto;
}
.alarm .segbtn {
  flex: 0 0 auto;
  /* 2026-10-22 加了第 4 个模式「养号」后，4 个按钮把这一行挤爆，
     账号输入框直接压住「养号」按钮（截图里只看得到字、点不到）。
     收紧内边距 + 禁止换行，保证第 4 个按钮永远点得到。 */
  padding: 4px 7px;
  white-space: nowrap;
}
.alarm .acc-picker {
  flex: 1 1 150px;
  min-width: 130px;
}
/* 自动发布/仅生成 状态：只说明这一行会发生什么，不可点 */
.auto-tag {
  flex: 0 0 auto;
  margin-left: auto;   /* 状态 + 复制 + 删除贴右边，"自动发布"紧跟着账号框 */
  font-size: 11px;
  font-weight: 600;
  padding: 3px 8px;
  border-radius: 999px;
  color: var(--text-3);
  background: var(--bg2);
  border: 1px solid var(--stroke);
  white-space: nowrap;
}
.auto-tag.on {
  color: var(--brand);
  background: var(--brand-soft);
  border-color: transparent;
}

.arow {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
/* 采集定时的启用开关（跟闹钟共用「保存全部」） */
.auto-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--text-2);
  cursor: pointer;
}
.auto-toggle input {
  accent-color: var(--brand);
}

/* 模式分段控件 */
.seg {
  display: flex;
  gap: 4px;
  background: var(--bg2);
  border: 1px solid var(--stroke);
  border-radius: var(--r-sm);
  padding: 3px;
}
.segbtn {
  flex: 1;
  padding: 5px 6px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-2);
  font-size: 11.5px;
  font-weight: 600;
  font-family: var(--font-ui);
  cursor: pointer;
  transition: background 0.15s, color 0.15s;
  white-space: nowrap;
}
.segbtn:hover {
  color: var(--text);
  background: var(--bg3);
}
.segbtn.on {
  background: var(--brand-grad);
  color: #fff;
  box-shadow: 0 2px 10px var(--brand-glow);
}

/* 账号选择器 */
.acc-picker {
  position: relative;
  flex: 1;
  min-width: 0;
}
.acc-picker .x-input {
  height: 30px;
  font-size: 12px;
}
/* 下拉挂到 body 上：fixed 定位 + 高 z-index，卡片 overflow 裁不到它 */
.acc-drop {
  position: fixed;
  z-index: 900;
  overflow-y: auto;
  background: var(--bg2);
  border: 1px solid var(--stroke-2);
  border-radius: var(--r-sm);
  box-shadow: var(--shadow-2);
  padding: 4px;
}
.acc-opt {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border-radius: 6px;
  font-size: 12px;
  color: var(--text-2);
  cursor: pointer;
}
.acc-opt:hover,
.acc-opt.hi {
  background: var(--bg3);
  color: var(--text);
}
.acc-opt .an {
  font-family: var(--font-mono);
  font-weight: 640;
  color: var(--text);
}
.acc-opt .env {
  margin-left: auto;
  font-size: 10.5px;
  color: var(--ok);
  font-family: var(--font-mono);
}
.acc-opt .env.bad {
  color: var(--warn);
}
.acc-opt.empty {
  color: var(--text-3);
  cursor: default;
  font-size: 11.5px;
}

.name {
  height: 30px;
  font-size: 12px;
}

/* 添加闹钟 */
.add-alarm {
  width: 100%;
  margin-top: 12px;
  padding: 11px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  border: 1px dashed var(--stroke-2);
  border-radius: var(--r-md);
  background: transparent;
  color: var(--text-3);
  font-size: 12.5px;
  font-weight: 600;
  font-family: var(--font-ui);
  cursor: pointer;
  transition: color 0.15s, border-color 0.15s, background 0.15s;
}
.add-alarm svg {
  width: 14px;
  height: 14px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
}
.add-alarm:hover {
  color: var(--brand);
  border-color: color-mix(in srgb, var(--brand) 50%, transparent);
  background: var(--brand-soft);
}

.x-tip {
  margin-top: 14px;
}

/* 养号：每号时长选择器（紧凑一点，别把一行挤爆） */
.warm-min {
  width: 62px;
  flex: none;
  font-size: 12px;
  padding: 2px 4px;
  height: 26px;
}

/* ── 养号：多选账号按钮 + 勾选浮层（2026-10-22 用户要求「选账号 + 随机时长，别再一个个设」） ── */
.warm-picker {
  flex: 1 1 150px;
  min-width: 130px;
}
.warm-acc {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  cursor: pointer;
  text-align: left;
  font-size: 12px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.warm-acc.empty {
  color: var(--text-3);
}
.warm-caret {
  opacity: 0.55;
  font-size: 10px;
  flex: none;
}
.warm-drop {
  overflow-y: auto;
  padding: 4px;
}
.warm-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 4px 8px 6px;
  border-bottom: 1px solid var(--stroke);
  margin-bottom: 4px;
}
.warm-link {
  background: none;
  border: none;
  color: var(--brand);
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  padding: 0;
}
.warm-tip {
  margin-left: auto;
  font-size: 11px;
  color: var(--text-3);
}
.warm-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 8px;
  border-radius: 6px;
  cursor: pointer;
  font-size: 12px;
}
.warm-item:hover {
  background: var(--bg2);
}
.warm-item.on {
  background: color-mix(in srgb, var(--brand) 12%, transparent);
}
.warm-item.empty {
  color: var(--text-3);
  cursor: default;
}
.warm-box {
  width: 15px;
  height: 15px;
  flex: none;
  display: grid;
  place-items: center;
  border: 1px solid var(--stroke-2);
  border-radius: 4px;
  font-size: 10px;
  line-height: 1;
  color: #fff;
}
.warm-item.on .warm-box {
  background: var(--brand-grad);
  border-color: transparent;
}
.warm-item .an {
  font-weight: 600;
}
.warm-item .env {
  margin-left: auto;
  font-size: 11px;
  color: var(--text-3);
}
.warm-item .env.bad {
  color: var(--warn);
}
/* 平台标签：让「这个号是哪个平台的」一眼可见（2026-11-13 平台隔离） */
.plat {
  font-size: 10.5px;
  padding: 1px 6px;
  border-radius: 999px;
  border: 1px solid var(--stroke);
  color: var(--text-2);
  background: var(--bg2);
  white-space: nowrap;
  flex: none;
}
.plat.p-instagram { color: #e88aa8; border-color: rgba(225, 48, 108, .45); background: rgba(225, 48, 108, .1); }
.plat.p-tiktok { color: #ff7d99; border-color: rgba(255, 46, 91, .4); background: rgba(255, 46, 91, .09); }
.plat.p-youtube { color: #f28b8b; border-color: rgba(255, 0, 0, .38); background: rgba(255, 0, 0, .08); }
/**
 * 平台切换 = 一行分段按钮（2026-11-15 祥哥「这个切换平台的方式不好用」）。
 * 以前是一个「Instagram ⇄」药丸循环切换，看不出有几个平台；现在每个平台一颗按钮、带账号数，
 * 选中的那颗填充品牌色，一眼能看出"这个闹钟在哪个平台"。
 */
.platseg {
  display: inline-flex;
  gap: 4px;
  flex: none;
  padding: 2px;
  border-radius: 8px;
  background: var(--bg2);
  border: 1px solid var(--stroke);
}
.platseg-btn {
  appearance: none;
  cursor: pointer;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-2);
  font-size: 10.5px;
  line-height: 1.6;
  padding: 1px 7px;
  border-radius: 6px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  transition: background .15s, color .15s, border-color .15s;
}
.platseg-btn em {
  font-style: normal;
  font-size: 9.5px;
  opacity: .75;
  padding: 0 4px;
  border-radius: 999px;
  background: rgba(255, 255, 255, .08);
}
.platseg-btn:hover { color: var(--text); background: var(--bg3); }
.platseg-btn.on {
  color: #fff;
  background: var(--brand);
  border-color: var(--brand);
}
.platseg-btn.on em { background: rgba(0, 0, 0, .22); opacity: .95; }
.platseg-btn.p-youtube.on { background: #d33; border-color: #d33; }
/* 采集面板里"按平台的采集"那几行 */
.oc-row { flex-wrap: wrap; row-gap: 6px; }
.oc-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  color: var(--text-2);
  padding: 2px 8px;
  border: 1px solid var(--stroke);
  border-radius: 8px;
  background: var(--bg2);
  cursor: pointer;
}
.oc-item b { color: var(--text); font-weight: 600; }
.oc-item .oc-n { opacity: .7; }
.acc-opt .plat { margin-left: 6px; }
.warm-item .plat { margin-left: 6px; }
/* 混平台警告：只在勾了跨平台账号时出现，红边但不拦保存（调度器那边会跳过这个闹钟） */
.warm-acc.mixed {
  border-color: rgba(245, 165, 36, .6);
  color: var(--warn);
}
.plat-btn {
  cursor: pointer;
  border: 1px solid transparent;
  background: var(--bg3);
  transition: border-color .15s, filter .15s;
}
.plat-btn:hover { filter: brightness(1.25); border-color: currentColor; }
.plat-btn::after { content: ' ⇄'; opacity: .65; font-size: 9px; }
.mix-flag {  flex: none;
  font-size: 10.5px;
  padding: 1px 7px;
  border-radius: 999px;
  color: var(--warn);
  border: 1px solid rgba(245, 165, 36, .5);
  background: var(--warn-soft);
  white-space: nowrap;
  cursor: help;
}
.warm-mix {
  margin-top: 6px;
  padding: 6px 9px;
  border-radius: 6px;
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--warn);
  border: 1px solid rgba(245, 165, 36, .35);
  background: var(--warn-soft);
}
.warm-dur {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: none;
  font-size: 11px;
  color: var(--text-3);
}
.warm-tilde {
  opacity: 0.6;
}
.warm-unit {
  white-space: nowrap;
}
</style>
