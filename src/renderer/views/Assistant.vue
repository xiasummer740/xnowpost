<template>
  <div class="asst-page">
    <div class="x-head">
      <h1>AI 助手</h1>
      <span class="x-sub">问它今天发了什么、为什么失败，也可以让它改配置 / 改闹钟 / 跑一轮（改之前会让你确认）</span>
      <div class="x-spacer"></div>
      <button class="x-mini" :disabled="busy" title="清空对话" @click="reset">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round">
          <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" />
        </svg>
        清空
      </button>
    </div>

    <div class="x-card asst-card">
      <div ref="scroller" class="asst-log">
        <div v-if="!log.length" class="asst-empty">
          <p class="asst-hint-title">可以这样问：</p>
          <div class="asst-hints">
            <button v-for="h in hints" :key="h" class="chip" @click="ask(h)">{{ h }}</button>
          </div>
          <p class="x-tip">
            它读的是真实数据，不会编数字。改配置 / 改闹钟 / 发内容会先显示要改什么，点了「执行」才生效，30 分钟内可撤销。
          </p>
        </div>

        <div v-for="(m, i) in log" :key="i" class="asst-row" :class="'is-' + m.role">
          <div v-if="m.role === 'user'" class="bubble user">{{ m.text }}</div>

          <div v-else-if="m.role === 'assistant'" class="bubble assistant" v-html="render(m.text)"></div>

          <!-- 思考过程（只有推理模型会给；默认收起，免得刷屏） -->
          <div v-else-if="m.role === 'reasoning'" class="reason-box">
            <button class="reason-toggle" @click="m._open = !m._open">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round">
                <path d="M12 3a6 6 0 0 0-3.6 10.8c.5.4.8 1 .8 1.6V17h5.6v-1.6c0-.6.3-1.2.8-1.6A6 6 0 0 0 12 3z" />
                <path d="M9.5 20h5" />
              </svg>
              思考过程（{{ m.text.length }} 字）{{ m._open ? '· 收起' : '· 展开' }}
            </button>
            <pre v-if="m._open" class="reason-text">{{ m.text }}</pre>
          </div>

          <div
            v-else-if="m.role === 'tool'"
            class="tool-chip"
            :class="{
              bad: m.ok === false,
              skip: m.skipped,
              good: m.ok !== false && m.verdict === 'success',
              warn: m.ok !== false && (m.verdict === 'unconfirmed' || m.verdict === 'failed' || m.verdict === 'stalled'),
            }"
            :title="m.preview"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round">
              <path d="M14.7 6.3a4 4 0 0 0 5 5L21 21H3l9.7-9.7a4 4 0 0 1 2-5z" />
            </svg>
            <span class="tool-name">{{ m.name }}</span>
            <span v-if="m.detail" class="tool-detail">{{ m.detail }}</span>
            <span class="tool-ms">{{ m.ok === false ? '失败' : m.skipped ? '已跳过' : m.ms + 'ms' }}</span>
          </div>

          <div v-else-if="m.role === 'error'" class="bubble error">{{ m.text }}</div>
        </div>

        <div v-if="pending.length" class="confirm-box">
          <p class="confirm-title">
            这一步会真的改动东西，确认后才执行：
            <button v-if="pending.length > 1" class="x-btn asst-all" :disabled="busy" @click="decideAll">
              全部执行（{{ pending.length }} 步）
            </button>
          </p>
          <div v-for="p in pending" :key="p.id" class="confirm-item">
            <span class="x-tag" :class="p.level === 'spend' ? 'warn' : 'brand'">{{ p.level === 'spend' ? '会花钱' : '改配置' }}</span>
            <pre class="confirm-text">{{ p.preview }}</pre>
            <div class="confirm-actions">
              <button class="x-btn" :disabled="busy" @click="decide(p.id, true)">执行</button>
              <button class="x-mini" :disabled="busy" @click="decide(p.id, false)">跳过</button>
            </div>
          </div>
        </div>

        <div v-if="busy" class="asst-thinking">
          <span class="dot"></span><span class="dot"></span><span class="dot"></span>
          <span class="thinking-text">{{ thinkingText }}</span>
        </div>
      </div>

      <!-- 撤销栏：只对"改配置 / 改定时"出现（跑生成/发布/采集钱已经出去了，不提供撤销） -->
      <div v-if="undoList.length" class="undo-bar">
        <span class="undo-hint">30 分钟内可撤销：</span>
        <button
          v-for="u in undoList"
          :key="u.id"
          class="undo-chip"
          :disabled="busy"
          :title="'把 ' + u.label + ' 之前的内容原样恢复'"
          @click="doUndo(u.id)"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
            <path d="M9 14 4 9l5-5" />
            <path d="M4 9h10a6 6 0 0 1 0 12h-3" />
          </svg>
          {{ u.text }}
        </button>
      </div>

      <div class="asst-input-row">
        <textarea
          ref="input"
          v-model="draft"
          class="x-textarea asst-input"
          rows="3"
          spellcheck="false"
          autocorrect="off"
          autocomplete="off"
          :disabled="busy || !!pending.length"
          :placeholder="pending.length ? '先点上面的「执行」或「跳过」' : '问点什么，例如：今天发了几个？哪个号掉登录了？'"
          @keydown.enter.exact.prevent="send"
        ></textarea>
        <button class="x-btn primary asst-send" :disabled="busy || !draft.trim() || !!pending.length" @click="send">
          发送
        </button>
      </div>
      <p class="asst-foot">
        Enter 发送 · Shift+Enter 换行
      </p>
    </div>

    <!-- 助手的配置（2026-12-17）：提示词和示例提问原来写死在代码里 -->
    <div class="x-card asst-cfg">
      <details>
        <summary>助手的配置（系统提示词 / 示例提问）</summary>
        <div class="asst-cfg-body">
          <label class="asst-cfg-block">
            <span>示例提问（一行一条，点了就直接发出去）</span>
            <textarea v-model="cfgHintsText" class="x-input" rows="6"></textarea>
          </label>
          <label class="asst-cfg-block">
            <span>系统提示词</span>
            <textarea v-model="cfgPrompt" class="x-input" rows="16"></textarea>
            <span class="x-tip">{today} {appVersion} {modelLine} {memBlock}</span>
          </label>
          <div class="asst-cfg-ops">
            <button class="x-mini" :disabled="cfgBusy" @click="saveAssistantCfg">{{ cfgBusy ? '保存中…' : '保存' }}</button>
            <span class="x-tip">{{ cfgMsg }}</span>
          </div>
        </div>
      </details>
    </div>
  </div>
