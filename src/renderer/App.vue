<template>
  <!-- 非桌面环境遮罩 -->
  <div v-if="!isElectron && !previewMode" class="electron-required">
    <div class="er-card">
      <div class="er-icon">
        <svg viewBox="0 0 24 24" width="48" height="48" fill="none" stroke="currentColor" stroke-width="1.4">
          <rect x="2.5" y="4" width="19" height="13" rx="2" />
          <path d="M8 21h8M12 17v4" />
        </svg>
      </div>
      <h1>需要桌面版</h1>
      <p>XNOWPost 是桌面应用程序，请使用桌面版运行。</p>
      <div class="er-hint">如已在桌面版打开，请检查是否被安全软件拦截。</div>
      <button class="x-btn" @click="retryCheck">
        <svg viewBox="0 0 24 24"><path d="M20 12a8 8 0 1 1-2.3-5.6" /><path d="M20 4v4h-4" /></svg>
        重试检测
      </button>
      <!-- 2026-12-01：给「只想先看看界面长什么样」的人一条路（也用于界面自动化验收） -->
      <button class="x-btn er-preview" @click="previewMode = true">仅预览界面（看不到数据）</button>
    </div>
  </div>

  <div v-else class="app-container x-aurora">
    <aside class="sidebar" :style="{ width: sidebarW + 'px' }">
      <div class="logo">
        <span class="logo-name">XNOWPost</span>
        <span v-if="isDev" class="dev-badge">DEV</span>
        <span class="ver">v{{ version }}</span>
      </div>

      <nav>
        <!-- 三组：每天要用的 / 看结果的 / 一次性设置完的。11 项平铺时找东西靠扫，分组后一眼定位 -->
        <div class="nav-group">
          <span class="nav-group-title">工作台</span>
          <router-link to="/" class="nav-item" @click="jumpTo('/')" :class="{ active: $route.path === '/' || pendingPath === '/' }">
            <svg viewBox="0 0 24 24"><path d="M3 10.5 12 3l9 7.5" /><path d="M5 10v10h14V10" /></svg>
            首页
          </router-link>
          <router-link to="/assistant" class="nav-item" @click="jumpTo('/assistant')" :class="{ active: $route.path === '/assistant' || pendingPath === '/assistant' }">
            <svg viewBox="0 0 24 24">
              <path d="M12 3l1.9 4.6L18.5 9.5 13.9 11.4 12 16l-1.9-4.6L5.5 9.5l4.6-1.9z" />
              <path d="M18 15.5l.9 2.1 2.1.9-2.1.9-.9 2.1-.9-2.1-2.1-.9 2.1-.9z" />
            </svg>
            AI 助手
          </router-link>
          <router-link to="/accounts" class="nav-item" @click="jumpTo('/accounts')" :class="{ active: $route.path === '/accounts' || pendingPath === '/accounts' }">
            <svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="3.5" /><path d="M4.5 20c1.2-3.6 4-5.5 7.5-5.5s6.3 1.9 7.5 5.5" /></svg>
            账号
          </router-link>
          <router-link to="/accounts-library" class="nav-item" @click="jumpTo('/accounts-library')" :class="{ active: $route.path === '/accounts-library' || pendingPath === '/accounts-library' }">
            <svg viewBox="0 0 24 24"><path d="M4 4h16v16H4z" /><path d="M8 4v16M4 8h4M4 12h4M4 16h4" /></svg>
            账号库
          </router-link>
          <!-- 封禁档案：被删死号的用户名/邮箱留档，加号前先查（2026-12-06） -->
          <router-link to="/archive" class="nav-item" @click="jumpTo('/archive')" :class="{ active: $route.path === '/archive' || pendingPath === '/archive' }">
            <svg viewBox="0 0 24 24">
              <path d="M12 3l8 3v6c0 4.5-3.2 7.8-8 9-4.8-1.2-8-4.5-8-9V6z" />
              <path d="M9 12l2 2 4-4" />
            </svg>
            封禁档案
          </router-link>
          <router-link to="/schedule" class="nav-item" @click="jumpTo('/schedule')" :class="{ active: $route.path === '/schedule' || pendingPath === '/schedule' }">
            <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8" /><path d="M12 8v4l3 2" /></svg>
            任务设定
          </router-link>
          <!-- 养号设置：搜索词/每号上限/节奏一次配好，省得每个闹钟填一遍（2026-12-10 老板要求） -->
          <router-link to="/warmup-settings" class="nav-item" @click="jumpTo('/warmup-settings')" :class="{ active: $route.path === '/warmup-settings' || pendingPath === '/warmup-settings' }">
            <svg viewBox="0 0 24 24">
              <path d="M4 6h16M4 12h16M4 18h10" />
              <circle cx="8" cy="6" r="1.6" />
              <circle cx="15" cy="12" r="1.6" />
              <circle cx="12" cy="18" r="1.6" />
            </svg>
            养号设置
          </router-link>
          <!-- 评论词库：养号时说的那些话，预置一份但可改（2026-12-16 老板：「评论内容不要写死预填」） -->
          <router-link to="/warmup-comments" class="nav-item" @click="jumpTo('/warmup-comments')" :class="{ active: $route.path === '/warmup-comments' || pendingPath === '/warmup-comments' }">
            <svg viewBox="0 0 24 24">
              <path d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5H8l-5 3 1.6-4.6A8.5 8.5 0 1 1 21 11.5z" />
              <path d="M8 10h8M8 14h5" />
            </svg>
            评论词库
          </router-link>
        </div>

        <div class="nav-group">
          <span class="nav-group-title">数据</span>
          <router-link to="/report" class="nav-item" @click="jumpTo('/report')" :class="{ active: $route.path === '/report' || pendingPath === '/report' }">
            <svg viewBox="0 0 24 24"><path d="M4 19V9M10 19V5M16 19v-7M22 19H2" /></svg>
            日报
          </router-link>
          <router-link to="/history" class="nav-item" @click="jumpTo('/history')" :class="{ active: $route.path === '/history' || pendingPath === '/history' }">
            <svg viewBox="0 0 24 24"><path d="M4 4h16v16H4z" /><path d="M8 9h8M8 13h5" /></svg>
            历史
          </router-link>
          <router-link to="/logs" class="nav-item" @click="jumpTo('/logs')" :class="{ active: $route.path === '/logs' || pendingPath === '/logs' }">
            <svg viewBox="0 0 24 24"><path d="M6 3h9l3 3v15H6z" /><path d="M9 9h6M9 13h6M9 17h4" /></svg>
            日志
          </router-link>
        </div>

        <div class="nav-group">
          <span class="nav-group-title">基础</span>
          <!-- 「环境」同时管着 /sk5（页内第二个 tab），所以两条路径都算选中 -->
          <router-link
            to="/envs"
            class="nav-item"
            @click="jumpTo('/envs')"
            :class="{ active: $route.path === '/envs' || $route.path === '/sk5' || pendingPath === '/envs' }"
          >
            <svg viewBox="0 0 24 24">
              <rect x="3" y="4" width="18" height="16" rx="2" />
              <path d="M3 9h18M7.5 6.5h.01M10.5 6.5h.01" />
            </svg>
            环境
          </router-link>
          <router-link to="/platforms" class="nav-item" @click="jumpTo('/platforms')" :class="{ active: $route.path === '/platforms' || pendingPath === '/platforms' }">
            <svg viewBox="0 0 24 24">
              <rect x="3" y="3" width="7.5" height="7.5" rx="1.5" />
              <rect x="13.5" y="3" width="7.5" height="7.5" rx="1.5" />
              <rect x="3" y="13.5" width="7.5" height="7.5" rx="1.5" />
              <rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1.5" />
            </svg>
            平台
          </router-link>
          <router-link to="/config" class="nav-item" @click="jumpTo('/config')" :class="{ active: $route.path === '/config' || pendingPath === '/config' }">
            <svg viewBox="0 0 24 24">
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-2.7 1.1 2 2 0 1 1-4 0 1.6 1.6 0 0 0-2.7-1.1l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1A1.6 1.6 0 0 0 3 15a2 2 0 1 1 0-4 1.6 1.6 0 0 0 1.1-2.7l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1A1.6 1.6 0 0 0 9 4.6a2 2 0 1 1 4 0 1.6 1.6 0 0 0 2.7 1.1l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1A1.6 1.6 0 0 0 19.4 11a2 2 0 1 1 0 4z" />
            </svg>
            配置
          </router-link>
        </div>
      </nav>

      <button class="jump-btn" type="button" @click="openPalette">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
          <circle cx="11" cy="11" r="6.5" />
          <path d="m16 16 4.5 4.5" />
        </svg>
        快速跳转
        <kbd>Ctrl K</kbd>
      </button>

      <div class="sidebar-footer">
        <span class="status-dot" :class="store.status.configured ? 'online' : 'offline'"></span>
        <span class="foot-text">{{ store.status.configured ? '已配置' : '未配置' }}</span>
        <button class="about-btn" @click="showAbout = true" title="关于">
          <span v-if="updateAvailable" class="update-dot"></span>
          <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></svg>
        </button>
      </div>
    </aside>
    <!-- 老板：左侧留空太宽 → 拖这条边改宽度，双击恢复默认（2026-12-06） -->
    <div class="sidebar-resizer" :class="{ dragging: resizing }" @mousedown.prevent="startResize" @dblclick="resetSidebarW" title="拖动调宽度，双击恢复默认"></div>

    <main class="content">
      <router-view />
    </main>

    <!-- 全局命令面板（Ctrl+K）：12 个页面一搜就到，不用在侧栏里找 -->
    <CommandPalette ref="palette" />

    <!-- 新手指引 -->
    <div v-if="showGuide" class="modal-overlay" @click.self="closeGuide">
      <div class="guide-card">
        <h3>快速开始</h3>
        <div class="guide-steps">
          <div class="guide-step" :class="{ done: guideStep > 0 }">
            <div class="gs-num">1</div>
            <div class="gs-body">
              <strong>配置 API Key</strong>
              <p>填写 DeepSeek 和硅基流动的 API Key，让 AI 帮您写文案、生图片</p>
              <router-link to="/config" class="guide-link" @click="closeGuide">去配置 →</router-link>
            </div>
          </div>
          <div class="guide-step" :class="{ done: guideStep > 1 }">
            <div class="gs-num">2</div>
            <div class="gs-body">
              <strong>登录账号</strong>
              <p>把账号文件丢进 import\accounts\，在「账号」页一键批量登录指纹环境</p>
              <router-link to="/accounts" class="guide-link" @click="closeGuide">去账号 →</router-link>
            </div>
          </div>
          <div class="guide-step" :class="{ done: guideStep > 2 }">
            <div class="gs-num">3</div>
            <div class="gs-body">
              <strong>设置任务</strong>
              <p>在任务设定页设置每天自动产出内容的时间，到点自动运行</p>
              <router-link to="/schedule" class="guide-link" @click="closeGuide">去设置 →</router-link>
            </div>
          </div>
        </div>
        <div class="guide-footer">
          <button class="x-btn primary" @click="nextGuideStep">
            {{ guideStep < 2 ? '下一步' : '开始使用' }}
          </button>
          <button class="btn-guide-skip" @click="closeGuide">跳过引导</button>
        </div>
      </div>
    </div>

    <!-- 关于/更新弹窗 -->
    <div v-if="showAbout" class="modal-overlay" @click.self="showAbout = false">
      <div class="modal-dialog">
        <h3>关于 XNOWPost</h3>
        <div class="about-info">
          <p class="about-version">版本 {{ version }} <span v-if="isDev" class="dev-badge-sm">开发版</span></p>
          <!-- 更新检查 -->
          <div v-if="updateAvailable" class="update-panel">
            <p class="update-msg">v{{ updateInfo.version }} 可用</p>
            <div v-if="downloadProgress > 0 && downloadProgress < 100" class="update-progress-bar">
              <div class="update-progress-fill" :style="{ width: downloadProgress + '%' }"></div>
            </div>
            <div class="update-actions">
              <button v-if="!downloading && !downloaded" class="x-mini hi" @click="doDownload">下载更新</button>
              <button v-if="downloaded" class="x-mini hi" @click="doInstall">立即安装</button>
              <span v-if="downloading && downloadProgress < 100" class="downloading-text">下载中 {{ downloadProgress }}%</span>
            </div>
          </div>
          <!-- 按钮常驻：v1.13.6 之前误拆成互斥分支，一旦显示「已是最新」按钮就消失，用户无法手动重查 -->
          <div v-else class="update-panel" :class="{ 'update-latest': updateChecked && !updateAvailable }">
            <p v-if="updateChecked && !updateAvailable">已是最新版本</p>
            <button class="x-mini" @click="doCheck">检查更新</button>
          </div>
        </div>
        <button class="btn-close" @click="showAbout = false">关闭</button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { useAppStore } from './stores/app.js';
