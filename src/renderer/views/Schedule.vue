<template>
  <div class="page">
    <!-- 顶部整块（标题栏 + 页签 + ⋯菜单 + 保存反馈）一起 sticky：
         只粘标题栏不够 —— 反馈条和页签滚走了，用户点完「保存全部」看不到结果（2026-12-13 复审） -->
    <div class="page-top">
    <!-- 标题栏 -->
    <div class="x-head">
      <h1>任务设定</h1>
      <span class="x-spacer"></span>
      <button class="x-btn primary" :disabled="saving" @click="save">
        <svg viewBox="0 0 24 24"><path d="M5 4h11l3 3v13H5z" /><path d="M9 4v5h6V4" /><path d="M9 15h6" /></svg>
        {{ saving ? '保存中…' : '保存全部' }}
      </button>
      <!-- 标题栏「⋯」：整页只有「保存全部」值得常驻，批量开关属于偶尔用一次 -->
      <div class="head-more">
        <button class="x-mini headmore" :class="{ on: headMenu }" title="批量开关" @click="headMenu = !headMenu">⋯</button>
        <div v-if="headMenu" class="head-acts">
          <button class="x-mini danger" :disabled="!selIds.length || saving" @click="removeSelected">
            删除所选 {{ selIds.length || '' }} 个
          </button>
          <button class="x-mini" @click="toggleAll(true); headMenu = false">全部开启</button>
          <button class="x-mini" @click="toggleAll(false); headMenu = false">全部关闭</button>
        </div>
      </div>
    </div>

    <!--
      三个页签（2026-12-13 重排）：整页原来把「懒人设定 / 采集 / 闹钟」三块纵向堆着，
      加上说明文字要滚一屏多才好找。现在一次只显示一块，页签上带数量，点一下就到。
      用 v-show 不销毁 DOM —— 所有编辑状态、输入焦点、未保存改动都原样留着。
    -->
    <div class="x-tabs">
      <button class="x-tab" :class="{ on: tab === 'auto' }" @click="tab = 'auto'">
        自动任务<span class="tab-n">{{ groups.length }}</span>
      </button>
      <button class="x-tab" :class="{ on: tab === 'alarm' }" @click="tab = 'alarm'">
        闹钟<span class="tab-n">{{ jobs.filter(j => j.mode !== 'collect').length }}</span>
      </button>
      <button class="x-tab" :class="{ on: tab === 'collect' }" @click="tab = 'collect'">
        采集<span class="tab-n">{{ collectTime }}</span>
      </button>
    </div>

    <!-- 保存反馈 -->
    <div v-if="saveError" class="x-tip warn">
      <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></svg>
      <span>{{ saveError }}</span>
    </div>
    <div v-else-if="saved" class="x-tip ok">
      <svg viewBox="0 0 24 24"><path d="m5 13 4 4L19 7" /></svg>
      <span>已保存，调度器已重新加载（1 分钟内生效）</span>
    </div>
    <!-- 自动取消被封禁账号的勾选：不提示的话用户只会发现"账号数少了"，不知道为什么 -->
    <div v-if="autoNote && !saveError && !saved" class="x-tip warn">
      <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></svg>
      <span>{{ autoNote }}</span>
    </div>

    </div><!-- /page-top -->

    <!-- 顶部指标：全部取自现有数据源，不新增字段 -->
    <div class="stats">
      <div class="x-stat">
        <span class="x-stat-val">{{ jobs.filter(j => j.mode !== 'collect').length }}</span>
        <span class="x-stat-label">闹钟总数</span>
      </div>
      <div class="x-stat ok">
        <span class="x-stat-val">{{ jobs.filter(j => j.mode !== 'collect' && j.enabled).length }}</span>
        <span class="x-stat-label">已开启</span>
      </div>
      <div class="x-stat accent">
        <span class="x-stat-val">{{ groups.length }}</span>
        <span class="x-stat-label">自动任务组</span>
      </div>
      <div class="x-stat" :class="{ warn: !collectSchedActive }">
        <span class="x-stat-val">{{ collectSchedActive ? collectSchedTime : '未启用' }}</span>
        <span class="x-stat-label">每日采集</span>
      </div>
    </div>

    <!-- 懒人设定：一个组 = 多平台 × 多任务，跑一次或循环跑，到点自己跑不用人守 -->
    <div class="x-card" v-show="tab === 'auto'">
      <div class="x-card-head">
        <span class="x-ic">
          <svg viewBox="0 0 24 24"><path d="M12 3v3" /><circle cx="12" cy="14" r="7" /><path d="M12 11v3l2 2" /></svg>
        </span>
        <h2>懒人设定</h2>
        <span class="x-hint">
          {{ groups.length }} 个组 · 今天会跑 {{ groupsPreview.expandedCount }} 个任务
          <template v-if="groups.length">· 一个组里可以同时放多个平台、多个任务</template>
        </span>
        <span class="x-spacer"></span>
      </div>

      <!-- 正在跑的那一轮：长任务跑起来后这里常驻，随时可以停 -->
      <div v-if="runNow" class="lazy-runbar" :class="{ stopping: runNow.stopRequested }">
        <span class="lazy-dot"></span>
        <span class="lazy-runtxt">
          正在跑：<b>{{ runNow.label || ('#' + runNow.jobId) }}</b> · 已 {{ runNow.forMin }} 分钟
          <template v-if="runNow.stopRequested">· 当前号跑完就停，不再开下一个</template>
        </span>
        <span class="x-spacer"></span>
        <button class="x-mini danger" :disabled="stopping" @click="stopCurrent">
          {{ stopping ? '处理中…' : (runNow.stopRequested ? '立刻停止' : '停止这一轮') }}
        </button>
      </div>

      <div class="x-card-body">
        <div v-if="groupMsg" class="x-tip" :class="groupMsgKind">
          <div class="lazy-msgs">
            <div v-for="(line, li) in groupMsgLines" :key="li">{{ line }}</div>
          </div>
        </div>

        <div v-for="(g, gi) in groups" :key="g.id || ('g' + gi)" class="lazy-group" :class="{ paused: g.paused }">
          <div class="lazy-head">
            <input v-model="g.label" class="x-input lazy-name" placeholder="组名，例如：全线日常" />
            <label class="lazy-on"><input type="checkbox" v-model="g.enabled" /> 启用</label>
            <span class="x-tag brand">{{ strategyText(g) }}</span>
            <span class="x-spacer"></span>
            <!-- 暂停 / 终止 / 删组：低频且带破坏性，收进「更多」浮层 -->
            <details class="x-more">
              <summary class="x-mini" title="更多">⋯</summary>
              <div class="more-menu">
                <button class="x-mini" @click="togglePause(g)">{{ g.paused ? '恢复' : '暂停' }}</button>
                <button class="x-mini" title="立刻断掉正在跑的这一轮" :disabled="!runNow" @click="stopGroupNow(g)">终止</button>
                <button class="x-mini" @click="cloneGroup(gi)">复制</button>
                <button class="x-mini danger" @click="removeGroup(gi)">删组</button>
              </div>
            </details>
          </div>

          <div class="lazy-form">
            <div class="x-field">
              <span class="x-label">跑法</span>
              <select v-model="g.strategy.type" class="x-input lazy-sel">
                <option value="once">跑一次</option>
                <option value="loop">一直循环</option>
                <!-- 后端（normalizeGroup / strategyText / 调度器）本来就认这四种，
                     下拉只给了两种 → 用户选了「隔几小时」的组，界面上显示不出跑法、
                     想改也没处改（C 组 2026-12-17）。 -->
                <option value="daily">每天一次</option>
                <option value="interval">隔几小时一趟</option>
              </select>
            </div>
            <div class="x-field">
              <span class="x-label">开始</span>
              <input v-model="g.strategy.startAt" class="x-input lazy-time" type="time" />
            </div>
            <template v-if="g.strategy.type === 'interval'">
              <div class="x-field">
                <span class="x-label">每隔（小时）</span>
                <input
                  v-model.number="g.strategy.everyHours"
                  class="x-input lazy-time"
                  type="number"
                  min="1"
                  max="24"
                />
              </div>
              <div class="x-field">
                <span class="x-label">一天最多（趟）</span>
                <input
                  v-model.number="g.strategy.dailyRoundsMax"
                  class="x-input lazy-time"
                  type="number"
                  min="1"
                  max="10"
                />
              </div>
            </template>
          </div>

          <div class="lazy-tasks">
            <div v-for="(t, ti) in g.tasks" :key="ti" class="lazy-task">
              <select v-model="t.mode" class="x-input lazy-sel">
                <option v-for="m in lazyModes" :key="m.value" :value="m.value">{{ m.label }}</option>
              </select>
              <select v-model="t.platform" class="x-input lazy-sel" @change="onPlatformChange(t)">
                <option value="">选平台…</option>
                <option v-for="p in lazyPlatforms" :key="p.value" :value="p.value">{{ p.label }}</option>
              </select>
              <!-- 「每号 X~Y 分随机」只有养号会用（scheduler 只给养号读）；批量按每号固定预算跑，
                   摆在这儿等于让人以为填了能限速，实测改了不生效（2026-12-15 去掉 batch） -->
              <span v-if="t.mode === 'warmup'" class="lazy-k lazy-warm">
                每号
                <input
                  class="x-input warm-min"
                  :value="taskWarmMin(t)"
                  @change="setTaskWarm(t, 'min', $event.target.value)"
                />
                ~
                <input
                  class="x-input warm-min"
                  :value="taskWarmMax(t)"
                  @change="setTaskWarm(t, 'max', $event.target.value)"
                />
                分随机
              </span>
              <div class="lazy-accs">
                <!-- 账号多的时候一个一个点太慢（老板 2026-12-13）→ 平台下账号全选/全不选 -->
                <button
                  v-if="lazyAccs(t.platform).length"
                  class="lazy-chip lazy-all"
                  @click="toggleAllAccs(t)"
                >{{ accsAllPicked(t) ? '全不选' : '全选 ' + lazyAccs(t.platform).length }}</button>
                <button
                  v-for="a in lazyAccs(t.platform)"
                  :key="a"
                  class="lazy-chip"
                  :class="{ on: accPicked(t, a) }"
                  @click="toggleAcc(t, a)"
                >{{ a }}</button>
                <span v-if="!lazyAccs(t.platform).length" class="lazy-empty">这个平台还没有账号</span>
              </div>
              <button class="x-mini danger lazy-del" title="删掉这个任务" @click="removeTask(g, ti)">×</button>
            </div>
            <button class="x-mini" @click="addTask(g)">+ 加一个任务</button>
          </div>
        </div>

        <div v-if="!groups.length" class="x-empty">
          <svg viewBox="0 0 24 24"><path d="M12 3v3" /><circle cx="12" cy="14" r="7" /><path d="M12 11v3l2 2" /></svg>
          <span class="x-empty-title">还没有自动任务组</span>
          <span class="x-empty-hint">建一个组，选好平台和账号，到点自己跑</span>
        </div>
        <div class="lazy-actions">
          <button class="x-btn" @click="addGroup">+ 新建一个组</button>
        </div>

        <div v-if="groupsPreview.warnings.length" class="x-tip warn page-gap">
          <span v-for="(w, i) in groupsPreview.warnings" :key="i">{{ w }}</span>
        </div>

      </div>
    </div>

    <!-- 采集面板（独立于闹钟） -->
    <div class="x-card" v-show="tab === 'collect'">
      <div class="x-card-head">
        <span class="x-ic">
          <svg viewBox="0 0 24 24"><path d="M12 3v10" /><path d="m8 9 4 4 4-4" /><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" /></svg>
        </span>
        <h2>手动采集</h2>
        <span class="x-hint">
          养号/发布时会自动采集（2026-12-10 起），这里只在想立刻单独采某个号时用 · 已选 {{ collectSelection.length }} 个账号<template v-if="collectSchedActive"> · 每天 {{ collectSchedTime }} 自动采集</template>
        </span>
        <span class="x-spacer"></span>
      </div>

      <div class="x-card-body">
        <div class="acc-grid">
          <label
            v-for="acc in uniqueAccounts"
            :key="acc.name"
            class="acc-chip"
            :class="{ on: collectSelection.includes(acc.name), bad: !acc.bitEnvId, dead: isDead(acc) }"
            :title="deadTitle(acc)"
          >
            <input type="checkbox" :value="acc.name" v-model="collectSelection" :disabled="isDead(acc)" />
            <span class="an">{{ envNameOf(acc) }}</span>
            <span class="ap">{{ platformLabel(acc.platform) }}</span>
            <i class="x-dot" :class="isDead(acc) ? 'err' : acc.bitEnvId ? 'ok' : 'warn'"></i>
            <span v-if="isDead(acc)" class="dead-tag">{{ acc.accountState === 'suspended' ? '已封禁' : '要验证' }}</span>
          </label>
          <div v-if="uniqueAccounts.length === 0" class="acc-empty x-empty">
            <svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="3.5" /><path d="M4.5 20c1.2-3.6 4-5.5 7.5-5.5s6.3 1.9 7.5 5.5" /></svg>
            <span class="x-empty-title">暂无账号</span>
            <span class="x-empty-hint">请先到「配置」添加</span>
          </div>
        </div>

        <div class="crow">
          <button class="x-btn primary sm" :disabled="collectRunning || collectSelection.length === 0" @click="startCollect">
            <svg viewBox="0 0 24 24"><path d="M7 5l10 7-10 7z" /></svg>
            {{ collectRunning ? '采集中…' : '开始采集' }}
          </button>
          <button v-if="collectRunning" class="x-btn sm danger" @click="stopCollect">取消采集</button>
          <button class="x-btn ghost sm" @click="selectAllCollect">全选</button>
          <button class="x-btn ghost sm" @click="collectSelection = []">清空</button>
          <span v-if="collectDone" class="x-tag ok">采集完成</span>
        </div>
        <div v-if="collectMsg" class="collect-msg" :class="collectMsgKind">{{ collectMsg }}</div>

        <!-- 采集定时：和闹钟共用顶部「保存全部」（这里以前有个独立「保存」，会用磁盘旧数据盖掉未保存的闹钟改动） -->
        <div class="x-field collect-field">
          <span class="x-label">每日定时采集</span>
          <div class="fld-inline">
            <TimePicker v-model="collectTime" @update:model-value="collectManaged = true" />
            <label class="auto-toggle">
              <input type="checkbox" v-model="collectAuto" @change="collectManaged = true" />
              <span>启用</span>
            </label>
            <span v-if="collectSchedActive" class="x-tag brand">每天 {{ collectSchedTime }} 执行</span>
            <span v-else class="x-hint">改了这里也要点右上角「保存全部」</span>
          </div>
        </div>

        <!--
          按平台分开的采集闹钟（2026-11-15）：YouTube 06:10 / Instagram 06:20 是**独立任务**，
          以前这里不显示、保存时又被 filter 掉 → 点一次「保存全部」就消失。
          现在列出来，开关就地可改；保存时原样带回（src/renderer/lib/schedule-save.js）。
        -->
        <div v-if="otherCollectJobs.length" class="x-field oc-field">
          <span class="x-label">按平台的采集</span>
          <div class="fld-inline oc-row">
            <label
              v-for="j in otherCollectJobs"
              :key="j.id"
              class="oc-item"
              :title="`${j.label || ''}｜账号：${j.collectAccounts || '全部'}`"
            >
              <input type="checkbox" v-model="j.enabled" />
              <b>{{ j.time }}</b>
              <span class="plat" :class="'p-' + (j.platform || 'tiktok')">{{ platformLabel(j.platform) }}</span>
              <span class="oc-n">{{ (j.collectAccounts || '').split(',').filter(Boolean).length }} 个号</span>
            </label>
          </div>
        </div>

        <!-- 任务组里配的采集：只读展示。开关在「自动任务」页签的组里改 ——
             这里给开关会被「保存全部」写回 schedule.json，等于白点 -->
        <div v-if="groupCollectJobs.length" class="x-field oc-field">
          <span class="x-label">任务组里的采集</span>
          <div class="fld-inline oc-row">
            <span v-for="(j, i) in groupCollectJobs" :key="'gc' + i" class="oc-item" :title="j.label || ''">
              <b>{{ j.time }}</b>
              <span class="plat" :class="'p-' + (j.platform || 'tiktok')">{{ platformLabel(j.platform) }}</span>
              <span class="oc-n">{{ j.label || '组任务' }}</span>
            </span>
          </div>
        </div>
      </div>
    </div>

    <!-- 按账号分组的闹钟 -->
    <div v-for="(group, gIdx) in groupedJobs" :key="gIdx" class="x-card grp" v-show="tab === 'alarm'">
      <div class="x-card-head">
        <span v-if="group.account" class="gacc">{{ group.account }}</span>
        <span v-else class="x-ic">
          <svg viewBox="0 0 24 24"><path d="M4 7h16M4 12h16M4 17h10" /></svg>
        </span>
        <!-- 养号/批量闹钟没有"发布到哪个号"，别被归到「未指定账号（仅生成，不发布）」那一组去 -->
        <h2>{{ group.title }}</h2>
        <span class="x-spacer"></span>
        <!-- 组勾选：一次选整组（同账号的闹钟常常一起删） -->
        <label class="gsel" :title="groupAllSel(group) ? '取消选择本组' : '选择本组全部'">
          <input
            type="checkbox"
            :checked="groupAllSel(group)"
            :indeterminate.prop="groupPartlySel(group)"
            @change="toggleGroup(group)"
          />
        </label>
        <span class="x-hint">{{ group.jobs.length }} 个闹钟</span>
      </div>

      <div class="x-card-body grid">
        <!--
          一个闹钟 = 一行（2026-10-19 收口）。
          以前每张卡 3 排 9 个控件（开关/时间/复制/删除/模式×3/账号/自动发布/名称），
          20 个闹钟就是 180 个控件、整页要滚十几屏。
          名称那排删了：它的默认值就是模式名，而 setMode() 本来就会覆盖它 ——
          可编辑却会被切模式改掉，属于"看着能改、改了不算"。
        -->
        <div
          v-for="(job, jIdx) in group.jobs"
          :key="`${job.id}::${gIdx}-${jIdx}`"
          class="alarm-wrap"
          :class="{ off: !job.enabled }"
        >
          <div class="alarm">
          <label class="jsel" :title="selIds.includes(job.id) ? '取消选择' : '选择这个闹钟'">
            <input type="checkbox" :checked="selIds.includes(job.id)" @change="toggleSel(job.id)" />
          </label>
          <button class="x-switch" :class="{ on: job.enabled }" :title="job.enabled ? '点击暂停' : '点击启用'" @click="job.enabled = !job.enabled">
            <i></i>
          </button>
          <TimePicker v-model="job.time" />

          <div class="seg">
            <button
              v-for="opt in modeOptions"
              :key="opt.value"
              class="segbtn"
              :class="{ on: job.mode === opt.value }"
              @click="setMode(globalIndex(group, jIdx), opt.value)"
            >
              {{ opt.label }}
            </button>
          </div>

          <!-- 历史模式（auto / post 等，界面已不给新入口但老配置里还有）：
               不显示的话四个模式按钮全不亮，看着像坏了 -->
          <span
            v-if="!modeOptions.some((o) => o.value === job.mode)"
            class="x-tag brand legacy-mode"
            :title="'老配置里的模式：' + (job.mode || '空')"
          >{{ modeLabel(job.mode) }}</span>

          <!-- 养号 / 批量：一个闹钟管一批账号，多选即可，不用一个个填 -->
          <div v-if="job.mode === 'warmup' || job.mode === 'batch'" class="warm-picker">
            <button
              class="x-input warm-acc"
              :class="{ empty: !warmCount(job), mixed: !!mixWarn(job) }"
              :title="warmTitle(job)"
              @click.stop="toggleWarmDrop(globalIndex(group, jIdx), $event.currentTarget)"
            >
              {{ warmCount(job) ? `已选 ${warmCount(job)} 个号` : (job.mode === 'batch' ? '选择要处理的账号' : '选择要养的账号') }}
              <span class="warm-caret">▾</span>
            </button>
            <!-- 跨平台就直接挂在行上：用户不一定展开下拉，但一定要看见这个闹钟到点会被跳过 -->
            <span
              v-if="mixWarn(job)"
              class="mix-flag"
              :title="mixWarn(job)"
            >⚠️ 跨平台</span>
            <!--
              平台切换（2026-11-15 祥哥：「这个切换平台的方式不好用」）。
              以前是一个小药丸「Instagram ⇄」，点一下**轮换**到下一个平台 ——
              看不出有几个平台、也看不出下一个是谁，点错了还得再点两次转回来。
              现在改成一行分段按钮：每个平台的号都列出来（带数量），点哪个就是哪个。
            -->
            <Teleport to="body">
              <div v-if="warmOpen === globalIndex(group, jIdx)" class="acc-drop warm-drop" :style="warmStyle">
                <div class="warm-head">
                  <button class="warm-link" @click.stop="warmAll(globalIndex(group, jIdx), true)">全选</button>
                  <button class="warm-link" @click.stop="warmAll(globalIndex(group, jIdx), false)">清空</button>
                  <span class="warm-tip">已选 {{ warmCount(job) }} 个 · 本平台 {{ platSelCount(job) }}/{{ accountsForJob(job).length }}</span>
                </div>
                <label
                  v-for="acc in accountsForJob(job)"
                  :key="acc.name"
                  class="warm-item"
                  :class="{ on: isWarmSel(job, acc.name), dead: isDead(acc) }"
                  :title="deadTitle(acc)"
                  @click.prevent="isDead(acc) ? null : toggleWarmAcc(globalIndex(group, jIdx), acc.name)"
                >
                  <span class="warm-box">{{ isWarmSel(job, acc.name) ? '✓' : '' }}</span>
                  <span class="an">{{ envNameOf(acc) }}</span>
                  <span class="env" :class="{ bad: !acc.bitEnvId }">{{ acc.bitEnvId || '未配置环境' }}</span>
                  <span class="plat" :class="'p-' + (acc.platform || 'tiktok')">{{ platformLabel(acc.platform) }}</span>
                  <span v-if="isDead(acc)" class="dead-tag">{{ acc.accountState === 'suspended' ? '已封禁' : '要验证' }}</span>
                </label>
                <div v-if="!accountsForJob(job).length" class="warm-item empty">还没有配置账号</div>
                <div v-if="mixWarn(job)" class="warm-mix">⚠️ {{ mixWarn(job) }}</div>
              </div>
            </Teleport>
          </div>
          <div v-else class="acc-picker">
            <input
              class="x-input"
              :value="displayAccountName(job.account)"
              @input="onAccSearch($event, globalIndex(group, jIdx))"
              @focus="onAccFocus(globalIndex(group, jIdx), $event.target)"
              @click="onAccClick(globalIndex(group, jIdx), $event.target)"
              @blur="onAccBlur(globalIndex(group, jIdx))"
              @keydown.down.prevent="onAccArrow(globalIndex(group, jIdx), 1)"
              @keydown.up.prevent="onAccArrow(globalIndex(group, jIdx), -1)"
              @keydown.enter.prevent="onAccEnter(globalIndex(group, jIdx))"
              placeholder="留空 = 仅生成不发布 / 发布类的闹钟选一个号"
            />
            <!-- 单账号模式（只发布 / 仅视频）也要能选平台：下拉只列该平台的号 -->
            <!-- 下拉挂到 body 上（卡片 overflow 会把它裁掉），fixed 定位跟着输入框 -->
            <Teleport to="body">
              <div v-if="job._showDropdown" class="acc-drop" :style="job._dropStyle || {}">
                <div
                  v-for="(acc, ai) in filteredAccs(globalIndex(group, jIdx))"
                  :key="acc.name"
                  class="acc-opt"
                  :class="{ hi: ai === job._highlightIdx }"
                  @mousedown.prevent="selectAcc(globalIndex(group, jIdx), acc.name)"
                >
                  <span class="an">{{ envNameOf(acc) }}</span>
                  <span class="env" :class="{ bad: !acc.bitEnvId }">{{ acc.bitEnvId || '未配置环境' }}</span>
                  <span class="plat" :class="'p-' + (acc.platform || 'tiktok')">{{ platformLabel(acc.platform) }}</span>
                </div>
                <div v-if="filteredAccs(globalIndex(group, jIdx)).length === 0" class="acc-opt empty">无匹配账号</div>
              </div>
            </Teleport>
          </div>

          <!-- 养号时长：在设定区间里随机（老板 2026-12-13：固定时长容易被平台风控） -->
          <div v-if="job.mode === 'warmup'" class="warm-dur" :title="warmEta(job)">
            <input
              class="x-input warm-min"
              type="number"
              min="1"
              max="600"
              :value="warmMin(job)"
              @change="setWarmSpan(globalIndex(group, jIdx), 'min', Number($event.target.value))"
            />
            <span class="warm-tilde">~</span>
            <input
              class="x-input warm-min"
              type="number"
              min="1"
              max="600"
              :value="warmMax(job)"
              @change="setWarmSpan(globalIndex(group, jIdx), 'max', Number($event.target.value))"
            />
            <span class="warm-tilde">分钟</span>
          </div>
          <span v-else-if="job.mode === 'batch'" class="auto-tag on" :title="batchEta(job)">
            {{ batchTag(job) }}
          </span>
          <span v-else class="auto-tag" :class="{ on: !!job.account }" :title="job.account ? '生成完自动发到这个账号' : '没选账号 = 只生成不发布'">
            {{ job.account ? '自动发布' : '仅生成' }}
          </span>

          <button class="x-mini rowmore" :class="{ on: menuJob === job.id }" :title="menuJob === job.id ? '收起' : '更多'" @click.stop="toggleRowMenu(job.id)">⋯</button>
          </div>
          <div v-if="menuJob === job.id" class="rowacts">
            <span class="ra-lbl">名字</span>
            <input
              v-model="job.label"
              class="x-input ra-name"
              :placeholder="modeLabelMap[job.mode] || '给这个闹钟起个名'"
            />
            <span class="ra-sep"></span>
            <span class="ra-lbl">平台</span>
            <button
              v-for="p in platformChoices(job)"
              :key="p.key"
              class="x-mini platx"
              :class="[{ on: effectivePlatform(job) === p.key }, 'p-' + p.key]"
              :title="p.count ? `${p.label}：${p.count} 个号可选` : `${p.label}：还没有配置账号`"
              @click.stop="setJobPlatform(globalIndex(group, jIdx), p.key)"
            >
              {{ p.label }}<em v-if="p.count">{{ p.count }}</em>
            </button>
            <span class="ra-sep"></span>
            <button class="x-mini" @click.stop="cloneJob(globalIndex(group, jIdx)); menuJob = ''">复制闹钟</button>
            <button class="x-mini danger" @click.stop="removeJob(globalIndex(group, jIdx)); menuJob = ''">删除闹钟</button>
          </div>
        </div>
      </div>
    </div>

    <!-- 闹钟列表为空 -->
    <div v-if="tab === 'alarm' && !groupedJobs.length" class="x-card">
      <div class="x-empty">
        <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8" /><path d="M12 8v4l3 2" /></svg>
        <span class="x-empty-title">还没有闹钟</span>
        <span class="x-empty-hint">点下面「添加闹钟」设一个每天自动产出的时间</span>
      </div>
    </div>

    <button class="add-alarm" v-show="tab === 'alarm'" @click="addJob">
      <svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14" /></svg>
      添加闹钟
    </button>

    <!-- 说明默认收成一行：老板 2026-12-13「操作越精简越好」，三段教学文字白占一百多像素，一屏就看不完 -->
    <div class="x-tip help-tip">
      <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></svg>
      <span class="help-line">关开关 = 暂停 · 勾账号 = 自动发布 · 定时靠后台调度器，应用要开着</span>
      <button class="x-mini help-toggle" @click="helpOpen = !helpOpen">{{ helpOpen ? '收起说明' : '详细说明' }}</button>
      <div v-if="helpOpen" class="help-body">
        <b>养号</b>：任何一行把模式切成「养号」，这一行的账号框就会变成「勾选要养的账号 + 随机时长」，可一次勾多个号按顺序养；切回发布模式会把原来的账号还回去。
        <br /><b>批量生成+发布</b>：勾几个号就按顺序全做完（每个号：生成 → 自动发布），跑完自己结束；中间某个号失败只跳过它，不影响后面的号。
        <br />出发前会先查登录态，账号掉登录会跳过这一轮并写日志。
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, onUnmounted, watch, nextTick } from 'vue'

