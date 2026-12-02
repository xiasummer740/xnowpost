<template>
  <div class="lib-page">
    <!-- 标题栏 -->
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
      </div>
      <table v-if="pending.length" class="lib-table">
        <thead>
          <tr>
            <th>环境</th><th>账号</th><th>密码</th><th>2FA 密钥</th><th>卡点</th><th>记录时间</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="p in pending" :key="p.env + p.user">
            <td>{{ p.env }}</td>
            <td>{{ p.user }}</td>
            <td>{{ p.pass }}</td>
            <td class="mono">{{ p.secret }}</td>
            <td class="warn">{{ p.note }}</td>
            <td>{{ p.at }}</td>
          </tr>
        </tbody>
      </table>
      <div v-else class="lib-empty">暂无</div>
    </div>

    <!-- 可用账号 -->
    <div class="x-card">
      <div class="x-card-head">
        <h2>可用账号</h2>
      </div>
      <table v-if="usable.length" class="lib-table">
        <thead>
          <tr><th>环境</th><th>账号</th><th>平台</th><th>登录态</th><th>出口</th></tr>
        </thead>
        <tbody>
          <tr v-for="a in usable" :key="a.env">
            <td>{{ a.env }}</td>
            <td>{{ a.username }}</td>
            <td>{{ platformOf(a) }}</td>
            <td><span class="ok">已登录</span></td>
            <td class="mono">{{ a.proxy }}</td>
          </tr>
        </tbody>
      </table>
      <div v-else class="lib-empty">暂无</div>
    </div>

    <!-- 未登录的（如果有） -->
    <div v-if="needLogin.length" class="x-card">
      <div class="x-card-head">
        <h2>未登录</h2>
      </div>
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
</template>

<script setup>
import { ref, computed, onMounted } from 'vue';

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

onMounted(load);
</script>

<style scoped>
.lib-page { display: flex; flex-direction: column; gap: 16px; }
.lib-table { width: 100%; border-collapse: collapse; font-size: 13px; }
.lib-table th, .lib-table td {
  text-align: left; padding: 8px 10px; border-bottom: 1px solid rgba(255,255,255,0.06);
}
.lib-table th { color: var(--text-dim); font-weight: 500; font-size: 12px; }
.mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
.ok { color: #4ade80; }
.warn { color: #fbbf24; }
.lib-empty { padding: 18px; color: var(--text-dim); font-size: 13px; }
</style>
