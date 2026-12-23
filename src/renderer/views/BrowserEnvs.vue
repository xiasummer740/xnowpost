<template>
  <div class="envs-page">
    <!-- 标题栏：一个页面管完全部环境，不用再去浏览器内核的窗口 -->
    <div class="x-head">
      <h1>浏览器环境</h1>
      <!-- 与 SK5 分配页同一个 tab 条（两页互相直达，路由不变） -->
      <div class="x-tabs">
        <router-link to="/envs" class="x-tab" :class="{ on: $route.path === '/envs' }">环境</router-link>
        <router-link to="/sk5" class="x-tab" :class="{ on: $route.path === '/sk5' }">代理分配</router-link>
      </div>
      <span class="x-sub">
        {{ envs.length }} 个环境 · 运行中 {{ runningCount }} · 已登录 {{ loggedCount }}
        <template v-if="proxy.configured"> · 出口 {{ proxy.running ? '内核运行中' : '内核未启动' }}</template>
      </span>
      <span class="x-spacer"></span>
      <button class="x-btn" :disabled="!hasIpc || loading" @click="refresh">
        <svg viewBox="0 0 24 24"><path d="M20 11a8 8 0 1 0-2.3 5.7" /><path d="M20 4v7h-7" /></svg>
        刷新
      </button>
      <button class="x-btn primary" :disabled="!hasIpc || !serviceOk" @click="openCreate">
        <svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14" /></svg>
        新建环境
      </button>
    </div>

    <!-- 顶部四个指标：环境 / 运行中 / 已登录 / 出口内核 -->
    <div class="stat-row">
      <div class="x-stat">
        <span class="x-stat-val">{{ envs.length }}</span>
        <span class="x-stat-label">环境总数</span>
      </div>
      <div class="x-stat ok">
        <span class="x-stat-val">{{ runningCount }}</span>
        <span class="x-stat-label">运行中</span>
      </div>
      <div class="x-stat accent">
        <span class="x-stat-val">{{ loggedCount }}</span>
        <span class="x-stat-label">已登录</span>
      </div>
      <div class="x-stat" :class="proxy.running ? 'ok' : 'warn'">
        <span class="x-stat-val">{{ proxy.running ? '已启动' : '未启动' }}</span>
        <span class="x-stat-label">出口内核</span>
      </div>
    </div>

    <!-- 后台服务挂了：以前这里只会看到一个 502，现在直接给按钮 -->
    <div v-if="!serviceOk && !loading" class="x-tip danger">
      <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" /><path d="M12 8v5M12 16.2h.01" /></svg>
      <div class="tip-body">
        <span>浏览器后台服务没在跑：{{ serviceNote || '连不上 127.0.0.1:8000' }}</span>
        <button class="x-btn" :disabled="fixing" @click="fixService">
          {{ fixing ? '正在启动…' : '启动后台服务' }}
        </button>
      </div>
    </div>

    <!-- 节点没配 / 内核没跑：环境里的浏览器一定打不开外网，必须在这就说明白 -->
    <div v-if="!proxy.configured && !loading" class="x-tip warn">
      <svg viewBox="0 0 24 24"><path d="M12 4l9 16H3z" /><path d="M12 10v4M12 17.2h.01" /></svg>
      <div class="tip-body">
        <span>还没有配置网络节点：环境里的浏览器打不开任何网站（出口 IP 是空的）</span>
        <button class="x-btn" @click="$router.push('/config')">去配置节点</button>
      </div>
    </div>
    <div v-else-if="proxy.configured && !proxy.running && !loading" class="x-tip warn">
      <svg viewBox="0 0 24 24"><path d="M12 4l9 16H3z" /><path d="M12 10v4M12 17.2h.01" /></svg>
      <div class="tip-body">
        <span>代理内核没在跑（节点：{{ proxy.describe }}），浏览器现在出不去外网</span>
        <button class="x-btn" :disabled="fixing" @click="fixProxy">
          {{ fixing ? '正在启动…' : '启动内核' }}
        </button>
      </div>
    </div>

    <div v-if="msg" class="x-tip" :class="msgKind === 'err' ? 'danger' : msgKind === 'ok' ? 'tip-ok' : ''">
      <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" /><path d="M12 8v5M12 16.2h.01" /></svg>
      <div class="tip-body">
        <span>{{ msg }}</span>
        <button class="x-mini" @click="msg = ''">×</button>
      </div>
    </div>

    <section class="x-card list-card">
      <div class="x-card-head">
        <span class="x-ic">
          <svg viewBox="0 0 24 24">
            <rect x="3" y="4" width="18" height="16" rx="2" />
            <path d="M3 9h18M7.5 6.5h.01M10.5 6.5h.01" />
          </svg>
        </span>
        <h2>环境列表</h2>
        <span class="x-hint">一条环境一条 SK5 出口；启动/停止直接驱动浏览器</span>
        <span class="x-spacer"></span>
        <span class="x-tag mute">{{ envs.length }} 个</span>
      </div>

      <div v-if="!envs.length && !loading" class="x-empty">
        <svg viewBox="0 0 24 24">
          <rect x="3" y="5" width="18" height="14" rx="2" />
          <path d="M3 10h18M8 15h4" />
        </svg>
        <span class="x-empty-title">还没有环境</span>
        <span class="x-empty-hint">点右上角「新建环境」建一个</span>
      </div>

      <div v-else class="env-wrap">
      <table class="env-table">
        <thead>
          <tr>
            <th class="c-env">环境</th>
            <th class="c-acc">账号</th>
            <th class="c-port">出口 IP</th>
            <th class="c-tz">时区 / 语言</th>
            <th class="c-login">登录态</th>
            <th class="c-state">状态</th>
            <th class="c-ops">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="e in envs" :key="e.env" :class="{ on: e.running }">
            <td class="c-env">
              <b>{{ e.env }}</b>
              <span v-if="e.engine && e.engine !== 'camoufox'" class="x-tag mute eng">{{ e.engine }}</span>
            </td>
            <td class="c-acc">
              <span v-if="e.username" class="mono">@{{ e.username }}</span>
              <span v-else class="muted">—</span>
              <span v-if="e.platform" class="x-tag pill brand plat">{{ platformOf(e.platform).name }}</span>
              <span v-if="e.passwordSet" class="x-dot ok" title="已存密码"></span>
              <span v-if="e.totpSet" class="x-dot ok" title="已存 2FA 密钥"></span>
            </td>
            <!--
              2026-11-30 用户口径：「这些端口的显示我觉得有些多余」——
              本地端口（127.0.0.1:1080 那种）只是浏览器进内核的入口，用户不该关心；
              他要看的是「这个号从哪个 IP 出去」。端口降级到 tooltip，主列只显示出口 IP。
            -->
            <td class="c-port" :title="e.port ? `本地中继端口 ${e.port}` : ''">
              <!-- 进页面后台自动探活（2026-12-06）：探的过程中这条只显示「测中…」，
                   不让旧台账 IP 冒充「现在是通的」 -->
              <template v-if="probing.has(e.env)">
                <span class="mono muted">测中…</span>
              </template>
              <!-- 实测值优先（点过「测出口」或自动探过）：它能发现「台账写 A、实际出口 B」这种对不上 -->
              <template v-else-if="ipInfo[e.env]">
                <span class="mono" :class="{ 'ip-bad': ipOk[e.env] === false }">{{ ipInfo[e.env] }}</span>
                <div v-if="ipOk[e.env] === false" class="ip-line ip-bad">最后成功 {{ lastOkText(e.env) }}</div>
                <div v-else-if="ipWarn[e.env]" class="ip-line">{{ ipWarn[e.env] }}</div>
                <span v-if="e.port && !e.portOk" class="x-tag warn" title="中继配置里没有这条端口">未监听</span>
              </template>
              <!-- 没测过就用台账里的（秒出，不用等网络） -->
              <template v-else-if="e.exitIp">
                <span class="mono">{{ e.exitIp }}</span>
                <span v-if="e.port && !e.portOk" class="x-tag warn" title="中继配置里没有这条端口">未监听</span>
              </template>
              <template v-else-if="e.port">
                <span class="muted">未分配</span>
                <div class="ip-line">去「代理分配」给这个号分一条</div>
              </template>
              <span v-else class="x-tag warn">没配代理</span>
            </td>
            <td class="c-tz">
              <span class="muted">{{ e.timezone || '自动' }}</span>
              <span class="muted"> / {{ e.locale || '自动' }}</span>
            </td>
            <td class="c-login">
              <span v-if="e.loggedIn === true" class="x-tag ok pill">已登录</span>
              <span v-else-if="e.loggedIn === false" class="x-tag warn pill">需登录</span>
              <span v-else class="x-tag mute pill" :title="e.note">未知</span>
            </td>
            <td class="c-state">
              <span v-if="e.running" class="x-tag brand pill">运行中</span>
              <span v-else class="x-tag mute pill">未启动</span>
            </td>
            <td class="c-ops">
              <button
                v-if="!e.running"
                class="x-mini hi"
                :disabled="busy[e.env] || !serviceOk"
                @click="start(e)"
              >
                {{ busy[e.env] === 'start' ? '启动中…' : '启动' }}
              </button>
              <button v-else class="x-mini" :disabled="busy[e.env]" @click="stop(e)">
                {{ busy[e.env] === 'stop' ? '停止中…' : '停止' }}
              </button>
              <button class="x-mini" :disabled="busy[e.env] || !serviceOk" @click="ipCheck(e)">
                {{ busy[e.env] === 'ip' ? '测中…' : '测出口' }}
              </button>
              <button class="x-mini danger ico" :disabled="busy[e.env] || e.running" @click="openDelete(e)" title="删除这个环境">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M9.5 7V4.5h5V7M6.5 7l1 12.5h9L17.5 7" /></svg>
              </button>
            </td>
          </tr>
        </tbody>
      </table>
      </div>

      <div class="x-tip card-tip">
        <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></svg>
        <div>环境 = 一套独立的指纹 + cookie，账号页和定时任务用的就是这里的名字（TK01…）。删环境会连它的 cookie 一起删掉，那个号就得重新登录。</div>
      </div>
    </section>

    <!-- 新建 / 删除：右侧滑出面板（和账号页的凭据编辑同一个形态） -->
    <div v-if="panel" class="mask" @click.self="closePanel">
      <div class="x-drawer">
        <div class="x-modal-head">
          <h3>{{ panel === 'create' ? '新建浏览器环境' : `删除环境 ${delEnv}` }}</h3>
          <span class="x-spacer"></span>
          <button class="x-mini" @click="closePanel">×</button>
        </div>

        <div v-if="panel === 'create'" class="x-modal-body">
          <!--
            平台（2026-11-13 用户实测踩到）：浏览器内核的起始页是**进程级**配置
            （默认 TikTok Studio），不支持按环境指定 —— 建个 INS01 点启动照样开 TikTok。
            这里让用户显式选平台，创建时写进账号配置；启动时主进程按平台导航到对应站。
          -->
          <div class="x-field">
            <span class="x-label">平台</span>
            <div class="fld">
              <select v-model="form.platform" class="x-select">
                <!-- 平台清单来自 src/renderer/platforms.js（2026-11-15：以前写死两个，建不出 YTxx） -->
                <option v-for="p in platformOptions" :key="p.key" :value="p.key">{{ p.name }}</option>
              </select>
              <p class="hint-line">
                决定这个环境启动后打开哪个站的登录页，也会写进账号配置（账号页 / 采集 / 发布都按它走）。
                环境名建议用平台前缀（{{ prefixHint }}）开头。
              </p>
            </div>
          </div>
          <div class="x-field">
            <span class="x-label">环境名</span>
            <div class="fld">
              <input v-model="form.name" class="x-input mono" :placeholder="namePlaceholder" />
              <p class="hint-line">账号页 / 定时任务里就用这个名字，建议接着编号往下排。</p>
            </div>
          </div>
          <!--
            2026-11-30 用户口径：「这些端口的显示我觉得有些多余」——
            端口不再让用户填（填错就撞号）。改成只说明「自动分一条空闲 SK5」，
            真正分配在后端 `envs:create` 里做：挑一条没被占用的节点 + 一个没被占用的端口。
          -->
          <div class="x-field">
            <span class="x-label">出口 SK5</span>
            <div class="fld">
              <div class="x-input port-auto">自动分配一条空闲的</div>
              <p class="hint-line">
                一条环境一条 SK5，系统会挑一条没被别的号占用的 —— 两个号不会同时从同一个 IP 出去。
                没有空闲 SK5 时会拦住不让建，先去「SK5」页补清单。
              </p>
            </div>
          </div>
          <div class="x-field">
            <span class="x-label">时区</span>
            <div class="fld">
              <!-- 以前是 8 个固定选项的下拉：内核接受任意 IANA 时区（后端只 trim 不校验），
                   用户想用 Europe/Madrid 之类只能挑最接近的一个（C5 2026-12-17）。
                   现在可输入，8 个常用值留作候选。 -->
              <input
                v-model="form.timezone"
                class="x-input"
                list="tz-presets"
                placeholder="跟随出口 IP（推荐）· 也可直接填 Europe/Madrid"
              />
              <datalist id="tz-presets">
                <option v-for="t in TZ_LIST" :key="t" :value="t"></option>
              </datalist>
            </div>
          </div>
          <div class="x-field">
            <span class="x-label">语言</span>
            <div class="fld">
              <input
                v-model="form.locale"
                class="x-input"
                list="locale-presets"
                placeholder="跟随出口 IP（推荐）· 也可直接填 es-ES"
              />
              <datalist id="locale-presets">
                <option v-for="l in LOCALE_LIST" :key="l" :value="l"></option>
              </datalist>
              <p class="hint-line">窗口尺寸会自动统一成 1292×994（和其它号一致），不用手调。</p>
            </div>
          </div>
        </div>

        <div v-else class="x-modal-body">
          <div class="x-tip danger">
            <svg viewBox="0 0 24 24"><path d="M12 4l9 16H3z" /><path d="M12 10v4M12 17.2h.01" /></svg>
            <div>删掉后这个环境的指纹、cookie、登录态会一起消失，那个号必须重新登录，不可恢复。</div>
          </div>
          <div class="x-field">
            <span class="x-label">要删除就输入 <b>{{ delEnv }}</b></span>
            <div class="fld">
              <input v-model="delConfirm" class="x-input mono" :placeholder="delEnv" />
            </div>
          </div>
        </div>

        <div class="x-modal-foot">
          <template v-if="panel === 'create'">
            <button class="x-btn" @click="closePanel">取消</button>
            <button class="x-btn primary" :disabled="creating" @click="doCreate">
              {{ creating ? '正在创建…' : '创建' }}
            </button>
          </template>
          <template v-else>
            <button class="x-btn" @click="closePanel">取消</button>
            <button
              class="x-btn danger"
              :disabled="delConfirm !== delEnv || deleting"
              @click="doDelete"
            >
              {{ deleting ? '正在删除…' : '确认删除' }}
            </button>
          </template>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
