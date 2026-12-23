<template>
  <div class="lib-page">
    <div class="x-head">
      <h1>账号库</h1>
      <span class="x-sub">
        需手机验证 {{ pending.length }} 个 · 可用 {{ usable.length }} 个
      </span>
      <span class="x-spacer"></span>
      <button class="x-btn" @click="load">刷新</button>
    </div>

    <!-- 需手机验证（暂无法登录） -->
    <div class="x-card">
      <div class="x-card-head">
        <h2>需手机验证（暂无法登录）</h2>
        <span class="x-spacer"></span>
        <span class="x-hint">{{ pending.length }}</span>
      </div>
      <div v-if="pending.length" class="tbl-wrap">
        <table class="lib-table">
          <thead>
            <tr>
              <th>环境</th><th>账号</th><th>密码</th><th>2FA 密钥</th><th>卡点</th><th>记录时间</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="p in pending" :key="p.env + p.user">
              <td>{{ p.env }}</td>
              <td>{{ p.user }}</td>
              <td class="mono">{{ p.pass }}</td>
              <td class="mono">{{ p.secret }}</td>
              <td><span class="x-tag warn">{{ p.note }}</span></td>
              <td class="dim">{{ p.at }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-else class="x-empty">
        <svg viewBox="0 0 24 24"><path d="M4 7h16v12H4z" /><path d="M8 11h8M8 15h5" /></svg>
        <span class="x-empty-title">暂无记录</span>
        <span class="x-empty-hint">需要手机验证的号会出现在这里</span>
      </div>
    </div>

    <!-- 可用账号 -->
    <div class="x-card">
      <div class="x-card-head">
        <h2>可用账号</h2>
        <span class="x-spacer"></span>
        <span class="x-hint">{{ usable.length }}</span>
      </div>
      <div v-if="usable.length" class="tbl-wrap">
        <table class="lib-table">
          <thead>
            <tr><th>环境</th><th>账号</th><th>平台</th><th>登录态</th><th>出口</th></tr>
          </thead>
          <tbody>
            <tr v-for="a in usable" :key="a.env">
              <td>{{ a.env }}</td>
              <td>{{ a.username }}</td>
              <td>{{ platformOf(a) }}</td>
              <td><span class="x-tag ok">已登录</span></td>
              <td class="mono dim">{{ a.proxy }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-else class="x-empty">
        <svg viewBox="0 0 24 24"><path d="M4 7h16v12H4z" /><path d="M8 11h8M8 15h5" /></svg>
        <span class="x-empty-title">暂无记录</span>
        <span class="x-empty-hint">需要手机验证的号会出现在这里</span>
      </div>
    </div>

    <!-- 未登录的（如果有） -->
    <div v-if="needLogin.length" class="x-card">
      <div class="x-card-head">
        <h2>未登录</h2>
        <span class="x-spacer"></span>
        <span class="x-hint">{{ needLogin.length }}</span>
      </div>
      <div class="tbl-wrap">
        <table class="lib-table">
          <thead><tr><th>环境</th><th>账号</th><th>平台</th></tr></thead>
          <tbody>
            <tr v-for="a in needLogin" :key="a.env">
              <td>{{ a.env }}</td><td>{{ a.username }}</td><td>{{ platformOf(a) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, onUnmounted } from 'vue';

const pending = ref([]);
const accounts = ref([]);

/**
 * 需手机验证的号在 cookie 里可能还留着 sessionid（IG 给的是"半登录"会话），
 * 光看 cookie 会把它算进「可用账号」——所以这里按环境名把它们从可用/未登录里剔掉，
 * 只在上半区出现，避免同一个号在两块重复、老板以为能直接用。
 */
const pendingEnvs = computed(() => new Set(
  pending.value.map((p) => String(p.env || '').toUpperCase()).filter(Boolean),
));

const usable = computed(() => accounts.value.filter(
  (a) => a.loggedIn === true && !pendingEnvs.value.has(String(a.env || '').toUpperCase()),
));
const needLogin = computed(() => accounts.value.filter(
  (a) => a.loggedIn === false && !pendingEnvs.value.has(String(a.env || '').toUpperCase()),
));

/**
 * 平台列：后端 listAccounts 现在不带 platform，全写成 Instagram 会把 TK/YT 环境标错
 * （2026-12-02 实测页面里 TK01~TK11 全显示 Instagram）→ 按账号字段 + 环境名前缀兜底。
 */
const PLATFORM_LABEL = {
  instagram: 'Instagram', tiktok: 'TikTok', youtube: 'YouTube',
  facebook: 'Facebook', x: 'X', xiaohongshu: '小红书',
};
function platformOf(a) {
  const p = String(a.platform || '').toLowerCase();
  if (p) return PLATFORM_LABEL[p] || p;
  const env = String(a.env || '').toUpperCase();
  if (env.startsWith('INS')) return 'Instagram';
  if (env.startsWith('TK')) return 'TikTok';
  if (env.startsWith('YT')) return 'YouTube';
  return '—';
}

async function load() {
  try {
    const [lib, acc] = await Promise.all([
      window.xnowpost?.readAccountLibrary?.() || { items: [] },
      window.xnowpost?.listAccounts?.() || { list: [] },
    ]);
    pending.value = lib.items || [];
    accounts.value = acc.list || [];
  } catch (_) {
    pending.value = [];
    accounts.value = [];
  }
}

/**
 * 资料被改过 / 抓过就重读（2026-12-20 第二轮）。
 * 原来只有 onMounted 读一次，从账号页改完资料切到账号库看到的还是旧数据。
 */
let offProfiles = null;
onMounted(() => {
  load();
  offProfiles = window.xnowpost?.onProfilesUpdated?.(() => load()) || null;
});
onUnmounted(() => {
  if (offProfiles) offProfiles();
  offProfiles = null;
});
</script>

<style scoped>
/* 账号库：表格与卡片统一由 .x-card / 全局表样式提供，这里只补列内排版 */
.lib-page { display: flex; flex-direction: column; gap: 8px; }

/* 列多、2FA 密钥 32 位不断行 —— 横向滚动交给 wrapper，别把卡片撑破 */
.tbl-wrap { overflow: auto; max-height: none; }

.lib-table { width: 100%; border-collapse: separate; border-spacing: 0; }
.lib-table td { white-space: nowrap; }
.lib-table td:first-child { color: var(--text); font-weight: 500; }

.mono { font-family: var(--font-mono); letter-spacing: 0.4px; }
.dim { color: var(--text-3); }
</style>
