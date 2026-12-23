<template>
  <div class="page">
    <div class="x-head">
      <h1>SK5 分配</h1>
      <!-- 与浏览器环境页同一个 tab 条（两页互相直达，路由不变） -->
      <div class="x-tabs">
        <router-link to="/envs" class="x-tab" :class="{ on: $route.path === '/envs' }">环境</router-link>
        <router-link to="/sk5" class="x-tab" :class="{ on: $route.path === '/sk5' }">代理分配</router-link>
      </div>
      <span class="x-sub">
        清单 {{ effectiveCount }} 条 · 已用 {{ slots.length }} · 闲置 {{ freeNodes.length }}
      </span>
      <span class="x-spacer"></span>
      <!-- 内核正常时不占地方；出问题才亮出来 -->
      <span v-if="!status.running" class="x-tag" :class="status.configured ? 'warn' : 'danger'">
        {{ status.configured ? '内核未启动' : '未配置' }}
      </span>
      <button class="x-btn" type="button" :disabled="busy" @click="loadAll">
        <svg viewBox="0 0 24 24"><path d="M20 11a8 8 0 1 0-2.3 5.7" /><path d="M20 4v7h-7" /></svg>
        刷新
      </button>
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
        <span class="x-hint">每行一条 · 分隔符随便：冒号 / 空格 / 逗号 / 竖线 / 斜杠 / 等号 都行，自动认账号密码；行尾可带到期日（如 2027-03-15）</span>
        <span class="x-spacer"></span>
        <span class="x-tag" :class="effectiveCount ? 'ok' : 'mute'">
          {{ parsed.count ? `识别到 ${parsed.count} 条` : effectiveCount ? `已存 ${effectiveCount} 条清单` : '识别到 0 条' }}
        </span>
      </div>

      <div class="x-card-body">
        <div class="paste-block">
          <div class="paste-head">
            <span class="x-label">粘贴区</span>
          </div>
          <textarea
            v-model="text"
            class="x-input x-textarea mono-txt"
            rows="5"
            spellcheck="false"
            placeholder="socks5://user:pass@1.2.3.4:1080
