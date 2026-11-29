<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>SK5 分配</h1>
        <p class="sub">
          一个环境一条 SOCKS5 出口。粘一批 → 自动识别几条 → 勾几个环境 → 确认，剩下的都归程序管。
        </p>
      </div>
      <div class="head-side">
        <!-- 与浏览器环境页同一个 tab 条（两页互相直达，路由不变） -->
        <div class="x-tabs">
          <router-link to="/envs" class="x-tab" :class="{ on: $route.path === '/envs' }">环境</router-link>
          <router-link to="/sk5" class="x-tab" :class="{ on: $route.path === '/sk5' }">代理分配</router-link>
        </div>
        <div class="head-tags">
          <span v-if="status.running" class="x-tag ok">内核运行中</span>
          <span v-else-if="status.configured" class="x-tag warn">内核未启动</span>
          <span v-else class="x-tag danger">未配置</span>
        </div>
      </div>
    </div>

    <!-- ① 粘清单 -->
    <section class="x-card">
      <div class="x-card-head">
        <span class="x-ic">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <rect x="4" y="3" width="16" height="18" rx="2" />
            <path d="M8 8h8M8 12h8M8 16h5" />
          </svg>
        </span>
        <h2>SK5 清单</h2>
        <div class="x-spacer"></div>
        <span class="x-tag" :class="effectiveCount ? 'ok' : 'mute'">
          {{ parsed.count ? `识别到 ${parsed.count} 条` : effectiveCount ? `已存 ${effectiveCount} 条清单` : '识别到 0 条' }}
        </span>
      </div>

      <div class="x-card-body">
        <div class="paste-block">
          <div class="paste-head">
            <span class="x-label">粘贴区</span>
            <span class="paste-hint">每行一条 · 分隔符随便：冒号 / 空格 / 逗号 / 竖线 / 斜杠 / 等号 都行，自动认账号密码</span>
          </div>
          <textarea
            v-model="text"
            class="x-input x-textarea mono-txt"
            rows="8"
            spellcheck="false"
            placeholder="socks5://user:pass@1.2.3.4:1080
