<!--
  账号详情抽屉（2026-12-13 新增，依据《XNOWPost-完整前端优化指令》三.4）
  从右侧滑出，只做展示 + 三个动作出口，不改任何业务逻辑：
  - 头部：头像 + 名称 + 平台徽章 + 状态
  - 分区：基本信息 / 代理与环境 / 发布记录 / 操作日志
  - 底部固定操作栏：启动浏览器、健康体检、更多
  数据全部由父组件传入（row = Accounts.vue 表格里的那一行），本组件不自己取 IPC。
-->
<template>
  <Teleport to="body">
    <Transition name="dw">
      <div v-if="row" class="dw-wrap">
        <div class="dw-mask" @click="$emit('close')"></div>
        <aside class="x-drawer" role="dialog" aria-modal="true">
          <!-- 头部 -->
          <header class="dw-head">
            <div class="dw-avatar">
              <img v-if="row.avatar" :src="row.avatar" :alt="row.username || row.env" />
              <span v-else>{{ initial }}</span>
            </div>
            <div class="dw-id">
              <div class="dw-name">{{ row.nickname || row.username || '未登录' }}</div>
              <div class="dw-handle">{{ row.username ? '@' + row.username : row.env }}</div>
            </div>
            <span class="x-tag pill brand">{{ platformLabel || '未知平台' }}</span>
            <span class="x-tag" :class="stateTag.cls">{{ stateTag.text }}</span>
            <button class="dw-x" type="button" title="关闭" @click="$emit('close')">
              <svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18" /></svg>
            </button>
          </header>

          <!-- 内容 -->
          <div class="dw-body">
            <section class="dw-sec">
              <h4>基本信息</h4>
              <dl class="dw-kv">
                <dt>环境</dt><dd>{{ row.env }}</dd>
                <dt>句柄</dt><dd>{{ row.username || '—' }}</dd>
                <dt>邮箱</dt><dd>{{ row.email || '—' }}</dd>
                <dt>地区</dt><dd>{{ row.region ? row.region.toUpperCase() : '—' }}</dd>
                <dt>粉丝 / 关注 / 赞</dt>
                <dd>{{ fmt(row.followers) }} / {{ fmt(row.following) }} / {{ fmt(row.likes) }}</dd>
                <dt>简介</dt><dd class="dw-bio">{{ row.bio || '—' }}</dd>
              </dl>
            </section>

            <section class="dw-sec">
              <h4>代理与环境</h4>
              <dl class="dw-kv">
                <dt>出口 IP</dt><dd class="mono">{{ row.exitIp || '未检测' }}</dd>
                <dt>代理</dt><dd class="mono">{{ row.proxy || '—' }}</dd>
                <dt>SK5</dt><dd class="mono">{{ row.sk5 || '—' }}</dd>
                <dt>环境目录</dt><dd class="mono dw-ellipsis">{{ row.dir || row.path || '—' }}</dd>
                <dt>头像指纹</dt><dd class="mono">{{ row.avatarSha || '—' }}</dd>
              </dl>
            </section>

            <section class="dw-sec">
              <h4>发布记录</h4>
              <dl class="dw-kv">
                <dt>最后发布</dt><dd>{{ lastPublish || '—' }}</dd>
                <dt>上次在线</dt><dd>{{ row.lastActive || '—' }}</dd>
                <dt>资料更新</dt><dd>{{ row.profileAt || '—' }}</dd>
              </dl>
            </section>

            <section class="dw-sec">
              <h4>操作日志</h4>
              <div v-if="row.loginFail && row.loginFail.n" class="x-tip warn">
                <svg viewBox="0 0 24 24"><path d="M12 8v5M12 16h.01" /><circle cx="12" cy="12" r="9" /></svg>
                <div>连续登录失败 {{ row.loginFail.n }} 次<span v-if="row.loginFail.last">，最后一次：{{ row.loginFail.last }}</span></div>
              </div>
              <div v-else class="dw-empty">暂无异常记录</div>
              <div v-if="row.accountStateReason" class="dw-reason">{{ row.accountStateReason }}</div>
            </section>
          </div>

          <!-- 底部固定操作栏 -->
          <footer class="dw-foot">
            <button class="x-btn primary" type="button" @click="$emit('start', row)">启动浏览器</button>
            <button class="x-btn" type="button" @click="$emit('health', row)">健康体检</button>
            <button class="x-btn ghost" type="button" @click="$emit('more', row)">更多</button>
          </footer>
        </aside>
      </div>
    </Transition>
  </Teleport>
</template>

<script setup>
import { computed } from 'vue';