1.2.3.4:1080:user:pass
1.2.3.4:1080:user:pass:2027-03-15
5.6.7.8:1080:user:pass
9.9.9.9:1080"
          ></textarea>
          <div class="paste-actions">
            <!-- 老板 2026-12-12：加节点时就地把到期日定好，别加完再回头逐条设 -->
            <label class="paste-exp" title="只给这次新加的这几条设到期日，已有节点不动">
              <span>这批到期日</span>
              <input v-model="pendingExpiry" class="x-input" type="date" :disabled="busy" />
              <button v-if="pendingExpiry" class="x-mini" type="button" :disabled="busy" @click="pendingExpiry = ''">清</button>
            </label>
            <span class="paste-note">
              {{
                parsed.count
                  ? `${parsed.count} 条待入清单${pendingExpiry ? ` · 到期日 ${pendingExpiry}` : ''}；点「追加」加到末尾，点「替换全部」整份换掉`
                  : '粘一段进来，自动识别条数'
              }}
            </span>
            <div class="x-spacer"></div>
            <!-- 低频动作收进「更多」：清空 / 替换全部 -->
            <details class="more">
              <summary class="x-mini">更多</summary>
              <div class="more-menu">
                <button class="x-mini" type="button" :disabled="busy || !parsed.count" @click="clearText">清空</button>
                <button class="x-mini" type="button" :disabled="busy || !parsed.count" @click="saveList('replace')">
                  替换全部
                </button>
              </div>
            </details>
            <button class="x-btn primary" type="button" :disabled="busy || !parsed.count" @click="saveList('merge')">
              {{ busy ? '处理中…' : `追加到清单${parsed.count ? `（${parsed.count} 条）` : ''}` }}
            </button>
          </div>
        </div>

        <!-- 已存清单：单条编辑 / 单条删除（index 与台账的联动规则在主进程，界面只管按钮） -->
        <div v-if="allNodes.length" class="list-block">
          <div class="list-head">
            <span class="x-label">已存清单</span>
            <span class="x-hint">改一条或删一条都会立刻重建内核；被环境占用的那一条不能删</span>
            <div class="x-spacer"></div>
            <span class="x-tag mute">{{ allNodes.length }} 条</span>
            <!-- 体检结果：进页面自动跑，这条是总的分数，逐条看下面「连通」列 -->
            <span v-if="probe.running" class="x-tag mute">测速中 {{ probe.done }}/{{ probe.total }}</span>
            <button
              v-else-if="probe.at"
              class="x-mini"
              type="button"
              title="点一下重新测全部（换过密码或新加了节点就点这里）"
              @click="runProbe(true)"
            >通 {{ probe.live }} · 不通 {{ probe.dead }}</button>
            <!-- 低频/危险动作收进「更多」 -->
            <details class="more">
              <summary class="x-mini">更多</summary>
              <div class="more-menu">
                <button
                  v-if="deadCount && !probe.running"
                  class="x-mini danger"
                  type="button"
                  :disabled="busy"
                  :title="`把这次测出来不通的 ${deadCount} 条从清单里删掉，占着它们的环境一起解绑（代理改回直连）`"
                  @click="openPurge"
                >删掉不通的 {{ deadCount }} 条</button>
                <!-- 2026-12-12 老板：清单头部这个「设置到期日」点开是改全部 N 条，容易误伤，已撤（改到粘贴区「这批到期日」+ 勾选后的批量条） -->
                <!-- 2026-12-10 老板：「配置的 SK5 能不能也做账号一样这种，方便复制或者导出」 -->
                <button class="x-mini" type="button" :disabled="busy" @click="openExport">导出清单</button>
              </div>
            </details>
          </div>
          <!-- 到期提醒：只有「已过期 / 7 天内到期」才出现，说清是哪几条 -->
          <div v-if="expiryAlert" class="x-tip" :class="expiryAlert.kind === 'err' ? 'danger' : 'warn'">
            <svg viewBox="0 0 24 24"><path d="M12 4l9 16H3z" /><path d="M12 10v4M12 17.2h.01" /></svg>
            <div>{{ expiryAlert.text }}</div>
          </div>
          <!-- 删除被拒 / 保存成功的提示：必须就近显示在清单上方，否则用户点了 × 看不出任何反应 -->
          <div
            v-if="msg"
            class="x-tip"
            :class="msgKind === 'err' ? 'danger' : msgKind === 'warn' ? 'warn' : ''"
          >
            <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></svg>
            <div>{{ msg }}</div>
          </div>
          <!-- 批量条：勾了才出现。十几个一起买的节点到期日相同，逐条点不现实 -->
          <div v-if="selNodes.length" class="bulk-bar">
            <span class="bulk-count">已选 {{ selNodes.length }} 条</span>
            <button class="x-mini hi" type="button" :disabled="busy" @click="openBulkExpiry">设置到期日</button>
            <button class="x-mini" type="button" :disabled="busy" @click="bulkClearExpiry">清空到期日</button>
            <div class="x-spacer"></div>
            <button class="x-mini" type="button" :disabled="busy" @click="selNodes = []">取消选择</button>
          </div>
          <div class="tbl-wrap">
            <table class="node-table">
              <thead>
                <tr>
                  <th class="c-check">
                    <input
                      type="checkbox"
                      :checked="allChecked"
                      :indeterminate.prop="selNodes.length > 0 && !allChecked"
                      title="全选 / 全不选"
                      @change="toggleAll"
                    />
                  </th>
                  <th class="c-idx">#</th>
                  <th class="c-addr">地址</th>
                  <th class="c-auth">认证</th>
                  <th class="c-exp">到期</th>
                  <th class="c-own">占用</th>
                  <th class="c-live">连通</th>
                  <th class="c-ops"></th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="n in allNodes"
                  :key="n.index"
                  :class="{ 'is-expired': expOf(n.index).state === 'expired', 'is-picked': selSet.has(n.index) }"
                >
                  <td class="c-check">
                    <input
                      type="checkbox"
                      :checked="selSet.has(n.index)"
                      :title="`勾选第 ${n.index + 1} 条（可批量设到期日）`"
                      @change="toggleOne(n.index)"
                    />
                  </td>
                  <td class="c-idx idx">#{{ n.index + 1 }}</td>
                  <td class="c-addr mono addr">{{ n.host }}:{{ n.port }}</td>
                  <td class="c-auth">
                    <span class="x-tag mute">{{ n.hasAuth ? '有认证 ' + maskUser(n.user) : '免认证' }}</span>
                  </td>
                  <td class="c-exp">
                    <button
                      class="x-tag pill exp-pill"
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
                  </td>
                  <td class="c-own">
                    <span v-if="usedBy(n.index)" class="x-tag ok">{{ usedBy(n.index) }}</span>
                    <span v-else class="own-none">—</span>
                  </td>
                  <td class="c-live">
                    <span v-if="liveOf(n.index).state === 'probing'" class="x-tag mute">测速中</span>
                    <span
                      v-else-if="liveOf(n.index).state === 'ok'"
                      class="x-tag ok"
                      :title="`实测出口 ${liveOf(n.index).ip} · 往返 ${liveOf(n.index).ms}ms`"
                    >通 {{ liveOf(n.index).ms }}ms</span>
                    <span
                      v-else-if="liveOf(n.index).state === 'dead'"
                      class="x-tag danger"
                      :title="liveOf(n.index).detail"
                    >{{ liveOf(n.index).reason }}</span>
                    <span v-else class="own-none">—</span>
                  </td>
                  <td class="c-ops">
                    <button class="x-mini ico" type="button" :disabled="busy" title="编辑这一条的地址/端口/账号/密码/到期日" @click="openEdit(n)">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9l-4-4L4 16v4z" /></svg>
                    </button>
                    <button
                      class="x-mini danger ico"
                      type="button"
                      :disabled="busy"
                      :title="usedBy(n.index) ? `第 ${n.index + 1} 条被 ${usedBy(n.index)} 占用，不能删` : '从清单里删掉这一条'"
                      @click="askDelete(n)"
                    >
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M9.5 7V4.5h5V7M6.5 7l1 12.5h9L17.5 7" /></svg>
                    </button>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        <div class="preview" v-if="parsed.nodes.length">
          <!-- 2026-12-12 老板：「这是什么意思，添加不了吗」——原来这里照抄清单的 #1 编号，
               看起来跟已存清单第 1 条撞车，改成「待添加 +1」，并写清还没入库 -->
          <div class="prev-head">
            待添加 {{ parsed.count }} 条 · 点右边蓝色的「追加到清单」才真正加进去{{ pendingExpiry ? `，到期日 ${pendingExpiry}` : '' }}{{ dupCount ? `（其中 ${dupCount} 条清单里已经有了，不会重复加）` : '' }}
          </div>
          <div class="prev-row" v-for="(n, i) in previewNodes" :key="i">
            <span class="idx">+{{ i + 1 }}</span>
            <span class="addr mono">{{ n.host }}:{{ n.port }}</span>
            <span class="x-tag mute">{{ n.hasAuth ? '有认证 ' + maskUser(n.user) : '免认证' }}</span>
            <span class="x-tag warn" v-if="inList(n)">清单里已有</span>
          </div>
          <div class="prev-more" v-if="parsed.nodes.length > previewNodes.length">
            还有 {{ parsed.nodes.length - previewNodes.length }} 条，点「追加到清单」后完整显示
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

      <div class="x-card-body res-scroll">
        <div v-if="!envs.length" class="x-empty">
          <svg viewBox="0 0 24 24">
            <rect x="3" y="4" width="18" height="16" rx="2" />
            <path d="M3 9h18M7.5 6.5h.01M10.5 6.5h.01" />
          </svg>
          <span class="x-empty-title">读不到环境列表</span>
          <span class="x-empty-hint">浏览器内核后台没起来？去「环境」页启动后台服务</span>
        </div>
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
          <!-- 2026-12-12 老板：「账号和环境没问题，是 SK5 不通」——节点死了要能换掉。
               不加这个勾，勾环境点分配会保留原节点（等于什么都没做）。 -->
          <label class="swap-force" :title="`勾上后，已分配过的环境也会从闲置里重挑一条 SK5（旧节点回到闲置池，可随后删）`">
            <input type="checkbox" class="chk" v-model="forceSwap" />
            <span>换一条闲置 SK5（不保留原节点）</span>
          </label>
          <div class="x-spacer"></div>
          <button class="x-btn primary" type="button" :disabled="busy || !canAssign" @click="assign">
            {{ busy ? '分配中…' : `确认分配（${picked.length} 个环境）` }}
          </button>
        </div>

        <div v-if="picked.length > effectiveCount" class="x-tip warn">
          <svg viewBox="0 0 24 24"><path d="M12 4l9 16H3z" /><path d="M12 10v4M12 17.2h.01" /></svg>
          <div>清单只有 {{ effectiveCount }} 条，选中了 {{ picked.length }} 个环境 —— 一条环境一条出口，多出来的分不到。</div>
        </div>
        <!-- 台账外的环境：台账表里看不出重复，但它们会跟 0 号环境共用出口 IP -->
        <div v-if="orphans.length" class="x-tip danger">
          <svg viewBox="0 0 24 24"><path d="M12 4l9 16H3z" /><path d="M12 10v4M12 17.2h.01" /></svg>
          <div>
            <b>{{ orphans.length }} 个环境没用上 SK5：{{ orphanNames }}</b>（台账里没有它们）。
            xray 会把这些环境兜底到 <b>0 号节点</b>，跟拿到 0 号的环境共用同一个出口 IP ——
            台账看着没重复，重复就发生在这里。勾上它们重新分配即可；清单不够分就先补几条 SK5。
          </div>
        </div>
        <div
          v-if="msg"
          class="x-tip"
          :class="msgKind === 'err' ? 'danger' : msgKind === 'warn' ? 'warn' : ''"
        >
          <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></svg>
          <div>{{ msg }}</div>
        </div>

        <div v-if="rows.length" class="tbl-wrap">
          <table class="res-table">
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
        <button class="x-mini danger" type="button" :disabled="busy || !storedCount" @click="clearAll">清空清单与台账</button>
      </div>
      <div class="x-card-body res-scroll">
        <div v-if="!slots.length" class="x-empty">
          <svg viewBox="0 0 24 24">
            <path d="M4 5h16v14H4z" /><path d="M4 10h16M9 10v9" />
          </svg>
          <span class="x-empty-title">还没有分配过</span>
          <span class="x-empty-hint">上面粘清单 → 勾环境 → 确认分配</span>
        </div>
        <div v-else class="tbl-wrap">
          <table class="res-table">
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
        </div>

        <div v-if="storedCount" class="pool-view">
          <div class="pool-head">闲置 {{ freeNodes.length }} 条</div>
          <div v-if="!freeNodes.length" class="x-empty">
            <svg viewBox="0 0 24 24"><path d="M4 7h16M4 12h16M4 17h10" /></svg>
            <span class="x-empty-title">暂无闲置节点</span>
            <span class="x-empty-hint">要接新环境先补清单</span>
          </div>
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
      <div class="x-modal" style="width:460px">
        <div class="x-modal-head">
          <h3>编辑第 {{ editing.index + 1 }} 条 SK5</h3>
          <span class="x-spacer"></span>
          <button class="icon-x" type="button" @click="closeEdit">×</button>
        </div>
        <div class="x-modal-body">
          <label class="x-field em-row">
            <span class="x-label">地址</span>
            <input v-model="editing.host" class="x-input mono" spellcheck="false" placeholder="1.2.3.4 或 proxy.example.com" />
          </label>
          <label class="x-field em-row">
            <span class="x-label">端口</span>
            <input v-model="editing.port" class="x-input mono" inputmode="numeric" placeholder="1080" />
          </label>
          <label class="x-field em-row">
            <span class="x-label">账号</span>
            <input v-model="editing.user" class="x-input mono" spellcheck="false" placeholder="留空 = 免认证" />
          </label>
          <label class="x-field em-row">
            <span class="x-label">密码</span>
            <input
              v-model="editing.pass"
              class="x-input mono"
              spellcheck="false"
              :placeholder="editing.hadAuth ? '留空 = 沿用原密码' : '留空 = 没有密码'"
            />
          </label>
          <label class="x-field em-row">
            <span class="x-label">到期日</span>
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
              <span v-if="editingExpiryHint" class="x-tag" :class="editingExpiryHint.state === 'expired' ? 'danger' : 'warn'">
                {{ editingExpiryHint.text }}
              </span>
            </div>
          </label>
          <div v-if="editError" class="x-tip danger">
            <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></svg>
            <div>{{ editError }}</div>
          </div>
          <p class="em-tip">
            序号 #{{ editing.index + 1 }} 不变，台账不动；这条已被环境占用的话，那个环境下次开浏览器才走新出口。
            账号留空 = 免认证（原密码一起清掉）。到期日留空 = 不提醒续费。
          </p>
        </div>
        <div class="x-modal-foot">
          <button class="x-btn ghost" type="button" :disabled="busy" @click="closeEdit">取消</button>
          <button class="x-btn primary" type="button" :disabled="busy" @click="submitEdit">
            {{ busy ? '保存中…' : '保存' }}
          </button>
        </div>
      </div>
    </div>

    <!-- 批量设置到期日：十几个一起买的节点一次设完 -->
    <div v-if="bulkEditing" class="mask" @click.self="closeBulk">
      <div class="x-modal" style="width:460px">
        <div class="x-modal-head">
          <h3>{{ selNodes.length ? `给选中的 ${selNodes.length} 条设到期日` : `给全部 ${bulkEditing.indexes.length} 条设到期日` }}</h3>
          <span class="x-spacer"></span>
          <button class="icon-x" type="button" @click="closeBulk">×</button>
        </div>
        <div class="x-modal-body">
          <label class="x-field em-row">
            <span class="x-label">到期日</span>
            <div class="em-exp">
              <input v-model="bulkEditing.expiresAt" class="x-input mono" type="date" />
              <button class="x-mini" type="button" title="清空（不设到期日）" @click="bulkEditing.expiresAt = ''">
                清空
              </button>
              <span v-if="bulkHint" class="x-tag" :class="bulkHint.state === 'expired' ? 'danger' : 'warn'">{{ bulkHint.text }}</span>
            </div>
          </label>
          <div class="em-quick">
            <span class="em-quick-label">快捷：</span>
            <button class="x-mini" type="button" @click="setBulkQuick(30)">+30 天</button>
            <button class="x-mini" type="button" @click="setBulkQuick(90)">+90 天</button>
            <button class="x-mini" type="button" @click="setBulkQuick(180)">+180 天</button>
            <button class="x-mini" type="button" @click="setBulkQuick(365)">+1 年</button>
          </div>
          <div v-if="bulkError" class="x-tip danger">
            <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></svg>
            <div>{{ bulkError }}</div>
          </div>
          <p class="em-tip">
            只改这 {{ bulkEditing.indexes.length }} 条的到期日，地址/账号/密码一个字不动，台账也不动。
            出口配置不需要重建内核，点下面「确认设成 {{ bulkEditing.expiresAt || '…' }}」就生效。
          </p>
        </div>
        <div class="x-modal-foot">
          <button class="x-btn ghost" type="button" :disabled="busy" @click="closeBulk">取消</button>
          <button class="x-btn primary" type="button" :disabled="busy" @click="submitBulkExpiry">
            {{ busy ? '设置中…' : `确认设成 ${bulkEditing.expiresAt || '…'}（${bulkEditing.indexes.length} 条）` }}
          </button>
        </div>
      </div>
    </div>
    <!-- 一键删掉不通的：先把「删几条 / 解绑谁 / 剩多少」摆清楚，再点确认 -->
    <div v-if="purgeOpen" class="mask" @click.self="purgeOpen = false">
      <div class="x-modal" style="width:560px">
        <div class="x-modal-head">
          <h3>删掉 {{ purgePlan.targets.length }} 条不通的 SK5</h3>
          <span class="x-spacer"></span>
          <button class="icon-x" type="button" @click="purgeOpen = false">×</button>
        </div>
        <div class="x-modal-body purge-body">
          <div class="purge-stats">
            <div v-for="r in purgePlan.reasons" :key="r.key" class="purge-stat" :class="r.tone">
              <span class="ps-k">{{ r.key }}</span>
              <span class="ps-v">{{ r.count }}<i>条</i></span>
            </div>
          </div>

          <div class="purge-flow">
            <span class="pf-box">清单 {{ purgePlan.total }} 条</span>
            <span class="pf-arrow">→</span>
            <span class="pf-box keep">剩 {{ purgePlan.left }} 条</span>
          </div>

          <div v-if="purgePlan.envs.length" class="purge-envs">
            <div class="pe-head">
              <span class="pe-dot"></span>
              {{ purgePlan.envs.length }} 个环境解绑，代理改回直连
            </div>
            <div class="pe-chips">
              <span v-for="e in purgePlan.envs" :key="e" class="pe-chip">{{ e }}</span>
            </div>
          </div>

          <ul class="purge-tips">
            <li>被删条目后面每条的序号往前挪，其他环境的绑定跟着自动重排，不会指错出口。</li>
            <li v-if="purgePlan.hasAuthFail">认证失败多半是账号没开通或密码不对，删掉后拿原始清单找卖家补。</li>
            <li>删之前这份清单自动进备份，删错了在「恢复最近备份」里找回。</li>
          </ul>
        </div>
        <div class="x-modal-foot">
          <button class="x-btn ghost" type="button" :disabled="busy" @click="purgeOpen = false">取消</button>
          <button class="x-btn danger" type="button" :disabled="busy" @click="doPurgeDead">
            {{ busy ? '删除中…' : `确认删除 ${purgePlan.targets.length} 条` }}
          </button>
        </div>
      </div>
    </div>
    <!-- 导出 SK5 清单（2026-12-10 老板：「配置的 SK5 能不能也做账号一样这种，方便复制或者导出」）
         内容由主进程直接读 data/proxy-nodes.json 拼完整 host:port:user:pass ——
         上面表里那份是脱敏的（只有 user，没有 pass），拿不到密码就没法交付给别人。 -->
    <div v-if="exportOpen" class="mask" @click.self="exportOpen = false">
      <div class="x-modal" style="width:520px">
        <div class="x-modal-head">
          <h3>导出 SK5 清单 · {{ exportCount }} 条</h3>
          <span class="x-spacer"></span>
          <button class="icon-x" type="button" @click="exportOpen = false">×</button>
        </div>
        <div class="x-modal-body">
          <textarea class="x-input export-text" :value="exportText" readonly spellcheck="false"></textarea>
        </div>
        <div class="x-modal-foot">
          <button class="x-btn ghost" type="button" @click="exportOpen = false">关闭</button>
          <button class="x-btn" type="button" @click="copyExport">复制到剪贴板</button>
          <button class="x-btn primary" type="button" @click="saveExport">保存为 txt 文件</button>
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
// 粘贴区「这批到期日」：加到本次新进来的节点上，已有节点的到期日不动
const pendingExpiry = ref('');
const envs = ref([]);
const picked = ref([]);
/**
 * 2026-12-12 老板：「账号和环境没问题，是 SK5 不通」→ 要能把死了的节点换掉。
 * 默认 false（保留原节点，IP 不漂移）；勾上 = 已分配过的环境也从闲置里重挑一条。
 */