1.2.3.4:1080:user:pass
5.6.7.8:1080:user:pass
9.9.9.9:1080"
          ></textarea>
          <div class="paste-actions">
            <span class="paste-note">
              {{
                parsed.count
                  ? `将${parsed.count} 条追加到清单末尾，已有 ${effectiveCount} 条与台账不动`
                  : '粘一段进来，自动识别条数'
              }}
            </span>
            <div class="x-spacer"></div>
            <button class="x-mini" type="button" :disabled="busy || !parsed.count" @click="clearText">清空</button>
            <button class="x-mini" type="button" :disabled="busy || !parsed.count" @click="saveList('replace')">
              替换全部
            </button>
            <button class="x-btn primary" type="button" :disabled="busy || !parsed.count" @click="saveList('merge')">
              {{ busy ? '处理中…' : `追加到清单${parsed.count ? `（${parsed.count} 条）` : ''}` }}
            </button>
          </div>
        </div>

        <!-- 已存清单：单条编辑 / 单条删除（index 与台账的联动规则在主进程，界面只管按钮） -->
        <div v-if="allNodes.length" class="list-block">
          <div class="list-head">
            <span class="x-label">已存清单</span>
            <span class="list-hint">改一条或删一条都会立刻重建内核；被环境占用的那一条不能删</span>
            <div class="x-spacer"></div>
            <span class="x-tag mute">{{ allNodes.length }} 条</span>
          </div>
          <!-- 到期提醒：只有「已过期 / 7 天内到期」才出现，说清是哪几条 -->
          <div v-if="expiryAlert" class="exp-alert" :class="expiryAlert.kind">
            <span class="exp-ic">{{ expiryAlert.icon }}</span>
            <span class="exp-txt">{{ expiryAlert.text }}</span>
          </div>
          <!-- 删除被拒 / 保存成功的提示：必须就近显示在清单上方，否则用户点了 × 看不出任何反应 -->
          <div v-if="msg" class="res-line" :class="msgKind">{{ msg }}</div>
          <!-- 批量条：勾了才出现。十几个一起买的节点到期日相同，逐条点不现实 -->
          <div v-if="selNodes.length" class="bulk-bar">
            <span class="bulk-count">已选 {{ selNodes.length }} 条</span>
            <button class="x-mini" type="button" :disabled="busy" @click="openBulkExpiry">设置到期日</button>
            <button class="x-mini" type="button" :disabled="busy" @click="bulkClearExpiry">清空到期日</button>
            <div class="x-spacer"></div>
            <button class="x-mini" type="button" :disabled="busy" @click="selNodes = []">取消选择</button>
          </div>
          <div class="node-table">
            <div class="nt-head">
              <span class="c-check">
                <input
                  type="checkbox"
                  :checked="allChecked"
                  :indeterminate.prop="selNodes.length > 0 && !allChecked"
                  title="全选 / 全不选"
                  @change="toggleAll"
                />
              </span>
              <span class="c-idx">#</span>
              <span class="c-addr">地址</span>
              <span class="c-auth">认证</span>
              <span class="c-exp">到期</span>
              <span class="c-own">占用</span>
              <span class="c-ops"></span>
            </div>
            <div
              class="nt-row"
              v-for="n in allNodes"
              :key="n.index"
              :class="{ 'is-expired': expOf(n.index).state === 'expired', 'is-picked': selSet.has(n.index) }"
            >
              <span class="c-check">
                <input
                  type="checkbox"
                  :checked="selSet.has(n.index)"
                  :title="`勾选第 ${n.index + 1} 条（可批量设到期日）`"
                  @change="toggleOne(n.index)"
                />
              </span>
              <span class="c-idx idx">#{{ n.index + 1 }}</span>
              <span class="c-addr mono addr">{{ n.host }}:{{ n.port }}</span>
              <span class="c-auth">
                <span class="x-tag mute">{{ n.hasAuth ? '有认证 ' + maskUser(n.user) : '免认证' }}</span>
              </span>
              <span class="c-exp">
                <button
                  class="exp-pill"
                  :class="expOf(n.index).state"
                  type="button"
                  :disabled="busy"
                  :title="expiryTitle(n)"
                  @click="openEdit(n)"
                >
                  <template v-if="expOf(n.index).state === 'none'">未设置</template>
                  <template v-else>
                    <span class="exp-date">{{ expOf(n.index).date }}</span>
                    <span class="exp-left">{{ expOf(n.index).text }}</span>
                  </template>
                </button>
              </span>
              <span class="c-own">
                <span v-if="usedBy(n.index)" class="x-tag ok">{{ usedBy(n.index) }}</span>
                <span v-else class="own-none">—</span>
              </span>
              <span class="c-ops">
                <button class="x-mini" type="button" :disabled="busy" title="编辑这一条的地址/端口/账号/密码/到期日" @click="openEdit(n)">
                  ✎
                </button>
                <button
                  class="x-mini danger"
                  type="button"
                  :disabled="busy"
                  :title="usedBy(n.index) ? `第 ${n.index + 1} 条被 ${usedBy(n.index)} 占用，不能删` : '从清单里删掉这一条'"
                  @click="askDelete(n)"
                >
                  ×
                </button>
              </span>
            </div>
          </div>
        </div>

        <div class="preview" v-if="parsed.nodes.length">
          <div class="prev-row" v-for="n in previewNodes" :key="n.index">
            <span class="idx">#{{ n.index + 1 }}</span>
            <span class="addr mono">{{ n.host }}:{{ n.port }}</span>
            <span class="x-tag mute">{{ n.hasAuth ? '有认证 ' + maskUser(n.user) : '免认证' }}</span>
          </div>
          <div class="prev-more" v-if="parsed.nodes.length > previewNodes.length">
            还有 {{ parsed.nodes.length - previewNodes.length }} 条，保存后完整显示
          </div>
        </div>

        <details v-if="parsed.rejected.length" class="rejected">
          <summary>有 {{ parsed.rejected.length }} 行没认出来（点开看原因）</summary>
          <div class="rj-row" v-for="r in parsed.rejected" :key="r.line">
            <span class="rp mono">第 {{ r.line }} 行</span>
            <span class="rt mono">{{ r.text }}</span>
            <span class="rr">{{ r.reason }}</span>
          </div>
        </details>

        <div v-if="backups.length" class="backup-row">
          <span class="bk-text">
            自动备份 {{ backups.length }} 份 · 最近 {{ fmtBackup(backups[0].mtime) }}（{{ backups[0].count }} 条）
          </span>
          <button class="x-mini" type="button" :disabled="busy || !backups[0].count" @click="restoreLatest">
            恢复
          </button>
        </div>
      </div>
    </section>

    <!-- ② 分配 -->
    <section class="x-card">
      <div class="x-card-head">
        <span class="x-ic">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M4 7h10M4 12h16M4 17h7" />
            <circle cx="18" cy="7" r="2" />
            <circle cx="13" cy="17" r="2" />
          </svg>
        </span>
        <h2>分到环境</h2>
        <span class="x-hint">按顺序分配 · 一个环境一条</span>
        <div class="x-spacer"></div>
        <span class="x-tag" :class="picked.length && picked.length <= effectiveCount ? 'ok' : 'mute'">
          已选 {{ picked.length }} / 清单 {{ effectiveCount }}
        </span>
      </div>

      <div class="x-card-body">
        <div v-if="!envs.length" class="x-empty">读不到环境列表（FoxProfile 后台没起来？）</div>
        <div v-else class="plat-groups">
          <div v-for="g in groupedEnvs" :key="g.key" class="plat-group">
            <div class="plat-head">
              <span class="plat-name">{{ g.label }}</span>
              <span class="x-tag mute">{{ g.envs.length }} 个环境</span>
              <button class="x-mini" type="button" :disabled="busy" @click="pickGroup(g.key)">全选本组</button>
            </div>
            <div class="env-grid">
              <label class="env-item" v-for="e in g.envs" :key="e.env">
                <input type="checkbox" :value="e.env" v-model="picked" />
                <span class="en">{{ e.env }}</span>
                <span class="ep mono" :title="e.proxy">{{ shortProxy(e.proxy) }}</span>
                <span v-if="slotOf(e.env)" class="x-tag ok">SK5 #{{ slotOf(e.env).nodeIndex + 1 }}</span>
                <span
                  v-else
                  class="x-tag danger"
                  title="这个环境不在台账里：xray 会把它兜底到 0 号节点，跟拿到 0 号的环境共用出口 IP"
                >未分配</span>
              </label>
            </div>
          </div>
        </div>

        <div class="x-actions row-actions">
          <button class="x-mini" type="button" :disabled="busy || !envs.length" @click="pickAll">全选</button>
          <button class="x-mini" type="button" :disabled="busy || !picked.length" @click="pickNone">清空选择</button>
          <button class="x-btn primary" type="button" :disabled="busy || !canAssign" @click="assign">
            {{ busy ? '分配中…' : `确认分配（${picked.length} 个环境）` }}
          </button>
        </div>

        <div v-if="picked.length > effectiveCount" class="res-line warn">
          清单只有 {{ effectiveCount }} 条，选中了 {{ picked.length }} 个环境 —— 一条环境一条出口，多出来的分不到。
        </div>
        <!-- 台账外的环境：台账表里看不出重复，但它们会跟 0 号环境共用出口 IP -->
        <div v-if="orphans.length" class="res-line err">
          <b>{{ orphans.length }} 个环境没用上 SK5：{{ orphanNames }}</b>（台账里没有它们）。
          xray 会把这些环境兜底到 <b>0 号节点</b>，跟拿到 0 号的环境共用同一个出口 IP ——
          台账看着没重复，重复就发生在这里。勾上它们重新分配即可；清单不够分就先补几条 SK5。
        </div>
        <div v-if="msg" class="res-line" :class="msgKind">{{ msg }}</div>

        <table v-if="rows.length" class="res-table">
          <thead>
            <tr><th>环境</th><th>平台</th><th>本地端口</th><th>用第几条 SK5</th><th>出口 IP</th><th>状态</th></tr>
          </thead>
          <tbody>
            <tr v-for="r in rows" :key="r.env">
              <td>{{ r.env }}</td>
              <td>{{ platformOfEnv(r.env) }}</td>
              <td class="mono">{{ r.port }}</td>
              <td class="mono">#{{ r.nodeIndex + 1 }} · {{ r.node.host }}:{{ r.node.port }}</td>
              <td class="mono">{{ r.exitIp || '—' }}</td>
              <td>
                <span v-if="r.error" class="x-tag danger">改代理失败</span>
                <span v-else-if="r.exitIp" class="x-tag ok">已独立出网</span>
                <span v-else class="x-tag warn">出口没测通</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <!-- ③ 台账 -->
    <section class="x-card">
      <div class="x-card-head">
        <span class="x-ic">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M4 5h16v14H4z" /><path d="M4 10h16M9 10v9" />
          </svg>
        </span>
        <h2>当前分配台账</h2>
        <div class="x-spacer"></div>
        <span class="x-tag mute">{{ slots.length }} 个环境</span>
        <span class="x-tag" :class="freeNodes.length ? 'ok' : 'warn'">
          池 {{ storedCount }} 条 · 已用 {{ slots.length }} · 闲置 {{ freeNodes.length }}
        </span>
        <button class="x-mini" type="button" :disabled="busy || !storedCount" @click="clearAll">清空清单与台账</button>
      </div>
      <div class="x-card-body">
        <div v-if="!slots.length" class="x-empty">还没有分配过。上面粘清单 → 勾环境 → 确认分配。</div>
        <table v-else class="res-table">
          <thead><tr><th>环境</th><th>平台</th><th>本地端口</th><th>SK5</th></tr></thead>
          <tbody>
            <tr v-for="s in sortedSlots" :key="s.env">
              <td>{{ s.env }}</td>
              <td>{{ platformOfEnv(s.env) }}</td>
              <td class="mono">{{ s.port }}</td>
              <td class="mono">#{{ s.nodeIndex + 1 }} · {{ storeNode(s.nodeIndex) }}</td>
            </tr>
          </tbody>
        </table>

        <div v-if="storedCount" class="pool-view">
          <div class="pool-head">闲置 {{ freeNodes.length }} 条</div>
          <div v-if="!freeNodes.length" class="x-empty">暂无闲置节点，要接新环境先补清单。</div>
          <div v-else class="pool-grid">
            <span v-for="n in freeNodes" :key="n.index" class="pool-item mono">
              #{{ n.index + 1 }} · {{ n.host }}:{{ n.port }}<template v-if="n.hasAuth"> · 有认证</template>
            </span>
          </div>
        </div>
      </div>
    </section>

    <!-- 单条编辑弹窗：四个输入框，端口在这里先校验一次（主进程还会再校验） -->
    <div v-if="editing" class="mask" @click.self="closeEdit">
      <div class="edit-modal">
        <div class="em-head">
          <h3>编辑第 {{ editing.index + 1 }} 条 SK5</h3>
          <button class="x-mini" type="button" @click="closeEdit">×</button>
        </div>
        <div class="em-body">
          <label class="em-row">
            <span>地址</span>
            <input v-model="editing.host" class="x-input mono" spellcheck="false" placeholder="1.2.3.4 或 proxy.example.com" />
          </label>
          <label class="em-row">
            <span>端口</span>
            <input v-model="editing.port" class="x-input mono" inputmode="numeric" placeholder="1080" />
          </label>
          <label class="em-row">
            <span>账号</span>
            <input v-model="editing.user" class="x-input mono" spellcheck="false" placeholder="留空 = 免认证" />
          </label>
          <label class="em-row">
            <span>密码</span>
            <input
              v-model="editing.pass"
              class="x-input mono"
              spellcheck="false"
              :placeholder="editing.hadAuth ? '留空 = 沿用原密码' : '留空 = 没有密码'"
            />
          </label>
          <label class="em-row">
            <span>到期日</span>
            <div class="em-exp">
              <input v-model="editing.expiresAt" class="x-input mono" type="date" :min="'2000-01-01'" />
              <button
                v-if="editing.expiresAt"
                class="x-mini"
                type="button"
                title="清空到期日（节点不再提示续费）"
                @click="editing.expiresAt = ''"
              >
                清空
              </button>
            </div>
            <span v-if="editingExpiryHint" class="em-exp-hint" :class="editingExpiryHint.state">
              {{ editingExpiryHint.text }}
            </span>
          </label>
          <div v-if="editError" class="res-line err">{{ editError }}</div>
          <p class="em-tip">
            序号 #{{ editing.index + 1 }} 不变，台账不动；这条已被环境占用的话，那个环境下次开浏览器才走新出口。
            账号留空 = 免认证（原密码一起清掉）。到期日留空 = 不提醒续费。
          </p>
        </div>
        <div class="em-foot">
          <div class="x-spacer"></div>
          <button class="x-mini" type="button" :disabled="busy" @click="closeEdit">取消</button>
          <button class="x-btn primary" type="button" :disabled="busy" @click="submitEdit">
            {{ busy ? '保存中…' : '保存' }}
          </button>
        </div>
      </div>
    </div>

    <!-- 批量设置到期日：十几个一起买的节点一次设完 -->
    <div v-if="bulkEditing" class="mask" @click.self="closeBulk">
      <div class="edit-modal">
        <div class="em-head">
          <h3>给选中的 {{ selNodes.length }} 条设到期日</h3>
          <button class="x-mini" type="button" @click="closeBulk">×</button>
        </div>
        <div class="em-body">
          <label class="em-row">
            <span>到期日</span>
            <div class="em-exp">
              <input v-model="bulkEditing.expiresAt" class="x-input mono" type="date" />
              <button class="x-mini" type="button" title="清空（不设到期日）" @click="bulkEditing.expiresAt = ''">
                清空
              </button>
            </div>
            <span v-if="bulkHint" class="em-exp-hint" :class="bulkHint.state">{{ bulkHint.text }}</span>
          </label>
          <div class="em-quick">
            <span class="em-quick-label">快捷：</span>
            <button class="x-mini" type="button" @click="setBulkQuick(30)">+30 天</button>
            <button class="x-mini" type="button" @click="setBulkQuick(90)">+90 天</button>
            <button class="x-mini" type="button" @click="setBulkQuick(180)">+180 天</button>
            <button class="x-mini" type="button" @click="setBulkQuick(365)">+1 年</button>
          </div>
          <div v-if="bulkError" class="res-line err">{{ bulkError }}</div>
          <p class="em-tip">
            只改这 {{ selNodes.length }} 条的到期日，地址/账号/密码一个字不动，台账也不动。
            出口配置不需要重建内核，保存后立刻生效。
          </p>
        </div>
        <div class="em-foot">
          <div class="x-spacer"></div>
          <button class="x-mini" type="button" :disabled="busy" @click="closeBulk">取消</button>
          <button class="x-btn primary" type="button" :disabled="busy" @click="submitBulkExpiry">
            {{ busy ? '保存中…' : `保存到 ${selNodes.length} 条` }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, onMounted, ref, watch } from 'vue';