import TimePicker from '../components/TimePicker.vue'
import { MODE_OPTIONS as modeOptions, MODE_LABEL_MAP as modeLabelMap, LEGACY_MODE_LABELS } from '../constants.js'
import { preserveUnmanagedCollectJobs, preserveUnknownModeJobs, dedupeById } from '../lib/schedule-save.js'
import { reconcileJobIds, nextJobId as nextJobIdFrom } from '../../job-ids.js'
// 平台名/清单的唯一来源（2026-11-15：以前这里写死 tiktok ↔ instagram 两个平台来回切）
import { platformOf, envNameOf, PLATFORMS } from '../platforms.js'
// 养号搜索词/每号上限/节奏统一在「养号设置」页配（2026-12-10 老板：「闹钟恢复，不需要填呀」）
// 这里不再 import 关键词相关的东西，别再往定时页加输入框

const jobs = ref([])
const accounts = ref([])
const saving = ref(false)
const saved = ref(false)
const saveError = ref('')
const searchTexts = ref({})  // 每个闹钟的账号搜索文本

// ===== 闹钟 id 分配 =====
// 旧实现是模块级 `let nextId = 100`，每次组件挂载都重置，且 load() 不与磁盘数据对账，
// 于是每次会话都重新发 100/101…，config/schedule.json 里出现了 2,101,101 这样的重复 id。
// 更早的版本还用过 `Date.now()` 当 id，留下 1783852240727 这种 13 位数字，和 1/2/102 混在一份配置里
// （用户 2026-10-19 反馈「编码能统一一下吗」）。
// 现在规则只有一份，在 `src/job-ids.js`：id 是 1~999 的纯序号、只增不改、重复/越界自动重发号；
// 历史 13 位 id 已由 `scripts/normalize-schedule-ids.mjs` 一次性迁移（08:30–09:15 → 1–10）。
let idSeq = 0

function nextJobId() {
  return nextJobIdFrom(jobs.value, idSeq)
}

// 采集面板
// 采集定时的唯一保存入口是顶部「保存全部」（save()），这里只放"想怎么采"的状态。
const collectExpanded = ref(false)
// 每行「⋯」只开一个：复制/删除这类一次性的动作不该各占一个按钮位
const menuJob = ref('')
const headMenu = ref(false)
function toggleRowMenu(id) {
  menuJob.value = menuJob.value === id ? '' : id
}
const collectSelection = ref([])
const collectRunning = ref(false)
const collectDone = ref(false)
// 采集的结果/失败原因必须写在界面上：以前只有 console.error，点了没反应 = 用户以为按钮坏了
// （2026-10-24 用户实测「点击开始采集 没有反应吗」，日志里连请求都没进来）
const collectMsg = ref('')
const collectMsgKind = ref('info') // info | ok | err
const collectTime = ref('21:00')
const collectAuto = ref(true)
/**
 * 采集面板是否**真的在管一条 collect 任务**（2026-12-02 审查 P0 修）。
 *
 * 事故：以前 `save()` 的判据是 `if (collectTime.value)`，而 `collectTime` 初值是
 * `'21:00'`（TimePicker 的 modelValue 是 required，不能给空串，否则按钮显示空白）——
 * 于是这个条件**恒真**。用户只是去改一条普通闹钟、点了「保存全部」，
 * 就凭空多出一条「每天 21:00 自动采集全部账号」，白占带宽、白开 22 个浏览器。
 *
 * 现在的口径：磁盘上本来有 collect（加载时回填）→ 真；用户在面板上动了时间/开关 → 真。
 * 两者都不是 → 保存时不生成 collect 任务。
 */