</template>

<script setup>
import { nextTick, onMounted, onUnmounted, ref } from 'vue';

const log = ref([]);
const pending = ref([]);
// 可撤销的写操作（主进程每次响应都捎回来，过期/已撤销的会自动消失）
const undoList = ref([]);
const draft = ref('');
const busy = ref(false);
const thinkingText = ref('思考中…');
const scroller = ref(null);
const input = ref(null);

// 示例提问 = 点了直接发出去的快捷按钮（2026-12-17 起可改：存 config/assistant-config.json）
const hints = ref([]);
const cfgHintsText = ref('');
const cfgPrompt = ref('');
const cfgBusy = ref(false);
const cfgMsg = ref('');
// 读配置成功过没有 —— 没读到就点保存会把示例提问写成一个空数组（复审 P1 同类问题）
const cfgLoaded = ref(false);

async function loadAssistantCfg() {
  try {
    const c = await window.xnowpost?.getAssistantConfig?.();
    if (!c) return;
    hints.value = Array.isArray(c.hints) ? c.hints : [];
    cfgHintsText.value = hints.value.join('\n');
    cfgPrompt.value = c.systemPrompt || '';
    cfgLoaded.value = true;
  } catch (_) {}
}

async function saveAssistantCfg() {
  if (cfgBusy.value) return;
  if (!cfgLoaded.value) {
    cfgMsg.value = '配置还没读出来，刷新一下页面再保存（现在保存会把示例提问清空）';
    return;
  }
  cfgBusy.value = true;
  cfgMsg.value = '';
  try {
    const raw = {
      hints: cfgHintsText.value.split('\n').map((s) => s.trim()).filter(Boolean),
      systemPrompt: cfgPrompt.value,
    };
    const r = await window.xnowpost?.saveAssistantConfig?.(raw);
    if (r && r.ok === false) {
      cfgMsg.value = r.message || '保存失败';
    } else {
      cfgMsg.value = '已保存';
      if (r && r.saved) {
        hints.value = Array.isArray(r.saved.hints) ? r.saved.hints : [];
        cfgHintsText.value = hints.value.join('\n');
        cfgPrompt.value = r.saved.systemPrompt || '';
      }
    }
  } catch (e) {
    cfgMsg.value = '保存失败：' + ((e && e.message) || e);
  } finally {
    cfgBusy.value = false;
  }
}

const thinkingMessages = ['看数据…', '读日志…', '算一下…'];
let thinkingTimer = null;
/** 取消订阅「助手主动回报」 */
let offUpdate = null;