// 平台清单 / 环境名前缀的唯一来源（2026-11-15：以前这里写死 tiktok/instagram，建不出 YTxx）
import { ENV_PREFIX, envPlatforms, platformOf } from '../platforms.js';

/**
 * 浏览器环境（2026-10-28）
 *
 * 用户口径：「两个软件结合使用，用起来也比较麻烦，能整合成一个软件吗」
 * → 浏览器内核退成后台服务（headless，没有窗口可关），环境管理搬到这一页。
 *
 * 这一页只做「管理」：列表 / 新建 / 删除 / 启动 / 停止 / 测出口。
 * 真正的指纹、启动、页面控制仍在浏览器内核里，这里全部走它的 HTTP 接口
 * （主进程 envs:* 那组 IPC），不复制它的逻辑。
 */

const api = typeof window !== 'undefined' ? window.xnowpost : null;
const hasIpc = typeof api?.listBrowserEnvs === 'function';

const envs = ref([]);
// 代理内核状态（节点配没配、内核在不在跑）—— 这一层决定浏览器能不能出网
const proxy = reactive({ configured: false, running: false, describe: '未配置', exitIp: '' });
const runningCount = ref(0);
const loggedCount = ref(0);
const serviceOk = ref(true);
const serviceNote = ref('');
const loading = ref(false);
const fixing = ref(false);

