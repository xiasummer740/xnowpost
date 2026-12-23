<template>
  <div class="page">
    <div class="x-head page-head">
      <h1>养号设置</h1>
      <span v-if="dirty" class="dirty-dot">未保存</span>
      <div class="x-spacer"></div>
      <div class="head-actions">
        <button class="x-btn primary" :disabled="saving" @click="save">{{ saving ? '保存中…' : '保存' }}</button>
      </div>
    </div>

    <section class="x-card">
      <div class="x-card-head">
        <h2>搜索词</h2>
      </div>
      <div class="x-card-body">
        <div class="x-field">
          <span class="x-label">预设</span>
          <div class="pair">
            <select class="x-select" :value="presetId" @change="onPreset($event.target.value)">
              <option v-for="p in KEYWORD_PRESETS" :key="p.id" :value="p.id">{{ p.name }}</option>
              <option value="">自定义</option>
            </select>
          </div>
        </div>
        <!-- 2026-12-17：原来是单行 input + 「留空 = 内置 13 个词」，用户既看不见内置词也改不了，
             跟「评论词库」页一比就差一截。现在照同一套手感铺开：默认词直接摊在框里，
             一行一个，删改随意，改完保存就是他自己的词库。 -->
        <div class="x-field col">
          <span class="x-label">关键词</span>
          <div class="col-main">
            <textarea
              class="kw-box"
              spellcheck="false"
              :value="form.keywords"
              placeholder="一行一个词，逗号、顿号、分号都认"
              @input="form.keywords = $event.target.value; markDirty()"
            ></textarea>
            <span class="hint">{{ keywordCount }}</span>
          </div>
        </div>
      </div>
    </section>

    <section class="x-card">
      <div class="x-card-head">
        <h2>每号上限</h2>
      </div>
      <div class="x-card-body">
        <div class="x-field">
          <span class="x-label">赞</span>
          <div class="pair">
            <input type="number" min="0" max="20" class="x-input num" :value="form.likes" placeholder="2-4" @input="onNum('likes', $event.target.value)" />
          </div>
        </div>
        <div class="x-field">
          <span class="x-label">藏</span>
          <div class="pair">
            <input type="number" min="0" max="20" class="x-input num" :value="form.favorites" placeholder="0-2" @input="onNum('favorites', $event.target.value)" />
          </div>
        </div>
        <div class="x-field">
          <span class="x-label">关注</span>
          <div class="pair">
            <input type="number" min="0" max="10" class="x-input num" :value="form.follows" placeholder="0-1" @input="onNum('follows', $event.target.value)" />
          </div>
        </div>
        <div class="x-field">
          <span class="x-label">评论</span>
          <div class="pair">
            <!-- 2026-12-16：默认 0 = 不评论。要开先想清楚：文字会留痕，
                 同一句在几个号下面出现就是关联证据（说哪些话在「评论词库」页改）。 -->
            <input type="number" min="0" max="10" class="x-input num" :value="form.commentsPerAccount" placeholder="0" @input="onNum('commentsPerAccount', $event.target.value)" />
            <span class="unit">条（说什么在左侧「评论词库」）</span>
          </div>
        </div>
        <div class="sub">填一个数就是每号最多做多少次；留空按上面的默认区间随机</div>
      </div>
    </section>

    <section class="x-card">
      <div class="x-card-head">
        <h2>节奏</h2>
      </div>
      <div class="x-card-body">
        <div class="x-field">
          <span class="x-label">刷</span>
          <div class="pair">
            <input type="number" min="0" max="30" class="x-input num" :value="form.searchEveryMin" placeholder="0" @input="onNum('searchEveryMin', $event.target.value)" />
            <span class="unit">~</span>
            <input type="number" min="0" max="30" class="x-input num" :value="form.searchEveryMax" placeholder="0" @input="onNum('searchEveryMax', $event.target.value)" />
            <span class="unit">条换一次词（填 0 = 不搜词，纯推荐页刷）</span>
          </div>
        </div>
        <div class="x-field">
          <span class="x-label">号之间歇</span>
          <div class="pair">
            <input type="number" min="0" max="600" class="x-input num" :value="form.gapMin" placeholder="45" @input="onNum('gapMin', $event.target.value)" />
            <span class="unit">~</span>
            <input type="number" min="0" max="600" class="x-input num" :value="form.gapMax" placeholder="120" @input="onNum('gapMax', $event.target.value)" />
            <span class="unit">秒</span>
          </div>
        </div>
        <div class="x-field">
          <span class="x-label">养到几点停</span>
          <div class="pair">
            <!-- 2026-12-14：总截止时间。留空 = 一直养到账号名单走完（老行为）；
                 填了 = 到这个点就不再开下一个号，当前号会正常收尾，不留半个任务。 -->
            <input type="time" class="x-input num" :value="form.endBefore" @input="onTime('endBefore', $event.target.value)" />
            <span class="unit">到点不再开新号</span>
          </div>
        </div>
        <div class="sub">留空走内置默认（刷 3-5 条 / 歇 45-120 秒）</div>
      </div>
    </section>

    <div class="foot">所有养号闹钟里留空的项都用这里的值；某个闹钟单独填了就按它自己的。</div>

    <section class="x-card prompt-card">
      <div class="x-card-head prompt-head">
        <h2>生成指令</h2>
        <span class="tabs">
          <button
            v-for="p in promptList"
            :key="p.key"
            class="tab"
            :class="{ on: activePrompt === p.key }"
            @click="switchPrompt(p.key)"
          >{{ p.label }}</button>
        </span>
        <span class="x-spacer"></span>
        <span v-if="anyModified" class="dirty-dot">已自定义</span>
        <button class="x-mini" :disabled="promptSaving" @click="resetAll">恢复默认</button>
        <button class="x-btn" :disabled="promptSaving" @click="saveAll">
          {{ promptSaving ? '保存中…' : '保存' }}
        </button>
      </div>

      <div class="x-card-body">
        <!-- ① 常用：普通用户只会动这几项，改的都是数字，不会把指令改坏 -->
        <div class="p-params">
          <div v-for="s in visibleSpecs" :key="s.key" class="x-field">
            <span class="x-label">{{ s.label }}</span>

            <div class="p-ctl">
              <template v-if="s.type === 'pair'">
                <input
                  class="p-num" type="number" :min="s.min" :max="s.max" :step="s.step"
                  v-model.number="paramForm[s.key][0]"
                />
                <span class="p-sep">~</span>
                <input
                  class="p-num" type="number" :min="s.min" :max="s.max" :step="s.step"
                  v-model.number="paramForm[s.key][1]"
                />
                <span class="p-unit">{{ unitOf(s.key) }}</span>
              </template>

              <template v-else-if="s.type === 'int'">
                <input
                  class="p-num" type="number" :min="s.min" :max="s.max" :step="s.step"
                  v-model.number="paramForm[s.key]"
                />
                <span class="p-unit">{{ unitOf(s.key) }}</span>
              </template>

              <template v-else>
                <input class="p-text" type="text" v-model="paramForm[s.key]" />
              </template>
            </div>

            <span v-if="isSpecModified(s)" class="p-dot" title="已改过默认值"></span>
          </div>
        </div>

        <!-- ② 高级：想折腾措辞的人才展开，默认收起 -->
        <details class="p-adv">
          <summary>高级：直接改完整原文</summary>
          <textarea
            v-model="promptText"
            class="prompt-box"
            spellcheck="false"
            placeholder="出厂原文"
          ></textarea>
          <div class="sub">
            占位符会被自动替换：<code>{STRATEGY_LABEL}</code> <code>{STRATEGY_DESC}</code>
            <code>{SCENE_COUNT}</code> <code>{MARKET_LABEL}</code> <code>{MARKET_RULE}</code>
            <code>{USER_TOPIC}</code>
            <code>{PRICE_TEXT}</code> <code>{SUB_ZH_MIN}</code> <code>{SUB_ZH_MAX}</code>
            <code>{SHOT_SEC_MIN}</code> <code>{SHOT_SEC_MAX}</code>
            <code>{BODY_ZH_MIN}</code> <code>{BODY_ZH_MAX}</code>
            <code>{BODY_EN_MIN}</code> <code>{BODY_EN_MAX}</code>
            <code>{TAG_COUNT}</code>
          </div>
        </details>
      </div>
    </section>
  </div>
