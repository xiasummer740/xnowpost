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
        放最右边（x-spacer 之后），不挤标题。
      -->
      <!-- 整块都能点（2026-11-15 实测：@click 只挂在 .x-switch 上时，点文字/空白没反应） -->
      <label
        class="bgmode"
        :title="bgMode ? '跑任务时浏览器窗口在屏幕外，不影响你用电脑' : '跑任务时浏览器窗口正常显示在屏幕上'"
        @click.prevent="toggleBgMode()"
      >
        <span class="bgmode-label">后台模式</span>
        <div
          class="x-switch"
          :class="{ on: bgMode }"
          role="switch"
          :aria-checked="bgMode"
        ><i></i></div>
        <span class="bgmode-hint">{{ bgBusy ? '切换中…' : (bgMode ? '窗口在屏幕外' : '窗口正常显示') }}</span>
      </label>
    </div>

    <!-- ===== 环境体检（2026-12-01）=====
         缺内核 / 缺 ffmpeg 时在首页就说清楚，别等用户点「一键添加」才看到一句红字。
         全部通过时这块不显示，不占地方。 -->
    <div v-if="healthBad.length" class="health-card">
      <div class="hc-head">
        <b>开跑之前，这 {{ healthBad.length }} 样还没准备好</b>
        <span class="x-spacer"></span>
        <button class="hc-btn" :disabled="!!healthBusy" @click="runHealth">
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
        <button class="hc-btn primary" :disabled="!!healthBusy" @click="startKernelNow">
          {{ healthBusy === 'start' ? '正在启动内核…（最多 90 秒）' : '启动浏览器内核' }}
        </button>
        <span v-if="healthError" class="hc-err">{{ healthError }}</span>
      </div>
    </div>

    <!-- ===== 运行进度（2026-12-01 加：老板要「大概还要多久」）=====
         定时/批量任务跑起来时，首页顶部就能看到跑到第几个号、还要多久。
         引擎自己跑单次生成的进度不在这（那个在下面的 progress-box）。
         数据由主进程从调度日志算出，见 main.js 的 schedule:progress → batch。 -->
    <div v-if="runProgress && runProgress.active && runProgress.batch" class="run-card">
      <div class="rc-line">
        <span class="spin"></span>
        <b class="rc-title">{{ runProgress.current && runProgress.current.label ? runProgress.current.label : '批量任务进行中' }}</b>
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

    <!-- ===== 状态条 ===== -->
    <div class="x-tip status-strip" :class="{ warn: !store.status.configured || !!planStreakWorst }">
      <span class="x-dot" :class="statusTone"></span>
      <span class="status-text">{{ statusText }}</span>
      <span class="status-badges">
        <span v-if="store.status.running" class="x-tag brand">引擎运行中</span>
        <span v-else-if="store.status.schedulerActive" class="x-tag warn">调度器执行中</span>
        <span v-else class="x-tag mute">空闲</span>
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

    <!-- ===== 任务表（用户 2026-10-23：「首页能不能加个任务表，这样看得比较清楚」） ===== -->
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
              {{ r.label }}<span v-if="r.durationText" class="dim"> · {{ r.durationText }}</span>
              <span
                v-if="r.streak && r.streak.count >= 2"
                class="x-tag danger streak-tag"
                :title="(r.streak.reason || '最近几轮都没成') + (r.streak.at ? '（最后一次 ' + r.streak.at + '）' : '') + (r.streak.enabled === false ? '｜该任务已停用，不会再自动跑' : '')"
              >连续失败 {{ r.streak.count }} 轮{{ r.streak.enabled === false ? ' · 已停用' : '' }}</span>
            </td>
            <td class="c-acc" :title="r.accounts.join(',')">{{ r.accountsText }}</td>
            <td class="c-state"><span class="x-tag" :class="planTagClass(r)">{{ planTagText(r) }}</span></td>
          </tr>

          <template v-if="showDonePlan">
            <tr class="sep">
              <td colspan="4">今天已经跑完的 {{ plan.done.length }} 条</td>
            </tr>
            <tr v-for="r in plan.done" :key="'d' + r.id + '-' + r.time" :class="['st-' + r.status, 'done-row']">
              <td class="c-time"><b>{{ r.time }}</b></td>
              <td class="c-task">
                {{ r.label }}<span v-if="r.durationText" class="dim"> · {{ r.durationText }}</span>
              <span
                v-if="r.streak && r.streak.count >= 2"
                class="x-tag danger streak-tag"
                :title="(r.streak.reason || '最近几轮都没成') + (r.streak.at ? '（最后一次 ' + r.streak.at + '）' : '') + (r.streak.enabled === false ? '｜该任务已停用，不会再自动跑' : '')"
              >连续失败 {{ r.streak.count }} 轮{{ r.streak.enabled === false ? ' · 已停用' : '' }}</span>
              </td>
              <td class="c-acc" :title="r.accounts.join(',')">{{ r.accountsText }}</td>
              <td class="c-state">
                <span class="x-tag" :class="planTagClass(r)">{{ planTagText(r) }}</span>
                <span v-if="r.finishedAt" class="fin">{{ r.finishedAt }} 结束</span>
              </td>
            </tr>
          </template>
        </tbody>
      </table>
      <div v-if="planHiddenUp > 0" class="plan-more">
        接下来还有 {{ planHiddenUp }} 条没显示（点右上「接下来全部」）
      </div>
      <div v-else-if="!plan.done.length" class="plan-more">今天还没有跑过的记录。</div>
    </div>

    <!-- 未配置引导 -->
    <div v-if="!store.status.configured" class="x-card">
      <div class="x-card-head">
        <span class="x-ic">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 3.2 14.4 9l6.3.5-4.8 4.1 1.5 6.2L12 16.6 6.6 19.8l1.5-6.2L3.3 9.5 9.6 9z" />
          </svg>
        </span>
        <h2>欢迎使用 XNOWPost</h2>
        <span class="x-hint">还差一步就能开始生成</span>
        <div class="x-spacer"></div>
        <router-link to="/config" class="x-btn primary">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M5 12h14M13 6l6 6-6 6" />
          </svg>
          <span>去配置页填写</span>
        </router-link>
      </div>
      <div class="x-card-body">
        <div class="x-tip warn">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="12" cy="12" r="9" />
            <path d="M12 7.5v5.5M12 16.5h.01" />
          </svg>
          <span>
            需要先配置 API Key 才能开始生成内容：<br />
            <b>DeepSeek</b> — AI 生成文案（注册送额度）<br />
            <b>硅基流动</b> — AI 生成图片（注册送 14 元）<br />
            <b>Telegram Bot</b> — 可选，推送到频道
          </span>
        </div>
      </div>
    </div>

    <!-- 已完成任务（2026-11-01 用户要求：这块原来是「待发布内容」，换成跑完的轮次 + 逐号成败） -->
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

      <table v-if="runsShown.length" class="runs">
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
            <!-- ⚠️ 明细行必须写在 r 的作用域里：以前它挂在 v-for 外面，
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
                <td class="c-acc">{{ runAccountsText(r) }}</td>
                <td class="c-state">
                  <span class="x-tag" :class="runTagClass(r)">{{ runTagText(r) }}</span>
                </td>
                <td class="c-accs">
                  <span
                    v-for="a in r.chips || []"
                    :key="a.env"
                    class="acc-chip"
                    :class="'lv-' + a.level"
                    :title="a.text"
                  >{{ String(a.env).replace('TK', '') }}</span>
                  <span v-if="!(r.chips || []).length" class="dim">这轮没记逐号结论</span>                </td>
              </tr>
              <tr v-if="expandedRun === r.file" class="run-detail">
                <td colspan="5">
                  <div v-if="(r.chips || []).length" class="rd-list">
                    <div v-for="a in r.chips" :key="a.env" class="rd-row">
                      <span class="acc-chip" :class="'lv-' + a.level" :title="a.text">{{ a.env }}</span>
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
                  <div v-if="r.reason" class="rd-reason">本轮结论：{{ r.reason }}</div>
                </td>
              </tr>
            </template>
          </template>
        </tbody>
      </table>
      <div v-else class="plan-more">最近 7 天还没有跑完的轮次。</div>
      <div v-if="runsShown.length" class="runs-foot">
        <!-- 折叠/展开：默认只渲染最近 3 轮（最近 7 天常有 30+ 轮，全铺开就是好几屏）。
             数量全是动态的，别写死；展开才渲染剩下的轮次。 -->
        <button v-if="runsHiddenCount" class="x-mini" @click="showAllRuns = true">
          展开全部 {{ runsShown.length }} 轮 ▾
        </button>
        <button v-else-if="showAllRuns && runsCollapsible" class="x-mini" @click="showAllRuns = false">
          收起 ▴
        </button>
        <span>点任意一行看这一轮每个号的结论；只保留最近 7 天（7 天前的记录会自动清掉）。</span>
      </div>
    </div>

    <!-- 发布确认：账号发错撤不回来，所以点完按钮先看一眼"发到哪个号、几条" -->
    <div v-if="publishConfirm" class="pub-mask" @click.self="publishConfirm = false">
      <div class="pub-dialog">
        <div class="pub-dialog-head">
          <span class="x-ic">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <path d="M21 4 11.6 20.4l-2.1-6.9L2.6 11.4z" />
              <path d="m9.5 13.5 4.2-4.2" />
            </svg>
          </span>
          <span>确认发布</span>
        </div>
        <div class="pub-dialog-body">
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
          <div class="x-tip pub-tip">
            发出去就撤不回来了。要发到别的号，关掉这张卡到「配置 → 账号」里换默认账号。
          </div>
        </div>
        <div class="pub-dialog-foot">
          <button class="x-btn" @click="publishConfirm = false" :disabled="publishing">取消</button>
          <button class="x-btn primary" @click="confirmPublish" :disabled="publishing">
            {{ publishing ? '发布中…' : `发到 ${publishTargetLabel}` }}
          </button>
        </div>
      </div>
    </div>

    <!-- 内容生成：本次生成的临时参数，不动持久设置；整张卡片就是截图拖拽区 -->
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
        <span v-if="gen.images.length" class="x-tag brand">截图 {{ gen.images.length }} 张</span>
      </div>
      <div class="x-card-body">
        <!-- 主题 / 批量（仅已配置且空闲时可填） -->
        <!-- 主题只在这里填一次，下面「立即生成 / 仅视频 / 仅图文」三个按钮都会带上它。
             以前这里另有一个「生成」按钮，只它认主题、另外三个按钮把主题丢掉（P0 级隐性 bug）。 -->
        <template v-if="store.status.configured && !store.status.running && !store.status.schedulerActive">
          <!-- 我的要求（2026-12-01 老板口径）
               要求本身必须用户看得见、能改；改坏了能一键恢复；清空不许空跑。
               上面一句话 = 用户自己写的；下面「完整要求」= AI 按那句话 + 出厂要求翻出来的，
               真正进模型的是下面这份，所以两台电脑粘同一份 → 出一样的片子。 -->
          <div class="x-field gen-row req-field">
            <span class="x-label">
              <b>我的要求</b>
              <span v-if="req.isDefault" class="x-tag mute">出厂默认</span>
              <span v-else class="x-tag warn">已改动</span>
            </span>
            <div class="stack">
              <textarea
                v-model="req.brief"
                class="x-textarea"
                rows="2"
                placeholder="用一句话说你想做什么样的视频，比如：帮我推播放量，话说狠一点，别太假"
                :disabled="req.translating"
              ></textarea>
              <div class="req-actions">
                <button class="x-btn" @click="translateReq" :disabled="req.translating || !req.brief.trim()">
                  <span>{{ req.translating ? '翻译中…' : 'AI 翻译成完整要求' }}</span>
                </button>
                <button class="x-btn" @click="req.expanded = !req.expanded">
                  <span>{{ req.expanded ? '收起完整要求' : '查看完整要求' }}</span>
                </button>
                <button class="x-btn" @click="resetReq" :disabled="req.isDefault && !!req.text.trim()">
                  <span>恢复默认</span>
                </button>
                <span class="res-line">{{ req.text ? req.text.length + ' 字' : '⚠️ 未填写' }}</span>
              </div>
              <textarea
                v-if="req.expanded"
                v-model="req.text"
                class="x-textarea req-full"
                rows="14"
                @blur="saveReq"
              ></textarea>
              <span v-if="req.expanded" class="res-line">这份就是真正发给 AI 的要求，可以直接改；改完点一下别处就保存了</span>
              <span v-if="req.error" class="req-error">⚠️ {{ req.error }}</span>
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
              <button class="x-btn" :class="{ on: batchMode }" @click="batchMode = !batchMode">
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
              <optgroup label="海外市场（TikTok/IG/YT 涨粉 · VPN · 代理）">
                <option value="growth_tips">涨粉服务 · 运营干货</option>
                <option value="price_hook">涨粉服务 · 价格引爆</option>
                <option value="social_proof">涨粉服务 · 信任背书</option>
                <option value="agent_recruit">代理招募 · 海外分销</option>
                <option value="multi_platform">矩阵攻略 · 多平台</option>
                <option value="vpn_promo">VPN 网络服务</option>
              </optgroup>
              <optgroup label="国内市场（短视频投放 &amp; 互动数据）">
                <option value="ad_delivery">投放服务 · 播放与互动数据</option>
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
              <button class="x-btn" @click="runBatch" :disabled="!batchTopics.trim()">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                  <path d="m8 5 11 7-11 7z" />
                </svg>
                <span>批量生成 ({{ topicCount }})</span>
              </button>
              <button class="x-btn" @click="batchMode = false"><span>取消</span></button>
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

        <!-- 配音语言 -->
        <div class="x-field">
          <span class="x-label"><b>配音</b></span>
          <div class="seg">
            <button class="seg-btn" :class="{ active: gen.voiceLang === 'zh' }" @click="gen.voiceLang = 'zh'">中文</button>
            <button class="seg-btn" :class="{ active: gen.voiceLang === 'en' }" @click="gen.voiceLang = 'en'">English</button>
            <button class="seg-btn" :class="{ active: gen.voiceLang === 'auto' }" @click="gen.voiceLang = 'auto'">跟随设置</button>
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
            <button class="x-btn" @click="pickShots" :disabled="store.status.running">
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

        <!-- 主操作：同一行 .x-btn，只有「立即生成」是主按钮 -->
        <!-- 2026-10-29 用户口径：「视频+图文和仅图文可以不需要」——
             原来这里有三个按钮（立即生成=1视频+1图文 / 仅视频 / 仅图文），
             去掉图文之后前两个其实是同一个动作，所以合并成一个「立即生成」（= 只出视频）。 -->
        <div class="gen-actions">
          <button class="x-btn primary" @click="runAuto" :disabled="store.status.running || !store.status.configured">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <path d="M13.5 3 5.5 13.5H11l-.7 7.5L18.5 10H13z" />
            </svg>
            <span>立即生成（1 条视频）</span>
          </button>
          <!-- 「采集」不在这张卡里：它属于数据，不属于生成。入口统一在「定时 → 采集面板」。 -->
        </div>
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

    <!-- 内容预览 -->
    <div v-if="previewData" class="x-card">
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