const msg = ref('');
const msgKind = ref('info');
const busy = reactive({});
const ipInfo = reactive({});
/**
 * 出口探活结果（2026-12-06 用户口径：「SK5 进页面自动测 + 失败标红 + 写最后成功时间」）
 * ipOk[env] 三态：true 通 / false 不通 / undefined 没测过
 * ipLastOk[env] 只记「最后一次通」的时间戳，存在 localStorage —— 探不通时界面要显示
 * 「最后成功 12-05 22:14」，否则只看到一片红不知道是刚坏的还是坏了三天
 */
const ipOk = reactive({});
const ipWarn = reactive({});
const probing = ref(new Set());
const ipProbing = ref(0);
const ipLastOk = reactive(loadLastOk());

function loadLastOk() {
  try {
    const raw = localStorage.getItem('xnowpost.ip-last-ok');
    return raw ? JSON.parse(raw) || {} : {};
  } catch { return {}; }   // 隐私模式 / 存储被禁：不崩，只是没有历史
}

function saveLastOk() {
  try { localStorage.setItem('xnowpost.ip-last-ok', JSON.stringify(ipLastOk)); } catch { /* 同上 */ }
}

const panel = ref(''); // '' | 'create' | 'delete'
const creating = ref(false);
const deleting = ref(false);
const form = reactive({ platform: 'tiktok', name: '', port: '', timezone: '', locale: '' });
const delEnv = ref('');
const delConfirm = ref('');