</template>

<script setup>
import { ref, computed, onMounted } from 'vue'
import { KEYWORD_PRESETS, DEFAULT_KEYWORDS, parseKeywords } from '../../warmup-keywords.js'

const form = ref({
  keywords: '', likes: '', favorites: '', follows: '',
  searchEveryMin: '', searchEveryMax: '', gapMin: '', gapMax: '',
  endBefore: '',
})
const dirty = ref(false)
const saving = ref(false)
// 预设下拉：从当前关键词反查是哪一套，反查不到就是「自定义」
const presetId = ref('')

const keywordCount = computed(() => {
  const n = parseKeywords(form.value.keywords, { max: 40 }).length
  // 清空 ≠ 不搜词：救键（见 patchWarmupDefaults 的清空语义）会让脚本回落到内置词库，
  // 所以这里必须说清「清空 = 回到内置」，不然用户以为关掉了搜索。
  if (!n) return `清空保存 = 回到内置 ${DEFAULT_KEYWORDS.length} 个词（不是不搜词）`
  return isDefaultKeywords(form.value.keywords) ? `${n} 个词 · 内置` : `${n} 个词`
})

/** 当前这版词跟出厂那套是不是一模一样（顺序不算）—— 相同就存空串，继续吃内置词库 */
function isDefaultKeywords(raw) {
  const cur = parseKeywords(raw, { max: 40 })
  if (cur.length !== DEFAULT_KEYWORDS.length) return false
  const key = (arr) => arr.map((s) => String(s).toLowerCase()).sort().join('|')
  return key(cur) === key(DEFAULT_KEYWORDS)
}

