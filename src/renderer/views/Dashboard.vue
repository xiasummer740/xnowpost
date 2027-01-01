<template>
  <div class="dashboard-page">
    <!-- ===== 顶栏 ===== -->
    <div class="x-head">
      <h1>控制台</h1>
      <span class="x-sub">
        {{ store.status.running ? '引擎运行中' : store.status.schedulerActive ? '调度器执行中' : '引擎空闲' }} · {{ store.status.configured ? '已配置' : '未配置' }}
      </span>
      <span class="x-spacer"></span>
      <!--
        后台模式即时开关（2026-11-15 祥哥：「放到首页这里来……我打开后就自动移到屏幕外，即时反应」）
        · 开：立刻把所有**正在运行**的浏览器窗口移到屏幕外（不挡你，点击照常）
        · 关：立刻把它们恢复回屏幕正常位置
        同时写进 config/user.json，之后新开的窗口也用这个设定。
      -->
      <label
        class="bgmode"
        :title="bgMode ? '跑任务时浏览器窗口在屏幕外，不影响你用电脑' : '跑任务时浏览器窗口正常显示在屏幕上'"
        @click.prevent="toggleBgMode()"
      >
        <span class="bgmode-label" :class="{ lit: bgMode }">后台模式</span>
        <div
          class="x-switch bgmode-switch"
          :class="{ on: bgMode }"
          role="switch"
          :aria-checked="bgMode"
        ><i><svg class="bgmode-arrow" viewBox="0 0 10 10" aria-hidden="true"><path :d="bgMode ? 'M8.2 5H1.8M4.4 2.4 1.6 5l2.8 2.6' : 'M1.8 5h6.4M5.6 2.4 8.4 5l-2.8 2.6'"/></svg></i></div>
        <span class="bgmode-hint" :class="{ lit: !bgMode }">{{ bgBusy ? '切换中…' : (bgMode ? '窗口在屏幕外' : '窗口正常显示') }}</span>
      </label>
    </div>

    <!-- ===== 环境体检（2026-12-01）=====
         缺内核 / 缺 ffmpeg 时在首页就说清楚，别等用户点「一键添加」才看到一句红字。
         全部通过时这块不显示，不占地方。 -->
    <div v-if="healthBad.length" class="x-tip warn health-card">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
        <circle cx="12" cy="12" r="9" />
        <path d="M12 7.5v5.5M12 16.5h.01" />
      </svg>
      <div class="hc-body">
        <div class="hc-head">
          <b>开跑之前，这 {{ healthBad.length }} 样还没准备好</b>
          <span class="x-spacer"></span>
          <button class="x-mini" :disabled="!!healthBusy" @click="runHealth">
            {{ healthBusy === 'check' ? '检查中…' : '重新体检' }}
          </button>
        </div>
        <ul class="hc-list">
          <li v-for="it in healthBad" :key="it.id">
            <span class="hc-label">{{ it.label }}</span>
            <span class="hc-detail">{{ it.detail }}</span>
            <span v-if="it.hint" class="hc-hint">→ {{ it.hint }}</span>
          </li>
        </ul>
        <div class="hc-actions">
          <button class="x-mini hi" :disabled="!!healthBusy" @click="startKernelNow">
            {{ healthBusy === 'start' ? '正在启动…（最多 90 秒）' : '点这里启动' }}
          </button>
          <span v-if="healthError" class="hc-err">{{ healthError }}</span>
        </div>
      </div>
    </div>

    <!-- ===== 环境健康：出口探不通（2026-12-06）=====
         出口断了 = 这个号的流量出不去、或者出到了别的国家，采集/发布当场失败。
         数据来自环境页的自动探活快照（localStorage: xnowpost.ip-probe），首页不重探 ——
         17 条出口 × 单条 90 秒，进一次首页全打一遍纯属白烧 IP 特征。
         全部通时这块不显示。 -->
    <div v-if="ipBad.length" class="x-tip danger health-card">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
        <circle cx="12" cy="12" r="9" />
        <path d="M12 7.5v5.5M12 16.5h.01" />
      </svg>
      <div class="hc-body">
        <div class="hc-head">
          <b>{{ ipBad.length }} 个环境的出口现在不通</b>
          <span class="x-spacer"></span>
          <span v-if="ipProbeWhen" class="iph-when">{{ ipProbeWhen }} 探的</span>
          <router-link to="/envs" class="x-mini">去环境页</router-link>
        </div>
        <ul class="hc-list">
          <li v-for="it in ipBad" :key="it.env">
            <span class="hc-label">{{ it.env }}</span>
            <span class="hc-detail">{{ it.text }}</span>
            <span class="hc-hint">→ 最后成功 {{ it.lastOkText }}</span>
          </li>
        </ul>
      </div>
    </div>

    <!-- ===== 运行进度（2026-12-01 加：老板要「大概还要多久」）=====
         定时/批量任务跑起来时，首页顶部就能看到跑到第几个号、还要多久。
         引擎自己跑单次生成的进度不在这（那个在下面的进度块里）。
         数据由主进程从调度日志算出，见 main.js 的 schedule:progress → batch。 -->
    <div v-if="runProgress && runProgress.active && runProgress.batch" class="run-card">
      <div class="rc-line">
        <span class="spin"></span>
        <b class="rc-title">{{ runProgress.current && runProgress.current.label ? runProgress.current.label : '批量任务进行中' }}</b>
        <template v-if="warmupBatch">
          <span class="rc-sep">·</span>
          <span class="rc-who">正在养 {{ warmupBatch.account }}（{{ warmupBatch.index }}/{{ warmupBatch.total }} 号）</span>
        </template>
        <span class="rc-sep">·</span>
        <span class="rc-pct">{{ runProgress.batch.percent }}%</span>
        <span class="rc-sep">·</span>
        <span class="rc-dim">已跑 {{ fmtDur(runProgress.batch.elapsedSec) }}</span>
        <span class="rc-grow"></span>
        <span class="rc-eta">{{ runProgress.batch.etaText }}</span>
      </div>
      <div class="rc-bar">
        <div class="rc-fill" :style="{ width: runProgress.batch.percent + '%' }"></div>
      </div>
    </div>

    <!-- 冷启动那 30 秒：说清在启动，不报错、不给按钮，让用户知道在等什么 -->
    <div v-if="warming && !store.status.configured" class="x-tip status-strip warm-strip">
      <span class="spin"></span>
      <span class="status-text">后台服务正在启动，首次约 30 秒…</span>
    </div>

    <!-- ===== 状态条（soft 底 + 状态点，不用实底大色块） =====
         未配置时不显示：还没开始用，不报「还需要配置 API Key」这种红条；
         Key 到左侧「配置 → AI 服务」里填，首页不再放引导卡。 -->
    <div v-if="store.status.configured" class="x-tip status-strip" :class="{ warn: !!planStreakWorst }">
      <span class="x-dot" :class="statusTone"></span>
      <span class="status-text">{{ statusText }}</span>
      <span class="status-badges">
        <span v-if="store.status.running" class="x-tag brand">引擎运行中</span>
        <span v-else-if="store.status.schedulerActive" class="x-tag warn">调度器执行中</span>
        <span v-else class="x-tag ok">空闲</span>
        <!-- 连续失败：任务表每一行都会打标，页首这里是"有这件事"的总结；原因放 title -->
        <!-- 2026-11-29：带上任务号/计划时间，并标出「已停用」—— 否则同名任务（#27 07:00 成功、
             #34 18:00 连挂四轮）看着像同一条在自相矛盾 -->
        <span v-if="planStreakWorst" class="x-tag danger"
              :title="(planStreakWorst.streak.reason ? `最后一次失败：${planStreakWorst.streak.reason}` : '') + (planStreakWorst.streak.enabled === false ? '｜该任务已停用，不会再自动跑' : '')">
          连续失败 {{ planStreakWorst.streak.count }} 轮{{
            planStreakWorst.streak.planTime ? ' · #' + planStreakWorst.id + ' ' + planStreakWorst.streak.planTime : ''
          }}{{ planStreakWorst.streak.enabled === false ? ' · 已停用' : '' }}
        </span>
        <span v-if="store.status.schedulerLastRun" class="x-tag mute">{{ store.status.schedulerLastRun }}</span>
      </span>
    </div>

    <!-- ===== 顶部指标：最多 4 个（数字大、标签小、间距一致） =====
         未配置时全是 0，四个 0 摆在那儿只占地方、还让人以为程序坏了 → 配完才显示。 -->
    <div v-if="store.status.configured" class="stats-row">
      <div class="x-stat accent">
        <span class="x-stat-val">{{ planUpcomingRows.length }}</span>
        <span class="x-stat-label">待执行任务</span>
      </div>
      <div class="x-stat ok">
        <span class="x-stat-val">{{ plan.done.length }}</span>
        <span class="x-stat-label">今天已跑完</span>
      </div>
      <div class="x-stat" :class="{ warn: runsHasProblem }">
        <span class="x-stat-val">{{ runs.length }}</span>
        <span class="x-stat-label">最近 7 天轮次</span>
      </div>
      <div class="x-stat">
        <span class="x-stat-val">{{ pendingItems.length }}</span>
        <span class="x-stat-label">待发布内容</span>
      </div>
    </div>

    <!-- ===== 内容生成（主路径：我的要求 + 立即生成；其余收进「高级选项」） =====
         本次生成的临时参数，不动持久设置；整张卡片就是截图拖拽区 -->
    <div
      class="x-card gen-card"
      :class="{ dragging }"
      @dragover.prevent="dragging = true"
      @dragleave.prevent="dragging = false"
      @drop.prevent="onDrop"
    >
      <div class="x-card-head">
        <span class="x-ic">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M4 20h4l10-10a2.8 2.8 0 0 0-4-4L4 16z" />
            <path d="m14 6 4 4" />
          </svg>
        </span>
        <h2>内容生成</h2>
        <span class="x-hint">只影响这一次生成</span>
        <div class="x-spacer"></div>
        <span v-if="gen.images.length" class="x-tag brand pill">截图 {{ gen.images.length }} 张</span>
      </div>
      <div class="x-card-body">
        <!-- 主题 / 批量（仅空闲时可填）
             主题只在这里填一次，「立即生成」会带上它。
             2026-12-13（VM 实测）：原来这里还要求 store.status.configured，
             于是新用户没配 Key 时整块「我的要求」连同 req.error 一起不渲染 ——
             点「立即生成」屏幕上一点反应都没有，用户只会以为软件坏了。
             要求本身是本地草稿，配 Key 之前就该能写。 -->
        <template v-if="!store.status.running && !store.status.schedulerActive">
          <!-- 我的要求（2026-12-01 老板口径）
               要求本身必须用户看得见、能改；改坏了能一键恢复；清空不许空跑。
               上面一句话 = 用户自己写的；「完整要求」= AI 按那句话 + 出厂要求翻出来的，
               真正进模型的是下面那份（收在高级选项里），所以两台电脑粘同一份 → 出一样的片子。 -->
          <div class="x-field gen-row req-field">
            <span class="x-label">
              <b>我的要求</b>
            </span>
            <div class="stack">
              <textarea
                v-model="req.brief"
                class="x-textarea"
                rows="3"
                placeholder="用一句话说你想做什么样的视频，比如：介绍我家小店的新品"
                :disabled="req.translating"
              ></textarea>
              <span class="res-line">{{ req.text ? req.text.length + ' 字' : '未填写' }}</span>
              <span v-if="req.error" class="req-error">{{ req.error }}</span>
            </div>
          </div>
        </template>

        <!-- 进度（引擎运行时显示） -->
        <div v-if="store.status.running" class="progress-box">
          <div class="progress-top">
            <span class="spin"></span>
            <span class="progress-title">{{ batchTotal > 0 ? `批量生成 ${batchDone}/${batchTotal}` : '正在生成…' }}</span>
            <button class="x-btn danger" @click="handleCancel" :disabled="cancelling">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <path d="M6 6l12 12M18 6 6 18" />
              </svg>
              <span>{{ cancelling ? '取消中…' : '取消' }}</span>
            </button>
          </div>
          <div class="progress-step-label">{{ currentStep.label }}</div>
          <div class="progress-bar">
            <div class="progress-fill" :style="{ width: currentStep.percent + '%' }"></div>
          </div>
          <div class="progress-log">
            <div v-for="(log, i) in recentLogs" :key="i" class="progress-line" :class="log.type">
              <span class="progress-line-time">{{ log.time.slice(-8) }}</span>
              <span class="progress-line-msg">{{ log.message }}</span>
            </div>
          </div>
        </div>

        <!-- 高级选项：默认收起。主题 / 业务方向 / 批量 / 完整要求 / 配音 / 画面 全在这里 -->
        <details class="adv">
          <summary>
            <span class="adv-title">高级选项</span>
            <span class="adv-hint">主题 · 业务方向 · 批量 · 配音 · 画面</span>
          </summary>
          <div class="adv-body">
            <template v-if="store.status.configured && !store.status.running && !store.status.schedulerActive">
              <div class="x-field gen-row">
                <span class="x-label"><b>完整要求</b></span>
                <div class="stack">
                  <div class="req-actions">
                    <button class="x-mini" @click="translateReq" :disabled="req.translating || !req.brief.trim()">
                      {{ req.translating ? '翻译中…' : 'AI 翻译成完整要求' }}
                    </button>
                    <button class="x-mini" @click="req.expanded = !req.expanded">
                      {{ req.expanded ? '收起完整要求' : '查看完整要求' }}
                    </button>
                    <button class="x-mini" @click="resetReq" :disabled="req.isDefault && !!req.text.trim()">恢复默认</button>
                  </div>
                  <textarea
                    v-if="req.expanded"
                    v-model="req.text"
                    class="x-textarea req-full"
                    rows="14"
                    @blur="saveReq"
                  ></textarea>
                  <span v-if="req.expanded" class="res-line">这份就是真正发给 AI 的要求，可以直接改；改完点一下别处就保存了</span>
                </div>
              </div>

              <div class="x-field gen-row">
                <span class="x-label"><b>主题</b></span>
                <input
                  v-model="quickTopic"
                  placeholder="输入主题（留空让 AI 自由发挥）…"
                  class="x-input"
                  @keyup.enter="runAuto"
                  :disabled="batchMode"
                />
                <div class="x-actions">
                  <button class="x-mini" :class="{ hi: batchMode }" @click="batchMode = !batchMode">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                      <path d="M9 6h11M9 12h11M9 18h11" />
                      <circle cx="5" cy="6" r="1" />
                      <circle cx="5" cy="12" r="1" />
                      <circle cx="5" cy="18" r="1" />
                    </svg>
                    <span>批量</span>
                  </button>
                </div>
              </div>

              <!-- 业务方向（2026-11-04 用户口径：海外业务和国内业务分开发，不混在一条视频里）。
                   分组就是市场：选组内任何一条 → 这条视频只讲这个市场，另一个市场的业务/
                   术语/付款方式一律不出现在成片里（模板里有硬约束，出稿后还有串台检测）。
                   留空 = 按权重抽签，抽到哪条就锁哪个市场。 -->
              <div class="x-field gen-row">
                <span class="x-label"><b>业务方向</b></span>
                <select v-model="gen.strategy" class="x-select">
                  <option value="">自动（按权重轮换，每条只做一个市场）</option>
                  <optgroup v-for="g in strategyGroups" :key="g.key" :label="g.label">
                    <option v-for="s in g.list" :key="s.key" :value="s.key">{{ s.label }}</option>
                  </optgroup>
                </select>
                <div class="x-actions"></div>
              </div>

              <!-- 批量主题 -->
              <div v-if="batchMode && !store.status.running" class="x-field gen-row">
                <span class="x-label">
                  <b>批量主题</b>
                  <span class="x-tag mute">{{ topicCount }} 条</span>
                </span>
                <div class="stack">
                  <textarea v-model="batchTopics" class="x-textarea" rows="4" placeholder="AI 视频创作技巧&#10;今日科技新闻&#10;产品使用教程"></textarea>
                  <span class="res-line">每行一个主题，按顺序依次生成</span>
                </div>
                <div class="x-actions act-col">
                  <button class="x-mini hi" @click="runBatch" :disabled="!batchTopics.trim()">
                    批量生成 ({{ topicCount }})
                  </button>
                  <button class="x-mini" @click="batchMode = false">取消</button>
                </div>
              </div>
            </template>

            <!-- 配音语言 -->
            <div class="x-field">
              <span class="x-label"><b>配音</b></span>
              <div class="stack">
                <div class="seg">
                  <button class="seg-btn" :class="{ active: gen.voiceLang === 'zh' }" @click="gen.voiceLang = 'zh'">中文</button>
                  <button class="seg-btn" :class="{ active: gen.voiceLang === 'en' }" @click="gen.voiceLang = 'en'">English</button>
                  <button class="seg-btn" :class="{ active: gen.voiceLang === 'auto' }" @click="gen.voiceLang = 'auto'">跟随设置</button>
                </div>
              </div>
            </div>

            <!-- 画面（上传截图） -->
            <div class="x-field gen-row">
              <span class="x-label"><b>画面</b></span>
              <div class="stack">
                <span v-if="gen.images.length" class="res-line ok">
                  已选 {{ gen.images.length }} 张
                  <a class="link" @click="gen.images = []">清除</a>
                </span>
                <span v-else class="res-line">不上传 → 自动用免费实拍素材</span>
              </div>
              <div class="x-actions">
                <button class="x-mini" @click="pickShots" :disabled="store.status.running">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                    <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
                    <circle cx="9" cy="10" r="1.6" />
                    <path d="m4.5 17 4.6-4.4 3.2 3 2.6-2.4 4.1 4" />
                  </svg>
                  <span>{{ gen.images.length ? '继续添加' : '上传截图' }}</span>
                </button>
              </div>
            </div>

            <div class="x-tip drop-tip">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <circle cx="12" cy="12" r="9" />
                <path d="M12 11v5.5M12 7.6h.01" />
              </svg>
              <span>可以直接把图片<b>拖进来</b>，或按 <b>Ctrl+V</b> 粘贴剪贴板里的截图{{ dragging ? ' —— 松手即可加入' : '' }}</span>
            </div>
          </div>
        </details>

        <!-- 主操作：整页唯一的 .x-btn.primary -->
        <!-- 2026-10-29 用户口径：「视频+图文和仅图文可以不需要」——
             原来这里有三个按钮，去掉图文之后前两个其实是同一个动作，合并成一个「立即生成」 -->
        <!-- 2026-12-13（VM 实测）：原来没配 Key 时这个按钮直接 disabled，
             点不动、也没有任何说明 —— 新用户第一下就卡在这。现在保持可点，
             点下去由 generate() 上红字说清缺什么。 -->
        <div class="gen-actions">
          <button class="x-btn primary" @click="runAuto" :disabled="store.status.running">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <path d="M13.5 3 5.5 13.5H11l-.7 7.5L18.5 10H13z" />
            </svg>
            <span>立即生成（1 条视频）</span>
          </button>
        </div>
      </div>
    </div>

    <!-- 内容预览 -->
    <div v-if="previewData" class="x-card preview-card">
      <div class="x-card-head">
        <span class="x-ic">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M6 3.5h7l5 5v12H6z" />
            <path d="M13 3.5v5h5" />
          </svg>
        </span>
        <h2>最新生成内容</h2>
        <div class="x-spacer"></div>
        <button class="x-mini" @click="previewData = null" aria-label="关闭">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
            <path d="M6 6l12 12M18 6 6 18" />
          </svg>
        </button>
      </div>
      <div class="x-card-body">
        <div v-if="previewData.text" class="preview-text">{{ previewData.text.slice(0, 300) }}{{ previewData.text.length > 300 ? '...' : '' }}</div>
        <div v-if="previewData.images?.length" class="preview-imgs">
          <img v-for="(img, ii) in previewData.images.slice(0, 3)" :key="ii" :src="img.data" class="preview-img" />
        </div>
      </div>
    </div>

    <!-- ===== 任务表（2026-10-23 用户：「首页能不能加个任务表，这样看得比较清楚」） =====
         时间靠左、状态靠右；表头背景与行高交给全局 .x-card 规则 -->
    <div v-if="plan.upcoming.length || plan.done.length" class="x-card plan-card">
      <div class="x-card-head">
        <span class="x-ic">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="12" cy="12" r="9" />
            <path d="M12 7v5l3.5 2" />
          </svg>
        </span>
        <h2>任务表</h2>
        <span class="x-hint">{{ planSummary }}</span>
        <div class="x-spacer"></div>
        <button v-if="planUpcomingRows.length > 5" class="x-mini" @click="showAllPlan = !showAllPlan">
          {{ showAllPlan ? '只看接下来 5 条' : '接下来全部 ' + planUpcomingRows.length + ' 条' }}
        </button>
        <button v-if="plan.done.length" class="x-mini" @click="showDonePlan = !showDonePlan">
          {{ showDonePlan ? '收起今天已跑完' : '今天已跑完 ' + plan.done.length + ' 条' }}
        </button>
        <router-link to="/schedule" class="x-mini">去调整</router-link>
      </div>

      <div v-if="planUpcomingShown.length || (showDonePlan && plan.done.length)" class="runs-scroll">
      <table class="plan">
        <thead>
          <tr>
            <th class="c-time">时间</th>
            <th class="c-task">任务</th>
            <th class="c-acc">账号</th>
            <th class="c-state">状态</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="r in planUpcomingShown" :key="'u' + r.id + '-' + r.time" :class="['st-' + r.status, { next: r === planUpcomingShown[0] && r.day === '今天' }]">
            <td class="c-time">
              <span v-if="r.day === '明天'" class="day">明天</span><b>{{ r.time }}</b>
            </td>
            <td class="c-task">
              {{ r.label }}<span v-if="r.durationText" class="dim"> · {{ r.durationText }}</span><span
                v-if="r.groupTotal > 1"
                class="dim"
                :title="'同一个任务里的 ' + r.groupTotal + ' 批（按平台分开跑，账号和进度各自独立）；这一行是其中的 ' + r.groupBatch + ' 批'"
              > · {{ r.groupBatch }}/{{ r.groupTotal }} 批</span>
              <span
                v-if="r.streak && r.streak.count >= 2"
                class="x-tag danger streak-tag"
                :title="(r.streak.reason || '最近几轮都没成') + (r.streak.at ? '（最后一次 ' + r.streak.at + '）' : '') + (r.streak.enabled === false ? '｜该任务已停用，不会再自动跑' : '')"
              >连续失败 {{ r.streak.count }} 轮{{ r.streak.enabled === false ? ' · 已停用' : '' }}</span>
            </td>
            <td class="c-acc" :title="(r.shownAccounts && r.shownAccounts.length ? r.shownAccounts : r.accounts).join(',')">{{ r.accountsText }}</td>
            <td class="c-state"><span class="x-tag" :class="planTagClass(r)">{{ planTagText(r) }}</span></td>
          </tr>

          <template v-if="showDonePlan">
            <tr class="sep">
              <td colspan="4">今天已经跑完的 {{ plan.done.length }} 条</td>
            </tr>
            <tr v-for="r in plan.done" :key="'d' + r.id + '-' + r.time" :class="['st-' + r.status, 'done-row']">
              <td class="c-time"><b>{{ r.time }}</b></td>
              <td class="c-task">
                {{ r.label }}<span v-if="r.durationText" class="dim"> · {{ r.durationText }}</span><span
                v-if="r.groupTotal > 1"
                class="dim"
                :title="'同一个任务里的 ' + r.groupTotal + ' 批（按平台分开跑，账号和进度各自独立）；这一行是其中的 ' + r.groupBatch + ' 批'"
              > · {{ r.groupBatch }}/{{ r.groupTotal }} 批</span>
              <span
                v-if="r.streak && r.streak.count >= 2"
                class="x-tag danger streak-tag"
                :title="(r.streak.reason || '最近几轮都没成') + (r.streak.at ? '（最后一次 ' + r.streak.at + '）' : '') + (r.streak.enabled === false ? '｜该任务已停用，不会再自动跑' : '')"
              >连续失败 {{ r.streak.count }} 轮{{ r.streak.enabled === false ? ' · 已停用' : '' }}</span>
              </td>
              <td class="c-acc" :title="(r.shownAccounts && r.shownAccounts.length ? r.shownAccounts : r.accounts).join(',')">{{ r.accountsText }}</td>
              <td class="c-state">
                <span class="x-tag" :class="planTagClass(r)">{{ planTagText(r) }}</span>
                <span v-if="r.finishedAt" class="fin">{{ r.finishedAt }} 结束</span>
              </td>
            </tr>
          </template>
        </tbody>
      </table>
      </div>
      <div v-else class="x-empty">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7v5l3.5 2" />
        </svg>
        <span class="x-empty-title">今天没有待执行的任务</span>
        <span class="x-empty-hint">到「任务设定」页加一条闹钟就会出现在这里</span>
      </div>
      <div v-if="planHiddenUp > 0" class="plan-more">
        接下来还有 {{ planHiddenUp }} 条没显示（点右上「接下来全部」）
      </div>
      <div v-else-if="!plan.done.length" class="plan-more">今天还没有跑完的轮次（一批整批跑完才记一条，长跑的组任务期间不会出现在这里）。</div>
    </div>

    <!-- ===== 已完成任务（2026-11-01 用户要求：这块原来是「待发布内容」，换成跑完的轮次 + 逐号成败） ===== -->
    <div class="x-card runs-card">
      <div class="x-card-head">
        <span class="x-ic">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M9 4.5h6M9.5 3h5a1 1 0 0 1 1 1v1h-7V4a1 1 0 0 1 1-1z" />
            <path d="M7 5.5H5.5A1.5 1.5 0 0 0 4 7v12.5A1.5 1.5 0 0 0 5.5 21h13a1.5 1.5 0 0 0 1.5-1.5V7a1.5 1.5 0 0 0-1.5-1.5H17" />
            <path d="m8.5 13 2.2 2.2 4.3-4.4" />
          </svg>
        </span>
        <h2>已完成任务</h2>
        <span class="x-hint">{{ runsSummary }}</span>
        <div class="x-spacer"></div>
        <button v-if="runsFailedOnly" class="x-mini" @click="runsFailedOnly = false">看全部</button>
        <button v-else-if="runsHasProblem" class="x-mini" @click="runsFailedOnly = true">
          只看有问题的 {{ runsProblemCount }} 轮
        </button>
        <button class="x-mini" @click="loadRuns" title="重新读取轮次记录">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M20.5 12a8.5 8.5 0 1 1-2.6-6.1" />
            <path d="M20.5 4.5V10h-5.4" />
          </svg>
          <span>刷新</span>
        </button>
        <router-link to="/logs" class="x-mini">完整日志</router-link>
      </div>

      <div v-if="runsShown.length" class="runs-scroll">
      <table class="runs">
        <thead>
          <tr>
            <th class="c-time">时间</th>
            <th class="c-task">任务</th>
            <th class="c-acc">账号</th>
            <th class="c-state">结果</th>
            <th class="c-accs">逐号</th>
          </tr>
        </thead>
        <tbody>
          <template v-for="g in runGroups" :key="g.date">
            <tr class="sep">
              <td colspan="5">
                {{ g.title }} · {{ g.total }} 轮<span
                  v-if="g.rows.length < g.total"
                  class="dim"
                >（折叠中，先显示最近 {{ g.rows.length }} 轮）</span>
              </td>
            </tr>
            <!-- 明细行必须写在 r 的作用域里：以前它挂在 v-for 外面，
                 渲染时报 `Cannot read properties of undefined (reading 'file')`，整个首页白屏 -->
            <template v-for="r in g.rows" :key="r.file">
              <tr
                class="run-row"
                :class="['st-' + runLevel(r), { open: expandedRun === r.file }]"
                @click="expandedRun = expandedRun === r.file ? '' : r.file"
              >
                <td class="c-time">
                  <b>{{ r.time }}</b>
                  <span v-if="r.durationMs" class="dim"> · {{ fmtTook(r.durationMs / 1000) }}</span>
                </td>
                <td class="c-task">{{ r.label || modeTextOf(r.mode) }}<span
                  v-if="r.streak && r.streak.count >= 2 && r.streakHead"
                  class="x-tag danger streak-tag"
                  :title="(r.streak.reason || '最近几轮都没成') + (r.streak.at ? '（最后一轮 ' + r.streak.at + ' 结束）' : '') + (r.streak.enabled === false ? '｜该任务已停用，不会再自动跑' : '')"
                >连续失败 {{ r.streak.count }} 轮{{ r.streak.enabled === false ? ' · 已停用' : '' }}</span></td>
                <!-- 平台标识（2026-12-24）：同一个组跑完，这张表三行只有 label，分不出哪行是
                     TikTok / Instagram / YouTube；平台从 planned 的环境名前缀反推（run-platforms.js） -->
                <td class="c-acc">{{ runAccountsText(r) }}<span
                  v-if="r.platText"
                  class="dim"
                > · {{ r.platText }}</span></td>
                <td class="c-state">
                  <span class="x-tag" :class="runTagClass(r)">{{ runTagText(r) }}</span>
                </td>
                <td class="c-accs">
                  <span
                    v-for="a in r.chips || []"
                    :key="a.env"
                    class="acc-chip"
                    :class="['lv-' + a.level, a.skipped ? 'is-skip' : '']"
                    :title="a.text"
                  >{{ a.env }}</span>
                  <span v-if="!(r.chips || []).length" class="dim">这轮没记逐号结论</span>
                </td>
              </tr>
              <tr v-if="expandedRun === r.file" class="run-detail">
                <td colspan="5">
                  <div v-if="(r.chips || []).length" class="rd-list">
                    <div v-for="a in r.chips" :key="a.env" class="rd-row">
                      <span class="acc-chip" :class="['lv-' + a.level, a.skipped ? 'is-skip' : '']" :title="a.text">{{ a.env }}</span>
                      <span class="rd-text">{{ a.text }}</span>
                    </div>
                  </div>
                  <div v-else class="rd-empty">
                    {{ r.chipsEmpty
                      ? `这一轮没有逐号结论（记录里没有逐号行）。计划覆盖 ${(r.planned || []).length} 个号——不是它们全失败，而是这一轮没记下来。`
                      : '这一轮没有逐号结论（升级前的旧记录）。' }}
                  </div>
                  <div v-if="!r.chipsEmpty && (r.missing || []).length" class="rd-empty">
                    这一轮计划覆盖 {{ (r.planned || []).length }} 个号，其中 {{ r.missing.length }} 个没有结论（{{ r.missing.join('、') }}）——记录里没落地，不代表它们失败。
                  </div>
                  <!-- 没有逐号结论时（记录丢了/旧记录）跳过名单也得说出来，否则这些号在这轮彻底看不见 -->
                  <div v-if="r.chipsEmpty && (r.skipped || []).length" class="rd-empty">
                    其中 {{ r.skipped.length }} 个号预检未通过、本轮没让它跑（{{ r.skipped.join('、') }}），不算失败。
                  </div>
                  <div v-if="r.reason" class="rd-reason">本轮结论：{{ r.reason }}</div>
                </td>
              </tr>
            </template>
          </template>
        </tbody>
      </table>
      </div>
      <div v-else class="x-empty">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">
          <path d="M9 4.5h6M9.5 3h5a1 1 0 0 1 1 1v1h-7V4a1 1 0 0 1 1-1z" />
          <path d="M7 5.5H5.5A1.5 1.5 0 0 0 4 7v12.5A1.5 1.5 0 0 0 5.5 21h13a1.5 1.5 0 0 0 1.5-1.5V7a1.5 1.5 0 0 0-1.5-1.5H17" />
          <path d="m8.5 13 2.2 2.2 4.3-4.4" />
        </svg>
        <span class="x-empty-title">最近 7 天还没有跑完的轮次</span>
        <span class="x-empty-hint">任务跑完后，每一轮的成败会记在这里；只保留最近 7 天</span>
      </div>
      <div v-if="runsShown.length" class="runs-foot">
        <!-- 折叠/展开：默认只渲染最近 3 轮（最近 7 天常有 30+ 轮，全铺开就是好几屏）。
             数量全是动态的，别写死；展开才渲染剩下的轮次。 -->
        <button v-if="runsHiddenCount" class="x-mini" @click="showAllRuns = true">
          展开全部 {{ runsShown.length }} 轮
        </button>
        <button v-else-if="showAllRuns && runsCollapsible" class="x-mini" @click="showAllRuns = false">
          收起
        </button>
        <span>点任意一行看这一轮每个号的结论；只保留最近 7 天（7 天前的记录会自动清掉）。</span>
      </div>
    </div>

    <!-- 完成通知横幅 -->
    <div v-if="showCompletionBanner" class="x-card done-banner">
      <div class="done-inner">
        <span class="done-ic">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="12" cy="12" r="9" />
            <path d="m8.4 12.4 2.6 2.6 4.6-5.2" />
          </svg>
        </span>
        <span class="done-text">内容已生成完成！</span>
        <button class="x-btn primary" @click="handlePublish" :disabled="publishing" :title="`发到 ${publishTargetLabel}`">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M21 4 11.6 20.4l-2.1-6.9L2.6 11.4z" />
            <path d="m9.5 13.5 4.2-4.2" />
          </svg>
          <span>{{ publishing ? '发布中…' : publishBtnLabel }}</span>
        </button>
        <button class="x-mini" @click="showCompletionBanner = false" aria-label="关闭">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
            <path d="M6 6l12 12M18 6 6 18" />
          </svg>
        </button>
      </div>
    </div>

    <!-- 发布确认：账号发错撤不回来，所以点完按钮先看一眼"发到哪个号、几条" -->
    <div v-if="publishConfirm" class="pub-mask" @click.self="publishConfirm = false">
      <div class="x-modal pub-dialog">
        <div class="x-modal-head">
          <span class="x-ic">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <path d="M21 4 11.6 20.4l-2.1-6.9L2.6 11.4z" />
              <path d="m9.5 13.5 4.2-4.2" />
            </svg>
          </span>
          <h3>确认发布</h3>
        </div>
        <div class="x-modal-body">
          <div class="pub-row">
            <span class="pub-k">发到</span>
            <span class="pub-v">
              <b>{{ publishTargetLabel }}</b>
              <em v-if="!publishTarget" class="pub-warn">（没选账号 = 配置里第一个）</em>
            </span>
          </div>
          <div class="pub-row">
            <span class="pub-k">条数</span>
            <span class="pub-v">{{ publishPlan.detail }}</span>
          </div>
          <div class="pub-row">
            <span class="pub-k">待发</span>
            <span class="pub-v">{{ pendingItems.length }} 条可发</span>
          </div>
          <div class="x-tip warn pub-tip">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="12" cy="12" r="9" />
              <path d="M12 7.5v5.5M12 16.5h.01" />
            </svg>
            <span>发出去就撤不回来了。要发到别的号，关掉这张卡到「配置 → 账号」里换默认账号。</span>
          </div>
        </div>
        <div class="x-modal-foot">
          <button class="x-btn" @click="publishConfirm = false" :disabled="publishing">取消</button>
          <button class="x-btn primary" @click="confirmPublish" :disabled="publishing">
            {{ publishing ? '发布中…' : `发到 ${publishTargetLabel}` }}
          </button>
        </div>
      </div>
    </div>

    <!-- 失败/异常红条（2026-10-19 P0-3）：TG 没配、系统通知可能被系统静音，
         所以界面上必须有一眼看得到的位置。点「看日志」直接跳运行日志页。 -->
    <div v-if="errorBanner" class="alert-bar danger">
      <span class="ab-ic">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
          <path d="M12 3.2 21 20H3z" />
          <path d="M12 9v5M12 17h.01" />
        </svg>
      </span>
      <div class="ab-body">
        <span class="ab-title">最近有 {{ store.status.recentErrors }} 条错误</span>
        <span class="ab-text">{{ errorBanner }}</span>
      </div>
      <div class="x-spacer"></div>
      <button class="x-mini" @click="gotoLogs">看日志</button>
      <button class="x-mini" @click="bannerDismissed = true" aria-label="关闭">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
          <path d="M6 6l12 12M18 6 6 18" />
        </svg>
      </button>
    </div>

  </div>