// 到期日的判定口径与主进程共用一份纯函数（本地日历日做差、今天到期归最紧急档），
// 界面自己再写一套必然和「保存后的显示」对不上。
import { expiryState, summarizeExpiry } from '../../proxy/expiry.js';

/**
 * 本页用到的 IPC。
 *
 * ⚠️ 绝不能写成 `const api = window.xnowpost || {}`（原来就是这样，2026-11-29 修）：
 * 这行在**模块求值期**执行，Vite 的 chunk 可能在 preload 注入 `window.xnowpost` **之前**
 * 就被加载 → api 永远停在一个空对象上 → 下面所有 `typeof api.xxx === 'function'` 全是 false
 * → 静默跳过全部加载，页面长期显示「读不到环境列表 / 还没有分配过」。
 *
 * 实测证据（CDP）：主进程 `proxyStatus` 返回台账 15 条、16 个环境全在，
 * 但给 `window.xnowpost.proxyStatus` 装计数器后切到本页，调用次数 **0**。
 *
 * Proxy 把取值推迟到**每次访问**，彻底避掉求值时机。
 */
const api = new Proxy({}, { get: (_target, key) => (window.xnowpost || {})[key] })

const text = ref('');
const parsed = ref({ count: 0, nodes: [], rejected: [] });
const envs = ref([]);
const picked = ref([]);
const rows = ref([]);
const busy = ref(false);
const msg = ref('');
const msgKind = ref('mute');
const status = ref({ configured: false, running: false, sk5: { nodes: [], slots: [] } });
const storedCount = ref(0);
// 清单备份（每次覆盖前自动存一份）：出事能退回去
const backups = ref([]);

