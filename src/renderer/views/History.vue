<template>
  <div class="history-page">
    <div class="x-head">
      <h1>历史产出</h1>
      <span class="x-sub">
        <template v-if="history.length">{{ history.length }} 天 · {{ totalCount }} 条内容</template>
      </span>
      <span class="x-spacer"></span>
      <button class="x-btn" @click="openDir">
        <svg viewBox="0 0 24 24"><path d="M3 7.5A1.5 1.5 0 0 1 4.5 6h4l2 2h8.5A1.5 1.5 0 0 1 20.5 9.5v8A1.5 1.5 0 0 1 19 19H4.5A1.5 1.5 0 0 1 3 17.5z" /></svg>
        打开输出目录
      </button>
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

    <div v-else-if="history.length === 0" class="x-empty">
      <svg viewBox="0 0 24 24">
        <path d="M4 4h16v16H4z" />
        <path d="M8 9h8M8 13h5" />
      </svg>
      <span class="x-empty-title">还没有生成过内容</span>
      <span class="x-empty-hint">去首页试一次，生成结果会按天记到这里</span>
    </div>

    <template v-else>
      <!--
        日期分组（2026-12-13 改表格）：原先一天一叠卡片，20 条内容就是一屏半，
        缩略图/标题/状态各占一行。改成一张表：日期做卡片头，列固定，
        表头背景、行高、hover、选中态全部交给 theme.css 的 .x-card 全局规则。
      -->
      <section v-for="day in history" :key="day.date" class="day-section x-card">
        <header class="x-card-head">
          <h2>{{ day.date }}</h2>
          <span class="x-spacer"></span>
          <span class="x-hint">{{ (day.items || []).length }} 条</span>
        </header>
        <div class="tbl-wrap">
          <table class="hist-table">
            <thead>
              <tr>
                <th style="width: 64px">内容</th>
                <th>标题</th>
                <th style="width: 168px">会话</th>
                <th style="width: 76px">类型</th>
                <th style="width: 92px">时间</th>
                <th style="width: 216px">发布状态</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="item in day.items"
                :key="item.id"
                :class="{ selected: selectedDir === item.dir }"
                @click="selectSession(item)">
                <td>
                  <div class="item-thumb">
                    <img v-if="item.thumbnail" :src="item.thumbnail" class="thumb-img" />
                    <span v-else class="thumb-placeholder">{{ item.type === 'video' ? '视' : '图' }}</span>
                  </div>
                </td>
                <td class="cell-title" :title="item.title_zh">{{ item.title_zh }}</td>
                <td class="cell-session">{{ item.session }}</td>
                <td class="cell-type">{{ item.type === 'video' ? '视频' : '图文' }}</td>
                <td class="cell-time"><span v-if="item.time">{{ item.time }}</span></td>
                <!--
                  发布状态放在最后一列（2026-10-19 加）：这一列原来是空的，
                  想确认"这条发出去没"要回首页看「今日产出」—— 现在首页只管待发布，状态归这里。
                  平台隔离（2026-11-13）：同一条内容可能被两个平台各发一次，
                  所以按平台逐个显示（TikTok 已发 / Ins 待发），而不是给一个含糊的总状态。
                -->
                <td>
                  <div class="item-state">
                    <template v-if="item.platforms && item.platforms.length">
                      <span
                        v-for="p in item.platforms"
                        :key="p"
                        class="x-tag pill"
                        :class="item.pubs[p].confirmed ? 'ok' : 'warn'"
                        :title="item.pubs[p].confirmed
                          ? `${platLabel(p)} 已发布（${item.pubs[p].env || '未知环境'}${item.pubs[p].at ? ' · ' + fmtAt(item.pubs[p].at) : ''}）`
                          : `${platLabel(p)} 点过发布按钮但没确认公开，按未确认处理，不会重发`"
                      >{{ item.pubs[p].confirmed ? '已发' : '待确认' }} {{ platLabel(p) }}</span>
                      <span v-if="item.platforms.length < 2" class="x-tag pill mute">{{ missingPlatLabel(item.platforms) }}待发</span>
                    </template>
                    <span v-else-if="item.failed" class="x-tag pill danger" title="这一轮标记了 FAILED">失败</span>
                    <span v-else class="x-tag pill mute">待发</span>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </template>

    <!-- 详情遮罩 -->
    <div v-if="detail" class="detail-overlay" @click.self="closeDetail"></div>

    <!-- 详情抽屉 -->
    <div v-if="detail" class="x-drawer detail-panel">
      <div class="detail-header">
        <h3>详情</h3>
        <button class="x-mini close" @click="closeDetail" aria-label="关闭">×</button>
      </div>

      <div v-if="detail.text" class="detail-section">
        <h4>文案</h4>
        <pre class="detail-text">{{ detail.text }}</pre>
      </div>

      <div v-if="detail.cost" class="detail-section">
        <h4>费用</h4>
        <div class="cost-grid">
          <span>DeepSeek</span><span>¥{{ detail.cost.deepseek?.toFixed(4) || '0' }}</span>
          <span>Kolors</span><span>¥{{ detail.cost.kolors?.toFixed(2) || '0' }}</span>
          <span class="cost-total-label">合计</span><span class="cost-total-val">¥{{ detail.cost.total?.toFixed(2) || '0' }}</span>
        </div>
      </div>

      <div v-if="detail.images?.length" class="detail-section">
        <h4>图片 ({{ detail.images.length }})</h4>
        <div class="image-grid">
          <div v-for="img in detail.images" :key="img.name" class="image-item">
            <img :src="img.data" :alt="img.name" class="preview-img" />
            <span class="image-name">{{ img.name }}</span>
          </div>
        </div>
      </div>

      <div v-if="detail.videoFile" class="detail-section">
        <h4>视频</h4>
        <p class="video-hint">在 output 目录中查看 video.mp4</p>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, nextTick } from 'vue';