</template>

<script setup>
import { useAppStore } from '../stores/app.js';
import { useRouter } from 'vue-router';
import { ref, reactive, computed, onMounted, onUnmounted, watch } from 'vue';
import { buildPublishOpts, describePublishPlan, publishTargetLabel as targetLabelOf, publishTargetOptions } from '../lib/publish-request.js';
import { mergePlannedAccounts } from '../../run-accounts.js';
import { runLevelClass } from '../../run-level.js';
import { runPlatformText } from '../../run-platforms.js';
// 余额不足熔断：首页「批量生成」逐条开子进程，调度侧（scheduler.js:1300）的熔断跨不过来，
// 2026-12-21 真机因此连吃 45 个 402。判定与提示文案都在 balance-guard.js（纯函数，有单测）。
import { isBalanceFail, balanceStopHint } from '../lib/balance-guard.js';

const store = useAppStore()

/**
 * 「业务方向」下拉的选项（2026-12-13）：标签取配置页改过之后的「角度名」。
 * 以前这 7 个选项是硬写在模板里的涨粉/VPN/代理/投放话术，换业务后客户打开下拉
 * 看到的是别人的生意。数据源 = config:get 下发的 strategyDefaults（内置）+ myStrategies（用户改的）。
 */
const stratList = computed(() => {
  const defs = (store.config && store.config.strategyDefaults) || {}
  const mine = (store.config && store.config.myStrategies) || {}
  return Object.entries(defs).map(([key, d]) => ({
    key,
    // 归属跟着「用户改过的」走，跟引擎一致（engine/strategy.js mergeStrategy:104）：
    // 配置页可以把某条角度改到自定义市场，这里还按内置默认值分组的话它就串回海外组了。
    market: String((mine[key] && mine[key].market) || d.market || 'overseas').trim().toLowerCase(),
    label: (mine[key] && mine[key].label) || d.label || key,
  }))
})
/**
 * 市场清单（2026-12-22）：内置 2 个 + 用户自建。主进程 config:get 下发 markets
 * （[{ key, label, builtin }]，见 src/market-registry.js marketOptions）。
 * 下发缺失（旧版主进程）或只剩自定义项（刚保存过的那份 payload）时，用内置两项补齐前置，
 * 保证海外/国内两组永远在、顺序不变。
 */
