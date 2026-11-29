<template>
  <div class="history-page">
    <div class="header">
      <h2>📋 历史产出</h2>
      <button class="btn btn-secondary" @click="openDir">📂 打开输出目录</button>
    </div>

    <!-- 骨架屏 -->
    <div v-if="loading" class="skeleton-list">
      <div v-for="n in 4" :key="n" class="skeleton-section">
        <div class="skeleton-date"></div>
        <div class="skeleton-card">
          <div class="skeleton-thumb"></div>
          <div class="skeleton-lines">
            <div class="skeleton-line w-60"></div>
            <div class="skeleton-line w-30"></div>
          </div>
        </div>
        <div class="skeleton-card">
          <div class="skeleton-thumb"></div>
          <div class="skeleton-lines">
            <div class="skeleton-line w-50"></div>
            <div class="skeleton-line w-25"></div>
          </div>
        </div>
      </div>
    </div>

    <div v-else-if="history.length === 0" class="empty-box">
      <span class="empty-icon">📭</span>
      <span>还没有生成过内容，去首页试试</span>
    </div>

    <template v-else>
      <div v-for="day in history" :key="day.date" class="day-section">
        <h3>{{ day.date }}</h3>
        <div
          v-for="item in day.items"
          :key="item.id"
          class="item-card"
          :class="{ selected: selectedDir === item.dir }"
          @click="selectSession(item)">
          <div class="item-thumb">
            <img v-if="item.thumbnail" :src="item.thumbnail" class="thumb-img" />
            <span v-else class="thumb-placeholder">{{ item.type === 'video' ? '🎬' : '🟢' }}</span>
          </div>
          <div class="item-body">
            <div class="item-title">{{ item.title_zh }}</div>
            <div class="item-meta">
              <span class="meta-session">{{ item.session }}</span>
              <span v-if="item.time">· {{ item.time }}</span>
              <span>· {{ item.type === 'video' ? '视频' : '图文' }}</span>
            </div>
          </div>
          <!--
            发布状态放在卡片右侧（2026-10-19 加）：这一列原来是空的，
            想确认"这条发出去没"要回首页看「今日产出」—— 现在首页只管待发布，状态归这里。
            平台隔离（2026-11-13）：同一条内容可能被两个平台各发一次，
            所以按平台逐个显示（TikTok ✅ / Ins 待发），而不是给一个含糊的总状态。
          -->
          <div class="item-state">
            <template v-if="item.platforms && item.platforms.length">
              <span
                v-for="p in item.platforms"
                :key="p"
                class="st"
                :class="item.pubs[p].confirmed ? 'ok' : 'warn'"
                :title="item.pubs[p].confirmed
                  ? `${platLabel(p)} 已发布（${item.pubs[p].env || '未知环境'}${item.pubs[p].at ? ' · ' + fmtAt(item.pubs[p].at) : ''}）`
                  : `${platLabel(p)} 点过发布按钮但没确认公开，按未确认处理，不会重发`"
              >{{ item.pubs[p].confirmed ? '✅' : '⚠️' }} {{ platLabel(p) }}</span>
              <span v-if="item.platforms.length < 2" class="st mute">· {{ missingPlatLabel(item.platforms) }}待发</span>
            </template>
            <span v-else-if="item.failed" class="st bad" title="这一轮标记了 FAILED">❌ 失败</span>
            <span v-else class="st mute">待发</span>
          </div>
        </div>
      </div>
    </template>

    <!-- 详情遮罩 -->
    <div v-if="detail" class="detail-overlay" @click.self="closeDetail"></div>

    <!-- 详情面板 -->
    <div v-if="detail" class="detail-panel">
      <div class="detail-header">
        <h3>📄 详情</h3>
        <button class="btn btn-small" @click="closeDetail">✕</button>
      </div>

      <div v-if="detail.text" class="detail-section">
        <h4>📝 文案</h4>
        <pre class="detail-text">{{ detail.text }}</pre>
      </div>

      <div v-if="detail.cost" class="detail-section cost-section">
        <h4>💰 费用</h4>
        <div class="cost-grid">
          <span>DeepSeek</span><span>¥{{ detail.cost.deepseek?.toFixed(4) || '0' }}</span>
          <span>Kolors</span><span>¥{{ detail.cost.kolors?.toFixed(2) || '0' }}</span>
          <span class="cost-total-label">合计</span><span class="cost-total-val">¥{{ detail.cost.total?.toFixed(2) || '0' }}</span>
        </div>
      </div>

      <div v-if="detail.images?.length" class="detail-section">
        <h4>🖼️ 图片 ({{ detail.images.length }})</h4>
        <div class="image-grid">
          <div v-for="img in detail.images" :key="img.name" class="image-item">
            <img :src="img.data" :alt="img.name" class="preview-img" />
            <span class="image-name">{{ img.name }}</span>
          </div>
        </div>
      </div>

      <div v-if="detail.videoFile" class="detail-section">
        <h4>🎬 视频</h4>
        <p class="video-hint">在 output 目录中查看 video.mp4</p>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, onMounted, nextTick } from 'vue';