const collectManaged = ref(false)
// 采集任务在 jobs 里是否存在，决定「每天自动采集」是否真的在跑
/**
 * 组里展开出来的采集任务（2026-12-22 修）。
 *
 * 调度器会把 schedule-groups.json 里的 collect 任务照常展开执行
 * （lazy-groups.js 的 VALID_MODES 含 collect），可这里原来只查 schedule.json 的 jobs，
 * 于是"组里配了采集 → 采集面板显示未启用" → 用户以为没配好又建一条 → 两个采集任务重复跑。
 */
const groupCollectJobs = computed(() =>
  (groupsPreview.value.expanded || []).filter((j) => j && j.mode === 'collect'))
const collectSchedActive = computed(() => {
  const j = jobs.value.find((x) => x.mode === 'collect')
  if (j && j.enabled !== false) return true
  return groupCollectJobs.value.length > 0
})
// 「每天几点采」：优先取 schedule.json 里那条，没有就取组里的第一条 —— 不能一律显示 collectTime
const collectSchedTime = computed(() => {
  const j = jobs.value.find((x) => x.mode === 'collect')
  if (j && j.enabled !== false) return j.time || collectTime.value
  const g = groupCollectJobs.value[0]
  return g ? (g.time || '') : ''
})
// 采集面板只管"第一条 collect"；其余按平台分开的 collect 任务单独列出来（2026-11-15）
const managedCollectId = computed(() => {
  const j = jobs.value.find((x) => x.mode === 'collect')
  return j ? j.id : null
})
const otherCollectJobs = computed(() =>
  jobs.value.filter((j) => j.mode === 'collect' && j.id !== managedCollectId.value),
)

// 去重后的账号列表（按名称去重，保留第一个）
const uniqueAccounts = computed(() => {
  const seen = new Set()
  return sortedAccounts.value.filter(a => {
    if (seen.has(a.name)) return false
    seen.add(a.name)
    return true
  })
})

/** 这个账号名在台账里是不是「已封禁/号已不存在」（只认 suspended，challenge 留着让人去救） */
function nameIsSuspended(name, platform) {
  const nm = String(name || '').trim()
  if (!nm) return false
  const m = accountStates.value || {}
  const cands = [nm.toUpperCase()]
  if (/^\d+$/.test(nm)) {
    const p = String(platform || 'tiktok').toLowerCase()
    cands.push((p === 'instagram' ? 'INS' : p === 'youtube' ? 'YT' : 'TK') + nm)
    cands.push('TK' + nm, 'INS' + nm, 'YT' + nm)
  }
  return cands.some((k) => m[k] && m[k].accountState === 'suspended')
}

/** 平台侧已判死/要验证：选号器里禁勾，避免又排进定时任务（2026-12-05） */
function isDead(acc) {
  return !!(acc && (acc.accountState === 'suspended' || acc.accountState === 'challenge'))
}

/** 鼠标悬停说明：为什么这个号不能选 */
function deadTitle(acc) {
  if (!isDead(acc)) return ''
  const when = acc.accountStateAt ? String(acc.accountStateAt).slice(0, 10) : ''
  return acc.accountState === 'suspended'
    ? `${acc.name} 已被平台封禁 / 账号已不存在${when ? `（${when} 判定）` : ''} —— 定时任务会自动跳过，先到账号页处理`
    : `${acc.name} 被平台要求人机验证${when ? `（${when} 判定）` : ''} —— 启动环境手动过一次验证再来选`
}

function platformLabel(val) {
  return platformOf(val).name
}

/**
 * 卡片上「平台」标签点一下切到**下一个真有账号的平台**。
 * 2026-11-15：以前写死 `tiktok ? instagram : tiktok`，
 * 有了 YouTube 之后点它永远切不到 YT，用户只能手动去配置页改 platform 字段。
 */
const platformCycle = computed(() => {
  const order = []
  for (const a of uniqueAccounts.value) {
    const p = String(a.platform || 'tiktok').toLowerCase()
    if (!order.includes(p)) order.push(p)
  }
  return order.length ? order : ['tiktok']
})

function selectAllCollect() {
  // 全选只选能用的号：已封禁/要验证的号勾上也采不到，还会白开浏览器（2026-12-05）
  collectSelection.value = uniqueAccounts.value.filter(a => !isDead(a)).map(a => a.name)
}
async function startCollect() {
  if (collectRunning.value) return
  if (collectSelection.value.length === 0) {
    collectMsgKind.value = 'err'
    collectMsg.value = '先勾选要采集的账号（或点「全选」）'
    return
  }
  // 接口缺失要明说，不能静默 —— 这是「点了没反应」最常见的原因
  if (typeof window.xnowpost?.runCollect !== 'function') {
    collectMsgKind.value = 'err'
    collectMsg.value = '❌ 当前版本没有接上采集接口（preload 里缺 runCollect），请重新安装'
    return
  }
  collectRunning.value = true
  collectDone.value = false
  collectMsgKind.value = 'info'
  collectMsg.value = `正在采集 ${collectSelection.value.length} 个账号…（逐个开环境，约 2–6 分钟，别关应用）`
  try {
    // ⚠️ 必须转成**纯数组**再送 IPC：collectSelection 是 Vue 的响应式代理（Proxy），
    //    直接把 .value 传过去，Electron 43 的结构化克隆会抛 `An object could not be cloned.`
    //    —— 错误只在 console 里，界面看起来就是「点了没反应」（2026-10-24 用户实际踩到）。
    const accounts = [...collectSelection.value].map((s) => String(s))
    const result = await window.xnowpost.runCollect(accounts)
    if (result && result.ok) {
      collectDone.value = true
      collectMsgKind.value = 'ok'
      collectMsg.value = '✅ 采集完成，去「日报」看数据'
      setTimeout(() => { collectDone.value = false }, 3000)
    } else {
      collectMsgKind.value = 'err'
      collectMsg.value = `❌ 采集失败：${(result && result.message) || '未知原因'}（详见「日志」页）`
    }
  } catch (e) {
    collectMsgKind.value = 'err'
    collectMsg.value = `❌ 采集没能启动：${e && e.message ? e.message : e}`
  } finally {
    collectRunning.value = false
  }
}
// 采集能取消：主进程有 collect:cancel（killProcessTree），以前界面从来没调过 ——
// 误点一次要等 10 个环境跑完（2~3 分钟）才能干别的。
async function stopCollect() {
  try {
    const r = await window.xnowpost.cancelCollect()
    if (r && r.ok === false) console.warn('取消采集:', r.message)
  } catch (e) {
    console.error('取消采集失败:', e)
  }
}

// 加载时检查是否有 collect 的定时任务
// ===== 懒人设定（任务组）：一个组 = 多平台 × 多任务，跑一次或循环跑 =====
//
// 数据存在 `config/schedule-groups.json`，调度器把它展开成普通闹钟（src/lazy-groups.js）。
// 这一页只负责「让老板点几下就配好一个组」，不做执行。
const groupsOpen = ref(false)
const groups = ref([])
const groupsPreview = ref({ expandedCount: 0, expanded: [], warnings: [] })
const groupSaving = ref(false)
/**
 * 组有没有被改过（2026-12-13 复审必改项）。
 * 顶部「保存全部」的组保存判据不能只看 groupsOpen：老板完全可能「展开改完 → 收起 → 点保存全部」，
 * 那样组改动会静默丢掉 —— 就是这次要修的「保存失效」换条路径复现。
 * 反过来只看 dirty 也不行：没改就不该重存（磁盘上的老组可能有校验不过的历史数据，
 * 白重存一次会突然弹一堆 error）。
 */
const groupsDirty = ref(false)
// 页底「详细说明」默认收起（只占一行）
const helpOpen = ref(false)
// 当前页签：默认「自动任务」（懒人设定），老板主要配的就是这块
const tab = ref('auto')
// 切页签把滚动条拉回顶部：滚动容器是 App.vue 的 .content（不是 .page），
// 不归零会停在旧页签的滚动位置，看着像「点了没反应」
watch(tab, () => {
  const c = document.querySelector('.content')
  if (c) c.scrollTop = 0
})
watch(groups, () => { groupsDirty.value = true }, { deep: true })
const groupMsg = ref('')
const groupMsgKind = ref('ok')
const groupMsgLines = computed(() => String(groupMsg.value || '').split('\n').map((s) => s.trim()).filter(Boolean))

const lazyModes = computed(() => modeOptions.concat([{ value: 'collect', label: '采集' }]))
const lazyPlatforms = computed(() => Object.values(PLATFORMS).map((p) => ({ value: p.key, label: p.name })))

function modeLabel(mode) {
  return modeLabelMap[mode] || mode || ''
}

/** 这个平台下已经有的账号（env 名），点一下就是选中 */
function lazyAccs(platform) {
  const want = String(platform || '').toLowerCase()
  if (!want) return []
  const out = []
  for (const a of sortedAccounts.value) {
    if (String(a.platform || 'tiktok').toLowerCase() !== want) continue
    const n = envNameOf(a)
    if (n && !out.includes(n)) out.push(n)
  }
  return out
}

function accList(task) {
  return String(task.accounts || '').split(',').map((s) => s.trim()).filter(Boolean)
}

function accPicked(task, name) {
  return accList(task).includes(name)
}

function toggleAcc(task, name) {
  const list = accList(task)
  const i = list.indexOf(name)
  if (i >= 0) list.splice(i, 1)
  else list.push(name)
  task.accounts = list.join(',')
}

/**
 * 切平台时把「这个平台看不见的号」剔掉。
 *
 * 2026-12-14：界面只渲染当前平台下的 chip，`accounts` 里留着别的平台的号时，
 * chip 区一片空白、看不见它们，可一到点调度器照样按 `accounts` 逐个开环境发布 ——
 * 拿 TikTok 的号去 TikTok 任务里正常，但换成 Instagram 任务就成了「拿 TK 号发 IG」，
 * 结果是每个号都报「这个平台没有该账号」白跑一轮，界面上还看不出是谁在捣乱。
 * 这里保留能留下的，剔除的写一条 console 便于排查（不弹窗、不打断操作）。
 */
function onPlatformChange(task) {
  const allow = lazyAccs(task.platform)
  // 2026-12-14 复审 D：账号还没加载出来时 allow 是空的，这时候清空会把老板刚勾好的号全抹掉
  if (!allow.length) return
  const before = accList(task)
  const kept = before.filter((n) => allow.includes(n))
  const dropped = before.filter((n) => !allow.includes(n))
  if (dropped.length) {
    task.accounts = kept.join(',')
    console.warn(`[任务设定] 平台已切换，剔除不属于该平台的账号 ${dropped.length} 个：${dropped.join(',')}`)
  }
}

/** 这个任务是否已经勾了该平台下的全部账号（决定「全选」按下去是加还是清） */
function accsAllPicked(task) {
  const all = lazyAccs(task.platform)
  return all.length > 0 && all.every((n) => accPicked(task, n))
}

/**
 * 一键全选 / 全不选该平台的账号。
 * 直接覆盖 accounts：切过平台后残留的别的平台账号一并清掉 —— 这个任务只属于当前平台，
 * 留着旧平台的号只会让调度器按「混平台」拒绝执行。
 */
function toggleAllAccs(task) {
  const all = lazyAccs(task.platform)
  if (!all.length) return
  task.accounts = accsAllPicked(task) ? '' : all.join(',')
}

function strategyText(g) {
  const s = g.strategy || {}
  if (s.type === 'interval') {
    return `每 ${Number(s.everyHours) || 0} 小时 · ${s.startAt || '?'} 起，最多 ${Number(s.dailyRoundsMax) || 3} 趟`
  }
  if (s.type === 'loop') return `一直循环 · ${s.startAt || '?'} 起，跑完接着下一轮`
  if (s.type === 'once') return `跑一次 · ${s.startAt || '?'}`
  return `每天 ${s.startAt || '?'}`
}

function newGroup(id) {
  return {
    id: id || 0,
    // 组名自动填好（老板 2026-12-13「自动预填，我不想填」），想改再改
    label: `自动组 ${id || 1}`,
    enabled: true,
    strategy: { type: 'once', startAt: '08:00', endAt: '23:59' },
    staggerMin: 0,
    tasks: [{ mode: 'warmup', platform: '', accounts: '', warmupMinutesMin: 8, warmupMinutesMax: 15 }],
  }
}

function nextGroupId() {
  return groups.value.reduce((m, g) => Math.max(m, Number(g.id) || 0), 0) + 1
}

function addGroup() {
  groups.value.push(newGroup(nextGroupId()))
  // 建完直接能打字，省一次点击（老板 2026-12-13：操作越精简越好）
  nextTick(() => {
    const els = document.querySelectorAll('.lazy-group .lazy-name')
    const el = els[els.length - 1]
    if (el && typeof el.focus === 'function') el.focus()
  })
}

function removeGroup(gi) {
  const g = groups.value[gi]
  if (!g) return
  // 删了设定就一起没了（老板 2026-12-13：万一后续还要用，难道要再设定一次）
  const ok = window.confirm(`删掉「${g.label || '这个组'}」？组的设定会一起删除，以后要用得重新设。只想先停下来请点「暂停」。`)
  if (!ok) return
  groups.value.splice(gi, 1)
}

function addTask(g) {
  if (!Array.isArray(g.tasks)) g.tasks = []
  g.tasks.push({ mode: 'warmup', platform: '', accounts: '', warmupMinutesMin: 8, warmupMinutesMax: 15 })
}

function removeTask(g, ti) {
  g.tasks.splice(ti, 1)
}

function normalizeGroup(g) {
  const s = g.strategy || {}
  return {
    ...g,
    enabled: g.enabled !== false,
    paused: g.paused === true,
    label: g.label || '',
    staggerMin: Math.max(0, Math.min(120, Number(g.staggerMin) || 0)),
    strategy: {
      type: ['once', 'loop', 'daily', 'interval'].includes(s.type) ? s.type : 'once',
      startAt: s.startAt || s.time || '08:00',
      endAt: s.endAt || '23:59',
      everyHours: Number(s.everyHours) > 0 ? Number(s.everyHours) : 6,
      dailyRoundsMax: Math.max(1, Math.min(10, Math.round(Number(s.dailyRoundsMax) || 3))),
      jitterMin: Number(s.jitterMin) || 0,
    },
    tasks: (Array.isArray(g.tasks) && g.tasks.length
      ? g.tasks
      : [{ mode: 'warmup', platform: '', accounts: '' }]
    ).map((t) => {
      const mode = t.mode || 'warmup'
      // 养号时长按「区间随机」（老板 2026-12-13：固定时长容易被平台风控），没填就给默认 8~15。
      // 只有养号用得上（scheduler 只给 warmup 分支读）；批量按每号固定预算跑，不写这两个字段，
      // 免得配置里长出「改了不生效」的幽灵设定（老板 2026-12-15）。
      const one = Number(t.warmupMinutes) > 0 ? Math.round(Number(t.warmupMinutes)) : 0
      const lo = Number(t.warmupMinutesMin) > 0 ? Math.round(Number(t.warmupMinutesMin)) : (one || 8)
      const hi = Number(t.warmupMinutesMax) > 0
        ? Math.round(Number(t.warmupMinutesMax))
        : (one ? Math.max(one, 15) : 15)
      return {
        ...t,
        mode,
        platform: t.platform || '',
        accounts: t.accounts || '',
        warmupMinutesMin: mode === 'warmup' ? lo : undefined,
        warmupMinutesMax: mode === 'warmup' ? Math.max(lo, hi) : undefined,
        // 号间休息同样是养号专属（scheduler 只给 warmup 传 --gap-min/--gap-max），
        // 一起清掉：从养号切成批量时原来填的 90 秒否则会跟着 batch 任务写进配置（复审 P2，2026-12-15）
        gapMin: mode === 'warmup' ? t.gapMin : undefined,
        gapMax: mode === 'warmup' ? t.gapMax : undefined,
        // 老的单值字段不再保留，免得调度器读到它
        warmupMinutes: undefined,
      }
    }),
  }
}