const DEFAULT_MARKET_OPTIONS = [
  { key: 'overseas', label: '海外市场' },
  { key: 'domestic', label: '国内市场' },
]
const marketOptions = computed(() => {
  const list = Array.isArray(store.config && store.config.markets) ? store.config.markets : []
  const out = DEFAULT_MARKET_OPTIONS.map((d) => {
    const hit = list.find((o) => o && o.key === d.key)
    return { key: d.key, label: (hit && hit.label) || d.label, builtin: true }
  })
  for (const o of list) {
    if (!o || !o.key || out.some((x) => x.key === o.key)) continue
    out.push({ key: o.key, label: o.label || o.key, builtin: false })
  }
  return out
})
/**
 * 「业务方向」下拉的分组。以前是「marker !== 'domestic' 就进海外组」的二分，
 * 自定义市场的策略会被算进海外组（2026-12-22 老板要求市场可自定义后就会串组）。
 * 现在按市场清单逐组建组；认不出所属市场的策略退回第一组（= 海外，跟旧行为一致）。
 */
const strategyGroups = computed(() => {
  const groups = marketOptions.value.map((o) => ({ key: o.key, label: o.label, list: [] }))
  for (const s of stratList.value) {
    const hit = groups.find((g) => g.key === s.market) || groups[0]
    if (hit) hit.list.push(s)
  }
  return groups.filter((g) => g.list.length)
})