const TZ_LIST = [
  'America/Los_Angeles',
  'America/New_York',
  'Europe/London',
  'Europe/Berlin',
  'Asia/Shanghai',
  'Asia/Singapore',
  'Asia/Tokyo',
  'Asia/Bangkok',
];
const LOCALE_LIST = ['en-US', 'en-GB', 'zh-CN', 'ja-JP', 'ko-KR', 'de-DE', 'fr-FR', 'th-TH'];

// 2026-11-30：`suggestPort`（算"下一个端口应该是多少"）已删除 ——
// 端口不再由界面推算，改由后端 `envs:create` 从代理台账里挑空闲的（连同 SK5 一起分配）。

function say(text, kind = 'info') {
  msg.value = text;
  msgKind.value = kind;
}

function nextEnvName() {
  const names = envs.value.map((e) => String(e.env || '').toUpperCase());
  // 按当前选的平台给默认名：TikTok → TK12，Instagram → INS04，YouTube → YT02…
  const prefix = ENV_PREFIX[form.platform] || 'TK';
  let n = 1;
  while (names.includes(`${prefix}${String(n).padStart(2, '0')}`)) n += 1;
  return `${prefix}${String(n).padStart(2, '0')}`;
}

/** 建环境面板用到的派生值 */
const platformOptions = computed(() => envPlatforms());
const prefixHint = computed(() => (ENV_PREFIX[form.platform] || 'TK'));
const namePlaceholder = computed(() => `${prefixHint.value}${String((envs.value.length || 0) + 1).padStart(2, '0')}`);

