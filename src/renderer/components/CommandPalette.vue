<template>
  <!-- 全局命令面板：Ctrl+K 唤出，打两个字母就跳到那一页，不用在侧栏里一路找 -->
  <Teleport to="body">
    <div v-if="open" class="cp-mask" @click.self="close" @keydown.esc="close">
      <div class="cp-box" role="dialog" aria-label="快速跳转">
        <div class="cp-input-row">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
            <circle cx="11" cy="11" r="6.5" />
            <path d="m16 16 4.5 4.5" />
          </svg>
          <input
            ref="inp"
            v-model="q"
            placeholder="跳到哪一页？输入名字或关键词…"
            spellcheck="false"
            @keydown.down.prevent="move(1)"
            @keydown.up.prevent="move(-1)"
            @keydown.tab.prevent="move(1)"
            @keydown.enter.prevent="pick"
            @keydown.esc.prevent="close"
          />
          <kbd>Esc</kbd>
        </div>
        <div class="cp-list">
          <button
            v-for="(it, i) in shown"
            :key="it.path"
            type="button"
            class="cp-item"
            :class="{ on: i === cur }"
            @click="go(it)"
            @mouseenter="cur = i"
          >
            <span class="cp-name">{{ it.name }}</span>
            <span class="cp-desc">{{ it.desc }}</span>
            <span class="cp-group">{{ it.group }}</span>
          </button>
          <div v-if="!shown.length" class="cp-empty">没有匹配的页面</div>
        </div>
        <div class="cp-foot">
          <span><kbd>↑</kbd><kbd>↓</kbd> 选择</span>
          <span><kbd>Enter</kbd> 打开</span>
          <span><kbd>Ctrl</kbd><kbd>K</kbd> 随时唤出</span>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup>
import { computed, nextTick, ref, watch } from 'vue';
import { useRouter } from 'vue-router';

const router = useRouter();
const open = ref(false);
const q = ref('');
const cur = ref(0);
const inp = ref(null);

// desc 里塞的是用户会想到的词（不是页面名），这样搜「代理」「开环境」也能命中
const ITEMS = [
  { name: '首页', desc: '今天跑了几轮 · 下一条任务 · 完成情况', path: '/', group: '工作台' },
  { name: '账号', desc: '登录 · 资料 · 凭据 · 批量改', path: '/accounts', group: '工作台' },
  { name: '定时', desc: '闹钟 · 每天几点跑什么', path: '/schedule', group: '工作台' },
  { name: '日报', desc: '播放 粉丝 数据 · 趋势 · 推送', path: '/report', group: '数据' },
  { name: '历史', desc: '每次生成的内容与发布记录', path: '/history', group: '数据' },
  { name: '日志', desc: '运行日志 · 报错排查', path: '/logs', group: '数据' },
  { name: '环境', desc: '浏览器环境 · 开关 · 代理出口 tab', path: '/envs', group: '基础' },
  { name: '代理分配', desc: 'SK5 清单 · 粘一批 · 分到环境', path: '/sk5', group: '基础' },
  { name: '平台', desc: 'TikTok Instagram 平台设置', path: '/platforms', group: '基础' },
  { name: '配置', desc: 'API Key · 模型 · 代理 · Telegram', path: '/config', group: '基础' },
  { name: 'AI 助手', desc: '对话 · 让它帮你跑任务', path: '/assistant', group: '基础' },
];

const shown = computed(() => {
  const k = q.value.trim().toLowerCase();
  if (!k) return ITEMS;
  return ITEMS.filter(
    (it) =>
      it.name.toLowerCase().includes(k) ||
      it.desc.toLowerCase().includes(k) ||
      it.group.toLowerCase().includes(k) ||
      it.path.toLowerCase().includes(k),
  );
});

watch(shown, () => {
  cur.value = 0;
});

function move(d) {
  const n = shown.value.length;
  if (!n) return;
  cur.value = (cur.value + d + n) % n;
}

function go(it) {
  router.push(it.path);
  close();
}

function pick() {
  const it = shown.value[cur.value];
  if (it) go(it);
}

function close() {
  open.value = false;
  q.value = '';
}

function toggle() {
  if (open.value) {
    close();
    return;
  }
  open.value = true;
  nextTick(() => inp.value?.focus());
}

// Ctrl+K 由 App.vue 统一监听（那里用捕获阶段，输入框里也能唤出），这里只暴露开关
defineExpose({ toggle });
</script>

<style scoped>
.cp-mask {
  position: fixed;
  inset: 0;
  z-index: 3000;
  background: rgba(8, 11, 16, 0.55);
  backdrop-filter: blur(3px);
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding-top: 12vh;
}
.cp-box {
  width: min(560px, 92vw);
  background: var(--bg1);
  border: 1px solid var(--stroke-2);
  border-radius: 14px;
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.55);
  overflow: hidden;
  display: flex;
  flex-direction: column;
}
.cp-input-row {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 12px 14px;
  border-bottom: 1px solid var(--stroke);
}
.cp-input-row svg {
  width: 17px;
  height: 17px;
  color: var(--text-3);
  flex: 0 0 17px;
}
.cp-input-row input {
  flex: 1;
  min-width: 0;
  background: none;
  border: none;
  outline: none;
  color: var(--text);
  font-size: 14px;
  font-family: inherit;
}
.cp-input-row input::placeholder {
  color: var(--text-3);
}
.cp-list {
  max-height: 46vh;
  overflow-y: auto;
  padding: 6px;
}
.cp-item {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 10px;
  border: none;
  background: none;
  border-radius: 9px;
  color: var(--text-2);
  font-size: 13px;
  font-family: inherit;
  text-align: left;
  cursor: pointer;
}
.cp-item.on {
  background: rgba(255, 46, 91, 0.14);
  color: #fff;
  box-shadow: inset 0 0 0 1px rgba(255, 46, 91, 0.3);
}
.cp-name {
  font-weight: 600;
  flex: 0 0 auto;
}
.cp-desc {
  flex: 1;
  min-width: 0;
  color: var(--text-3);
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.cp-item.on .cp-desc {
  color: var(--text-2);
}
.cp-group {
  flex: 0 0 auto;
  font-size: 11px;
  color: var(--text-3);
  border: 1px solid var(--stroke-2);
  border-radius: 5px;
  padding: 1px 5px;
}
.cp-empty {
  padding: 22px 10px;
  text-align: center;
  color: var(--text-3);
  font-size: 13px;
}
.cp-foot {
  display: flex;
  gap: 14px;
  padding: 8px 14px;
  border-top: 1px solid var(--stroke);
  color: var(--text-3);
  font-size: 11.5px;
}
.cp-foot kbd {
  display: inline-block;
  border: 1px solid var(--stroke-2);
  border-radius: 4px;
  padding: 0 4px;
  margin-right: 3px;
  font-family: inherit;
  font-size: 10.5px;
  color: var(--text-2);
}
</style>