/* ── 环境健康卡（2026-12-06）────────────────────────────────────────────
   环境页进页面会自动探一遍出口（BrowserEnvs.vue probeAll），探完把结果写进
   localStorage 的 xnowpost.ip-probe。首页只读这份快照、自己不再探：
   17 条出口每条单次超时 90 秒，进一次首页全打一遍纯属白烧、还让同一批 IP 反复出现。 */
const ipProbe = ref(readIpProbe());

function readIpProbe() {
  try {
    const raw = localStorage.getItem('xnowpost.ip-probe');
    return raw ? JSON.parse(raw) || null : null;
  } catch { return null; }
}

function fmtStamp(ts) {
  if (!ts) return '从未测通';
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

const ipBad = computed(() => {
  const list = Array.isArray(ipProbe.value?.bad) ? ipProbe.value.bad : [];
  return list.map((it) => ({ ...it, lastOkText: fmtStamp(it.lastOk) }));
});
const ipProbeWhen = computed(() => (ipProbe.value?.at ? fmtStamp(ipProbe.value.at) : ''));

// ===== 运行进度（2026-12-01）=====
// 定时/批量任务由调度器在另一个进程跑，引擎自己的 running 状态看不到它的进度，
// 所以单独拉 schedule:progress —— 主进程读调度日志算好「第几个号 / 还要多久」。
const runProgress = ref(null);
let runProgressTimer = null;

// 养号任务（2027-01-01）：运行卡要写清「正在养哪个号、第几个」。主进程给的 batch 带
// kind:'warmup' 时才有账号字段；批量任务的 batch 没这个字段，照旧只显示百分比。
const warmupBatch = computed(() => (
  runProgress.value && runProgress.value.batch && runProgress.value.batch.kind === 'warmup'
    ? runProgress.value.batch
    : null
));

/** 秒 → 「3 分 18 秒」这种人话（老板看的是时间，不是秒数） */
function fmtDur(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  if (s < 60) return `${s} 秒`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  return r ? `${m} 分 ${r} 秒` : `${m} 分钟`;
}

async function refreshRunProgress() {
  try {
    const r = await window.xnowpost?.getScheduleProgress?.();
    runProgress.value = r || null;
  } catch (_) {
    // 预览模式（浏览器直接打开）没有 IPC，静默跳过，不要刷错误日志
    runProgress.value = null;
  }
}

// ===== 首启体检（2026-12-01）=====
// 客户机缺内核 / 缺 ffmpeg 时，别让他点到「一键添加」才发现 —— 首页直接列出来，
// 每一条都写清"缺什么、怎么补"，内核还能一键拉起。
const health = ref(null);
const healthBusy = ref('');
const healthError = ref('');
// SK5 / 账号 这两条不算「环境坏了」—— 它们是还没开始用的正常状态；
// 这里只留真故障（内核 / Python / ffmpeg / ffprobe / 配音）。
const ONBOARD_HEALTH_IDS = ['sk5', 'accounts'];
// 冷启动宽限：实测 B 机装完首启要 27 秒内核才就绪，这期间探测必然 fetch failed。
// 首次那一眼就弹「内核坏了」会把新用户直接吓退 —— 宽限 35 秒，好了一起变绿，
// 35 秒还没起才当故障说。
const warming = ref(true);
let warmTimer = null;
const healthBad = computed(() => ((health.value && health.value.items) || [])
  .filter((i) => !i.ok && !ONBOARD_HEALTH_IDS.includes(i.id))
  .filter((i) => !(warming.value && i.id === 'kernel')));

async function runHealth(retry = 0) {
  const api = window.xnowpost;
  if (!api || typeof api.healthCheck !== 'function') { health.value = null; return; }
  healthBusy.value = 'check';
  healthError.value = '';
  try {
    health.value = await api.healthCheck();
    // 开机这一下会是「假红」：页面刚挂载时主进程可能正在拉起内核（ensureKernelUp），
    // 那一次探测失败，而这里原来只查一次 → 卡片红着不动，用户以为内核坏了。
    // 2026-12-01 真机抓到的：卡片写「浏览器内核 fetch failed」，手动再查却是 ok:true。
    // 处理：只对「内核这一条红」自动重查，最多 3 次、间隔 3 秒（足够冷启动）。
    const items0 = (health.value && health.value.items) || [];
    const kernelRed = items0.some((i) => i.id === 'kernel' && !i.ok);
    // 冷启动实测要 27 秒才就绪，原来 3 次 × 3 秒 = 9 秒根本不够，卡片会一直红着不动
    if (kernelRed && retry < 6) {
      setTimeout(() => { if (!healthBusy.value) runHealth(retry + 1); }, 5000);
    }
    // 内核一就绪，冷启动宽限立刻结束（不用等满 35 秒）
    if (!kernelRed) { warming.value = false; if (warmTimer) { clearTimeout(warmTimer); warmTimer = null; } }
  } catch (e) {
    health.value = {
      ok: false,
      items: [{ id: 'probe', label: '体检没跑起来', ok: false, detail: String((e && e.message) || e), hint: '重开一次软件再试' }],
    };
  } finally {
    healthBusy.value = '';
  }
}

async function startKernelNow() {
  const api = window.xnowpost;
  if (!api || typeof api.startKernel !== 'function') return;
  healthBusy.value = 'start';
  healthError.value = '';
  try {
    const r = await api.startKernel();
    if (r && r.ok) {
      await runHealth();
    } else {
      healthError.value = `没起来：${(r && r.error) || '未知原因'}（可以到内核目录里双击「启动 FoxProfile.bat」，看它自己报什么错）`;
    }
  } catch (e) {
    healthError.value = `没起来：${(e && e.message) || e}`;
  } finally {
    healthBusy.value = '';
  }
}
const router = useRouter();

// 本次生成的临时选项：只影响这一条，不写进配置
const gen = reactive({
  voiceLang: 'auto',   // 'auto' | 'zh' | 'en'
  images: [],          // 当场选的截图绝对路径
  strategy: '',        // '': 按权重抽签；否则定向业务线（ad_delivery / vpn_promo …）
});
const dragging = ref(false);

// ⚠️ 必须转成纯数据再交给 IPC。
// gen 是 reactive，gen.images 是 Proxy；ipcRenderer.invoke 用结构化克隆，
// 克隆 Proxy 会直接抛 "An object could not be cloned"，请求根本发不出去 ——
// 现象就是"点立即生成毫无反应"（已踩过，别再直接传 gen.images）。
function genOptions() {
  return {
    voiceLang: String(gen.voiceLang || 'auto'),
    images: Array.from(gen.images || [], String),
    strategy: String(gen.strategy || ''),
  };
}

// ===== 我的要求（2026-12-01）=====
// brief = 用户自己写的一句话；text = AI 翻出来的完整要求（真正进模型的是这份）。
// text 存主进程的数据目录，所以重装/换电脑粘同一份 text → 出一样的片子。
const req = reactive({
  brief: '',
  text: '',
  defaultText: '',
  isDefault: true,
  expanded: false,
  translating: false,
  error: '',
});

async function loadReq() {
  try {
    const r = await window.xnowpost.requirementsGet();
    if (r) {
      req.text = r.text || '';
      req.defaultText = r.defaultText || '';
      req.isDefault = r.isDefault !== false;
    }
    // 上次写的那句话记在本地，刷新页面不丢（它不是配置，只是输入草稿）
    try {
      const saved = localStorage.getItem('xnow.req.brief');
      if (saved) req.brief = saved;
    } catch { /* 本地存储被禁就算了 */ }
  } catch (e) {
    store.addLog('warning', '读「我的要求」失败: ' + ((e && e.message) || e));
  }
}

// 草稿清空后立刻把本地存储里的那句也删掉。
// 原来只有点「AI 翻译成完整要求」时才写这份草稿，写了就再没人删 —— 用户把框清空、
// 下次打开又原样冒出来（2026-12-15 老板：「我做本地装修，想接同城单子」清不掉）。
watch(() => req.brief, (v) => {
  if (String(v || '').trim()) return;
  try { localStorage.removeItem('xnow.req.brief'); } catch { /* ignore */ }
});

async function saveReq() {
  if (!req.text.trim()) return; // 空的先不存，由 generate() 拦住并提示
  // 跟出厂一字不差 = 等于没改。不落盘、不标「已改动」，
  // 否则用户点开看一眼、或者点完「恢复默认」失焦一次，标签就假变成「已改动」。
  if (req.defaultText && req.text === req.defaultText) {
    req.isDefault = true;
    req.error = '';
    return;
  }
  try {
    const r = await window.xnowpost.requirementsSave(req.text);
    if (r && r.ok) {
      req.isDefault = false;
      req.error = '';
    } else if (r && r.error) {
      store.addLog('warning', r.error);
    }
  } catch (e) {
    store.addLog('warning', '保存「我的要求」失败: ' + ((e && e.message) || e));
  }
}

async function translateReq() {
  const brief = req.brief.trim();
  if (!brief) {
    store.addLog('warning', '⚠️ 要输入视频生成的要求');
    return;
  }
  try { localStorage.setItem('xnow.req.brief', req.brief); } catch { /* ignore */ }
  req.translating = true;
  try {
    const r = await window.xnowpost.requirementsTranslate(brief);
    if (r && r.ok && r.text) {
      req.text = r.text;
      req.expanded = true;
      await saveReq();
      store.addLog('info', '✅ 已按你说的话翻成完整要求，展开可以自己再改');
    } else {
      // main 返回的 error 已经是给人看的整句话，别再加「翻译失败:」前缀
      store.addLog('warning', '⚠️ ' + ((r && r.error) || '未知错误'));
    }
  } catch (e) {
    store.addLog('error', '翻译失败: ' + ((e && e.message) || e));
  } finally {
    req.translating = false;
  }
}

async function resetReq() {
  try {
    const r = await window.xnowpost.requirementsReset();
    if (r && r.ok) {
      req.text = req.defaultText;
      req.isDefault = true;
      req.error = ''; // 恢复出厂 = 问题已解决，红字要撤掉
      store.addLog('info', '↩️ 已恢复出厂默认要求');
    } else if (r && r.error) {
      store.addLog('warning', r.error);
    }
  } catch (e) {
    store.addLog('warning', '恢复默认失败: ' + ((e && e.message) || e));
  }
}

// 统一的加入入口：去重，避免同一张图重复用
function addShots(paths) {
  const list = (paths || []).filter(p => typeof p === 'string' && p.trim());
  if (!list.length) return;
  gen.images = [...new Set([...gen.images, ...list])];
}

// 拖拽：Electron 32+ 的 File 已无 .path，必须走 webUtils
function onDrop(e) {
  dragging.value = false;
  const files = [...(e.dataTransfer?.files || [])];
  const paths = files
    .map(f => { try { return window.xnowpost.getPathForFile(f); } catch (_) { return ''; } })
    .filter(p => p && /\.(png|jpe?g|webp|bmp)$/i.test(p));
  if (!paths.length) {
    store.addLog('warning', '拖进来的文件里没有可用的图片（png/jpg/webp/bmp）');
    return;
  }
  addShots(paths);
  store.addLog('info', `📎 已加入 ${paths.length} 张截图`);
}

// 粘贴：剪贴板图片没有路径，交给主进程落盘后返回路径
async function onPaste(e) {
  const items = [...(e.clipboardData?.items || [])];
  const item = items.find(it => it.kind === 'file' && String(it.type).startsWith('image/'));
  if (!item) return;
  const file = item.getAsFile();
  if (!file) return;
  try {
    const buf = await file.arrayBuffer();
    const ext = (String(file.type).split('/')[1] || 'png').replace('jpeg', 'jpg');
    const r = await window.xnowpost.savePastedImage(buf, ext);
    if (r && r.ok && r.path) {
      addShots([r.path]);
      store.addLog('info', '📋 已粘贴 1 张截图');
    } else {
      store.addLog('error', '粘贴截图失败: ' + (r && r.message ? r.message : '未知错误'));
    }
  } catch (err) {
    store.addLog('error', '粘贴截图失败: ' + ((err && err.message) || err));
  }
}

async function pickShots() {
  try {
    const r = await window.xnowpost.pickImages();
    if (r && r.ok && Array.isArray(r.paths) && r.paths.length) addShots(r.paths);
  } catch (e) {
    store.addLog('error', '选择截图失败: ' + ((e && e.message) || e));
  }
}
const cancelling = ref(false);
const publishing = ref(false);
const quickTopic = ref('');
const batchMode = ref(false);
const batchTopics = ref('');
const batchTotal = ref(0);
const batchDone = ref(0);
const showCompletionBanner = ref(false);
const previewData = ref(null);
const pendingItems = ref([]);

// ── 待发布：首页不再列出来 ──
// 2026-11-01 用户口径：「待发布内容这一块可以换成已完成的任务表」——
// 列表和它底部的「含旧会话 / 条数 / 勾选」全都删了，首页不再有常驻发布入口。
// 保留 pendingItems 只是因为「生成完成」横幅还要知道**有没有东西可发、几条**，
// 发布动作只从那条横幅发起（发当天最新 1 条到上次选的号）。

let refreshTimer = null;
let cleanupStatusPush = null;

// 轮询状态跟踪
let prevRunning = false
let tickCount = 0

const statusText = computed(() => {
  if (!store.status.configured) return '🔑 还需要配置 API Key 才能开始工作';
  if (store.status.running) return '⏳ 引擎运行中...';
  if (store.status.schedulerActive) return '⏰ 调度器执行中';
  // 连续失败（≥2 轮）必须盖过「一切就绪」：2026-11-18 之前四轮批量全失败，页首还写着"就绪"
  const w = planStreakWorst.value;
  if (w) {
    // 原因不长篇塞进状态条（真机 120 字，还夹着括号解释，把整行挤爆）：
    // 状态条只回答"谁、几轮、最后一次是哪一轮"，原因看任务行 title / 已完成任务表。
    /**
     * 2026-11-29 用户报「上面一直显示报错，下面又是完成了」——
     * 真机是两个**同名不同 id** 的任务：`#27`（07:00，启用中，天天 ok）和
     * `#34`（18:00，已停用，11-22~25 连挂四轮）。页首按 id 取最差的那个，文案只印 label，
     * 于是「批量生成+发布」既失败又成功；而且「最后一轮 18:00 起跑」其实是 11-25 的 18:00。
     * 停用任务又不可能再跑出 ok 来断链 → 这条黄条会一直挂到记录被清理。
     * 所以文案必须说清三件事：**哪个任务号 / 哪一天 / 还跑不跑**。
     */
    const day = w.streak.startDate ? w.streak.startDate + ' ' : '';
    const when = w.streak.startAt ? `${day}${w.streak.startAt} 那轮起跑` : '最近几轮';
    const which = `#${w.id}${w.streak.planTime ? ' · ' + w.streak.planTime : ''}`;
    const off = w.streak.enabled === false ? '；该任务已停用，不会再自动跑' : '';
    return `⚠️ 「${w.label}」${which} 已连续失败 ${w.streak.count} 轮（${when}${off}）`;
  }
  return '🟢 一切就绪';
});

// 生成进度（内容生成卡片里的进度条 / 阶段文字）
const currentStep = ref({ label: '准备中...', percent: 0 });
// 进度里显示的最近几行引擎日志
const recentLogs = computed(() => store.logs.slice(-5));
let cleanupProgress = null;

// ── 失败红条（2026-10-19 P0-3）──
// TG 通知没配、系统 toast 也可能被系统静音，界面上必须有一眼看得到的位置。
const bannerDismissed = ref(false);
const errorBanner = computed(() => {
  if (bannerDismissed.value) return '';
  if (!(store.status.recentErrors > 0)) return '';
  const last = [...store.logs].reverse().find((l) => l.type === 'error');
  return last ? String(last.message || '').slice(0, 160) : '（错误内容见运行日志）';
});
// 又出现新错误时把「已关闭」状态复位，否则关一次就再也不提示了
watch(() => store.status.recentErrors, (n, prev) => {
  if ((n || 0) > (prev || 0)) bannerDismissed.value = false;
});
function gotoLogs() {
  router.push('/logs');
}

async function handleCancel() {
  cancelling.value = true;
  try { await store.cancelEngine(); } finally { cancelling.value = false; }
}

/*
 * 生成统一走这里：三个按钮只有「模式」不同，主题都取「主题」输入框。
 * 2026-10-19 修：以前 runAuto/runVideo/runPost 传的是空串，用户填了主题点「立即生成」
 * 主题被静默丢掉（只有已删掉的那个「生成」按钮认主题），AI 直接自由发挥，界面上毫无提示。
 */
async function generate(mode) {
  if (store.status.running) return;
  // 2026-12-13（VM 实测）：没配 Key 时点「立即生成」，界面上零反馈 ——
  // 只往「日志」页写一行，而新用户不会去看日志。这里当场上红字。
  if (!store.status.configured) {
    req.error = '还没配 API Key：点左侧「配置」，在「AI 服务」里填 DeepSeek（写文案用）；硅基流动可选（出图 + 封面）。';
    store.addLog('warning', '⚠️ 还没配 API Key，生成不了');
    try { document.querySelector('.req-field')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch { /* ignore */ }
    return;
  }
  // 老板口径（2026-12-01）：「我的要求」清空时必须拦住，不许空跑出一条没有任何要求的片子
  if (!req.text.trim()) {
    store.addLog('warning', '⚠️ 要输入视频生成的要求');
    req.error = '要输入视频生成的要求';
    req.expanded = true;
    // 滚到「我的要求」，否则用户在页面底部点按钮，看不到提示在哪
    try { document.querySelector('.req-field')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch { /* ignore */ }
    return;
  }
  // 新用户口径（2026-12-01）：他写了一句自己的生意，但还没点翻译 —— 完整要求还是出厂那份（出厂讲的是
  // 平台自己的生意）。这时候直接生成，等于拿别人的业务出片。所以生成前自动翻一次。
  // 一句话框为空 = 用户没别的可说，就按出厂走，不翻，不耽误出片。
  if (req.isDefault && req.brief.trim() && !req.translating) {
    store.addLog('info', '🔎 先按你说的那句话把要求翻成完整版…');
    await translateReq();
  }
  // 用户可能改了完整要求但没点到别处（没触发 blur），生成前补存一次
  await saveReq();
  const topic = quickTopic.value?.trim() || '';
  store.addLog('info', topic ? `📝 主题: ${topic}` : '📝 未指定主题，AI 自由发挥');
  await store.runEngine(mode, topic, genOptions());
  // 生成完只需要刷新待发布列表（今日产出/最新预览已随卡片移到历史页）
  loadPendingItems();
}

// 只出视频了（图文入口已按用户要求去掉）：立即生成 = 一条视频
const runAuto = () => generate('video');

const topicCount = computed(() => batchTopics.value.trim() ? batchTopics.value.trim().split('\n').filter(Boolean).length : 0)

async function runBatch() {
  const topics = batchTopics.value.trim().split('\n').filter(Boolean)
  if (topics.length === 0) return
  batchTotal.value = topics.length
  batchDone.value = 0
  batchMode.value = false

  for (let i = 0; i < topics.length; i++) {
    const topic = topics[i].trim()
    store.addLog('info', `📋 [${i+1}/${topics.length}] ${topic}`)
    // 用 runEngine 返回的显式 cancelled 标记判断是否中断；
    // 绝不能再用 store.status.running —— 它在 runEngine 的 finally 里必然为 false，
    // 会让任何 ≥2 条的批量任务都在第 1 条后 break（P1-1）
    const result = await store.runEngine('video', topic, genOptions())
    batchDone.value = i + 1
    loadPendingItems()
    if (result?.cancelled) {
      store.addLog('warning', `批量生成已取消（已完成 ${batchDone.value}/${topics.length}）`)
      break
    }
    // 欠费：整批立刻收手，剩下的选题一条都不再试（与 scheduler.js 同口径）
    if (isBalanceFail(result)) {
      const left = topics.length - batchDone.value
      store.addLog('error', `💳 模型接口余额不足，批量立刻中止：剩下 ${left} 条一条都不再试`)
      store.addLog('warning', balanceStopHint(left))
      break
    }
  }
  batchTotal.value = 0
  batchDone.value = 0
}

// 目标账号：'' = 按配置第一个（老行为）；选了就必须发到那个号。
// 持久化在 localStorage，重启应用还记得上次选的是几号。
const publishTarget = ref(localStorage.getItem('xnowpost.publishTarget') || '')
watch(publishTarget, (v) => localStorage.setItem('xnowpost.publishTarget', v || ''));
const publishConfirm = ref(false)
const pendingLoaded = ref(false)
const accountOptions = ref([])
const defaultAccountLabel = ref('')

// 账号列表取本地配置（config:get），不走 accounts:list —— 那个要问浏览器内核，慢且可能超时
async function loadPublishAccounts() {
  try {
    const cfg = await window.xnowpost.getConfig()
    const list = Array.isArray(cfg?.accounts) ? cfg.accounts : []
    const t = publishTargetOptions(list)
    accountOptions.value = t.options
    defaultAccountLabel.value = t.defaultLabel
    // 记住的号已经不在配置里了就退回默认，免得上游改了配置这里还挂着个幽灵账号
    if (publishTarget.value && !accountOptions.value.some((a) => a.name === publishTarget.value)) {
      publishTarget.value = ''
    }
  } catch (_) {}
}

// 这一轮到底发几条 —— 确认卡和真正执行都读它（条数固定 1 条：当天最新那条）。
// 首页的勾选/条数下拉已随「待发布内容」卡片一起删掉，用户 2026-11-01 要的是完成情况表。
const publishPlan = computed(() => describePublishPlan({
  pick: [],
  count: 1,
  total: pendingItems.value.filter((it) => !it.old).length,
  eligible: pendingItems.value.filter((it) => !it.old).length,
}))

// 文案和真正发出去的目标同源（都是 src/renderer/lib/publish-request.js，有单测守着）
const publishTargetLabel = computed(() => targetLabelOf(accountOptions.value, publishTarget.value))

/*
 * 「生成完成」横幅上的按钮文案：发几条 + 发到哪个号。
 * 必须带条数：只写「发布 → 02 号」看不出这次发几条，是"账号对了内容错了"最容易发生的一格。
 */
const publishBtnLabel = computed(() => {
  const short = publishTarget.value ? `${publishTarget.value} 号` : '默认账号'
  return `发布 ${publishPlan.value.send} 条 → ${short}`
})

// 点「发布」只是开确认卡：账号发错撤不回来，值得多看一眼
function handlePublish() {
  if (publishing.value) return
  // 只有"确实读到了待发列表且是 0 条"才拦；列表没读到时照常开确认卡，
  // 由主进程给准话（否则界面一次接口抖动就变成"点了没反应"）
  if (pendingLoaded.value && !pendingItems.value.length) {
    store.addLog('info', '没有待发布的内容')
    return
  }
  if (pendingLoaded.value && pendingItems.value.length && publishPlan.value.send === 0) {
    store.addLog('info', '今天还没有可发的内容，等这一轮生成完成后横幅上的按钮才有东西可发')
    return
  }
  publishConfirm.value = true
}

async function confirmPublish() {
  publishing.value = true
  try {
    // 账号由纯函数决定（单元测试守着），别在视图里再写一份；固定发当天最新 1 条
    const opts = buildPublishOpts({ target: publishTarget.value, includeOld: false })
    opts.maxCount = 1
    const result = await window.xnowpost.runPublish(opts)
    if (!result.ok) {
      store.addLog('error', '发布失败: ' + (result.message || ''))
    } else if (result.published > 0) {
      store.addLog('success', `已发布 ${result.published} 条 → ${publishTargetLabel.value}`)
    } else {
      store.addLog('info', `没有可发的内容（${publishTargetLabel.value}）`)
    }
    publishConfirm.value = false
    await loadPendingItems()
  } catch (e) {
    store.addLog('error', '发布调用失败: ' + (e.message || e))
  }
  publishing.value = false
}

async function loadPendingItems() {
  try {
    pendingItems.value = await window.xnowpost.getPendingPublish()
    pendingLoaded.value = true
  } catch (_) {}
}

async function loadLatestPreview() {
  try {
    const history = await window.xnowpost.getHistory()
    const today = history.find(h => h.date === store.status.todayDir)
    if (today?.items?.length) {
      const latest = today.items[0]
      if (latest.dir) {
        const session = await window.xnowpost.readSession(latest.dir)
        if (session) previewData.value = session
      }
    }
  } catch (_) {}
}

/* ───────── 首页任务表（IPC schedule:plan：upcoming + done） ───────── */
const plan = ref({ today: '', now: '', upcoming: [], done: [] });
const showDonePlan = ref(false);
const showAllPlan = ref(false);
let planTimer = null;
const planUpcomingRows = computed(() => plan.value.upcoming || []);
// 明天一整天排着 10 条发布 + 采集 + 养号，全铺开会把首页顶下去，默认只给 5 条
const planUpcomingShown = computed(() =>
  showAllPlan.value ? planUpcomingRows.value : planUpcomingRows.value.slice(0, 5),
);
const planHiddenUp = computed(() => Math.max(0, planUpcomingRows.value.length - planUpcomingShown.value.length));

function fmtIn(mins) {
  const m = Math.max(0, Math.round(mins));
  const h = Math.floor(m / 60);
  const mm = m % 60;
  return h ? h + ' 小时 ' + mm + ' 分' : mm + ' 分钟';
}
function fmtTook(sec) {
  const n = Math.max(0, Math.round(sec));
  if (!n) return '';
  if (n < 60) return n + ' 秒';
  // 2026-11-18：08:53 那轮养号跑了 5 小时，界面上写成「300 分 17 秒」—— 要心算才知道是 5 小时。
  // 同 fmtIn：≥60 分钟就换成「N 小时 M 分」。
  if (n >= 3600) {
    const h = Math.floor(n / 3600);
    const mm = Math.floor((n % 3600) / 60);
    return mm ? h + ' 小时 ' + mm + ' 分' : h + ' 小时';
  }
  const m = Math.floor(n / 60);
  const r = n % 60;
  return r ? m + ' 分 ' + r + ' 秒' : m + ' 分钟';
}
function planTagText(r) {
  switch (r.status) {
    // 带上开始时间：老只写"执行中"，看不出这轮从几点开始跑的（2026-11-15）
    case 'running': return r.startedAt ? '执行中 · ' + r.startedAt + ' 开始' : '执行中';
    case 'ok': return r.tookSec ? '已完成 · ' + fmtTook(r.tookSec) : '已完成';
    case 'partial': return '部分完成';
    case 'failed': return '失败';
    case 'insufficient': return '数据不足';
    case 'unconfirmed': return '未确认';
    case 'timeout': return '超时';
    case 'skipped': return '已跳过';
    case 'interrupted': return '被中断（手动停止或应用重启）';
    default:
      if (r.day === '明天') return '明天 ' + fmtIn(r.minsFromNow);
      return '还有 ' + fmtIn(r.minsFromNow);
  }
}
function planTagClass(r) {
  switch (r.status) {
    case 'running': return 'brand';
    case 'ok': return 'ok';
    case 'partial': return 'warn';
    case 'failed':
    case 'timeout':
    case 'unconfirmed': return 'danger';
    case 'insufficient':
    case 'skipped': return 'mute';
    default: return 'brand';
  }
}
const planSummary = computed(() => {
  const up = plan.value.upcoming || [];
  const done = plan.value.done || [];
  const running = up.find((r) => r.status === 'running');
  if (running) return '现在在执行 ' + running.time + ' 那条';
  if (up.length) {
    const nx = up[0];
    const when = nx.day === '明天' ? '明天 ' : '今天 ';
    return '接下来 ' + up.length + ' 条 · 下一条 ' + when + nx.time + '（还有 ' + fmtIn(nx.minsFromNow) + '）';
  }
  if (done.length) return '今天 ' + done.length + ' 条都跑完了，没有待执行的';
  return '任务设定页还没有启用的闹钟';
});

/**
 * 连续失败的任务（连续 ≥2 轮没成）—— 2026-11-18 加。
 *
 * 背景：同一个「批量生成+发布」连着四轮全失败，页首仍然写着「一切就绪」，
 * 任务表照样列着下一次的时间，用户只能靠自己盯出来。连续失败必须是**页首**能看到的信号。
 * 数据由主进程 `schedule:plan` 的 `streak` 字段算好（count / reason / at），界面不重复判断。
 */
const planStreakJobs = computed(() =>
  /**
   * ⚠️ 不能用 `plan.upcoming` 过滤（2026-11-18 修正）：连续失败四轮之后被停用的任务
   * （真机就是 `#27 批量生成+发布`，01:00/01:48/02:30/17:37 四轮全红后被置 enabled=false）
   * 一旦停用就从 upcoming 消失，告警跟着消失、页首又变回「一切就绪」——
   * 恰恰是失败最严重的那个任务不再告警。所以取 `plan.streak` 全量（主进程按 data/runs 算的），
   * 任务名一起带过来（`#27` 不在计划里也能说出名字）。
   */
  Object.entries(plan.value.streak || {})
    .filter(([, s]) => s && Number(s.count) >= 2)
    .map(([id, s]) => ({ id: Number(id), label: s.label || `任务 #${id}`, streak: s })),
);
const planStreakWorst = computed(() => {
  const list = planStreakJobs.value;
  if (!list.length) return null;
  return list.reduce((a, b) => (Number(b.streak.count) > Number(a.streak.count) ? b : a));
});
const statusTone = computed(() => {
  if (!store.status.configured) return 'off';
  if (planStreakWorst.value) return 'warn';
  return store.status.running || store.status.schedulerActive ? 'warn' : 'ok';
});
// ⚠️ 状态条的文字**不在这里再定义一份**：`statusText` 在文件上方（652 行附近）已有，
// 里面加了连续失败分支。这里重复声明会让 vite build 直接报 "Identifier has already been declared"。

async function refreshPlan() {  const api = window.xnowpost;
  if (!api || typeof api.getSchedulePlan !== 'function') return;
  try {
    const r = await api.getSchedulePlan();
    if (r && Array.isArray(r.upcoming)) plan.value = r;
  } catch (_) {
    /* 读不到就保持上一张表，不打扰用户 */
  }
}

/* ───────── 已完成任务（IPC runs:recent：最近 7 天的轮次记录 + 逐号结论） ───────── */
const runs = ref([]);
const expandedRun = ref('');
const runsFailedOnly = ref(false);
let runsTimer = null;

async function loadRuns() {
  const api = window.xnowpost;
  if (!api || typeof api.getRecentRuns !== 'function') return;
  try {
    const list = await api.getRecentRuns({ days: 7, limit: 40 });
    if (Array.isArray(list)) {
      // 逐号 chip 在进表之前就算好：按记录的 planned 补位，缺的号灰着画（别让"其他账号"什么都不说）
      // dropped（预检判死的号）一并传进去 —— 它们画成「本轮跳过：原因」的灰牌，且不计入 missing
      runs.value = list.map((r) => {
        const { rows, missing, skipped, empty } = mergePlannedAccounts(r.accounts || [], r.planned || [], r.dropped || []);
        // 平台标识与 chip 一起预计算：模板里少调一次，也不会每次重渲染都重建一遍 Map。
        // 只有逐号才成立的三种轮次（养号/批量/采集）才写平台：单号生成轮写「仅生成 · TikTok」是噪音
        const perAccount = r.mode === 'warmup' || r.mode === 'batch' || r.mode === 'collect';
        return {
          ...r,
          chips: rows,
          missing,
          skipped,
          chipsEmpty: empty,
          platText: perAccount ? runPlatformText(r.planned || [], r.accounts || []) : '',
        };
      });
    }
  } catch (_) {
    /* 记录读不到就保持上一张表：轮次跑完会自己刷新 */
  }
}

/**
 * 这一轮整体算成功/部分成功/失败 —— 判级规则只写在 `src/run-level.js` 一处，
 * 首页、日报文字、页首统计共用，免得同一个 run 在两处显示成两种结论。
 * interrupted（2026-11-15）：应用被关/重启把这一轮打断了 —— 既不是成功，也不是任务失败，
 * 不该染成红色吓人；归到 partial（黄色），文案单独说清楚。
 * 2026-12-04：整轮 failed 但绝大多数号已经跑成时（16 个号 14 成功、1 未确认、1 失败），
 * 旧逻辑一律染红，页首于是变成「连续失败 3 轮」，把 14 条已发布的事实全盖住。
 * 现在看比例：逐号结论过半成功就给黄，不拿 1/16 当整轮崩。
 */
function runLevel(r) {
  return runLevelClass(r.result, r.accounts || []);
}
function runTagText(r) {
  const lv = runLevel(r);
  const accs = r.accounts || [];
  const bad = accs.filter((a) => a.level === 'error').length;
  const warn = accs.filter((a) => a.level === 'warn').length;
  const okN = accs.filter((a) => a.level === 'ok').length;
  const planN = Array.isArray(r.planned) && r.planned.length ? r.planned.length : accs.length;
  // 预检跳过的号不进分母：27 个号全养满就是「27/27 成功」，
  // 别写成「27/28」——那等于把一个明知道没让它跑的号算成漏跑（2026-12-13）。
  const skipN = Array.isArray(r.skipped) ? r.skipped.length : 0;
  const total = Math.max(0, planN - skipN);
  // 带数字说人话：16 个号里 14 个成功，标签不许只写「失败」
  const detail = () => {
    if (!total) return '';
    const bits = [`${okN}/${total} 成功`];
    if (bad) bits.push(`${bad} 失败`);
    if (warn) bits.push(`${warn} 未确认`);
    return bits.join(' · ');
  };
  if (r.result === 'interrupted') return '被中断（手动停止或应用重启）';
  /**
   * 一条逐号结论都没有时，不许说「全部成功」（2026-11-18）。
   * 结果码是 ok 只证明**进程退得干净**，不证明每个号都成 —— 而同一行的「账号」列
   * 会同时写着「N 个号 · 没记逐号结论」，用户只能二选一信一个。
   * 没有证据就说没有证据，绿牌（lv=ok）保留。
   */
  if (lv === 'ok' && r.chipsEmpty) return '已完成 · 无逐号证据';
  if (lv === 'ok') return '全部成功';
  if (lv === 'partial') {
    if (r.chipsEmpty) return '部分完成';
    return detail() || `${bad} 个没成`;
  }
  if (r.result === 'timeout') return '超时';
  if (r.result === 'unconfirmed') return '未确认';
  if (r.result === 'insufficient') return '数据不足';
  const d = detail();
  return d ? `失败（${d}）` : '失败';
}
function runTagClass(r) {
  const lv = runLevel(r);
  return lv === 'ok' ? 'ok' : lv === 'partial' ? 'warn' : 'danger';
}
function runAccountsText(r) {
  // 有 planned 就用它：这才是「这一轮该有几个号」，比"记录里凑到几个"诚实
  const plan = Array.isArray(r.planned) ? r.planned.length : 0;
  const n = (r.accounts || []).length;
  const total = plan || n;
  if (!total) return r.label && /养号|批量/.test(r.label) ? '—' : '仅生成';
  // 一条结论都没有：说「没有逐号结论」，别把 11 个号都标成"缺"（结果可能明明写着全部成功）
  if (r.chipsEmpty) {
    // 逐号才有意义的三种轮次（养号/批量/采集）才说"没记逐号结论"；单号生成轮本来就没有逐号
    const perAccount = r.mode === 'warmup' || r.mode === 'batch' || r.mode === 'collect';
    // 但跳过数要带上：预检全灭那一轮一个结论都没有，"跳过 28"是这行唯一的真信息（复审 B1/B2）
    const skipN = Array.isArray(r.skipped) ? r.skipped.length : 0;
    if (!perAccount) return '仅生成';
    return skipN ? `${total} 个号 · 跳过 ${skipN} · 没记逐号结论` : `${total} 个号 · 没记逐号结论`;
  }
  const miss = Array.isArray(r.missing) ? r.missing.length : 0;
  // 2026-12-13：预检跳过（未登录/封禁/要验证）单独报，不算「缺」——
  // 以前这些号被从 planned 里删掉，界面上直接消失，老板看不出「少了谁、为什么少」。
  const skip = Array.isArray(r.skipped) ? r.skipped.length : 0;
  if (skip && miss) return `${total} 个号 · 跳过 ${skip} · 缺 ${miss}`;
  if (skip) return `${total} 个号 · 跳过 ${skip}`;
  return miss ? `${total} 个号 · 缺 ${miss}` : `${total} 个号`;
}
function modeTextOf(mode) {
  return ({ warmup: '养号', batch: '批量生成+发布', collect: '数据采集', auto: '视频+图文', video: '仅视频', text: '仅图文', post: '发布' })[mode] || mode || '任务';
}

const runsProblemCount = computed(() => runs.value.filter((r) => runLevel(r) !== 'ok').length);
const runsHasProblem = computed(() => runsProblemCount.value > 0);
const runsShown = computed(() => (runsFailedOnly.value ? runs.value.filter((r) => runLevel(r) !== 'ok') : runs.value));

// ── 首屏只渲染最近 3 轮（2026-11-21）──
// 最近 7 天常有 30~40 轮，一行一天也要铺好几屏，把「内容生成」顶到第二屏以后。
// 默认折叠到 3 轮，底部一个按钮展开全部；数量全从 runsShown 算，不写死。
const RUN_PREVIEW = 3;
const showAllRuns = ref(false);
// 折叠时取「最新 3 轮」（runs 本身新→旧），展开时全量
const visibleRuns = computed(() =>
  showAllRuns.value ? runsShown.value : runsShown.value.slice(0, RUN_PREVIEW),
);
const runsHiddenCount = computed(() => Math.max(0, runsShown.value.length - visibleRuns.value.length));
const runsCollapsible = computed(() => runsShown.value.length > RUN_PREVIEW);
const runsSummary = computed(() => {
  const all = runs.value;
  if (!all.length) return '最近 7 天还没有跑完的轮次';
  const bad = runsProblemCount.value;
  const ok = all.length - bad;
  return bad
    ? `最近 7 天 ${all.length} 轮 · ${ok} 轮全成功 · ${bad} 轮有问题`
    : `最近 7 天 ${all.length} 轮 · 全部成功`;
});
// 按日期分组（今天 / 昨天 / 具体日期），组内新→旧。
// total = 这一天总共几轮；rows = 折叠后实际渲染的行（展开时 rows.length === total）。
function groupRunsByDate(list) {
  const today = new Date().toLocaleDateString('sv-SE');
  const yest = new Date(Date.now() - 86400000).toLocaleDateString('sv-SE');
  const map = new Map();
  for (const r of list) {
    if (!map.has(r.date)) map.set(r.date, []);
    map.get(r.date).push(r);
  }
  return [...map.entries()].map(([date, rows]) => ({
    date,
    title: date === today ? '今天' : date === yest ? '昨天' : date,
    rows,
    total: rows.length,
  }));
}
const runGroups = computed(() => {
  // 先从全量分组算出每组的 total，再按「最新 3 轮」截断：
  // 这样同一天有多轮时日期小标题照旧出现（组不散），也还能说出这天一共几轮。
  const full = groupRunsByDate(runsShown.value);
  if (showAllRuns.value) return full;
  const keep = new Set(visibleRuns.value);
  return full
    .map((g) => ({ ...g, rows: g.rows.filter((r) => keep.has(r)) }))
    .filter((g) => g.rows.length);
});

/* ── 后台模式即时开关（2026-11-15）── */
const bgMode = ref(true);      // 默认开（用户的期望就是"别打扰我"）
const bgBusy = ref(false);

/** 从配置读初值 */
async function loadBgMode() {
  try {
    const cfg = await window.xnowpost.getConfig();
    if (cfg && typeof cfg.backgroundMode === 'boolean') bgMode.value = cfg.backgroundMode;
  } catch (_) { /* 读不到就按默认 true */ }
}

/**
 * 切换：**立刻作用于已经开着的窗口**（这是祥哥要的"即时反应"）。
 * IPC 内部会 ① 跑 scripts/park-env.ps1 -All（或 -All -Restore）② 把开关写进 user.json。
 */
async function toggleBgMode() {
  if (bgBusy.value) return;
  const next = !bgMode.value;
  bgBusy.value = true;
  try {
    const r = await window.xnowpost.parkAllEnvs({ on: next });
    if (r && r.ok) {
      bgMode.value = next;
      store.addLog('info', `后台模式${next ? '开启' : '关闭'}：${r.moved || 0} 个窗口已${next ? '移到屏幕外' : '移回屏幕'}`);
    } else {
      store.addLog('error', `后台模式切换失败：${r?.message || '未知原因'}`);
    }
  } catch (e) {
    store.addLog('error', `后台模式切换异常：${String(e.message || e)}`);
  } finally {
    bgBusy.value = false;
  }
}

onMounted(async () => {
  // 「业务方向」下拉要有策略列表：没加载过配置就先拉一次（失败不阻断页面，下拉空着也不影响生成）
  if (!store.config || !store.config.strategyDefaults) {
    try { await store.loadConfig() } catch (_) {}
  }
  loadBgMode();      // 后台模式开关初值（从配置读，读不到按"开"）
  ipProbe.value = readIpProbe();   // 环境健康卡：读环境页最近一次出口探活快照
  loadReq();         // 「我的要求」当前生效内容（出厂默认 / 用户改过的）
  // 运行进度 5 秒拉一次：调度器日志是实时写的，5 秒够跟上又不会太费
  refreshRunProgress();
  runProgressTimer = setInterval(() => {
    if (!document.hidden) refreshRunProgress();
  }, 5000);
  refreshPlan();
  planTimer = setInterval(refreshPlan, 30000);
  runHealth();       // 首启体检：缺内核/缺 ffmpeg 首页就说，不等用户踩坑
  // 冷启动宽限：35 秒内不把「内核还没起来」报成故障（见 healthBad）
  warmTimer = setTimeout(() => { warming.value = false; warmTimer = null; }, 35000);
  // 轮次记录 30 秒刷一次：调度器跑完到写入记录最多差几十秒，用户切回首页就能看到
  loadRuns();
  runsTimer = setInterval(() => {
    if (!document.hidden) loadRuns();
  }, 30000);
  // ⚠️ 初始化必须整体隔离异常：一旦这里抛出，后面的定时器与订阅就全都不会注册，
  // Dashboard 的实时更新会被永久禁用（P2-3）
  try {
    loadPendingItems();
    await loadPublishAccounts();   // 「发到哪个号」的下拉，取本地配置，不走浏览器内核
  } catch (e) {
    store.addLog('error', '控制台初始化失败: ' + ((e && e.message) || e));
  }

  prevRunning = store.status.running;
  // 轮询：单次异常只跳过本轮，不能打断后续轮询
  refreshTimer = setInterval(async () => {
    if (document.hidden) return;
    try {
      tickCount++;

      // light status check each tick
      const status = await window.xnowpost.getEngineStatus().catch(() => null);
      if (!status) return;
      const wasRunning = prevRunning;
      prevRunning = status.running;
      Object.assign(store.status, status);

      // 引擎刚跑完 → 弹完成横幅 + 刷新待发布（新生成的内容就在里面）
      if (wasRunning && !status.running) {
        showCompletionBanner.value = true;
        loadPendingItems();
        loadLatestPreview();
      }
    } catch (_) {
      // 单次轮询失败忽略
    }
  }, 15000);

  // 监听引擎结构化进度
  try {
    cleanupProgress = window.xnowpost.onProgress((p) => {
      if (!p) return;
      currentStep.value = { label: p.label, percent: p.percent };
    });
  } catch (e) {
    store.addLog('warning', '进度订阅注册失败: ' + ((e && e.message) || e));
  }

  // 监听调度器状态即时推送（不依赖 15s 轮询）
  try {
    cleanupStatusPush = window.xnowpost.onEngineStatusPush((status) => {
      if (!status) return;
      const wasRunning = prevRunning;
      prevRunning = status.running;
      Object.assign(store.status, status);
      if (wasRunning && !status.running) {
        loadPendingItems();
        loadLatestPreview();
      }
    });
  } catch (e) {
    store.addLog('warning', '调度器状态订阅注册失败: ' + ((e && e.message) || e));
  }
});

onUnmounted(() => {
  if (refreshTimer) { clearInterval(refreshTimer); refreshTimer = null; }
  if (planTimer) { clearInterval(planTimer); planTimer = null; }
  if (runsTimer) { clearInterval(runsTimer); runsTimer = null; }
  if (runProgressTimer) { clearInterval(runProgressTimer); runProgressTimer = null; }
  if (cleanupProgress) { cleanupProgress(); cleanupProgress = null; }
  if (cleanupStatusPush) { cleanupStatusPush(); cleanupStatusPush = null; }
  if (warmTimer) { clearTimeout(warmTimer); warmTimer = null; }
  window.removeEventListener('paste', onPaste);
});

// Ctrl+V 粘贴截图：只在有图片内容时生效，普通文字粘贴不受影响
window.addEventListener('paste', onPaste);
</script>

<style scoped>
/* ============================================================
   控制台（Dashboard）
   规则：
   1. 颜色一律取 theme.css 的变量，本文件零 hex / 零 rgba。
   2. 表头背景、行高、行 hover 由全局 `.x-card thead th` / `.x-card tbody td` 提供，
      这里**不重复写**（写了就会把全局规则压回去）。
   3. 不用渐变、不用发光、不用玻璃拟态；层级靠 --surface / --surface-2 / --border。
   ============================================================ */

/* ── 页面骨架 + 视觉顺序（DOM 顺序不动，只改 order）──
   老板每天真正用的是「内容生成」，所以把它提到任务表/历史前面。 */
.dashboard-page { display: flex; flex-direction: column; gap: var(--sp-3); }
.dashboard-page > * { order: 20; }
.dashboard-page > .x-head { order: 1; }
.dashboard-page > .health-card { order: 2; }
.dashboard-page > .run-card { order: 3; }
.dashboard-page > .status-strip { order: 4; }
.dashboard-page > .stats-row { order: 5; }
.dashboard-page > .warm-strip { order: 3; }
.dashboard-page > .gen-card { order: 7; }
.dashboard-page > .preview-card { order: 8; }
.dashboard-page > .plan-card { order: 9; }
.dashboard-page > .runs-card { order: 10; }
.dashboard-page > .done-banner { order: 11; }
.dashboard-page > .alert-bar { order: 12; }

/* 卡片自己当尺寸容器：窗口缩窄 / 侧栏拖宽都能触发下面的窄屏规则 */
.dashboard-page > .x-card { container-type: inline-size; }

/* ── 顶部指标（最多 4 个）── */
.stats-row {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: var(--sp-3);
}

/* ── 提示条 / 体检卡（soft 底，不用大面积实色块）── */
.health-card { align-items: flex-start; }
.hc-body { flex: 1 1 auto; min-width: 0; }
.hc-head {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  margin-bottom: var(--sp-2);
  font-size: var(--fs-body);
  line-height: var(--lh-body);
}
.hc-head b { color: var(--text); font-weight: 600; }
.hc-list { margin: 0 0 var(--sp-2); padding-left: var(--sp-4); font-size: var(--fs-callout); line-height: 1.9; }
.hc-label { color: var(--text); font-weight: 600; margin-right: var(--sp-2); }
.hc-detail { color: var(--text-2); margin-right: var(--sp-2); word-break: break-all; }
.hc-hint { color: var(--info); }
.hc-actions { display: flex; align-items: center; gap: var(--sp-2); flex-wrap: wrap; }
.hc-err { color: var(--danger); font-size: var(--fs-subhead); }
.iph-when { color: var(--text-3); font-size: var(--fs-subhead); white-space: nowrap; }

/* ── 运行进度卡（定时/批量任务）──
   单行 + 一条细进度条，只留三样：跑到第几个号、百分比、还要多久。 */
.run-card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  padding: var(--sp-2) var(--sp-4) var(--sp-3);
}
.rc-line {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  font-size: var(--fs-callout);
  line-height: var(--lh-callout);
  color: var(--text-2);
  min-width: 0;
}
.rc-title { font-weight: 600; color: var(--text); word-break: break-all; }
.rc-eta { font-weight: 600; color: var(--brand); white-space: nowrap; }
.rc-pct { font-weight: 600; color: var(--brand); font-variant-numeric: tabular-nums; }
.rc-dim { color: var(--text-3); white-space: nowrap; }
.rc-who { color: var(--text); white-space: nowrap; font-variant-numeric: tabular-nums; }
.rc-sep { color: var(--text-3); }
/* 自己撑开：.x-spacer 只在 .x-head / .x-card-head 下有 flex:1，这张卡两个都不是 */
.rc-grow { flex: 1; }
.rc-bar {
  margin-top: var(--sp-2);
  height: 4px;
  border-radius: var(--r-pill);
  background: var(--surface-2);
  overflow: hidden;
}
/* 实色填充，不做渐变 */
.rc-fill {
  height: 100%;
  border-radius: var(--r-pill);
  background: var(--brand-fill);
  transition: width var(--dur-3) var(--ease);
}

/* ── 状态条：「一切就绪」= soft 绿，异常 = soft 黄 ── */
.status-strip { align-items: center; }
.status-strip:not(.warn) {
  background: var(--ok-soft);
  border-color: var(--ok-line);
}
.status-strip .x-dot { flex: 0 0 7px; }
.status-text { flex: 1; min-width: 0; color: var(--text); }
.status-badges { display: flex; align-items: center; flex-wrap: wrap; gap: var(--sp-1); min-width: 0; justify-content: flex-end; }
.status-badges .x-tag.mute { font-family: var(--font-mono); }

/* ── 字段行 ── */
/* 操作列放宽（主题的「批量」、上传截图） */
.x-field.gen-row { grid-template-columns: 132px minmax(0, 1fr) 148px; }
.x-actions.act-col { flex-direction: column; align-items: stretch; }
.stack { display: flex; flex-direction: column; gap: var(--sp-1); min-width: 0; }
.res-line { font-size: var(--fs-footnote); line-height: 1.5; color: var(--text-3); }
.res-line.ok { color: var(--ok); }
.res-line .link { margin-left: var(--sp-1); color: var(--text-2); text-decoration: underline; cursor: pointer; }
.res-line .link:hover { color: var(--brand); }

/* 我的要求：两列（标签 + 内容），比 gen-row 少一列操作区 */
.x-field.req-field { grid-template-columns: 132px minmax(0, 1fr); align-items: start; }
.x-field.req-field > .x-label { padding-top: var(--sp-1); }
.req-actions { display: flex; flex-wrap: wrap; gap: var(--sp-1); align-items: center; }
.req-error { font-size: var(--fs-subhead); color: var(--danger); line-height: 1.5; }
.req-full {
  font-family: var(--font-mono);
  font-size: var(--fs-subhead);
  line-height: 1.65;
  min-height: 220px;
}

/* ── 高级选项折叠（默认收起：主路径只留「我的要求 + 立即生成」）── */
.adv { margin-top: var(--sp-2); border-top: 1px solid var(--border); }
.adv > summary {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  padding: var(--sp-2) 0;
  cursor: pointer;
  list-style: none;
  color: var(--text-2);
  font-size: var(--fs-callout);
  user-select: none;
}
.adv > summary::-webkit-details-marker { display: none; }
/* 自己画折叠指示：收起时朝右，展开时朝下 */
.adv > summary::before {
  content: '';
  width: 0;
  height: 0;
  flex: 0 0 auto;
  border-left: 5px solid var(--text-3);
  border-top: 4px solid transparent;
  border-bottom: 4px solid transparent;
  transition: transform var(--dur-1) var(--ease);
}
.adv[open] > summary::before { transform: rotate(90deg); }
.adv > summary:hover { color: var(--text); }
.adv-title { font-weight: 500; color: var(--text); }
.adv-hint { font-size: var(--fs-subhead); color: var(--text-3); }
.adv-body { padding-bottom: var(--sp-1); }

/* ── 分段选择（配音语言）── */
.seg {
  display: inline-flex;
  border: 1px solid var(--stroke-2);
  border-radius: var(--r-sm);
  overflow: hidden;
}
.seg-btn {
  height: var(--ctl-h);
  padding: 0 var(--sp-3);
  font-size: var(--fs-subhead);
  font-family: var(--font-ui);
  color: var(--text-2);
  background: transparent;
  border: 0;
  border-right: 1px solid var(--border);
  cursor: pointer;
  transition: background var(--dur-1) var(--ease), color var(--dur-1) var(--ease);
}
.seg-btn:last-child { border-right: 0; }
.seg-btn:hover { background: var(--ctl-bg-hover); color: var(--text); }
.seg-btn.active { background: var(--brand-soft); color: var(--brand); font-weight: 600; }

/* 卡片底部提示条 + 主操作行 */
.drop-tip { margin-top: var(--sp-2); }
.drop-tip b { color: var(--text); font-weight: 600; }
.gen-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--sp-2);
  margin-top: var(--sp-3);
  padding-top: var(--sp-3);
  border-top: 1px solid var(--border);
}
/* 拖拽悬停：整张卡片描边高亮（不发光） */
.gen-card.dragging { border-color: var(--brand-line); }