const props = defineProps({
  row: { type: Object, default: null },
  platformLabel: { type: String, default: '' },
  lastPublish: { type: String, default: '' },
});
defineEmits(['close', 'start', 'health', 'more']);

const initial = computed(() => {
  const n = props.row?.nickname || props.row?.username || props.row?.env || '?';
  return String(n).trim().charAt(0).toUpperCase();
});

/** 状态徽章：优先看账号状态，再看登录态与运行态 */
const stateTag = computed(() => {
  const r = props.row;
  if (!r) return { cls: 'mute', text: '—' };
  if (r.accountState === 'banned' || r.accountState === 'disabled') return { cls: 'danger', text: '已封禁' };
  if (r.running) return { cls: 'brand', text: '运行中' };
  if (r.loggedIn) return { cls: 'ok', text: '已登录' };
  return { cls: 'warn', text: '未登录' };
});

/** 数字缩写：12.3k / 45.6m */
function fmt(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v === 0) return '0';
  if (v >= 1e6) return (v / 1e6).toFixed(1).replace(/\.0$/, '') + 'm';
  if (v >= 1e4) return (v / 1e3).toFixed(1).replace(/\.0$/, '') + 'k';
  return String(v);
}
</script>

<style scoped>
.dw-wrap { position: fixed; inset: 0; z-index: 200; }
.dw-mask {
  position: absolute;
  inset: 0;
  background: rgba(0, 0, 0, 0.5);
}

/* 进出场：遮罩淡入淡出，面板从右侧滑入（两层动画分开，避免遮罩跟着横移） */
.dw-enter-active,
.dw-leave-active { transition: opacity var(--dur-2) var(--ease); }
.dw-enter-from,
.dw-leave-to { opacity: 0; }
.dw-enter-active .x-drawer,
.dw-leave-active .x-drawer { transition: transform var(--dur-3) var(--ease); }
.dw-enter-from .x-drawer,
.dw-leave-to .x-drawer { transform: translateX(100%); }

.dw-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 16px 18px;
  border-bottom: 1px solid var(--border);
  flex: 0 0 auto;
  flex-wrap: wrap;
}
.dw-avatar {
  width: 40px;
  height: 40px;
  border-radius: var(--r-pill);
  background: var(--surface-3);
  color: var(--text-2);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: var(--fs-title3);
  font-weight: 600;
  flex: 0 0 40px;
  overflow: hidden;
}
.dw-avatar img { width: 100%; height: 100%; object-fit: cover; }
.dw-id { min-width: 0; flex: 1 1 auto; }
.dw-name {
  font-size: var(--fs-title3);
  font-weight: 600;
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.dw-handle { font-size: var(--fs-subhead); color: var(--text-3); }
.dw-x {
  margin-left: auto;
  background: none;
  border: none;
  color: var(--text-3);
  cursor: pointer;
  padding: 6px;
  border-radius: var(--r-sm);
  display: flex;
}
.dw-x svg { width: 16px; height: 16px; stroke: currentColor; fill: none; stroke-width: 1.9; }
.dw-x:hover { background: var(--surface-3); color: var(--text); }

.dw-body {
  flex: 1 1 auto;
  overflow-y: auto;
  padding: 4px 18px 16px;
  min-height: 0;
}
.dw-sec { padding: 14px 0; border-bottom: 1px solid var(--border); }
.dw-sec:last-child { border-bottom: none; }
.dw-sec h4 {
  margin: 0 0 10px;
  font-size: var(--fs-subhead);
  font-weight: 600;
  color: var(--text-3);
  letter-spacing: 0.04em;
}
.dw-kv {
  display: grid;
  grid-template-columns: 104px minmax(0, 1fr);
  gap: 8px 12px;
  margin: 0;
  font-size: var(--fs-callout);
}
.dw-kv dt { color: var(--text-3); }
.dw-kv dd { color: var(--text); margin: 0; min-width: 0; word-break: break-all; }
.dw-kv dd.mono { font-family: var(--font-mono); font-size: var(--fs-subhead); color: var(--text-2); }
.dw-bio { line-height: 1.6; color: var(--text-2) !important; }
.dw-ellipsis { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dw-empty { font-size: var(--fs-callout); color: var(--text-3); }
.dw-reason { margin-top: 8px; font-size: var(--fs-callout); color: var(--text-2); line-height: 1.6; }

.dw-foot {
  display: flex;
  gap: 8px;
  padding: 14px 18px;
  border-top: 1px solid var(--border);
  flex: 0 0 auto;
  background: var(--surface);
}
</style>