function markDirty() {
  dirty.value = true
  presetId.value = presetOf()
}

function presetOf() {
  // 跟 Schedule.vue 同一套比对：词序不同也算同一套（parseKeywords 拆开 → 排序 → 比集合）
  const cur = parseKeywords(form.value.keywords)
  if (!cur.length) return KEYWORD_PRESETS[0]?.id || ''
  const key = (arr) => [...arr].map((s) => String(s).toLowerCase()).sort().join('|')
  const k = key(cur)
  const hit = KEYWORD_PRESETS.find((p) => key(p.keywords) === k)
  return hit ? hit.id : ''
}

function onPreset(id) {
  const p = KEYWORD_PRESETS.find((x) => x.id === id)
  // keywords 是数组（DEFAULT_KEYWORDS 那种），铺进多行框要 join 成一行一个
  form.value.keywords = p && Array.isArray(p.keywords) ? p.keywords.join('\n') : ''
  presetId.value = id
  dirty.value = true
}

function onNum(key, v) {
  form.value[key] = v
  dirty.value = true
}

/** 时间类（HH:MM）：不能走 onNum 的语义（那个字段历史上只收整数），单独一个口子免得误 parseInt */
function onTime(key, v) {
  form.value[key] = String(v || '').trim()
  dirty.value = true
}

async function load() {
  try {
    const d = (await window.xnowpost?.getWarmupDefaults?.()) || {}
    form.value = {
      // 没存过就把内置词摊开给他看 —— 空白框没人知道脚本到底在搜什么
      keywords: d.keywords || DEFAULT_KEYWORDS.join('\n'),
      likes: d.likes ?? '',
      favorites: d.favorites ?? '',
      follows: d.follows ?? '',
      commentsPerAccount: d.commentsPerAccount ?? '',
      searchEveryMin: d.searchEveryMin ?? '',
      searchEveryMax: d.searchEveryMax ?? '',
      gapMin: d.gapMin ?? '',
      gapMax: d.gapMax ?? '',
      endBefore: d.endBefore ?? '',
    }
    presetId.value = presetOf()
    dirty.value = false
  } catch { /* 读不到就当全空 = 走内置默认 */ }
}