function startThinking() {
  busy.value = true;
  let i = 0;
  thinkingText.value = thinkingMessages[0];
  clearInterval(thinkingTimer);
  thinkingTimer = setInterval(() => {
    i = (i + 1) % thinkingMessages.length;
    thinkingText.value = thinkingMessages[i];
  }, 1400);
}
function stopThinking() {
  busy.value = false;
  clearInterval(thinkingTimer);
  thinkingTimer = null;
}

/** 只允许 **粗体** 与换行（不用 v-html 渲染模型原文，避免注入） */
function render(text) {
  const esc = String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return esc
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\n/g, '<br>');
}

async function scrollBottom() {
  await nextTick();
  const el = scroller.value;
  if (el) el.scrollTop = el.scrollHeight;
}

/** 把主进程返回的快照合并进界面 */
function applyResult(r) {
  if (!r) return;
  if (Array.isArray(r.view)) {
    log.value = r.view.map((v) => ({ ...v }));
  }
  pending.value = Array.isArray(r.pending) ? r.pending : [];
  undoList.value = Array.isArray(r.undo) ? r.undo : [];
  if (r.ok === false && r.error) {
    log.value.push({ role: 'error', text: r.error });
  }
  scrollBottom();
}

async function send() {
  const text = draft.value.trim();
  if (!text || busy.value || pending.value.length) return;
  draft.value = '';
  log.value.push({ role: 'user', text });
  startThinking();
  scrollBottom();
  try {
    const r = await window.xnowpost.assistantSend(text);
    applyResult(r);
  } catch (e) {
    log.value.push({ role: 'error', text: `请求失败：${e.message}` });
  } finally {
    stopThinking();
  }
}

function ask(text) {
  draft.value = text;
  send();
}

async function decide(id, approve) {
  if (busy.value) return;
  const target = pending.value.find((p) => p.id === id);
  const approvals = pending.value.map((p) => ({ id: p.id, approve: p.id === id ? approve : false }));
  pending.value = [];
  if (target) {
    log.value.push({
      role: 'tool',
      name: approve ? '执行' : '跳过',
      detail: String(target.preview).split('\n')[0],
      preview: target.preview,
      ok: approve,
      skipped: !approve,
      ms: 0,
    });
  }
  startThinking();
  try {
    const r = await window.xnowpost.assistantAnswer(approvals);
    applyResult(r);
  } catch (e) {
    log.value.push({ role: 'error', text: `执行失败：${e.message}` });
  } finally {
    stopThinking();
  }
}

/** 一批待确认动作一次全执行（模型一次提议 10 个闹钟时，不该让人点 10 下） */
async function decideAll() {
  if (busy.value || !pending.value.length) return;
  const items = pending.value.map((p) => ({ id: p.id, approve: true }));
  for (const p of pending.value) {
    log.value.push({
      role: 'tool',
      name: '执行',
      detail: String(p.preview).split('\n')[0],
      preview: p.preview,
      ok: true,
      ms: 0,
    });
  }
  pending.value = [];
  startThinking();
  try {
    applyResult(await window.xnowpost.assistantAnswer(items));
  } catch (e) {
    log.value.push({ role: 'error', text: `执行失败：${e.message}` });
  } finally {
    stopThinking();
  }
}

async function doUndo(id) {
  if (busy.value) return;
  const item = undoList.value.find((u) => u.id === id);
  startThinking();
  try {
    const r = await window.xnowpost.assistantUndo(id);
    applyResult(r);
    if (r && r.ok) {
      log.value.push({
        role: 'tool',
        preview: `↩ 撤销：${item ? item.label : id}${Array.isArray(r.restored) && r.restored.length ? `（${r.restored.join('、')}）` : ''}`,
        ok: true,
        ms: 0,
      });
    }
  } catch (e) {
    log.value.push({ role: 'error', text: `撤销失败：${e.message}` });
  } finally {
    stopThinking();
    scrollBottom();
  }
}

async function reset() {
  try {
    await window.xnowpost.assistantReset();
  } catch (_) { /* 清不掉也不影响继续问 */ }
  log.value = [];
  pending.value = [];
  draft.value = '';
  input.value?.focus();
}

onMounted(async () => {
  try {
    const s = await window.xnowpost.assistantState();
    if (s) applyResult(s);
  } catch (_) { /* 首次进入拿不到状态就直接空白 */ }
  // 助手跑完任务会主动回报（不用用户守着时间问「OK 了吗」）
  offUpdate = window.xnowpost.onAssistantUpdate?.((s) => {
    if (s) applyResult(s);
  }) || null;
  loadAssistantCfg(); // 示例提问 + 系统提示词（用户改过的优先）
  input.value?.focus();
});