// ===== 正在跑的那一轮 / 停止 =====
function sayGroup(text, kind = 'ok') { groupMsg.value = text; groupMsgKind.value = kind }

const runNow = ref(null)
const stopping = ref(false)
let runTimer = null

async function loadRunning() {
  try {
    const r = await window.xnowpost?.getScheduleRunning?.()
    runNow.value = r?.ok && r.running ? r.running : null
  } catch (_) {
    runNow.value = null
  }
}

async function stopCurrent() {
  if (stopping.value) return
  stopping.value = true
  // 第一下 = 温和停（当前号做完再收尾）；已经有停止请求了 = 用户等不及，第二下立刻断
  const force = runNow.value?.stopRequested === true
  try {
    const r = await window.xnowpost?.stopScheduleCurrent?.({ force })
    if (r?.ok) {
      sayGroup(r.message || (force ? '已强制停止' : '当前号跑完就停'))
      // 温和停时进程还在把当前号做完，运行条留着继续显示进度
      setTimeout(loadRunning, force ? 3000 : 800)
    } else {
      sayGroup(`停止失败：${r?.message || '原因未知'}`, 'warn')
    }
  } catch (e) {
    sayGroup(`停止失败：${e?.message || e}`, 'warn')
  } finally {
    stopping.value = false
  }
}

/** 暂停 / 恢复一个组：暂停只是让后面的槽不再排，组和配置都还在 */
// 终止 = 立刻断掉正在跑的这一轮（暂停只是不再接新的）
async function stopGroupNow(g) {
  const wasPaused = !!(g && g.paused)
  if (g) { g.paused = true; groupsDirty.value = true }
  let r = null
  try {
    r = window.xnowpost && typeof window.xnowpost.stopScheduleCurrent === 'function'
      ? await window.xnowpost.stopScheduleCurrent({ force: true })
      : { ok: false, message: '这个版本没有终止接口' }
  } catch (e) {
    r = { ok: false, message: String(e && e.message ? e.message : e) }
  }
  // 没跑的东西可终止 → 别把这个组白白暂停掉
  if (r && !r.ok && g) { g.paused = wasPaused; groupsDirty.value = true }
  sayGroup((r && r.message) || (r && r.ok ? '已终止' : '没有正在跑的任务'), r && r.ok ? 'ok' : 'warn')
}

function togglePause(g) {
  g.paused = !g.paused
  sayGroup(g.paused ? `「${g.label || '这个组'}」已暂停（记得点「保存懒人设定」，当前这一轮不受影响）` : `「${g.label || '这个组'}」已恢复（记得保存）`, g.paused ? 'warn' : 'ok')
}

/**
 * 复制一个组（2026-12-22 加）。
 * 闹钟那边一直有「复制闹钟」，组这边没有 —— 一个组动辄三四个任务，想建个只差一点的
 * 就得从头点一遍。id 先在前端占一个空位，保存时主进程（electron/main.js 的
 * schedule:saveGroups）还会再修一次撞号，两处口径一致。
 */
function cloneGroup(gi) {
  const src = groups.value[gi]
  if (!src) return
  if (groups.value.length >= 20) {
    sayGroup('最多 20 个组，先删一个再复制', 'warn')
    return
  }
  const copy = JSON.parse(JSON.stringify(src))
  const used = new Set(groups.value.map((g) => Number(g && g.id) || 0))
  let id = 1
  while (used.has(id) && id <= 999) id += 1
  copy.id = id
  copy.label = (src.label || '未命名') + ' 副本'
  copy.paused = false
  groups.value.splice(gi + 1, 0, copy)
  sayGroup(`已复制「${src.label || '这个组'}」（记得点「保存全部」）`, 'ok')
}

async function loadGroups() {
  if (!window.xnowpost || typeof window.xnowpost.getScheduleGroups !== 'function') return
  const r = await window.xnowpost.getScheduleGroups()
  if (!r || r.ok === false) return
  groups.value = (r.groups || []).map(normalizeGroup)
  groupsPreview.value = {
    expandedCount: r.expandedCount || 0,
    expanded: r.expanded || [],
    warnings: r.warnings || [],
  }
  if (groups.value.length) groupsOpen.value = true
  // 从磁盘读回来的不算改动：等这一轮渲染/watch 跑完再清，否则 watch(deep) 立刻把 dirty 打真
  await nextTick()
  groupsDirty.value = false
}

/**
 * 组的纯数据副本。
 * ⚠️ 不能把 groups.value（Vue 响应式代理）直接丢给 IPC：
 *    structuredClone 抛 "An object could not be cloned."，保存**每次都失败** ——
 *    老板 2026-12-13 报的「懒人设定保存失效」就是这个（界面上只有一句英文报错）。
 *    和 save() 里对 jobs 的处理保持一致：JSON 往返一次拿纯对象。
 */
function plainGroups() {
  // 落盘前先过一遍 normalizeGroup：界面上的残留（比如养号切成批量后内存里还留着的
  // warmupMinutesMin/gapMin）就是在这里被清掉的 —— 只靠 JSON 往返丢不掉这些键，
  // 会跟着第一次保存写进配置文件（复审 P2，2026-12-15）
  return JSON.parse(JSON.stringify((groups.value || []).map(normalizeGroup)))
}

async function saveGroups() {
  if (!window.xnowpost || typeof window.xnowpost.saveScheduleGroups !== 'function') return
  groupMsg.value = ''
  groupSaving.value = true
  try {
    const r = await window.xnowpost.saveScheduleGroups({ groups: plainGroups() })
    if (r && r.ok) {
      groups.value = (r.groups || []).map(normalizeGroup)
      groupMsgKind.value = 'ok'
      groupMsg.value = `已保存：${groups.value.length} 个组，今天会跑 ${r.expandedCount || 0} 个任务（调度器 1 分钟内生效）`
      if (r.idChanges && r.idChanges.length) {
        groupMsgKind.value = 'warn'
        groupMsg.value += `\n有 ${r.idChanges.length} 个组换了编号（重复或越界）：${r.idChanges.map((c) => `${c.label || '未命名'} ${c.from}→${c.to}`).join('、')}`
      }
      if (r.warnings && r.warnings.length) {
        groupMsgKind.value = 'warn'
        groupMsg.value += `\n${r.warnings.join('\n')}`
      }
      await loadGroups()
    } else {
      groupMsgKind.value = 'warn'
      groupMsg.value = (r && r.message) || '保存失败'
    }
  } catch (e) {
    groupMsgKind.value = 'warn'
    groupMsg.value = `保存失败：${e && e.message ? e.message : e}`
  } finally {
    groupSaving.value = false
  }
}

async function migrateGroups() {
  if (!window.xnowpost || typeof window.xnowpost.migrateScheduleGroups !== 'function') return
  const ok = window.confirm('把现在启用的老闹钟各包成一个组？老闹钟会**停用**但不会删除，随时能改回来。')
  if (!ok) return
  groupSaving.value = true
  groupMsg.value = ''
  try {
    const r = await window.xnowpost.migrateScheduleGroups()
    if (r && r.ok) {
      groupMsgKind.value = 'ok'
      groupMsg.value = `已迁移 ${r.migrated} 条老闹钟进组${r.leftOver ? `（${r.leftOver} 条迁不了，留在原处）` : ''}。回滚：把老闹钟重新启用 + 删掉这些组。`
      await load()
      await loadGroups()
    } else {
      groupMsgKind.value = 'warn'
      groupMsg.value = (r && r.message) || '迁移失败'
    }
  } catch (e) {
    groupMsgKind.value = 'warn'
    groupMsg.value = `迁移失败：${e && e.message ? e.message : e}`
  } finally {
    groupSaving.value = false
  }
}

onMounted(async () => {
  // 首个 await 抛错不能阻断后面的初始化（P2-3）
  try {
    await load()
  } catch (e) {
    console.error('加载闹钟失败:', e)
  }
  // 懒人设定读的是另一个文件（config/schedule-groups.json），它失败不许拖累闹钟卡片
  try {
    await loadGroups()
  } catch (e) {
    console.error('加载懒人设定失败:', e)
  }
  // 正在跑的那一轮：10 秒刷一次，长任务跑起来后才看得到「已 X 分钟」和停止按钮
  try {
    await loadRunning()
    runTimer = setInterval(loadRunning, 6000)
  } catch (e) {
    console.error('加载运行状态失败:', e)
  }
  // 检测现有 collect 定时任务（失败不影响闹钟卡片本身）
  try {
    // 2026-12-01：预览模式（无 preload 桥）下按「没有定时任务」处理，别抛 undefined 报错
    const sched = (!window.xnowpost || typeof window.xnowpost.getSchedules !== 'function')
      ? []
      : await window.xnowpost.getSchedules()
    const collectJob = (sched || []).find(j => j.mode === 'collect')
    if (collectJob) {
      collectTime.value = collectJob.time || '21:00'
      collectAuto.value = collectJob.enabled !== false
      // 磁盘上已有 collect 任务 → 采集面板从这一刻起真的在管它，保存时要原样写回
      collectManaged.value = true
      // 恢复上一次勾选的账号
      if (collectJob.collectAccounts) {
        collectSelection.value = collectJob.collectAccounts.split(',').filter(Boolean)
      }
    }
  } catch (e) {
    console.error('读取采集定时任务失败:', e)
  }
  // 下拉是 fixed 定位，滚动/改窗口大小就收起来，免得飘在错位置
  window.addEventListener('scroll', hideAllDrops, true)
  window.addEventListener('resize', hideAllDrops)
  window.addEventListener('click', onDocClick)
})

function hideAllDrops(e) {
  // 下拉自己内部滚动（10 个账号放不下要滚）不能把下拉关掉
  const t = e && e.target
  if (t && t.closest && t.closest('.acc-drop')) return
  for (const job of jobs.value) {
    if (job && job._showDropdown) job._showDropdown = false
  }
  warmOpen.value = -1
}

onUnmounted(() => {
  window.removeEventListener('scroll', hideAllDrops, true)
  window.removeEventListener('resize', hideAllDrops)
  window.removeEventListener('click', onDocClick)
  if (runTimer) { clearInterval(runTimer); runTimer = null }
})

// modeOptions imported from constants.js

// 账号的**平台侧**状态（suspended=已封禁/号没了，challenge=要人机验证）。
// 2026-12-05 事故：TikTok 清掉一批号，本地 cookie 还在 → 定时页选号器全是绿的，
// 凌晨那轮还拿 7 个死号去开浏览器。现在选号前先把死号标出来、禁勾。
const accountStates = ref({})
/** 加载时自动取消了几个被封禁账号的勾选（页面顶部提示用，空串=没发生） */
const autoNote = ref('')

/** 按环境名/账号名/平台前缀多路查找状态（配置里的 name 可能是 01，台账键是 TK01） */
function stateOf(acc) {
  const m = accountStates.value || {}
  const nm = String(acc.name || '').trim()
  const keys = [String(acc.bitEnvId || '').toUpperCase(), nm.toUpperCase()]
  if (/^\d+$/.test(nm)) {
    const p = String(acc.platform || 'tiktok').toLowerCase()
    if (p === 'instagram') keys.push(`INS${nm}`)
    else if (p === 'youtube') keys.push(`YT${nm}`)
    else keys.push(`TK${nm}`)
  }
  for (const k of keys) {
    if (k && m[k] && m[k].accountState) return m[k]
  }
  return {}
}

// 账号按名称排序，并把平台侧状态一起带上（下游选号器直接读 acc.accountState）
const sortedAccounts = computed(() =>
  [...accounts.value]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((a) => {
      const st = stateOf(a)
      return { ...a, accountState: st.accountState || '', accountStateAt: st.accountStateAt || '' }
    })
)

// 账号颜色映射（基于名称的稳定色）
const accColors = {}
function accountColor(name) {
  if (!accColors[name]) {
    const palette = ['#f59e0b','#22c55e','#3b82f6','#ef4444','#8da4ef','#ec4899','#14b8a6','#f97316','#4c74e6','#84cc16','#06b6d4','#d946ef']
    let h = 0
    for (const c of name) h = (h * 31 + c.charCodeAt(0)) % palette.length
    accColors[name] = palette[h]
  }
  return accColors[name]
}

// 显示账号名：统一带平台前缀（2026-12-06 老板口径「TK02 都这样带前缀」）。
// 只改显示 —— job.account 里存的还是原值 `02`，选号 / 保存 / 采集全按原值走，
// 动了原值会让调度器和采集器对不上号。
function displayAccountName(accName) {
  if (!accName) return ''
  const hit = sortedAccounts.value.find(a => a.name === accName)
  return hit ? envNameOf(hit) : accName
}

// 当前闹钟的过滤后账号列表
function filteredAccs(jobIdx) {
  const q = (searchTexts.value[jobIdx] || '').toLowerCase()
  if (!q) return sortedAccounts.value
  // 输入框显示的是带前缀的名字（TK02），所以敲 TK02 和敲 02 都得能命中
  return sortedAccounts.value.filter(a =>
    a.name.toLowerCase().includes(q) || envNameOf(a).toLowerCase().includes(q))
}

// 搜索输入
function onAccSearch(e, i) {
  searchTexts.value[i] = e.target.value
  jobs.value[i]._showDropdown = true
  jobs.value[i]._highlightIdx = 0
  placeDrop(i, e.target)
}

// 点击输入框：下拉若被滚动/ resize 收起过，输入框仍然有焦点，
// 不会再触发 focus 事件 → 必须靠 click 兜底重新打开
function onAccClick(i, el) {
  if (!jobs.value[i]._showDropdown) {
    jobs.value[i]._showDropdown = true
    jobs.value[i]._highlightIdx = 0
  }
  placeDrop(i, el)
}

// 聚焦→显示下拉
function onAccFocus(i) {
  searchTexts.value[i] = ''
  jobs.value[i]._showDropdown = true
  jobs.value[i]._highlightIdx = 0
  placeDrop(i, arguments[1])
}

// 下拉浮层的定位：挂到 body 后要用 fixed 坐标跟着输入框走，
// 空间不够时往上翻（否则列表底部那几个账号还是看不到）
function placeDrop(i, el) {
  if (!el || typeof el.getBoundingClientRect !== 'function') return
  const r = el.getBoundingClientRect()
  const width = Math.max(r.width, 190)
  const count = Math.max(filteredAccs(i).length, 1)
  const height = Math.min(232, count * 30 + 10)
  const below = window.innerHeight - r.bottom
  const flipUp = below < height + 14 && r.top > height + 14
  const top = flipUp ? r.top - height - 4 : r.bottom + 4
  const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8))
  jobs.value[i]._dropStyle = {
    position: 'fixed',
    left: `${Math.round(left)}px`,
    top: `${Math.round(Math.max(8, top))}px`,
    width: `${Math.round(width)}px`,
    maxHeight: `${Math.round(height)}px`,
  }
}

// 失焦→隐藏下拉（延迟给点击选项留时间）
function onAccBlur(i) {
  setTimeout(() => { jobs.value[i]._showDropdown = false }, 150)
}