import { onMounted, onUnmounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { version as pkgVersion } from '../../package.json';
import CommandPalette from './components/CommandPalette.vue';

const store = useAppStore();
const route = useRoute();

/**
 * 点击即时反馈（2026-12-06）：路由 resolve 之前 active 类不会变，
 * 用户看到的就是"点了没反应"。点击时先记下目标路径，高亮立刻跟手，路由一到就清空。
 */
const pendingPath = ref('');
let pendingClearTimer = null;
function jumpTo(p) {
  pendingPath.value = p;
  // 路由没跳成（chunk 取失败等）也要把高亮还回去，否则永远停在别的项上
  clearTimeout(pendingClearTimer);
  pendingClearTimer = setTimeout(() => { pendingPath.value = ''; }, 5000);
}
watch(() => route.path, () => {
  clearTimeout(pendingClearTimer);
  pendingPath.value = '';
});

/**
 * 空闲预取 13 个视图 chunk：主进程 UI 线程忙时 file:// 取 chunk 会排队，
 * 提前取进内存后第一次点就是瞬切。每取一个让出主线程，避免预取拖慢首屏。
 */
const PREFETCH_VIEWS = [
  () => import('./views/Dashboard.vue'),
  () => import('./views/Accounts.vue'),
  () => import('./views/AccountsLibrary.vue'),
  () => import('./views/Archive.vue'),
  () => import('./views/Platforms.vue'),
  () => import('./views/BrowserEnvs.vue'),
  () => import('./views/Sk5.vue'),
  () => import('./views/Config.vue'),
  () => import('./views/History.vue'),
  () => import('./views/Logs.vue'),
  () => import('./views/Schedule.vue'),
  () => import('./views/DailyReport.vue'),
  () => import('./views/Assistant.vue'),
];
function prefetchViews() {
  let i = 0;
  const next = () => {
    if (i >= PREFETCH_VIEWS.length) return;
    try {
      const p = PREFETCH_VIEWS[i++]();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch (_) { /* 预取失败不影响手动导航 */ }
    setTimeout(next, 100);
  };
  next();
}
onMounted(() => {
  if (typeof window.requestIdleCallback === 'function') {
    window.requestIdleCallback(() => prefetchViews(), { timeout: 3000 });
  } else {
    setTimeout(prefetchViews, 2000);
  }
});

// 命令面板：侧栏那个「快速跳转」按钮和 Ctrl+K 都走这里
const palette = ref(null);
function openPalette() {
  palette.value?.toggle?.();
}
function onGlobalKey(e) {
  if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K')) {
    e.preventDefault();
    openPalette();
  }
}
// 版本号：pkgVersion 是 Vite **构建时内联**的常量，一旦打包时忘了重建前端，
// 界面就会一直显示上一次构建的旧号（实际发生过：装的是 1.3.2，侧边栏写着 1.3.1）。
// 所以优先用主进程运行时真实版本 app.getVersion()，它永远等于安装包版本。
const version = ref(pkgVersion);

/* ── 侧栏宽度可拖拽（2026-12-06 老板：左侧留空太宽，要能自定义） ── */
const SIDEBAR_KEY = 'xnowpost.sidebarW';
/**
 * 最小宽度 180（2026-12-06 修）：原来给 170，而品牌行「XNOWPost + 间距 8 + 版本号标签」
 * 加侧栏左右 padding 20 实测要 170 出头，170 差一点点 —— 版本号被挤出右边界；
 * 改成截名字又变成「XNO…」，顾此失彼。左上角那个方块图标也一并去掉了（标题栏已有应用图标），
 * 省下 32px 后 180 足够名字和版本号都完整显示。
 */
const SIDEBAR_MIN = 180;
const SIDEBAR_MAX = 420;
const SIDEBAR_DEF = 216;
const sidebarW = ref(SIDEBAR_DEF);
const resizing = ref(false);
try {
  const saved = Number(localStorage.getItem(SIDEBAR_KEY));
  if (saved >= SIDEBAR_MIN && saved <= SIDEBAR_MAX) sidebarW.value = saved;
} catch { /* localStorage 不可用就用默认值 */ }

function startResize(e) {
  resizing.value = true;
  const startX = e.clientX;
  const startW = sidebarW.value;
  const onMove = (ev) => {
    const next = Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, startW + (ev.clientX - startX)));
    sidebarW.value = next;
  };
  const onUp = () => {
    resizing.value = false;
    window.removeEventListener('mousemove', onMove);
    window.removeEventListener('mouseup', onUp);
    try { localStorage.setItem(SIDEBAR_KEY, String(sidebarW.value)); } catch { /* 存不了就算了 */ }
  };
  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);
}