const forceSwap = ref(false);
const rows = ref([]);
const busy = ref(false);
const msg = ref('');
const msgKind = ref('mute');
const status = ref({ configured: false, running: false, sk5: { nodes: [], slots: [] } });
const storedCount = ref(0);

/* ── 导出已存清单（2026-12-10 老板：「配置的 SK5 能不能也做账号一样这种，方便复制或者导出」）
   表里那份是 publicNode 脱敏后的，只有 user 没有 pass，所以文本必须由主进程读
   data/proxy-nodes.json 现拼（`proxy:exportSk5`），这里只负责显示/复制/存盘。 */
const exportOpen = ref(false);
const exportText = ref('');
const exportCount = ref(0);

async function openExport() {
  if (typeof api.proxyExportSk5 !== 'function') return;
  busy.value = true;
  try {
    const r = await api.proxyExportSk5({});
    if (!r || !r.ok) {
      msg.value = '❌ ' + ((r && r.message) || '导出失败');
      msgKind.value = 'err';
      return;
    }
    exportText.value = r.text;
    exportCount.value = r.count;
    exportOpen.value = true;
  } catch (e) {
    msg.value = `❌ 导出失败：${e.message}`;
    msgKind.value = 'err';
  } finally {
    busy.value = false;
  }
}

async function copyExport() {
  try {
    await navigator.clipboard.writeText(exportText.value);
    msg.value = `✅ 已复制 ${exportCount.value} 条 SK5 清单`;
    msgKind.value = 'ok';
  } catch (e) {
    msg.value = `❌ 复制失败：${e.message}`;
    msgKind.value = 'err';
  }
}