// 上下箭头
function onAccArrow(i, dir) {
  const list = filteredAccs(i)
  const cur = jobs.value[i]._highlightIdx ?? 0
  jobs.value[i]._highlightIdx = Math.max(0, Math.min(list.length - 1, cur + dir))
}

// 回车选中
function onAccEnter(i) {
  const list = filteredAccs(i)
  const idx = jobs.value[i]._highlightIdx ?? 0
  if (list[idx]) selectAcc(i, list[idx].name)
}

// 选中账号
function selectAcc(i, name) {
  jobs.value[i].account = name
  jobs.value[i]._showDropdown = false
  searchTexts.value[i] = ''
}

/* ===== 养号：多选账号 + 每号随机时长（2026-10-22 用户口径：
   「一个账号一个账号设置比较麻烦，我选要养的账号，选随机时长，你就按顺序一个个养」） ===== */

// 养号时长是单值（分钟），不再做 8~15 随机区间（老板 2026-12-13：「养号时间应该是和闹钟这样的吧」）

const warmOpen = ref(-1)
const warmStyle = ref({})

function warmList(job) {
  return String((job && (job.warmupAccounts || job.account)) || '')
    .split(',').map((s) => s.trim()).filter(Boolean)
}
function warmCount(job) { return warmList(job).length }
function isWarmSel(job, name) { return warmList(job).includes(name) }

/* ── 平台（2026-11-13 用户口径「每个不同的平台是要分开的，不要混在一起」）──
   定时页必须让人一眼看出"这个闹钟跑的是哪个平台的号"，
   并且在勾了跨平台账号时**当场拦住** —— 调度器那边也会拒绝，但等到点保存/到点跑才知道就太晚了。 */
function platformOfAccount(name) {
  const a = sortedAccounts.value.find((x) => String(x.name) === String(name))
  return a ? String(a.platform || 'tiktok').toLowerCase() : ''
}
/** 这个闹钟涉及的平台（去重） */
function jobPlatforms(job) {
  const list = (job.mode === 'warmup' || job.mode === 'batch') ? warmList(job) : (job.account ? [String(job.account)] : [])
  const set = new Set()
  for (const n of list) {
    const p = platformOfAccount(n)
    if (p) set.add(p)
  }
  return [...set]
}
/** 混合平台时返回那句话，用它做警告；单平台返回空串 */
function mixWarn(job) {
  const ps = jobPlatforms(job)
  if (ps.length <= 1) return ''
  const names = ps.map((p) => platformLabel(p)).join('、')
  return `这批账号跨了 ${ps.length} 个平台（${names}）—— 养号/批量不能混平台，请按平台分开建闹钟`
}

/**
 * 这个闹钟应该看到哪些账号（2026-11-14 用户口径「这个地方也要按平台分开」）。
 *
 * 以前养号/批量的账号列表**把 21 个号全列出来**（TikTok 11 个 + Ins 10 个混在一起），
 * 任务明明是 Instagram 的，下拉里全是 TK01–TK11 —— 挑账号要靠记环境名。
 * 现在：
 *   · 已经选了账号 → 按已选账号的平台过滤（保证同一批不混平台）；
 *   · 还没选（新闹钟）→ 按 `job.platform`（用户在卡片上选的平台）过滤；
 *   · 两个都没有 → 才显示全部（老数据没 platform 字段时不能把号藏起来）。
 */
/**
 * 这个闹钟当前"算哪个平台"（2026-11-14）：
 *   · 卡片上显式选过 → 就是它；
 *   · 没选但已勾的号都是同一个平台 → 那个平台（老数据兼容）；
 *   · 都没有 → tiktok（新闹钟默认）。
 */
function effectivePlatform(job) {
  const explicit = String((job && job.platform) || '').toLowerCase()
  if (explicit) return explicit
  const ps = jobPlatforms(job)
  if (ps.length === 1) return ps[0]
  return 'tiktok'
}

/**
 * 卡片上要显示那几个平台按钮（2026-11-15 祥哥「这个切换平台的方式不好用」）。
 *
 * 以前是一个药丸「Instagram ⇄」循环切换：看不出有几个平台、下一个是谁。
 * 现在把**配置里真实有账号的平台**都列出来，带账号数；当前平台永远在（哪怕是 0 个号，
 * 否则「切到 YouTube 之后按钮消失」会让人以为坏了）。
 */
function platformChoices(job) {
  const counts = new Map()
  for (const a of accounts.value || []) {
    const p = String(a.platform || 'tiktok').toLowerCase()
    counts.set(p, (counts.get(p) || 0) + 1)
  }
  const cur = effectivePlatform(job)
  if (!counts.has(cur)) counts.set(cur, 0)
  return [...counts.entries()]
    .map(([key, count]) => ({ key, count, label: platformLabel(key) }))
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key))
}

/**
 * 点平台按钮切平台（2026-11-15）。
 *
 * 比"轮换"多做一件事：**每个平台各记各的选择**（`_selByPlat`，`_` 开头不写盘）。
 * 从 TikTok 切到 Instagram 再切回来，11 个 TK 号还在 —— 以前是直接清空，
 * 用户切一下就得重选 11 个号。
 */
function setJobPlatform(i, key) {
  const job = jobs.value[i]
  if (!job) return
  const next = String(key || '').toLowerCase()
  const cur = effectivePlatform(job)
  if (!next || next === cur) return
  const isList = job.mode === 'warmup' || job.mode === 'batch'
  job._selByPlat = job._selByPlat || {}
  job._selByPlat[cur] = isList ? warmList(job) : (job.account ? [job.account] : [])
  const back = Array.isArray(job._selByPlat[next]) ? job._selByPlat[next].slice() : []
  job.platform = next
  if (isList) setWarmList(i, back)
  else job.account = back[0] || ''
  saveError.value = `已切到 ${platformLabel(next)}：${back.length ? `这个平台上次选了 ${back.length} 个号` : '还没选号，点账号框挑'}`
  setTimeout(() => { saveError.value = '' }, 6000)
}

/** 点平台标签切换（**旧实现**，保留给脚本/测试引用；界面已改用上面的分段按钮） */
function toggleJobPlatform(i) {
  const job = jobs.value[i]
  if (!job) return
  const cycle = platformCycle.value
  const cur = effectivePlatform(job)
  const next = cycle[(cycle.indexOf(cur) + 1) % cycle.length]
  setJobPlatform(i, next)
}

function accountsForJob(job) {
  const all = sortedAccounts.value || []
  // 平台优先：卡片上显式选的平台 > 已选账号反推的平台 > 不过滤
  const target = String((job && job.platform) || '').toLowerCase()
    || (jobPlatforms(job).length === 1 ? jobPlatforms(job)[0] : '')
  if (!target) return all
  const filtered = all.filter((a) => String(a.platform || 'tiktok').toLowerCase() === target)
  // 过滤后一个都不剩就别硬撑（配置可能还没填对），回退成全量避免"下拉空的选不了"
  return filtered.length ? filtered : all
}

/**
 * 当前平台列表里勾了几个。
 * 2026-12-10 老板：「这个闹钟选号的逻辑是不是有点不对」——
 * 原来下拉框写的是 `已选总数 / 本平台可选数`，跨平台时会出现「22 / 16」这种
 * 分子大于分母的数字（22 是他全部勾的号，16 只是 TikTok 的）。两个数口径必须一致。
 */
function platSelCount(job) {
  const list = accountsForJob(job) || []
  const sel = new Set(warmList(job))
  return list.filter((a) => sel.has(String(a.name))).length
}

function warmTitle(job) {  const l = warmList(job)
  return l.length ? `按这个顺序养：${l.join(' → ')}` : '点一下勾选要养的账号（可多选，会按勾选顺序一个号一个号养）'
}
function setWarmList(i, list) {
  const job = jobs.value[i]
  job.warmupAccounts = list.join(',')
  // 养号不需要 job.account（那是「生成完发到哪个号」），清掉免得被当成发布目标
  job.account = ''
}
function toggleWarmAcc(i, name) {
  const cur = warmList(jobs.value[i])
  const next = cur.includes(name) ? cur.filter((x) => x !== name) : [...cur, name]
  setWarmList(i, next.sort())
}
function warmAll(i, on) {
  // 只全选**当前平台可见的**那些（下拉已经按平台过滤，全选不能再把别的平台带进来）
  // 2026-12-05：已封禁/要验证的号排除掉 —— 定时任务本来也会跳过，勾上只是自欺欺人
  setWarmList(i, on ? accountsForJob(jobs.value[i]).filter((a) => !isDead(a)).map((a) => a.name) : [])
}
// 懒人组任务行的养号时长（区间随机；没填就给默认 8~15，老板不用手填）
function taskWarmMin(t) {
  const lo = Number(t && t.warmupMinutesMin)
  if (lo > 0) return Math.round(lo)
  const one = Number(t && t.warmupMinutes)
  return one > 0 ? Math.round(one) : 8
}
function taskWarmMax(t) {
  const lo = taskWarmMin(t)
  const hi = Number(t && t.warmupMinutesMax)
  if (hi > 0) return Math.max(lo, Math.round(hi))
  return Math.max(15, Math.round(lo * 1.5))
}
// which: min | max；改完保证 lo<=hi，并把老的单值字段清掉
function setTaskWarm(t, which, v) {
  if (!t) return
  let n = Math.round(Number(v))
  if (!(n > 0)) n = which === 'min' ? 8 : 15
  n = Math.max(1, Math.min(600, n))
  if (which === 'min') {
    // 改下限时，上限跟不上了就把上限一起顶上去（不把用户填的数挪走）
    t.warmupMinutesMin = n
    if (!(Number(taskWarmMax(t)) >= n)) t.warmupMinutesMax = n
  } else {
    t.warmupMinutesMax = n
    if (!(Number(taskWarmMin(t)) <= n)) t.warmupMinutesMin = n
  }
  delete t.warmupMinutes
  groupsDirty.value = true
}

function warmMin(job) {
  const lo = Number(job && job.warmupMinutesMin)
  if (lo > 0) return lo
  const old = Number(job && job.warmupMinutes)
  return old > 0 ? old : 8
}
function warmMax(job) {
  const hi = Number(job && job.warmupMinutesMax)
  if (hi > 0) return Math.max(warmMin(job), hi)
  const old = Number(job && job.warmupMinutes)
  // 老配置只有单值（比如 8）：当下限用，上限至少 15 —— 时长必须随机，固定值容易被平台风控
  return old > 0 ? Math.max(15, Math.round(old * 1.5)) : 15
}
function setWarmSpan(i, which, v) {
  const job = jobs.value[i]
  if (!job) return
  const n = Math.max(1, Math.min(600, Math.round(Number(v) || 1)))
  let lo = warmMin(job)
  let hi = warmMax(job)
  if (which === 'min') lo = n
  else hi = n
  if (hi < lo) {
    if (which === 'min') hi = lo
    else lo = hi
  }
  job.warmupMinutesMin = lo
  job.warmupMinutesMax = hi
  delete job.warmupMinutes
}
function fmtSpan(mins) {
  const h = Math.floor(mins / 60)
  const m = Math.round(mins % 60)
  return h ? `${h} 小时 ${m} 分` : `${m} 分钟`
}
function warmEta(job) {
  const n = warmCount(job)
  if (!n) return '还没选账号：先点「选择要养的账号」'
  const lo = warmMin(job)
  const hi = warmMax(job)
  const per = lo === hi ? `${lo} 分钟` : `${lo}~${hi} 分钟随机`
  // 脚本里每个号之间还会歇 45~120 秒（避免两个号紧挨着活动）
  return `${n} 个号依次养 · 每号 ${per} · 预计约 ${fmtSpan(n * hi + (n - 1) * 1.5)}`
}

// 批量：一个闹钟把选中的号按顺序做完（生成 → 发布），跑完就结束。
// 实测单个号「生成 + 发布」5~10 分钟（生成 3~6 分钟，发布 1~3 分钟），所以按 10 分钟/号估。
function batchTag(job) {
  const n = warmCount(job)
  return n ? `按顺序跑 ${n} 个号` : '未选账号'
}
function batchEta(job) {
  const n = warmCount(job)
  if (!n) return '还没选账号：先点「选择要处理的账号」'
  return `${n} 个号依次生成+发布 · 每号约 5~10 分钟 · 预计 ${fmtSpan(n * 5)}~${fmtSpan(n * 10)}，跑完自己结束`
}
function toggleWarmDrop(i, el) {
  if (warmOpen.value === i) { warmOpen.value = -1; return }
  warmOpen.value = i
  placeWarmDrop(el)
}
function placeWarmDrop(el) {
  if (!el || typeof el.getBoundingClientRect !== 'function') return
  const r = el.getBoundingClientRect()
  const width = 232
  // 高度按全量算（过滤后的条数只会更少，算大一点只是底部多留白，不会截断）
  const height = Math.min(300, Math.max(60, accounts.value.length * 28 + 46))
  const below = window.innerHeight - r.bottom
  const flipUp = below < height + 14 && r.top > height + 14
  const top = flipUp ? r.top - height - 4 : r.bottom + 4
  const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8))
  warmStyle.value = {
    position: 'fixed',
    left: `${Math.round(left)}px`,
    top: `${Math.round(Math.max(8, top))}px`,
    width: `${width}px`,
    maxHeight: `${height}px`,
  }
}
// 点空白处收起（按钮上用了 @click.stop，所以不会刚开就被关）
function onDocClick(e) {
  if (warmOpen.value < 0) return
  const t = e && e.target
  if (t && t.closest && (t.closest('.warm-drop') || t.closest('.warm-acc'))) return
  warmOpen.value = -1
}

// ===== 闹钟管理 =====