function resetSidebarW() {
  sidebarW.value = SIDEBAR_DEF;
  try { localStorage.setItem(SIDEBAR_KEY, String(SIDEBAR_DEF)); } catch { /* 同上 */ }
}
onMounted(async () => {
  try {
    const c = await window.xnowpost?.getConfig?.();
    /**
     * 2026-12-13 实测（虚拟机装 1.13.75 仍显示 v1.13.74）：
     * asar 内 package.json = 1.13.75、exe 的 FileVersion/ProductVersion 都 = 1.13.75，
     * 但主进程 app.getVersion() 依然报 1.13.74 —— Windows 上它读的不是这两处，
     * 会滞后一个版本。pkgVersion 是这次打包一起内联进来的，跟安装包同源，更可信。
     * 所以只在开发态（exe 没版本资源）用主进程版本兜底。
     */
    if (isDev.value && c && c.appVersion) version.value = c.appVersion;
  } catch (_) { /* 拿不到就用构建期版本兜底 */ }
});
onMounted(() => window.addEventListener('keydown', onGlobalKey, true));
onUnmounted(() => window.removeEventListener('keydown', onGlobalKey, true));

const isElectron = ref(!!window.xnowpost);
/**
 * 「仅预览界面」模式（2026-12-01 加）：
 * 在普通浏览器里打开时会先被遮罩拦住；给一个明确的预览开关，
 * 让「想先看界面」「做界面自动化验收」都能进去，但所有需要 IPC 的按钮保持不可用。
 */