/* ── 进度（在生成卡片内）── */
.spin {
  width: 13px; height: 13px; flex: 0 0 13px; border-radius: 50%;
  border: 2px solid var(--stroke-2); border-top-color: var(--brand);
  animation: spin 0.8s linear infinite;
}
@keyframes spin { to { transform: rotate(360deg); } }
.progress-box {
  margin: var(--sp-2) 0 0;
  padding: var(--sp-3);
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
}
.progress-top { display: flex; align-items: center; gap: var(--sp-2); margin-bottom: var(--sp-2); }
.progress-title { flex: 1; font-size: var(--fs-callout); font-weight: 600; color: var(--text); }
.progress-step-label { font-size: var(--fs-subhead); color: var(--text-2); margin-bottom: var(--sp-2); }
.progress-bar { height: 6px; border-radius: var(--r-pill); background: var(--surface-3); overflow: hidden; margin-bottom: var(--sp-2); }
.progress-fill {
  height: 100%; min-width: 2%; border-radius: var(--r-pill);
  background: var(--brand-fill);
  transition: width var(--dur-3) var(--ease);
}
.progress-log {
  max-height: 132px; overflow-y: auto; padding: var(--sp-2);
  background: var(--background); border: 1px solid var(--border); border-radius: var(--r-sm);
}
.progress-line { display: flex; gap: var(--sp-2); font-family: var(--font-mono); font-size: var(--fs-footnote); line-height: 1.65; }
.progress-line-time { flex: 0 0 58px; color: var(--text-3); }
.progress-line-msg { color: var(--text-2); word-break: break-word; }
.progress-line.success .progress-line-msg { color: var(--ok); }
.progress-line.error .progress-line-msg { color: var(--danger); }
.progress-line.warning .progress-line-msg { color: var(--warn); }