/**
 * 切平台时联动默认名（2026-11-14 用户口径「我删了可能还会使用 INS01，我要补齐啊 不能空着」）：
 * 默认名本来就在 `nextEnvName()` 里**补最小空号**（删掉 INS01 后新建就给 INS01，不是 INS11），
 * 但那只在打开面板时算一次 —— 先建面板（默认 TK12）再切到 Instagram，名字不会跟着变。
 * 这里在用户**没手改过名字**（还是平台前缀 + 数字）时自动重算。
 */
watch(() => form.platform, () => {
  const prefixes = Object.values(ENV_PREFIX).join('|');
  if (!form.name || new RegExp(`^(${prefixes})\\d+$`, 'i').test(String(form.name))) {
    form.name = nextEnvName();
  }
});

let timer = null;

async function refresh() {
  if (!hasIpc) {
    serviceOk.value = false;
    serviceNote.value = '当前版本没有接上环境接口（preload 里缺 listBrowserEnvs），请重新安装';
    return;
  }
  loading.value = true;
  try {
    const r = await api.listBrowserEnvs();
    if (!r) {
      serviceOk.value = false;
      serviceNote.value = '主进程没有回应';
      return;
    }
    serviceOk.value = r.serviceOk !== false;
    serviceNote.value = r.serviceNote || '';
    envs.value = Array.isArray(r.envs) ? r.envs : [];
    if (r.proxy) {
      proxy.configured = !!r.proxy.configured;
      proxy.running = !!r.proxy.running;
      proxy.describe = r.proxy.describe || '未配置';
    }
    runningCount.value = r.runningCount || 0;
    loggedCount.value = r.loggedCount || 0;
  } catch (e) {
    serviceOk.value = false;
    serviceNote.value = e?.message || String(e);
  } finally {
    loading.value = false;
  }
}

async function fixService() {
  if (!hasIpc) return;
  fixing.value = true;
  say('正在启动浏览器后台服务…');
  try {
    const r = await api.ensureBrowserService();
    if (r?.ok) {
      say('后台服务已就绪', 'ok');
      await refresh();
    } else {
      say(`启动失败：${r?.message || '未知原因'}`, 'err');
    }
  } catch (e) {
    say(`启动失败：${e?.message || e}`, 'err');
  } finally {
    fixing.value = false;
  }
}

/** 节点配了但内核没跑：直接在这里点起来，不用回配置页 */
async function fixProxy() {
  if (!hasIpc) return;
  fixing.value = true;
  say('正在启动代理内核…');
  try {
    const r = await api.proxyRestart();
    if (r?.ok) {
      say(r.ip ? `代理内核已启动，出口：${r.ip}` : `内核起来了但出口没通：${r.probeError || ''}`, r.ip ? 'ok' : 'err');
      await refresh();
    } else {
      say(`启动失败：${r?.message || '未知原因'}`, 'err');
    }
  } catch (e) {
    say(`启动失败：${e?.message || e}`, 'err');
  } finally {
    fixing.value = false;
  }
}

function openCreate() {
  if (!serviceOk.value) {
    say('后台服务没在跑，先点上面的「启动后台服务」', 'err');
    return;
  }
  form.platform = 'tiktok';
  form.name = nextEnvName();
  form.port = '';
  form.timezone = '';
  form.locale = '';
  panel.value = 'create';
}