onUnmounted(() => {
  if (typeof offUpdate === 'function') offUpdate();
  clearInterval(thinkingTimer);
});

</script>

<style scoped>
/* AI 助手：暗色聊天界面，颜色全部走 theme.css 变量 */
.asst-page {
  display: flex;
  flex-direction: column;
  gap: 8px;
  height: 100%;
  min-height: 0;
}
.asst-card {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-height: 0;
  overflow: hidden;
}

/* ── 消息区：自己滚，输入区固定在卡片底部 ── */
.asst-log {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

/* ── 空态：建议问题做成 chip，点了就直接问 ── */
.asst-empty { display: flex; flex-direction: column; gap: 12px; }
.asst-hint-title { margin: 0; color: var(--text-3); font-size: var(--fs-subhead); }
.asst-hints { display: flex; flex-wrap: wrap; gap: 8px; }
.chip {
  display: inline-flex;
  align-items: center;
  height: var(--ctl-h-sm);
  padding: 0 10px;
  border-radius: var(--r-sm);
  background: var(--brand-soft);
  border: 1px solid var(--brand-line);
  color: var(--brand);
  font-size: var(--fs-subhead);
  line-height: 1;
  font-family: var(--font-ui);
  cursor: pointer;
  white-space: nowrap;
  transition: background var(--dur-1) var(--ease), border-color var(--dur-1) var(--ease),
              color var(--dur-1) var(--ease);
}
.chip:hover { background: var(--brand-grad-soft); border-color: var(--brand); color: var(--brand-hover); }

.asst-row { display: flex; }
.is-user { justify-content: flex-end; }

/* ── 气泡：AI 走 surface-2，用户走 brand-soft，圆角 10，无渐变 ── */
.bubble {
  max-width: 78%;
  padding: 9px 13px;
  border-radius: var(--r-md);
  font-size: var(--fs-body);
  line-height: 1.65;
  letter-spacing: var(--tr-body);
  word-break: break-word;
}
.bubble.user {
  background: var(--brand-soft);
  border: 1px solid var(--brand-line);
  color: var(--brand);
}
.bubble.assistant {
  background: var(--surface-2);
  border: 1px solid var(--border);
  color: var(--text);
}
.bubble.assistant :deep(code) {
  background: var(--surface-3);
  color: var(--text);
  padding: 1px 5px;
  border-radius: 4px;
  font-size: var(--fs-subhead);
  font-family: var(--font-mono);
}
.bubble.assistant :deep(strong) { color: var(--text); font-weight: 600; }
.bubble.error {
  background: var(--danger-soft);
  border: 1px solid var(--danger-line);
  color: var(--danger);
}

/* ── 工具调用回执（结论行是重点，工具名当注解）── */
.tool-chip {
  align-self: flex-start;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 86%;
  padding: 4px 9px;
  border-radius: var(--r-sm);
  background: var(--surface-2);
  border: 1px solid var(--border);
  color: var(--text-3);
  font-size: var(--fs-subhead);
}
.tool-chip svg { width: 12px; height: 12px; flex: 0 0 auto; stroke: currentColor; fill: none; stroke-width: 1.7; }
.tool-chip.bad {
  border-color: var(--danger-line);
  background: var(--danger-soft);
  color: var(--danger);
}
.tool-chip.skip { opacity: 0.72; }
.tool-chip.good { border-color: var(--ok-line); }
.tool-chip.warn {
  border-color: var(--warn-line);
  background: var(--warn-soft);
  color: var(--warn);
}
.tool-name { flex: 0 0 auto; opacity: 0.85; font-family: var(--font-mono); }
.tool-detail {
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tool-chip.bad .tool-detail { color: var(--danger); }
.tool-ms { flex: 0 0 auto; opacity: 0.7; font-variant-numeric: tabular-nums; }

/* ── 推理模型的思考过程（默认收起）── */
.reason-box { align-self: flex-start; max-width: 86%; }
.reason-toggle {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 9px;
  border-radius: var(--r-pill);
  font-size: var(--fs-subhead);
  font-family: var(--font-ui);
  background: var(--surface-2);
  border: 1px solid var(--border);
  color: var(--text-3);
  cursor: pointer;
  transition: color var(--dur-1) var(--ease), border-color var(--dur-1) var(--ease);
}
.reason-toggle:hover { color: var(--text-2); border-color: var(--border-strong); }
.reason-toggle svg { width: 12px; height: 12px; stroke: currentColor; fill: none; stroke-width: 1.7; }
.reason-text {
  margin: 6px 0 0;
  padding: 9px 11px;
  border-radius: var(--r-sm);
  background: var(--surface-2);
  border: 1px solid var(--border);
  color: var(--text-2);
  font-size: var(--fs-subhead);
  line-height: 1.6;
  font-family: var(--font-ui);
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 300px;
  overflow: auto;
}

/* ── 执行前确认（会改动东西才出现）── */
.confirm-box {
  border: 1px solid var(--warn-line);
  background: var(--warn-soft);
  border-radius: var(--r-md);
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.confirm-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin: 0;
  font-size: var(--fs-callout);
  color: var(--text);
}
.asst-all { height: var(--ctl-h-sm); padding: 0 10px; font-size: var(--fs-subhead); }
.confirm-item { display: flex; flex-direction: column; gap: 6px; }
.confirm-text {
  margin: 0;
  white-space: pre-wrap;
  word-break: break-word;
  font-family: var(--font-mono);
  font-size: var(--fs-subhead);
  line-height: 1.6;
  color: var(--text);
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  padding: 8px 10px;
}
.confirm-actions { display: flex; gap: 6px; }

/* ── 思考中 ── */
.asst-thinking {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 4px 2px;
  color: var(--text-3);
  font-size: var(--fs-callout);
}
.asst-thinking .dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--brand);
  animation: asst-blink 1.1s infinite;
}
.asst-thinking .dot:nth-child(2) { animation-delay: 0.18s; }
.asst-thinking .dot:nth-child(3) { animation-delay: 0.36s; }
.thinking-text { margin-left: 4px; }
@keyframes asst-blink { 0%, 70%, 100% { opacity: 0.25; } 35% { opacity: 1; } }