const store = useAppStore();

// ===== 运行进度（2026-12-01）=====
// 定时/批量任务由调度器在另一个进程跑，引擎自己的 running 状态看不到它的进度，
// 所以单独拉 schedule:progress —— 主进程读调度日志算好「第几个号 / 还要多久」。
const runProgress = ref(null);
let runProgressTimer = null;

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
const healthBad = computed(() => ((health.value && health.value.items) || []).filter((i) => !i.ok));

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
    if (kernelRed && retry < 3) {
      setTimeout(() => { if (!healthBusy.value) runHealth(retry + 1); }, 3000);
    }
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
    case 'interrupted': return '被中断（应用重启）';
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
  return '定时页还没有启用的闹钟';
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
      runs.value = list.map((r) => {
        const { rows, missing, empty } = mergePlannedAccounts(r.accounts || [], r.planned || []);
        return { ...r, chips: rows, missing, chipsEmpty: empty };
      });
    }
  } catch (_) {
    /* 记录读不到就保持上一张表：轮次跑完会自己刷新 */
  }
}

/** 这一轮整体算成功/部分成功/失败 —— 先看记录结论，再看逐号（逐号里有错就一定不是全成功） */
function runLevel(r) {
  const accs = r.accounts || [];
  const bad = accs.filter((a) => a.level === 'error').length;
  const warn = accs.filter((a) => a.level === 'warn').length;
  // interrupted（2026-11-15）：应用被关/重启把这一轮打断了 —— 既不是成功，也不是任务失败，
  // 不该染成红色吓人；归到 partial（黄色），文案单独说清楚。
  if (r.result === 'interrupted') return 'partial';
  if (r.result === 'failed' || r.result === 'timeout' || r.result === 'unconfirmed') return 'bad';
  if (bad) return accs.length > bad ? 'partial' : 'bad';
  if (warn || r.result === 'partial' || r.result === 'insufficient') return 'partial';
  return 'ok';
}
function runTagText(r) {
  const lv = runLevel(r);
  const accs = r.accounts || [];
  const bad = accs.filter((a) => a.level === 'error').length;
  if (r.result === 'interrupted') return '被中断（应用重启）';
  /**
   * 一条逐号结论都没有时，不许说「全部成功」（2026-11-18）。
   * 结果码是 ok 只证明**进程退得干净**，不证明每个号都成 —— 而同一行的「账号」列
   * 会同时写着「N 个号 · 没记逐号结论」，用户只能二选一信一个。
   * 没有证据就说没有证据，绿牌（lv=ok）保留。
   */
  if (lv === 'ok' && r.chipsEmpty) return '已完成 · 无逐号证据';
  if (lv === 'ok') return '全部成功';
  if (lv === 'partial') return bad ? `${bad} 个没成` : '部分完成';
  if (r.result === 'timeout') return '超时';
  if (r.result === 'unconfirmed') return '未确认';
  if (r.result === 'insufficient') return '数据不足';
  return '失败';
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
    return perAccount ? `${total} 个号 · 没记逐号结论` : '仅生成';
  }
  const miss = Array.isArray(r.missing) ? r.missing.length : 0;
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
  loadBgMode();      // 后台模式开关初值（从配置读，读不到按"开"）
  loadReq();         // 「我的要求」当前生效内容（出厂默认 / 用户改过的）
  // 运行进度 5 秒拉一次：调度器日志是实时写的，5 秒够跟上又不会太费
  refreshRunProgress();
  runProgressTimer = setInterval(() => {
    if (!document.hidden) refreshRunProgress();
  }, 5000);
  refreshPlan();
  planTimer = setInterval(refreshPlan, 30000);
  runHealth();       // 首启体检：缺内核/缺 ffmpeg 首页就说，不等用户踩坑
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
  window.removeEventListener('paste', onPaste);
});