const previewNodes = computed(() => parsed.value.nodes.slice(0, 8));
const slots = computed(() => (status.value.sk5?.slots || []));
const sortedSlots = computed(() => [...slots.value].sort((a, b) => String(a.env).localeCompare(String(b.env), 'en', { numeric: true })));
// 清单条数：优先用刚解析的；粘贴框空了（重启应用后）就用已落盘的那份，
// 否则「确认分配」会永远是灰的 —— 清单明明还在磁盘上。
const effectiveCount = computed(() => Math.max(parsed.value.count || 0, storedCount.value || 0));
const canAssign = computed(() => picked.value.length > 0 && picked.value.length <= effectiveCount.value && effectiveCount.value > 0);

// 台账没覆盖的环境（status.sk5.orphans = FoxProfile 全部环境 × 台账）。
// 2026-11-28：INS08 拿了 #1、YT01 从没进台账 → xray 把它兜底到 0 号节点，
// 两个号出口同一个 IP。台账表里看不出重复（15 条一对一），重复发生在台账之外。
const orphans = computed(() => status.value.sk5?.orphans || []);
const orphanNames = computed(() => orphans.value.map((o) => o.env).join('、'));

// 平台分组（envs 来自 envs:list，已带 platform 字段）：tiktok/instagram/youtube/…，未知归「未分组」
const PLATFORM_LABEL = { tiktok: 'TikTok', instagram: 'Instagram', youtube: 'YouTube', facebook: 'Facebook', twitter: 'X' };
function platformLabel(p) {
  const k = String(p || '').toLowerCase();
  return PLATFORM_LABEL[k] || (k ? String(p) : '未分组');
}
const PLATFORM_ORDER = ['tiktok', 'instagram', 'youtube', 'facebook', 'twitter'];
const groupedEnvs = computed(() => {
  const groups = new Map();
  for (const e of envs.value) {
    const k = String(e.platform || '').toLowerCase();
    if (!groups.has(k)) groups.set(k, { key: k, label: platformLabel(e.platform), envs: [] });
    groups.get(k).envs.push(e);
  }
  const keys = [...groups.keys()].sort((a, b) => {
    const ia = PLATFORM_ORDER.indexOf(a);
    const ib = PLATFORM_ORDER.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
  });
  return keys.map((k) => groups.get(k));
});
// 池：已占用节点序号 → 闲置节点列表（下次分配自动从闲置取，不复用已占用的）
const usedIndexes = computed(() => new Set(slots.value.map((s) => s.nodeIndex)));
const freeNodes = computed(() => (status.value.sk5?.nodes || []).filter((n) => !usedIndexes.value.has(n.index)));
function platformOfEnv(env) {
  const e = envs.value.find((x) => String(x.env).toUpperCase() === String(env).toUpperCase());
  return e ? platformLabel(e.platform) : '—';
}
function pickGroup(key) {
  const g = groupedEnvs.value.find((x) => x.key === key);
  if (!g) return;
  const names = g.envs.map((e) => e.env);
  const alreadyAll = names.every((n) => picked.value.includes(n));
  picked.value = alreadyAll
    ? picked.value.filter((n) => !names.includes(n))
    : [...new Set([...picked.value, ...names])];
}

// 界面脱敏：账号只露首尾，与 src/proxy/socks-list.js 的 describeSocks 保持同一口径
function maskUser(u) {
  const s = String(u || '');
  if (!s) return '***';
  if (s.length <= 2) return `${s[0] || ''}*`;
  return `${s[0]}${'*'.repeat(Math.min(3, s.length - 2))}${s[s.length - 1]}`;
}

function shortProxy(p) {
  const s = String(p || '').trim();
  const m = s.match(/^socks5h?:\/\/(?:127\.0\.0\.1|localhost):(\d+)\/?$/i);
  if (m) return `本地 ${m[1]}`;
  return s || '没配代理';
}

function slotOf(env) {
  return slots.value.find((s) => String(s.env).toUpperCase() === String(env).toUpperCase()) || null;
}

function storeNode(i) {
  const n = (status.value.sk5?.nodes || []).find((x) => x.index === i);
  return n ? `${n.host}:${n.port}` : `第 ${i + 1} 条（清单里已没有）`;
}

// 「已存清单」= 主进程读盘后的脱敏节点（带 index/host/port/hasAuth），不是粘贴框里的预览
const allNodes = computed(() => status.value.sk5?.nodes || []);
const slotByNode = computed(() => {
  const m = new Map();
  for (const s of slots.value) m.set(Number(s.nodeIndex), String(s.env));
  return m;
});
function usedBy(i) {
  return slotByNode.value.get(Number(i)) || '';
}