function openDelete(e) {
  delEnv.value = e.env;
  delConfirm.value = '';
  panel.value = 'delete';
}

function closePanel() {
  panel.value = '';
  delConfirm.value = '';
}

async function doCreate() {
  if (!hasIpc) return;
  const name = String(form.name || '').trim();
  if (!name) {
    say('先填个环境名（例：TK12）', 'err');
    return;
  }
  creating.value = true;
  try {
    const payload = { name, platform: form.platform || 'tiktok' };
    if (String(form.port || '').trim()) payload.port = Number(form.port);
    if (form.timezone) payload.timezone = form.timezone;
    if (form.locale) payload.locale = form.locale;
    const r = await api.createBrowserEnv(payload);
    if (!r?.ok) {
      say(`${r?.message || '创建失败'}`, 'err');
      return;
    }
    const exitLabel = r.exit?.host ? `${r.exit.host}` : '自动分配的出口';
    say(`已创建 ${r.env}（${platformOf(form.platform).name} · 出口 ${exitLabel}）`, 'ok');
    closePanel();
    await refresh();
  } catch (e) {
    say(`创建失败：${e?.message || e}`, 'err');
  } finally {
    creating.value = false;
  }
}

async function doDelete() {
  if (!hasIpc) return;
  if (delConfirm.value !== delEnv.value) {
    say('确认名不一致，没有删除', 'err');
    return;
  }
  deleting.value = true;
  try {
    const r = await api.deleteBrowserEnv({ env: delEnv.value, confirm: delConfirm.value });
    if (!r?.ok) {
      say(`${r?.message || '删除失败'}`, 'err');
      return;
    }
    say(`已删除 ${r.env}`, 'ok');
    closePanel();
    await refresh();
  } catch (e) {
    say(`删除失败：${e?.message || e}`, 'err');
  } finally {
    deleting.value = false;
  }
}

async function start(e) {
  if (!hasIpc) return;
  busy[e.env] = 'start';
  say(`正在启动 ${e.env}…（等浏览器真的能用才返回）`);
  try {
    const r = await api.startBrowserEnv(e.env);
    if (r?.ok) say(`${e.env} 已启动`, 'ok');
    else say(`${e.env} 启动失败：${r?.message || '未知原因'}`, 'err');
  } catch (err) {
    say(`${e.env} 启动失败：${err?.message || err}`, 'err');
  } finally {
    delete busy[e.env];
    await refresh();
  }
}

async function stop(e) {
  if (!hasIpc) return;
  busy[e.env] = 'stop';
  try {
    const r = await api.stopBrowserEnv(e.env);
    if (r?.ok) say(`${e.env} 已停止`, 'ok');
    else say(`${e.env} 停止失败：${r?.message || '未知原因'}`, 'err');
  } catch (err) {
    say(`${e.env} 停止失败：${err?.message || err}`, 'err');
  } finally {
    delete busy[e.env];
    await refresh();
  }
}

async function ipCheck(e) {
  if (!hasIpc) return;
  busy[e.env] = 'ip';
  try {
    const r = await api.ipCheckBrowserEnv(e.env);
    if (r?.ok) {
      const text = [r.ip, r.place].filter(Boolean).join(' · ');
      ipInfo[e.env] = text || '通了，但没读到 IP';
      const warn = Array.isArray(r.warnings) && r.warnings.length ? `　${r.warnings[0]}` : '';
      say(`${e.env} 出口：${ipInfo[e.env]}${warn}`, warn ? 'info' : 'ok');
    } else {
      ipInfo[e.env] = `不通：${r?.message || '未知原因'}`;
      say(`${e.env} 出口不通：${r?.message || '未知原因'}（去「SK5」页看这条出口的凭据/到期日）`, 'err');
    }
  } catch (err) {
    ipInfo[e.env] = `不通：${err?.message || err}`;
    say(`${e.env} 测出口失败：${err?.message || err}`, 'err');
  } finally {
    delete busy[e.env];
  }
}

/**
 * 进页面自动探活（2026-12-06 用户口径：「SK5 进页面自动测 + 失败标红 + 首页告警」）
 *
 * 为什么并发 5：每条都要借环境自己的 SK5 出口去问 IP 服务（主进程 envs:ipCheck →
 * 浏览器内核 /profiles/<env>/ip-check，单条超时 90s）。17 条串行要一两分钟，
 * 全并发又会把出口同时打满、请求特征更像脚本；5 条一批是这两头的折中。
 * 只探「配了代理端口」的环境：没配的走直连，探出来的不是这个号的真实出口，红了也没意义。
 */