async function load() {
  // 2026-12-01：浏览器里预览（没有 preload 桥）时别抛 undefined 报错，直接按「没有闹钟」处理
  //
  // 2026-12-22：**磁盘上没有闹钟时不再造示例**。这里原来调 resetDefaults() 塞两条
  // （08:30 批量生成+发布 / 02:00 养号），调度器那边 SEED_JOBS 已经是空列表，页面自己又造
  // 两条出来，一按「保存全部」就真落盘 —— 「首次启动不预置示例」只做了一半。
  // 现在空就是空，页面显示「还没有闹钟 · 点下面『添加闹钟』」，用户自己决定要不要建。
  if (!window.xnowpost || typeof window.xnowpost.getSchedules !== 'function') {
    jobs.value = []
    return
  }
  try {
    jobs.value = await window.xnowpost.getSchedules()
  } catch (e) {
    console.error('读取定时任务失败:', e)
    jobs.value = []
  }
  if (!Array.isArray(jobs.value)) jobs.value = []
  // 与磁盘数据对账：修复历史遗留的重复 id，并把发号器对齐到当前最大 id
  idSeq = reconcileJobIds(jobs.value)
  // 只把**历史默认标签**对齐到当前模式名（"早间内容"→"视频+图文"）。
  // 不能无条件覆盖："发布（YouTube）" 这种带平台的标签每次打开页面都会被改成 "只发布"，
  // 平台信息就丢了（2026-11-15）。
  for (const job of jobs.value) {
    if (!modeLabelMap[job.mode]) continue
    if (!job.label || LEGACY_MODE_LABELS.includes(job.label)) job.label = modeLabelMap[job.mode]
  }
  // 加载账号列表（用于闹钟的账号选择器）
  try {
    const config = await window.xnowpost.getConfig()
    accounts.value = config.accounts || []
    /**
     * 再把平台侧状态拉一次（封禁 / 要人机验证）。
     * 2026-12-05：TikTok 清号后本地 cookie 还在，选号器全是绿的 —— 用户根本看不出
     * 哪几个号已经废了，凌晨那轮就照旧拿死号去开浏览器。
     * 加 3 秒上限：这个接口要问 FoxProfile 内核，内核没起时会干等 10 秒，
     * 不能为了标红把整个页面卡住（拿不到就当"不知道"，不影响选号）。
     */
    try {
      const r = await Promise.race([
        window.xnowpost.listAccounts(),
        new Promise((res) => setTimeout(() => res(null), 3000)),
      ])
      const m = {}
      for (const one of ((r && r.ok && r.list) || [])) {
        const key = String(one.env || '').toUpperCase()
        if (key && one.accountState) {
          m[key] = { accountState: one.accountState, accountStateAt: one.accountStateAt || '' }
        }
      }
      accountStates.value = m
      /**
       * 2026-12-09：把「只在内核里、还没进配置」的环境也并进选号器。
       *
       * 选号器原来只吃 `config.accounts`，而账号页吃的是「配置 ∪ 内核环境」——
       * 界面看得到 22 个号，闹钟里只能勾 16 个，剩下 6 个连复选框都没有，
       * 只能人工去改 user.json。老板 12-09 凌晨就是这么被卡住的。
       *
       * name 沿用配置里的约定：`TK01` → `01`（两位数），`INS01`/`YT01` 原样。
       * 这些条目带 `_unconfigured`，保存时由 `ensureAccounts` 补进配置，
       * 不补的话调度器的 `dropMissingAccounts` 会静默丢掉 —— 勾了等于没勾。
       */
      const known = new Set((accounts.value || []).map((a) => String(a.name)))
      const extra = []
      for (const one of ((r && r.ok && r.list) || [])) {
        const env = String(one.env || '').toUpperCase()
        if (!env) continue
        const nm = env.startsWith('TK') ? env.slice(2) : env
        if (!nm || known.has(nm)) continue
        known.add(nm)
        const plat = env.startsWith('INS') ? 'instagram' : (env.startsWith('YT') ? 'youtube' : 'tiktok')
        extra.push({
          name: nm,
          platform: plat,
          bitEnvId: env,
          browserEnv: env,
          username: '',
          _unconfigured: true,
        })
      }
      if (extra.length) {
        accounts.value = [...(accounts.value || []), ...extra]
        console.info(`[定时] 内核里另有 ${extra.length} 个环境不在配置中，已列入选号器：${extra.map((x) => x.name).join('、')}`)
      }
      /**
       * 已经勾在闹钟里的**已封禁**账号：自动取消勾选（老板口径：只保留正常的账号）。
       * 只剔 suspended（明确封禁/号已不存在）；challenge 留着 —— 过一次验证还能救，
       * 删掉反而要手动重勾。改动只在内存里，点「保存全部」才落盘。
       */
      let dropped = 0
      for (const j of jobs.value) {
        for (const field of ['warmupAccounts', 'collectAccounts']) {
          const raw = String(j[field] || '').trim()
          if (!raw) continue
          const parts = raw.split(',').map((s) => s.trim()).filter(Boolean)
          const kept = parts.filter((n) => !nameIsSuspended(n, j.platform))
          if (kept.length !== parts.length) {
            dropped += parts.length - kept.length
            j[field] = kept.join(',')
          }
        }
      }
      if (dropped) {
        saved.value = false
        autoNote.value = `已自动取消 ${dropped} 个被封禁账号的勾选（点「保存全部」写入配置）`
      }
    } catch (_) {}

    /**
     * 兜底：配置里已经不存在、但闹钟名单还留着的号（幽灵号）。
     *
     * 2026-12-06 祥哥：「封禁的账号已经手动删除了，但打开闹钟里面之前选择的
     * 账号信息状态怎么没变」→ 又问「还需要我另外手动点保存吗，要是我忘了怎么办」。
     *
     * 所以这里**不用他点保存**：主进程 `schedule:pruneGhosts` 自己读盘对账、
     * 有幽灵当场写回，返回的就是清理后的完整任务表。界面只负责说一句话。
     *
     * 和 `accounts:remove` 的 ④.5 分工：那边管「刚删的号」（知道是谁，精确摘），
     * 这里管历史遗留（上个版本删的、配置被手改的、别处拷来的）。
     */
    try {
      if (typeof window.xnowpost.pruneScheduleGhosts === 'function') {
        const pr = await window.xnowpost.pruneScheduleGhosts()
        if (pr && pr.ok && pr.removed) {
          jobs.value = pr.jobs
          const who = (pr.ghosts || [])
            .map((g) => `${g.time || ''} ${g.ghosts.join('/')}`.trim())
            .filter(Boolean)
            .join('、')
          autoNote.value = `闹钟里有 ${pr.removed} 个账号已经删掉了（${who}），已自动清理，不用点保存`
        }
      }
    } catch (_) {}
  } catch (_) {}
}

/**
 * 新闹钟的时间：接在最后一个闹钟后面 2 小时（跨天回绕），并主动跳过已经占用的分钟。
 * 原来固定 '12:00' —— 连点两次「添加闹钟」就有两个 12:00，保存时被判「同一分钟互相抢环境」，
 * 用户还得自己改时间（老板 2026-12-13：操作越精简越好）。
 */
function nextJobTime(list) {
  // ⚠️ 占用分钟必须算上采集任务：采集默认 21:00，排除了它就会给出 21:00，
  //    正好是 findTimeConflicts 要报的「同一分钟抢环境」。
  const used = new Set((list || []).filter((j) => j && j.time).map((j) => j.time))
  // 采集定时可能还没进 jobs（save() 时才生成那条 collect），但它同样占一个分钟：
  // 只看 jobs 会给出 21:00 = 和默认采集撞同一分钟（2026-12-13 实测踩到）
  // 界面上采集面板写着「每日定时采集 21:00 启用」时，用户就不该再拿到 21:00 的闹钟
  // （哪怕这一轮还没落盘成 collect 任务）—— 按界面所见避开，别让他自己发现撞了
  if (collectTime.value && collectAuto.value !== false) used.add(collectTime.value)
  const last = [...(list || [])].reverse().find((j) => j && j.mode !== 'collect' && /^\d{1,2}:\d{2}$/.test(String(j.time || '')))
  let baseMin = 12 * 60
  if (last) {
    const [h, mi] = String(last.time).split(':').map(Number)
    if (Number.isFinite(h) && Number.isFinite(mi)) baseMin = h * 60 + mi + 120
  }
  for (let k = 0; k < 24 * 60; k += 30) {
    const t = (baseMin + k) % (24 * 60)
    const hh = String(Math.floor(t / 60)).padStart(2, '0')
    const mm = String(t % 60).padStart(2, '0')
    const s = hh + ':' + mm
    if (!used.has(s)) return s
  }
  return '12:00'
}

function addJob() {
  // 模式/平台沿用最后一个闹钟：用户连加几个闹钟时通常就是同一类活，少点两次
  const last = [...jobs.value].reverse().find((j) => j && j.mode !== 'collect')
  jobs.value.push({
    id: nextJobId(),
    time: nextJobTime(jobs.value),
    mode: last ? (last.mode || 'video') : 'video',
    label: last ? (last.label || '仅视频') : '仅视频',
    enabled: true,
    account: '',
    platform: (last && last.platform) || 'tiktok',
  })
}

/**
 * 同一分钟的两个闹钟会互相抢同一个指纹环境（P1-6，2026-12-01 审查）。
 *
 * 为什么不能只靠调度器的串行队列：串行只保证不"同时跑"，不保证不互相打断——
 * 前一个跑到一半，后一个在同一分钟进队，前一个的浏览器环境会被 openFoxPage 关掉。
 * 保存时把同一分钟的成对闹钟挑出来，让用户错开。
 */
function findTimeConflicts (list) {
  const on = (list || []).filter((j) => j && j.enabled === true && j.time)
  const bad = []
  for (let i = 0; i < on.length; i += 1) {
    for (let k = i + 1; k < on.length; k += 1) {
      const a = on[i]
      const b = on[k]
      if (a.time !== b.time) continue
      const namesOf = (j) => String(j.account || j.warmupAccounts || j.collectAccounts || '')
        .split(',').map((s) => s.trim()).filter(Boolean)
      const sa = new Set(namesOf(a))
      const overlap = namesOf(b).filter((x) => sa.has(x))
      const samePlat = a.platform && a.platform === b.platform
      if (overlap.length || samePlat) {
        bad.push({ time: a.time, accounts: overlap, labels: [a.label || a.mode, b.label || b.mode] })
      }
    }
  }
  return bad
}

// modeLabelMap imported from constants.js

// 设置模式 + 自动更新标签。
// 2026-10-22 用户口径：「添加闹钟应该都是一样的，选择的功能不一样，就变换不一样」——
// 所以每一行都是同一套 4 个模式按钮，只是选完之后下面出现的控件不同；
// 切换必须**可逆**：切到养号时把原来的账号带进养号名单，切回发布时把账号还回去，
// 不许出现「点了一下，08:30 那个号当天就不发了」这种事。
function setMode(i, val) {
  const job = jobs.value[i]
  const wasWarmup = job.mode === 'warmup'
  const wasBatch = job.mode === 'batch'
  job.mode = val
  // 标签跟随模式选择，但**只覆盖默认名**：用户自己起过名字（「发布（YouTube）」这种）
  // 切模式不许把它冲掉 —— 名字框现在能改，无条件覆盖就成了"改了不算"（C 组 2026-12-17）
  if (!job.label || Object.values(modeLabelMap).includes(job.label)) {
    job.label = modeLabelMap[val] || val
  }

  if (val === 'warmup') {
    if (!wasWarmup) job._prevAccount = job.account || ''      // _ 开头的字段不会写盘
    // 第一次切过来：原来选的账号直接进名单；没有就默认全选。时长默认 8~15 分钟随机。
    if (!job.warmupAccounts) {
      job.warmupAccounts = job._prevAccount || accounts.value.map((a) => a.name).join(',')
    }
    if (!(Number(job.warmupMinutes) > 0)) job.warmupMinutes = 8
    delete job.warmupMinutesMin
    delete job.warmupMinutesMax
    job.account = ''
  } else if (val === 'batch') {
    // 批量：一个闹钟按顺序把选中的号全做完（生成 → 发布），跑完就结束。
    // 没有「发布到哪个号」这回事，所以 job.account 清空；名单共用 warmupAccounts 字段
    // （同样是"一串账号"的语义，存盘/热重载/跨重启都能还原）。
    if (!wasBatch && !wasWarmup) job._prevAccount = job.account || ''
    if (!warmList(job).length) {
      job.warmupAccounts = job._prevAccount || accounts.value.map((a) => a.name).join(',')
    }
    job.account = ''
    delete job.warmupMinutesMin
    delete job.warmupMinutesMax
    // 老单值字段也一起清：养号 → 批量来回切过的话，`warmupMinutes=8` 会留在批量这个 job 上
    // 跟着写进 schedule.json（运行端不读，纯脏字段；复审 P2，2026-12-15）
    delete job.warmupMinutes
  } else if (wasWarmup && !job.account) {
    // 切回发布：把账号还回去。名单里只有一个号就用它（跨重启也能还原，靠 warmupAccounts）
    const list = warmList(job)
    job.account = job._prevAccount || (list.length === 1 ? list[0] : '')
  }
}

function cloneJob(i) {
  const orig = jobs.value[i]
  jobs.value.splice(i + 1, 0, {
    ...JSON.parse(JSON.stringify(orig)),
    id: nextJobId(),
    label: orig.label + ' (复制)',
  })
}

function removeJob(i) {
  jobs.value.splice(i, 1)
  // searchTexts 是按全局下标存的，删除后下标整体前移，必须清空重建，
  // 否则会把上一个闹钟的搜索词套到错误的下一个闹钟上
  searchTexts.value = {}
}

/**
 * 批量删除（2026-12-09 祥哥：「闹钟没有批量删除吗，一个一个删除好累」）。
 * 用 id 而不是下标：groupedJobs 是按账号重新分组的，表格顺序 ≠ jobs 数组顺序，
 * 存下标会在任一闹钟改账号后错删别人。
 */
const selIds = ref([])

function toggleSel(id) {
  const i = selIds.value.indexOf(id)
  if (i >= 0) selIds.value.splice(i, 1)
  else selIds.value.push(id)
}

function groupAllSel(group) {
  return group.jobs.length > 0 && group.jobs.every((j) => selIds.value.includes(j.id))
}

function groupPartlySel(group) {
  const n = group.jobs.filter((j) => selIds.value.includes(j.id)).length
  return n > 0 && n < group.jobs.length
}

function toggleGroup(group) {
  const ids = group.jobs.map((j) => j.id)
  if (groupAllSel(group)) selIds.value = selIds.value.filter((id) => !ids.includes(id))
  else selIds.value = [...new Set([...selIds.value, ...ids])]
}

async function removeSelected() {
  const n = selIds.value.length
  if (!n) return
  // 说清「立即保存」的副作用：没保存的其他改动会一起落盘（复审提的，别让人以为只删了闹钟）
  if (!confirm(`确定删除 ${n} 个闹钟？删完立即保存（其他没保存的改动也会一起存上）。`)) return
  const drop = new Set(selIds.value)
  jobs.value = jobs.value.filter((j) => !drop.has(j.id))
  selIds.value = []
  searchTexts.value = {}
  menuJob.value = ''
  headMenu.value = false
  // 删除是终态动作，不留「删了但没点保存、重启又回来了」这种坑
  await save()
}

function toggleAll(enabled) {
  jobs.value.forEach(j => (j.enabled = enabled))
}

// 按账号分组（同账号闹钟排一起，无账号的放最后，过滤掉采集任务）
const groupedJobs = computed(() => {
  const groups = {}
  for (const job of jobs.value) {
    // 采集任务已有独立面板，不在闹钟卡片区域重复展示
    if (job.mode === 'collect') continue
    const key = job.account || ''
    if (!groups[key]) groups[key] = { account: job.account || '', jobs: [] }
    groups[key].jobs.push(job)
  }
  // 有账号的组在前，无账号在后
  const hasAccount = Object.entries(groups).filter(([k]) => k)
  const noAccount = Object.entries(groups).filter(([k]) => !k)
  hasAccount.sort(([a], [b]) => a.localeCompare(b))
  return [...hasAccount, ...noAccount].map(([, v]) => ({
    ...v,
    title: groupTitle(v),
  }))
})

/**
 * 分组标题。
 * 为什么不能只看 mode：一个「不指定账号」的组里可能同时有养号和批量闹钟（今天就是这样）。
 * 「未指定账号（仅生成，不发布）」这句话对养号/批量是**错的** —— 它们照样会发布，
 * 只是"发到哪个号"写在名单里，不写在单行上。
 */
function groupTitle(v) {
  if (v.account) return `账号 ${v.account}`
  const modes = new Set(v.jobs.map((x) => x.mode))
  const listOnly = modes.has('warmup') || modes.has('batch')      // 账号写在名单里，照样会发布
  const hasPlain = [...modes].some((m) => m !== 'warmup' && m !== 'batch')  // 没选号 = 只生成不发布
  if (listOnly && !hasPlain) {
    if (modes.size === 1 && modes.has('warmup')) return '养号队列（不发布）'
    if (modes.size === 1 && modes.has('batch')) return '批量队列（按顺序生成+发布）'
    return '养号 / 批量队列（账号在名单里）'
  }
  // 混着"没选号的仅视频"时，不能整组都说"仅生成"，也不能整组说"会发布"
  if (listOnly && hasPlain) return '不选账号的闹钟（批量/养号会发布，其余仅生成）'
  return '未指定账号（仅生成，不发布）'
}

// 获取组内闹钟在全局 jobs 中的索引
function globalIndex(group, jIdx) {
  return jobs.value.indexOf(group.jobs[jIdx])
}