/* ── 完成横幅 ── */
.done-banner { background: var(--ok-soft); border-color: var(--ok-line); }
.done-inner { display: flex; align-items: center; gap: var(--sp-2); padding: var(--sp-3) var(--sp-4); }
.done-ic { display: flex; align-items: center; }
.done-ic svg { width: 17px; height: 17px; stroke: var(--ok); fill: none; stroke-width: 1.9; }
.done-text { flex: 1; font-size: var(--fs-callout); font-weight: 600; color: var(--text); }

/* ── 内容预览 ── */
.preview-text {
  margin: var(--sp-2) 0;
  font-size: var(--fs-callout);
  line-height: 1.6;
  color: var(--text-2);
  max-height: 132px;
  overflow-y: auto;
}
.preview-imgs { display: flex; flex-wrap: wrap; gap: var(--sp-2); padding-bottom: var(--sp-1); }
.preview-img {
  width: 78px; height: 78px; object-fit: cover;
  border-radius: var(--r-sm); border: 1px solid var(--border);
}

/* ── 失败红条 ── */
.alert-bar {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  padding: var(--sp-2) var(--sp-3);
  border-radius: var(--r-sm);
  font-size: var(--fs-callout);
}
.alert-bar.danger {
  background: var(--danger-soft);
  border: 1px solid var(--danger-line);
  color: var(--text);
}
.alert-bar .ab-ic { display: flex; flex: 0 0 16px; }
.alert-bar .ab-ic svg { width: 16px; height: 16px; stroke: var(--danger); fill: none; }
.alert-bar .ab-body { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.alert-bar .ab-title { font-weight: 600; color: var(--danger); }
.alert-bar .ab-text {
  color: var(--text-2);
  font-family: var(--font-mono);
  font-size: var(--fs-footnote);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 720px;
}

/* 顶栏里当按钮用的 router-link */
a.x-btn,
a.x-mini { text-decoration: none; }

/* ── 任务表（时间靠左 · 状态靠右）──
   ⚠️ 表头背景色 / 表头内边距 / 行高 / 行 hover 全部由全局
   `.x-card thead th`、`.x-card tbody td`、`.x-card tbody tr:hover` 提供，
   这里只写列宽和单元格内的小元素。 */
table.plan,
table.runs { width: 100%; }

.c-time { width: 104px; white-space: nowrap; }
.c-time b { color: var(--text); font-weight: 600; font-variant-numeric: tabular-nums; }
.c-time .day {
  display: inline-block;
  font-size: var(--fs-footnote);
  padding: 0 5px;
  margin-right: var(--sp-1);
  border-radius: var(--r-sm);
  color: var(--warn);
  background: var(--warn-soft);
  vertical-align: 1px;
}
.c-task { min-width: 0; }
table.plan .c-task,
table.runs .c-task { color: var(--text); }
.c-acc { width: 26%; color: var(--text-2); }
.c-state { width: 190px; text-align: right; white-space: nowrap; }
.c-state .x-tag { vertical-align: middle; }
.c-state .fin { margin-left: var(--sp-1); font-size: var(--fs-footnote); color: var(--text-3); }
.c-accs { width: auto; min-width: 168px; white-space: normal; }

table.plan .dim,
table.runs .dim { color: var(--text-3); }

/* 连续失败标：紧跟任务名，别让它把「时间/账号」列挤窄 */
table.plan .streak-tag,
table.runs .streak-tag { margin-left: var(--sp-1); height: 18px; font-size: var(--fs-footnote); padding: 0 6px; vertical-align: 1px; }

/* 下一条要跑的那行：极淡的主色底，不抢状态徽章 */
table.plan tr.next td { background: var(--brand-soft); }
table.plan tr.done-row td { color: var(--text-2); }

/* 日期分隔行（「今天 · 3 轮」「今天已经跑完的 N 条」）：内嵌块观感，不加表头底色逻辑 */
table.plan tr.sep td,
table.runs tr.sep td {
  padding: var(--sp-3) var(--sp-3) var(--sp-1);
  background: var(--surface);
  border-bottom: 1px solid var(--border);
  font-size: var(--fs-footnote);
  color: var(--text-3);
  letter-spacing: var(--tr-footnote);
}

table.runs tr.run-row { cursor: pointer; }
table.runs tr.run-row.open td { background: var(--brand-soft); }
tr.run-detail td { background: var(--surface-2); }
.rd-list { display: flex; flex-direction: column; gap: 3px; }
.rd-row { display: flex; align-items: baseline; gap: var(--sp-1); font-size: var(--fs-footnote); }
.rd-row .acc-chip { flex: none; }
.rd-text { color: var(--text-2); white-space: normal; word-break: break-all; }
.rd-empty,
.rd-reason { font-size: var(--fs-footnote); color: var(--text-3); }
.rd-reason { margin-top: var(--sp-1); }

/* 逐号小圆牌：只用状态色，不做装饰 */
.acc-chip {
  display: inline-block;
  min-width: 22px;
  text-align: center;
  padding: 1px 5px;
  margin-right: 4px;
  border-radius: var(--r-pill);
  font-size: var(--fs-footnote);
  font-variant-numeric: tabular-nums;
  border: 1px solid currentColor;
}
.acc-chip.lv-ok { color: var(--ok); background: var(--ok-soft); }
.acc-chip.lv-warn { color: var(--warn); background: var(--warn-soft); }
.acc-chip.lv-error { color: var(--danger); background: var(--danger-soft); }
/* 计划里有、这一轮却没有结论的号：虚线灰牌，别让用户以为"没让它跑" */
.acc-chip.lv-none { color: var(--text-3); background: transparent; border-style: dashed; opacity: 0.85; }
/* 预检跳过的号（明确没让它跑）比"缺号"（该跑却没结论）更弱一档 */
.acc-chip.is-skip { color: var(--text-3); border-style: dotted; opacity: 0.55; }

.plan-more { padding: var(--sp-2) var(--sp-3) var(--sp-3); font-size: var(--fs-footnote); color: var(--text-3); }
/* 表脚：折叠/展开按钮 + 一行说明 */
.runs-foot {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--sp-2);
  padding: var(--sp-2) var(--sp-3) var(--sp-3);
  font-size: var(--fs-footnote);
  color: var(--text-3);
}
.runs-foot .x-mini { flex: 0 0 auto; }