// Ctrl+V 粘贴截图：只在有图片内容时生效，普通文字粘贴不受影响
window.addEventListener('paste', onPaste);
</script>

<style scoped>
/* ===== 环境体检卡片（2026-12-01）===== */
.health-card {
  border: 1px solid rgba(255, 165, 0, 0.38);
  background: rgba(255, 165, 0, 0.07);
  border-radius: 8px;
  padding: 12px 14px;
  margin: 10px 0 14px;
}
.hc-head { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; font-size: 14px; }
.hc-list { margin: 0 0 10px; padding-left: 18px; font-size: 13px; line-height: 1.95; }
.hc-label { font-weight: 600; margin-right: 8px; }
.hc-detail { color: #b9b9b9; margin-right: 8px; word-break: break-all; }
.hc-hint { color: #7fb3ff; }
.hc-actions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.hc-btn {
  padding: 4px 10px; font-size: 12px; border-radius: 6px; cursor: pointer;
  border: 1px solid rgba(255, 255, 255, 0.22); background: rgba(255, 255, 255, 0.06); color: inherit;
}
.hc-btn:hover:not(:disabled) { background: rgba(255, 255, 255, 0.13); }
.hc-btn:disabled { opacity: 0.55; cursor: default; }
.hc-btn.primary { border-color: rgba(90, 160, 255, 0.6); background: rgba(90, 160, 255, 0.16); }
.hc-err { color: #ff7b7b; font-size: 12px; }

/* ===== 运行进度卡（定时/批量任务，2026-12-01）=====
   跟环境体检卡同一套骨架（边框 + 淡底 + 8px 圆角），换成蓝色系表示"正在跑"，
   这样首页上两张卡并排也不打架。 */
.run-card {
  border: 1px solid rgba(90, 160, 255, 0.38);
  background: rgba(90, 160, 255, 0.07);
  border-radius: 8px;
  padding: 7px 14px 8px;
  margin: 8px 0 10px;
}
/* 单行 + 4px 细条，整张卡约 41px 高（老板要的「1/3 高度」）。
   只留三样：跑到第几个号、百分比、还要多久 —— 其余信息挪去日志里看。 */
.rc-line { display: flex; align-items: center; gap: 7px; font-size: 13px; line-height: 18px; }
.rc-title { font-weight: 600; word-break: break-all; }
.rc-eta { font-weight: 600; color: #ffc061; white-space: nowrap; }
.rc-pct { font-weight: 600; color: #7fb3ff; }
.rc-dim { color: #9a9a9a; white-space: nowrap; }
.rc-sep { opacity: 0.45; }
/* 自己撑开：.x-spacer 只在 .x-head / .x-card-head 下有 flex:1，这张卡两个都不是 */
.rc-grow { flex: 1; }
.rc-bar {
  margin-top: 5px; height: 4px; border-radius: 99px;
  background: rgba(255, 255, 255, 0.09); overflow: hidden;
}
.rc-fill {
  height: 100%; border-radius: 99px;
  background: linear-gradient(90deg, #5aa0ff, #a855f7);
  transition: width 0.6s ease;
}
/* ── 页面骨架 ── */
.dashboard-page { display: flex; flex-direction: column; gap: 14px; }

/* ── 失败红条（P0-3）── */
.alert-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border-radius: var(--r-sm);
  font-size: 12.5px;
}
.alert-bar.danger {
  background: var(--danger-soft);
  border: 1px solid rgba(255, 77, 109, 0.3);
  color: var(--text-1);
}
.alert-bar .ab-ic { display: flex; flex: 0 0 16px; }
.alert-bar .ab-ic svg { width: 16px; height: 16px; stroke: var(--danger); fill: none; }
.alert-bar .ab-body { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.alert-bar .ab-title { font-weight: 600; color: var(--danger); }
.alert-bar .ab-text {
  color: var(--text-2);
  font-family: var(--font-mono);
  font-size: 11.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 720px;
}

/* 顶栏里当按钮用的 router-link */
a.x-btn { text-decoration: none; }

/* ── 状态条 ── */
.status-strip { align-items: center; }
.status-strip .x-dot { flex: 0 0 7px; }
.status-strip .x-dot.warn { animation: pulse 1.5s infinite; }
.status-text { flex: 1; min-width: 0; }
.status-badges { display: flex; align-items: center; flex-wrap: nowrap; gap: 6px; min-width: 0; }
.status-badges .x-tag.mute { font-family: var(--font-mono); }
@keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.4; } }

/* ── KPI 小卡（系统状态） ── */
.kpis { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; }
.kpi {
  background: var(--bg2);
  border: 1px solid var(--stroke);
  border-radius: var(--r-md);
  padding: 13px 15px;
  min-width: 0;
}
.kpi .k { display: flex; align-items: center; gap: 7px; font-size: 11.5px; color: var(--text-3); }
.kpi .v {
  display: flex; align-items: center; gap: 8px;
  margin-top: 6px; font-size: 20px; font-weight: 680; letter-spacing: 0.3px;
  color: var(--text); min-width: 0;
}
.kpi .v small {
  font-size: 11px; font-weight: 500; color: var(--text-3);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.kpi .v .x-tag { flex: 0 0 auto; }
.kpi.on .v { color: var(--ok); }
.kpi .v.err { color: var(--danger); }
.x-card-head .x-tag { flex: 0 0 auto; }

/* ── 字段行：操作列放宽（生成 / 批量、上传截图） ── */
.x-field.gen-row { grid-template-columns: 150px minmax(0, 1fr) 186px; }
.x-actions.act-col { flex-direction: column; align-items: stretch; }
.stack { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
.res-line { font-size: 11.5px; line-height: 1.5; color: var(--text-3); }

/* 我的要求（2026-12-01）：两列 —— 标签 + 内容，比 gen-row 少一列操作区 */
.x-field.req-field { grid-template-columns: 150px minmax(0, 1fr); align-items: start; }
.x-field.req-field > .x-label { padding-top: 7px; }
.req-actions { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.req-error { font-size: 12.5px; color: #ff6b6b; line-height: 1.5; }
.req-full {
  font-family: ui-monospace, SFMono-Regular, "Cascadia Mono", Consolas, monospace;
  font-size: 12px;
  line-height: 1.65;
  min-height: 220px;
}
.res-line.ok { color: var(--ok); }
.res-line .link { margin-left: 6px; color: var(--text-2); text-decoration: underline; cursor: pointer; }
.res-line .link:hover { color: var(--brand); }

/* ── 分段选择（配音语言） ── */
.seg {
  display: inline-flex;
  border: 1px solid var(--stroke-2);
  border-radius: var(--r-sm);
  overflow: hidden;
}
.seg-btn {
  height: 32px;
  padding: 0 14px;
  font-size: 12.5px;
  font-family: var(--font-ui);
  color: var(--text-2);
  background: transparent;
  border: 0;
  border-right: 1px solid var(--stroke);
  cursor: pointer;
  transition: background 0.16s, color 0.16s;
}
.seg-btn:last-child { border-right: 0; }
.seg-btn:hover { background: var(--bg3); color: var(--text); }
.seg-btn.active { background: var(--brand-soft); color: var(--brand); font-weight: 600; }

/* 批量开关的开启态 */
.x-btn.on { border-color: var(--brand); background: var(--brand-soft); color: var(--brand); }

/* 卡片底部提示条 + 主操作行 */
.drop-tip { margin-top: 10px; }
.drop-tip b { color: var(--text); font-weight: 600; }
.gen-actions {
  display: flex; flex-wrap: wrap; gap: 8px;
  margin-top: 12px; padding-top: 12px;
  border-top: 1px dashed var(--stroke);
}
/* 拖拽悬停：整张卡片高亮，给用户明确反馈 */
.gen-card.dragging { border-color: var(--brand); box-shadow: 0 0 0 3px var(--brand-soft); }
/* ── 进度（在生成卡片内） ── */
.x-btn.danger { border-color: var(--danger); background: var(--danger-soft); color: var(--danger); }
.spin {
  width: 13px; height: 13px; flex: 0 0 13px; border-radius: 50%;
  border: 2px solid var(--stroke-2); border-top-color: var(--brand-2);
  animation: spin 0.8s linear infinite;
}
@keyframes spin { to { transform: rotate(360deg); } }
.progress-box {
  margin: 8px 0 4px; padding: 12px;
  background: var(--bg1); border: 1px solid var(--stroke); border-radius: var(--r-sm);
}
.progress-top { display: flex; align-items: center; gap: 9px; margin-bottom: 10px; }
.progress-title { flex: 1; font-size: 13px; font-weight: 600; color: var(--text); }
.progress-step-label { font-size: 12.5px; color: var(--text-2); margin-bottom: 8px; }
.progress-bar { height: 6px; border-radius: 3px; background: var(--bg3); overflow: hidden; margin-bottom: 10px; }
.progress-fill { height: 100%; min-width: 2%; border-radius: 3px; background: var(--brand-grad); transition: width 0.5s ease; }
.progress-log {
  max-height: 132px; overflow-y: auto; padding: 8px 10px;
  background: var(--bg0); border: 1px solid var(--stroke); border-radius: var(--r-sm);
}
.progress-line { display: flex; gap: 10px; font-family: var(--font-mono); font-size: 11px; line-height: 1.65; }
.progress-line-time { flex: 0 0 62px; color: var(--text-3); }
.progress-line-msg { color: var(--text-2); word-break: break-word; }
.progress-line.success .progress-line-msg { color: var(--ok); }
.progress-line.error .progress-line-msg { color: var(--danger); }
.progress-line.warning .progress-line-msg { color: var(--warn); }

/* ── 完成横幅 ── */
.done-inner { display: flex; align-items: center; gap: 10px; padding: 12px 16px; }
.done-ic { display: flex; align-items: center; }
.done-ic svg { width: 17px; height: 17px; stroke: var(--ok); fill: none; stroke-width: 1.9; }
.done-text { flex: 1; font-size: 13px; font-weight: 600; color: var(--ok); }

/* ── 内容预览 ── */
.preview-text {
  margin: 10px 0 8px; font-size: 12.5px; line-height: 1.6;
  color: var(--text-2); max-height: 132px; overflow-y: auto;
}
.preview-imgs { display: flex; flex-wrap: wrap; gap: 8px; padding-bottom: 4px; }
.preview-img {
  width: 78px; height: 78px; object-fit: cover;
  border-radius: var(--r-sm); border: 1px solid var(--stroke);
}

/* ── 卡片底部工具行 / 提示条里的按钮 ── */
.card-foot { display: flex; justify-content: flex-end; gap: 8px; padding: 10px 16px 12px; border-top: 1px solid var(--stroke); }
.x-tip .x-mini { margin-left: auto; }
.x-tip b { color: var(--text); font-weight: 600; }

/* ── 最近费用 ── */
.cost-body { display: flex; flex-wrap: wrap; gap: 26px; padding: 12px 16px 14px; }
.cost-item { display: flex; flex-direction: column; gap: 3px; }
.cost-metric { font-size: 11px; color: var(--text-3); }
.cost-value { font-size: 15px; font-weight: 680; color: var(--text); font-family: var(--font-mono); }
.cost-total .cost-value { font-size: 17px; color: var(--brand); }

/* ── 采集数据概览 ── */
.plat-grid { display: flex; flex-wrap: wrap; gap: 8px; padding: 10px 0 4px; }
.plat-card {
  flex: 1 1 160px; min-width: 150px;
  background: var(--bg1); border: 1px solid var(--stroke);
  border-radius: var(--r-sm); padding: 10px 12px;
}
.plat-name { font-size: 12px; font-weight: 650; color: var(--text); margin-bottom: 6px; }
.plat-stats { display: flex; flex-wrap: wrap; gap: 4px 14px; }
.stat-item { display: flex; gap: 5px; font-size: 11px; }
.stat-label { color: var(--text-3); }
.stat-value { color: var(--text-2); font-weight: 600; font-family: var(--font-mono); }

/* ── 今日产出 ── */
.today-list { display: flex; flex-direction: column; gap: 8px; padding: 10px 0 4px; }
.item-card {
  display: flex; align-items: center; gap: 12px; padding: 10px;
  background: var(--bg1); border: 1px solid var(--stroke);
  border-radius: var(--r-sm); transition: background 0.16s, border-color 0.16s;
}
.item-card:hover { background: var(--bg3); border-color: var(--stroke-2); }
.item-thumb {
  width: 56px; height: 56px; flex: 0 0 56px; border-radius: var(--r-sm);
  overflow: hidden; background: var(--bg0);
  display: flex; align-items: center; justify-content: center;
}
.thumb-img { width: 100%; height: 100%; object-fit: cover; }
.thumb-ph { display: flex; align-items: center; justify-content: center; }
.thumb-ph svg { width: 20px; height: 20px; stroke: var(--text-3); fill: none; stroke-width: 1.7; }
.item-body { flex: 1; min-width: 0; }
.item-title { font-size: 13px; color: var(--text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.item-meta {
  display: flex; align-items: center; flex-wrap: wrap; gap: 6px;
  margin-top: 4px; font-size: 11.5px; color: var(--text-3);
}
.item-status.ok { color: var(--ok); }
.item-status.warn { color: var(--warn); }

/* 骨架屏：覆盖全局 style.css 的旧配色 */
.skeleton-card { background: var(--bg1); border: 1px solid var(--stroke); border-radius: var(--r-sm); }
.skeleton-thumb, .skeleton-line { background: var(--bg3); }
.x-empty svg { width: 26px; height: 26px; stroke: var(--text-3); fill: none; stroke-width: 1.6; }

/* ── 表格（待发布列表） ── */
table { width: 100%; border-collapse: collapse; font-size: 13px; }
thead th {
  text-align: left; font-size: 11.5px; font-weight: 600; color: var(--text-3);
  padding: 9px 16px; background: var(--bg1); border-bottom: 1px solid var(--stroke);
}
tbody td { padding: 9px 16px; border-bottom: 1px solid var(--stroke); vertical-align: middle; }
tbody tr:last-child td { border-bottom: 0; }
td.num { text-align: right; font-family: var(--font-mono); font-size: 11.5px; color: var(--text-3); }

/* 目标账号下拉：和「含旧会话」同一行，字号压低一点免得抢走按钮的视觉重心 */
.pub-target {
  display: flex;
  flex: none;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--text-2);
  white-space: nowrap;
}
.pub-target .x-select {
  height: 26px;
  min-width: 132px;
  font-size: 12px;
  padding: 0 8px;
}

/* 发布确认卡：账号发错撤不回来，所以在动手前把「发到谁、几条」摆出来 */
.pub-mask {
  position: fixed;
  inset: 0;
  z-index: 60;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(8, 10, 16, 0.55);
  backdrop-filter: blur(2px);
}
.pub-dialog {
  width: 380px;
  max-width: calc(100vw - 40px);
  background: var(--bg0);
  border: 1px solid var(--stroke);
  border-radius: var(--r);
  box-shadow: 0 18px 48px rgba(0, 0, 0, 0.45);
  overflow: hidden;
}
.pub-dialog-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px 16px;
  font-size: 13px;
  font-weight: 650;
  color: var(--text);
  border-bottom: 1px solid var(--stroke);
}
.pub-dialog-body { padding: 12px 16px; display: flex; flex-direction: column; gap: 9px; }
.pub-row { display: flex; gap: 10px; font-size: 12px; }
.pub-k { width: 34px; flex: none; color: var(--text-3); }
.pub-v { color: var(--text-2); }
.pub-v b { color: var(--text); font-weight: 650; }
.pub-warn { color: var(--warn); font-style: normal; margin-left: 4px; }
.pub-tip { margin-top: 2px; }
.pub-dialog-foot {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 10px 16px 12px;
  border-top: 1px solid var(--stroke);
  background: var(--bg1);
}

/* ── 日志区域（可折叠） ── */
.log-head { cursor: pointer; }
.log-container {
  border-top: 1px solid var(--stroke);
  padding: 10px 16px 12px;
  max-height: 420px;
  overflow-y: auto;
}
.log-container.collapsed { display: none; }
.log-line { display: flex; gap: 12px; font-family: var(--font-mono); font-size: 11.5px; line-height: 1.7; }
.log-time { flex: 0 0 142px; color: var(--text-3); }
.log-msg { color: var(--text-2); word-break: break-word; }
.log-line.success .log-msg { color: var(--ok); }
.log-line.error .log-msg { color: var(--danger); }
.log-line.warning .log-msg { color: var(--warn); }
/* ── 调度进度卡片 ── */
.sched-progress .x-card-body { padding-top: 12px; }
.sp-row {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 12.5px;
}
.sp-stage {
  display: flex;
  align-items: center;
  gap: 7px;
  color: var(--text);
}
.sp-stage b { font-weight: 640; }
.sp-stage.failed b { color: var(--danger); }
.sp-dir {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-3);
  background: var(--bg3);
  border-radius: 5px;
  padding: 1px 6px;
}
.sp-time { font-size: 11.5px; color: var(--text-3); }
.sp-time.mono { font-family: var(--font-mono); color: var(--text-2); }
.sp-bar {
  position: relative;
  height: 4px;
  border-radius: 3px;
  background: var(--bg3);
  overflow: hidden;
  margin: 10px 0 9px;
}
.sp-bar i {
  position: absolute;
  top: 0;
  left: 0;
  height: 100%;
  width: 38%;
  border-radius: 3px;
  background: linear-gradient(90deg, transparent, var(--brand-2), transparent);
  animation: sp-slide 1.5s ease-in-out infinite;
}
@keyframes sp-slide {
  0% { left: -40%; }
  100% { left: 100%; }
}
.sp-steps {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.sp-step {
  font-size: 11px;
  color: var(--text-3);
  border: 1px solid var(--stroke);
  background: var(--bg1);
  border-radius: 20px;
  padding: 2px 9px;
}
.sp-step.on {
  color: var(--text-2);
  border-color: var(--stroke-2);
}
.sp-step.cur {
  color: var(--brand);
  border-color: color-mix(in srgb, var(--brand) 50%, transparent);
  background: var(--brand-soft);
  font-weight: 640;
}
.sp-next { display: flex; flex-direction: column; gap: 6px; }
.sp-next-item {
  display: flex;
  align-items: center;
  gap: 9px;
  font-size: 12.5px;
  color: var(--text-2);
  padding: 6px 9px;
  border-radius: var(--r-sm);
  background: var(--bg1);
  border: 1px solid var(--stroke);
}
.sp-t {
  font-family: var(--font-mono);
  font-weight: 700;
  color: var(--text);
  font-size: 13px;
}
.sp-n { color: var(--text-2); }
.sp-in { font-size: 11.5px; color: var(--text-3); }
.sp-last { margin-top: 8px; font-size: 11.5px; color: var(--text-3); }
.sp-log {
  margin-top: 11px;
  padding: 9px 11px;
  border-radius: var(--r-sm);
  background: rgba(0, 0, 0, 0.28);
  border: 1px solid var(--stroke);
  font-family: var(--font-mono);
  font-size: 11px;
  line-height: 1.65;
  color: var(--text-3);
  overflow: hidden;
}
.sp-line {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.sp-line:last-child { color: var(--text-2); }
/* ── 首页任务表（2026-10-23 用户要求：首页能看清「待执行的任务」） ── */
table.plan { width: 100%; border-collapse: collapse; font-size: 12.5px; }
table.plan th {
  text-align: left; font-weight: 600; font-size: 11px; color: var(--text-3);
  padding: 0 8px 6px; border-bottom: 1px solid var(--stroke);
}
table.plan td {
  padding: 7px 8px; border-bottom: 1px solid var(--stroke);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
table.plan tr:last-child td { border-bottom: none; }
table.plan tr.next td { background: color-mix(in srgb, var(--brand) 6%, transparent); }
table.plan tr.done-row td { color: var(--text-3); }
table.plan tr.sep td {
  padding: 12px 8px 4px; font-size: 11px; color: var(--text-3);
  border-bottom: 1px solid var(--stroke); background: none;
}
.c-time { width: 96px; }
.c-time b { font-variant-numeric: tabular-nums; }
.c-time .day {
  font-size: 10px; padding: 0 4px; margin-right: 4px; border-radius: 3px;
  color: var(--warn); background: color-mix(in srgb, var(--warn) 14%, transparent);
}
.c-acc { width: 30%; color: var(--text-2); }
.c-state { width: 190px; text-align: right; }
.c-state .fin { margin-left: 6px; font-size: 10.5px; color: var(--text-3); }
table.plan .dim { color: var(--text-3); }
/* 连续失败标：紧跟任务名，别让它把「时间/账号」列挤窄 */
table.plan .streak-tag,
table.runs .streak-tag { margin-left: 6px; font-size: 10px; padding: 1px 5px; vertical-align: 1px; }
.plan-more { padding: 8px 10px 0; font-size: 11.5px; color: var(--text-3); }

/* ── 已完成任务（2026-11-01 替代「待发布内容」） ── */
table.runs { width: 100%; border-collapse: collapse; font-size: 12.5px; }
table.runs th {
  text-align: left; font-weight: 600; font-size: 11px; color: var(--text-3);
  padding: 0 8px 6px; border-bottom: 1px solid var(--stroke);
}
table.runs td {
  padding: 7px 8px; border-bottom: 1px solid var(--stroke);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
table.runs tr:last-child td { border-bottom: none; }
table.runs tr.sep td {
  padding: 12px 8px 4px; font-size: 11px; color: var(--text-3);
  border-bottom: 1px solid var(--stroke); background: none;
}
table.runs tr.run-row { cursor: pointer; }
table.runs tr.run-row:hover td { background: color-mix(in srgb, var(--brand) 5%, transparent); }
table.runs tr.run-row.open td { background: color-mix(in srgb, var(--brand) 8%, transparent); }
table.runs .dim { color: var(--text-3); }
.c-accs { width: 168px; }
/* 表脚：折叠/展开按钮 + 一行说明（折叠是首屏减负的主要手段，按钮不能被说明文字挤掉） */
.runs-foot {
  display: flex; align-items: center; flex-wrap: wrap; gap: 8px;
  padding: 8px 10px 2px; font-size: 11.5px; color: var(--text-3);
}
.runs-foot .x-mini { flex: 0 0 auto; }
/* 逐号小圆牌：只用状态色，别拿品牌色做装饰 */
.acc-chip {
  display: inline-block; min-width: 22px; text-align: center;
  padding: 1px 5px; margin-right: 4px; border-radius: 999px;
  font-size: 10.5px; font-variant-numeric: tabular-nums;
  border: 1px solid currentColor; opacity: .95;
}
.acc-chip.lv-ok { color: var(--ok); background: color-mix(in srgb, var(--ok) 12%, transparent); }
.acc-chip.lv-warn { color: var(--warn); background: color-mix(in srgb, var(--warn) 14%, transparent); }
.acc-chip.lv-error { color: var(--danger); background: color-mix(in srgb, var(--danger) 14%, transparent); }
/* 计划里有、这一轮却没有结论的号：虚线灰牌，别让用户以为"没让它跑" */
.acc-chip.lv-none { color: var(--text-3); background: transparent; border-style: dashed; opacity: .8; }
tr.run-detail td { padding: 6px 8px 10px 8px; background: color-mix(in srgb, var(--brand) 4%, transparent); }
.rd-list { display: flex; flex-direction: column; gap: 3px; }
.rd-row { display: flex; align-items: baseline; gap: 6px; font-size: 11.5px; }
.rd-row .acc-chip { flex: none; }
.rd-text { color: var(--text-2); white-space: normal; word-break: break-all; }
.rd-empty, .rd-reason { font-size: 11.5px; color: var(--text-3); }
.rd-reason { margin-top: 4px; }
/* ── 后台模式开关（首页顶栏，2026-11-15）── */
/* 必须显式 row + nowrap：.x-head 是 flex 容器，label 里的 span/div 会被当成
   flex item 竖着排（2026-11-15 真机截图：后台模式/开关/提示 各占了一行）。 */
.bgmode {
  display: flex;
  flex-direction: row;
  flex-wrap: nowrap;
  align-items: center;
  justify-content: flex-start;
  gap: 7px;
  flex: 0 0 auto;
  white-space: nowrap;
  margin-left: 14px;
  padding: 3px 10px 3px 8px;
  border-radius: 999px;
  background: var(--bg3);
  border: 1px solid var(--stroke);
  cursor: pointer;
  user-select: none;
  line-height: 1;
}
.bgmode > span,
.bgmode > div { flex: 0 0 auto; }
.bgmode:hover { border-color: var(--brand); }
.bgmode-label { font-size: 12px; color: var(--text-2); }
.bgmode .x-switch { transform: scale(0.82); }
.bgmode-hint { font-size: 11px; color: var(--text-3); }
</style>
