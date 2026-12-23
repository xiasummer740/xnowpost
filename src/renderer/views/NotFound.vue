<template>
  <!--
    2026-12-09：路由不存在时整片白（实测 #/no-such-page → 内容区 0 子节点）。
    改路由表/删页面后，旧书签或程序里写错的路径会让人以为应用挂了。
  -->
  <div class="page">
    <div class="x-card nf-card">
      <div class="x-empty nf-empty">
        <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" /><path d="M12 8v5M12 16h.01" /></svg>
        <span class="x-empty-title">页面不存在</span>
        <span class="x-empty-hint nf-path">{{ route.fullPath }}</span>
        <button class="x-btn primary" @click="backHome">返回首页</button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { useRoute, useRouter } from 'vue-router'

const route = useRoute()
const router = useRouter()

function backHome() {
  router.replace('/')
}
</script>

<style scoped>
/* 404：居中空状态 */
.page {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 60vh;
  padding: 24px;
}
.nf-card { width: 100%; max-width: 520px; }
.nf-card .x-empty { padding: 56px 24px; }
.nf-path {
  font-family: var(--font-mono);
  font-size: var(--fs-subhead);
  color: var(--text-3);
  word-break: break-all;
  max-width: 100%;
}
.nf-empty > .x-btn { margin-top: 10px; }
</style>