.runs-scroll { overflow-x: auto; }

/* ── 发布确认卡 ── */
.pub-mask {
  position: fixed;
  inset: 0;
  z-index: 60;
  display: flex;
  align-items: center;
  justify-content: center;
  background: color-mix(in srgb, var(--background) 78%, transparent);
}
.pub-dialog { width: 400px; max-width: calc(100vw - 40px); }
.pub-row { display: flex; gap: var(--sp-2); font-size: var(--fs-callout); }
.pub-row + .pub-row { margin-top: var(--sp-2); }
.pub-k { width: 34px; flex: none; color: var(--text-3); }
.pub-v { color: var(--text-2); }
.pub-v b { color: var(--text); font-weight: 600; }
.pub-warn { color: var(--warn); font-style: normal; margin-left: 4px; }
.pub-tip { margin-top: var(--sp-3); }

/* ── 后台模式开关（首页顶栏）──
   必须显式 row + nowrap：.x-head 是 flex 容器，label 里的 span/div 会被当成
   flex item 竖着排。 */
.bgmode {
  display: flex;
  flex-direction: row;
  flex-wrap: nowrap;
  align-items: center;
  gap: var(--sp-2);
  flex: 0 0 auto;
  white-space: nowrap;
  padding: 4px var(--sp-2);
  border-radius: var(--r-sm);
  background: transparent;
  border: 1px solid var(--border);
  cursor: pointer;
  user-select: none;
  line-height: 1;
  transition: border-color var(--dur-1) var(--ease);
}
.bgmode > span,
.bgmode > div { flex: 0 0 auto; }
.bgmode:hover { border-color: var(--border-strong); }
.bgmode-label { font-size: var(--fs-subhead); color: var(--text-3); }
/* 哪一侧亮 = 哪一侧正在生效（开着亮「后台模式」，关着亮「窗口正常显示」）。
   纯色，不做流光动画。 */