async function save() {
  saving.value = true
  try {
    // ⚠️ 送进 IPC 的必须是能结构化克隆的纯数据：
    //    ① 以 _ 开头的都是界面临时字段（_showDropdown / _highlightIdx / _dropStyle…），
    //       其中 _dropStyle 是响应式对象，直接传会报
    //       "Failed to execute 'structuredClone' on 'Window': #<Object> could not be cloned."
    //    ② Vue 的响应式代理本身也克隆不了 → 统一走一遍 JSON 往返拿纯对象。
    //    按前缀过滤而不是白名单，避免以后新增的调度字段被悄悄丢掉。
    const raw = JSON.parse(
      JSON.stringify(
        jobs.value
          // 采集定时任务由下面的 collectJob 统一生成，内存里那份不作数（防止出现两条）
          .filter((j) => j.mode !== 'collect')
          .map((j) => {
            const plain = {}
            for (const [k, v] of Object.entries(j)) {
              if (k.startsWith('_')) continue
              plain[k] = v
            }
            /**
             * 平台随闹钟一起存下来（2026-11-13 用户口径「每个不同的平台是要分开的」）。
             * 为什么要在界面算：调度器只能按"账号名反查配置"猜平台，
             * 而账号可能被改名/删掉；存下来就是**当时的意图**，不会因为后来改配置而跑错平台。
             * 混平台时**不写** platform（留空 = 让调度器按账号再判一次并拒绝执行）。
             */
            const ps = jobPlatforms(j)
            // 卡片上显式选的平台优先（2026-11-14）；没选才按已勾账号反推，混平台留空让调度器拒绝
            // ⚠️ 这里的循环变量叫 `j`（不是 job）—— 写成 job 会报 "job is not defined"（已踩）
            const explicitPlat = String(j.platform || '').toLowerCase()
            plain.platform = explicitPlat || (ps.length === 1 ? ps[0] : '')
            return plain
          }),
      ),
    )

    /*
     * 采集定时也走这一处保存（2026-10-19 收口）。
     * 以前采集面板有独立的「保存」：它自己 getSchedules() 读**磁盘**再写回，
     * 用户在闹钟卡片上的改动还在内存里没保存 → 被磁盘旧数据整体盖掉，改动静默丢失。
     * 现在只有一个「保存全部」，两边一起写。
     *
     * ⚠️ 2026-12-02 审查 P0：判据以前是 `if (collectTime.value)`，而 collectTime 初值
     * `'21:00'` 非空 → 恒真 → 改任何闹钟点保存都凭空建一条采集。改看 collectManaged
     * （磁盘上已有 collect，或用户在采集面板上动过）。
     */
    if (collectManaged.value && collectTime.value) {
      const existing = jobs.value.find((j) => j.mode === 'collect')
      /**
       * 采集也要记平台（2026-11-13）：没勾具体账号时，调度器靠 `job.platform` 决定
       * `--platform` 参数（否则会把两个平台混在一轮里采）。
       * 勾了账号就按账号算 —— 混平台时留空，让调度器拒绝执行。
       */
      const selPlats = [...new Set(
        (collectSelection.value || []).map((n) => platformOfAccount(n)).filter(Boolean),
      )]
      raw.push({
        id: (existing && Number(existing.id)) || nextJobId(),
        time: collectTime.value,
        mode: 'collect',
        label: '数据采集 + 日报',
        enabled: collectAuto.value !== false,
        collectAccounts: collectSelection.value.join(','),
        platform: selPlats.length === 1 ? selPlats[0] : '',
      })

      /**
       * 2026-11-15 真机事故：这条 `filter(mode !== 'collect')` 把**按平台分开的采集任务**
       * （06:10 YouTube / 06:20 Instagram）一起过滤掉了，而保存时只重新生成一条 ——
       * 祥哥点了一次「保存全部」，那两条当场消失。现在把面板不管的 collect 原样带回。
       */
      raw.push(...preserveUnmanagedCollectJobs(jobs.value, existing && existing.id))
    }

    // 界面完全不认识的模式（老数据的 auto/post、以后可能新增的）也原样带回，不静默删
    // ⚠️ 'collect' 必须算「认识」的：漏了它，采集任务会被上面和这里各保留一次
    //    （2026-11-15 自测踩到：点一次保存 → 13 条，11/31/32 外面多出 36/37/38）
    raw.push(...preserveUnknownModeJobs(
      jobs.value,
      ['batch', 'video', 'publish', 'warmup', 'collect', ...modeOptions.map((o) => o.value)],
    ))

    // 最后一道闸：同一个 id 只留一条（重复 = 同一个闹钟每天跑两次）
    const finalJobs = dedupeById(raw)
    /**
     * 2026-12-09：勾了「只在内核里、配置里没有」的号，保存前先把它补进 user.json.accounts。
     * 不补的话闹钟存得进去，但调度器 `dropMissingAccounts` 会当「已删除账号」静默丢掉，
     * 到点一看什么都没发 —— 比不让勾更坑。
     */
    try {
      const used = new Set()
      for (const j of finalJobs) {
        for (const f of ['account', 'warmupAccounts', 'collectAccounts']) {
          for (const n of String(j[f] || '').split(',').map((s) => s.trim()).filter(Boolean)) used.add(n)
        }
      }
      const knownNames = new Set((accounts.value || []).filter((a) => !a._unconfigured).map((a) => String(a.name)))
      const missing = [...used].filter((n) => !knownNames.has(n))
      if (missing.length) {
        const r = await window.xnowpost.ensureAccounts(missing)
        if (r && r.ok === false) {
          // 补配置失败会让这批号在调度器里被当「已删除」跳过，必须让用户看见
          saveError.value = `有 ${missing.length} 个号只在内核里、补进配置失败：${r.message || '未知原因'}`
        } else if (r && r.ok && (r.added || []).length) {
          const addedSet = new Set(r.added.map(String))
          accounts.value = (accounts.value || []).map((a) => (
            addedSet.has(String(a.name)) ? { ...a, _unconfigured: false } : a
          ))
          console.info(`[定时] 已补 ${r.added.length} 个账号进配置：${r.added.join('、')}`)
        }
      }
    } catch (_) { /* 补配置失败不阻断保存；调度器那边会按缺失跳过并记日志 */ }
    const result = await window.xnowpost.saveSchedules(finalJobs)
    if (!result || !result.ok) {
      saveError.value = result?.message || '保存失败'
      saved.value = false
    } else {
      // 混平台的闹钟：调度器那边会拒绝执行，但不能等到点跑了才知道 —— 存完就直说。
      // 用 warn 样式（不是红错误）：保存本身是成功的，只是这个闹钟到点会跳过。
      const mixed = raw.filter((j) => (j.mode === 'warmup' || j.mode === 'batch' || j.mode === 'collect')
        && !j.platform
        && (j.mode === 'collect' ? String(j.collectAccounts || '').split(',').filter(Boolean).length : warmList(j).length) > 1)
      /**
       * 2026-12-01 审查补的两道闸（P1-5 / P1-6）：
       *   ① 全部关着 = 配了也永远不会跑。老实现只回一句「已保存」，用户第二天发现什么都没发生。
       *   ② 两个闹钟卡在同一分钟会互相抢同一个指纹环境（openFoxPage 会关掉对方浏览器）。
       */
      const enabledCount = finalJobs.filter((j) => j.enabled === true).length
      const nearDup = findTimeConflicts(finalJobs)
      const warns = []
      if (mixed.length) {
        warns.push(`${mixed.length} 个闹钟混了多个平台的账号（${mixed.map((j) => j.time).join('、')}）—— 到点会被跳过，请按平台分开建闹钟`)
      }
      if (!enabledCount) {
        warns.push('所有闹钟都是关闭状态 —— 到点不会跑。打开开关后再保存一次')
      }
      if (nearDup.length) {
        warns.push(`${nearDup.length} 组闹钟卡在同一分钟（${nearDup.map((d) => d.time).join('、')}）—— 会互相抢同一个环境，请错开至少 30 分钟`)
      }
      /**
       * P1-3（2026-12-01 审查）：图文 + 指定账号 = **整轮跳过**。
       * scheduler.js:788 那里已经拦住了（TikTok 没有相册/图片自动发布通道），
       * 但用户是"配完第二天发现什么都没发生"才知道。保存时就直说。
       */
      const postJobs = finalJobs.filter((j) => j.mode === 'post' && String(j.account || '').trim() && j.enabled === true)
      if (postJobs.length) {
        warns.push(`${postJobs.length} 个「仅图文 + 指定账号」的闹钟会整轮跳过 —— 图文没有自动发布通道，请把账号去掉（只生成）或删掉这个闹钟`)
      }
      saveError.value = warns.join('；')
      saved.value = warns.length === 0
      /* 懒人设定也要跟着「保存全部」一起落盘（2026-12-13，老板报「保存失效」）。
         * 原来只有懒人设定卡片里那个「保存懒人设定」会写 config/schedule-groups.json，
         * 而整页最显眼、唯一常驻的按钮是右上角「保存全部」—— 老板改完组名/时间/任务点它，
         * 组一个字节都没存，退出再进来看到旧值，就是「保存失效」。
         * 现在：懒人设定区展开着（= 用户在看/在改）就一起存；组校验失败不连累闹钟结果，只并进提示。 */
      // 页签化后懒人设定恒显（没有「收起」了），判据收敛成「真改过才存」：
      // 没改就不重存，避免把磁盘上的老组重新提交校验、平白弹一堆 error
      if (groupsDirty.value && window.xnowpost && typeof window.xnowpost.saveScheduleGroups === 'function') {
        try {
          const gr = await window.xnowpost.saveScheduleGroups({ groups: plainGroups() })
          if (gr && gr.ok) {
            groupMsg.value = ''
            groups.value = (gr.groups || []).map(normalizeGroup)
            await loadGroups()
          } else {
            saveError.value = [saveError.value, `懒人设定没保存：${(gr && gr.message) || '未知原因'}`].filter(Boolean).join('；')
            saved.value = false
          }
        } catch (e) {
          saveError.value = [saveError.value, `懒人设定没保存：${(e && e.message) || e}`].filter(Boolean).join('；')
          saved.value = false
        }
      }
      // 保存成功后把内存里的 collect 条目对齐磁盘，避免下次保存重复发号
      const collectJob = raw.find((j) => j.mode === 'collect')
      const idx = jobs.value.findIndex((j) => j.mode === 'collect')
      if (collectJob) {
        if (idx >= 0) jobs.value.splice(idx, 1, { ...collectJob })
        else jobs.value.push({ ...collectJob })
      } else if (idx >= 0) {
        jobs.value.splice(idx, 1)
      }
      setTimeout(() => { saved.value = false; saveError.value = ''; }, mixed.length ? 8000 : 3000)
    }
  } catch (err) {
    saveError.value = err.message || '保存异常'
  } finally {
    saving.value = false
  }
}

</script>

<style scoped>
/* ============================================================
   任务设定页（Schedule.vue）
   规则：颜色一律引用 theme.css 变量（本文件 0 处 hex / rgba）；
        卡片背景/边框/圆角/表头/行高全部交给 .x-card 全局规则。
   ============================================================ */
.page {
  padding-bottom: 8px;
}

/* 顶部（标题栏 + 页签 + 反馈）粘住：改完下面的闹钟/组不用滚回顶部找保存按钮。
   ⚠️ 不要用负 margin / 负 top 去铺满 .content 的 padding（App.vue 里有三档断点），
   贴在 padding box 顶部即可，零副作用。 */
.page-top {
  position: sticky;
  top: 0;
  z-index: 20;
  background: var(--background);
  box-shadow: 0 1px 0 var(--border);
  padding-bottom: 4px;
}
.page-top .x-head { padding-bottom: 12px; }
.page-top .x-tip { margin: 10px 0 0; }
.page-gap { margin-top: 10px; }

/* 顶部指标：4 个等宽带，窄窗口折成两行 */
.stats {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
  margin: 4px 0 14px;
}

/* 页签上的数量徽章（页签本体用全局 .x-tabs / .x-tab） */
.x-tab .tab-n {
  margin-left: 6px;
  font-size: var(--fs-footnote);
  line-height: 1;
  font-variant-numeric: tabular-nums;
  padding: 3px 6px;
  border-radius: var(--r-pill);
  background: var(--surface-3);
  color: var(--text-3);
}
.x-tab.on .tab-n { background: var(--brand-soft); color: var(--brand); }

/* 通用小件 */
.x-spacer { flex: 1; }
.x-hint { font-size: var(--fs-subhead); color: var(--text-3); }

/* 「⋯」三件套：标题栏的批量开关 / 组头的暂停·终止·删组。
   低频且带破坏性，收进浮层，不平铺在一行里。 */
.head-more { position: relative; flex: 0 0 auto; }
.head-acts {
  position: absolute;
  right: 0;
  top: calc(100% + 6px);
  z-index: 60;
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 140px;
  padding: 6px;
  border: 1px solid var(--border-strong);
  border-radius: var(--r-md);
  background: var(--surface);
  box-shadow: var(--shadow-2);
}
.head-acts .x-mini { width: 100%; justify-content: flex-start; }
.headmore.on,
.rowmore.on {
  color: var(--brand);
  border-color: var(--brand-line);
  background: var(--brand-soft);
}

.x-more { flex: 0 0 auto; }
.x-more > summary {
  list-style: none;
  cursor: pointer;
  min-width: 26px;
  padding: 0 6px;
  line-height: 1;
}
.x-more > summary::-webkit-details-marker { display: none; }
.x-more > summary::marker { content: ''; }
.more-menu {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 6px;
}

/* 保存反馈条：成功态（全局只有 info / warn / danger 三档） */
.x-tip.ok {
  color: var(--ok);
  background: var(--ok-soft);
  border-color: var(--ok-line);
}
.x-tip.ok svg { stroke: var(--ok); }

/* ── 采集面板 ── */
.x-card + .x-card { margin-top: 12px; }

.acc-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(132px, 1fr));
  gap: 8px;
  padding: 4px 0 10px;
}
.acc-chip {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 7px 9px;
  border-radius: var(--r-sm);
  background: var(--surface-2);
  border: 1px solid var(--border);
  cursor: pointer;
  font-size: var(--fs-subhead);
  color: var(--text-2);
  transition: border-color var(--dur-1) var(--ease),
              background var(--dur-1) var(--ease),
              color var(--dur-1) var(--ease);
}
.acc-chip:hover { border-color: var(--border-strong); color: var(--text); }
.acc-chip.on {
  border-color: var(--brand-line);
  background: var(--brand-soft);
  color: var(--text);
}
.acc-chip input { display: none; }
.acc-chip .an {
  font-weight: 600;
  font-family: var(--font-mono);
  color: var(--text);
}
.acc-chip .ap { font-size: var(--fs-footnote); color: var(--text-3); }
.acc-chip .x-dot { margin-left: auto; }
/* 平台侧已封禁/要验证的号：选号器里灰掉、禁勾（2026-12-05） */
.acc-chip.dead { opacity: 0.55; cursor: not-allowed; }
.acc-chip.dead .an { text-decoration: line-through; color: var(--danger); }
.dead-tag {
  font-size: var(--fs-footnote);
  line-height: 1;
  padding: 2px 5px;
  border-radius: var(--r-sm);
  background: var(--danger-soft);
  color: var(--danger);
  white-space: nowrap;
}
.acc-empty { grid-column: 1 / -1; padding: 20px 0; }

.crow {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding-top: 6px;
}
/* 采集的状态/失败原因（点了必须有回声，不能只写 console） */
.collect-msg {
  margin-top: 8px;
  padding: 8px 10px;
  border-radius: var(--r-sm);
  font-size: var(--fs-subhead);
  line-height: 1.5;
  border: 1px solid var(--border);
  color: var(--text-2);
  background: var(--surface-2);
}
.collect-msg.err { color: var(--danger); border-color: var(--danger-line); }
.collect-msg.ok { color: var(--ok); border-color: var(--ok-line); }