async function saveExport() {
  if (typeof api.exportAccountsText !== 'function') return;
  try {
    const r = await api.exportAccountsText({
      text: exportText.value,
      defaultName: `xnow-SK5-${new Date().toISOString().slice(0, 10)}`,
    });
    if (r && r.ok) {
      msg.value = `✅ 已保存 ${exportCount.value} 条 SK5：${r.file}`;
      msgKind.value = 'ok';
    } else if (r && !r.canceled) {
      msg.value = `❌ 保存失败：${r.message || '未知原因'}`;
      msgKind.value = 'err';
    }
  } catch (e) {
    msg.value = `❌ 保存失败：${e.message}`;
    msgKind.value = 'err';
  }
}
// 清单备份（每次覆盖前自动存一份）：出事能退回去
const backups = ref([]);

const previewNodes = computed(() => parsed.value.nodes.slice(0, 8));
/**
 * 2026-12-13 老板「点了几次还是这样」：粘贴时就把「清单里已有」标出来，别让人点了才发现加不进去。
 * 判重口径必须与 engine.js 的 nodeKey 一致（host/user 去空白转小写 + 端口 + 账号），
 * 否则会出现「预览没提示、点下去却被当重复跳过」——就是这个 bug 的原样复发。
 */
function dupKey(n) {
  return `${String(n?.host || '').trim().toLowerCase()}:${Number(n?.port) || 0}:${String(n?.user || '').trim().toLowerCase()}`;
}
function inList(n) {
  if (!n) return false;
  const k = dupKey(n);
  return (allNodes.value || []).some((x) => dupKey(x) === k);
}
const dupCount = computed(() => (parsed.value.nodes || []).filter((n) => inList(n)).length);
const slots = computed(() => (status.value.sk5?.slots || []));
const sortedSlots = computed(() => [...slots.value].sort((a, b) => String(a.env).localeCompare(String(b.env), 'en', { numeric: true })));
// 清单条数：优先用刚解析的；粘贴框空了（重启应用后）就用已落盘的那份，
// 否则「确认分配」会永远是灰的 —— 清单明明还在磁盘上。
const effectiveCount = computed(() => Math.max(parsed.value.count || 0, storedCount.value || 0));
const canAssign = computed(() => picked.value.length > 0 && picked.value.length <= effectiveCount.value && effectiveCount.value > 0);