const previewMode = ref((() => {
  // 界面验收工具（xnowopen 引擎）每次 goto 都重建页面，sessionStorage 会丢 ——
  // 结果走到第二页就撞回遮罩，后面每步都「页面里没有 XXX」。
  // 用 localStorage：同 origin 跨页面持久；Electron 里 isElectron 为真，这个分支根本不进。
  try { return localStorage.getItem('xnp:preview') === '1' } catch { return false }
})());
watch(previewMode, (v) => {
  try { localStorage.setItem('xnp:preview', v ? '1' : '0') } catch {}
});
const isDev = ref(window.xnowpost?.isDev ?? false);
function retryCheck() {
  isElectron.value = !!window.xnowpost;
}

// 新手引导
const showGuide = ref(false);
const guideStep = ref(0);
function nextGuideStep() {
  if (guideStep.value < 2) { guideStep.value++; return }
  closeGuide();
}
function closeGuide() {
  showGuide.value = false;
  try { localStorage.setItem('xnowpost_guided', '1') } catch (_) {}
}

// 更新状态
const showAbout = ref(false);
const updateAvailable = ref(false);
const updateInfo = ref({});
const updateChecked = ref(false);
const downloading = ref(false);
const downloaded = ref(false);
const downloadProgress = ref(0);
const updateError = ref('');