// ── 到期日：状态由纯函数算，界面只负责显示与配色 ──
const expiryByIdx = computed(() => {
  const m = new Map();
  for (const n of allNodes.value) m.set(Number(n.index), expiryState(n.expiresAt));
  return m;
});
function expOf(i) {
  return expiryByIdx.value.get(Number(i)) || { state: 'none', days: null, text: '未设置', date: '' };
}
function expiryTitle(n) {
  const st = expOf(n.index);
  if (st.state === 'none') return '点这里设置到期日，快到期时会在清单上方提醒';
  const who = usedBy(n.index);
  return `${st.date} 到期 · ${st.text}${who ? ` · ${who} 正在用这条出口` : ''}（点这里改）`;
}

// 提醒区：只有「已过期」或「7 天内到期」才出现。
// 未设置的那部分只报个数 —— 一上来就十几条红字，用户会直接无视提醒区。
const expiryAlert = computed(() => {
  const s = summarizeExpiry(allNodes.value);
  if (!s.total) return null;
  const ids = (list) => list.map((x) => `#${Number(x.node.index) + 1}`).join('、');
  if (s.expired.length) {
    const more = s.soon.length ? `；另有 ${s.soon.length} 条 7 天内到期` : '';
    return {
      kind: 'err',
      icon: '⚠',
      text: `${s.expired.length} 条已过期／今天到期（${ids(s.expired)}）—— 不续费的话这些出口会连不上${more}`,
    };
  }
  if (s.soon.length) {
    return {
      kind: 'warn',
      icon: '⏳',
      text: `${s.soon.length} 条 7 天内到期（${ids(s.soon)}），记得提前续费`,
    };
  }
  return null;
});

// 弹窗里选完日期立刻告诉用户"还剩几天"，别等保存完再回去看清单
const editingExpiryHint = computed(() => {
  const raw = editing.value?.expiresAt;
  if (!raw) return null;
  const st = expiryState(raw);
  if (st.state === 'none') return null;
  return st;
});

// ── 批量设置到期日 ──
// 用户口径：「其中 10 几个 SK5 是一起买的，到期时间可以是多选设置的」
const selNodes = ref([]);
const selSet = computed(() => new Set(selNodes.value));
const allChecked = computed(() => allNodes.value.length > 0 && selNodes.value.length === allNodes.value.length);

function toggleOne(i) {
  const idx = Number(i);
  const cur = selNodes.value.filter((x) => Number(x) !== idx);
  selNodes.value = cur.length === selNodes.value.length ? [...cur, idx] : cur;
}
function toggleAll() {
  selNodes.value = allChecked.value ? [] : allNodes.value.map((n) => Number(n.index));
}
// 清单变了（删了/重建了）就把选择收敛到还存在的那些，否则会带着幽灵 index 去写盘
watch(
  () => allNodes.value.map((n) => Number(n.index)).join(','),
  () => {
    const alive = new Set(allNodes.value.map((n) => Number(n.index)));
    selNodes.value = selNodes.value.filter((i) => alive.has(Number(i)));
  },
);

const bulkEditing = ref(null);
const bulkError = ref('');
const bulkHint = computed(() => {
  const raw = bulkEditing.value?.expiresAt;
  if (!raw) return null;
  const st = expiryState(raw);
  return st.state === 'none' ? null : st;
});