import { allPlatforms } from '../platforms.js';

const history = ref([]);
const loading = ref(true);
const selectedDir = ref(null);
const detail = ref(null);

/* 平台标签 / 格式化（2026-11-13：历史页要能分开看"这条发到哪个平台了"） */
const PLAT_LABELS = { tiktok: 'TikTok', instagram: 'Ins', xiaohongshu: '小红书', youtube: 'YouTube', facebook: 'FB', x: 'X' };
function platLabel(p) { return PLAT_LABELS[String(p || '').toLowerCase()] || p; }
/**
 * "这条内容还没发到哪个平台" —— 只有**接了发布器**的平台才算数。
 * 2026-11-15：以前写死 `['tiktok','instagram']`，加 YouTube 后一条只发了 TikTok 的内容
 * 会被提示"还可以发到 Ins"，而真正缺的 YouTube 一个字都不提。
 */
const PUBLISHABLE = allPlatforms().filter((p) => p.caps && p.caps.publish).map((p) => p.key);
function missingPlatLabel(already) {
  const miss = PUBLISHABLE.filter((p) => !already.includes(p));
  return miss.length ? platLabel(miss[0]) : '';
}
function fmtAt(iso) {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  } catch { return ''; }
}

async function load() {
  loading.value = true;
  try {
    history.value = await window.xnowpost.getHistory();
    if (!Array.isArray(history.value)) history.value = [];
    // 异步加载缩略图
    nextTick(() => loadThumbnails());
  } catch (e) {
    // 失败必须复位 loading，否则骨架屏会永远转下去（P2-3 同型）
    console.error('加载历史产出失败:', e);
    history.value = [];
  } finally {
    loading.value = false;
  }
}

function loadThumbnails() {
  for (const day of history.value) {
    for (const item of day.items || []) {
      if (item.dir) {
        window.xnowpost.getThumbnail(item.dir).then(url => {
          if (url) item.thumbnail = url;
        }).catch(() => {});
      }
    }
  }
}

async function selectSession(item) {
  if (selectedDir.value === item.dir) { closeDetail(); return; }
  selectedDir.value = item.dir;
  try {
    detail.value = await window.xnowpost.readSession(item.dir);
  } catch (e) {
    console.error('读取会话详情失败:', e);
    detail.value = null;
  }
}

function closeDetail() {
  selectedDir.value = null;
  detail.value = null;
}

async function openDir() {
  await window.xnowpost.openOutputDir();
}

onMounted(load);
</script>