async function save() {
  saving.value = true
  try {
    // 必须转成纯对象：ref 的 .value 是 Vue 的响应式 Proxy，直接过 IPC 会报
    // 「An object could not be cloned」（2026-12-10 装机实测踩到）
    const plain = JSON.parse(JSON.stringify(form.value))
    // 跟出厂词库一样就存空串（= 继续走内置）：这样以后出厂词库更新时能吃到，
    // 也不会在 config 里留一份看起来像"用户自己写的"副本。
    if (isDefaultKeywords(plain.keywords)) plain.keywords = ''
    // 2026-12-17 修：这里以前走 saveWarmupDefaults（整份覆盖写），而 form 里没有
    // comments 键 → 每点一次「保存」就把「评论词库」页存好的词库整个清空。
    // 改走 patch（只写传进来的键），评论页反过来也不会冲掉这里的赞/藏/关注/节奏。
    const r = await window.xnowpost?.patchWarmupDefaults?.(plain)
    if (r && r.ok === false) {
      window.alert('保存失败：' + (r.message || '未知原因'))
    } else {
      dirty.value = false
    }
  } catch (e) {
    window.alert('保存失败：' + e.message)
  } finally {
    saving.value = false
  }
}

onMounted(load)

// ── 生成指令（2026-12-10 老板：「视频生成的指令由代码转为可视化可编辑」，
//    同日追加：「这个版块太专业了，站在普通用户的角度不会用也不会改，模拟用户视角去优化」）──
// 分两层：
//   ① 常用参数 —— 界面只露出几个数字（字幕几个字、镜头几秒…），存 config/prompt-params.json
//   ② 完整原文 —— 「高级」折叠里才展开，存 config/prompts/content_*.txt
// 出厂原文只读。「恢复默认」两层一起清掉，回到出厂状态。
const promptList = ref([])
const activePrompt = ref('video')
const promptText = ref('')
const promptState = ref(null)
const promptSaving = ref(false)
const paramSpecs = ref([])     // 参数规格（标签、范围，主进程给的）
const paramForm = ref({})      // 当前值，用户在界面上改这个
const paramDefaults = ref({})  // 默认值，只用来判「这条改过没有」

// 只显示当前 tab 用得上的：图文文案不显示「每个镜头几秒」
const visibleSpecs = computed(() =>
  paramSpecs.value.filter((s) => !s.only || s.only === activePrompt.value)
)

// 参数或原文任一处改过 → 标题旁打「已自定义」
const anyModified = computed(() => {
  const textDirty = !!(promptState.value && promptState.value.modified)
  const paramDirty = paramSpecs.value.some((s) => isSpecModified(s))
  return textDirty || paramDirty
})

function isSpecModified(s) {
  const v = paramForm.value[s.key]
  const d = paramDefaults.value[s.key]
  if (Array.isArray(d)) {
    return !Array.isArray(v) || Number(v[0]) !== Number(d[0]) || Number(v[1]) !== Number(d[1])
  }
  if (s.type === 'text') return String(v === undefined ? '' : v) !== String(d)
  return Number(v) !== Number(d)
}

function unitOf(key) {
  if (key === 'subZh' || key === 'bodyZh') return '字'
  if (key === 'bodyEn') return '词'
  if (key === 'shotSec') return '秒'
  if (key === 'tagCount') return '个'
  return ''
}

/** Vue 的 proxy 对象过不了 IPC（An object could not be cloned），一律先拍平 */
function plain(v) {
  return JSON.parse(JSON.stringify(v))
}

async function loadPrompts() {
  try {
    const list = (await window.xnowpost?.listPrompts?.()) || []
    promptList.value = list.map((p) => ({ key: p.key, label: p.label }))
    if (list.length && !list.some((p) => p.key === activePrompt.value)) {
      activePrompt.value = list[0].key
    }
    applyPromptState(list.find((p) => p.key === activePrompt.value) || null)
  } catch { /* 没有桥（预览模式）就当没有指令可编辑 */ }
}

async function loadParams() {
  try {
    const st = await window.xnowpost?.getPromptParams?.()
    if (!st) return
    paramSpecs.value = st.specs || []
    paramDefaults.value = plain(st.params || {})
    paramForm.value = plain(st.params || {})
  } catch { /* 读不到参数规格就只留原文编辑 */ }
}

function applyPromptState(st) {
  promptState.value = st
  promptText.value = st ? st.effective : ''
}