function doCheck() {
  updateChecked.value = false;
  updateError.value = '';
  window.xnowpost.checkUpdate();
}
function doDownload() {
  downloading.value = true;
  window.xnowpost.downloadUpdate();
}
function doInstall() {
  window.xnowpost.installUpdate();
}

onMounted(async () => {
  if (!window.xnowpost) return; // skip IPC in browser mode
  // ⚠️ 配置读取失败不能阻断后面的订阅注册，否则日志流与更新事件会被永久禁用（P2-3 同型）
  try {
    await store.loadConfig();
  } catch (e) {
    console.error('加载配置失败:', e);
  }

  // first-visit guide
  try {
    if (!store.status.configured) {
      const guided = (() => { try { return localStorage.getItem('xnowpost_guided') } catch(_) { return null } })();
      if (!guided) { showGuide.value = true }
    }
  } catch (_) {}

  // listen for update events（整块隔离：任一订阅失败不影响已注册的其它订阅）
  try {
    window.xnowpost.onUpdateAvailable((info) => {
      updateAvailable.value = true;
      updateInfo.value = info;
      updateChecked.value = true;
    });
    window.xnowpost.onUpdateNotAvailable(() => {
      updateAvailable.value = false;
      updateChecked.value = true;
    });
    window.xnowpost.onUpdateProgress((p) => {
      downloadProgress.value = p.percent;
    });
    window.xnowpost.onUpdateDownloaded(() => {
      downloaded.value = true;
      downloading.value = false;
      downloadProgress.value = 100;
    });
    window.xnowpost.onUpdateError((message) => {
      updateError.value = message;
      updateChecked.value = true;
    });

    // 监听引擎日志（上限 500 条防 OOM）
    window.xnowpost.onLog((entry) => {
      store.logs.push(entry);
      if (store.logs.length > 500) store.logs.splice(0, store.logs.length - 500);
    });
  } catch (e) {
    console.error('订阅注册失败:', e);
  }
});
</script>

<style scoped>
.app-container {
  display: flex;
  height: 100vh;
  color: var(--text);
  overflow: hidden;
  background: var(--bg0);
}