const PROBE_BATCH = 5;

async function probeOne(e) {
  const env = e.env;
  probing.value.add(env);
  try {
    const r = await api.ipCheckBrowserEnv(env);
    /**
     * 2026-12-12 改：`ok:true` 但没读到 IP **不能算通**。
     *
     * 内核 `/profiles/<env>/ip-check` 在代理被 RST 时返回的是
     * `{exit_ip:null, sources:[{error:"ConnectionResetError"}]}` —— 老代码只看 `r.ok`，
     * 于是 TK27/TK28 这种端口完全不通的死号在界面上显示「通了，但没读到 IP」并计入绿色，
     * 一页 35 条全绿，老板以为节点都活着（实际两条 SK5 已经死了），
     * 白跑两轮批量登录。现在没 IP 一律判不通。
     */
    if (r?.ok && r.ip) {
      ipInfo[env] = [r.ip, r.place].filter(Boolean).join(' · ') || r.ip;
      ipOk[env] = true;
      ipWarn[env] = (Array.isArray(r.warnings) ? r.warnings[0] : '') || '';
      ipLastOk[env] = Date.now();
      saveLastOk();
    } else if (r?.ok) {
      ipInfo[env] = '不通：探活没读到出口 IP（代理被重置或节点已死）';
      ipOk[env] = false;
      ipWarn[env] = '';
    } else {
      ipInfo[env] = `不通：${r?.message || '未知原因'}`;
      ipOk[env] = false;
      ipWarn[env] = '';
    }
  } catch (err) {
    ipInfo[env] = `不通：${err?.message || err}`;
    ipOk[env] = false;
    ipWarn[env] = '';
  } finally {
    probing.value.delete(env);
  }
}

async function probeAll() {
  if (!hasIpc || !serviceOk.value) return;
  const list = envs.value.filter((e) => e.port && !probing.value.has(e.env));
  if (!list.length) return;
  ipProbing.value = list.length;
  let cursor = 0;
  const worker = async () => {
    while (cursor < list.length) {
      const e = list[cursor++];
      await probeOne(e);
      ipProbing.value = Math.max(0, ipProbing.value - 1);
    }
  };
  await Promise.all(Array.from({ length: Math.min(PROBE_BATCH, list.length) }, worker));
  ipProbing.value = 0;
  saveProbeReport(list);
  /**
   * 2026-12-12 改：原来只数 `=== false` 的，其余全当通 ——
   * 探活没跑出结果（undefined）也叫「35 条全部通」，这就是假绿。
   * 现在三分：通 / 不通 / 没结果，后两者都标红提示。
   */
  const okCount = list.filter((e) => ipOk[e.env] === true).length;
  const bad = list.filter((e) => ipOk[e.env] === false).length;
  const unknown = list.length - okCount - bad;
  say(
    bad || unknown
      ? `出口探活完成：通 ${okCount} / 不通 ${bad} / 没测出结果 ${unknown}（共 ${list.length}）—— 红的去「SK5」页查凭据或到期日，没结果的再点一次`
      : `出口探活完成：${list.length} 条全部通`,
    bad || unknown ? 'err' : 'ok',
  );
}

/**
 * 把这次探活结果留一份快照给首页（2026-12-06「首页加环境健康卡」）。
 * 首页不自己再探一遍：那是 17 条 × 单条 90s 的出口请求，进一次首页就全打一遍纯属浪费，
 * 还会让同一批 IP 反复出现特征。环境页探完，首页读这份快照即可。
 */
function saveProbeReport(list) {
  try {
    const bad = list
      .filter((e) => ipOk[e.env] === false)
      .map((e) => ({ env: e.env, text: ipInfo[e.env] || '', lastOk: ipLastOk[e.env] || 0 }));
    localStorage.setItem('xnowpost.ip-probe', JSON.stringify({
      at: Date.now(),
      total: list.length,
      ok: list.length - bad.length,
      bad,
    }));
  } catch { /* 存储被禁：首页会显示「还没有探活记录」，不影响功能 */ }
}