import { allPlatforms } from '../platforms.js';

const history = ref([]);
const loading = ref(true);
const selectedDir = ref(null);
const detail = ref(null);

/* 标题栏右边的「N 天 · M 条」：只做展示，不改数据形状 */
const totalCount = computed(() => history.value.reduce((n, d) => n + (d.items?.length || 0), 0));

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
  // 旧实现是在 for 循环里对每个会话直接发 getThumbnail，几千个请求同时飞，
  // 主进程每条回几十 KB 到 10 MB 的 base64，全挤在同一条 IPC 上，
  // 把 Chromium 的 256 MB 写缓冲撑爆后整个窗口被关掉——这就是 /history 打不开的根因。
  // 现在：并发 4、总数上限 240 张（够首屏加滚动一两屏），不会再爆。
  const queue = [];
  for (const day of history.value) {
    for (const item of day.items || []) {
      if (item.dir) queue.push(item);
    }
  }
  const LIMIT = 240;
  const CONCURRENCY = 4;
  let cursor = 0;
  const worker = async () => {
    while (cursor < queue.length && cursor < LIMIT) {
      const item = queue[cursor++];
      try {
        const url = await window.xnowpost.getThumbnail(item.dir);
        if (url) item.thumbnail = url;
      } catch (_) { /* 单张失败忽略 */ }
    }
  };
  for (let n = 0; n < CONCURRENCY; n++) worker();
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
/* 2026-12-13 重构：列表改表格（.x-card + table），表头背景 / 行高 / hover / 选中态
   全部由 theme.css 的 .x-card 全局规则提供；这里只补列内排版。
   硬编码颜色 0 处（原 3 处 rgba：遮罩 + light-dark 双层阴影，全部换成变量）。 */
.history-page { display: flex; flex-direction: column; gap: 12px; }

/* ── 表格 ────────────────────────────────────────────────── */
.tbl-wrap { overflow-x: auto; }
.hist-table { min-width: 760px; table-layout: fixed; }
.hist-table tbody tr { cursor: pointer; }