/* ── 撤销栏（只在改配置 / 改闹钟后出现）── */
.undo-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 7px;
  padding: 8px 16px;
  border-top: 1px solid var(--border);
  background: var(--warn-soft);
}
.undo-hint { font-size: var(--fs-subhead); color: var(--warn); font-weight: 600; }
.undo-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: var(--ctl-h-sm);
  padding: 0 10px;
  background: var(--surface);
  color: var(--text);
  border: 1px solid var(--warn-line);
  border-radius: var(--r-pill);
  font-size: var(--fs-subhead);
  font-family: var(--font-ui);
  cursor: pointer;
  transition: border-color var(--dur-1) var(--ease), background var(--dur-1) var(--ease);
}
.undo-chip svg { width: 11px; height: 11px; stroke: currentColor; fill: none; stroke-width: 1.8; }
.undo-chip:hover:not(:disabled) { border-color: var(--warn); background: var(--surface-2); }
.undo-chip:disabled { opacity: 0.5; cursor: default; }

/* ── 输入区：固定底部，不随消息滚动 ── */
.asst-input-row {
  display: flex;
  align-items: flex-end;
  gap: 10px;
  padding: 12px 16px 6px;
  border-top: 1px solid var(--border);
  background: var(--surface);
  flex: 0 0 auto;
}
.asst-input {
  flex: 1 1 auto;
  resize: none;
  font-family: var(--font-ui);
  min-height: 76px;
  max-height: 220px;
  padding: 9px 11px;
  font-size: var(--fs-body);
  line-height: 1.6;
  cursor: text;
}
.asst-input:disabled { cursor: not-allowed; opacity: 0.65; }
.asst-send { flex: 0 0 84px; height: var(--ctl-h-lg); font-size: var(--fs-body); }
.asst-foot {
  margin: 0;
  padding: 0 16px 12px;
  font-size: var(--fs-subhead);
  color: var(--text-3);
  flex: 0 0 auto;
}

@media (max-width: 820px) {
  .bubble { max-width: 88%; }
  .asst-input-row { flex-wrap: wrap; }
  .asst-send { flex: 1 1 100%; }
}

/* ── 助手的配置（系统提示词 / 示例提问，2026-12-17）── */
.asst-cfg { padding: 0; }
.asst-cfg > details > summary {
  padding: 11px 16px;
  cursor: pointer; user-select: none;
  font-size: var(--fs-callout); color: var(--text-2);
}
.asst-cfg[open] > details > summary,
.asst-cfg details[open] > summary { border-bottom: 1px solid var(--border); }
.asst-cfg-body { display: flex; flex-direction: column; gap: 8px; padding: 12px 16px 14px; }
.asst-cfg-block { display: flex; flex-direction: column; gap: 4px; font-size: var(--fs-subhead); color: var(--text-3); }
.asst-cfg-block textarea { width: 100%; resize: vertical; line-height: 1.55; }
.asst-cfg-ops { display: flex; align-items: center; gap: 8px; }
</style>
