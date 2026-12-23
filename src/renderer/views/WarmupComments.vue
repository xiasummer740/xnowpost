<template>
  <div class="page">
    <div class="x-head page-head">
      <h1>评论词库</h1>
      <span v-if="dirty" class="dirty-dot">未保存</span>
      <div class="x-spacer"></div>
      <div class="head-actions">
        <button class="x-btn" :disabled="working" @click="resetUsed">重新洗牌</button>
        <button class="x-btn primary" :disabled="working" @click="save">{{ working ? '保存中…' : '保存' }}</button>
      </div>
    </div>

    <section class="x-card">
      <div class="x-card-head">
        <h2>词库</h2>
      </div>
      <div class="x-card-body">
        <div class="x-field">
          <span class="x-label">预设</span>
          <div class="pair">
            <select class="x-select" :value="presetId" @change="onPreset($event.target.value)">
              <option v-for="p in COMMENT_PRESETS" :key="p.id" :value="p.id">{{ p.name }}</option>
              <option value="">自定义</option>
            </select>
          </div>
        </div>
        <div class="x-field col">
          <span class="x-label">评论</span>
          <div class="col-main">
            <textarea
              class="box"
              spellcheck="false"
              :value="text"
              placeholder="一行一条，随便写"
              @input="onInput($event.target.value)"
            ></textarea>
            <span class="hint">{{ lineCount }} 条 · 还剩 {{ stats.fresh }} 条没用过</span>
          </div>
        </div>
        <div class="sub">一行一条。上面这些是预置示例，不像自己说话就随便改、随便删、随便加，改完点保存。脚本挑词时优先挑没用过的，用完了才回头挑最久没用的。</div>
      </div>
    </section>

    <div class="foot">每号最多说几条，在「养号设置 → 每号上限」里填。</div>
  </div>
</template>

<script setup>
import { ref, computed, onMounted } from 'vue'
import { COMMENT_PRESETS, DEFAULT_COMMENTS, parseComments, joinComments } from '../../warmup-comments.js'

const text = ref('')
const dirty = ref(false)
const working = ref(false)
const presetId = ref('')
const stats = ref({ total: 0, fresh: 0 })

const lineCount = computed(() => {
  const n = parseComments(text.value).length
  return n || DEFAULT_COMMENTS.length
})

function markDirty() {
  dirty.value = true
  presetId.value = presetOf()
  refreshStats()
}

function presetOf() {
  // 跟关键词库同一套比对：顺序不同也算同一套（拆开 → 小写 → 排序 → 比集合）
  const cur = parseComments(text.value)
  if (!cur.length) return COMMENT_PRESETS[0]?.id || ''
  const key = (arr) => [...arr].map((s) => String(s).toLowerCase()).sort().join('|')
  const k = key(cur)
  const hit = COMMENT_PRESETS.find((p) => key(p.comments) === k)
  return hit ? hit.id : ''
}

function onPreset(id) {
  const p = COMMENT_PRESETS.find((x) => x.id === id)
  if (p) text.value = joinComments(p.comments)
  presetId.value = id
  dirty.value = true
  refreshStats()
}

function onInput(v) {
  text.value = v
  markDirty()
}

async function refreshStats() {
  try {
    const r = await window.xnowpost?.getCommentStats?.(text.value)
    if (r && r.ok !== false) stats.value = { total: r.total, fresh: r.fresh }
  } catch { /* 桥不在（预览模式）就不显示统计 */ }
}

async function load() {
  try {
    const d = (await window.xnowpost?.getWarmupDefaults?.()) || {}
    const saved = d.comments ? String(d.comments) : ''
    // 没存过就先把他内置的那份摊开给他看 —— 空白框没人知道该写什么，
    // 摊开之后他能直接删/改，改完保存就变成他自己的词库。
    text.value = saved || joinComments(DEFAULT_COMMENTS)
    presetId.value = presetOf()
    dirty.value = false
  } catch { /* 读不到就当没存过 */ }
  refreshStats()
}

async function save() {
  working.value = true
  try {
    // 只传 comments 这一个字段：走 patch 口子，不会把「养号设置」里
    // 的赞/藏/关注/节奏一起冲掉（整份覆盖写会把它们清空）
    const r = await window.xnowpost?.patchWarmupDefaults?.({ comments: text.value })
    if (r && r.ok === false) {
      window.alert('保存失败：' + (r.message || '未知原因'))
    } else {
      dirty.value = false
      refreshStats()
    }
  } catch (e) {
    window.alert('保存失败：' + e.message)
  } finally {
    working.value = false
  }
}

async function resetUsed() {
  if (!window.confirm('清空「哪些话已经说过」的记录，让词库重新从头轮？\n\n词本身不会删。')) return
  working.value = true
  try {
    await window.xnowpost?.resetCommentUsed?.()
    refreshStats()
  } finally {
    working.value = false
  }
}

onMounted(load)
</script>

<style scoped>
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

.pair { display: flex; align-items: center; gap: 6px; min-width: 0; flex-wrap: wrap; }
.sub {
  margin-top: 8px;
  font-size: var(--fs-subhead);
  line-height: 1.6;
  color: var(--text-3);
}
.hint { font-size: var(--fs-subhead); color: var(--text-3); }
.foot { font-size: var(--fs-subhead); line-height: 1.6; color: var(--text-3); }

/* 词库是一条一行的文本，标签要跟内容顶对齐，不然行长了一样难看 */
.x-field.col { align-items: flex-start; }
.col-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.box {
  flex: 1;
  min-width: 0;
  min-height: 420px;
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
.box:focus { outline: none; border-color: var(--accent); }
</style>
