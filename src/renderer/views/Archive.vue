<template>
  <div class="arc-page">
    <div class="x-head">
      <h1>封禁档案</h1>
      <span class="x-sub">
        共 {{ rows.length }} 条<span v-if="updatedAt"> · 最近 {{ fmtAt(updatedAt) }} 更新</span>
      </span>
      <span class="x-spacer"></span>
      <button class="x-btn" @click="load">刷新</button>
    </div>

    <!-- 加号前先查：一个框同时按用户名 / 邮箱 / 环境名匹配，任一命中就算废过 -->
    <div class="x-card">
      <div class="x-card-head">
        <h2>这个号能用吗</h2>
        <span class="x-spacer"></span>
      </div>
      <div class="qc-row">
        <input
          v-model.trim="q"
          class="x-input qc-input"
          placeholder="输入用户名 / 邮箱 / 环境名"
          @keyup.enter="doCheck"
        />
        <button class="x-btn primary" :disabled="!q || checking" @click="doCheck">
          {{ checking ? '查…' : '查一下' }}
        </button>
      </div>
      <div v-if="checked" class="qc-result" :class="result.cls">
        <b>{{ result.head }}</b>
        <span v-if="result.detail" class="qc-detail">{{ result.detail }}</span>
      </div>
    </div>

    <div class="x-card">
      <div class="x-card-head">
        <h2>删掉的账号</h2>
        <span class="x-spacer"></span>
        <span class="x-hint">{{ rows.length }}</span>
      </div>
      <div v-if="rows.length" class="tbl-wrap">
        <table class="arc-table">
          <thead>
            <tr>
              <th>平台</th><th>用户名</th><th>邮箱</th>
              <th>当时状态</th><th>删除时间</th><th></th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="r in rows" :key="r.index">
              <td>{{ platformOf(r) }}</td>
              <td class="mono">{{ r.username ? '@' + r.username : '—' }}</td>
              <td class="mono dim">{{ r.email || '—' }}</td>
              <td>
                <span class="x-tag pill" :class="tagCls(r.state)">
                  {{ stateLabel(r.state) }}
                </span>
              </td>
              <td class="dim num">{{ fmtAt(r.archivedAt) }}</td>
              <td class="cell-op">
                <button class="x-mini" :disabled="removing === r.index" @click="removeOne(r)">
                  {{ removing === r.index ? '删…' : '删掉这条' }}
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-else class="x-empty">
        <svg viewBox="0 0 24 24">
          <path d="M3 7h18v13H3z" />
          <path d="M3 7l2-4h14l2 4" />
          <path d="M9.5 12h5" />
        </svg>
        <span class="x-empty-title">还没有记录</span>
        <span class="x-empty-hint">账号在「账号」页删除时，当时的用户名 / 邮箱 / 昵称 / 粉丝数 / 出口 IP / 状态都会记到这里（不管当时是不是废号）。</span>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, onMounted } from 'vue';

const rows = ref([]);
const updatedAt = ref('');
const q = ref('');
const checking = ref(false);
const checked = ref(false);
const result = ref({ cls: '', head: '', detail: '' });
const removing = ref(-1);

/** 平台名：档案里存的是 key，环境名前缀只做兜底（老档案可能没存 platform）。 */
const PLATFORM_LABEL = {
  instagram: 'Instagram', tiktok: 'TikTok', youtube: 'YouTube',
  facebook: 'Facebook', x: 'X', xiaohongshu: '小红书',
};
function platformOf(r) {
  const p = String(r.platform || '').toLowerCase();
  if (p) return PLATFORM_LABEL[p] || p;
  const env = String(r.env || '').toUpperCase();
  if (env.startsWith('INS')) return 'Instagram';
  if (env.startsWith('TK')) return 'TikTok';
  if (env.startsWith('YT')) return 'YouTube';
  return '—';
}

/** 状态文案和后端 `archiveStateLabel` 保持一致（那个文件引 node:fs，前端不能直接 import）。 */
function stateLabel(s) {
  const v = String(s || '').toLowerCase();
  if (v === 'suspended') return '已停用';
  if (v === 'challenge') return '要验证';
  if (v === 'login-failed') return '登录失败';
  if (v === 'deleted') return '正常时删的';
  return v || '—';
}

/** 废号用红/黄，自己删的用中性灰（.x-tag.mute）—— 后者不吓人，只是留个底。 */
function tagCls(s) {
  const v = String(s || '').toLowerCase();
  if (v === 'suspended') return 'danger';
  if (v === 'challenge' || v === 'login-failed') return 'warn';
  return 'mute';
}