async function switchPrompt(key) {
  if (key === activePrompt.value) return
  // 切走前先问：有未保存改动就别静默丢掉
  if (promptState.value && promptText.value !== promptState.value.effective) {
    if (!window.confirm('切换会丢掉当前未保存的改动，继续？')) return
  }
  activePrompt.value = key
  try {
    applyPromptState(await window.xnowpost?.getPrompt?.(key))
  } catch { /* 读不到就留原样 */ }
}

async function saveAll() {
  promptSaving.value = true
  try {
    // ① 参数：整份提交，主进程会按范围夹一遍
    const rp = await window.xnowpost?.savePromptParams?.(plain(paramForm.value))
    if (rp && rp.ok === false) {
      window.alert('保存失败：' + (rp.message || '未知原因'))
      return
    }
    if (rp && rp.params) {
      paramDefaults.value = plain(rp.params)
      paramForm.value = plain(rp.params)
    }
    // ② 原文：只有真动过才写，没动的不要存成「用户版」（否则以后出厂更新吃不到）
    if (promptState.value && promptText.value !== promptState.value.effective) {
      const r = await window.xnowpost?.savePrompt?.(activePrompt.value, promptText.value)
      if (r && r.ok === false) {
        // 参数那一步已经写盘了，别说成「全都失败」——用户要知道哪些生效了
        window.alert('参数已保存，但原文没存上：' + (r.message || '未知原因'))
        return
      }
      if (r && r.state) applyPromptState(r.state)
    }
  } catch (e) {
    window.alert('保存失败：' + e.message)
  } finally {
    promptSaving.value = false
  }
}

async function resetAll() {
  if (!window.confirm('恢复成出厂默认？参数和两个 tab 里改过的原文都会丢掉。')) return
  promptSaving.value = true
  try {
    const r1 = await window.xnowpost?.resetPromptParams?.()
    if (r1 && r1.ok === false) {
      window.alert('恢复失败：' + (r1.message || '未知原因'))
      await loadParams() // 参数可能已经在磁盘上变了，读回真实状态再报错
      return
    }
    // 两个 tab 的原文都清 —— confirm 里承诺的是「都会丢掉」，只清当前 tab 就是骗人
    for (const p of promptList.value) {
      const r = await window.xnowpost?.resetPrompt?.(p.key)
      if (r && r.ok === false) {
        window.alert('恢复失败：' + (r.message || '未知原因'))
        break
      }
    }
    // 不管上面成没成，界面一律按磁盘真实内容刷新（别让旋钮显示旧值而文件已回默认）
    await loadPrompts()
    await loadParams()
  } catch (e) {
    window.alert('恢复失败：' + e.message)
    await loadParams()
  } finally {
    promptSaving.value = false
  }
}

onMounted(() => {
  loadPrompts()
  loadParams()
})
</script>

<style scoped>
/* 养号设置：卡片 + 字段行，颜色全部走 theme.css 变量 */
.page {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 24px 28px 32px;
}

.page-head { display: flex; align-items: center; gap: 12px; }
.page-head h1 {
  margin: 0;
  font-size: var(--fs-title1);
  line-height: var(--lh-title1);
  letter-spacing: var(--tr-title1);
  font-weight: 600;
  color: var(--text);
  flex: none;
  white-space: nowrap;
}
.head-actions { display: flex; align-items: center; gap: 10px; margin-left: auto; }

.dirty-dot {
  display: inline-flex;
  align-items: center;
  height: 22px;
  padding: 0 9px;
  border-radius: var(--r-sm);
  font-size: var(--fs-subhead);
  font-weight: 500;
  color: var(--warn);
  background: var(--warn-soft);
  border: 1px solid var(--warn-line);
  white-space: nowrap;
}

/* ── 字段行 ── */
.row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.sub {
  margin-top: 8px;
  font-size: var(--fs-subhead);
  line-height: 1.6;
  color: var(--text-3);
}
.hint { font-size: var(--fs-subhead); color: var(--text-3); white-space: nowrap; }