/* ── 侧栏 → macOS 源列表（Sidebar）
   HIG：侧栏属于导航层，比内容层亮一档；选中项是系统强调色实底 + 白字。
   浅色下侧栏白、内容区 #F2F2F7；深色下侧栏 #242427、内容区 #1C1C1E —— 这个明暗关系就是苹果。 */
.sidebar {
  width: 216px;
  /* 和 JS 里的 SIDEBAR_MIN 保持一致：低于这个宽度品牌行放不下（名字 + 版本号） */
  min-width: 180px;
  max-width: 420px;
  flex: 0 0 auto;
  background: var(--bg1);
  border-right: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  padding: 16px 12px;
}
/* 侧栏右侧的拖拽条：平时透明，悬停才显形，不占视觉重量 */
.sidebar-resizer {
  flex: 0 0 4px;
  cursor: col-resize;
  background: transparent;
  transition: background 0.15s;
  z-index: 5;
}
.sidebar-resizer:hover,
.sidebar-resizer.dragging {
  background: var(--brand-fill);
  opacity: 0.45;
}
.logo {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 2px 6px 16px;
  /* 侧栏宽度下限已提到 180（放得下整行），这里只是兜底：任何极端字体下都不换行不溢出 */
  flex-wrap: nowrap;
  min-width: 0;
}
.logo-name {
  font-size: var(--fs-title3);
  line-height: var(--lh-title3);
  letter-spacing: var(--tr-title3);
  font-weight: 600;
  color: var(--text);
  background: none;
  -webkit-text-fill-color: currentColor;
  /* 名字不收缩：品牌名被截成「XNO…」比溢出更难看。宽度下限已保证放得下 */
  flex: 0 0 auto;
  white-space: nowrap;
}
.logo .ver {
  font-size: var(--fs-footnote);
  font-weight: 500;
  color: var(--text-3);
  border: 1px solid var(--stroke-2);
  padding: 0 4px;
  border-radius: 4px;
  /* 版本号是本轮要确认的东西，任何宽度下都必须完整可见 */
  flex: 0 0 auto;
  white-space: nowrap;
}
.dev-badge {
  font-size: var(--fs-footnote);
  font-weight: 700;
  background: var(--warn);
  color: var(--background);
  padding: 0 4px;
  border-radius: 4px;
  letter-spacing: 0;
}
/* 三组导航：靠组标题 + 留白分组（macOS 源列表的分组方式，不用分割线） */
nav { display: flex; flex-direction: column; gap: 12px; }
.nav-group { display: flex; flex-direction: column; gap: 1px; }
.nav-group-title {
  font-size: var(--fs-subhead);
  line-height: var(--lh-subhead);
  letter-spacing: 0;
  font-weight: 590;
  color: var(--text-3);
  padding: 6px 8px 3px;
}
.nav-item {
  display: flex;
  align-items: center;
  gap: 9px;
  height: 36px;
  padding: 0 10px;
  border-radius: var(--r-sm);
  color: var(--text-2);
  text-decoration: none;
  font-size: var(--fs-body);
  letter-spacing: var(--tr-body);
  position: relative;
  transition: background var(--dur-1) var(--ease), color var(--dur-1) var(--ease);
}
/* 图标中性色 —— 侧栏是导航层，不抢内容区注意力 */
.nav-item svg {
  width: 16px;
  height: 16px;
  stroke: var(--text-3);
  fill: none;
  stroke-width: 1.7;
  flex: 0 0 16px;
  transition: stroke var(--dur-1) var(--ease);
}
.nav-item:hover { background: var(--surface-2); color: var(--text); }
.nav-item:hover svg { stroke: var(--text-2); }
/* 选中项：左侧蓝色竖条 + 浅背景（Linear 风格），不是整块实底 */
.nav-item.active {
  background: var(--brand-soft);
  color: var(--text);
  font-weight: 500;
  box-shadow: none;
}
.nav-item.active svg { stroke: var(--brand); }
.nav-item.active::before {
  content: '';
  display: block;
  position: absolute;
  left: -8px;
  top: 50%;
  transform: translateY(-50%);
  width: 3px;
  height: 18px;
  border-radius: 0 3px 3px 0;
  background: var(--brand-fill);
}
/* 「快速跳转」→ macOS 侧栏底部搜索框的样子（凹槽底、圆角、次要文字） */
.jump-btn {
  margin-top: auto;
  display: flex;
  align-items: center;
  gap: 6px;
  height: var(--ctl-h);
  padding: 0 8px;
  background: var(--bg3);
  border: 1px solid var(--stroke);
  border-radius: var(--r-sm);
  color: var(--text-2);
  font-size: var(--fs-callout);
  font-family: inherit;
  cursor: pointer;
  transition: background var(--dur-1) var(--ease), color var(--dur-1) var(--ease);
}
.jump-btn:hover { background: var(--ctl-bg-hover); color: var(--text); }
.jump-btn svg { width: 13px; height: 13px; stroke: currentColor; fill: none; flex: 0 0 13px; }
.jump-btn kbd {
  margin-left: auto;
  font-family: inherit;
  font-size: var(--fs-footnote);
  border: 1px solid var(--stroke-2);
  border-radius: 4px;
  padding: 0 3px;
  color: var(--text-3);
}
.sidebar-footer {
  margin-top: 8px;
  padding: 9px 8px 4px;
  border-top: 1px solid var(--stroke);
  font-size: var(--fs-callout);
  color: var(--text-2);
  display: flex;
  align-items: center;
  gap: 7px;
}
.foot-text { font-size: var(--fs-callout); color: var(--text-2); }
.status-dot { display: inline-block; width: 7px; height: 7px; border-radius: 50%; }
.status-dot.online { background: var(--ok); box-shadow: 0 0 0 3px color-mix(in srgb, var(--ok) 16%, transparent); }
.status-dot.offline { background: var(--danger); box-shadow: 0 0 0 3px color-mix(in srgb, var(--danger) 16%, transparent); }
.about-btn {
  margin-left: auto;
  background: none;
  border: none;
  color: var(--text-3);
  cursor: pointer;
  padding: 3px;
  border-radius: 6px;
  position: relative;
  display: flex;
}
.about-btn svg { width: 15px; height: 15px; stroke: currentColor; fill: none; stroke-width: 1.8; }
.about-btn:hover { color: var(--text); background: var(--bg3); }
.update-dot {
  position: absolute;
  top: 0; right: 0;
  width: 7px; height: 7px;
  border-radius: 50%;
  background: var(--danger);
}
.content {
  flex: 1;
  overflow-y: auto;
  /* 老板显示器窄（VM 里只有 1024 宽），表格右边被切掉 → 给一条横向滑条
     配各个表格自己的 min-width，撑不下就能拖（2026-12-06） */
  overflow-x: auto;
  padding: 24px;
  min-width: 0;
}