/** ISO → `12-06 01:30`；空值给空串（宁可空着也别显示 Invalid Date）。 */
function fmtAt(iso) {
  const t = Date.parse(String(iso || ''));
  if (!Number.isFinite(t)) return '';
  const d = new Date(t);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

async function load() {
  try {
    const r = (await window.xnowpost?.listAccountArchive?.()) || { list: [] };
    rows.value = Array.isArray(r.list) ? r.list : [];
    updatedAt.value = r.updatedAt || '';
  } catch (_) {
    rows.value = [];
    updatedAt.value = '';
  }
}

async function doCheck() {
  const key = String(q.value || '').trim();
  if (!key) return;
  // ⚠️ 没连上主进程时**绝不能显示「可以用」** —— 那等于告诉老板"查过了没事"，
  // 他真去注册了才叫白费工夫。这种情况必须明说查不了。（vite 单独预览会走到这里）
  if (typeof window.xnowpost?.checkAccountArchive !== 'function') {
    checked.value = true;
    result.value = { cls: 'bad', head: '查不了', detail: '没连上主进程，这次结果不算数' };
    return;
  }
  checking.value = true;
  try {
    // 三个字段传同一个值：输的是用户名就按用户名命中，是邮箱就按邮箱，
    // 是 TK01 就按环境 —— 老板不用想「我这串算哪个字段」。
    const r = (await window.xnowpost?.checkAccountArchive?.({ username: key, email: key, env: key })) || {};
    const hits = Array.isArray(r.hits) ? r.hits : [];
    // 2026-12-06：查重必须同时看**活号台账**（TK04/TK12 同号重复登录那次）。
    // 以前只查死号档案，任何在用的号都显示「可以用」。
    const inUse = Array.isArray(r.inUse) ? r.inUse : [];
    checked.value = true;
    if (!hits.length && !inUse.length) {
      result.value = { cls: 'ok', head: '可以用', detail: '档案里没有这个号，也没有环境在用它' };
      return;
    }
    // 活号优先报：这个号现在还在某个环境里跑着，比「以前废过」更该先知道
    if (inUse.length) {
      const cur = inUse[0];
      const others = inUse.length > 1 ? `（另有 ${inUse.length - 1} 个环境也在用它）` : '';
      result.value = {
        cls: 'bad',
        head: `别建了 —— ${cur.env} 正在用它`,
        detail: [
          cur.username ? `@${cur.username}` : '',
          cur.email || '',
          cur.at ? `这个环境是 ${fmtAt(cur.at)} 建的` : '',
          '同一个号在两个环境里各登一次，平台容易判多头登录',
        ].filter(Boolean).join(' · ') + others,
      };
      return;
    }
    /**
     * 2026-12-12：删号一律留档后，档案里混进了「当时正常、自己删的」记录
     * （state = deleted）。这种号**不是废号**，不能再报「别用了」——
     * 只报「以前自己删过一次」，能不能用让他自己判断。
     * 只要命中里有一条真死号，就按死号报（最新的那条）。
     */
    const deadHits = hits.filter((x) => x.record && x.record.state !== 'deleted');
    if (!deadHits.length) {
      const h = hits[0].record || {};
      result.value = {
        cls: 'ok',
        head: '可以用 —— 这个号以前自己删过一次',
        detail: [
          h.username ? `@${h.username}` : '',
          h.email || '',
          `删于 ${fmtAt(h.archivedAt)}`,
          '当时状态正常，不是被封的号',
        ].filter(Boolean).join(' · ') + (hits.length > 1 ? `（另有 ${hits.length - 1} 条历史记录）` : ''),
      };
      return;
    }
    const h = deadHits[0].record || {};
    const extra = deadHits.length > 1 ? `（另有 ${deadHits.length - 1} 条历史记录）` : '';
    result.value = {
      cls: 'bad',
      head: `别用了 —— ${stateLabel(h.state)}`,
      detail: [
        h.username ? `@${h.username}` : '',
        h.accountName || '',
        `删除于 ${fmtAt(h.archivedAt)}`,
        `${deadHits[0].matchedBy.join('、')} 对上了`,
      ].filter(Boolean).join(' · ') + extra,
    };
  } catch (_) {
    checked.value = true;
    result.value = { cls: 'bad', head: '查失败', detail: '主进程没响应' };
  } finally {
    checking.value = false;
  }
}

async function removeOne(r) {
  const who = r.username ? `@${r.username}` : (r.env || '这条');
  if (!window.confirm(`从档案里删掉 ${who}？删了以后再拿它加号就不会提醒你了。`)) return;
  removing.value = r.index;
  try {
    const res = await window.xnowpost?.removeAccountArchive?.(r.index);
    if (res && res.ok) await load();
  } finally {
    removing.value = -1;
  }
}

onMounted(load);
</script>

<style scoped>
/* 2026-12-13 重构：颜色一律走 theme.css 变量；表格背景 / 行高 / hover 全部交给
   .x-card 全局规则，这里只补列宽、对齐和等宽字段。硬编码颜色 0 处。 */
.arc-page { display: flex; flex-direction: column; gap: 12px; }

/* 查重行：输入框和主按钮同一行，一个主要行动 */
.qc-row { display: flex; gap: 8px; align-items: center; padding: 12px 16px 14px; }
.qc-input { flex: 1 1 auto; max-width: 420px; }

/* 查重结果：soft 提示块（按语义用绿/红，不用大面积橙框） */
.qc-result {
  margin: 0 16px 14px;
  padding: 10px 12px;
  border-radius: var(--r-md);
  font-size: var(--fs-callout);
  line-height: 1.6;
  display: flex; flex-direction: column; gap: 3px;
  background: var(--surface-2);
  border: 1px solid var(--border);
  color: var(--text-2);
}
.qc-result b { color: var(--text); font-weight: 600; }
.qc-result.ok { background: var(--ok-soft); border-color: var(--ok-line); }
.qc-result.bad { background: var(--danger-soft); border-color: var(--danger-line); }
.qc-result.ok b { color: var(--ok); }
.qc-result.bad b { color: var(--danger); }
.qc-detail { color: var(--text-2); font-size: var(--fs-subhead); }

/* 6 列表格在窄窗口下比卡片宽 → 横向滚，不裁切 */
.tbl-wrap { overflow-x: auto; }
.arc-table { min-width: 660px; }
.arc-table .mono {
  font-family: var(--font-mono);
  font-size: var(--fs-callout);
  color: var(--text-2);
  letter-spacing: 0.2px;
}
.arc-table .dim { color: var(--text-3); }
.arc-table .num { font-variant-numeric: tabular-nums; white-space: nowrap; }
.arc-table .cell-op { text-align: right; }
/* 表头背景 --surface-2、行高 48、hover、选中态都由 theme.css 的 .x-card 全局规则提供 */
</style>