/* 关键词是多行文本：标签跟首行顶对齐，框跟统计竖排（跟「评论词库」页同一套） */
.x-field.col { align-items: flex-start; }
.col-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.kw-box {
  width: 100%;
  min-height: 190px;
  resize: vertical;
  box-sizing: border-box;
  padding: 10px 12px;
  border: 1px solid var(--stroke-2);
  border-radius: var(--r-sm);
  background: var(--field-bg);
  color: var(--text);
  font-family: var(--font-mono);
  font-size: var(--fs-subhead);
  line-height: 1.8;
  tab-size: 2;
}
.kw-box:hover { border-color: var(--border-strong); }
.kw-box:focus { outline: none; border-color: var(--focus); box-shadow: 0 0 0 2px var(--brand-soft); }
.sep { color: var(--text-3); }
.foot { font-size: var(--fs-subhead); line-height: 1.6; color: var(--text-3); }

/* 成对数字（x ~ y 单位）用横排 */
.pair { display: flex; align-items: center; gap: 6px; min-width: 0; flex-wrap: wrap; }
.num { width: 72px; flex: none; text-align: center; }
.unit { font-size: var(--fs-subhead); color: var(--text-3); white-space: nowrap; }

/* ── 生成指令 ── */
.prompt-head { flex-wrap: wrap; row-gap: 8px; }
.prompt-head .x-spacer { flex: 1; }
.tabs { display: inline-flex; align-items: center; gap: 2px; padding: 3px; border-radius: var(--r-sm); background: var(--surface-2); border: 1px solid var(--border); }
.tab {
  padding: 4px 10px;
  border: 1px solid transparent;
  border-radius: 4px;
  background: transparent;
  color: var(--text-2);
  font-size: var(--fs-subhead);
  font-family: var(--font-ui);
  cursor: pointer;
  transition: background var(--dur-1) var(--ease), color var(--dur-1) var(--ease);
}
.tab:hover { color: var(--text); }
.tab.on { background: var(--surface-3); color: var(--text); font-weight: 500; }

.prompt-box {
  width: 100%;
  min-height: 300px;
  resize: vertical;
  box-sizing: border-box;
  margin-top: 8px;
  padding: 10px 12px;
  border: 1px solid var(--stroke-2);
  border-radius: var(--r-sm);
  background: var(--field-bg);
  color: var(--text);
  font-family: var(--font-mono);
  font-size: var(--fs-subhead);
  line-height: 1.6;
}
.prompt-box:focus { outline: none; border-color: var(--focus); box-shadow: 0 0 0 2px var(--brand-soft); }
.sub code {
  padding: 1px 4px;
  border-radius: 3px;
  background: var(--surface-2);
  color: var(--text-2);
  font-family: var(--font-mono);
}

/* ── 常用参数（人话旋钮）── */
.p-params { display: flex; flex-direction: column; }
.p-ctl { display: flex; align-items: center; gap: 6px; min-width: 0; flex-wrap: wrap; }
.p-num {
  width: 74px;
  height: var(--ctl-h);
  flex: none;
  padding: 0 8px;
  box-sizing: border-box;
  text-align: center;
  border: 1px solid var(--stroke-2);
  border-radius: var(--r-sm);
  background: var(--field-bg);
  color: var(--text);
  font-size: var(--fs-callout);
  font-family: var(--font-ui);
}
.p-text {
  flex: 1 1 120px;
  min-width: 80px;
  height: var(--ctl-h);
  padding: 0 8px;
  box-sizing: border-box;
  border: 1px solid var(--stroke-2);
  border-radius: var(--r-sm);
  background: var(--field-bg);
  color: var(--text);
  font-size: var(--fs-callout);
  font-family: var(--font-ui);
}
.p-num:hover, .p-text:hover { border-color: var(--border-strong); }
.p-num:focus, .p-text:focus { outline: none; border-color: var(--focus); box-shadow: 0 0 0 2px var(--brand-soft); }
.p-sep, .p-unit { color: var(--text-3); font-size: var(--fs-subhead); }
.p-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex: none;
  justify-self: end;
  background: var(--brand);
}

/* ── 高级原文（默认收起）── */
.p-adv { margin-top: 12px; border-top: 1px solid var(--border); padding-top: 8px; }
.p-adv > summary {
  cursor: pointer;
  padding: 4px 0;
  font-size: var(--fs-subhead);
  color: var(--text-3);
  user-select: none;
}
.p-adv > summary:hover { color: var(--brand); }
.p-adv .prompt-box { margin-top: 6px; }

@media (max-width: 820px) {
  .page { padding: 16px 12px 24px; }
}
</style>