// 台账没覆盖的环境（status.sk5.orphans = 浏览器内核全部环境 × 台账）。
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

// ── 节点体检：进页面自动逐条测「通不通 / 不通是什么问题」 ──
// 2026-12-12 老板：「已经存的所有 SK5，打开这个页面都要自动测试通不通，不通是什么问题」
// 分批要进度：54 条一次性等 40 秒，界面看起来像卡死
const probe = ref({ running: false, done: 0, total: 0, at: 0, live: 0, dead: 0, byIdx: new Map(), sig: '' });
const PROBE_BATCH = 12;
let lastProbeAt = 0;

// 清单指纹：探测结果是按 index 存的，清单增删/改地址后 index 会漂，
// 拿旧结论去删人就是删错条。记下探测时的指纹，对不上就当没有结论（等重测）。
function nodeSig() {
  return allNodes.value.map((n) => `${n.host}:${n.port}:${n.user || ''}`).join('|');
}

function liveOf(i) {
  const hit = probe.value.byIdx.get(Number(i));
  if (hit) return hit;
  return probe.value.running ? { state: 'probing' } : { state: 'none' };
}

async function runProbe(force = false) {
  if (probe.value.running) return;
  if (typeof api?.proxyProbeNodes !== 'function') return;
  const nodes = allNodes.value;
  if (!nodes.length) return;
  // 30 秒内不重复打：页面里切来切去会把节点服务器当扫描打，表现是一批假「认证失败」
  if (!force && Date.now() - lastProbeAt < 30000) return;
  lastProbeAt = Date.now();
  const sig = nodeSig();
  const byIdx = new Map();
  probe.value = { running: true, done: 0, total: nodes.length, at: 0, live: 0, dead: 0, byIdx: new Map(), sig };
  for (let i = 0; i < nodes.length; i += PROBE_BATCH) {
    const indexes = nodes.slice(i, i + PROBE_BATCH).map((n) => Number(n.index));
    let r = null;
    try {
      r = await api.proxyProbeNodes({ indexes });
    } catch (_) {
      r = null;
    }
    for (const x of r?.results || []) {
      byIdx.set(Number(x.index), {
        state: x.ok ? 'ok' : 'dead',
        ip: x.ip,
        reason: x.reason || '失败',
        detail: x.detail || '',
        ms: x.ms,
      });
    }
    const live = [...byIdx.values()].filter((v) => v.state === 'ok').length;
    probe.value = {
      running: true,
      done: byIdx.size,
      total: nodes.length,
      at: 0,
      live,
      dead: byIdx.size - live,
      byIdx: new Map(byIdx),
      sig,
    };
  }
  const live = [...byIdx.values()].filter((v) => v.state === 'ok').length;
  probe.value = {
    running: false,
    done: byIdx.size,
    total: nodes.length,
    at: Date.now(),
    live,
    dead: byIdx.size - live,
    byIdx,
    sig,
  };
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
  // 有勾选只改勾选的；没勾选（清单头部那个常显按钮）默认对**全部**节点
  const targets = selNodes.value.length ? [...selNodes.value] : allNodes.value.map((n) => Number(n.index));
  if (!targets.length) return;
  bulkError.value = '';
  // 选中的都是同一天到期时直接带出来，省得重选
  const dates = [...new Set(targets.map((i) => String(expOf(i).date || '')))];
  bulkEditing.value = { expiresAt: dates.length === 1 ? dates[0] : '', indexes: targets };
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
  const indexes = [...(bulkEditing.value.indexes || [])];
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

// ── 一键删掉不通的：清单 + 台账 + 环境档案交给主进程，这里只负责说清后果 ──
const deadTargets = computed(() => {
  if (probe.value.running || !probe.value.at) return [];
  if (probe.value.sig !== nodeSig()) return []; // 清单变过：旧结论按 index 已经对不上号了，等重测
  const out = [];
  for (const n of allNodes.value) {
    const hit = probe.value.byIdx.get(Number(n.index));
    if (hit && hit.state === 'dead') {
      out.push({
        index: Number(n.index),
        host: n.host,
        port: n.port,
        user: n.user || '',
        reason: hit.reason || '查不出原因',
      });
    }
  }
  return out;
});
const deadCount = computed(() => deadTargets.value.length);
const purgeOpen = ref(false);

// 弹窗里要摆的数：删几条、按什么原因、解绑哪些环境、剩多少
const purgePlan = computed(() => {
  const targets = deadTargets.value;
  const total = allNodes.value.length;
  const counts = new Map();
  for (const t of targets) counts.set(t.reason, (counts.get(t.reason) || 0) + 1);
  const reasons = [...counts.entries()].map(([key, count]) => ({
    key,
    count,
    tone: key === '认证失败' ? 'warn' : 'bad',
  }));
  const envs = targets.map((t) => usedBy(t.index)).filter(Boolean);
  return { targets, total, left: total - targets.length, reasons, envs, hasAuthFail: counts.has('认证失败') };
});

function openPurge() {
  if (busy.value || !deadCount.value) return;
  purgeOpen.value = true;
}

async function doPurgeDead() {
  if (busy.value) return;
  if (typeof api.proxyPurgeDead !== 'function') return;
  const targets = deadTargets.value;
  if (!targets.length) return;
  busy.value = true;
  msg.value = '';
  try {
    const r = await api.proxyPurgeDead({ targets });
    if (!r?.ok) {
      msg.value = '❌ ' + (r?.message || '删除失败');
      msgKind.value = 'err';
      return;
    }
    purgeOpen.value = false;
    const bad = [];
    if (r.unboundFailed && r.unboundFailed.length) {
      bad.push(`${r.unboundFailed.length} 个环境没解绑成功：${r.unboundFailed.join('、')}（去环境设置里把代理清空）`);
    }
    if (r.restart === 'deferred') {
      bad.push(`${(r.activeEnvs || []).length} 个环境正开着，内核没重启，关掉它们或重启应用后生效`);
    }
    if (r.restart === 'failed') bad.push('内核没重建成功，去「日志」页看看');
    msg.value =
      `✅ 已删掉 ${r.removed} 条不通的 SK5，清单剩 ${r.count} 条` +
      (r.unbound && r.unbound.length ? `；${r.unbound.length} 个环境已解绑：${r.unbound.join('、')}` : '') +
      (r.stale ? `（${r.stale} 条因为清单刚改过没删，重测后再点一次）` : '') +
      (bad.length ? `；${bad.join('；')}` : '');
    msgKind.value = bad.length ? 'warn' : 'ok';
    await loadAll();
    runProbe(true); // 删完立刻重测剩下的，别让「不通 N 条」停在旧数字上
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
    const r = await api.proxySaveSk5({ text: text.value, mode, expiresAt: pendingExpiry.value });
    if (!r?.ok) {
      msg.value = '❌ ' + (r?.message || '保存失败');
      msgKind.value = 'err';
    } else {
      // 2026-12-13 老板：「点了几次还是这样，点一次不行吗」——根因是这条早就在清单里，
      // 每次点都被当重复跳过，而粘贴框从不清空、预览块一直挂着，看着像点了没反应。
      // 所以：① 全重复时明说它已经是清单第几条；② 不管加了几条，点完就清空粘贴框。
      const dup =
        r.mode === 'merge' && !r.added && r.skipped
          ? (() => {
              const first = parsed.value.nodes[0];
              if (!first) return '';
              const at = allNodes.value.findIndex((n) => dupKey(n) === dupKey(first));
              // 行号用节点自己的 index（=界面上的 #N），不用数组下标：readNodes 会过滤缺端口的坏节点，下标可能错位
              return at >= 0 ? `（它已经是清单第 ${(allNodes.value[at].index ?? at) + 1} 条）` : '';
            })()
          : '';
      if (r.mode === 'merge' && !r.added && r.skipped) {
        msg.value = `⚠️ 这 ${r.skipped} 条清单里都已经有了${dup}，没有重复添加；清单仍是 ${r.count} 条`;
        msgKind.value = 'warn';
      } else {
        const kind = r.mode === 'merge'
          ? `追加 ${r.added} 条${r.skipped ? `（${r.skipped} 条已存在跳过）` : ''}，现在共 ${r.count} 条`
          : `替换为 ${r.count} 条`;
        msg.value = `✅ 已${kind}${r.expiresAt && (r.mode === 'replace' || r.added) ? `，到期日 ${r.expiresAt}` : ''}${r.assigned ? `，${r.assigned} 个环境已按台账接上` : ''}${
          r.exitIp ? `；0 号端口出口 ${r.exitIp}` : r.probeError ? `；0 号端口没测通：${r.probeError}` : ''
        }${r.kernelError ? `；⚠️ 内核没起来：${r.kernelError}` : ''}`;
        msgKind.value = r.kernelError ? 'err' : r.exitIp ? 'ok' : 'warn';
      }
      if (r.expiresAt) pendingExpiry.value = '';
      text.value = '';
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
    // picked 是 Vue 的 reactive 数组（Proxy），直接过 IPC 会报 "An object could not be cloned."，
    // 这里落成纯数组再发。
    const r = await api.proxyAssignSk5({ envs: JSON.parse(JSON.stringify(picked.value)), force: forceSwap.value });
    rows.value = Array.isArray(r?.rows) ? r.rows : [];
    if (!r?.ok) {
      msg.value = '⚠️ ' + (r?.message || '分配没成功');
      msgKind.value = 'err';
    } else {
      const ips = rows.value.map((x) => x.exitIp).filter(Boolean);
      msg.value = `✅ ${rows.value.length} 个环境各自走一条 SK5，出口互不相同${ips.length ? `（${new Set(ips).size} 个不同 IP）` : ''}${
        forceSwap.value ? '；已按「换一条闲置 SK5」重挑节点，旧节点回到闲置池' : ''
      }`;
      msgKind.value = 'ok';
      if (forceSwap.value) forceSwap.value = false;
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

onMounted(async () => {
  await loadAll();
  runProbe();
});
</script>

<style scoped>
.page { display: flex; flex-direction: column; gap: var(--sp-4); }

/* ── 页头 ── */
.x-head { flex-wrap: nowrap; padding-bottom: 0; }
.x-head h1,
.x-head .x-tabs,
.x-head > button,
.x-head > .x-tag { flex: 0 0 auto; white-space: nowrap; }
.x-head .x-sub {
  flex: 0 1 auto;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.x-head .x-spacer { flex: 1 1 auto; min-width: 8px; }

.mono { font-family: var(--font-mono); font-size: var(--fs-subhead); }
.mono-txt { font-family: var(--font-mono); letter-spacing: 0; line-height: 1.55; }

/* ── 「更多」收起低频/危险操作：就地展开，不做浮层（卡片 overflow 会裁掉浮层）── */
.more { position: relative; flex: 0 0 auto; }
.more > summary {
  list-style: none;
  cursor: pointer;
  user-select: none;
}
.more > summary::-webkit-details-marker { display: none; }
.more > summary::marker { content: ''; }
.more-menu {
  display: flex;
  align-items: center;
  gap: 6px;
  padding-left: 8px;
}
.more-menu .x-mini { flex: 0 0 auto; }

/* ── 粘贴区 ── */
.paste-block { display: flex; flex-direction: column; gap: var(--sp-2); padding-top: 6px; }
.paste-head { display: flex; align-items: baseline; gap: 10px; }
.paste-head .x-label { font-size: var(--fs-callout); font-weight: 600; color: var(--text); }
.paste-block .x-textarea { width: 100%; box-sizing: border-box; }
.paste-actions {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  flex-wrap: wrap;
}
.paste-actions .x-spacer { flex: 1 1 auto; }
.paste-note { font-size: var(--fs-subhead); color: var(--text-3); }
/* 这批到期日：只在粘新区出现，跟着粘贴走，避免和已有清单的到期日混淆 */
.paste-exp {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--fs-subhead);
  color: var(--text-3);
  padding-right: 10px;
  border-right: 1px solid var(--border);
  flex: none;
}
.paste-exp input.x-input {
  width: 138px;
  height: var(--ctl-h-sm);
  padding: 0 6px;
  font-size: var(--fs-subhead);
  box-sizing: border-box;
}
.paste-exp span { white-space: nowrap; }

/* ── 已存清单 ── */
.list-block {
  margin-top: var(--sp-4);
  padding-top: var(--sp-3);
  border-top: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  gap: var(--sp-2);
}
.list-head { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; row-gap: 6px; }
.list-head .x-label { font-size: var(--fs-callout); font-weight: 600; color: var(--text); }
.list-head .x-spacer { flex: 1 1 auto; min-width: 8px; }

/* 表格统一交给全局 .x-card thead th / tbody td，这里只控列宽与不换行 */
.tbl-wrap { overflow-x: auto; }
.node-table { min-width: 820px; }
.node-table td { white-space: nowrap; }
.node-table .c-check { width: 34px; }
.node-table .c-check input {
  width: 13px;
  height: 13px;
  cursor: pointer;
  accent-color: var(--brand-fill);
}
.node-table .c-idx { width: 48px; }
.node-table .idx { color: var(--text-3); font-variant-numeric: tabular-nums; }
.node-table .c-addr,
.node-table .addr { color: var(--text); }
.node-table .c-exp { width: 190px; }
.node-table .c-own,
.node-table .c-live { width: 108px; }
.node-table .own-none { color: var(--text-3); }
.node-table .c-ops {
  width: 84px;
  text-align: right;
  white-space: nowrap;
}
.node-table .c-ops .x-mini + .x-mini { margin-left: 6px; }
/* 行内图标按钮（编辑 / 删除）：只留图标，省列宽，也和「启动」那种文字按钮区分开 */
.node-table .c-ops .x-mini.ico { padding: 0 6px; }
/* 已过期整行左侧一条红边：扫一眼就知道是哪几条要续费 */
.node-table tbody tr.is-expired { box-shadow: inset 2px 0 0 var(--danger); }
/* 勾选中的行：淡品牌底，批量操作前能一眼数清选中了哪几条 */
.node-table tbody tr.is-picked { background: var(--brand-soft); }

/* 到期胶囊：点一下直接进编辑弹窗（这是用户最常想改的一列） */
.exp-pill {
  cursor: pointer;
  font-family: var(--font-ui);
  background: var(--surface-2);
  border-color: var(--border);
  color: var(--text-2);
  gap: 6px;
}
.exp-pill .exp-date { font-variant-numeric: tabular-nums; color: var(--text-2); }
.exp-pill .exp-left { color: var(--text-3); }
.exp-pill:disabled { cursor: default; opacity: 0.6; }
.exp-pill.none { border-style: dashed; color: var(--text-3); }
.exp-pill.soon { color: var(--warn); background: var(--warn-soft); border-color: var(--warn-line); }
.exp-pill.soon .exp-left { color: var(--warn); }
.exp-pill.expired { color: var(--danger); background: var(--danger-soft); border-color: var(--danger-line); }
.exp-pill.expired .exp-left { color: var(--danger); font-weight: 600; }

/* 批量操作条（勾了才出现） */
.bulk-bar {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  padding: 7px 10px;
  border-radius: var(--r-sm);
  border: 1px solid var(--brand-line);
  background: var(--brand-soft);
  font-size: var(--fs-subhead);
}
.bulk-bar .bulk-count { color: var(--text); font-weight: 600; }
.bulk-bar .x-mini { flex: none; }
.bulk-bar .x-spacer { flex: 1 1 auto; }

/* ── 待添加预览 ── */
.preview { display: flex; flex-direction: column; gap: 4px; margin-top: var(--sp-3); }
.prev-head { font-size: var(--fs-subhead); color: var(--text-3); padding-left: 2px; }
.prev-row { display: flex; align-items: center; gap: 10px; font-size: var(--fs-subhead); }
.prev-row .idx { color: var(--brand); font-weight: 600; font-family: var(--font-mono); min-width: 22px; }
.prev-row .addr { color: var(--text); }
.prev-more { color: var(--text-3); font-size: var(--fs-subhead); padding-left: 42px; }

/* 没认出来的行 */
.rejected { margin-top: var(--sp-3); font-size: var(--fs-subhead); color: var(--text-2); }
.rejected summary { cursor: pointer; color: var(--text-3); }
.rj-row { display: flex; gap: 10px; padding: 3px 0; }
.rj-row .rt { color: var(--text-3); max-width: 360px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rj-row .rr { color: var(--warn); }

/* 备份行 */
.backup-row {
  display: flex;
  align-items: center;
  gap: var(--sp-3);
  margin-top: var(--sp-3);
  padding-top: var(--sp-2);
  border-top: 1px solid var(--border);
}
.bk-text { font-size: var(--fs-subhead); color: var(--text-3); }

/* ── 分配：平台分组 ── */
.res-scroll { overflow-x: auto; }
.plat-groups { display: flex; flex-direction: column; gap: var(--sp-3); padding-top: 6px; }
.plat-group {
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  background: var(--surface-2);
  padding: 10px 12px;
}
.plat-head { display: flex; align-items: center; gap: 10px; margin-bottom: var(--sp-2); }
.plat-name { font-weight: 600; font-size: var(--fs-callout); color: var(--text); }
.env-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: var(--sp-2); }
.env-item {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  padding: 7px 10px;
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  background: var(--surface);
  font-size: var(--fs-callout);
  cursor: pointer;
  transition: border-color var(--dur-1) var(--ease);
}
.env-item:hover { border-color: var(--border-strong); }
.env-item input[type='checkbox'] { accent-color: var(--brand-fill); }
.env-item .en { font-weight: 600; color: var(--text); }
.env-item .ep { color: var(--text-3); font-size: var(--fs-subhead); margin-left: auto; }

.row-actions {
  margin-top: var(--sp-4);
  display: flex;
  gap: var(--sp-2);
  align-items: center;
  flex-wrap: wrap;
}
.row-actions .x-spacer { flex: 1 1 auto; }
/* 「换一条闲置 SK5」勾选项：跟按钮同排，字号对齐小按钮 */
.swap-force {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--fs-subhead);
  color: var(--text-2);
  cursor: pointer;
  user-select: none;
}
.swap-force .chk { accent-color: var(--brand-fill); }

/* 分配结果 / 台账表 */
.res-table { width: 100%; min-width: 720px; margin-top: var(--sp-3); }

/* ── 台账：闲置池 ── */
.pool-view { margin-top: var(--sp-4); }
.pool-head {
  font-size: var(--fs-callout);
  font-weight: 600;
  color: var(--text-2);
  margin-bottom: var(--sp-2);
}
.pool-grid { display: flex; flex-wrap: wrap; gap: 6px; }
.pool-item {
  font-size: var(--fs-subhead);
  padding: 3px 8px;
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  color: var(--text-2);
  background: var(--surface-2);
}

/* ── 遮罩：纯黑 62%，不用玻璃模糊 ── */
.mask {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.62);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 100;
}
.mask .x-modal { max-height: calc(100vh - 64px); }
.x-modal-head .x-spacer { flex: 1; }
/* 弹窗右上角关闭：图标按钮，和正文同色阶，不抢主按钮 */
.icon-x {
  width: 24px;
  height: 24px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--text-3);
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
  transition: background var(--dur-1) var(--ease), color var(--dur-1) var(--ease);
}
.icon-x:hover { background: var(--ctl-bg-hover); color: var(--text); }

/* 弹窗里的字段行：标签 96 + 控件 */
.em-row { grid-template-columns: 72px minmax(0, 1fr); align-items: center; padding: 8px 0; }
.em-row .x-label { font-size: var(--fs-callout); color: var(--text-2); }
.em-row .x-input { width: 100%; }
.em-exp { display: flex; align-items: center; gap: var(--sp-2); flex-wrap: wrap; }
.em-exp .x-input { flex: 1 1 160px; }
.em-quick { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.em-quick-label { font-size: var(--fs-subhead); color: var(--text-3); }
.em-tip { margin: 0; font-size: var(--fs-subhead); color: var(--text-3); line-height: 1.6; }

/* ── 「删掉不通的」弹窗：数字先行，危险动作看得见后果 ── */
.purge-body { display: flex; flex-direction: column; gap: var(--sp-3); }
.purge-stats { display: flex; flex-wrap: wrap; gap: var(--sp-2); }
.purge-stat {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 132px;
  padding: 10px 12px;
  border-radius: var(--r-sm);
  background: var(--surface-2);
  border: 1px solid var(--border);
}
.purge-stat .ps-k { font-size: var(--fs-subhead); color: var(--text-2); }
.purge-stat .ps-v { font-size: 22px; font-weight: 600; line-height: 1.1; letter-spacing: -0.2px; color: var(--text); }
.purge-stat .ps-v i { margin-left: 3px; font-size: var(--fs-subhead); font-style: normal; font-weight: 400; color: var(--text-3); }
.purge-stat.warn .ps-v { color: var(--warn); }
.purge-stat.bad .ps-v { color: var(--danger); }
.purge-flow { display: flex; align-items: center; gap: var(--sp-2); }
.pf-box {
  flex: 1;
  padding: 8px 10px;
  border-radius: var(--r-sm);
  background: var(--surface-2);
  color: var(--text-2);
  font-size: var(--fs-callout);
  text-align: center;
}
.pf-box.keep { background: var(--ok-soft); color: var(--ok); font-weight: 600; }
.pf-arrow { color: var(--text-3); font-size: var(--fs-callout); }
.purge-envs {
  padding: 10px 12px;
  border-radius: var(--r-sm);
  background: var(--danger-soft);
  border: 1px solid var(--danger-line);
}
.pe-head { display: flex; align-items: center; gap: 6px; font-size: var(--fs-callout); font-weight: 600; color: var(--danger); }
.pe-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--danger); flex: none; }
.pe-chips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: var(--sp-2); }
.pe-chip {
  padding: 2px 8px;
  border-radius: var(--r-pill);
  background: var(--surface);
  border: 1px solid var(--border);
  color: var(--text);
  font-family: var(--font-mono);
  font-size: var(--fs-subhead);
}
.purge-tips { margin: 0; padding-left: 18px; color: var(--text-3); font-size: var(--fs-subhead); line-height: 1.7; }

/* 导出弹窗的文本框：等宽 + 不折行（一条 SK5 一行，折行会把 host:port:user:pass 看串） */
.export-text {
  width: 100%;
  height: 320px;
  resize: vertical;
  font-family: var(--font-mono);
  font-size: var(--fs-subhead);
  line-height: 1.6;
  white-space: pre;
  overflow: auto;
}

@media (max-width: 1000px) {
  .plat-groups { gap: var(--sp-2); }
  .env-grid { grid-template-columns: minmax(0, 1fr); }
}
</style>