.bgmode-label.lit,
.bgmode-hint.lit { color: var(--ok); font-weight: 600; }
.bgmode .x-switch { transform: scale(1); }
.bgmode-hint { font-size: var(--fs-footnote); color: var(--text-3); }

/* 滑块里的方向箭头：左 = 窗口被收到屏幕外；右 = 窗口在屏幕上。
   方向由 path 的 d 直接切换（不靠 CSS rotate —— Electron 里对 svg 子元素的
   transform:rotate 实测不生效）。 */
.bgmode-switch i { display: flex; align-items: center; justify-content: center; }
.bgmode-arrow {
  width: 9px;
  height: 9px;
  fill: none;
  stroke: var(--ok);
  stroke-width: 1.6;
  stroke-linecap: round;
  stroke-linejoin: round;
  transition: stroke var(--dur-1) var(--ease);
}
.bgmode-switch.on .bgmode-arrow { stroke: var(--brand-3); }

/* ───────── 窄窗口适配 ─────────
   老板经常把窗口缩到最小（最小 900×600）。表格列优先级：
   任务 → 状态 → 时间 → 账号 → 逐号，宽度不够时先让掉账号列。 */
@container (max-width: 720px) {
  /* 账号列和逐号列里的号名重复：卡片窄时让给逐号（那里还带成败色） */
  table.plan .c-acc,
  table.runs .c-acc { display: none; }
  .c-time { width: 68px; }
  /* 时长/结束时间在小屏是噪音；点开那一行，展开区里有完整信息 */
  .c-time .dim,
  .c-state .fin { display: none; }
  .c-state { width: auto; min-width: 92px; }
  .acc-chip { min-width: 0; padding: 1px 4px; margin-right: 3px; }
  .adv-hint { display: none; }
}

@container (max-width: 560px) {
  /* 任务名是唯一必须整句读的列，卡片更窄时允许折行，不许省略号 */
  table.plan .c-task,
  table.runs .c-task { white-space: normal; }
  tr.run-detail td { padding-left: var(--sp-2); }
}

@media (max-width: 1000px) {
  .stats-row { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .x-field.gen-row { grid-template-columns: 104px minmax(0, 1fr); }
  .x-field.gen-row > .x-actions { grid-column: 2; justify-content: flex-start; }
  .x-field.req-field { grid-template-columns: 104px minmax(0, 1fr); }
}

@media (max-width: 820px) {
  .x-field.gen-row,
  .x-field.req-field { grid-template-columns: minmax(0, 1fr); gap: var(--sp-1); }
  .x-field.gen-row > .x-actions { grid-column: auto; }
  .adv-hint { display: none; }
}
</style>