/* ── 弹窗（HIG：浮层用 regular 材质 + 窗口级圆角 13） ── */
.modal-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.62);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 100;
}
.modal-dialog {
  background: var(--bg2);
  border: 1px solid var(--stroke);
  border-radius: var(--r-lg);
  padding: 20px;
  width: 380px;
  max-width: 90vw;
  box-shadow: var(--shadow-2);
}
.modal-dialog h3 { margin: 0 0 14px; font-size: var(--fs-title3); font-weight: 600; color: var(--text); }
.about-info { margin-bottom: 14px; }
.about-version { font-size: var(--fs-body); color: var(--text-2); }
.dev-badge-sm {
  font-size: var(--fs-footnote); font-weight: 700; background: var(--warn); color: var(--background);
  padding: 0 4px; border-radius: 4px; vertical-align: middle; margin-left: 4px;
}
.update-panel { margin-top: 12px; padding: 12px; background: var(--bg1); border-radius: var(--r-sm); border: 1px solid var(--stroke); }
.update-msg { font-size: var(--fs-body); color: var(--info); margin: 0 0 8px; font-weight: 590; }
.update-latest p { margin: 0; font-size: var(--fs-body); color: var(--ok); }
.update-actions { display: flex; gap: 8px; align-items: center; }
.downloading-text { font-size: var(--fs-callout); color: var(--warn); }
.update-progress-bar { height: 4px; background: var(--bg3); border-radius: 2px; margin-bottom: 8px; overflow: hidden; }
.update-progress-fill { height: 100%; background: var(--brand-grad); border-radius: 2px; transition: width var(--dur-3) var(--ease); }
.btn-close {
  width: 100%;
  height: var(--ctl-h);
  border: 1px solid var(--stroke-2);
  border-radius: var(--r-sm);
  background: var(--ctl-bg);
  color: var(--text);
  font-size: var(--fs-body);
  font-family: inherit;
  cursor: pointer;
  transition: background var(--dur-1) var(--ease);
}
.btn-close:hover { background: var(--ctl-bg-hover); }
.btn-close:active { background: var(--ctl-bg-active); }