.item-thumb {
  width: 40px; height: 40px;
  border-radius: var(--r-sm);
  overflow: hidden;
  background: var(--surface-3);
  display: flex; align-items: center; justify-content: center;
}
.thumb-img { width: 100%; height: 100%; object-fit: cover; display: block; }
.thumb-placeholder {
  font-size: var(--fs-subhead);
  font-weight: 500;
  color: var(--text-3);
  letter-spacing: 0;
}

.hist-table .cell-title {
  color: var(--text);
  font-weight: 500;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.hist-table .cell-session {
  font-family: var(--font-mono);
  font-size: var(--fs-subhead);
  color: var(--text-3);
  letter-spacing: 0.2px;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.hist-table .cell-type { color: var(--text-2); white-space: nowrap; }
.hist-table .cell-time {
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

/* 发布状态：一行内多个平台徽章，窄列自动换行 */
.item-state { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; }

/* ── 详情抽屉（遮罩与面板都走 token，不用 rgba 硬编码） ────── */
.detail-overlay {
  position: fixed; inset: 0;
  background: color-mix(in srgb, var(--background) 68%, transparent);
  z-index: 199;
  animation: fadeIn var(--dur-2) var(--ease);
}
@keyframes fadeIn { from { opacity: 0; } to { opacity: 1; } }

.detail-panel {
  width: 420px;
  padding: 14px 18px 24px;
  overflow-y: auto;
  animation: slideIn var(--dur-2) var(--ease);
}
@keyframes slideIn { from { transform: translateX(100%); } to { transform: translateX(0); } }

.detail-header {
  display: flex; justify-content: space-between; align-items: center;
  padding-bottom: 10px; margin-bottom: 12px;
  border-bottom: 1px solid var(--border);
}
.detail-header h3 { font-size: var(--fs-title3); line-height: var(--lh-title3); font-weight: 600; color: var(--text); }
.detail-header .close {
  min-width: 24px; padding: 0; font-size: 15px; line-height: 1;
  color: var(--text-3);
}
.detail-header .close:hover { color: var(--text); }

.detail-section { margin-bottom: 18px; }
h4 {
  font-size: var(--fs-subhead); line-height: var(--lh-subhead);
  font-weight: 600; color: var(--text-3);
  letter-spacing: var(--tr-subhead);
  margin: 0 0 6px;
}
.detail-text {
  font-size: var(--fs-body); line-height: 1.6; color: var(--text);
  background: var(--surface-2); border: 1px solid var(--border);
  border-radius: var(--r-md); padding: 10px 12px;
  white-space: pre-wrap; max-height: 280px; overflow-y: auto;
  font-family: var(--font-ui);
}
.cost-grid {
  display: grid; grid-template-columns: 1fr auto; gap: 5px 16px;
  font-size: var(--fs-body);
  background: var(--surface-2); border: 1px solid var(--border);
  border-radius: var(--r-md); padding: 10px 12px;
  font-variant-numeric: tabular-nums;
  color: var(--text-2);
}
.cost-total-label, .cost-total-val { font-weight: 600; color: var(--text); }
.cost-total-label { border-top: 1px solid var(--border); padding-top: 5px; }
.cost-total-val { border-top: 1px solid var(--border); padding-top: 5px; text-align: right; }

.image-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
.image-item { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.preview-img { width: 100%; border-radius: var(--r-sm); border: 1px solid var(--border); }
.image-name {
  font-size: var(--fs-footnote); color: var(--text-3);
  text-align: center; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.video-hint {
  font-size: var(--fs-callout); color: var(--text-2);
  padding: 8px 10px; background: var(--surface-2); border: 1px solid var(--border);
  border-radius: var(--r-md);
}

@media (max-width: 820px) {
  .detail-panel { width: 100vw; }
}

/* skeleton 样式仍来自全局 style.css */
</style>