/** 「最后成功 12-05 22:14」；从没通过就明说，别留空白让人以为是加载中 */
function lastOkText(env) {
  const t = ipLastOk[env];
  if (!t) return '从未测通';
  const d = new Date(t);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

onMounted(async () => {
  await refresh();
  // 不 await：探完要几十秒，不能让页面空着等它
  probeAll();
  // 环境会被用户手动开关、也会被定时任务开关，界面必须自己跟着变（同账号页的道理）
  timer = setInterval(() => {
    if (document.visibilityState !== 'visible') return;
    if (Object.keys(busy).length) return;
    refresh();
  }, 8000);
});

onBeforeUnmount(() => {
  if (timer) clearInterval(timer);
});
</script>

<style scoped>
.envs-page {
  display: flex;
  flex-direction: column;
  gap: var(--sp-4);
}

/* ── 页头：标题 / tab / 两个按钮一行放完，窄了才让 .x-sub 省略 ── */
.x-head {
  flex-wrap: nowrap;
  padding-bottom: 0;
}
.x-head h1,
.x-head .x-tabs,
.x-head > button {
  flex: 0 0 auto;
  white-space: nowrap;
}
.x-head .x-sub {
  flex: 0 1 auto;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.x-head .x-spacer {
  flex: 1 1 auto;
  min-width: 8px;
}

/* ── 顶部四个指标 ── */
.stat-row {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: var(--sp-3);
}

/* ── 提示条：文案占满，操作按钮靠右 ── */
.tip-body {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: var(--sp-3);
}
.tip-body > span {
  flex: 1;
  min-width: 0;
}
.tip-body > .x-btn,
.tip-body > .x-mini {
  flex: 0 0 auto;
}
/* 「已就绪」用成功色，其余走默认蓝 */
.x-tip.tip-ok {
  background: var(--ok-soft);
  border-color: var(--ok-line);
  color: var(--text);
}
.x-tip.tip-ok svg { stroke: var(--ok); }

/* ── 列表卡 ── */
.list-card .x-card-head { flex-wrap: wrap; row-gap: 6px; }
.list-card .x-card-head h2,
.list-card .x-card-head .x-ic,
.list-card .x-card-head .x-hint,
.list-card .x-card-head .x-tag {
  flex: 0 0 auto;
  white-space: nowrap;
}

/* 七列 + 出口 IP / 操作列都不换行，窄窗口下要能横向拖，别被卡片裁掉 */
.env-wrap { overflow-x: auto; }
.env-table { min-width: 900px; }
/* 表头背景、行高、hover 全交给全局 .x-card thead th / tbody td，这里只管不换行与对齐 */
.env-table td { white-space: nowrap; }
.env-table .c-env b {
  font-weight: 600;
  letter-spacing: 0.2px;
  color: var(--text);
}
.env-table .c-env .eng { margin-left: 6px; }
.env-table .c-acc .plat { margin-left: 6px; }
.env-table .c-acc .x-dot { margin-left: 6px; }
.env-table .c-port .x-tag { margin-left: 6px; }
.env-table .c-ops {
  text-align: right;
  white-space: nowrap;
}
.env-table .c-ops .x-mini + .x-mini { margin-left: 6px; }
.env-table .c-ops .x-mini.ico {
  padding: 0 6px;
}
.env-table .c-tz,
.env-table .c-login,
.env-table .c-state {
  white-space: nowrap;
}

.mono {
  font-family: var(--font-mono);
  font-size: var(--fs-subhead);
}
.muted { color: var(--text-3); }
.ip-line {
  margin-top: 2px;
  font-size: var(--fs-footnote);
  color: var(--text-3);
  font-family: var(--font-mono);
  white-space: nowrap;
}
/* 出口探不通（2026-12-06）：IP 和「最后成功 …」一起标红，一眼能从几十行里挑出来 */
.ip-bad { color: var(--danger); }

/* 表格底部的说明条：和图/表之间留一点距离 */
.card-tip { margin: 8px 16px 14px; }

/* 只读提示框（「自动分配一条空闲的」）—— 看着像输入框但不让改，避免用户以为能填端口 */
.port-auto {
  color: var(--text-3);
  cursor: default;
  user-select: none;
}

/* ── 右侧抽屉里的字段行 ── */
.fld {
  display: flex;
  flex-direction: column;
  gap: var(--sp-1);
  min-width: 0;
}
.hint-line {
  margin: 0;
  font-size: var(--fs-footnote);
  line-height: 1.5;
  color: var(--text-3);
}
.x-drawer .x-field {
  grid-template-columns: 92px minmax(0, 1fr);
  align-items: start;
  padding: 10px 0;
}
.x-drawer .x-field .x-select { width: 100%; }
.x-drawer .x-modal-body .x-tip { margin-bottom: var(--sp-3); }
.x-modal-head .x-spacer { flex: 1; }

/* ── 遮罩：纯黑 62%，不用玻璃模糊 ── */
.mask {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.62);
  display: flex;
  justify-content: flex-end;
  z-index: 60;
}

@media (max-width: 1000px) {
  .stat-row { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
</style>
