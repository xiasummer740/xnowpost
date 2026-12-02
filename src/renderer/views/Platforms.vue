<template>
  <div class="page">
    <div class="x-head">
      <h1>平台</h1>
      <span class="x-sub">
        一个平台一张卡：能采什么、能不能自动发、还差什么，都写在这。
      </span>
      <span class="x-spacer"></span>
      <button class="x-btn ghost" :disabled="loading" @click="reload">
        <svg viewBox="0 0 24 24"><path d="M20 11a8 8 0 1 0-2.3 5.7" /><path d="M20 5v6h-6" /></svg>
        刷新
      </button>
    </div>

    <!-- 平台卡矩阵：所有已注册平台都画出来（没账号的也画，否则用户不知道有这个平台） -->
    <div class="pl-grid">
      <button
        v-for="p in platformCards"
        :key="p.key"
        class="pl-card"
        :class="{ active: active === p.key, empty: !p.accounts }"
        @click="active = p.key"
      >
        <span class="pl-emoji" :style="{ background: softBg(p.color) }">{{ p.emoji }}</span>
        <span class="pl-main">
          <span class="pl-name">
            {{ p.name }}
            <span v-if="p.accounts" class="pl-count">{{ p.accounts }} 个号</span>
            <span v-else class="pl-count none">还没有号</span>
          </span>
          <span class="pl-caps">
            <span
              v-for="c in capKeys" :key="c"
              class="cap" :class="p.caps[c] ? 'on' : 'off'"
              :title="p.caps[c] ? CAP_LABELS[c].on : CAP_LABELS[c].off"
            >{{ p.caps[c] ? '✓' : '✕' }} {{ shortCap[c] }}</span>
          </span>
        </span>
      </button>
    </div>

    <!-- ===== 选中平台的工作台 ===== -->
    <div v-if="cur" class="x-card work">
      <div class="x-card-head">
        <span class="x-ic" :style="{ color: cur.color }">{{ cur.emoji }}</span>
        <h2>{{ cur.name }}</h2>
        <span class="x-hint">{{ capsSummary(cur.key) }}</span>
        <span class="x-spacer"></span>
        <a v-if="cur.site" class="site-link" :href="cur.site" @click.prevent="openSite(cur.site)">
          {{ cur.site.replace(/^https?:\/\//, '') }} ↗
        </a>
        <button
          class="x-btn primary"
          :disabled="running || !curAccountNames.length"
          :title="curAccountNames.length ? '只采「' + cur.name + '」这一批号' : '这个平台还没有账号'"
          @click="collectPlatform"
        >
          <svg viewBox="0 0 24 24"><path d="M12 3v10" /><path d="m8 9 4 4 4-4" /><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" /></svg>
          {{ running ? '采集中…' : `采集这 ${curAccountNames.length} 个号` }}
        </button>
        <button v-if="running" class="x-btn ghost danger" @click="stopCollect">取消</button>
      </div>

      <div class="x-card-body">
        <p v-if="msg" class="pl-msg" :class="msgKind">{{ msg }}</p>

        <!-- 能力矩阵：能做什么 / 差什么，一眼看清 -->
        <div class="cap-matrix">
          <div v-for="c in capKeys" :key="c" class="cap-row" :class="cur.caps[c] ? 'on' : 'off'">
            <span class="cap-mark">{{ cur.caps[c] ? '✓' : '✕' }}</span>
            <span class="cap-name">{{ CAP_LABELS[c].on.replace('未接', '') }}</span>
            <span class="cap-state">{{ cur.caps[c] ? '已接通' : '未接通' }}</span>
          </div>
        </div>

        <!-- 发布演练：新接通的平台（尤其 Ins，选择器还没在真号上校准过）先走一遍演练，
             它真的会把浏览器开起来、上传、填文案，走到「点发布」之前停下 —— 什么都不发。 -->
        <div v-if="cur.caps.publish && curAccounts.length" class="pub-bar">
          <button class="x-mini hi" :disabled="dryRunning || running" @click="runDryPublish"
                  :title="'用 ' + (dryTargetLabel || '这个平台的号') + ' 走一遍完整发布流程，但不点最后那下'">
            {{ dryRunning ? '演练中…' : '🧪 演练发布（不真发）' }}
          </button>
          <span class="pub-hint">
            会开环境、上传、填文案，走到「点发布」之前停下。第一次用新平台先点这个 ——
            流程通了再真发；卡住会在「日志」页写明卡在哪一步、当时页面上有哪些按钮。
          </span>
        </div>
        <p v-if="dryMsg" class="pl-msg" :class="dryKind">{{ dryMsg }}</p>

        <!-- 账号表：这个平台的号 + 今天的采集结果 -->
        <!-- 2026-12-01 审查 P0-3：加号必须**常驻**。老实现只在「这个平台 0 个号」时才给按钮，
             想加第 2 个号时界面上找不到入口 —— 「随时加号」这条路直接断了。 -->
        <div v-if="curAccounts.length" class="add-bar">
          <button class="x-btn primary pe-add-btn" :disabled="adding || !nextEnvName" @click="addAccount()">
            {{ adding ? '正在新建环境…' : `+ 加号：新建 ${nextEnvName} 并绑到 ${cur.name}` }}
          </button>
          <span class="add-hint">
            从 SK5 台账挑一条空闲出口建环境（没有空闲 SK5 会直接拦下，不会让两个号共用出口）。
            建好后去「账号」页点「登录」。
          </span>
        </div>
        <div v-if="curAccounts.length" class="acc-list">
          <div class="acc-row head">
            <span>账号</span><span>环境</span><span>用户名</span><span>登录态</span>
            <span class="num">粉丝</span><span class="num">今日</span><span></span>
          </div>
          <div v-for="a in displayRows" :key="a.env" class="acc-row">
            <span class="mono">{{ a.accountName || '—' }}</span>
            <span class="mono">{{ a.env }}</span>
            <span class="mono">{{ a.username ? '@' + a.username.replace(/^@/, '') : '—' }}</span>
            <span>
              <i class="x-dot" :class="a.loggedIn ? 'ok' : 'warn'"></i>
              {{ a.running ? '运行中' : a.loggedIn ? '已登录' : (a.exists ? '需登录' : '环境不存在') }}
            </span>
            <span class="num">{{ a.today.followers ?? '—' }}</span>
            <span class="num" :title="a.todayHint">
              <template v-if="a.today.count">{{ a.today.count }} 项</template>
              <span v-else class="muted">没采到</span>
            </span>
            <span class="ops">
              <button
                class="x-mini"
                :disabled="running || !a.exists"
                :title="a.exists ? `只采 ${a.accountName || a.env} 这一个号` : '这个号没有对应的指纹环境，先去「环境」建一个'"
                @click="collectOne(a)"
              >{{ picking === a.env ? '采集中…' : '采集' }}</button>
            </span>
          </div>
        </div>

        <!-- 没账号：**先给一键添加**，手工步骤收进折叠里 -->
        <div v-else class="pl-empty">
          <p class="pe-title">这个平台还没有账号</p>

          <!-- 一键添加（2026-11-15）：自动建环境 + 分配独立端口 + 绑平台 -->
          <div class="pe-add">
            <button
              class="x-btn primary pe-add-btn"
              :disabled="adding || !nextEnvName"
              @click="addAccount()"
            >
              {{ adding ? '正在新建环境…' : `一键添加 ${nextEnvName} 并新建环境` }}
            </button>
            <p class="pe-hint pe-add-hint">
              会自动完成三件事：① 在浏览器内核建环境 <code>{{ nextEnvName }}</code>
              （从 SK5 台账挑一条空闲出口，不会和现有 {{ accounts.length }} 个环境撞）
              ② 时区/locale 设成和别的一致 ③ 把它绑到「{{ cur.name }}」平台。<br />
              没有空闲 SK5 会被直接拦下 —— 绝不让两个号共用同一个出口。<br />
              建好之后：<b>去「账号」页找到 {{ nextEnvName }}，点「登录」，在弹出的浏览器里登录 {{ cur.name }}</b>。
            </p>
          </div>

          <details class="pe-manual">
            <summary>想手工建环境？点开看步骤</summary>
            <ol class="pe-steps">
              <li>去「环境」建一个指纹环境（比如 <code>{{ nextEnvName || cur.key.toUpperCase() + '01' }}</code>），在里面登录 {{ cur.name }}</li>
              <li>去「账号」把环境和平台对上：账号的 <code>platform</code> 填 <code>{{ cur.key }}</code>，
                用户名填你在 {{ cur.name }} 的 handle（采集靠它打开你的主页）</li>
              <li>回到这一页点「采集这 N 个号」</li>
            </ol>
            <p class="pe-hint">加好之后这个平台会自己出现在上面的卡里，不用改代码。</p>
          </details>
        </div>

        <!-- 平台说明 -->
        <div class="pl-notes">
          <h3>采集口径</h3>
          <p>{{ cur.collectSource }}</p>
          <h3>登录</h3>
          <p>{{ cur.login }}</p>
          <h3>注意事项</h3>
          <ul>
            <li v-for="(n, i) in cur.notes" :key="'n' + i">{{ n }}</li>
          </ul>
          <template v-if="cur.todo && cur.todo.length">
            <h3>还差什么（没接的部分）</h3>
            <ul class="todo">
              <li v-for="(t, i) in cur.todo" :key="'t' + i">{{ t }}</li>
            </ul>
          </template>
        </div>
      </div>
    </div>

    <p class="pl-foot">
      加一个新平台 = 在 <code>src/renderer/platforms.js</code> 加一条定义 + 写一个
      <code>src/collector/scrapers/&lt;key&gt;.js</code> 并注册进 <code>SCRAPERS</code>。
      要自动发布再加 <code>src/publisher/&lt;key&gt;.js</code>，页面不用改。
    </p>
  </div>
</template>

<script setup>
import { ref, computed, onMounted } from 'vue'
import { PLATFORMS, CAP_LABELS, platformOf, allPlatforms, capsSummary, ENV_PREFIX } from '../platforms.js'

const loading = ref(true)
const accounts = ref([])      // accounts:list 的 list（现在带 platform / accountName）
const todayStats = ref({})    // report:daily(今天) 的 accounts[accName][platform].stats
const active = ref('tiktok')
const running = ref(false)
const picking = ref('')
const msg = ref('')
const msgKind = ref('info')

// 能力徽章只画这四个（profile 同步是附加项，放能力矩阵里细看）
const capKeys = ['collect', 'publish', 'warmup', 'generate']
const shortCap = { collect: '采', publish: '发', warmup: '养', generate: '生' }

function softBg(hex) {
  // 平台色只作为"这是哪个平台"的提示，做成低透明底色，不抢状态色
  const h = String(hex || '#64748b').replace('#', '')
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16)
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255
  return `rgba(${r}, ${g}, ${b}, 0.16)`
}

/** 每张平台卡：定义 + 这个平台有几个号 */
const platformCards = computed(() => allPlatforms().map((p) => ({
  ...p,
  accounts: accounts.value.filter((a) => a.platform === p.key).length,
})))

const cur = computed(() => platformOf(active.value))
const curAccounts = computed(() => accounts.value.filter((a) => a.platform === cur.value.key))
/** 能拿去采集的账号名（没有环境/没绑定账号的排除，否则 collector 会报"未配置浏览器环境"） */
const curAccountNames = computed(() =>
  curAccounts.value.filter((a) => a.accountName && a.exists).map((a) => a.accountName))

/** 每个号今天采到了几项（从日报数据里数，不猜） */
function todayOf(accName) {
  const byPlat = todayStats.value[accName] || {}
  const pd = byPlat[cur.value.key] || Object.values(byPlat)[0] || null
  const stats = (pd && pd.stats) || {}
  const keys = Object.keys(stats)
  return {
    count: keys.length,
    followers: typeof stats.followers === 'number' ? stats.followers : null,
    stats,
  }
}

const curRows = computed(() => curAccounts.value.map((a) => {
  const t = todayOf(a.accountName || a.env)
  return {
    ...a,
    today: t,
    todayHint: t.count ? Object.entries(t.stats).map(([k, v]) => `${k}=${v}`).join('  ') : '今天这个号还没有采集数据',
  }
}))
// 表格里用 curRows（带 today），模板里 curAccounts 只用来判空
const displayRows = computed(() => curRows.value)

async function loadAccounts() {
  // 2026-12-01：浏览器里预览（无 preload 桥）时直接返回空，别抛 undefined 报错
  if (!window.xnowpost || typeof window.xnowpost.listAccounts !== 'function') {
    accounts.value = []
    return
  }
  const r = await window.xnowpost.listAccounts()
  accounts.value = (r && r.list) || []
}

async function loadToday() {
  try {
    if (!window.xnowpost || typeof window.xnowpost.getDailyReport !== 'function') {
      todayStats.value = {}
      return
    }
    const d = await window.xnowpost.getDailyReport('')
    todayStats.value = (d && d.accounts) || {}
  } catch (_) {
    todayStats.value = {}
  }
}

async function reload() {
  loading.value = true
  try {
    await Promise.all([loadAccounts(), loadToday()])
  } finally {
    loading.value = false
  }
}

function openSite(url) {
  if (url) window.xnowpost.openExternal(url)
}

/* ────────────────────────────────────────────────────────────────
 * 一键添加账号（2026-11-15 祥哥要求）
 *
 * 「这个页面能直接添加账号，自动按顺序带入 YT01 确认环境名，自动新建环境，
 *   然后我可以直接在账号页运行登陆账号」
 *
 * 主进程 `platforms:addAccount` 一次做完：
 *   算下一个环境名（补最小空号）→ 分配没人用的中继端口 → 新建浏览器内核环境
 *   → 设时区/locale → 写进 user.json 的 accounts
 * 前端只负责显示结果并把用户引到「账号」页点登录。
 * ──────────────────────────────────────────────────────────────── */

const adding = ref(false)
/**
 * 各平台的环境名前缀（必须和后端 platforms:addAccount 里的 PREFIX 一致）。
 * 2026-11-15：搬到 `renderer/platforms.js` 的 ENV_PREFIX —— 这页和「浏览器环境」页共用一份，
 * 以前两边各写一份，加 YouTube 时只改了一处。
 */

/** 下一个会被分配的环境名（补最小空号 —— 删了 YT01 下次还发 YT01） */
const nextEnvName = computed(() => {
  const prefix = ENV_PREFIX[cur.value.key]
  if (!prefix) return ''
  const used = new Set(
    accounts.value.map((a) => String(a.env || a.bitEnvId || '').toUpperCase()).filter(Boolean),
  )
  let n = 1
  while (used.has(prefix + String(n).padStart(2, '0'))) n += 1
  return prefix + String(n).padStart(2, '0')
})

async function addAccount() {
  if (adding.value) return
  const api = window.xnowpost
  if (!api || typeof api.addPlatformAccount !== 'function') {
    msg.value = '当前版本不支持一键添加，请更新应用后再试'
    msgKind.value = 'warn'
    return
  }
  adding.value = true
  msg.value = ''
  try {
    const r = await api.addPlatformAccount({ platform: cur.value.key })
    if (r && r.ok) {
      msg.value = `✅ 已新建环境 ${r.env}（代理端口 ${r.port}）—— 去「账号」页找到它，点「登录」即可`
      msgKind.value = 'ok'
      await reload()
    } else {
      msg.value = `新建失败：${r?.message || '未知原因'}`
      msgKind.value = 'err'
    }
  } catch (e) {
    msg.value = `新建异常：${String(e.message || e)}`
    msgKind.value = 'err'
  } finally {
    adding.value = false
  }
}

async function collectPlatform() {
  const names = [...curAccountNames.value]
  if (!names.length) return
  await runCollect(names, `这 ${names.length} 个号`)
}

async function collectOne(a) {
  if (!a.accountName) {
    msgKind.value = 'err'
    msg.value = `环境 ${a.env} 没有绑定账号名，采集器不知道要采谁。去「账号」页把它和账号对上。`
    return
  }
  picking.value = a.env
  await runCollect([a.accountName], a.accountName)
  picking.value = ''
}

async function runCollect(names, label) {
  if (running.value) return
  if (typeof window.xnowpost?.runCollect !== 'function') {
    msgKind.value = 'err'
    msg.value = '❌ 当前版本没有接上采集接口（preload 里缺 runCollect），请重新安装'
    return
  }
  running.value = true
  msgKind.value = 'info'
  msg.value = `正在采集 ${label}（${cur.value.name}）…逐个开环境，约 30–60 秒一个，别关应用`
  try {
    // 必须传纯数组：Vue 响应式代理直接送 IPC 会抛 could not be cloned
    const r = await window.xnowpost.runCollect([...names].map(String))
    if (r && r.ok) {
      msgKind.value = 'ok'
      msg.value = `✅ ${cur.value.name} 采集完成，正在刷新…`
      await reload()
      msg.value = `✅ ${cur.value.name} 采集完成`
    } else {
      msgKind.value = 'err'
      msg.value = `❌ 采集失败：${(r && r.message) || '未知原因'}（详见「日志」页）`
    }
  } catch (e) {
    msgKind.value = 'err'
    msg.value = `❌ 采集没能启动：${e && e.message ? e.message : e}`
  } finally {
    running.value = false
  }
}

async function stopCollect() {
  try {
    const r = await window.xnowpost.cancelCollect()
    msgKind.value = 'warn'
    msg.value = (r && r.message) || '已取消'
  } catch (e) {
    msgKind.value = 'err'
    msg.value = `取消失败：${e && e.message ? e.message : e}`
  }
}

/* ── 演练发布 ──────────────────────────────────────────
   为什么只给「演练」不给「真发」：这一页是**平台总览**，不是发布台。
   真发要选具体内容、要确认发到哪个号 —— 那些在首页的发布流程里做。
   这里提供的是"这个平台的自动化到底通不通"的那一下验证。 */
const dryRunning = ref(false)
const dryMsg = ref('')
const dryKind = ref('info')
const dryTarget = computed(() =>
  curAccounts.value.find((a) => a.accountName && a.exists) || null)
const dryTargetLabel = computed(() => {
  const t = dryTarget.value
  return t ? `账号 ${t.accountName}（${t.env}）` : ''
})

async function runDryPublish() {
  if (dryRunning.value) return
  const target = dryTarget.value
  if (!target) {
    dryKind.value = 'err'
    dryMsg.value = '这个平台还没有可用账号（要绑定环境），先按上面三步加一个。'
    return
  }
  if (typeof window.xnowpost?.runPublish !== 'function') {
    dryKind.value = 'err'
    dryMsg.value = '❌ 当前版本没有接上发布接口（preload 里缺 runPublish），请重新安装'
    return
  }
  dryRunning.value = true
  dryKind.value = 'info'
  dryMsg.value = `正在用 ${dryTargetLabel.value} 演练 ${cur.value.name} 发布…（会开浏览器、上传、填文案，走到点发布前停下）`
  try {
    const r = await window.xnowpost.runPublish({
      account: target.accountName,
      platform: cur.value.key,
      dryRun: true,
      maxCount: 1,
    })
    if (r && r.ok) {
      dryKind.value = 'ok'
      dryMsg.value = `✅ 演练通过：${cur.value.name} 的发布流程能走到底（没真发）。` +
        '要正式发就回首页走正常发布流程；要在真号上校准选择器，跑 scripts/_probe-ins-create.mjs。'
    } else {
      dryKind.value = 'err'
      dryMsg.value = `❌ 演练没走通：${(r && r.message) || '未知原因'}。` +
        '具体卡在哪一步、当时页面上有哪些按钮，都在「日志」页里（搜 ins-stuck）。'
    }
  } catch (e) {
    dryKind.value = 'err'
    dryMsg.value = `❌ 演练没能启动：${e && e.message ? e.message : e}`
  } finally {
    dryRunning.value = false
  }
}

onMounted(reload)
</script>

<style scoped>
.page { padding: 0 0 24px; }

/* ── 平台卡矩阵 ── */
.pl-grid {
  display: grid; grid-template-columns: repeat(auto-fill, minmax(232px, 1fr));
  gap: 10px; margin: 14px 0 18px;
}
.pl-card {
  display: flex; align-items: center; gap: 10px; text-align: left;
  padding: 12px 13px; border-radius: var(--r-sm);
  background: var(--bg2); border: 1px solid var(--stroke);
  cursor: pointer; transition: border-color .15s, background .15s;
  font: inherit; color: var(--text);
}
.pl-card:hover { border-color: var(--stroke-2); background: var(--bg3); }
.pl-card.active { border-color: var(--brand-line); background: var(--brand-soft); }
.pl-card.empty { opacity: .72; }
.pl-emoji {
  flex: 0 0 36px; width: 36px; height: 36px; border-radius: 9px;
  display: grid; place-items: center; font-size: 18px;
}
.pl-main { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
.pl-name { font-weight: 600; font-size: 13.5px; display: flex; align-items: baseline; gap: 8px; }
.pl-count { font-size: 11.5px; color: var(--text-2); font-weight: 400; }
.pl-count.none { color: var(--text-3); }
.pl-caps { display: flex; gap: 5px; flex-wrap: wrap; }
.cap {
  font-size: 10.5px; padding: 1px 6px; border-radius: 999px;
  border: 1px solid var(--stroke); color: var(--text-3);
}
.cap.on { color: var(--ok); border-color: rgba(45, 212, 167, .35); background: var(--ok-soft); }
.cap.off { color: var(--text-3); }

/* ── 工作台 ── */
.work { margin-top: 4px; }
.site-link { font-size: 12px; color: var(--text-2); margin-right: 10px; text-decoration: none; }
.site-link:hover { color: var(--brand); }
.pl-msg {
  margin: 0 0 12px; padding: 7px 11px; border-radius: 7px; font-size: 12.5px;
  border: 1px solid var(--stroke); background: var(--bg1); color: var(--text-2);
}
.pl-msg.ok { color: var(--ok); border-color: rgba(45, 212, 167, .35); }
.pl-msg.err { color: var(--danger); border-color: rgba(240, 81, 78, .35); }
.pl-msg.warn { color: var(--warn); border-color: rgba(245, 165, 36, .35); }

.cap-matrix {
  display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 8px; margin-bottom: 16px;
}
.cap-row {
  display: flex; align-items: center; gap: 7px; font-size: 12px;
  padding: 7px 10px; border-radius: 7px; border: 1px solid var(--stroke); background: var(--bg1);
}
.cap-row.on { border-color: rgba(45, 212, 167, .3); }
.cap-row.off { opacity: .78; }
.cap-mark { font-weight: 700; width: 12px; }
.cap-row.on .cap-mark { color: var(--ok); }
.cap-row.off .cap-mark { color: var(--text-3); }
.cap-name { color: var(--text); }
.cap-state { margin-left: auto; font-size: 11px; color: var(--text-3); }

/* ── 发布演练条 ── */
.pub-bar {
  display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
  padding: 9px 12px; margin-bottom: 14px; border-radius: 7px;
  border: 1px solid var(--stroke); background: var(--bg1);
}
.pub-hint { font-size: 11.5px; color: var(--text-3); line-height: 1.6; flex: 1 1 320px; }

/* ── 账号表 ── */
.acc-list { border: 1px solid var(--stroke); border-radius: var(--r-sm); overflow: hidden; margin-bottom: 16px; }
.acc-row {
  display: grid;
  grid-template-columns: 72px 84px minmax(120px, 1fr) 110px 72px 76px 74px;
  align-items: center; gap: 8px; padding: 8px 11px; font-size: 12.5px;
  border-bottom: 1px solid var(--stroke);
}
.acc-row:last-child { border-bottom: 0; }
.acc-row.head {
  color: var(--text-3); font-size: 11.5px; background: var(--bg1);
  border-bottom: 1px solid var(--stroke-2);
}
.acc-row:not(.head):hover { background: var(--bg3); }
.acc-row .num { text-align: right; font-variant-numeric: tabular-nums; }
.acc-row .mono { font-family: var(--font-mono); }
.acc-row .muted { color: var(--text-3); }
.acc-row .ops { text-align: right; }

/* ── 空态 ── */
.pl-empty { border: 1px dashed var(--stroke-2); border-radius: var(--r-sm); padding: 16px 18px; margin-bottom: 16px; }
.pe-title { margin: 0 0 10px; font-weight: 600; font-size: 13px; }
.pe-steps { margin: 0 0 10px; padding-left: 20px; color: var(--text-2); font-size: 12.5px; line-height: 1.85; }
.pe-steps code, .pl-foot code { font-family: var(--font-mono); font-size: 11.5px; padding: 1px 5px; border-radius: 4px; background: var(--bg3); color: var(--brand); }
.pe-hint { margin: 0; color: var(--text-3); font-size: 12px; }

/* ── 平台说明 ── */
.pl-notes { font-size: 12.5px; color: var(--text-2); line-height: 1.8; }
.pl-notes h3 { margin: 12px 0 4px; font-size: 12.5px; color: var(--text); font-weight: 600; }
.pl-notes h3:first-child { margin-top: 0; }
.pl-notes p { margin: 0; }
.pl-notes ul { margin: 0; padding-left: 18px; }
.pl-notes li { margin: 2px 0; }
.pl-notes ul.todo li { color: var(--warn); }
.pl-foot { margin: 16px 0 0; font-size: 12px; color: var(--text-3); line-height: 1.9; }

/* ── 一键添加账号（2026-11-15）── */
/* 2026-12-01：账号表上方的常驻加号条（P0-3）—— 有号也要能继续加 */
.add-bar {
  display: flex; align-items: center; gap: 12px; flex-wrap: wrap;
  margin: 0 0 10px;
  padding: 10px 12px;
  border-radius: 10px;
  background: color-mix(in srgb, var(--brand) 6%, transparent);
  border: 1px solid color-mix(in srgb, var(--brand) 20%, transparent);
}
.add-bar .pe-add-btn { width: auto; }
.add-hint { color: var(--text-3); font-size: 12px; line-height: 1.6; flex: 1; min-width: 220px; }
.pe-add {
  margin: 10px 0 12px;
  padding: 12px 14px;
  border-radius: 10px;
  background: color-mix(in srgb, var(--brand) 7%, transparent);
  border: 1px solid color-mix(in srgb, var(--brand) 22%, transparent);
}
.pe-add-btn { width: 100%; justify-content: center; }
.pe-add-btn:disabled { opacity: .55; cursor: not-allowed; }
.pe-add-hint { margin: 9px 0 0; line-height: 1.65; }
.pe-add-hint code {
  padding: 1px 5px; border-radius: 4px;
  background: var(--bg3); border: 1px solid var(--stroke);
  font-variant-numeric: tabular-nums;
}
.pe-manual { margin-top: 10px; }
.pe-manual > summary {
  cursor: pointer; font-size: 12px; color: var(--text-3);
  padding: 4px 0; user-select: none;
}
.pe-manual > summary:hover { color: var(--brand); }
</style>