/* ── 新手引导 ── */
.guide-card {
  background: var(--bg2);
  border: 1px solid var(--stroke);
  border-radius: var(--r-lg);
  padding: 24px;
  width: 470px;
  max-width: 90vw;
  max-height: 80vh;
  overflow-y: auto;
  box-shadow: var(--shadow-2);
}
.guide-card h3 { font-size: var(--fs-title2); line-height: var(--lh-title2); margin: 0 0 18px; color: var(--text); text-align: center; font-weight: 600; }
.guide-steps { display: flex; flex-direction: column; gap: 10px; margin-bottom: 18px; }
.guide-step {
  display: flex;
  gap: 12px;
  padding: 12px;
  border-radius: var(--r-sm);
  background: var(--bg1);
  border: 1px solid var(--stroke);
  transition: border-color var(--dur-3) var(--ease), background var(--dur-3) var(--ease);
}
.guide-step.done {
  border-color: color-mix(in srgb, var(--ok) 35%, transparent);
  background: var(--ok-soft);
}
.gs-num {
  width: 24px; height: 24px; border-radius: 50%;
  background: var(--bg3); color: var(--text-2);
  font-size: var(--fs-callout); font-weight: 600;
  display: flex; align-items: center; justify-content: center; flex-shrink: 0;
}
.guide-step.done .gs-num { background: var(--ok); color: var(--background); }
.gs-body { flex: 1; }
.gs-body strong { display: block; font-size: var(--fs-body); color: var(--text); margin-bottom: 3px; font-weight: 590; }
.gs-body p { font-size: var(--fs-callout); color: var(--text-3); margin: 0; line-height: 1.5; }
.guide-link { font-size: var(--fs-callout); color: var(--brand); font-weight: 590; text-decoration: none; display: inline-block; margin-top: 6px; }
.guide-link:hover { text-decoration: underline; }
.guide-footer { display: flex; gap: 10px; justify-content: center; align-items: center; }
.btn-guide-skip {
  background: none; border: none; color: var(--text-2);
  font-size: var(--fs-body); font-family: inherit; cursor: pointer; padding: 6px 14px; border-radius: var(--r-sm);
}
.btn-guide-skip:hover { color: var(--text); background: var(--ctl-bg-hover); }

/* ── 非桌面环境遮罩 ── */
.electron-required {
  display: flex; align-items: center; justify-content: center;
  height: 100vh; background: var(--bg0); color: var(--text);
}
/* 「仅预览界面」小按钮：次要样式，别抢「重试检测」的注意力 */
.er-preview { margin-top: 10px; font-size: var(--fs-callout); opacity: .8; }
.er-card {
  text-align: center; padding: 40px; max-width: 420px;
  background: var(--bg2); border-radius: var(--r-lg); border: 1px solid var(--stroke);
}
.er-icon { color: var(--text-3); margin-bottom: 14px; display: flex; justify-content: center; }
.er-card h1 { font-size: var(--fs-title1); line-height: var(--lh-title1); margin: 0 0 10px; font-weight: 600; }
.er-card p { font-size: var(--fs-body); color: var(--text-2); margin: 0 0 8px; line-height: 1.6; }
.er-hint { font-size: var(--fs-callout); color: var(--text-3); margin-bottom: 18px; }

/* ───────── 窄窗口适配（2026-12-09）─────────
   老板经常把窗口缩到最小，而侧栏固定 216px 等于吃掉内容区 1/4，
   叠加首页两张表被裁（见 Dashboard.vue 的 .runs-scroll），900 宽的窗口基本没法用。
   注意：.sidebar 的宽度是 :style 内联的（可拖拽、存 localStorage），
   媒体查询要覆盖内联样式只能用 !important —— 窗口拉宽后自动恢复用户拖的宽度。 */
@media (max-width: 1000px) {
  /* ⚠️ min-width 必须一起压：基线的 .sidebar{min-width:180px} 会把 !important 的
     176 又钳回 180，缩窄等于没写（2026-12-09 复审指出）。 */
  .sidebar { width: 176px !important; min-width: 140px; padding: 12px 8px; }
  .content { padding: 14px 12px; }
  .nav-item { padding-left: 8px; padding-right: 8px; }
}
@media (max-width: 820px) {
  .sidebar { width: 150px !important; min-width: 128px; }
  .content { padding: 10px 8px; }
  /* 版本号、快捷键提示在小屏让位给内容；名字 180px 起才放得下，这里缩字号补 */
  .logo .ver,
  .jump-btn kbd { display: none; }
  .logo-name { font-size: 15px; }
  .nav-group-title { font-size: 10px; }
}
</style>