function openBulkExpiry() {
  if (!selNodes.value.length) return;
  bulkError.value = '';
  // 选中的都是同一天到期时直接带出来，省得重选
  const dates = [...new Set(selNodes.value.map((i) => String(expOf(i).date || '')))];
  bulkEditing.value = { expiresAt: dates.length === 1 ? dates[0] : '' };
}
function closeBulk() {
  if (busy.value) return;
  bulkEditing.value = null;
  bulkError.value = '';
}
/** 快捷：今天 +N 天（买家最常说"买的半年"） */
function setBulkQuick(days) {
  if (!bulkEditing.value) return;
  const d = new Date();
  d.setDate(d.getDate() + Number(days));
  const p = (n) => String(n).padStart(2, '0');
  bulkEditing.value.expiresAt = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

async function submitBulkExpiry() {
  if (!bulkEditing.value || typeof api.proxySetExpiry !== 'function') return;
  const indexes = [...selNodes.value];
  if (!indexes.length) return;
  busy.value = true;
  bulkError.value = '';
  try {
    const r = await api.proxySetExpiry({ indexes, expiresAt: String(bulkEditing.value.expiresAt || '') });
    if (!r?.ok) {
      bulkError.value = r?.message || '保存失败';
      return;
    }
    const st = r.expiresAt ? expiryState(r.expiresAt) : null;
    msg.value = st
      ? `✅ ${r.changed} 条到期日设为 ${st.date}（${st.text}）${r.skipped ? `；${r.skipped} 条越界已跳过` : ''}`
      : `✅ ${r.changed} 条到期日已清空`;
    msgKind.value = st && st.state === 'expired' ? 'warn' : 'ok';
    bulkEditing.value = null;
    selNodes.value = [];
    await loadAll();
  } catch (err) {
    bulkError.value = '❌ ' + ((err && err.message) || err);
  } finally {
    busy.value = false;
  }
}

/** 批量清空到期日（一键"这些还没续费，先不提醒"） */
async function bulkClearExpiry() {
  if (!selNodes.value.length || typeof api.proxySetExpiry !== 'function') return;
  const n = selNodes.value.length;
  if (!window.confirm(`把选中的 ${n} 条到期日清空？\n\n清空后它们不会再出现在到期提醒里（节点本身不动）。`)) return;
  busy.value = true;
  try {
    const r = await api.proxySetExpiry({ indexes: [...selNodes.value], expiresAt: '' });
    if (!r?.ok) {
      msg.value = '❌ ' + (r?.message || '清空失败');
      msgKind.value = 'err';
      return;
    }
    msg.value = `✅ ${r.changed} 条到期日已清空`;
    msgKind.value = 'ok';
    selNodes.value = [];
    await loadAll();
  } catch (err) {
    msg.value = '❌ ' + ((err && err.message) || err);
    msgKind.value = 'err';
  } finally {
    busy.value = false;
  }
}

// ── 单条编辑：四个输入框，端口先在本机校验一遍，别等主进程来回一趟才提示 ──
const editing = ref(null);
const editError = ref('');

function openEdit(n) {
  editError.value = '';
  editing.value = {
    index: n.index,
    host: n.host,
    port: String(n.port),
    user: n.user || '',
    pass: '',
    hadAuth: !!n.hasAuth,
    expiresAt: String(n.expiresAt || ''),
  };
}

function closeEdit() {
  if (busy.value) return;
  editing.value = null;
  editError.value = '';
}

async function submitEdit() {
  if (!editing.value || typeof api.proxyUpdateNode !== 'function') return;
  const e = editing.value;
  const host = String(e.host || '').trim();
  const portText = String(e.port || '').trim();
  if (!host) {
    editError.value = '地址不能为空';
    return;
  }
  if (!/^\d{1,5}$/.test(portText) || Number(portText) < 1 || Number(portText) > 65535) {
    editError.value = '端口必须是 1–65535 的整数';
    return;
  }
  busy.value = true;
  editError.value = '';
  try {
    const payload = { index: e.index, host, port: Number(portText), user: String(e.user || '').trim() };
    // 密码框留空 = 沿用原密码。空串不能发下去：那会把节点改成免认证直连，出口就裸奔了。
    const pass = String(e.pass || '');
    if (pass !== '') payload.pass = pass;
    // 到期日按编辑器语义：**总是**发（空串 = 清空），否则用户清不掉设错的日期。
    payload.expiresAt = String(e.expiresAt || '');
    const r = await api.proxyUpdateNode(payload);
    if (!r?.ok) {
      editError.value = r?.message || '保存失败';
      return;
    }
    const exp = expiryState(String(r.node?.expiresAt || ''));
    const expText = exp.state === 'none' ? '；到期日已清空' : `；到期日 ${exp.date}（${exp.text}）`;
    msg.value = `✅ 第 ${r.index + 1} 条已改成 ${r.node.host}:${r.node.port}${
      r.passKept ? '（密码沿用原来的）' : ''
    }${expText}${r.usedBy ? `；${r.usedBy} 已绑定这一条，下次开这个环境会用新出口` : ''}${
      r.running ? '' : '；内核没重建成功，去「日志」页看看'
    }`;
    msgKind.value = r.running ? 'ok' : 'warn';
    editing.value = null;
    await loadAll();
  } catch (err) {
    editError.value = '❌ ' + ((err && err.message) || err);
  } finally {
    busy.value = false;
  }
}

// ── 单条删除：被台账占用不弹确认，直接把拒绝理由说清楚（主进程也会再拒一次）──
async function askDelete(n) {
  if (typeof api.proxyDeleteNode !== 'function') return;
  const who = usedBy(n.index);
  if (who) {
    msg.value = `第 ${n.index + 1} 条已被 ${who} 使用，先到「分到环境」里解绑再删`;
    msgKind.value = 'err';
    return;
  }
  const ok = window.confirm(
    `删除第 ${n.index + 1} 条 SK5？\n\n${n.host}:${n.port}\n\n删掉后它后面每一条的序号各减 1，台账里的环境跟着同步调整（不会指错出口）。\n这一条没有被环境占用。`,
  );
  if (!ok) return;
  busy.value = true;
  try {
    const r = await api.proxyDeleteNode({ index: n.index });
    if (!r?.ok) {
      msg.value = '❌ ' + (r?.message || '删除失败');
      msgKind.value = 'err';
      return;
    }
    msg.value = r.count
      ? `✅ 已删除第 ${n.index + 1} 条，清单剩 ${r.count} 条；后面 ${r.shifted} 条序号前移，台账 ${r.slotCount} 个环境同步调整${
          r.running ? '' : '；内核没重建成功，去「日志」页看看'
        }`
      : '✅ 已删除最后一条，清单已空，内核已停';
    msgKind.value = r.running || !r.count ? 'ok' : 'warn';
    await loadAll();
  } catch (e) {
    msg.value = '❌ ' + ((e && e.message) || e);
    msgKind.value = 'err';
  } finally {
    busy.value = false;
  }
}

let timer = null;
watch(text, () => {
  clearTimeout(timer);
  timer = setTimeout(parseNow, 250);
});

async function parseNow() {
  const t = String(text.value || '');
  if (!t.trim()) {
    parsed.value = { count: 0, nodes: [], rejected: [] };
    return;
  }
  if (typeof api.proxyParseSk5 !== 'function') return;
  try {
    const r = await api.proxyParseSk5({ text: t });
    parsed.value = { count: r?.count || 0, nodes: r?.nodes || [], rejected: r?.rejected || [] };
  } catch (e) {
    msg.value = '解析失败：' + ((e && e.message) || e);
    msgKind.value = 'err';
  }
}

async function loadAll() {
  if (typeof api.proxyStatus === 'function') {
    try {
      const s = await api.proxyStatus();
      status.value = s || status.value;
      storedCount.value = s?.sk5?.count || 0;
    } catch (_) { /* 忽略 */ }
  }
  if (typeof api.listBrowserEnvs === 'function') {
    try {
      const r = await api.listBrowserEnvs();
      envs.value = Array.isArray(r?.envs) ? r.envs : [];
    } catch (e) {
      envs.value = [];
    }
  }
  if (typeof api.proxyListBackups === 'function') {
    try {
      const b = await api.proxyListBackups();
      backups.value = Array.isArray(b?.backups) ? b.backups : [];
    } catch (_) {
      backups.value = [];
    }
  }
}

function fmtBackup(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

async function restoreLatest() {
  const b = backups.value[0];
  if (!b || typeof api.proxyRestoreBackup !== 'function') return;
  const ok = window.confirm(
    `恢复这份清单备份吗？\n\n${b.name}\n共 ${b.count} 条 · ${fmtBackup(b.mtime)}\n\n会把当前 ${storedCount.value} 条清单换成它（当前那份也会先自动备份，不会丢）。`,
  );
  if (!ok) return;
  busy.value = true;
  msg.value = '正在从备份恢复清单并重建内核…';
  msgKind.value = 'mute';
  try {
    const r = await api.proxyRestoreBackup({ name: b.name });
    if (!r?.ok) {
      msg.value = '❌ ' + (r?.message || '恢复失败');
      msgKind.value = 'err';
    } else {
      msg.value = `✅ 已恢复 ${r.count} 条清单${r.assigned ? `，${r.assigned} 个环境按台账接上` : ''}`;
      msgKind.value = 'ok';
    }
    await loadAll();
  } catch (e) {
    msg.value = '❌ ' + ((e && e.message) || e);
    msgKind.value = 'err';
  } finally {
    busy.value = false;
  }
}

async function saveList(mode) {
  if (typeof api.proxySaveSk5 !== 'function') return;
  if (mode === 'replace') {
    const ok = window.confirm(`确定「替换全部清单」吗？\n\n会把现有 ${storedCount.value} 条 SK5 整份换成现在粘贴的 ${parsed.value.count} 条，\n已分配的台账也会按新清单裁剪。\n\n只是加几条的话，请点「追加到清单」。`);
    if (!ok) return;
  }
  busy.value = true;
  msg.value = mode === 'replace' ? '正在替换清单并重建内核…' : '正在追加清单并重建内核…';
  msgKind.value = 'mute';
  try {
    const r = await api.proxySaveSk5({ text: text.value, mode });
    if (!r?.ok) {
      msg.value = '❌ ' + (r?.message || '保存失败');
      msgKind.value = 'err';
    } else {
      const kind = r.mode === 'merge'
        ? `追加 ${r.added} 条${r.skipped ? `（${r.skipped} 条已存在跳过）` : ''}，现在共 ${r.count} 条`
        : `替换为 ${r.count} 条`;
      msg.value = `✅ 已${kind}${r.assigned ? `，${r.assigned} 个环境已按台账接上` : ''}${
        r.exitIp ? `；0 号端口出口 ${r.exitIp}` : r.probeError ? `；0 号端口没测通：${r.probeError}` : ''
      }`;
      msgKind.value = r.exitIp ? 'ok' : 'warn';
    }
    await loadAll();
  } catch (e) {
    msg.value = '❌ ' + ((e && e.message) || e);
    msgKind.value = 'err';
  } finally {
    busy.value = false;
  }
}

function clearText() {
  text.value = '';
}

function pickAll() {
  picked.value = envs.value.map((e) => e.env);
}

function pickNone() {
  picked.value = [];
}

async function assign() {
  if (typeof api.proxyAssignSk5 !== 'function') return;
  busy.value = true;
  msg.value = '正在重排内核 + 逐个改环境代理 + 实测出口（10 个环境约 30 秒）…';
  msgKind.value = 'mute';
  rows.value = [];
  try {
    // picked 是 Vue 的 reactive 数组（Proxy），直接过 IPC 会报 "An Object could not be cloned."，
    // 这里落成纯数组再发。
    const r = await api.proxyAssignSk5({ envs: JSON.parse(JSON.stringify(picked.value)) });
    rows.value = Array.isArray(r?.rows) ? r.rows : [];
    if (!r?.ok) {
      msg.value = '⚠️ ' + (r?.message || '分配没成功');
      msgKind.value = 'err';
    } else {
      const ips = rows.value.map((x) => x.exitIp).filter(Boolean);
      msg.value = `✅ ${rows.value.length} 个环境各自走一条 SK5，出口互不相同${ips.length ? `（${new Set(ips).size} 个不同 IP）` : ''}`;
      msgKind.value = 'ok';
    }
    await loadAll();
  } catch (e) {
    msg.value = '❌ ' + ((e && e.message) || e);
    msgKind.value = 'err';
  } finally {
    busy.value = false;
  }
}

async function clearAll() {
  if (typeof api.proxyClearSk5 !== 'function') return;
  busy.value = true;
  try {
    await api.proxyClearSk5();
    storedCount.value = 0;
    rows.value = [];
    msg.value = '已清空清单与台账（环境里的代理地址没动）';
    msgKind.value = 'warn';
    await loadAll();
  } catch (e) {
    msg.value = '❌ ' + ((e && e.message) || e);
    msgKind.value = 'err';
  } finally {
    busy.value = false;
  }
}

onMounted(loadAll);
</script>

<style scoped>
.page { padding: 22px 26px 40px; display: flex; flex-direction: column; gap: 16px; }
.page-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; }
.page-head h1 { font-size: 20px; margin: 0 0 4px; }
.sub { margin: 0; color: var(--text-2); font-size: 13px; }
/* 页头右侧：tab 条 + 状态标签同一排，垂直居中 */
.head-side { display: flex; align-items: center; gap: 12px; flex: 0 0 auto; }
.head-tags { display: flex; gap: 8px; align-items: center; }
.mono { font-family: var(--font-mono); font-size: 12px; }
.mono-txt { font-family: var(--font-mono); letter-spacing: 0; line-height: 1.55; }
.preview { display: flex; flex-direction: column; gap: 4px; margin-top: 10px; }
.prev-row { display: flex; align-items: center; gap: 10px; font-size: 12px; }
.idx { color: var(--text-3); width: 32px; }
.addr { color: var(--text); }
.prev-more { color: var(--text-3); font-size: 12px; padding-left: 42px; }
.rejected { margin-top: 12px; font-size: 12px; color: var(--text-2); }
.rejected summary { cursor: pointer; }
.rj-row { display: flex; gap: 10px; padding: 3px 0; }
.rj-row .rt { color: var(--text-3); max-width: 360px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rj-row .rr { color: var(--warn); }
.env-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 8px; }
.env-item { display: flex; align-items: center; gap: 8px; padding: 7px 10px; border: 1px solid var(--stroke); border-radius: 8px; font-size: 13px; cursor: pointer; }
.env-item:hover { border-color: var(--brand); }
.env-item .en { font-weight: 600; }
.env-item .ep { color: var(--text-3); font-size: 12px; margin-left: auto; }
.row-actions { margin-top: 14px; display: flex; gap: 8px; align-items: center; }
.res-table { width: 100%; border-collapse: collapse; margin-top: 14px; font-size: 13px; }
.res-table th { text-align: left; color: var(--text-3); font-weight: 500; padding: 6px 8px; border-bottom: 1px solid var(--stroke); }
.res-table td { padding: 7px 8px; border-bottom: 1px solid var(--stroke); }
.res-line.ok { color: var(--ok); }
.res-line.err { color: var(--danger); }
.res-line.warn { color: var(--warn); }
.plat-groups { display: flex; flex-direction: column; gap: 12px; }
.plat-group { border: 1px solid var(--stroke); border-radius: 8px; padding: 8px 10px; }
.plat-head { display: flex; align-items: center; gap: 10px; margin-bottom: 6px; }
.plat-name { font-weight: 600; font-size: 13px; color: var(--text); }
.pool-view { margin-top: 16px; }
.pool-head { font-size: 13px; font-weight: 600; color: var(--text-2); margin-bottom: 8px; }
.pool-grid { display: flex; flex-wrap: wrap; gap: 6px; }
.pool-item { font-size: 12px; padding: 3px 8px; border: 1px solid var(--stroke); border-radius: 6px; color: var(--text-2); background: rgba(255, 255, 255, 0.05); }
.backup-row {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px dashed var(--stroke);
}
.bk-text { font-size: 12px; color: var(--text-2); }

/* 粘贴区：整块布局，textarea 全宽，操作行在下方右侧 */
.paste-block { display: flex; flex-direction: column; gap: 8px; }
.paste-head { display: flex; align-items: baseline; gap: 10px; }
.paste-head .x-label { font-size: 13px; font-weight: 600; color: var(--text); }
.paste-hint { font-size: 12px; color: var(--text-2); }
.paste-block .x-textarea { width: 100%; box-sizing: border-box; }
.paste-actions { display: flex; align-items: center; gap: 8px; }
.paste-actions .x-spacer { flex: 1; }
.paste-note { font-size: 12px; color: var(--text-2); }

/* 已存清单：对齐的表格（原来是一行 flex，各列宽度随内容浮动，地址长短不齐时完全对不上） */
.list-block {
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px dashed var(--stroke);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.list-head { display: flex; align-items: center; gap: 10px; }
.list-head .x-label { font-size: 13px; font-weight: 600; color: var(--text); }
.list-hint { font-size: 12px; color: var(--text-2); }

/* 七列：勾选 / 序号 / 地址（自适应） / 认证 / 到期 / 占用 / 操作 */
.node-table { display: flex; flex-direction: column; }
.nt-head,
.nt-row {
  display: grid;
  grid-template-columns: 32px 44px minmax(140px, 1fr) 126px 170px 76px 82px;
  align-items: center;
  gap: 8px;
  padding: 0 8px;
}
.nt-head {
  height: 26px;
  font-size: 11px;
  color: var(--text-3);
  letter-spacing: 0.02em;
  border-bottom: 1px solid var(--stroke);
}
.nt-row {
  min-height: 34px;
  font-size: 12px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.04);
  border-radius: 0;
  transition: background 0.12s;
}
.nt-row:hover { background: rgba(255, 255, 255, 0.05); }
/* 已过期整行左侧一条红边：扫一眼就知道是哪几条要续费 */
.nt-row.is-expired { box-shadow: inset 2px 0 0 var(--danger); background: rgba(255, 46, 91, 0.05); }
/* 勾选中的行：淡蓝底，批量操作前能一眼数清选中了哪几条 */
.nt-row.is-picked { background: rgba(80, 160, 255, 0.09); }
.nt-row .c-check { display: flex; align-items: center; justify-content: center; }
.nt-row .c-check input,
.nt-head .c-check input { width: 13px; height: 13px; cursor: pointer; accent-color: var(--brand); }
.nt-row .idx { color: var(--text-3); font-variant-numeric: tabular-nums; }
.nt-row .addr { color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.nt-row .c-auth,
.nt-row .c-own { display: flex; align-items: center; }
.nt-row .own-none { color: var(--text-3); }
.nt-row .c-ops { display: flex; align-items: center; justify-content: flex-end; gap: 6px; }

/* 批量操作条（勾了才出现） */
.bulk-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 10px;
  border-radius: 8px;
  border: 1px solid rgba(80, 160, 255, 0.35);
  background: rgba(80, 160, 255, 0.08);
  font-size: 12px;
}
.bulk-bar .bulk-count { color: var(--text); font-weight: 600; }
.bulk-bar .x-mini { flex: none; }

/* 到期胶囊：点一下直接进编辑弹窗（这是用户最常想改的一列） */
.exp-pill {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
  max-width: 100%;
  padding: 3px 8px;
  border-radius: 999px;
  border: 1px solid var(--stroke);
  background: transparent;
  color: var(--text-2);
  font-size: 11.5px;
  font-family: inherit;
  cursor: pointer;
  transition: background 0.12s, border-color 0.12s;
}
.exp-pill:hover:not(:disabled) { background: rgba(255, 255, 255, 0.06); }
.exp-pill:disabled { cursor: default; opacity: 0.6; }
.exp-pill .exp-date { font-variant-numeric: tabular-nums; }
.exp-pill .exp-left { color: var(--text-3); }
.exp-pill.none { border-style: dashed; color: var(--text-3); }
.exp-pill.ok { color: var(--text-2); }
.exp-pill.soon { border-color: var(--warn); color: var(--warn); }
.exp-pill.soon .exp-left { color: var(--warn); }
.exp-pill.expired { border-color: var(--danger); color: var(--danger); }
.exp-pill.expired .exp-left { color: var(--danger); font-weight: 600; }

/* 清单上方的到期提醒条 */
.exp-alert {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 8px;
  font-size: 12px;
  line-height: 1.55;
  border: 1px solid transparent;
}
.exp-alert .exp-ic { flex: none; font-size: 13px; line-height: 1.4; }
.exp-alert .exp-txt { flex: 1; }
.exp-alert.err { color: var(--danger); border-color: rgba(255, 46, 91, 0.35); background: rgba(255, 46, 91, 0.08); }
.exp-alert.warn { color: var(--warn); border-color: rgba(255, 176, 32, 0.32); background: rgba(255, 176, 32, 0.08); }

/* 单条编辑弹窗 */
.mask {
  position: fixed;
  inset: 0;
  background: rgba(4, 8, 12, 0.55);
  backdrop-filter: blur(2px);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 60;
}
.edit-modal {
  width: 440px;
  max-width: 92vw;
  background: var(--bg2);
  border: 1px solid var(--stroke-2);
  border-radius: var(--r-md);
  box-shadow: 0 18px 40px rgba(0, 0, 0, 0.45);
  display: flex;
  flex-direction: column;
}
.em-head { display: flex; align-items: center; gap: 8px; padding: 14px 16px; border-bottom: 1px solid var(--stroke); }
.em-head h3 { margin: 0; flex: 1; font-size: 14px; font-weight: 640; color: var(--text); }
.em-body { padding: 16px; display: flex; flex-direction: column; gap: 12px; }
.em-row { display: flex; flex-direction: column; gap: 6px; }
.em-row > span { font-size: 11.5px; color: var(--text-3); }
.em-row .x-input { width: 100%; }
.em-exp { display: flex; align-items: center; gap: 8px; }
.em-exp .x-input { flex: 1; }
.em-exp-hint { font-size: 11.5px; color: var(--text-2); }
.em-exp-hint.soon { color: var(--warn); }
.em-exp-hint.expired { color: var(--danger); }
/* 批量弹窗的快捷按钮（+30 天 / +1 年），买家最常说的是"买的半年" */
.em-quick { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.em-quick-label { font-size: 11.5px; color: var(--text-3); }
.em-tip { margin: 0; font-size: 11.5px; color: var(--text-3); line-height: 1.6; }
.em-foot { display: flex; align-items: center; gap: 8px; padding: 12px 16px; border-top: 1px solid var(--stroke); }
</style>