<style scoped>
.header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 24px; }
h2 { font-size: 24px; }
h3 { font-size: 14px; color: #f59e0b; margin: 20px 0 10px; padding-bottom: 8px; border-bottom: 1px solid #334155; }
h4 { font-size: 13px; color: #94a3b8; margin: 0 0 8px; }
.btn-secondary { padding: 8px 16px; background: #334155; color: #e2e8f0; border: none; border-radius: 6px; cursor: pointer; font-size: 13px; }
.btn-secondary:hover { background: #475569; }
.btn-small { padding: 4px 12px; background: #334155; color: #e2e8f0; border: none; border-radius: 4px; cursor: pointer; font-size: 12px; }
.btn-small:hover { background: #475569; }

/* empty-box in global style.css */

/* 卡片 + 缩略图 */
.item-card {
  display: flex; align-items: center; gap: 14px; padding: 12px;
  background: var(--bg1); border: 1px solid var(--stroke); border-radius: var(--r-md);
  margin-bottom: 6px; cursor: pointer; transition: background 0.15s, border-color 0.15s;
}
.item-card:hover { background: var(--bg2); border-color: var(--stroke-2); }
.item-card.selected { background: var(--bg2); border-color: var(--brand); }

.item-thumb {
  width: 56px; height: 56px; border-radius: 8px; overflow: hidden;
  background: #0f172a; flex-shrink: 0; display: flex; align-items: center; justify-content: center;
}
.thumb-img { width: 100%; height: 100%; object-fit: cover; }
.thumb-placeholder { font-size: 22px; opacity: 0.5; }
.item-body { flex: 1; min-width: 0; display: flex; flex-direction: column; justify-content: center; }
.item-title { font-size: 14px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.item-meta {
  font-size: 12px; color: var(--text-3); margin-top: 4px;
  display: flex; gap: 5px; align-items: center;
}
.meta-session { font-family: var(--font-mono); }
/* 发布状态徽标（右侧） */
.item-state { flex: 0 0 auto; }
.st {
  font-size: 11.5px; font-weight: 600; padding: 3px 9px;
  border-radius: 999px; white-space: nowrap;
  background: var(--bg2); border: 1px solid var(--stroke);
}
.st.ok { color: var(--ok); border-color: transparent; }
.st.warn { color: var(--warn); border-color: transparent; }
.st.bad { color: var(--danger); border-color: transparent; }
.st.mute { color: var(--text-3); }

/* skeleton in global style.css */

/* 详情遮罩 */
.detail-overlay {
  position: fixed; inset: 0; background: rgba(0,0,0,0.4);
  z-index: 9; animation: fadeIn 0.2s ease;
}
@keyframes fadeIn { from { opacity: 0; } to { opacity: 1; } }

/* 详情面板 */
.detail-panel {
  position: fixed; right: 0; top: 0; width: 420px; max-width: 90vw; height: 100vh;
  background: #1e293b; border-left: 1px solid #334155;
  padding: 24px; overflow-y: auto; z-index: 10; animation: slideIn 0.2s ease;
}
@keyframes slideIn { from { transform: translateX(100%); } to { transform: translateX(0); } }

@media (max-width: 640px) {
  .detail-panel { width: 100vw; max-width: 100vw; }
}
.detail-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 16px; }
.detail-section { margin-bottom: 20px; }
.detail-text {
  font-size: 13px; line-height: 1.6; color: #cbd5e1;
  background: #0f172a; border-radius: 8px; padding: 12px;
  white-space: pre-wrap; max-height: 300px; overflow-y: auto;
}
.cost-section { background: #065f4622; border: 1px solid #05966933; border-radius: 8px; padding: 12px; }
.cost-grid { display: grid; grid-template-columns: 1fr auto; gap: 6px 16px; font-size: 13px; }
.cost-total-label { color: #f59e0b; font-weight: 600; }
.cost-total-val { color: #f59e0b; font-weight: 700; }
.image-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.image-item { display: flex; flex-direction: column; gap: 4px; }
.preview-img { width: 100%; border-radius: 6px; border: 1px solid #334155; }
.image-name { font-size: 10px; color: #64748b; text-align: center; }
.video-hint { font-size: 13px; color: #94a3b8; padding: 8px; background: #0f172a; border-radius: 6px; }
</style>