/* 字段行：标签 + 控件（结构走全局 .x-field / .x-label） */
.collect-field,
.oc-field { grid-template-columns: 132px minmax(0, 1fr); }
.fld-inline {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
}
.occ-row { row-gap: 6px; }
.auto-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--fs-callout);
  color: var(--text-2);
  cursor: pointer;
}
.auto-toggle input { accent-color: var(--brand-fill); }
.oc-row { flex-wrap: wrap; row-gap: 6px; }
/* 采集面板里"按平台的采集"那几项 */
.oc-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--fs-subhead);
  color: var(--text-2);
  padding: 3px 8px;
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  background: var(--surface-2);
  cursor: pointer;
}
.oc-item b { color: var(--text); font-weight: 600; }
.oc-item .oc-n { color: var(--text-3); }
.oc-item input { accent-color: var(--brand-fill); }

.x-btn.sm { padding: 4px 11px; font-size: var(--fs-subhead); }

/* ── 闹钟分组 ── */
.gacc {
  width: 26px;
  height: 26px;
  flex: 0 0 26px;
  border-radius: var(--r-sm);
  background: var(--brand-soft);
  color: var(--brand);
  border: 1px solid var(--brand-line);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: var(--fs-footnote);
  font-weight: 600;
  font-family: var(--font-mono);
}
.gsel { display: flex; align-items: center; flex: 0 0 auto; margin-right: 6px; }
.gsel input {
  width: 14px;
  height: 14px;
  margin: 0;
  cursor: pointer;
  accent-color: var(--brand-fill);
}

.grid {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 12px;
}

/* 一个闹钟 = 一行：开关 / 时间 / 模式 / 账号 / 状态 / ⋯
   「⋯」点开在下面接一条操作面板（平台切换 / 复制 / 删除）。 */
.alarm-wrap { transition: opacity var(--dur-1) var(--ease); }
.alarm-wrap.off { opacity: 0.55; }
.jsel { display: flex; align-items: center; flex: 0 0 auto; margin-right: -4px; }
.jsel input {
  width: 14px;
  height: 14px;
  margin: 0;
  cursor: pointer;
  accent-color: var(--brand-fill);
}
.alarm {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 12px;
  border-radius: var(--r-sm);
  background: var(--surface-2);
  border: 1px solid var(--border);
  transition: border-color var(--dur-1) var(--ease);
}
.alarm:hover { border-color: var(--border-strong); }
/* 展开时行和面板拼成一整块，圆角只留上下两头 */
.alarm-wrap:has(.rowacts) .alarm {
  border-radius: var(--r-sm) var(--r-sm) 0 0;
  border-bottom-color: transparent;
}
.rowacts {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  padding: 8px 12px 8px 40px;
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-top: 0;
  border-radius: 0 0 var(--r-sm) var(--r-sm);
}
.rowmore {
  min-width: 26px;
  flex: 0 0 auto;
  padding: 0 6px;
  line-height: 1;
}
.ra-lbl { font-size: var(--fs-subhead); color: var(--text-3); }
.ra-name { width: 150px; font-size: var(--fs-footnote); }
.ra-sep { width: 1px; height: 16px; background: var(--border); margin: 0 4px; }
.rowacts .platx { font-size: var(--fs-footnote); }
.rowacts .platx em {
  font-style: normal;
  font-size: var(--fs-footnote);
  padding: 0 4px;
  border-radius: var(--r-pill);
  background: var(--surface-3);
  color: var(--text-3);
}
.rowacts .platx.on {
  color: var(--text);
  background: var(--brand-fill);
  border-color: var(--brand-fill);
}
.rowacts .platx.on em { background: transparent; color: var(--text); }

/* 模式分段控件（4 个模式，一个选中态，不是 4 个并列按钮） */
.seg {
  display: flex;
  gap: 2px;
  background: var(--surface-3);
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  padding: 2px;
}
.segbtn {
  flex: 1;
  padding: 4px 6px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--text-2);
  font-size: var(--fs-footnote);
  font-weight: 500;
  font-family: var(--font-ui);
  cursor: pointer;
  white-space: nowrap;
  transition: background var(--dur-1) var(--ease), color var(--dur-1) var(--ease);
}
.segbtn:hover { color: var(--text); background: var(--ctl-bg-hover); }
.segbtn.on { background: var(--brand-fill); color: var(--text); }
.alarm .seg { flex: 0 0 auto; }
.alarm .segbtn { flex: 0 0 auto; height: 22px; padding: 0 7px; }
.alarm .acc-picker { flex: 1 1 150px; min-width: 130px; }

/* 自动发布 / 仅生成：只说明这一行会发生什么，不可点 */
.auto-tag {
  flex: 0 0 auto;
  margin-left: auto;
  font-size: var(--fs-footnote);
  font-weight: 500;
  padding: 3px 8px;
  border-radius: var(--r-pill);
  color: var(--text-3);
  background: var(--surface-3);
  border: 1px solid var(--border);
  white-space: nowrap;
}
.auto-tag.on {
  color: var(--brand);
  background: var(--brand-soft);
  border-color: transparent;
}

/* 账号选择器 */
.acc-picker { position: relative; flex: 1; min-width: 0; }
.acc-picker .x-input { height: var(--ctl-h); font-size: var(--fs-subhead); }
/* 下拉挂到 body 上：fixed 定位 + 高 z-index，卡片 overflow 裁不到它。
   颜色/圆角/阴影由 theme.css 的 .acc-drop 统一提供。 */
.acc-drop { position: fixed; z-index: 900; overflow-y: auto; padding: 4px; }
.acc-opt {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border-radius: var(--r-sm);
  font-size: var(--fs-subhead);
  color: var(--text-2);
  cursor: pointer;
}
.acc-opt:hover,
.acc-opt.hi { background: var(--surface-3); color: var(--text); }
.acc-opt .an {
  font-family: var(--font-mono);
  font-weight: 600;
  color: var(--text);
}
.acc-opt .env {
  margin-left: auto;
  font-size: var(--fs-footnote);
  color: var(--ok);
  font-family: var(--font-mono);
}
.acc-opt .env.bad { color: var(--warn); }
.acc-opt.empty { color: var(--text-3); cursor: default; }
.acc-opt .plat { margin-left: 6px; }

/* 平台徽章：中性胶囊，靠文字区分平台（不做彩虹配色） */
.plat {
  font-size: var(--fs-footnote);
  padding: 1px 7px;
  border-radius: var(--r-pill);
  border: 1px solid var(--border);
  color: var(--text-2);
  background: var(--surface-3);
  white-space: nowrap;
  flex: none;
}

/* ── 养号：多选账号按钮 + 勾选浮层 ── */
.warm-picker { flex: 1 1 150px; min-width: 110px; }
.warm-acc {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  cursor: pointer;
  text-align: left;
  font-size: var(--fs-subhead);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.warm-acc.empty { color: var(--text-3); }
/* 混平台：红/黄边提示，但不拦保存（调度器那边会跳过这个闹钟） */
.warm-acc.mixed { border-color: var(--warn-line); color: var(--warn); }
.warm-caret { opacity: 0.55; font-size: 10px; flex: none; }
.warm-drop { overflow-y: auto; padding: 4px; }
.warm-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 4px 8px 6px;
  border-bottom: 1px solid var(--border);
  margin-bottom: 4px;
}
.warm-link {
  background: none;
  border: none;
  color: var(--brand);
  font-size: var(--fs-footnote);
  font-weight: 500;
  cursor: pointer;
  padding: 0;
}
.warm-tip { margin-left: auto; font-size: var(--fs-footnote); color: var(--text-3); }
.warm-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 8px;
  border-radius: var(--r-sm);
  cursor: pointer;
  font-size: var(--fs-subhead);
}
.warm-item:hover { background: var(--surface-3); }
.warm-item.on { background: var(--brand-soft); }
.warm-item.empty { color: var(--text-3); cursor: default; }
.warm-item.dead { opacity: 0.55; cursor: not-allowed; }
.warm-item.dead .an { text-decoration: line-through; color: var(--danger); }
.warm-box {
  width: 15px;
  height: 15px;
  flex: none;
  display: grid;
  place-items: center;
  border: 1px solid var(--border-strong);
  border-radius: 4px;
  font-size: 10px;
  line-height: 1;
  color: var(--text);
}
.warm-item.on .warm-box {
  background: var(--brand-fill);
  border-color: transparent;
}
.warm-item .an { font-weight: 500; }
.warm-item .env { margin-left: auto; font-size: var(--fs-footnote); color: var(--text-3); }
.warm-item .env.bad { color: var(--warn); }
.warm-item .plat { margin-left: 6px; }
.mix-flag {
  flex: none;
  font-size: var(--fs-footnote);
  padding: 1px 7px;
  border-radius: var(--r-pill);
  color: var(--warn);
  border: 1px solid var(--warn-line);
  background: var(--warn-soft);
  white-space: nowrap;
  cursor: help;
}
.warm-mix {
  margin-top: 6px;
  padding: 6px 9px;
  border-radius: var(--r-sm);
  font-size: var(--fs-footnote);
  line-height: 1.6;
  color: var(--warn);
  border: 1px solid var(--warn-line);
  background: var(--warn-soft);
}
.warm-dur {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: none;
  font-size: var(--fs-footnote);
  color: var(--text-3);
}
.warm-tilde { opacity: 0.6; white-space: nowrap; }

/* 每号时长输入：两个各 58px，别把一行挤爆 */
.warm-min {
  width: 58px;
  min-width: 0;
  flex: none;
  font-size: var(--fs-footnote);
  padding: 0 4px 0 6px;
  height: var(--ctl-h-sm);
}

/* 添加闹钟 */
.add-alarm {
  width: 100%;
  margin-top: 12px;
  height: var(--ctl-h-lg);
  padding: 0 11px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  border: 1px dashed var(--border-strong);
  border-radius: var(--r-md);
  background: transparent;
  color: var(--text-3);
  font-size: var(--fs-callout);
  font-weight: 500;
  font-family: var(--font-ui);
  cursor: pointer;
  transition: color var(--dur-1) var(--ease),
              border-color var(--dur-1) var(--ease),
              background var(--dur-1) var(--ease);
}
.add-alarm svg {
  width: 14px;
  height: 14px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
}
.add-alarm:hover {
  color: var(--brand);
  border-color: var(--brand-line);
  background: var(--brand-soft);
}

/* 说明块：一行 + 一个「详细说明」按钮；展开时正文换到下一行整行显示 */
.help-tip {
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-top: 14px;
}
.help-tip .help-line {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.help-tip .help-toggle { flex: none; }
.help-tip .help-body {
  flex: 1 0 100%;
  margin-top: 6px;
  line-height: 1.55;
  white-space: normal;
}

/* ===== 懒人设定 ===== */
/* 正在跑的那一轮：常驻在卡头下面，长任务跑起来后随时能停 */
.lazy-runbar {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 16px 12px;
  padding: 8px 12px;
  border-radius: var(--r-sm);
  background: var(--warn-soft);
  border: 1px solid var(--warn-line);
  font-size: var(--fs-callout);
}
.lazy-dot {
  width: 8px;
  height: 8px;
  flex: none;
  border-radius: 50%;
  background: var(--warn);
  animation: lazy-pulse 1.4s ease-in-out infinite;
}
@keyframes lazy-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.3; }
}
.lazy-runtxt { color: var(--text); min-width: 0; }
/* 已请求停止：底色转中性，一眼能看出「在等当前号收尾」而不是还在正常跑 */
.lazy-runbar.stopping {
  background: var(--surface-2);
  border-color: var(--border-strong);
}
.lazy-runbar.stopping .lazy-dot {
  background: var(--text-3);
  animation-duration: 2.6s;
}
.lazy-runbar.stopping .lazy-runtxt { color: var(--text-2); }

.lazy-msgs { font-size: var(--fs-callout); line-height: 1.6; }

.lazy-group {
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  padding: 10px 12px;
  margin-bottom: 8px;
  background: var(--surface-2);
}
.lazy-group.paused { opacity: 0.72; }
.lazy-group.paused .lazy-name { text-decoration: line-through; }

.lazy-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 4px;
}
.lazy-head .lazy-name {
  width: 200px;
  min-width: 0;
  flex: 0 0 200px;
  font-size: var(--fs-subhead);
}
.lazy-on {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: var(--fs-subhead);
  color: var(--text-2);
  white-space: nowrap;
}
.lazy-on input { accent-color: var(--brand-fill); }

/* 跑法 / 开始时间：标签 · 控件，走全局 .x-field 结构 */
.lazy-form {
  display: flex;
  flex-wrap: wrap;
  gap: 0 20px;
}
.lazy-form .x-field {
  grid-template-columns: 72px minmax(0, 1fr);
  gap: 8px;
  padding: 6px 0;
}
.lazy-form .x-field + .x-field { border-top: 0; }
.lazy-form .lazy-sel,
.lazy-form .lazy-time { width: 100%; min-width: 0; }

.lazy-tasks {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-bottom: 6px;
  padding-top: 6px;
  border-top: 1px solid var(--border);
}
.lazy-task {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  padding: 6px;
  border-radius: var(--r-sm);
  border: 1px solid var(--border);
}
/* .x-input 全局是 width:100%，这里必须压回定宽，否则一个下拉就占一整行
   （老板 2026-12-13：「行间距太高」—— 真因是控件撑满后逐个换行）。
   选择器要写到 (0,2,0) 才压得过 theme.css 的 .x-input。 */
.lazy-task .lazy-sel {
  width: 160px;
  min-width: 0;
  flex: 0 1 160px;
}
.lazy-task .lazy-warm {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  white-space: nowrap;
  color: var(--text-3);
}
.lazy-task .lazy-empty {
  font-size: var(--fs-footnote);
  color: var(--text-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.lazy-k { font-size: var(--fs-subhead); color: var(--text-3); white-space: nowrap; }
.lazy-accs {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  /* 按内容宽度走：账号少就和左边控件同一排，多了才在行内折行 */
  flex: 0 1 auto;
  min-width: 0;
  max-height: 76px;
  overflow-y: auto;
}
/* × 贴着这一行的右端，不再单独占一行 */
.lazy-task .lazy-del { margin-left: auto; flex: none; }
.lazy-chip {
  font-size: var(--fs-footnote);
  padding: 3px 8px;
  border-radius: var(--r-sm);
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text-2);
  cursor: pointer;
  transition: color var(--dur-1) var(--ease),
              background var(--dur-1) var(--ease),
              border-color var(--dur-1) var(--ease);
}
.lazy-chip:hover { color: var(--text); border-color: var(--border-strong); }
.lazy-chip.on {
  background: var(--brand-fill);
  border-color: var(--brand-fill);
  color: var(--text);
}
/* 「全选 N / 全不选」：动作按钮，不是账号状态，所以不跟 .on 走高亮 */
.lazy-chip.lazy-all {
  font-weight: 500;
  color: var(--brand);
  border-color: var(--brand-line);
  background: var(--brand-soft);
}
.lazy-empty { font-size: var(--fs-footnote); color: var(--text-3); }
.lazy-actions { display: flex; gap: 8px; margin-top: 12px; }

/* ── 窄窗口（窗口可缩到 900×600） ── */
@media (max-width: 1000px) {
  .stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .collect-field,
  .oc-field { grid-template-columns: 104px minmax(0, 1fr); }
  .lazy-form .x-field { grid-template-columns: 64px minmax(0, 1fr); }
}
@media (max-width: 820px) {
  .collect-field,
  .oc-field,
  .lazy-form .x-field { grid-template-columns: minmax(0, 1fr); gap: 6px; }
  .lazy-head .lazy-name { flex: 1 1 140px; width: auto; }
}
</style>
