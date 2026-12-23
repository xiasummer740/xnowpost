<template>
  <div class="accounts-page">
    <!-- 标题栏 -->
    <div class="x-head">
      <h1>账号</h1>
      <span class="x-sub">
        {{ list.length }} 个账号 · 已登录 {{ loggedCount }} 个<template v-if="noEnvCount"> · <b class="bad-hint">{{ noEnvCount }} 个还没建环境</b></template><template v-if="needLoginCount"> · 需登录 {{ needLoginCount }} 个</template><template v-if="badStateCount"> · <b class="bad-hint">账号异常 {{ badStateCount }} 个</b></template><template v-if="needFixCount"> · <b class="bad-hint">待处理 {{ needFixCount }} 个</b></template>
      </span>
      <span class="x-spacer"></span>
      <button class="x-btn" :disabled="!hasIpc || busyAll || adding" @click="showNew = !showNew">
        <svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14" /></svg>
        {{ adding ? '正在新建…' : '新建账号' }}
      </button>
      <!-- 低频动作收进「更多」：导入（选平台 / 选文件 / 模板）、扫码加号、刷新状态、抓资料、健康体检、导出、显示密度 -->
      <details class="acc-more">
        <summary class="x-btn">更多</summary>
        <div class="acc-pop">
          <select
            v-model="importPlatform"
            class="x-select"
            :disabled="!hasIpc"
            title="这份账号文件是哪个平台的？决定号码分到哪个环境号段"
          >
            <option v-for="p in envPlatList" :key="p.key" :value="p.key">{{ p.emoji }} {{ p.name }}</option>
          </select>
          <button class="x-mini" :disabled="!hasIpc" @click="pickFile">
            <svg viewBox="0 0 24 24"><path d="M12 3v12" /><path d="m7 12 5 5 5-5" /><path d="M4 19h16" /></svg>
            {{ fileName || '导入账号文件' }}
          </button>
          <button class="x-mini" :disabled="!hasIpc" title="直接把账号文本粘贴进来，不用先存成文件" @click="openPaste">
            <svg viewBox="0 0 24 24"><rect x="8" y="3" width="8" height="4" rx="1" /><path d="M16 5h2a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h2" /><path d="M8 12h8M8 16h5" /></svg>
            粘贴账号文本
          </button>
          <button class="x-mini" :disabled="!hasIpc" title="生成一份标准格式的模板文件，照着它改就不会导错" @click="downloadTemplate">模板</button>
          <button class="x-mini" :disabled="!hasIpc" title="每次导入 / 粘贴的账号都按时间记着：什么时候、从哪来、导了哪几个号" @click="openImportLog">
            <svg viewBox="0 0 24 24"><path d="M12 7v5l3 2" /><circle cx="12" cy="12" r="9" /></svg>
            导入记录
          </button>
          <button class="x-mini" :disabled="!hasIpc || busyAll" @click="startQrLogin()">
            <svg viewBox="0 0 24 24">
              <rect x="3" y="3" width="7" height="7" /><rect x="14" y="3" width="7" height="7" />
              <rect x="3" y="14" width="7" height="7" /><path d="M14 14h3v3h-3zM20 14v3M14 20h6" />
            </svg>
            扫码加号
          </button>
          <span class="pop-sep"></span>
          <!-- 抓资料：勾了就只抓勾选的 -->
          <button
            class="x-mini"
            :disabled="!hasIpc || busyAll"
            :title="selected.length
              ? `只抓勾选的 ${selected.length} 个号`
              : `没勾选 = 抓全部（${list.length} 个号要 10 分钟以上）。建议先勾选，只抓你关心的那几个`"
            @click="syncProfiles()"
          >
            <svg viewBox="0 0 24 24"><path d="M3 12a9 9 0 0 1 15-6.7L21 8" /><path d="M21 3v5h-5" /><path d="M21 12a9 9 0 0 1-15 6.7L3 16" /><path d="M3 21v-5h5" /></svg>
            抓资料<template v-if="selected.length"> · {{ selected.length }}</template><template v-else>（全部）</template>
          </button>
          <button class="x-mini" :disabled="!hasIpc || !list.length || healthBusy" @click="openHealth()">
            <svg viewBox="0 0 24 24"><path d="M3 12h4l2 6 4-14 2 8h6" /></svg>
            {{ healthBusy ? '体检中…' : '健康体检' }}
          </button>
          <button
            class="x-mini"
            :disabled="!list.length"
            :title="selected.length
              ? `导出勾选的 ${selected.length} 个账号（含密码 / 邮箱 / 2FA，纯文本，自己收好）`
              : `没勾选 = 导出全部 ${list.length} 个账号`"
            @click="openExport()"
          >
            <svg viewBox="0 0 24 24"><path d="M12 3v11" /><path d="M8 10l4 4 4-4" /><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" /></svg>
            导出账号<template v-if="selected.length"> · {{ selected.length }}</template>
          </button>
        </div>
      </details>
      <!-- 刷新 / 精简：跟「导入账号」不是一件事，留在工具栏外面，别藏进「更多」（2026-12-20 入口收敛） -->
      <button class="x-mini" :disabled="busy" @click="refresh()" title="重读本地状态：环境在不在跑、登录态、最后发布时间">
        <svg viewBox="0 0 24 24"><path d="M20 12a8 8 0 1 1-2.3-5.6" /><path d="M20 4v4h-4" /></svg>
        刷新
      </button>
      <button
        class="x-mini"
        :class="{ hl: compact }"
        :title="compact ? '当前：精简（只看环境/账号/状态/操作）—— 点一下显示 IP 和发布时间' : '当前：完整（含出口 IP / 最后发布）—— 点一下只看核心信息'"
        @click="toggleCompact()"
      >
        <svg v-if="compact" viewBox="0 0 24 24"><path d="M4 6h16" /><path d="M4 12h10" /><path d="M4 18h7" /></svg>
        <svg v-else viewBox="0 0 24 24"><path d="M4 6h16" /><path d="M4 12h16" /><path d="M4 18h16" /></svg>
        {{ compact ? '精简' : '完整' }}
      </button>
    </div>

    <!-- 批量登录前的确认（2026-12-03 复审 E：这个按钮以前点下就开浏览器，没有任何二次确认）。
         只拦「批量」；行尾单号「登录」不弹，点一个号开一个窗口是明确意图。 -->
    <!-- 2026-12-13 修：这个框以前是页面流里的普通卡片，而 .accounts-page 是 height:100% 的
         flex 竖排容器，兄弟元素一多它就被 flex-shrink 压成 28px 高、overflow:hidden 把列表和
         两个按钮全裁掉，只剩标题「要开批量登录吗？」——老板看着就只是一行提示，没地方点。
         改成居中浮层，点遮罩等同「先不登」。
         Teleport 到 body 是为了脱离 main.content 那层 z-index:1 的层叠上下文，否则侧栏右缘
         那条 z-index:5 的拖拽条会露在遮罩上面。 -->
    <Teleport to="body">
      <div v-if="batchAsk" class="batch-mask" @click.self="batchAsk = null">
        <div class="x-card batch-ask">
          <div class="x-card-body">
            <p class="ba-title">要开批量登录吗？</p>
            <ul class="ba-list">
              <li>平台：<b>{{ batchAsk.platLabel }}</b></li>
              <li>号源：<b>{{ batchAsk.sourceLabel }}</b></li>
              <li>节奏：每个号之间等 {{ batchAsk.gap }} 秒，浏览器窗口会真的打开</li>
            </ul>
            <p class="ba-warn">点了「开始」就会真的开浏览器。点偏过一次就够呛 —— 这个框就是防这个的。</p>
            <div class="ba-actions">
              <button class="x-btn" @click="batchAsk = null">先不登</button>
              <button class="x-btn primary" @click="confirmBatchLogin()">开始登录</button>
            </div>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- 新建账号面板（2026-12-01 审查 P0-3）：选平台 → 建环境 + 绑平台，一步到位 -->
    <div v-if="showNew" class="x-card new-acc">
      <div class="x-card-body">
        <p class="na-title">给哪个平台加一个号？</p>
        <div class="na-plats">
          <button
            v-for="p in platList"
            :key="p.key"
            class="x-btn"
            :disabled="adding"
            @click="addOne(p.key)"
          >+ {{ p.name }}</button>
        </div>
        <p class="na-hint">
          会自动做三件事：从 SK5 台账挑一条**空闲出口**、建指纹环境、绑到这个平台。
          没有空闲 SK5 时会直接拦下（绝不让两个号共用出口）；建好后在下面列表里点「登录」。
        </p>
        <button class="x-mini" @click="showNew = false">收起</button>
      </div>
    </div>

    <!-- 环境不可用提示 -->
    <div v-if="!hasIpc" class="x-tip warn" style="margin-bottom: 14px">
      <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></svg>
      <span>浏览器环境功能需要在桌面版中使用。</span>
    </div>
    <div v-else-if="loadError" class="x-tip warn" style="margin-bottom: 14px">
      <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></svg>
      <span>{{ loadError }} —— 请确认浏览器内核已启动（{{ base || '127.0.0.1:8000' }}）。</span>
    </div>
    <div v-else-if="kernelOffline" class="x-tip warn" style="margin-bottom: 14px">
      <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></svg>
      <span>浏览器内核没开（{{ base || '127.0.0.1:8000' }}）。下面是本机存着的号：勾选、改资料、生成头像都能用，登录态和已抓的资料要等内核起来。</span>
    </div>

    <!-- 顶部指标：4 个 .x-stat，数字大、标签小 -->
    <div class="stat-row">
      <div class="x-stat">
        <span class="x-stat-val">{{ list.length }}</span>
        <span class="x-stat-label">总环境</span>
      </div>
      <div class="x-stat ok">
        <span class="x-stat-val">{{ loggedCount }}</span>
        <span class="x-stat-label">已登录</span>
      </div>
      <div class="x-stat" :class="{ warn: needFixCount > 0 }">
        <span class="x-stat-val">{{ needFixCount }}</span>
        <span class="x-stat-label">需处理</span>
      </div>
      <div class="x-stat accent">
        <span class="x-stat-val">{{ runningCount }}</span>
        <span class="x-stat-label">正在运行</span>
      </div>
    </div>

    <!-- 列表 -->
    <div ref="listCardEl" class="x-card list-card">
      <div class="x-card-head">
        <div class="x-ic">
          <svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="3.5" /><path d="M4.5 20c1.2-3.6 4-5.5 7.5-5.5s6.3 1.9 7.5 5.5" /></svg>
        </div>
        <h2>账号列表</h2>
        <span class="live-hint" :title="`每 ${POLL_MS / 1000} 秒自动刷新`"><i class="x-dot ok"></i>自动同步</span>
        <!-- 搜索 + 平台筛选 + 主操作同一行；全页只有一个 .x-btn.primary -->
        <div class="toolbar">
          <div class="x-tabs">
            <button class="x-tab" :class="{ on: platformFilter === 'all' }" @click="platformFilter = 'all'">全部<i>{{ list.length }}</i></button>
            <button
              v-for="p in platformOptions"
              :key="p"
              class="x-tab"
              :class="{ on: platformFilter === p }"
              @click="platformFilter = p"
            >{{ platformLabel(p) }}<i>{{ platformCounts[p] }}</i></button>
          </div>
          <input v-model="keyword" class="x-input search" placeholder="搜索用户名 / 环境" />
          <span class="x-spacer"></span>
          <button class="x-btn primary" :disabled="!hasIpc || busyAll" @click="askBatchLogin()">
            <svg viewBox="0 0 24 24"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
            批量登录
          </button>
        </div>
      </div>

      <!-- 横向放不下就拖，纵向吃掉卡片剩余高度 -->
      <div class="tbl-wrap" @scroll="closeRowMenu()">
      <table>
        <thead>
          <tr>
            <th style="width: 34px">
              <input type="checkbox" class="chk" :checked="allChecked" :indeterminate.prop="someChecked && !allChecked" title="全选 / 取消全选" @change="toggleAllSelect" />
            </th>
            <th style="width: 120px">环境</th>
            <th>账号 / 邮箱</th>
            <th style="width: 132px">状态</th>
            <!-- C 方案精简模式：IP / 时间三列由 v-if 控制，关掉后让出的宽度自动给账号列 -->
            <!--
              2026-12-13 老板口径：「出口 IP 这一列能换成 SK5 连通这个吗」——
              原来这列显示台账里的 IP，列宽 112px 放不下 `157.238.248.x`，表格里截成
              「157.238.248…」，既看不全 IP、也看不出这条出口到底活不活。改成进页面自动探活，
              直接显示「通 1523ms」/「不通」，IP 降到第二行小字。
            -->
            <th v-if="!compact" class="col-opt" style="width: 104px">连通</th>
            <th v-if="!compact" class="col-opt" style="width: 88px">上次在线</th>
            <th v-if="!compact" class="col-opt" style="width: 92px">最后发布</th>
            <!-- 操作列 96 → 112：行内「▷ 启动」+「⋯」两个按钮实测要 98px，96px 下「启动」的「动」被切掉 -->
            <th style="width: 112px; text-align: right">操作</th>
          </tr>
        </thead>
        <tbody>
          <template v-for="row in filtered" :key="row.env">
          <tr :class="{ selected: selected.includes(row.env) }">
            <td>
              <input type="checkbox" class="chk" :checked="selected.includes(row.env)" @change="toggleSelect(row.env)" />
            </td>
            <td>
              <div class="env-cell">
                <span class="env">{{ row.env }}</span>
                <!-- 平台徽章：pill 变体，一眼分清这个号是 TikTok 还是 Instagram -->
                <span class="x-tag pill plat-tag">{{ platformLabel(platformOf(row)) }}</span>
                <span v-if="row.region" class="x-tag mute region-tag" :title="`账号地区 ${row.region.toUpperCase()}`">{{ row.region.toUpperCase() }}</span>
              </div>
            </td>
            <td>
              <div class="acct">
                <div class="ava clickable" title="查看账号详情" @click="openDetail(row)">
                  <img v-if="avatars[row.env]" :src="avatars[row.env]" alt="" />
                  <span v-else>{{ (row.username || row.env).slice(0, 2).toUpperCase() }}</span>
                </div>
                <div class="acct-text">
                  <div class="u">
                    <span class="cp" :title="`${row.nickname || '（无昵称）'}\n点击复制用户名：${row.username}`" @click="copy(row.username, '用户名')">
                      {{ row.nickname || row.username || row.email || '（未登记用户名）' }}
                    </span>
                    <svg v-if="row.verified" class="vf" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" /><path d="m8.5 12 2.5 2.5 4.5-5" /></svg>
                    <span
                      v-if="row.username && row.nickname && row.username !== row.nickname"
                      class="handle cp"
                      :title="`点击复制用户名：${row.username}`"
                      @click="copy(row.username, '用户名')"
                      >@{{ row.username }}</span
                    >
                    <span
                      v-if="row.avatarReverted"
                      class="rev-badge"
                      :title="`头像已经不是我们换的那张了（平台换回）${row.avatarRevertedAt ? '，发现于 ' + shortTime(row.avatarRevertedAt) : ''}`"
                      >头像被换回</span
                    >
                  </div>
                  <div class="m">
                    <!-- 密码：点眼睛 = 复制（原来单独占一列，折进账号行） -->
                    <button v-if="row.password" class="eye" :title="`点击复制密码（${row.password.length} 位）`" @click="copy(row.password, '密码')">
                      <svg viewBox="0 0 24 24"><path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z" /><circle cx="12" cy="12" r="2.6" /></svg>
                    </button>
                    <button v-else class="eye add" title="添加密码（邮箱/2FA/地区也能一起填）" @click="openCred(row)">
                      <svg viewBox="0 0 24 24"><path d="M12 5v14" /><path d="M5 12h14" /></svg>
                    </button>
                    <span v-if="row.email" class="cp mail" :title="`点击复制邮箱：${row.email}`" @click="copy(row.email, '邮箱')">{{ row.email }}</span>
                    <span v-else class="none">未导入邮箱</span>
                    <span v-if="row.profileAt" class="counts mini" :title="`粉丝 / 关注 / 获赞（资料抓取于 ${fullTime(row.profileAt)}）`">
                      {{ fmt(row.followers) }}<i>/</i>{{ fmt(row.following) }}<i>/</i>{{ fmt(row.likes) }}
                    </span>
                    <span v-if="row.profileAt" class="age mini" :class="{ stale: profileAgeHours(row.profileAt) > 12 }">
                      {{ ageText(row.profileAt) }}
                    </span>
                  </div>
                </div>
              </div>
            </td>
            <td>
              <!-- 账号异常优先显示：cookie 有效 ≠ 账号可用（被停用的号 cookie 还在） -->
              <div class="status-cell">
                <template v-if="row.accountState === 'suspended'">
                  <span class="x-tag danger" :title="`${platformLabel(platformOf(row))} 已停用这个号（${fmtPublishAt(row.accountStateAt)}）—— 发不了也养不了，定时任务会自动跳过`">已停用</span>
                  <div class="state-fix">{{ row.accountStateReason === 'account-gone' ? '账号已不存在 · 手动删除' : '申诉或换号' }}</div>
                </template>
                <template v-else-if="row.accountState === 'challenge'">
                  <span class="x-tag warn" :title="`平台要求人工验证（${fmtPublishAt(row.accountStateAt)}）：先「启动」这个环境，在打开的窗口里过人机验证`">要验证</span>
                  <div class="state-fix">启动环境手动过验证</div>
                </template>
                <span v-else-if="row.loggedIn === true" class="x-tag ok">{{ row.running ? '运行中' : '已登录' }}</span>
                <span v-else-if="row.loggedIn === false" class="x-tag warn">需登录</span>
                <span v-else class="x-tag mute">{{ row.note || '未知' }}</span>
                <!-- 同号重复绑定：一个号挂两个环境 = 两套 cookie、两条出口 IP，TikTok 会判异地登录 -->
                <span
                  v-if="row.duplicateEnvs && row.duplicateEnvs.length"
                  class="x-tag danger"
                  :title="`@${row.username} 这个号也登录在 ${row.duplicateEnvs.join('、')} 上：两个环境各有一套 cookie、一条出口 IP，TikTok 会判异地登录（轻则强制重置密码，重则封号）。只留一个环境，多余的删掉`"
                >该号也在 {{ row.duplicateEnvs.join('/') }}</span>
                <!-- 登录失败台账：密码错 / 被判验证的号，以前和「从没登过」长得一模一样 -->
                <span v-if="row.loginFail" class="x-tag danger" :title="loginFailTitle(row)">
                  {{ failLabel(row.loginFail.last) }} ×{{ row.loginFail.n }}
                </span>
              </div>
            </td>
            <td v-if="!compact" class="col-opt">
              <!-- 连通：进页面自动探（并发 5，32 个号约 10 秒出全）；IP 降第二行小字 -->
              <div class="conn">
                <span v-if="probingIp.has(row.env)" class="x-tag mute">测中</span>
                <span
                  v-else-if="ipProbe[row.env] && ipProbe[row.env].ok === true"
                  class="x-tag ok"
                  :title="`实测出口 ${ipProbe[row.env].ip}${ipProbe[row.env].place ? ' · ' + ipProbe[row.env].place : ''} · 往返 ${ipProbe[row.env].ms}ms`"
                >通 {{ ipProbe[row.env].ms }}ms</span>
                <span
                  v-else-if="ipProbe[row.env] && ipProbe[row.env].ok === false"
                  class="x-tag danger"
                  :title="ipProbe[row.env].detail"
                >不通</span>
                <span
                  v-else
                  class="x-tag mute"
                  :title="row.exitIp ? `还没测过，这行是台账记录的出口 IP：${row.exitIp}` : (row.proxy || '这个环境没有配出口')"
                >{{ row.exitIp ? '未测' : '无出口' }}</span>
              </div>
              <div class="conn-ip" :title="row.exitIp ? `出口 IP ${row.exitIp}（本地中继 ${row.proxy || ''}）` : (row.proxy || '')">{{ row.exitIp || shortProxy(row) }}</div>
            </td>
            <td v-if="!compact" class="col-opt">
              <!-- 上次在线 = 这个环境上次被浏览器打开的时间（cookie 库 / 环境目录 mtime 取更晚者） -->
              <div v-if="row.lastActive" class="pub" :title="`上次在线 ${fullTime(row.lastActive)}${row.running ? '（现在正在跑）' : ''}`">
                <div class="pub-at">{{ ago(row.lastActive) === '刚刚' ? '刚刚' : ago(row.lastActive) + '前' }}</div>
                <div class="pub-ago">{{ shortTime(row.lastActive) }}</div>
              </div>
              <span v-else class="none" :title="row.exists ? '还没跑过：环境建好后一次都没启动' : '环境不存在'">—</span>
            </td>
            <td v-if="!compact" class="col-opt">
              <!-- 最后一次发布成功的时间（来源：发布账本 publish-ledger.jsonl + .published 兜底） -->
              <div v-if="publishTimes[row.env]" class="pub" :title="publishTitle(row.env)">
                <div class="pub-at">{{ fmtPublishAt(publishTimes[row.env].at) }}</div>
                <div class="pub-ago">{{ ago(publishTimes[row.env].at) }}前</div>
              </div>
              <span v-else class="none" title="这个环境还没有成功发布记录">—</span>
            </td>
            <td>
              <!-- 行内只留「启动 / 停止」+「⋯」，其余动作收进浮层菜单（2026-12-20）：
                   以前点 ⋯ 会展开一整行，行高一倍、20 个号要滚半天才找到下一个号 -->
              <div class="rowact">
                <button v-if="!row.running" class="x-mini hi" :disabled="busy || !row.exists" @click="launch(row, 'launch')">
                  <svg viewBox="0 0 24 24"><path d="m8 5 11 7-11 7z" /></svg>启动
                </button>
                <button v-else class="x-mini" :disabled="busy" @click="launch(row, 'stop')">停止</button>
                <button
                  class="x-mini rowmore"
                  :class="{ on: rowMenu && rowMenu.env === row.env }"
                  :title="rowMenu && rowMenu.env === row.env ? '收起操作' : '详情 / 抓资料 / 改资料 / 改凭据 / 登录 / 删除'"
                  :data-row-menu="row.env"
                  @click.stop="toggleRowMenu(row, $event)"
                >⋯</button>
              </div>
            </td>
          </tr>
          </template>
          <tr v-if="!filtered.length">
            <td :colspan="narrowCols ? 5 : 8">
              <div class="x-empty">
                <svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="3.5" /><path d="M4.5 20c1.2-3.6 4-5.5 7.5-5.5s6.3 1.9 7.5 5.5" /></svg>
                <span class="x-empty-title">{{ list.length ? '没有匹配的账号' : '还没有账号' }}</span>
                <span class="x-empty-hint">{{ list.length ? '换个关键词，或把平台筛选切回「全部」' : '点右上角「新建账号」，或在「更多」里导入账号文件' }}</span>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
      </div>

      <!-- 行内 ⋯ 的操作浮层：fixed + Teleport（表格容器 overflow 会裁掉 absolute 面板） -->
      <Teleport to="body">
        <div v-if="rowMenu" class="rowmenu-mask" @click="closeRowMenu()" @wheel.prevent="closeRowMenu()">
          <div class="rowmenu" :style="{ top: rowMenu.top + 'px', right: rowMenu.right + 'px' }" @click.stop>
            <div class="rm-env">{{ rowMenu.env }}</div>
            <button class="x-mini" @click="rowMenuAction('detail')">详情</button>
            <button class="x-mini" :disabled="busy || busyAll" title="只拉这个号的资料（头像 / 粉丝 / 关注 / 获赞）" @click="rowMenuAction('sync')">抓资料</button>
            <button class="x-mini hi" :disabled="busy || busyAll" title="改这个号的资料（头像 / 名字 / 用户名 / 简介）" @click="rowMenuAction('edit')">改资料</button>
            <button class="x-mini" :disabled="busy" title="改这个号的密码 / 邮箱 / 2FA（只能一个个改，所以留在行内）" @click="rowMenuAction('cred')">改凭据</button>
            <!-- 被 24 小时冷却锁住的号，按钮直接写「强制登录」，别让人以为点了没反应 -->
            <button
              class="x-mini"
              :class="{ force: inCooldown(rowMenu.row) }"
              :disabled="busy || busyAll || !!(rowMenu.row.duplicateEnvs && rowMenu.row.duplicateEnvs.length)"
              :title="rowMenu.row.duplicateEnvs && rowMenu.row.duplicateEnvs.length
                ? `这个号已经绑在 ${rowMenu.row.duplicateEnvs.join('、')} 上了，再登一次会变成两地重复登录（TikTok 会判异常，轻则重置密码重则封号）。先删掉多余的那个环境`
                : (inCooldown(rowMenu.row) ? `已连续失败 ${rowMenu.row.loginFail.n} 次，程序本来 24 小时内会跳过它；点这里忽略冷却再试一次（TikTok 那边次数有限，别连点）` : '打开浏览器，你在里面登录这个号')"
              @click="rowMenuAction('login')"
            >{{ inCooldown(rowMenu.row) ? '强制登录' : '登录' }}</button>
            <button
              class="x-mini danger"
              :disabled="busy || busyAll || rowMenu.row.running"
              :title="rowMenu.row.running ? '环境在运行，先停止再删' : '删除这个账号（环境 / 配置 / 资料 / 头像一起清）'"
              @click="rowMenuAction('remove')"
            >删除</button>
          </div>
        </div>
      </Teleport>

      <!-- 勾选后出现的批量操作条 -->
      <div v-if="selected.length" class="batch-bar">
        <span class="bb-n">已选 {{ selected.length }} 个</span>
        <span class="x-spacer"></span>
        <button class="x-mini" :disabled="!hasIpc || busyAll" @click="syncProfiles()">抓资料</button>
        <button class="x-mini" :disabled="!hasIpc || busyAll" title="手动填名字 / 用户名 / 简介 / 头像，套用给勾选的号" @click="openBatch()">对 {{ selected.length }} 个号改资料</button>
        <button class="x-mini hi" :disabled="!hasIpc || busyAll" title="按「你在做什么」自动出名字/用户名/签名/头像，生成后先看预览，确认了再写进账号" @click="openGen()">一键生成</button>
        <button class="x-mini" :disabled="!list.length" @click="openExport()">导出账号</button>
      </div>
    </div>

    <!-- 删除账号：输入环境名确认（2026-11-13 加，删环境+配置+资料+头像+凭据） -->
    <div v-if="removeTarget" class="mask" @click.self="closeRemove()">
      <div class="panel">
        <div class="ph">
          <h3>删除账号 · {{ removeTarget.env }}</h3>
          <button class="dbtn" @click="closeRemove()">×</button>
        </div>
        <div class="pbody">
          <p class="fhint" style="margin-top: 0">
            这会清掉五样东西：<b>浏览器环境（连带 cookie、指纹、登录态）</b>、<b>配置里的账号记录</b>、
            <b>资料缓存</b>、<b>头像</b>、<b>密码 / 2FA 密钥</b>。
            <b>不留备份</b>，删完彻底没了，要重新登录才能再用。
          </p>
          <p class="fhint">
            账号：<b>{{ removeTarget.username || '(没登记用户名)' }}</b>
            · 平台：<b>{{ platformLabel(platformOf(removeTarget)) }}</b>
            <template v-if="removeTarget.accountState === 'suspended'"> · <b style="color:var(--danger)">已被平台停用</b></template>
          </p>
          <!--
            2026-11-30 用户口径：「SK5 为什么不会空出来，我需要它释放出来」。
            删账号会自动把这条环境占的 SK5 摘出台账（回到闲置池，新环境能分到）。
            下面这个勾选决定「这条 SK5 本身要不要也从清单里删掉」——
            IP 被平台标记过、以后也不想再用时才勾，否则留着还能给新号用。
          -->
          <label class="frow" style="align-items: flex-start; cursor: pointer">
            <input
              type="checkbox"
              v-model="removeDropSk5"
              style="margin: 3px 8px 0 0; flex: 0 0 auto"
            />
            <span style="font-size: 13px">
              连这条 SK5 一起删掉
              <span class="x-tip" style="display: block; margin-top: 2px">
                不勾：只把出口还回闲置池，以后新建的号还能用它。<br />
                勾上：从 SK5 清单里彻底删掉这条（IP 被标记过、不想再用时选这个；去供应商那边记得退掉）。
              </span>
            </span>
          </label>
          <label class="frow">
            <!--
              环境名点一下就「复制 + 填入」（用户 2026-11-14：「要输入的内容点击复制 可以吗」）。
              删除确认要求手打环境名是为了防误删，但没必要让人一个个敲字母 ——
              点一下：复制到剪贴板（别处也能用）+ 直接填进输入框（当场就能确认删除）。
            -->
            <span>
              要删除就输入
              <b
                class="cp envname"
                :title="`点击复制并填入：${removeTarget.env}`"
                @click="copyAndFillRemove()"
              >{{ removeTarget.env }}</b>
            </span>
            <input
              v-model="removeConfirm"
              class="x-input"
              autocomplete="off"
              spellcheck="false"
              :placeholder="removeTarget.env"
              @keyup.enter="doRemove()"
            />
          </label>
          <p v-if="removeMsg" class="fhint" :style="{ color: 'var(--danger)' }">{{ removeMsg }}</p>
          <p v-if="removeSteps.length" class="fhint" style="white-space: pre-line">{{ removeSteps.join('\n') }}</p>
        </div>
        <div class="pf">
          <span class="x-tip">彻底删除，不留备份</span>
          <span class="x-spacer"></span>
          <button class="x-mini" @click="closeRemove()">取消</button>
          <button
            class="x-btn danger"
            :disabled="removing || removeConfirm.trim().toUpperCase() !== removeTarget.env.toUpperCase()"
            @click="doRemove()"
          >{{ removing ? '删除中…' : '确认删除' }}</button>
        </div>
      </div>
    </div>

    <!-- 账号健康体检（2026-11-14）：红黄绿灯 + 逐条原因 -->
    <div v-if="healthOpen" class="mask" @click.self="closeHealth()">
      <div class="panel health-wide">
        <div class="ph">
          <h3>账号健康体检</h3>
          <button class="dbtn" @click="closeHealth()">×</button>
        </div>
        <div class="pbody">
          <p v-if="healthBusy" class="fhint">正在检查…（首次要逐个测出口 IP，18 个号约 20 秒）</p>
          <p v-else-if="healthData && healthData.error" class="fhint" style="color: var(--danger)">
            {{ healthData.error }}
          </p>
          <template v-else-if="healthData">
            <p class="health-head">
              <b>{{ healthData.headline }}</b>
              <span v-if="healthData.ipCheckedAt" class="fhint" style="margin: 0 0 0 8px">
                出口 IP 测于 {{ fmtPublishAt(healthData.ipCheckedAt) }}
              </span>
            </p>
            <p v-for="(b, i) in healthData.batch" :key="'b' + i" class="health-batch">
              ⚠️ {{ b.text }}
            </p>
            <table class="health-table">
              <thead>
                <tr><th>环境</th><th>账号</th><th>状态</th><th>出口 IP</th><th>地区/语言</th><th>同IP</th><th>今日</th><th>问题</th></tr>
              </thead>
              <tbody>
                <tr v-for="r in healthData.rows" :key="r.env" :class="'hl-' + r.level">
                  <td><span class="env">{{ r.env }}</span></td>
                  <td class="mono">{{ r.username || '—' }}</td>
                  <td>
                    <span class="st" :class="r.level === 'ok' ? 'ok' : (r.level === 'bad' ? 'bad' : 'warn')">
                      {{ HEALTH_LABEL[r.level] }} · {{ r.score }}
                    </span>
                  </td>
                  <!-- 出口 IP 单列：光看"地区 US"看不出是不是同一个出口，得给具体 IP -->
                  <td class="mono">
                    <span v-if="isIp(rawOf(r.env).ipKey)">{{ rawOf(r.env).ipKey }}</span>
                    <span v-else class="fhint" style="margin:0">测不到</span>
                  </td>
                  <td class="mono">{{ rawOf(r.env).ipCountry || '?' }} / {{ rawOf(r.env).locale || '?' }}</td>
                  <td class="mono">{{ rawOf(r.env).sameIpCount || '?' }}</td>
                  <td class="mono">{{ rawOf(r.env).todayPublish || 0 }}发 / {{ rawOf(r.env).todayWarmup || 0 }}养</td>
                  <td class="health-issues">
                    <div v-if="!r.issues.length" class="fhint" style="margin:0">没有发现问题</div>
                    <div v-for="(it, k) in r.issues" :key="k" :class="'iss-' + it.level">· {{ it.text }}</div>
                  </td>
                </tr>
              </tbody>
            </table>
          </template>
        </div>
        <div class="pf">
          <label class="fhint" style="margin: 0; display: flex; align-items: center; gap: 6px">
            <input v-model="healthForceIp" type="checkbox" class="chk" />
            重新测出口 IP（慢，18 个号约 20 秒）
          </label>
          <span class="x-spacer"></span>
          <button class="x-mini" :disabled="healthBusy" @click="openHealth(true)">重新体检</button>
          <button class="x-btn" @click="closeHealth()">关闭</button>
        </div>
      </div>
    </div>

    <!-- 单个账号资料编辑：右侧滑出面板 -->
    <div v-if="editForm" class="mask" @click.self="closeEdit()">
      <div class="panel">
        <div class="ph">
          <h3>修改资料 · {{ editForm.env }}</h3>
          <button class="dbtn" @click="closeEdit()">×</button>
        </div>
        <div class="pbody">
          <div class="pava">
            <div class="ava big">
              <img v-if="editForm.avatarPreview" :src="editForm.avatarPreview" alt="" />
              <span v-else>{{ (editForm.username || editForm.env).slice(0, 2).toUpperCase() }}</span>
            </div>
            <div class="pava-act">
              <span v-if="editForm.avatar" class="picked" :title="editForm.avatar">{{ baseName(editForm.avatar) }}</span>
              <button class="x-mini" @click="pickAvatar('single')">
                <svg viewBox="0 0 24 24"><path d="M4 16.5V19a1 1 0 0 0 1 1h15a1 1 0 0 0 1-1v-2.5" /><path d="M12 4v11" /><path d="m8 8 4-4 4 4" /></svg>
                选择图片
              </button>
              <button v-if="editForm.avatar" class="x-mini" @click="clearAvatar('single')">清除</button>
            </div>
          </div>
          <label class="frow">
            <span>名字（昵称）</span>
            <input v-model="editForm.name" class="x-input" maxlength="30" placeholder="留空 = 不改" />
          </label>
          <label class="frow">
            <span>用户名</span>
            <input v-model="editForm.newUsername" class="x-input" maxlength="24" :placeholder="editForm.username || '留空 = 不改'" />
          </label>
          <p class="fhint">用户名全站唯一（约 30 天一次）；名字（昵称）实测 7 天一次；不确定就留空。</p>
          <label class="frow top">
            <span>个人简介</span>
          <!-- 必须带 x-textarea：`.x-input` 有固定 height:var(--ctl-h)，纯 textarea 会被压成两行高，简介看不全（2026-12-20） -->
          <textarea v-model="editForm.bio" class="x-input x-textarea" rows="4" :maxlength="editForm.bioMax" :placeholder="`留空 = 不改，最多 ${editForm.bioMax} 字`"></textarea>
          <!-- 平台上限不同（TikTok 80 / Instagram 150），超了平台会直接拒，先把计数摆在眼前 -->
          <p class="fhint" :class="{ 'over-limit': editForm.bio.length > editForm.bioMax }">已用 {{ editForm.bio.length }} / {{ editForm.bioMax }} 字</p>
          </label>
          <!-- 网站链接：TikTok 要粉丝 1000 以上才给这一栏，脚本找不到输入框会记一条跳过，不算失败 -->
          <label v-if="editForm.platform === 'tiktok'" class="frow">
            <span>网站链接</span>
            <input v-model="editForm.link" class="x-input" maxlength="100" placeholder="https://…（留空 = 不改）" />
          </label>
          <!-- 显示的是原值，不是输入框里正在编辑的值，否则老板分不清「已挂的」和「要填的」 -->
          <p class="fhint" v-if="editForm.linkOrig">
            已挂链接：{{ editForm.linkOrig }}<template v-if="editForm.platform === 'instagram'">（Ins 网页端改不了，只能手机 App）</template>
          </p>
        </div>
        <div class="pf">
          <span class="x-tip">{{ editForm.hint }}</span>
          <span class="x-spacer"></span>
          <button class="x-mini" :disabled="editing || !canSubmitEdit" @click="submitEdit(true)">演练</button>
          <button class="x-btn" :disabled="editing || !canSubmitEdit" @click="submitEdit(false)">保存并应用</button>
        </div>
      </div>
    </div>

    <!-- 导入记录（2026-12-14，老板：「你也要对每次导入的或者粘贴的账号按时间做记录，方便溯源」）。
         一批一行：什么时候、从哪来（文件 / 粘贴）、哪个平台、哪几个号、跳过了谁。
         前 51 个号没有当时的记录，用 env-accounts.json 的 at 字段反推一组，标「推断」。 -->
    <div v-if="importLogOpen" class="mask" @click.self="importLogOpen = false">
      <div class="panel import-log-panel">
        <div class="ph">
          <h3>导入记录 · {{ importLogRows.length }} 批</h3>
          <button class="dbtn" @click="importLogOpen = false">×</button>
        </div>
        <div class="pbody">
          <div v-if="importLogBusy" class="ilog-empty">读取中…</div>
          <div v-else-if="!importLogRows.length" class="ilog-empty">还没有导入记录</div>
          <div v-for="(r, i) in importLogRows" :key="i" class="ilog-row">
            <div class="ilog-head">
              <span class="ilog-time">{{ fmtImportTime(r) }}</span>
              <span class="ilog-src" :class="{ paste: r.source === 'paste', back: r.source === 'backfill' }">
                {{ r.source === 'paste' ? '粘贴' : r.source === 'backfill' ? '历史补录' : '文件' }}
              </span>
              <span class="ilog-plat">{{ r.platform }}</span>
              <span class="ilog-count">{{ r.count }} 个</span>
              <span v-if="r.backfill" class="ilog-tag">推断</span>
            </div>
            <!-- 2026-12-14 老板要：导入记录里能看这个号的完整信息，账号/密码/2FA 每一项单独点击复制。
                 点号名展开明细；密码默认打码，点「显示」才露出来，复制始终给明文。 -->
            <div class="ilog-acc">
              <button
                v-for="(one, k) in (r.rows || [])"
                :key="k"
                class="ilog-chip"
                :class="{ on: ilogPick === `${i}:${k}`, dead: one.alive === false }"
                :title="one.alive === false ? '这个号已从账号库删掉' : '点开看账号 / 密码 / 2FA'"
                @click="ilogPick = ilogPick === `${i}:${k}` ? '' : `${i}:${k}`"
              >{{ one.env }}</button>
            </div>
            <template v-for="(one, k) in (r.rows || [])" :key="`d${k}`">
              <div v-if="ilogPick === `${i}:${k}`" class="ilog-detail">
                <div class="idl-line">
                  <span class="idl-k">环境</span>
                  <span class="idl-v">{{ one.env }}</span>
                  <button class="idl-copy" @click="copyLog(one.env, '环境')">复制</button>
                </div>
                <div class="idl-line">
                  <span class="idl-k">账号</span>
                  <span class="idl-v">{{ one.account || one.username || '—' }}</span>
                  <button class="idl-copy" :disabled="!(one.account || one.username)" @click="copyLog(one.account || one.username, '账号')">复制</button>
                </div>
                <div class="idl-line">
                  <span class="idl-k">密码</span>
                  <span class="idl-v mono">{{ one.password ? (ilogShowPw ? one.password : '••••••••') : '（空）' }}</span>
                  <button v-if="one.password" class="idl-copy" @click="ilogShowPw = !ilogShowPw">{{ ilogShowPw ? '隐藏' : '显示' }}</button>
                  <button class="idl-copy" :disabled="!one.password" @click="copyLog(one.password, '密码')">复制</button>
                </div>
                <div class="idl-line">
                  <span class="idl-k">2FA</span>
                  <span class="idl-v mono">{{ one.totpSecret || '—' }}</span>
                  <button class="idl-copy" :disabled="!one.totpSecret" @click="copyLog(one.totpSecret, '2FA 密钥')">复制</button>
                </div>
                <div v-if="one.email" class="idl-line">
                  <span class="idl-k">邮箱</span>
                  <span class="idl-v">{{ one.email }}</span>
                  <button class="idl-copy" @click="copyLog(one.email, '邮箱')">复制</button>
                </div>
                <div class="idl-line">
                  <span class="idl-k">平台</span>
                  <span class="idl-v">{{ one.platform || r.platform || '—' }}</span>
                </div>
                <div v-if="one.alive === false" class="idl-warn">
                  这个号已经从账号库里删掉了 —— 上面是台账里当时的记录，密码/2FA 查不到现值。
                </div>
              </div>
            </template>
            <div v-if="r.source && r.source.startsWith('file:')" class="ilog-file">{{ r.source.slice(5) }}</div>
            <div v-if="(r.skipped || []).length" class="ilog-skip">
              跳过 {{ r.skipped.length }} 行：{{ r.skipped.map((s) => `第${s.line}行 ${s.reason}`).join('；') }}
            </div>
          </div>
        </div>
        <div class="pf">
          <span class="ilog-path">{{ importLogFile }}</span>
        </div>
      </div>
    </div>

    <!-- 导出账号（2026-12-05）：勾选哪几个就导哪几个，没勾就导全部。
         纯文本、能直接看见密码/邮箱/2FA，方便复制给人或者存成 txt 留底。 -->
    <div v-if="exportOpen" class="mask" @click.self="exportOpen = false">
      <div class="panel export-panel">
        <div class="ph">
          <h3>导出账号 · {{ exportCount }} 个</h3>
          <button class="dbtn" @click="exportOpen = false">×</button>
        </div>
        <div class="pbody">
          <textarea class="x-input export-text" :value="exportText" readonly spellcheck="false"></textarea>
        </div>
        <div class="pf">
          <button class="x-btn" @click="copyExport">复制到剪贴板</button>
          <button class="x-btn primary" @click="saveExport">保存为 txt 文件</button>
        </div>
      </div>
    </div>

    <!-- 凭据编辑（点密码格 / 未导入的「+ 添加」） -->
    <div v-if="credForm" class="mask" @click.self="credForm = null">
      <div class="panel">
        <div class="ph">
          <h3>账号凭据 · {{ credForm.env }}<span v-if="credForm.username" class="cred-user">@{{ credForm.username }}</span></h3>
          <button class="dbtn" @click="credForm = null">×</button>
        </div>
        <div class="pbody">
          <!-- 2026-12-04：手动新建的号没有用户名（只有在 TikTok 上点过「改名」或在批量导入的 txt 里才带），
               而登录脚本靠用户名认环境 → 必须能在凭据弹窗里补。留空不会清掉已有的（主进程 prev.username 兜底）。 -->
          <label class="frow">
            <span>用户名</span>
            <input
              v-model="credForm.username"
              class="x-input"
              maxlength="24"
              autocomplete="off"
              spellcheck="false"
              placeholder="TikTok 的 @handle，可留空（留空 = 不改；没有它也能登，会用邮箱）"
            />
          </label>
          <label class="frow">
            <span>密码</span>
            <input
              v-model="credForm.password"
              class="x-input"
              :type="credForm.showPwd ? 'text' : 'password'"
              autocomplete="off"
              spellcheck="false"
              placeholder="TikTok 登录密码"
            />
          </label>
          <div class="frow">
            <span></span>
            <div style="display: flex; gap: 8px; align-items: center">
              <button class="x-mini" @click="credForm.showPwd = !credForm.showPwd">{{ credForm.showPwd ? '隐藏' : '显示' }}</button>
              <span class="fhint" style="margin: 0">存在本机 `data\env-accounts.json`（明文，界面要能复制）；保存后自动更新加密备份。</span>
            </div>
          </div>
          <label class="frow">
            <span>邮箱</span>
            <input
              v-model="credForm.email"
              class="x-input"
              autocomplete="off"
              spellcheck="false"
              :placeholder="credForm.emailMasked ? `TikTok 只给脱敏串 ${credForm.emailMasked}，完整邮箱请填这里` : '完整邮箱（TikTok 只给脱敏串，这里填全的）'"
            />
          </label>
          <label class="frow">
            <span>邮箱密码</span>
            <input v-model="credForm.emailPassword" class="x-input" autocomplete="off" spellcheck="false" placeholder="收验证码用，可留空" />
          </label>
          <label class="frow">
            <span>2FA 密钥</span>
            <input v-model="credForm.totpSecret" class="x-input" autocomplete="off" spellcheck="false" placeholder="base32 密钥，可留空（有它才能在异地重登）" />
          </label>
          <label class="frow">
            <span>地区</span>
            <input v-model="credForm.region" class="x-input" maxlength="6" placeholder="留空自动抓账号注册地（如 gb / us）" />
          </label>
          <p class="fhint">留空的格子会被清空（这是编辑器语义）；只想改密码，其它格保持原样不要动。</p>
        </div>
        <div class="pf">
          <span class="x-tip">{{ credForm.hint || '保存只写本地凭据文件 + 加密备份，不会登录、不动 cookie。' }}</span>
          <span class="x-spacer"></span>
          <button class="x-mini" :disabled="credSaving" @click="credForm = null">取消</button>
          <button class="x-btn" :disabled="credSaving" @click="saveCred">{{ credSaving ? '保存中…' : '保存' }}</button>
        </div>
      </div>
    </div>

    <!-- 批量改资料 -->
    <div v-if="batchForm" class="mask" @click.self="closeBatch()">
      <div class="panel wide">
        <div class="ph">
          <h3>批量改资料 · 已选 {{ selected.length }} 个</h3>
          <button class="dbtn" @click="closeBatch()">×</button>
        </div>
        <div class="pbody">
          <label class="frow">
            <span>名字模板</span>
            <input v-model="batchForm.nameTpl" class="x-input" placeholder="留空 = 不改，例：{nickname} UK" />
          </label>
          <label class="frow">
            <span>简介模板</span>
            <input v-model="batchForm.bioTpl" class="x-input" placeholder="留空 = 不改，例：UK daily · since {n}" />
          </label>
          <div class="frow">
            <span>简介网址</span>
            <div class="pava">
              <input v-model="batchForm.siteUrl" class="x-input" placeholder="例：xnow.taikon.top" />
              <label class="fhint" style="margin: 0">
                <input type="checkbox" v-model="batchForm.siteAuto" /> 没挂主页链接的号自动加到简介末尾
              </label>
            </div>
          </div>
          <p class="fhint">
            可用变量：<code>{username}</code> 用户名、<code>{nickname}</code> 当前昵称、<code>{region}</code> 地区、<code>{env}</code> 环境名、<code>{n}</code> 序号（1 起）。
          </p>
          <div class="frow">
            <span>统一头像</span>
            <div class="pava">
              <div class="ava sm">
                <img v-if="batchForm.avatarPreview" :src="batchForm.avatarPreview" alt="" />
                <span v-else>无</span>
              </div>
              <button class="x-mini" @click="pickAvatar('batch')">选择图片</button>
              <button v-if="batchForm.avatar" class="x-mini" @click="clearAvatar('batch')">清除</button>
              <span v-if="batchForm.avatar" class="picked" :title="batchForm.avatar">{{ baseName(batchForm.avatar) }}</span>
            </div>
          </div>
          <p class="fhint">用户名不可批量：全站唯一 + 约 30 天冷却；名字（昵称）7 天一次。需要改就逐个来。</p>
          <div class="preview">
            <div class="pv-head">预览（{{ batchRows.length }} 行）<span v-if="batchForm.avatar" class="pv-ava"> · 头像统一换成 {{ baseName(batchForm.avatar) }}</span></div>
            <div v-for="(p, i) in batchRows" :key="p.env" class="pv-row">
              <b>{{ p.env }}</b>
              <span class="pv-name" :class="{ none: !p.name }">{{ p.name || '名字不改' }}</span>
              <span class="pv-bio" :class="{ none: !p.bio }">{{ p.bio || '简介不改' }}</span>
            </div>
            <div v-if="!batchRows.length" class="x-empty">模板是空的，先把名字或简介模板填上</div>
          </div>
        </div>
        <div class="pf">
          <span class="x-tip">每个号会在自己的浏览器内核环境里打开网页改，一个接一个，别中止在保存前。</span>
          <span class="x-spacer"></span>
          <button class="x-mini" :disabled="editing || !batchRows.length" @click="submitBatch(true)">演练</button>
          <button class="x-btn" :disabled="editing || !batchRows.length" @click="submitBatch(false)">开始执行</button>
        </div>
      </div>
    </div>

    <!-- 一键改资料（2026-12-13）
         老板要的两件事：① 每个号可单个操作也可批量操作 ② 名字/头像已经备好的就地填，生成器不覆盖。
         落地规则只有一条 —— **格子里非空就是用户定的，生成只补空的**。
         想重出某一项：把那个格子清空再点生成。 -->
    <div v-if="genForm" class="mask" @click.self="closeGen">
      <div class="panel wide gen-panel">
        <div class="ph">
          <h3>一键改资料 · {{ genForm.slots.length }} 个号</h3>
          <button class="dbtn" @click="closeGen">×</button>
        </div>
        <div class="pbody">
          <label class="frow">
            <span>你在做什么</span>
            <input
              v-model="genForm.business"
              class="x-input"
              placeholder="一句话就够，例：帮中国工厂做出海网站推广 / 德国留学代办 / 手工皮具小店"
            />
          </label>
          <div class="frow gen-2col">
            <label><span>联系方式</span><input v-model="genForm.contact" class="x-input" placeholder="wa.me/… 或 @你的号，留空就不写" /></label>
            <label><span>网址</span><input v-model="genForm.site" class="x-input" placeholder="留空就不写" /></label>
          </div>
          <div class="frow">
            <span>去重策略</span>
            <select v-model="genForm.level" class="x-select" :disabled="genBusy">
              <option value="strict">严格</option>
              <option value="standard">标准</option>
              <option value="loose">宽松</option>
            </select>
            <label class="gen-ow">
              <input v-model="genForm.overwrite" type="checkbox" :disabled="genBusy" />
              <span>覆盖已有资料（名字 / 用户名 / 签名 / 头像都重出）</span>
            </label>
          </div>

          <details class="gen-cfg">
            <summary>生成用的配置（人设原型 / 禁用词 / prompt）</summary>
            <div class="gen-cfg-body">
              <label class="gen-cfg-block">
                <span>禁用词（一行一个，签名里出现就被丢掉）</span>
          <textarea v-model="genCfg.bannedText" class="x-input x-textarea" rows="4"></textarea>
              </label>
              <label class="gen-cfg-block">
                <span>人设原型（一行一个：key|名称|年龄下限-年龄上限|视角|命名风格）</span>
          <textarea v-model="genCfg.personasText" class="x-input x-textarea gen-mono" rows="8"></textarea>
              </label>
              <label class="gen-cfg-block">
                <span>生成 prompt</span>
          <textarea v-model="genCfg.promptTemplate" class="x-input x-textarea" rows="12"></textarea>
                <span class="fhint">{business} {offer} {audience} {regionLine} {contact} {site} {count} {suggested} {banned} {bioMin} {bioMax} {genderMin} {genderMax}</span>
              </label>
              <div class="gen-cfg-ops">
                <button class="x-mini" :disabled="genCfgBusy" @click="saveGenCfg">{{ genCfgBusy ? '保存中…' : '保存' }}</button>
                <button class="x-mini" :disabled="genCfgBusy" @click="resetGenCfg">恢复默认</button>
                <span class="fhint">{{ genCfgMsg }}</span>
              </div>
            </div>
          </details>

          <div class="gen-tools">
            <button
              class="x-mini hi"
              :disabled="genBusy || genAllRunning || !genForm.business.trim()"
              @click="genAll()"
            >{{ genAllRunning ? '跑着…' : '一键生成（预览）' }}</button>
            <button
              class="x-mini"
              :disabled="genBusy || genAllRunning || !genForm.business.trim()"
              @click="genProfiles()"
            >{{ genBusy === 'text' ? '生成中…' : '生成名字 / 用户名 / 签名' }}</button>
            <button
              class="x-mini"
              :disabled="genBusy || genAllRunning || !genNeedAvatar"
              @click="genAvatars()"
            >{{ genBusy === 'img' ? '出头像中…' : `AI 生成头像（${genNeedAvatar} 张）` }}</button>
            <button
              class="x-mini"
              :disabled="genBusy || genAllRunning || !genNeedAvatar"
              @click="genAvatars(true)"
            >本地头像（{{ genNeedAvatar }} 张）</button>
            <span class="x-spacer"></span>
            <button class="x-mini" @click="genToggleAll">{{ genAllOn ? '全部不选' : '全部选中' }}</button>
            <button class="x-mini" :disabled="genBusy || genAllRunning" @click="genClearAll">清空全部</button>
          </div>

          <div class="gen-table">
            <div class="gen-row gen-head">
              <span></span>
              <span>头像</span>
              <span>名字</span>
              <span>用户名</span>
              <span>签名</span>
            </div>
            <div v-for="(s, i) in genForm.slots" :key="s.env" class="gen-row" :class="{ off: !s.on }">
              <input v-model="s.on" type="checkbox" class="chk" />
              <div class="gen-ava" :title="s.avatar ? '点这里换成本地图片' : '点这里挑一张你已有的图'" @click="genPickAvatar(i)">
                <img v-if="s.preview" :src="s.preview" alt="" />
                <span v-else>＋</span>
              </div>
              <input v-model="s.name" class="x-input" placeholder="空 = 生成" @input="s.dirty = true" />
              <input v-model="s.username" class="x-input mono" placeholder="空 = 生成" @input="s.dirty = true" />
              <textarea v-model="s.bio" class="x-input gen-bio" rows="2" placeholder="空 = 生成" @input="s.dirty = true" />
            </div>
          </div>

          <p v-if="genForm.warn" class="fhint gen-warn">{{ genForm.warn }}</p>
          <p v-if="genCoolHint" class="fhint gen-warn">{{ genCoolHint }}</p>
          <p class="fhint">{{ genHint }}</p>
          <!-- 出图进度（2026-12-19）：一批 20 张要跑二十分钟，以前只有滚动日志，看不出跑到第几张 -->
          <div v-if="genAvaProg" class="gen-ava-prog">
            <span>第 {{ genAvaProg.index + 1 }}/{{ genAvaProg.total }} 张</span>
            <span v-if="genAvaProg.failed" class="gen-ava-fail">失败 {{ genAvaProg.failed }} 张</span>
            <button class="x-mini" @click="cancelGenAvatars">取消</button>
          </div>
          <div v-if="genLogs.length" class="gen-logs">
            <div v-for="(l, i) in genLogs.slice(-6)" :key="i">{{ l }}</div>
          </div>
        </div>
        <div class="pf">
          <span class="x-tip">勾着「覆盖已有资料」时生成会重出全部格子（你手改过的格子除外）。头像点一下换成你自己的图。</span>
          <span class="x-spacer"></span>
          <button class="x-mini" @click="closeGen">取消</button>
          <button class="x-btn" :disabled="genBusy || genAllRunning || !genApplyCount" @click="genApply()">
            写进 {{ genApplyCount }} 个号
          </button>
        </div>
      </div>
    </div>

    <!-- 任务进行中：右下角进度抽屉 -->
    <!-- 粘贴导入（2026-12-13）：老板要「除了上传文件，直接复制粘贴也能识别」。
         内容来源换成剪贴板，解析/分环境/查重全走同一条路（主进程 planImport 只换了输入），
         所以粘贴能做的事和文件一模一样，不会出现两套口径。 -->
    <Teleport to="body">
      <div v-if="pasteOpen" class="mask">
        <div class="panel paste-panel">
        <div class="ph">
          <h3>粘贴账号</h3>
          <button class="dbtn" @click="pasteOpen = false">×</button>
        </div>
        <div class="pbody">
          <p class="fhint">
            一行一个号，列用竖线 <code>|</code> 或制表符隔开，顺序：用户名 | 密码 | 邮箱 | 邮箱密码 | 地区 | 2FA。
            没有的列留空就行（连着的空列也认），从表格里整块复制过来也能识别。
          </p>
          <textarea
            v-model="pasteText"
            class="paste-box"
            spellcheck="false"
            placeholder="demo_user_01|ExampleOnly!|gb|DEMO2FASECRETAAAA&#10;demo_user_02|ExampleOnly!|gb|DEMO2FASECRETBBBB"
          ></textarea>
          <p class="fhint">
            已粘贴 {{ pasteLines }} 行<template v-if="pasteLines"> · {{ pasteChars }} 字符</template>
          </p>
        </div>
        <div class="pf">
          <button class="x-mini hl" :disabled="!pasteLines" @click="doPasteImport">识别并导入</button>
          <span class="x-spacer"></span>
          <button class="x-mini" @click="pasteOpen = false">取消</button>
        </div>
        </div>
      </div>
    </Teleport>

    <!-- 导入预览（2026-12-03）：只在解析有疑问时才出现 —— 某行切不出用户名密码、
         同一文件里列数不一致。全干净时直接导入，不拦人。 -->
    <div v-if="importReview" class="mask">
      <div class="panel">
        <div class="ph">
          <h3>导入预览</h3>
          <button class="dbtn" @click="importReview = null">×</button>
        </div>
        <div class="pbody">
          <p v-if="importReview.meta" class="fhint">
            读到 {{ importReview.meta.total }} 行 · 认出 {{ importReview.meta.parsed }} 行<template v-if="importReview.meta.splitter"> · 分隔符：{{ importReview.meta.splitter }}</template><template v-if="importRange"> · 将分到 {{ importRange }}</template>
          </p>
          <p v-else class="fhint">{{ importReview.message || '这个文件读不出账号' }}</p>

          <div class="frow">
            <span>这是哪个平台的账号文件？</span>
            <select v-model="importPlatform" class="x-select" @change="rePreview">
              <option v-for="p in envPlatList" :key="p.key" :value="p.key">{{ p.emoji }} {{ p.name }}</option>
            </select>
          </div>

          <template v-if="importIssues.length">
            <p class="fhint" style="color: var(--warn)">下面这些行识别不出来，导入时会跳过：</p>
            <div class="preview">
              <div v-for="it in importIssues.slice(0, 8)" :key="it.line" class="irow">
                <b>第 {{ it.line }} 行：</b>{{ it.reason }}
                <code>{{ it.text.slice(0, 60) }}</code>
              </div>
              <div v-if="importIssues.length > 8" class="irow">还有 {{ importIssues.length - 8 }} 行…</div>
            </div>
          </template>
          <p v-else class="fhint">每一行都认出来了。</p>
        </div>
        <div class="pf">
          <button
            class="x-mini hl"
            :disabled="importBusy || !(importReview.meta && importReview.meta.parsed)"
            @click="confirmImport"
          >跳过问题行，导入 {{ importReview.meta ? importReview.meta.parsed : 0 }} 个</button>
          <span class="x-spacer"></span>
          <button class="x-mini" @click="importReview = null">取消</button>
        </div>
      </div>
    </div>

    <div
      v-if="drawerOpen"
      class="drawer"
      @mouseenter="pauseAutoClose"
      @mouseleave="resumeAutoClose"
    >
      <div class="dh">
        <span v-if="busyAll" class="spin"></span>
        <span v-else class="done-ic">
          <svg viewBox="0 0 24 24"><path d="m5 13 4 4L19 7" /></svg>
        </span>
        {{ busyAll ? taskTitle : (taskFailed ? '任务已结束 · ❌ 有失败（不自动关，看完点 ×）' : autoCloseLeft > 0 ? `任务已结束 · ${autoCloseLeft}s 后关` : '任务已结束') }}
        <span class="x-spacer"></span>
        <button class="dbtn copy" title="把全部日志复制到剪贴板" @click="copyLogs">
          <svg viewBox="0 0 24 24"><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M6 15H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v1" /></svg>
          复制日志
        </button>
        <button class="dbtn" @click="lines = []">清空</button>
        <button v-if="busyAll" class="dbtn danger" @click="cancelTask">中止</button>
        <button v-else class="dbtn" @click="closeDrawer">×</button>
      </div>
      <div ref="logBox" class="log">
        <div v-for="(l, i) in lines" :key="i" class="logline" :class="lineClass(l)">{{ l }}</div>
      </div>
      <div class="bar"><i :style="{ width: progressPct + '%' }"></i></div>
      <div class="dmsg">{{ summary }}</div>
    </div>
    <!-- 账号详情抽屉：点账号头像或展开面板里的「详情」打开 -->
    <AccountDrawer
      :row="detailRow"
      :platform-label="detailRow ? platformLabel(platformOf(detailRow)) : ''"
      :last-publish="detailRow && publishTimes[detailRow.env] ? fmtPublishAt(publishTimes[detailRow.env].at) : ''"
      @close="closeDetail"
      @start="r => { closeDetail(); launch(r, 'launch'); }"
      @health="() => { closeDetail(); openHealth(); }"
      @more="r => { closeDetail(); openRowMenuFor(r.env); }"
    />
    <!-- 复制反馈 -->
    <div v-if="toast" class="toast">{{ toast }}</div>
  </div>
</template>

<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
// 平台清单（和「平台」页、后端 PREFIX 共用一份，见 src/renderer/platforms.js）
import { allPlatforms, envPlatforms } from '../platforms.js';
import AccountDrawer from '../components/AccountDrawer.vue';
import { nameAllowed, usernameAllowed } from '../../rename-cooldown.js';

// 轮询只是兜底（已有 onAccountProgress / onPublishTimesUpdated 推送），拉长到 15 秒减少主进程同步开销
const POLL_MS = 15000;
const hasIpc = typeof window !== 'undefined' && !!window.xnowpost?.listAccounts;
const list = ref([]);
const publishTimes = ref({}); // env → { at, date, session, title }
const base = ref('');
const loadError = ref('');
// 内核没开时主进程只读配置里的账号，登录态和资料都拿不到 —— 界面要说清楚，
// 否则一排「需登录」会让老板以为号全掉了。
const kernelOffline = ref(false);
const busy = ref(false);
const keyword = ref('');
/* 行内展开：操作列原本 300px 塞 6 个文字按钮，把表格撑到 1050px，
   而 1100 宽窗口的内容区只有 754px —— 每次看账号都得横向拖。
   现在主操作（启动/停止）留在行内，其余 4 个收进「⋯」打开的面板里。 */
/* 行内「⋯」的浮层菜单（2026-12-20）：以前点开是展开一整行，行高一倍、号一多要滚半天。
   现在渲染成 fixed 定位的竖排小菜单（Teleport 到 body，否则表格 overflow 会裁掉），
   点遮罩、滚动表格、选中任一项都收起。 */
const rowMenu = ref(null); // { env, row, top, right }
/* 菜单估算高度：6 个按钮 + 顶部环境名，实测约 223px。留 232 做判断，
   贴着窗口底部的行要往上翻，否则最后几项（删除）落在屏外点不到（复审 2026-12-21 必修①）。 */
const ROW_MENU_H = 232;
function toggleRowMenu(row, ev) {
  if (rowMenu.value && rowMenu.value.env === row.env) { rowMenu.value = null; return; }
  const r = ev.currentTarget.getBoundingClientRect();
  const below = r.bottom + 6;
  const maxTop = Math.max(8, window.innerHeight - ROW_MENU_H - 8);
  // 往下放不下就翻到贴底（并保证顶边不出屏）；right 同样夹住，窄窗口下菜单左边不会跑到屏外
  const top = below + ROW_MENU_H > window.innerHeight ? maxTop : Math.min(below, maxTop);
  const right = Math.min(Math.max(8, Math.round(window.innerWidth - r.right)), Math.max(8, window.innerWidth - 148));
  rowMenu.value = { env: row.env, row: row, top: top, right: right };
}
function closeRowMenu() { rowMenu.value = null; }
/* 详情抽屉里点「更多操作」→ 关掉详情，直接把这个号的 ⋯ 浮层打开（原来靠展开行，现在要定位按钮） */
function openRowMenuFor(env) {
  const row = list.value.find((r) => r.env === env);
  const btn = document.querySelector(`[data-row-menu="${CSS.escape(String(env))}"]`);
  if (!row || !btn) return;
  toggleRowMenu(row, { currentTarget: btn });
}
/* 菜单项统一从缓存里取 row / env 再关菜单：写成 @click="closeRowMenu(); openX(rowMenu.row)"
   会在 closeRowMenu() 把 rowMenu 置 null 之后才求值 rowMenu.row → 直接抛 null.row */
function rowMenuAction(action) {
  const cur = rowMenu.value;
  if (!cur) return;
  const row = cur.row;
  const env = cur.env;
  rowMenu.value = null;
  if (action === 'detail') return openDetail(row);
  if (action === 'sync') return syncProfiles(env);
  if (action === 'edit') return openEdit(row);
  if (action === 'cred') return openCred(row);
  if (action === 'login') return startLogin(env, { force: inCooldown(row) });
  if (action === 'remove') return openRemove(row);
}

// 账号详情抽屉（2026-12-13）：点账号头像或展开面板里的「详情」打开，纯展示 + 三个动作出口
const detailRow = ref(null);
function openDetail(row) { detailRow.value = row; }
function closeDetail() { detailRow.value = null; }
const fileName = ref('');
const pickedPath = ref('');
/** 批量登录的待确认信息；非 null 时页面上弹确认卡片（2026-12-03 复审 E）。 */
const batchAsk = ref(null);

/** 顶部「批量登录」：先让 startLogin 把平台校验跑完，校验通过它会把 batchAsk 填上并停下。 */
function askBatchLogin() {
  if (!hasIpc || busyAll.value) return;
  startLogin(undefined, { ask: true });
}

/** 确认卡片上点「开始登录」。 */
function confirmBatchLogin() {
  if (!batchAsk.value) return;
  batchAsk.value = null;
  startLogin(undefined, { confirmed: true });
}
const avatars = ref({});
/* 2026-12-06 C 方案：精简模式。
   老板在 1026×846 的虚拟机里看 7 个号，8 列挤成一堆 —— 密码/出口IP/最后发布
   这三列不是每次都要看，收起来后让出的宽度全给「账号/邮箱」，
   昵称和邮箱才能一行放下。开关状态记在本地，下次打开还是上次的选择。 */
const compact = ref(localStorage.getItem('xnowpost.acct.compact') === '1');
function toggleCompact() {
  compact.value = !compact.value;
  localStorage.setItem('xnowpost.acct.compact', compact.value ? '1' : '0');
}
/* 2026-12-12：卡片宽度 ≤800 时，下面 @container 规则会把「出口 IP / 上次在线 / 最后发布」
   三列 display:none，实际可见只剩 6 列。但展开行的 colspan 仍按完整模式 9 算 →
   展开行跨列数超过可见列数，Chromium 在 table-layout:fixed 下会把剩余宽度收回、各列按声明值
   重算，六列一起缩、「操作」列连 ⋯ 一起左移约 148px（老板报的「点 ⋯ 列表往左移」）。
   这里用 ResizeObserver 跟 CSS 同阈值（800）判定窄容器，让 colspan 与可见列数保持一致。 */
const listCardEl = ref(null);
const autoNarrow = ref(false);
const narrowCols = computed(() => compact.value || autoNarrow.value);
let cardRo = null;
const toast = ref('');
/* 2026-12-01 审查 P0-3：账号页的「新建账号」入口（选平台 → 建环境 + 绑平台） */
const showNew = ref(false);
const adding = ref(false);
const platList = allPlatforms();

/* 2026-12-03：导入必须先选平台 —— 环境号按平台分配（TikTok→TK、Instagram→INS、YouTube→YT）。
   选过的记在本地，下次打开还是它，不用每次重选。 */
const envPlatList = envPlatforms();
const importPlatform = computed({
  get: () => {
    try {
      return localStorage.getItem('xnowpost.importPlatform') || 'tiktok';
    } catch {
      return 'tiktok';
    }
  },
  set: (v) => {
    try {
      localStorage.setItem('xnowpost.importPlatform', v);
    } catch {
      /* 存不了只影响下次要不要重选，不拦着导入 */
    }
  },
});
/* 导入预览窗：只在解析有疑问时才出现（分隔符认不出 / 某行缺列 / 同一文件里列数不一致）。
   全干净就直接导入 —— 每次都拦着让人点确认，用户会闭着眼点掉，真出问题时也照点。 */
const importReview = ref(null);
const importBusy = ref(false);
/* 粘贴导入（2026-12-13，老板：「能不能批量登陆除了上传文件，还可以直接复制粘贴也能识别的呀？」）
   和选文件共用同一套解析/分配/查重，只是内容来源从「磁盘」换成「剪贴板」，
   所以不另起一套逻辑 —— 粘贴走不通的东西，文件也一样走不通，不会出现两套口径。 */
const pasteOpen = ref(false);
const pasteText = ref('');
function openPaste() {
  pasteText.value = '';
  pasteOpen.value = true;
}
/* 空行不算行数：从表格复制过来常带一堆空行，按真实账号行数报数才不吓人 */
const pasteLines = computed(() => pasteText.value.split(/\r?\n/).filter((s) => s.trim()).length);
const pasteChars = computed(() => pasteText.value.length);
const importIssues = computed(() => {
  const r = importReview.value;
  if (!r) return [];
  // blocking 的排前面：那是真读不出来的行
  return (r.issues || [])
    .slice()
    .sort((a, b) => Number(!!b.blocking) - Number(!!a.blocking) || a.line - b.line);
});
const importRange = computed(() => {
  const envs = (importReview.value?.plan || []).filter((x) => !x.duplicate).map((x) => x.env);
  if (!envs.length) return '';
  const uniq = [...new Set(envs)];
  return uniq.length === 1 ? uniq[0] : `${uniq[0]}~${uniq[uniq.length - 1]}`;
});

async function addOne(platform) {
  if (adding.value) return;
  const api = window.xnowpost;
  if (!api || typeof api.addPlatformAccount !== 'function') {
    toast.value = '当前版本不支持新建账号，请更新应用后再试';
    return;
  }
  adding.value = true;
  try {
    const r = await api.addPlatformAccount({ platform });
    if (r && r.ok) {
      const node = r.exit && r.exit.host ? `（出口 ${r.exit.host}）` : '';
      toast.value = `已新建环境 ${r.env}${node} —— 在下面列表里点「登录」`;
      showNew.value = false;
      await refresh(true);
    } else {
      toast.value = `新建失败：${r?.message || '未知原因'}`;
    }
  } catch (e) {
    toast.value = `新建异常：${String(e.message || e)}`;
  } finally {
    adding.value = false;
  }
}
let toastTimer = null;

const running = ref(false); // 登录/资料任务是否在跑（含自动同步）
const editing = ref(false); // 资料修改任务是否在跑
const syncing = ref(false);

/* 删除账号（2026-11-13）：被平台限制的号要删掉换新号 */
const removeTarget = ref(null);   // 要删的那一行
const removeConfirm = ref('');    // 用户输入的环境名
const removing = ref(false);
const removeMsg = ref('');
const removeSteps = ref([]);
/**
 * 2026-11-30：是否「连这条 SK5 一起删掉」。
 * 不勾 = 只从台账摘掉，SK5 回到闲置池给新号用（默认，省额度）；
 * 勾上 = 从 SK5 清单里彻底删（IP 被平台标记过才需要）。
 */
const removeDropSk5 = ref(false);

function openRemove(row) {
  removeTarget.value = row;
  removeConfirm.value = '';
  removeMsg.value = '';
  removeSteps.value = [];
  removeDropSk5.value = false;
}
function closeRemove() {
  if (removing.value) return;
  removeTarget.value = null;
  removeConfirm.value = '';
  removeMsg.value = '';
  removeSteps.value = [];
  removeDropSk5.value = false;
}
/** 点环境名：复制到剪贴板 + 直接填进确认框（一步到位，2026-11-14 用户要求） */
async function copyAndFillRemove() {
  const env = removeTarget.value?.env;
  if (!env) return;
  removeConfirm.value = String(env);      // 先填，保证即使剪贴板失败也能确认
  await copy(env, '环境名');               // 再复制（toast 会提示已复制）
}

/* ── 账号健康自检（2026-11-14）：把"为什么会被要求验证"变成红黄绿灯 ── */
const healthBusy = ref(false);
const healthOpen = ref(false);
const healthData = ref(null);
const healthForceIp = ref(false);

/** 体检原始行（ipKey / ipCountry / sameIpCount 都在这里，逐行 find 太啰嗦） */
function rawOf(env) {
  return (healthData.value?.raw || []).find((x) => x.env === env) || {};
}
/** ipKey 正常是 IP；测不到时主进程会填环境名当分组键，别把它当 IP 显示 */
function isIp(v) {
  return /^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(String(v || ''));
}

const HEALTH_LABEL = { ok: '正常', warn: '注意', bad: '有风险' };

async function openHealth(force = false) {
  if (!hasIpc || healthBusy.value) return;
  healthBusy.value = true;
  healthOpen.value = true;
  try {
    const r = await window.xnowpost.accountsHealth({ force: force || healthForceIp.value });
    if (!r || r.ok === false) {
      healthData.value = { error: r?.message || '体检失败' };
      return;
    }
    healthData.value = r;
  } catch (e) {
    healthData.value = { error: String(e.message || e) };
  } finally {
    healthBusy.value = false;
  }
}

function closeHealth() {
  healthOpen.value = false;
}

async function doRemove() {
  const row = removeTarget.value;
  if (!row || removing.value) return;
  if (removeConfirm.value.trim().toUpperCase() !== String(row.env).toUpperCase()) {
    removeMsg.value = '输入的环境名不一致，没有删除';
    return;
  }
  removing.value = true;
  removeMsg.value = '';
  try {
    const r = await window.xnowpost.removeAccount({
      env: row.env,
      confirm: removeConfirm.value.trim(),
      // 2026-11-30：把「这条 SK5 要不要一起删」带给主进程（默认 false = 只释放回闲置池）
      dropNode: !!removeDropSk5.value,
    });
    if (!r || r.ok === false) {
      removeMsg.value = r?.message || '删除失败';
      removeSteps.value = r?.steps || [];
      return;
    }
    removeSteps.value = r.steps || [];
    removeMsg.value = '';
    toast.value = `已删除 ${row.env}`;
    // 稍等一下让用户看到结果，再关面板刷新列表
    setTimeout(async () => {
      removing.value = false;
      closeRemove();
      await refresh(true);
    }, 1200);
    return;
  } catch (e) {
    removeMsg.value = String(e.message || e);
  } finally {
    removing.value = false;
  }
}
const taskKind = ref('login');
const lines = ref([]);
/**
 * 2026-12-02 新增：登录进度改由脚本用 `@@PROGRESS i/N ENV 阶段` 主动报。
 * 原来数日志里 ✅/❌ 的行数 —— 脚本一个号打两行（结论 + 汇总），
 * 再加「✅ 已登录」「✅ 这步完成了」这类过程行，进度会跳成 20/10 甚至直接 96% 卡住。
 */
const prog = ref({ done: 0, total: 0, phase: '', env: '' });
const drawerOpen = ref(false);
const logBox = ref(null);
let offProgress = null;
let offPublishTimes = null;
let offProfilesUpdated = null;
let pollTimer = null;
/* 改资料收尾的那次 1.5 秒兜底刷新（组件卸载要取消，否则卸载后还在调 IPC） */
let doneRetryTimer = null;
/* refresh 的发起序号：并发两次时只认最后发起的那批结果，避免后返回的旧数据覆盖新数据 */
let refreshSeq = 0;
/**
 * 任务结束后日志浮窗**自己关掉**（老板 2026-12-04：「你这个日志窗口怎么不倒计时 10s 关闭呢」）。
 *
 * 两条约束缺一不可：
 *  · 倒计时到 0 → 自动关（不然跑完一屏都是它，还得手动点 ×）；
 *  · **鼠标停在浮窗上就暂停**（日志还没看完的时候不能被抢走），挪开重新给 10 秒。
 */
const AUTO_CLOSE_SEC = 10;
const autoCloseLeft = ref(0);
let autoCloseTimer = null;

function stopAutoClose() {
  if (autoCloseTimer) {
    clearInterval(autoCloseTimer);
    autoCloseTimer = null;
  }
  autoCloseLeft.value = 0;
}

/**
 * 这次任务到底成没成（2026-12-04 老板要求：失败就别自动关浮窗）。
 * 判据只看 ❌ 行：脚本失败（密码被拒 / 人机验证 / 环境打不开）和主进程失败
 * （冷却跳过、没凭据）都带 ❌，成功路径不会出现。
 */
const taskFailed = computed(() => lines.value.some((l) => /❌/.test(String(l))));

function startAutoClose() {
  stopAutoClose();
  /**
   * 失败不自动关（2026-12-04 老板原话：「失败原因我得看得见」）。
   * 以前不管成败一律 10 秒关，TK18 那次「点了登录没反应」的提示一闪就没了，
   * 用户以为程序坏了 —— 现在失败就停在屏幕上，等他自己点 × 或复制日志。
   */
  if (taskFailed.value) {
    autoCloseLeft.value = 0;
    return;
  }
  autoCloseLeft.value = AUTO_CLOSE_SEC;
  autoCloseTimer = setInterval(() => {
    if (autoCloseLeft.value <= 1) {
      stopAutoClose();
      closeDrawer();
      return;
    }
    autoCloseLeft.value -= 1;
  }, 1000);
}

/** 鼠标进浮窗：停表（正在看日志） */
function pauseAutoClose() {
  stopAutoClose();
}

/** 鼠标离开浮窗：任务已结束且还开着 → 重新给 10 秒 */
function resumeAutoClose() {
  if (!busyAll.value && drawerOpen.value && !autoCloseLeft.value && lines.value.length && !taskFailed.value) startAutoClose();
}

const busyAll = computed(() => running.value || syncing.value || editing.value);
const taskTitle = computed(() =>
  taskKind.value === 'login' ? '批量登录进行中' : taskKind.value === 'edit' ? '正在修改账号资料' : '正在拉取账号资料',
);

/**
 * ⚠️ 这段 watch 必须写在 busyAll 定义**之后**（2026-12-04 真机踩到：放在前面报
 * 「Cannot access 'busyAll' before initialization」，整个账号页白屏）。
 */
watch(busyAll, (now, before) => {
  if (before && !now && drawerOpen.value) startAutoClose();
  else if (now) stopAutoClose();
});

/**
 * 账号异常（停用/要验证）：**cookie 有效不等于能用**。
 *
 * 2026-11-18 修的真 bug：`loggedCount` 原来只判 `loggedIn === true`，把 INS01（要验证）
 * 一起算进"已登录 16/16"，而页头同时写着"账号异常 1 个" —— 两个数字自相矛盾，
 * 用户看着 KPI 满格，实际有一个号发不了也养不了。这里先算异常，再把它从"已登录"里剔掉。
 */
/**
 * 登录失败台账的人话翻译（2026-12-03 复审 C）。
 * 键来自 scripts\tk-login-batch.mjs 的 res.step —— 那边只写代码，翻译放界面。
 */
const FAIL_LABEL = {
  'bad-password': '密码错误',
  challenge: '要人机验证',
  fill: '登录页没填进去',
  'open-login': '打不开登录页',
  banned: '被判封禁',
  cancelled: '手动中止',
};
function failLabel(code) {
  return FAIL_LABEL[String(code || '')] || (code ? String(code) : '登录失败');
}
/**
 * 24 小时冷却判定（2026-12-04 老板要求：锁住时按钮变「强制登录」）。
 * 数值必须和 scripts/tk-login-batch.mjs:89-90 的 COOLDOWN_N / COOLDOWN_MS 一致。
 * 界面也要判的原因：脚本被冷却拦下时只打一行「跳过」、连浏览器都不开，
 * 用户在界面上看到的就是「点了登录没反应」（TK18 2026-12-04 就是这样 0 成功 0 失败）。
 */
const COOLDOWN_N = 3;
const COOLDOWN_MS = 24 * 3600 * 1000;
function inCooldown(r) {
  const f = r && r.loginFail;
  if (!f || Number(f.n || 0) < COOLDOWN_N) return false;
  const at = Date.parse(f.at || '');
  if (!at) return true; // 时间戳读不出来按锁着算：宁可显式给「强制登录」，也别静默跳过
  return Date.now() - at < COOLDOWN_MS;
}
function loginFailTitle(r) {
  const f = (r && r.loginFail) || {};
  const when = f.at ? ago(f.at) + '前' : '上次';
  return `${failLabel(f.last)}（${when}，累计 ${f.n || 1} 次）—— 台账在 data\\login-failures.json`;
}
const isBadState = (r) => r.accountState === 'suspended' || r.accountState === 'challenge';
const badStateCount = computed(() => list.value.filter(isBadState).length);
const loggedCount = computed(() => list.value.filter((r) => r.loggedIn === true && !isBadState(r)).length);
const needLoginCount = computed(() => list.value.filter((r) => r.loggedIn === false).length);
/** 内核里还没有环境目录的号：点「批量登录」时脚本要现建（每个 20~40 秒），先说清这个数 */
const noEnvCount = computed(() => list.value.filter((r) => !r.exists).length);
/** 需要人动手的总数：要登录 + 停用/要验证（KPI 第二格，比只报"需登录"诚实） */
// 2026-12-03 复审 D：这个数原来是「需登录 + 异常」，模板里一次都没用过（又一处死代码）。
// 改成「最近登录失败」—— 这才是用户点进来要处理的东西。
// 2026-12-04 老板口径：缺 2FA / 邮箱密码不进这个数，那类缺项整条不提示。
const needFixCount = computed(() => list.value.filter((r) => r.loginFail && r.loginFail.n).length);
const runningCount = computed(() => list.value.filter((r) => r.running).length);
const profiledCount = computed(() => list.value.filter((r) => r.profileAt).length);

/**
 * 平台筛选（2026-11-13 用户口径「每个不同的平台是要分开的，不要混在一起」）。
 * 账号页原来把 TK01 和 INS01 混在一张表里、没有任何平台标识 ——
 * 加 Ins 之后这里必须先能分开看，否则改资料/看登录态全靠记环境名。
 *
 * ⚠️ 兜底顺序（2026-11-13 又修）：配置里没有这条（纯环境，比如刚建的 INS01）时，
 * `r.platform` 是空串，以前一律落到 'tiktok' → 界面上 Ins 号被标成「TikTok」，
 * 用户看到的就是"我明明建的是 Ins 号，怎么显示 TikTok"。现在按环境名前缀猜。
 */
const platformFilter = ref('all');
const guessPlatformByName = (env) => (/^(INS|IG)/i.test(String(env || '')) ? 'instagram' : '');
const platformOf = (r) => {
  const fromCfg = String((r && r.platform) || '').toLowerCase();
  if (fromCfg) return fromCfg;
  return guessPlatformByName(r && r.env) || 'tiktok';
};
const platformOptions = computed(() => {
  const set = new Set(list.value.map(platformOf));
  return [...set].sort();
});
const platformCounts = computed(() => {
  const m = {};
  for (const r of list.value) {
    const p = platformOf(r);
    m[p] = (m[p] || 0) + 1;
  }
  return m;
});
function platformLabel(p) {
  return ({ tiktok: 'TikTok', instagram: 'Instagram', xiaohongshu: '小红书', youtube: 'YouTube', facebook: 'Facebook', x: 'X' })[String(p || '').toLowerCase()] || p || '未知';
}

const filtered = computed(() => {
  const k = keyword.value.trim().toLowerCase();
  const pf = platformFilter.value;
  let rows = list.value;
  if (pf !== 'all') rows = rows.filter((r) => platformOf(r) === pf);
  if (!k) return rows;
  return rows.filter(
    (r) =>
      r.env.toLowerCase().includes(k) ||
      (r.username || '').toLowerCase().includes(k) ||
      (r.nickname || '').toLowerCase().includes(k),
  );
});

/** 优先用脚本报的 @@PROGRESS（准）；老脚本没这行时退回数 ✅/❌ 行（会双计，仅兜底） */
const doneCount = computed(() => {
  if (prog.value.total) return Math.min(prog.value.done, prog.value.total);
  return lines.value.filter((l) => /✅|❌/.test(l)).length;
});
const totalCount = computed(() => {
  if (prog.value.total) return prog.value.total;
  const t = lines.value.join('\n');
  const m = t.match(/合计：要跑\s*(\d+)/) || t.match(/目标\s*(\d+)\s*个环境/);
  return m ? Number(m[1]) : 0;
});
const progressPct = computed(() => {
  if (!busyAll.value) return lines.value.length ? 100 : 0;
  if (!totalCount.value) return 8;
  return Math.min(96, Math.round((doneCount.value / totalCount.value) * 100));
});
const summary = computed(() => {
  if (busyAll.value) {
    if (!totalCount.value) return prog.value.phase ? `${prog.value.env} ${prog.value.phase}` : '正在准备…';
    // 正在跑第 done+1 个 —— 让用户一眼看出「第几个 / 共几个 / 这个号在干什么」
    const cur = Math.min(totalCount.value, doneCount.value + 1);
    return `正在跑第 ${cur} / ${totalCount.value} 个${prog.value.env ? `：${prog.value.env} ${prog.value.phase}` : ''}，可随时中止`;
  }
  const ok = lines.value.filter((l) => /✅/.test(l)).length;
  const bad = lines.value.filter((l) => /❌/.test(l)).length;
  return `结束：成功 ${ok} 个，失败 ${bad} 个`;
});

/* 2026-12-06：密码明文不再显示（列宽只剩 40px），点行内眼睛即复制密码，
   所以「显示/隐藏密码」这套状态（revealed / toggleReveal / toggleAll）全部删掉。 */

function notify(text) {
  toast.value = text;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toast.value = ''), 1800);
}

async function copy(text, label = '内容') {
  const v = String(text || '');
  if (!v) return notify(`${label}为空`);
  const r = await window.xnowpost.copyText(v);
  if (!r.ok) return notify(`复制失败：${r.message}`);
  // 密码不回显到屏幕上（截图/录屏会漏），只说复制了几位
  if (label === '密码') return notify(`已复制密码（${v.length} 位）`);
  notify(`已复制${label}：${v.length > 28 ? v.slice(0, 26) + '…' : v}`);
}

/**
 * 出口显示（2026-11-30 用户口径：「这些端口的显示我觉得有些多余」）。
 *
 * 原来显示 `本地 1103` —— 那是浏览器进内核的本地入口，看不出「这个号从哪个 IP 出去」。
 * 现在优先用台账里的出口 IP（`accounts:list` 的 `exitIp`），拿不到才退回原来的写法。
 */
function shortProxy(row) {
  const ip = String(row?.exitIp || '').trim();
  if (ip) return ip;
  const p = row?.proxy;
  if (!p) return '直连';
  // 表格里只留 host:port，协议放 title —— 否则整列都被 "socks5 " 吃掉
  const raw = String(p).replace(/^(socks5|socks4|http|https):\/\//i, '');
  // 127.0.0.1:1103 是浏览器内核自己起的本地代理端口，主机名零信息量，
  // 而整串在表格里会被列宽截成「127.0.0.1:11…」—— 端口反而看不见（2026-11-18 截图发现）。
  // 只留端口，完整地址继续放 title。
  const m = /^(?:127\.0\.0\.1|localhost|0\.0\.0\.0):(\d+)$/i.exec(raw);
  if (m) return `本地 ${m[1]}`;
  return raw;
}
function fmt(n, label) {
  const s = String(n == null ? '' : n).trim();
  if (!s) return '—';
  const v = Number(s);
  if (!Number.isFinite(v)) return s;
  return v >= 10000 ? `${(v / 10000).toFixed(1)}万` : v.toLocaleString('en-US');
}
function ago(iso) {
  if (!iso) return '—';
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return '—';
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (s < 90) return '刚刚';
  if (s < 3600) return `${Math.round(s / 60)}分`;
  if (s < 86400) return `${Math.round(s / 3600)}小时`;
  return `${Math.round(s / 86400)}天`;
}
function lineClass(l) {
  if (/✅/.test(l)) return 'ok';
  if (/❌/.test(l)) return 'bad';
  if (/⚠️|人机验证/.test(l)) return 'warn';
  if (/──|═══|合计|目标/.test(l)) return 'head';
  return '';
}

async function loadAvatars(rows) {
  if (!hasIpc) return;
  const next = { ...avatars.value };
  let changed = false;
  for (const r of rows) {
    if (!r.hasAvatar) continue;
    // 缓存键 = 内容哈希（没有哈希才退回时间戳）。只看时间戳时，
    // 「同一张文件名、内容被换成另一张」不会触发重载，界面就会一直显示旧头像。
    const key = r.avatarSha ? `sha:${r.avatarSha}` : `at:${r.avatarAt || ''}`;
    if (next[r.env] && next[r.env + ':at'] === key) continue;
    const uri = await window.xnowpost.getAccountAvatar(r.env);
    if (uri) {
      next[r.env] = uri;
      next[r.env + ':at'] = key;
      changed = true;
    }
  }
  if (changed) avatars.value = next;
}

/* ── 出口连通探活（2026-12-13）────────────────────────────────────────
 * 老板口径：「出口 IP 这一列能换成 SK5 连通这个吗」。照「环境」页那套：进页面自动测、并发 5。
 *
 * 为什么不用现成的「健康体检」（accounts:healthCheck）：那是全量体检（出口 IP + 资料 +
 * 同 IP 复用 + 今日发布），32 个号跑一遍 20 秒往上，还要落到弹窗里看；这一列只想知道
 * 「这条出口现在通不通、往返多少毫秒」，一个请求就够。
 *
 * 为什么不全部并发：32 条同时问 IP 服务会把出口带宽打满，请求特征也更像脚本；5 条一批是
 * 速度和不惊动平台之间的折中（实测 32 条约 10 秒出全）。
 */
const ipProbe = ref({});
const probingIp = ref(new Set());
const IP_BATCH = 5;

async function probeIpOne(row) {
  const env = row.env;
  probingIp.value.add(env);
  const t0 = performance.now();
  try {
    const r = await window.xnowpost.ipCheckBrowserEnv(env);
    const ms = Math.max(1, Math.round(performance.now() - t0));
    /**
     * `ok:true` 但没读到 IP **不能算通**：内核在代理被 RST 时返回的是
     * `{exit_ip:null, sources:[{error:"ConnectionResetError"}]}`，只看 ok 会把死节点
     * 显示成绿色（环境页 2026-12-12 就是被这个假绿骗过一轮批量登录）。
     */
    if (r?.ok && r.ip) ipProbe.value[env] = { ok: true, ms, ip: r.ip, place: r.place || '' };
    else if (r?.ok) ipProbe.value[env] = { ok: false, detail: '探活没读到出口 IP（代理被重置或节点已死）' };
    else ipProbe.value[env] = { ok: false, detail: r?.message || '未知原因' };
  } catch (e) {
    ipProbe.value[env] = { ok: false, detail: String(e?.message || e) };
  } finally {
    probingIp.value.delete(env);
  }
}

async function probeAllIp() {
  if (!hasIpc || !window.xnowpost?.ipCheckBrowserEnv) return;
  // 没配出口的号不探：它走直连，探出来的不是这个号的真实出口，绿了也是误导
  const list = filtered.value.filter((r) => (r.proxy || r.exitIp) && r.exists !== false && !probingIp.value.has(r.env));
  if (!list.length) return;
  let cursor = 0;
  const worker = async () => {
    while (cursor < list.length) {
      const r = list[cursor++];
      // eslint-disable-next-line no-await-in-loop
      await probeIpOne(r);
    }
  };
  await Promise.all(Array.from({ length: Math.min(IP_BATCH, list.length) }, worker));
}

async function refresh(silent = false) {
  if (!hasIpc) return;
  const seq = ++refreshSeq;
  if (!silent) busy.value = true;
  try {
    const r = await window.xnowpost.listAccounts();
    // 期间又发起了一次刷新（改资料收尾连刷两次 / 6 秒轮询撞上）：本次结果可能比对方旧，直接丢掉
    if (seq !== refreshSeq) return;
    if (r.ok) {
      list.value = r.list || [];
      base.value = r.base || '';
      kernelOffline.value = !!r.offline;
      loadError.value = '';
      if (!list.value.length && r.debug) {
        loadError.value = `主进程只拿到 0 个环境（profiles=${r.debug.profiles}, config=${r.debug.cfgAccounts}）`;
      }
      loadAvatars(list.value);
    } else {
      loadError.value = r.message || '读取失败';
    }
  } catch (e) {
    loadError.value = String(e.message || e);
  } finally {
    if (!silent) busy.value = false;
  }
}

/**
 * 每个账号最后一次发布成功的时间。
 * 主进程监听 publish-ledger.jsonl，发布成功的瞬间会主动推一次（onPublishTimesUpdated）；
 * 这里的轮询只是兜底（比如发布进程写完账本就被杀掉）。
 */
async function loadPublishTimes() {
  if (!hasIpc || !window.xnowpost.getPublishTimes) return;
  try {
    const r = await window.xnowpost.getPublishTimes();
    if (r && r.ok) publishTimes.value = r.latest || {};
  } catch (_) { /* 读不到就保持上一次的值 */ }
}

/** 账本里的 ISO 时间 → 本地「10-18 23:17」 */
function fmtPublishAt(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

// ── 资料新鲜度（用户 2026-10-20 口径：「资料抓的不准，不及时」）─────────────
// 光有数字不够，得让人一眼看出「这是什么时候抓的」。
function profileAgeHours(iso) {
  if (!iso) return Infinity;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return Infinity;
  return (Date.now() - t) / 3600000;
}
function ageText(iso) {
  const h = profileAgeHours(iso);
  if (!Number.isFinite(h)) return '';
  if (h < 1 / 60) return '刚刚';
  if (h < 1) return `${Math.max(1, Math.round(h * 60))} 分钟前`;
  if (h < 24) return `${Math.round(h)} 小时前`;
  return `${Math.round(h / 24)} 天前`;
}
function shortTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
function fullTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleString('zh-CN', { hour12: false });
}

function publishTitle(env) {
  const t = publishTimes.value[env];
  if (!t) return '';
  const at = new Date(t.at);
  const full = Number.isNaN(at.getTime()) ? t.at : at.toLocaleString('zh-CN', { hour12: false });
  return `最后一次发布成功：${full}\n会话：${t.date || ''}/${t.session || ''}\n标题：${t.title || '（未记录）'}`;
}

/**
 * 导入账号文件（2026-12-03 重做）：
 *   选文件 → 先让主进程**只解析、不写盘**（importAccountPreview）→
 *     · 完全干净 → 直接导入，不打扰（大多数情况走这条）
 *     · 有疑问（某行切不出用户名密码 / 同一文件里列数不一致）→ 弹预览窗把问题摆出来
 * 为什么不一上来就弹窗确认：每次都拦着，用户会闭着眼点「确认」，真出问题时也照点。
 */
async function pickFile() {
  if (!hasIpc) return;
  const p = await window.xnowpost.pickAccountFile();
  if (!p) return;
  pickedPath.value = p;
  fileName.value = p.split(/[\\/]/).pop();
  await previewImport(p);
}

/** 粘贴导入的入口：把剪贴板文本当「文件内容」交给预览/导入，走的是同一条路 */
async function doPasteImport() {
  const text = pasteText.value;
  if (!text.trim()) return;
  pasteOpen.value = false;
  await previewImport(null, text);
}

/* ── 导入记录（2026-12-14）─────────────────────────────────────────
   老板要「按时间做记录，方便溯源」。数据在主进程的 data/account-imports.jsonl，
   这里只负责读出来摆给人看 —— 不在这边缓存，每次点开都重新读，免得看到旧账。 */
const importLogOpen = ref(false);
const importLogBusy = ref(false);
const importLogRows = ref([]);
const importLogFile = ref('');
/** 当前展开的是哪一条：`批次下标:账号下标` 拼成，只有一个能开着 */
const ilogPick = ref('');
/** 密码默认打码，点「显示」才明文（复制不受影响，复制永远给明文） */
const ilogShowPw = ref(false);

/** 单项复制：老板要「账号 密码 等这些可以单独点击复制」，所以按字段单独给按钮 */
async function copyLog(text, label) {
  const v = String(text || '');
  if (!v) return;
  try {
    await navigator.clipboard.writeText(v);
    push(`  ✅ 已复制${label || ''}`);
  } catch (_) {
    // 剪贴板权限被系统拦了时的兜底：拿一个临时 textarea + execCommand（Electron 里通常能成）
    try {
      const ta = document.createElement('textarea');
      ta.value = v;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      push(`  ✅ 已复制${label || ''}`);
    } catch (e2) {
      push(`  ⚠️ 复制失败：${e2.message}`);
    }
  }
}

/** 时间显示成本机时区的「MM-DD HH:mm」，比对 ISO 串直观 */
function fmtImportTime(r) {
  const s = String(r.atLocal || r.at || '');
  if (!s) return '（无时间）';
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return s;
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

async function openImportLog() {
  importLogOpen.value = true;
  importLogBusy.value = true;
  importLogRows.value = [];
  ilogPick.value = '';
  ilogShowPw.value = false;
  try {
    const r = await window.xnowpost.importAccountLog?.({ limit: 200 });
    importLogRows.value = (r && r.rows) || [];
    importLogFile.value = (r && r.file) || '';
    if (r && r.backfilled) {
      push('  ℹ️ 这批记录是从账号库里每个号的时间戳反推的（标了「推断」），从今往后每次导入都会留真实流水。');
      drawerOpen.value = true;
    }
  } catch (e) {
    push(`  ⚠️ 读取导入记录失败：${e.message}`);
    drawerOpen.value = true;
  } finally {
    importLogBusy.value = false;
  }
}

async function previewImport(file, text) {
  const api = window.xnowpost;
  if (!api?.importAccountPreview) {
    // 内核还没接预览（用户装的是旧包）→ 退回老路直接导，别让功能整个不可用
    await doImport(file, text);
    return;
  }
  const r = await api.importAccountPreview(file, { platform: importPlatform.value, text });
  const blocking = (r.issues || []).filter((i) => i.blocking);
  const uneven = !!r.meta?.uneven;
  if (r.ok && !blocking.length && !uneven) {
    await doImport(file, text);
    return;
  }
  importReview.value = { ...r, file, text };
}

/** 预览窗里改了平台：只重算预览，**不自动导入**（用户只是想换个号段看看） */
async function rePreview() {
  const f = importReview.value?.file;
  const t = importReview.value?.text;
  if (!f && !t) return;
  const r = await window.xnowpost.importAccountPreview(f, { platform: importPlatform.value, text: t });
  importReview.value = { ...r, file: f, text: t };
}

/** 预览窗里点「跳过问题行，导入 N 个」 */
async function confirmImport() {
  const f = importReview.value?.file;
  const t = importReview.value?.text;
  if (!f && !t) return;
  importBusy.value = true;
  importReview.value = null;
  await doImport(f, t);
  importBusy.value = false;
}

/** 真导入：把用户名/密码/邮箱/地区写进状态文件，界面才能显示和复制密码 */
async function doImport(file, text) {
  const r = await window.xnowpost.importAccountFile(file, { platform: importPlatform.value, text });
  drawerOpen.value = true;
  lines.value = [];
  if (!r.ok) {
    push(`  ❌ 导入失败：${r.message}`);
    for (const it of (r.issues || []).slice(0, 5)) push(`     第 ${it.line} 行：${it.reason}`);
    await refresh(true);
    return;
  }
  const platName = (envPlatList.find((x) => x.key === importPlatform.value) || {}).name || importPlatform.value;
  const spl = r.meta?.splitter ? ` · 分隔符：${r.meta.splitter}` : '';
  push(`  ✅ 导入 ${r.count} 个账号（平台 ${platName}${spl}）`);
  for (const m of r.mapping || []) push(`     ${m.env} → @${m.username}${m.isNew ? '（新环境）' : ''}`);
  const skipped = (r.issues || []).filter((i) => i.blocking);
  if (skipped.length) {
    push(`  ⚠️ 跳过 ${skipped.length} 行：${skipped.map((i) => `第 ${i.line} 行（${i.reason}）`).join('；')}`);
  }
  push('  提示：老账号留在原环境、新账号自动排新环境；这一步只读文件、不会登录，要登录请点「批量登录」。');
  push(file ? `  📁 用的是这个文件：${file}（下次点「导入账号文件」还会打开这个目录）` : '  📋 来源：粘贴的文本（没落盘，导入完就不留原件了）');
  await refresh(true);
}

/** 生成一份标准格式的模板（2026-12-03）：格式五花八门是导入失败的头号原因 */
async function downloadTemplate() {
  const api = window.xnowpost;
  drawerOpen.value = true;
  const r = api?.importAccountTemplate ? await api.importAccountTemplate() : null;
  if (r && r.ok) push(`  📄 模板已生成：${r.path}`);
  else push('  ⚠️ 模板功能还没接上，先照这个格式写：用户名----密码----邮箱----邮箱密码----地区');
}

/* ── 导出账号（2026-12-05）─────────────────────────────────────────
   老板要「指定或批量选择账号导出账号文件」。勾了 = 只导勾选的，没勾 = 全部。
   纯文本、一个号一段，密码/邮箱/2FA 都摆出来 —— 能直接剪切给人，也能存成 txt 留底。 */
const exportOpen = ref(false);
const exportText = ref('');
const exportCount = ref(0);

function buildExportText(rows) {
  // 2026-12-05 老板口径：跟导入格式一致，只留账号信息（用户名 / 密码 / 邮箱 / 邮箱密码 / 2FA），
  // 分隔符统一用竖线 `|` —— import-parse.js 的 SPLITTERS 里有 /[|｜]+/，导出的文件能原样再导回来。
  // 尾部空列直接去掉（没邮箱没 2FA 的号就是 `用户名|密码`）；中间空列留空即可，
  // `a|b||totp` 切出来的中间空段会被保留，后面的列不会往前串位。
  return rows
    .map((r) => {
      const cols = [r.username, r.password, r.email, r.emailPassword, r.totpSecret].map((v) => String(v || ''));
      while (cols.length > 2 && !cols[cols.length - 1]) cols.pop();
      return cols.map((v) => v || ' ').join('|');
    })
    .join('\n');
}

function openExport() {
  const rows = selected.value.length ? list.value.filter((r) => selected.value.includes(r.env)) : list.value;
  if (!rows.length) return;
  exportText.value = buildExportText(rows);
  exportCount.value = rows.length;
  exportOpen.value = true;
}

async function copyExport() {
  try {
    await navigator.clipboard.writeText(exportText.value);
    notify(`已复制 ${exportCount.value} 个账号`);
  } catch (e) {
    notify(`复制失败：${e.message}`);
  }
}

async function saveExport() {
  if (!hasIpc) return;
  try {
    const r = await window.xnowpost.exportAccountsText({
      text: exportText.value,
      defaultName: `xnow-账号-${new Date().toISOString().slice(0, 10)}`,
    });
    if (r && r.ok) notify(`已保存 ${exportCount.value} 个账号：${r.file}`);
    else if (r && !r.canceled) notify(`保存失败：${r.message || '未知原因'}`);
  } catch (e) {
    notify(`保存失败：${e.message}`);
  }
}

async function openInbox() {
  await window.xnowpost.openAccountInbox();
}

async function launch(row, action) {
  busy.value = true;
  const r = await window.xnowpost.launchAccountEnv(row.env, action);
  // 成功不用弹抽屉：行内状态 + 自动同步就够了；失败才需要把日志亮出来
  if (!r.ok) {
    drawerOpen.value = true;
    push(`  ${action === 'stop' ? '停止' : '启动'} ${row.env} 失败：${r.message}`);
  }
  busy.value = false;
  refresh(true);
}

/**
 * 备份账号文件：收件箱（安装目录\import\accounts）里的 txt/csv 复制到数据目录并打包 zip。
 * 为什么要它：文件放安装目录是用户要求的（好找），代价是**卸载/重装会跟着删掉**；
 * 这个按钮一键留底，zip 在 %APPDATA%\xnowpost\backups\account-files\ 下，重装后随便挪回去。
 */
async function backupFiles() {
  if (!hasIpc) return;
  drawerOpen.value = true;
  push('  正在备份收件箱里的账号文件…');
  try {
    const r = await window.xnowpost.backupAccountFiles();
    if (!r.ok) {
      push(`  ❌ ${r.message || '备份失败'}`);
      return;
    }
    push(`  ✅ 已备份 ${r.count} 个账号文件（${(r.bytes / 1024).toFixed(1)} KB）`);
    push(`  目录：${r.dir}`);
    if (r.zip) push(`  压缩包：${r.zip}`);
    else push('  ⚠️ 压缩包没生成（目录里的副本还在，可以直接拷走）');
    push('  提示：这个备份**不含**密码/邮箱（那些在 data\\env-accounts.json 里），要连凭据一起备份请单独拷那个文件。');
  } catch (e) {
    push(`  ❌ ${e.message}`);
  }
}

/**
 * 凭据编辑弹窗（点密码格里的 ✎ / 未导入的「+ 添加」）。
 * 目的：用户 2026-10-24「不能有按钮添加密码吗」—— 不再要求手写 txt 文件。
 * 保存只写本地凭据文件（+ 自动重写加密备份），**不登录、不动 cookie**。
 */
async function openCred(row) {
  // 邮箱要分清「完整邮箱」和 TikTok 给的脱敏串（k***e@outlook.com）：
  // 脱敏串只当提示（placeholder），**绝不能预填进输入框** —— 否则一保存就把脱敏串当成真邮箱存下来。
  const mail = String(row.email || '');
  const masked = mail.includes('*') ? mail : '';
  credForm.value = {
    env: row.env,
    username: row.username || '',
    password: row.password || '',
    email: masked ? '' : mail,
    emailMasked: masked,
    emailPassword: row.emailPassword || '',
    totpSecret: row.totpSecret || '',
    region: row.region || '',
    showPwd: !row.password, // 没密码时直接显示输入框内容，省一次点击
  };
}

async function saveCred() {
  const f = credForm.value;
  if (!f || credSaving.value) return;
  credSaving.value = true;
  try {
    const r = await window.xnowpost.saveAccountCredentials({
      env: f.env,
      username: f.username,
      password: f.password,
      email: f.email,
      emailPassword: f.emailPassword,
      totpSecret: f.totpSecret,
      region: f.region,
    });
    if (!r || !r.ok) {
      notify(`保存失败：${(r && r.message) || '未知错误'}`);
      return;
    }
    drawerOpen.value = true;
    push(`  ✅ ${f.env} 凭据已保存${f.password ? `（密码 ${f.password.length} 位）` : '（密码为空）'}`);
    /**
     * 2026-12-06：密码改过 → 主进程顺手清掉这个号的失败台账（见 main.js accounts:saveCredentials）。
     * 必须说出来：否则用户不知道「按钮从强制登录变回登录」是为什么，也不确定还要不要再点强制。
     */
    if (r.failCleared) push(`  🧹 ${f.env} 的登录失败记录已清除（检测到密码变了）—— 按钮已恢复正常「登录」`);
    if (r.backup && r.backup.ok) push(`  🔐 加密备份已更新：${r.backup.fileCount} 个文件`);
    else push('  ⚠️ 加密备份没更新成功（凭据已写盘，备份下次再补）');
    credForm.value = null;
    await refresh(true);
  } catch (e) {
    notify(`保存失败：${e.message}`);
  } finally {
    credSaving.value = false;
  }
}

/** 一键备份凭据（加密包，系统 DPAPI） */
async function backupSecrets() {
  if (!hasIpc) return;
  drawerOpen.value = true;
  push('  正在写凭据加密包…');
  try {
    const r = await window.xnowpost.backupAccountSecrets();
    if (!r || !r.ok) {
      push(`  ❌ 凭据备份失败：${(r && (r.reason || r.message)) || '未知原因'}`);
      return;
    }
    push(`  ✅ 凭据备份完成：${r.fileCount} 个文件`);
    push(`  文件：${r.file}`);
    push(`  规则：每天一份、留最近 ${r.keepDays} 天；启动时若发现凭据文件丢了/坏了会自动从这里恢复。`);
  } catch (e) {
    push(`  ❌ ${e.message}`);
  }
}

async function backupAll() {
  busy.value = true;
  drawerOpen.value = true;
  push('  正在备份 cookie…');  const r = await window.xnowpost.backupAccountCookies(list.value.map((x) => x.env));
  const ok = (r.out || []).filter((x) => x.ok).length;
  const bad = (r.out || []).filter((x) => !x.ok).length;
  push(`  ${bad ? '⚠️' : '✅'} cookie 备份完成：成功 ${ok} 个${bad ? `，失败 ${bad} 个` : ''}`);
  push(`  目录：${r.dir}`);
  busy.value = false;
}

async function copyLogs() {
  const text = lines.value.join('\n').trim();
  if (!text) return notify('日志是空的');
  const r = await window.xnowpost.copyText(text);
  notify(r.ok ? `已复制 ${lines.value.length} 行日志` : `复制失败：${r.message}`);
}

function closeDrawer() {
  stopAutoClose();
  drawerOpen.value = false;
  lines.value = [];
}

function push(text) {
  /**
   * 2026-12-02：脚本用 `@@` 开头的行报「机器可读状态」，不往日志里写（写了用户也看不懂）。
   *   @@PROGRESS 3/10 TK05 正在登录   → 正在跑第 3 个
   *   @@RESULT ok|bad TK05            → 这个号跑完了，完成数 +1
   */
  const m = /^@@(\w+)\s+(.+)$/.exec(String(text || '').trim());
  if (m) {
    const [, kind, rest] = m;
    if (kind === 'PROGRESS') {
      const mm = /^(\d+)\/(\d+)\s+(\S+)\s*(.*)$/.exec(rest);
      if (mm) prog.value = { done: Math.max(0, Number(mm[1]) - 1), total: Number(mm[2]), env: mm[3], phase: mm[4] || '' };
    } else if (kind === 'RESULT') {
      prog.value = { ...prog.value, done: Math.min(prog.value.total || 1e9, prog.value.done + 1) };
    }
    return;
  }
  lines.value.push(text);
  nextTick(() => {
    if (logBox.value) logBox.value.scrollTop = logBox.value.scrollHeight;
  });
}

async function startLogin(only, opts = {}) {
  if (!hasIpc || busyAll.value) return;
  /**
   * 单号登录：只对「有账号名/环境名」的号走 --only。
   * 原来写死 `/^TK\d+$/i` —— Ins 的 INS01 根本匹配不上，点行尾「登录」会变成**全量登录**。
   * 2026-11-13 加平台时改成：像环境名的都认。
   * 2026-11-29 再补：传了号但解析不出环境名（老记录 env 为空）时**必须停下**，
   * 不能退回 undefined —— 那等于点一个号把全部环境开一遍（10 个浏览器窗口）。
   */
  const rawOnly = typeof only === 'string' ? only.trim() : '';
  const onlyEnv = /^[A-Za-z]{2,}\d+$/.test(rawOnly) ? rawOnly : undefined;
  if (rawOnly && !onlyEnv) {
    notify(`${rawOnly} 还没绑定指纹环境，不能单号登录（先到「环境」页给它分配一个环境）`);
    return;
  }
  /**
   * 平台：单号登录按这个号自己的平台；顶部「批量登录」按当前筛选的平台
   * （筛选是"全部"时默认 tiktok —— 两个平台的账号文件格式不同，不能混在一轮里）。
   */
  let plat = 'tiktok';
  if (onlyEnv) {
    const row = list.value.find((r) => String(r.env).toUpperCase() === onlyEnv.toUpperCase());
    plat = platformOf(row);
  } else if (platformFilter.value !== 'all') {
    plat = platformFilter.value;
  }
  /**
   * 2026-12-02 补：批量登录只有 TikTok / Instagram 有脚本。
   * 以前筛到 YouTube / Facebook / X 点「批量登录」，会被静默派给 TikTok 脚本，
   * 开一堆 TikTok 登录页（2026-11-15 用户踩过「点登录却开 TikTok」）。
   */
  const BATCH_PLATFORMS = ['tiktok', 'instagram'];
  if (!onlyEnv && !BATCH_PLATFORMS.includes(plat)) {
    notify(`${platformLabel(plat)} 没有批量登录，只能一个个登：请点号后面的「登录」；要批量请把顶部筛选切到 TikTok 或 Instagram`);
    return;
  }
  if (plat !== 'tiktok' && typeof window.xnowpost.runAccountLogin === 'function') {
    push(`  登录平台：${platformLabel(plat)}`);
  }

  /**
   * YouTube / Facebook / X 这些**没有批量登录脚本**的平台，走「登录并抓资料」：
   *   打开环境 → 导航到该平台 → 每 5 秒查登录态 → 登录成功 → 同一浏览器里抓资料
   *   → **窗口保持开启**（祥哥：「再执行发布或者养号采集任务的时候你不能关呀」）
   *
   * 老的 `runAccountLogin` 会 spawn `tk-login-batch.mjs`（TikTok 专用），
   * 对这些平台等于去开 TikTok 登录页 —— 那是 2026-11-15 祥哥踩到的"点了登录却开 TikTok"。
   */
  const NO_BATCH_LOGIN = ['youtube', 'facebook', 'x', 'xiaohongshu'];
  if (onlyEnv && NO_BATCH_LOGIN.includes(plat) && typeof window.xnowpost.loginAndSync === 'function') {
    taskKind.value = 'login';
    running.value = true;
    lines.value = [];
    drawerOpen.value = true;
    push(`  登录方式：打开浏览器等你在里面登录 ${platformLabel(plat)}，登录成功后自动抓资料（窗口不会关）`);
    try {
      const r = await window.xnowpost.loginAndSync({ env: onlyEnv, platform: plat });
      if (r && r.code === 0) push('  ✅ 已登录并抓到资料 —— 窗口保持开启，可以直接跑发布/养号/采集');
      else if (r && r.code === 2) push('  ⏱️ 超时没检测到登录（浏览器窗口留着，可以继续操作）');
      else push(`  ⚠️ 登录任务结束（退出码 ${r?.code ?? '?'}）`);
    } catch (e) {
      push(`  ❌ ${e.message}`);
    } finally {
      running.value = false;
      await refresh(true);
    }
    return;   // 不走下面的 tk-login-batch 流程
  }

  // 2026-12-03 复审 E：批量登录必须二次确认。走到这里说明平台校验都过了，
  // 只差「真的要开浏览器吗」这一问；行尾单号登录（onlyEnv 有值）不弹。
  if (!onlyEnv && opts.ask && !opts.confirmed) {
    batchAsk.value = {
      plat,
      platLabel: platformLabel(plat),
      sourceLabel: selected.value.length
        ? `你勾选的 ${selected.value.length} 个号（没勾的不会登）`
        : pickedPath.value
          ? `你刚选的那份：${fileName.value}`
          : '收件箱里最新的那个账号文件（程序自己去翻）',
      gap: 60,
    };
    return;
  }

  taskKind.value = 'login';
  running.value = true;
  lines.value = [];
  prog.value = { done: 0, total: 0, phase: '', env: '' };
  drawerOpen.value = true;
  if (opts.force) push(`  ⚠️ 强制登录：忽略 ${COOLDOWN_N} 次失败后的 24 小时冷却，这个号会被真实试一次（TikTok 那边次数有限）`);
  push('  正在启动登录任务…');
  try {
    const r = await window.xnowpost.runAccountLogin({
      file: pickedPath.value || undefined,
      only: onlyEnv,
      // 强制登录（2026-12-04）：忽略脚本的 24 小时冷却；只有行尾「强制登录」按钮会传 true
      noCooldown: plat === 'tiktok' ? !!opts.force : false,
      // 2026-12-03 复审 F：批量登录只跑勾选的号（没勾就走文件/收件箱，保持老行为）
      /**
       * 2026-12-04 修：单号「登录」以前只传 --only，号源还是「上次导入的那份 txt」——
       * 文件里没有这个号就 0 成功 0 失败（TK12 就是这样：界面上像「点了没反应」）。
       * 现在单号也传 envs，主进程直接从 env-accounts.json 取这个环境自己的凭据生成名单。
       */
      envs: onlyEnv ? [onlyEnv] : selected.value.length ? [...selected.value] : [],
      gap: 60,
      platform: plat,
    });
    if (!r.ok && r.message) push(`  ❌ ${r.message}`);
    else {
      // 有环境被跳过就必须说出来：只显示「退出码 0」会让人以为勾的号全登上了（复审 M1）
      if (r.skipped && r.skipped.length) push(`  ⚠️ 跳过 ${r.skipped.length} 个环境（没账号也没邮箱，或没密码）：${r.skipped.join(' / ')}`);
      push(`  进程结束（退出码 ${r.code}）`);
    }
  } catch (e) {
    push(`  ❌ ${e.message}`);
  } finally {
    running.value = false;
    await refresh(true);
    /**
     * 2026-12-06（老板：「强制登陆报失败后，我想手动点忘记密码 邮箱重置来登陆，但是它又自己把窗口给我关了」）：
     * 主进程已改成「单号失败保留浏览器窗口」（main.js 里按单个号自动加 --keep-on-fail）。
     * 这里必须把话说明白 —— 否则用户看到一行 ❌ 就以为又白跑一次，不知道窗口还开着等他操作。
     * 批量（勾了多个号）不留窗口，所以这句只在单号时说。
     */
    if (onlyEnv && taskFailed.value) {
      push(`  🪟 ${onlyEnv} 的浏览器窗口已保留：可以在里面点「忘记密码 / Reset password」走邮箱验证码重置，弄完回这里点「刷新」`);
    }
    /**
     * 2026-12-06 老板口径：「登录成功，账号头像 / 数据信息 / 粉丝 / 关注这些不顺便一起采集呢」
     *
     * 老规则（2026-10-24「为什么又拉取全部账号呀，我有下指令吗」）防的是扫码后自动拉**全部**环境，
     * 一次开 10 个窗口各 30 秒。这里只抓**本次登录范围内、登录成功、资料还空着**的号，
     * 数量上限 = 这次点了几个号，不碰其他环境。
     *
     * 没指定范围（顶部按钮没勾选 = 走文件批量）时不自动抓：那种情况一次可能登 20 个号，
     * 抓资料会把窗口排成长队，也可能你只想先看登录结果。
     */
    const loginScope = onlyEnv ? [onlyEnv] : (selected.value.length ? [...selected.value] : []);
    /**
     * 2026-12-06 老板实测：「TK04 是刚刚登陆的账号，但是账号信息资料等都没有显示」。
     *
     * 根因：这里原来还要求 `row.loggedIn === true`。而 `loggedIn` 是主进程**读 cookie 库**
     * 算出来的（main.js:5043 `item.running ? true : ck.loggedIn`），登录脚本刚退出、
     * 浏览器刚关，cookie 库这一刻的 sessionid 还没稳定 → 读成 false → 号被筛掉，
     * 抓资料一步都没跑（`account-profiles.json` 里根本没有 TK04 这个键）。
     *
     * 改判据：只看「这次点的号 + 资料还空着」。这些号是老板刚登录的，
     * 抓一次不会错；真没登上，抓资料脚本自己会报「未登录」并把原因带回来。
     */
    /**
     * 2026-12-06 追加（老板：「需要输入邮箱验证码的时候，我还没来得及填，窗口就自动关掉了」）：
     * **登录失败就别再抓资料** —— 抓资料会重新打开同一个环境的浏览器，
     * 把老板正在里面填验证码的窗口顶掉。之前这里不看结果，失败也照抓，
     * 于是「窗口自己没了」。失败时窗口该留给他手动操作，不能被我们抢走。
     */
    const needProfile = taskFailed.value
      ? []
      : loginScope.filter((env) => {
          const row = list.value.find((r) => r.env === env);
          return row && !row.profileAt;
        });
    if (needProfile.length) await collectAfterLogin(needProfile);
    else if (list.value.some((r) => !r.profileAt)) {
      push('  提示：刚登录的号还缺头像/粉丝等资料，需要就点行尾「抓资料」（只抓那一个环境）。');
    }
  }
}

/**
 * 扫码加号：没有账号密码的号只能手机扫码。点一次 = 建/用一个空号环境（TK11…）→
 * 浏览器弹出二维码 → 你手机扫 → 扫完自动读用户名、写配置、备份 cookie、关窗口。
 * 一次加多个就多点几次（登录任务同时只允许一个在跑）。
 */
async function startQrLogin() {
  if (!hasIpc || busyAll.value) return;
  taskKind.value = 'login';
  running.value = true;
  lines.value = [];
  drawerOpen.value = true;
  push('  扫码加号：正在打开环境并生成二维码…');
  push('  提示：浏览器窗口会自动顶到最前，手机 TikTok → 我 → 右上角扫码；');
  push('        不想加了就直接关掉那个浏览器窗口（会当失败处理，不会占用环境）。');
  try {
    const r = await window.xnowpost.runAccountLogin({ qr: true, qrCount: 1, gap: 60 });
    if (!r.ok && r.message) push(`  ❌ ${r.message}`);
    else {
      // 有环境被跳过就必须说出来：只显示「退出码 0」会让人以为勾的号全登上了（复审 M1）
      if (r.skipped && r.skipped.length) push(`  ⚠️ 跳过 ${r.skipped.length} 个环境（没账号也没邮箱，或没密码）：${r.skipped.join(' / ')}`);
      push(`  进程结束（退出码 ${r.code}）`);
    }
  } catch (e) {
    push(`  ❌ ${e.message}`);
  } finally {
    running.value = false;
    await refresh(true);
    // 注意：这里**不要**自动去「抓全部资料」。
    // v1.6.76 曾在这里 `if (list.value.some(r => !r.profileAt)) syncProfiles()`，
    // 结果用户扫完码，程序自己把 10 个环境全开了一遍（每个 30 秒、窗口一个个闪），
    // 用户根本没下过这个指令（2026-10-24 明确反问「为什么又拉取全部账号呀，我有下指令吗」）。
    // 用户名登录流程自己已经读到了（/tiktokstudio 的 @ 链接），缺的只是头像/粉丝数，
    // 需要就让用户自己点行尾「抓资料」。
    if (list.value.some((r) => !r.profileAt)) {
      push('  提示：新号还缺头像/粉丝/获赞等资料，需要就点行尾「抓资料」（只抓那一个环境）。');
    }
  }
}

async function syncProfiles(only) {
  if (!hasIpc) return;
  if (busyAll.value) {
    notify('有任务在跑，等它结束再抓资料');
    return;
  }
  /**
   * 单号 / 勾选多个 / 全部（2026-11-13 用户口径：
   * 「不能只是指定的账号抓资料吗，必须要全部抓吗」）：
   *   · 行尾「抓资料」传 row.env → 只抓那一个
   *   · 顶部按钮有勾选         → 只抓勾选的（selected）
   *   · 顶部按钮没勾选         → 才抓全部
   * 以前顶部那个按钮不管勾选，一律全量跑 —— 21 个环境要十几分钟，
   * 中间一堆没登录/没资料的号全报错，用户以为程序坏了。
   */
  const envs = typeof only === 'string'
    ? [only]
    : (selected.value.length ? [...selected.value] : []);
  taskKind.value = 'profile';
  syncing.value = true;
  lines.value = [];
  drawerOpen.value = true;
  push(envs.length
    ? `  正在拉取资料（指定 ${envs.length} 个号：${envs.join('、')}）…`
    : `  正在拉取全部账号资料（${list.value.length} 个号，会比较久）…`);
  try {
    const r = await window.xnowpost.syncAccountProfiles({
      only: typeof only === 'string' ? only : undefined,
      envs: envs.length ? envs : undefined,
      gap: 3,
    });
    if (!r.ok && r.message) push(`  ❌ ${r.message}`);
    else {
      // 有环境被跳过就必须说出来：只显示「退出码 0」会让人以为勾的号全登上了（复审 M1）
      if (r.skipped && r.skipped.length) push(`  ⚠️ 跳过 ${r.skipped.length} 个环境（没账号也没邮箱，或没密码）：${r.skipped.join(' / ')}`);
      push(`  进程结束（退出码 ${r.code}）`);
    }
  } catch (e) {
    push(`  ❌ ${e.message}`);
  } finally {
    syncing.value = false;
    await refresh(true);
  }
}

/**
 * 登录成功后顺手抓资料（2026-12-06）。
 *
 * 和 syncProfiles 的区别：**不清空 lines**（syncProfiles 第 1897 行有 lines.value = []）。
 * 登录任务已经写了一屏日志，这里再清空，用户会以为登录没跑过。
 * 只接受明确的 env 列表，不接「全部」——那是顶部「抓资料（全部）」按钮的事。
 */
async function collectAfterLogin(envs) {
  if (!hasIpc || !envs.length) return;
  syncing.value = true;
  taskKind.value = 'profile';
  push(`  ✅ 登录成功 ${envs.length} 个，顺手抓资料（头像 / 粉丝 / 关注 / 获赞）：${envs.join('、')}`);
  push('    每个号约 30 秒，窗口会一个个开，抓完自动关…');
  try {
    const r = await window.xnowpost.syncAccountProfiles({ envs, gap: 3 });
    if (r.ok) push('  ✅ 资料已更新，头像和粉丝数已填上');
    else push(`  ⚠️ 资料没抓全：${r.message || `退出码 ${r.code}`}`);
    if (r.skipped && r.skipped.length) push(`  ⚠️ 跳过 ${r.skipped.length} 个：${r.skipped.join(' / ')}`);
  } catch (e) {
    // 抓资料失败不能反过来影响登录结论：登录已经成功了，这只是锦上添花
    push(`  ⚠️ 抓资料失败（不影响登录）：${e.message}`);
  } finally {
    syncing.value = false;
    await refresh(true);
  }
}

async function cancelTask() {
  const r = await window.xnowpost.cancelAccountLogin();
  /**
   * 2026-12-02：中止不再是硬杀 —— 主进程先写「请停」标记，脚本自己关窗口、写报告再退，
   * 最多等 20 秒。所以这里按回执文案说，别再说「已请求」让用户以为点错了。
   */
  push(r.ok ? `  ⚠️ ${r.message || '已请求中止'}` : `  ${r.message}`);
}

/* ───────── 资料修改：单个 / 批量 ───────── */
const selected = ref([]);
const editForm = ref(null); // { env, username, platform, bioMax, link, linkOrig, name, nameOrig, newUsername, bio, bioOrig, avatar, avatarPreview, hint }
const batchForm = ref(null); // { nameTpl, bioTpl, avatar, avatarPreview }
// 凭据编辑（密码/邮箱/邮箱密码/2FA/地区）：点密码格里的 ✎ 打开
const credForm = ref(null); // { env, username, password, email, emailPassword, totpSecret, region, showPwd }
const credSaving = ref(false);

const allChecked = computed(() => filtered.value.length > 0 && filtered.value.every((r) => selected.value.includes(r.env)));
const someChecked = computed(() => filtered.value.some((r) => selected.value.includes(r.env)));
const canSubmitEdit = computed(() => {
  const f = editForm.value;
  if (!f) return false;
  /**
   * 弹窗现在会把「平台上已有的昵称/简介」回填进输入框，所以**有值不等于要改**。
   * 必须和原值比一次，否则「保存」按钮永远亮着，点一下就把原值重提交一遍
   * （昵称有 7 天冷却，重复提交同名会让平台判异常）。
   * 比较一律用 trim 后的值：和 submitEdit 的判据保持同一口径，
   * 否则「末尾多打一个空格」会让按钮亮着却提交不出内容（复审 2026-12-20 P2）。
   */
  const name = String(f.name || '').trim();
  const bio = String(f.bio || '').trim();
  const nameOrig = String(f.nameOrig || '').trim();
  const bioOrig = String(f.bioOrig || '').trim();
  const newUsername = String(f.newUsername || '').trim();
  const link = String(f.link || '').trim();
  const linkOrig = String(f.linkOrig || '').trim();
  // 平台上限各不相同，超了平台直接拒，这里先拦住（2026-12-20）
  const bioOver = String(f.bio || '').length > (f.bioMax || 80);
  return Boolean(
    !bioOver
    && ((name && name !== nameOrig)
    || (bio && bio !== bioOrig)
    || (link && link !== linkOrig)
    || f.avatar
    || (newUsername && newUsername !== f.username)),
  );
});

function toggleSelect(env) {
  selected.value = selected.value.includes(env) ? selected.value.filter((e) => e !== env) : [...selected.value, env];
}
function toggleAllSelect() {
  selected.value = allChecked.value ? [] : filtered.value.map((r) => r.env);
}

function openEdit(row) {
  const cur = String(row.nickname || '');
  /**
   * 「No bio yet.」是平台的空简介占位文案，不是用户写的 —— 存成空串，别回填进输入框。
   * 严格整串匹配（抓资料脚本已归一过一层，这里是兜底）：用 startsWith 会把真简介
   * 正好以「No bio」开头的号也清空（复审 2026-12-20 P3）。
   */
  const bioRaw = String(row.bio || '');
  const bio = /^no bio yet\.?$/i.test(bioRaw.trim()) ? '' : bioRaw;
  const platform = String(row.platform || '').toLowerCase()
    || (/^ins/i.test(String(row.env || '')) ? 'instagram' : 'tiktok');
  // 简介上限：TikTok 80 字、Instagram 150 字（网页版编辑框同此限制，超了平台直接拒）
  const bioMax = platform === 'instagram' ? 150 : 80;
  editForm.value = {
    env: row.env,
    username: row.username || '',
    platform,
    bioMax,
    link: String(row.link || ''),
    linkOrig: String(row.link || ''),
    // 昵称等于用户名（新号默认）时留空，避免用户以为要重复填一遍
    name: cur && cur !== row.username ? cur : '',
    nameOrig: cur, // 回填的原昵称：和它一样就不提交（改名有冷却）
    newUsername: '',
    bio,
    bioOrig: bio, // 回填的原简介：和它一样就不提交
    avatar: '',
    avatarPreview: avatars.value[row.env] || '',
    hint: row.username ? `当前 @${row.username}` : '这个环境还没登记用户名，先导入账号文件或登录一次',
  };
}

function closeEdit() {
  editForm.value = null;
}

async function pickAvatar(which) {
  const r = await window.xnowpost.pickAccountImage();
  if (!r || r.canceled) return; // 用户自己按了取消，不打扰
  if (!r.ok) {
    notify(`选图失败：${r.message || '未知错误'}`);
    return;
  }
  // 读成 data URI 做缩略图：渲染进程没有 file:// 权限。
  // （之前这里被我写成「清空预览」，所以选完图界面还是显示「无」，看起来像没反应）
  const pv = await window.xnowpost.previewAccountImage(r.path);
  const uri = pv && pv.ok ? pv.uri : '';
  if (which === 'single' && editForm.value) {
    editForm.value.avatar = r.path;
    editForm.value.avatarPreview = uri;
    editForm.value.hint = `头像：${r.name}${uri ? '' : '（预览失败，仍会上传原图）'}`;
  } else if (which === 'batch' && batchForm.value) {
    batchForm.value.avatar = r.path;
    batchForm.value.avatarPreview = uri;
  }
  notify(`已选择头像：${r.name}${uri ? '' : '（预览失败）'}`);
}
function baseName(p) {
  return String(p || '').split(/[\\/]/).pop() || '';
}
function clearAvatar(which) {
  if (which === 'single' && editForm.value) {
    editForm.value.avatar = '';
    editForm.value.avatarPreview = avatars.value[editForm.value.env] || '';
    editForm.value.hint = `当前 @${editForm.value.username || '?'}`;
  } else if (which === 'batch' && batchForm.value) {
    batchForm.value.avatar = '';
    batchForm.value.avatarPreview = '';
  }
}

/** 模板变量：{username} {nickname} {region} {env} {n} */
function tpl(str, row, index) {
  return String(str || '').replace(/\{(username|nickname|region|env|n)\}/gi, (_m, key) => {
    const k = String(key).toLowerCase();
    if (k === 'username') return row.username || '';
    if (k === 'nickname') return row.nickname || row.username || '';
    if (k === 'region') return (row.region || '').toUpperCase();
    if (k === 'env') return row.env;
    return String(index + 1);
  });
}

const batchRows = computed(() => {
  const f = batchForm.value;
  if (!f) return [];
  const rows = list.value.filter((r) => selected.value.includes(r.env));
  return rows.map((r, i) => {
    let bio = f.bioTpl ? tpl(f.bioTpl, r, i).trim() : '';
    /**
     * 简介里的网址（2026-12-20 第二轮，老板定的规矩）：
     *   · 账号**能挂主页链接**（profiles 里有 externalUrl，行上就是 `link`）→ 简介不写网址，省一行
     *   · 挂不了（没有 Website 栏 / 还没挂）→ 简介末尾自动补一条，方便引流
     * 只看「模板有内容」的行；模板里自己写了网址的不重复加。
     */
    const site = String(f.siteUrl || '').trim();
    if (bio && site && f.siteAuto !== false) {
      const hasLink = !!String(r.link || '').trim();
      const already = bio.toLowerCase().includes(site.toLowerCase());
      if (!hasLink && !already) bio = `${bio}\n${site}`;
    }
    return {
      env: r.env,
      username: r.username,
      name: f.nameTpl ? tpl(f.nameTpl, r, i).trim() : '',
      bio,
    };
  });
});

// ───────────── 一键改资料（2026-12-13） ─────────────
// 规则只有一条：格子里非空 = 用户定的，生成只补空的。
// 想重出某一项 = 把那个格子清空再点生成，不需要额外的「锁定」开关。
// 判断「值没变」不能直接比字符串：老板从平台抓回来的昵称可能带尾空格、大小写不一致，
// 用户名还可能被手填成 @xxx。判错一次就白烧一次改名冷却（TikTok 名字 7 天、用户名 30 天）。
const sameText = (a, b) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();
const sameUser = (a, b) => String(a ?? '').trim().replace(/^@+/, '').toLowerCase()
  === String(b ?? '').trim().replace(/^@+/, '').toLowerCase();

const genForm = ref(null);
const genBusy = ref(''); // '' | 'text' | 'img'
const genLogs = ref([]);
// 上次填过的业务信息（C6 2026-12-17）：以前每次开弹窗都把 business/contact/site 重置成空，
// 老板换一批号重出资料时同一段业务说明要再敲一遍。关弹窗时记下来，下次接着用。
let genBizCache = { business: '', contact: '', site: '' };

const genNeedAvatar = computed(() => {
  const f = genForm.value;
  if (!f) return 0;
  // 覆盖模式：平台上已有的头像也算「要出」（老板 2026-12-18：一键改资料头像没生成）。
  // 用户自己挑的图（s.avatar 非空）永远不动。
  const ow = f.overwrite === true;
  return f.slots.filter((s) => s.on && !s.avatar && (!s.hasAvatar || ow)).length;
});
const genAllOn = computed(() => {
  const f = genForm.value;
  return !!f && f.slots.length > 0 && f.slots.every((s) => s.on);
});
// 冷却期里的昵称（7 天）/ 用户名（30 天）写了也不会提交（tk-profile-edit 自己会跳过），
// 界面先拦：不进「写进 N 个号」的计数、不提交，并把原因写在表格上方（2026-12-19 复审 P1-9）。
const genNameReady = (s) => !!s.name.trim() && !sameText(s.name, s.origName) && nameAllowed(s.nameChangedAt || '').allowed;
const genUserReady = (s) => !!s.username.trim() && !sameUser(s.username, s.origUsername) && usernameAllowed(s.usernameChangedAt || '').allowed;
const genApplyCount = computed(() => {
  const f = genForm.value;
  if (!f) return 0;
  return f.slots.filter((s) => s.on && (s.avatar || s.bio.trim() || genNameReady(s) || genUserReady(s))).length;
});
/**
 * ISO 时间 → 本地年月日（2026-12-19）。
 * 以前直接 `nextAt.slice(0, 10)`：`src/rename-cooldown.js` 的 nextAt 是 `toISOString()`（UTC），
 * 东八区晚上 8 点以后算出来的到期点落在 UTC 的第二天，界面就报了个差一天的日期。
 * 只改显示口径，nextAt 的语义和 rename-cooldown.js 都不动。
 */
function localYmd(iso) {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

const genCoolHint = computed(() => {
  const f = genForm.value;
  if (!f) return '';
  const on = f.slots.filter((s) => s.on);
  const nameCd = on.filter((s) => s.nameChangedAt && !nameAllowed(s.nameChangedAt).allowed);
  const userCd = on.filter((s) => s.usernameChangedAt && !usernameAllowed(s.usernameChangedAt).allowed);
  if (!nameCd.length && !userCd.length) return '';
  const parts = [];
  if (nameCd.length) {
    const until = localYmd(nameAllowed(nameCd.map((s) => s.nameChangedAt).sort()[0]).nextAt);
    parts.push(`昵称 ${nameCd.length} 个号冷却中（最早 ${until} 后可改）`);
  }
  if (userCd.length) {
    const until = localYmd(usernameAllowed(userCd.map((s) => s.usernameChangedAt).sort()[0]).nextAt);
    parts.push(`用户名 ${userCd.length} 个号冷却中（最早 ${until} 后可改）`);
  }
  return `冷却期：${parts.join('，')} —— 这些字段已自动跳过不提交，其它字段照常改。`;
});
const genHint = computed(() => {
  const f = genForm.value;
  if (!f) return '';
  const blank = f.slots.filter((s) => s.on && !s.name.trim() && !s.bio.trim()).length;
  if (!blank) return '这一版是预览：满意就点右下角「写进 N 个号」；不满意直接改格子，或再点一次生成。';
  return `${blank} 个号的名字和签名还空着。填一句「你在做什么」再点「一键生成（预览）」 —— 换业务就换人设，不是套模板。`;
});

// ───────────── 头像来源 & 一键闭环（2026-12-17）─────────────
// 没配 SiliconFlow Key 的时候以前是「点了报错、头像永远空着」。
// 现在默认改走本地出图（不联网、不花钱），有 Key 也留一个「本地头像」按钮给不想烧钱的场合。
const genSfReady = ref(false);
// 一键三步之间的空档也要锁住按钮：每步结束都会复位 genBusy，中间那一瞬能点到下一步
const genAllRunning = ref(false);
// 「一键生成（预览）」①②两步的日志，点「写进 N 个号」时带进右下角抽屉 ——
// 弹窗一关日志就没了，不带过去用户追不到「这批资料怎么来的」（复审 2026-12-18 P2-6）
const genHeadLines = ref([]);

// 出图进度（2026-12-19）：null = 空闲。有值时才画「第 k/N 张 · 失败 M 张 · 取消」
const genAvaProg = ref(null);

/** 和 src/avatar-gen.js 同一条口径：占位符一律当没配（掩码保值，量得出来） */
function avatarKeyUsable(v) {
  const s = String(v || '').trim();
  return s.length >= 30 && !/^\*+$/.test(s);
}

async function loadGenAvatarSource() {
  try {
    const c = await window.xnowpost?.getConfig?.();
    genSfReady.value = !!(c && c.hasSiliconflowApiKey && avatarKeyUsable(c.siliconflowApiKey));
  } catch (_) {
    genSfReady.value = false;
  }
}

// ───────────── 生成用的配置：人设原型 / 禁用词 / prompt（2026-12-17）─────────────
// 这三样以前写死在 src/profile-gen.js，用户在界面上改不了。
// 存 config/profile-config.json，主进程每次生成前读一次 → 改完立刻生效。
const genCfg = ref({ bannedText: '', personasText: '', promptTemplate: '' })
const genCfgBusy = ref(false)
const genCfgMsg = ref('')
// 读配置成功过没有 —— 没读到就点保存会把禁用词写成一个空数组（复审 P1：
// 工具栏那一刻 IPC 挂了的话，用户一保存禁用词就永久失效，界面上还看不出发生了什么）
const genCfgLoaded = ref(false)

function personaLine(p) {
  const age = Array.isArray(p.age) ? `${p.age[0]}-${p.age[1]}` : '25-40'
  return `${p.key}|${p.label}|${age}|${p.angle || ''}|${p.nameStyle || ''}`
}

function parsePersonaLines(text) {
  return String(text || '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((line) => {
      const [key, label, age, angle, nameStyle] = line.split('|').map((x) => (x || '').trim())
      const m = /^(\d+)\s*-\s*(\d+)$/.exec(age || '')
      return {
        key: key || '', label: label || '',
        age: m ? [Number(m[1]), Number(m[2])] : [25, 40],
        angle: angle || '', nameStyle: nameStyle || '',
      }
    })
    .filter((p) => p.key && p.label)
}

function fillGenCfg(c) {
  const cfg = c || {}
  genCfg.value = {
    bannedText: (Array.isArray(cfg.bannedWords) ? cfg.bannedWords : []).join('\n'),
    personasText: (Array.isArray(cfg.personas) ? cfg.personas : []).map(personaLine).join('\n'),
    promptTemplate: cfg.promptTemplate || '',
  }
}

async function loadGenCfg() {
  // 每次重新打开弹窗都要重新确认一遍：不复位的话，同一会话里第二次读失败
  // 会拿着上次的"读成功过"继续放行（复审 P2 边界）
  genCfgLoaded.value = false
  try {
    const c = await window.xnowpost?.getProfileConfig?.()
    if (c) {
      fillGenCfg(c)
      genCfgLoaded.value = true
    }
  } catch (_) {}
}

async function saveGenCfg() {
  if (!genCfgLoaded.value) {
    genCfgMsg.value = '配置还没读出来，先关掉这个弹窗重开一次（现在保存会把禁用词清空）'
    return
  }
  genCfgBusy.value = true
  genCfgMsg.value = ''
  try {
    const raw = {
      // 文本 → 数组/对象，转换在界面上做完，主进程只做归一（跟养号设置页同一个分工）
      bannedWords: genCfg.value.bannedText.split('\n').map((s) => s.trim()).filter(Boolean),
      personas: parsePersonaLines(genCfg.value.personasText),
      promptTemplate: genCfg.value.promptTemplate,
    }
    const r = await window.xnowpost?.saveProfileConfig?.(raw)
    genCfgMsg.value = r && r.ok === false ? (r.message || '保存失败') : '已保存'
  } catch (e) {
    genCfgMsg.value = '保存失败：' + ((e && e.message) || e)
  } finally {
    genCfgBusy.value = false
  }
}

async function resetGenCfg() {
  genCfgBusy.value = true
  genCfgMsg.value = ''
  try {
    const r = await window.xnowpost?.resetProfileConfig?.()
    if (r && r.saved) fillGenCfg(r.saved)
    genCfgMsg.value = '已恢复成出厂配置'
  } catch (e) {
    genCfgMsg.value = '恢复失败：' + ((e && e.message) || e)
  } finally {
    genCfgBusy.value = false
  }
}

function openGen() {
  const picked = list.value.filter((r) => selected.value.includes(r.env));
  // 没勾选时按「当前筛选出来的列表」走，并在弹窗里明说一共要处理几个
  // —— 否则老板以为只动某几个，实际一次写了全表（复审 P1-5）。
  const src = picked.length ? picked : filtered.value;
  if (!src.length) {
    notify('没有账号');
    return;
  }
  loadGenCfg(); // 顺手把用户改过的原型/禁用词/prompt 读进来
  loadGenAvatarSource(); // 头像走 SiliconFlow 还是本地，开弹窗时定一次
  genForm.value = {
    // 上次填过的业务信息接着用（C6）：换一批号重出资料不用再敲一遍
    ...genBizCache,
    // 去重策略：默认严格（全库已用过的名字/用户名/签名都躲开）
    level: 'strict',
    // 覆盖模式默认开：一键改资料就是给这批号统一换新资料（名字/用户名/签名/头像都重出）。
    // 2026-12-18 老板真机反馈：默认关着时，头像已有、用户名已有、名字已有 → 点了几乎什么都不变，
    // 被当成「头像没生成、用户名没生成」。不想覆盖的号把勾去掉，就是旧行为（只补空格子）。
    overwrite: true,
    warn: picked.length ? '' : `没勾选账号，这次按当前列表全部 ${src.length} 个处理`,
    slots: src.map((r) => {
      const existing = avatars.value?.[r.env] || '';
      return {
        env: r.env,
        on: true,
        hasAvatar: !!existing, // 平台上已经有头像 → 不重生成
        avatar: '', // 只存用户新挑的本地图片
        preview: existing,
        name: r.nickname || '',
        origName: r.nickname || '', // 和原值一样就不提交 —— TikTok 改名有 7 天冷却，同名重复提交会被限
        username: r.username || '',
        origUsername: r.username || '', // 一样就不提交：用户名全站唯一，拿自己的名字去改会报「已被占用」
        bio: '',
        look: '',
        age: 0,
        gender: '',
        // 用户在格子里手改过 = true：覆盖模式再点生成也不许清掉他手填的内容（复审 2026-12-18 P1-5）
        dirty: false,
        nameChangedAt: r.nameChangedAt || '',
        usernameChangedAt: r.usernameChangedAt || '',
      };
    }),
  };
  genLogs.value = [];
  genHeadLines.value = []; // 上一批的 ①② 日志不许串到这一批（复审 review-131 P2-1）
}

/**
 * 一键生成预览（2026-12-18 改成先预览再写）：
 * 生成资料 → 出头像 → 把结果填进表格，**停在这里等老板看**。
 * 以前这一步生成完就直接 genApply 写进账号、弹窗也关了 —— 老板原话：
 * 「没有先给我预览，直接就开始修改了，如果我不喜欢那怎么办」。写入现在只由右下角
 * 「写进 N 个号」触发（genApply）。
 */
async function genAll() {
  const f = genForm.value;
  if (!f || genBusy.value || genAllRunning.value) return;
  if (!f.business.trim()) {
    notify('先填「你在做什么」');
    return;
  }
  genAllRunning.value = true;
  const summary = [];
  try {
    // ① 名字 / 用户名 / 签名
    genLogs.value = ['① 生成资料…'];
    const a = await genProfiles();
    summary.push(`① 生成资料（策略 ${f.level === 'loose' ? '宽松' : f.level === 'standard' ? '标准' : '严格'}）`);
    for (const l of a) summary.push(`　${l}`);
    if (genForm.value !== f) return; // 生成过程中弹窗被关了

    // ② 头像：AI 优先（SiliconFlow MOSS-Image，余额不足自动换免费 AI）；AI 全不行才退回本地画
    if (genNeedAvatar.value) {
      // 免费 AI 实测约 60 秒一张（20 张二十分钟），不承诺时长，只告诉用户能停
      genLogs.value = [...summary, `② AI 出 ${genNeedAvatar.value} 张头像（一张一张来，急着停可以点「取消」）…`];
      const b = await genAvatars();
      summary.push('② AI 头像');
      for (const l of b) summary.push(`　${l}`);
      if (genForm.value !== f) return;
      const left = genNeedAvatar.value;
      if (left > 0) {
        // AI 没出全（没网 / 额度 / 超时）→ 剩下的用本地画兜底，别让头像空着
        genLogs.value = [...summary, `② AI 还差 ${left} 张，本地兜底…`];
        const c = await genAvatars(true);
        summary.push('② 本地兜底');
        for (const l of c) summary.push(`　${l}`);
        if (genForm.value !== f) return;
      }
    } else {
      summary.push('② 头像都有，跳过（要重出先勾上「覆盖已有资料」）');
    }

    // ③ 到此为止：不写账号。表格就是预览，确认后点右下角「写进 N 个号」
    summary.push('③ 先看上面的预览：满意点右下角「写进 N 个号」；不喜欢直接改格子，或再点一次「一键生成（预览）」');
    genLogs.value = [...summary];
    genHeadLines.value = [...summary];
  } catch (e) {
    notify(`生成预览失败：${(e && e.message) || e}`);
  } finally {
    genAllRunning.value = false;
  }
}

/** 把当前填的业务信息记下来：关弹窗和「写入账号」两条出口都要走这里（C6） */
function rememberGenBiz(f) {
  if (!f) return;
  genBizCache = {
    business: f.business || '',
    contact: f.contact || '',
    site: f.site || '',
  };
}

function closeGen() {
  if (genBusy.value) return;
  // 关之前把业务信息记下来，下次开弹窗接着填（C6）
  rememberGenBiz(genForm.value);
  // 弹窗关了，上一批的 ①② 日志不能留给下一次生成（复审 review-131 P2-1）
  genHeadLines.value = [];
  genForm.value = null;
}

function genToggleAll() {
  const f = genForm.value;
  if (!f) return;
  const to = !genAllOn.value;
  f.slots.forEach((s) => { s.on = to; });
}

function genClearAll() {
  const f = genForm.value;
  if (!f) return;
  f.slots.forEach((s) => {
    s.name = '';
    s.username = '';
    s.bio = '';
    s.avatar = '';
    s.hasAvatar = false;
    s.preview = '';
    s.look = '';
    s.dirty = false;
  });
  genLogs.value = [];
  genHeadLines.value = [];
}

async function genPickAvatar(i) {
  const s = genForm.value?.slots[i];
  if (!s || genBusy.value || !window.xnowpost?.pickAccountImage) return;
  try {
    const r = await window.xnowpost.pickAccountImage();
    if (!r || r.canceled) return;
    if (!r.ok) {
      notify(`选图失败：${r.message || '未知错误'}`);
      return;
    }
    const pv = await window.xnowpost.previewAccountImage(r.path);
    s.avatar = r.path;
    s.hasAvatar = true;
    s.preview = pv && pv.ok ? pv.uri : '';
  } catch (e) {
    notify(`选图失败：${e.message}`);
  }
}

async function genProfiles() {
  const f = genForm.value;
  if (!f || genBusy.value || !window.xnowpost?.genAccountProfiles) return [];
  if (!f.business.trim()) {
    notify('先填「你在做什么」');
    return [];
  }
  // 单步生成也要断掉上一批「一键生成」留下的 ①② 日志，否则写入时抽屉会显示与这批无关的记录
  // （genAll 内部也会走到这里，但它在结尾会重新赋值，不受影响）
  genHeadLines.value = [];
  genBusy.value = 'text';
  genLogs.value = ['正在按这个业务出人设…'];
  try {
    // 覆盖模式：已有名字/用户名/签名也当空格子重新出。不这么做，已经有资料的号点了生成
    // 一个字段都不会变（fillProfiles 只填空格子），老板会以为按钮坏了。
    // 用户名也进覆盖（老板 2026-12-18 要求「用户名也要生成」）：生成时避开全库已占用，
    // 真写入时 30 天冷却由 tk-profile-edit.mjs 自己拦（冷却期会跳过并打印提示）。
    const overwrite = f.overwrite === true;
    // 覆盖只覆盖「生成器自己填的」：用户手改过的格子（dirty）一律保留，清空它等于把用户的手改丢掉
    const slots = f.slots.filter((s) => s.on).map((s) => ({
      env: s.env,
      name: (overwrite && !s.dirty) ? '' : s.name.trim(),
      username: (overwrite && !s.dirty) ? '' : s.username.trim(),
      bio: (overwrite && !s.dirty) ? '' : s.bio.trim(),
      avatar: s.avatar,
    }));
    const r = await window.xnowpost.genAccountProfiles({
      business: f.business.trim(),
      contact: f.contact.trim(),
      site: f.site.trim(),
      // 去重强度交给主进程，界面只传选择（默认严格）
      level: f.level || 'strict',
      slots,
    });
    if (!r.ok) {
      notify(r.message || '生成失败');
      genLogs.value = [`❌ ${r.message || '生成失败'}`];
      return genLogs.value;
    }
    // 主进程已经保证不覆盖，这里按 env 回填时再拦一道 —— 只往空着的格子写
    const byEnv = new Map((r.slots || []).map((x) => [x.env, x]));
    for (const s of f.slots) {
      const got = byEnv.get(s.env);
      if (!got) continue;
      if (((overwrite && !s.dirty) || !s.name.trim()) && got.name) s.name = got.name;
      if (((overwrite && !s.dirty) || !s.username.trim()) && got.username) s.username = got.username;
      if (((overwrite && !s.dirty) || !s.bio.trim()) && got.bio) s.bio = got.bio;
      if (got.look) s.look = got.look;
      if (got.age) s.age = got.age;
      if (got.gender) s.gender = got.gender;
    }
    const fl = r.filled || {};
    const srcLabel = r.source === 'ai'
      ? 'AI 生成'
      : r.source === 'mixed'
        ? 'AI 出错，部分用内置词库'
        : '内置词库';
    genLogs.value = [
      `行业：${r.industry || '—'}（${srcLabel}）`,
      `补了 名字 ${fl.name || 0} · 用户名 ${fl.username || 0} · 签名 ${fl.bio || 0}`,
      // AI 挂了会静默降级到词库，界面上必须说出来，否则老板拿到的是一批模板句还以为正常
      ...(r.error ? [`AI 报错：${r.error}`] : []),
      ...(r.shortage ? [`还差 ${r.shortage} 条没出来，再点一次生成补上`] : []),
    ];
    return genLogs.value;
  } catch (e) {
    notify(`生成失败：${e.message}`);
    genLogs.value = [`❌ 生成失败：${e.message}`];
    return genLogs.value;
  } finally {
    genBusy.value = '';
  }
}

/**
 * 把主进程回来的图挂到对应格子上（2026-12-19）。
 * 正常跑完和「中途取消」共用这一份 —— 取消留下的已出图同样要挂上去，不能白跑二十分钟。
 */
async function applyAvaFiles(list, targets) {
  for (const fl of list || []) {
    const t = targets[fl.index];
    if (!t) continue;
    const pv = await window.xnowpost.previewAccountImage(fl.file);
    t.avatar = fl.file;
    t.hasAvatar = true;
    t.preview = pv && pv.ok ? pv.uri : '';
  }
}

/**
 * 取消出图（2026-12-19）：主进程那段 await 链只能靠 AbortSignal 停，界面没法打断它，
 * 所以按钮只是请主进程自己 abort。走的桥是 preload 里已经暴露的 cancelAccountAvatars
 * （专门的 avatars:cancel 桥）；主进程 accounts:cancel 里认出「正在出图」时会转去 abort 头像任务。
 */
async function cancelGenAvatars() {
  const api = window.xnowpost || {};
  // 优先走专门的 avatars:cancel 桥；没有就退回「取消当前账号任务」的桥
  try {
    if (api.cancelAccountAvatars) await api.cancelAccountAvatars();
    else if (api.cancelAccountLogin) await api.cancelAccountLogin();
  } catch (_) { /* 没有在跑就算了 */ }
}

/**
 * 累进逐张进度（2026-12-19）。
 * 主进程每张推两次（start / ok|fail|skip|cancel），所以失败张数只在终态那次 +1；
 * index 是 0 基，界面显示 index+1。空闲态（没在出图）收到迟到的事件直接丢掉。
 */
function bumpAvaProgress(info) {
  if (!info || !info.total || genBusy.value !== 'img') return;
  const cur = genAvaProg.value;
  const base = cur && cur.total === info.total ? cur.failed : 0;
  genAvaProg.value = {
    index: Number(info.index) || 0,
    total: Number(info.total),
    failed: base + (info.status === 'fail' ? 1 : 0),
  };
}

async function genAvatars(preferLocal) {
  const f = genForm.value;
  if (!f || genBusy.value || !window.xnowpost?.genAccountAvatars) return [];
  // 单步「出头像」也要断掉上一批一键流程的 ①② 日志，不然写入时抽屉带的是别人那批的记录
  genHeadLines.value = [];
  // 只有显式点「本地头像」才画 canvas（老板 2026-12-18：本地画太 low，要 AI 做的）。
  // 默认走 AI：主进程先试 SiliconFlow（有余额时），不行自动换免费 AI（Pollinations），都失败才在这里兜底本地。
  const local = preferLocal === true;
  // 覆盖模式：平台上已有的头像也重出（用户自己挑的图 s.avatar 非空，永远不动）
  const overwrite = f.overwrite === true;
  const targets = f.slots.filter((s) => s.on && !s.avatar && (overwrite || !s.hasAvatar));
  if (!targets.length) {
    notify('没有要出头像的号');
    return ['没有要出头像的号'];
  }
  // 本地出图不需要 look 描述（离线自己配色排版），只有走 SiliconFlow 才要求先有人设
  if (!local && !targets.some((s) => s.look)) {
    notify('先点上面的「生成名字 / 用户名 / 签名」，有了长相描述才能出头像');
    return ['先出人设再出头像'];
  }
  genBusy.value = 'img';
  // 进度初值先摆出来，第一张还没开始时界面就不是空的（2026-12-19）
  genAvaProg.value = { index: 0, total: targets.length, failed: 0 };
  // 原来写「每张十几秒」，实测约 60 秒一张（20 张要二十分钟），改成不承诺时长的说法
  const logs = [local
    ? `本地出 ${targets.length} 张头像（不联网、不花钱）…`
    : `出 ${targets.length} 张头像，一张一张来，急着停可以点「取消」…`];
  genLogs.value = [...logs];
  try {
    const r = await window.xnowpost.genAccountAvatars({
      local,
      personas: targets.map((s) => ({
        name: s.name || s.env,
        username: s.username,
        look: s.look,
        age: s.age,
        gender: s.gender,
      })),
    });
    // 取消是 resolve 回来的（r.cancelled），files 里是已经出好的那些
    if (r.cancelled) {
      await applyAvaFiles(r.files, targets);
      logs.push(`已取消，出了 ${(r.files || []).length} 张`);
      genLogs.value = [...logs];
      return logs;
    }
    if (!r.ok) {
      notify(r.message || '头像生成失败');
      logs.push(`❌ ${r.message || '头像生成失败'}`);
      genLogs.value = [...logs];
      return logs;
    }
    await applyAvaFiles(r.files, targets);
    const okCount = (r.files || []).length;
    const failCount = (r.failed || []).length;
    const skipCount = (r.skipped || []).length;
    logs.push(`出了 ${okCount} 张，失败 ${failCount} 张${skipCount ? `，跳过 ${skipCount} 个（已有头像）` : ''}`);
    if (r.dir) logs.push(`存在：${r.dir}`);
    genLogs.value = [...logs];
    return logs;
  } catch (e) {
    notify(`头像生成失败：${e.message}`);
    logs.push(`❌ 头像生成失败：${e.message}`);
    genLogs.value = [...logs];
    return logs;
  } finally {
    genBusy.value = '';
    // 任务收尾，进度区回到空闲态（2026-12-19）
    genAvaProg.value = null;
  }
}

/** @param {string[]} [headLines] 一键流程前两步的日志；不传就用 genAll 存下的 genHeadLines（弹窗一关日志就没了） */
async function genApply(headLines) {
  const f = genForm.value;
  const head = Array.isArray(headLines) && headLines.length ? headLines : genHeadLines.value;
  if (!f || genBusy.value) return false;
  // 前置条件必须在销毁弹窗**之前**查：runEditJobs 在 hasIpc=false / busyAll / editing 时是静默 return 的，
  // 先关弹窗就会变成「点了没反应、一个 job 都没提交、也没有任何提示」（复审 P0-2）。
  if (!hasIpc) {
    notify('没连上主进程，改不了');
    return false;
  }
  if (busyAll.value || editing.value) {
    notify('另一个任务正在跑，等它结束再来');
    return false;
  }
  const jobs = [];
  for (const s of f.slots) {
    if (!s.on) continue;
    const job = { env: s.env };
    if (s.avatar) job.avatar = s.avatar;
    // 和原值一样的不提交：名字有 7 天冷却、用户名全站唯一且 30 天冷却，
    // 拿自己的旧值去「改」会被平台判成占用，白白消掉一次改名机会。
    if (genNameReady(s)) job.name = s.name.trim();
    if (s.bio.trim()) job.bio = s.bio.trim();
    if (genUserReady(s)) {
      job.newUsername = s.username.trim().replace(/^@+/, '');
    }
    if (job.avatar || job.name || job.bio || job.newUsername) jobs.push(job);
  }
  if (!jobs.length) {
    notify('没有要改的内容');
    return false;
  }
  // 主出口（写入账号）也要记住业务信息 —— 老板真实动作是「生成 → 写入账号」，
  // 只修「取消」这条路等于没修（2026-12-17 复审 P1-1）
  rememberGenBiz(genForm.value);
  genForm.value = null;
  selected.value = [];
  genHeadLines.value = [];
  await runEditJobs(jobs, false, head);
  return true;
}

/**
 * 批量表单记忆（2026-12-20 第二轮，老板要的）：
 * 换一批号再改资料时，名字模板 / 简介模板 / 简介网址 / 统一头像都要重新选一遍太费事。
 * 关弹窗前存进 localStorage；下次点「批量改资料」原样填回来。
 * 头像只存路径，预览图开弹窗时用 IPC 重新生成（dataURI 塞 localStorage 会撑爆 5 MB 配额）。
 */
const BATCH_FORM_KEY = 'xnowpost.batch.form';
function loadBatchCache() {
  try {
    const o = JSON.parse(localStorage.getItem(BATCH_FORM_KEY) || 'null');
    return o && typeof o === 'object' ? o : null;
  } catch (_) {
    return null;
  }
}
function saveBatchCache() {
  const f = batchForm.value;
  if (!f) return;
  try {
    localStorage.setItem(
      BATCH_FORM_KEY,
      JSON.stringify({
        nameTpl: f.nameTpl || '',
        bioTpl: f.bioTpl || '',
        siteUrl: f.siteUrl || '',
        siteAuto: f.siteAuto !== false,
        avatar: f.avatar || '',
      }),
    );
  } catch (_) {
    /* 配额满 / 隐私模式：记忆失败不影响改资料 */
  }
}
function closeBatch() {
  saveBatchCache();
  batchForm.value = null;
}

function openBatch() {
  if (!selected.value.length) {
    notify('先勾选要改的号');
    return;
  }
  const c = loadBatchCache() || {};
  batchForm.value = {
    nameTpl: c.nameTpl || '',
    bioTpl: c.bioTpl || '',
    siteUrl: c.siteUrl || 'xnow.taikon.top',
    siteAuto: c.siteAuto !== false,
    avatar: c.avatar || '',
    avatarPreview: '',
  };
  // 上次选过的统一头像：文件还在就恢复预览（不在就等于没选，避免拿着已删除的路径去跑）
  if (c.avatar && window.xnowpost?.previewAccountImage) {
    window.xnowpost
      .previewAccountImage(c.avatar)
      .then((r) => {
        if (!batchForm.value || batchForm.value.avatar !== c.avatar) return;
        /**
         * 主进程返回的是 `{ ok, uri }`（electron/main.js 的 accounts:imagePreview），
         * 文件不存在时是 `{ ok: false }` —— 两种情况都要把死路径清掉，
         * 否则下次提交会把一个已删除的路径丢给 tk-profile-edit 去读（复审 P1-3 / P1-4）。
         */
        if (!r || !r.ok || !r.uri) {
          batchForm.value.avatar = '';
          batchForm.value.avatarPreview = '';
          return;
        }
        batchForm.value.avatarPreview = r.uri;
      })
      .catch(() => {
        if (batchForm.value && batchForm.value.avatar === c.avatar) batchForm.value.avatar = '';
      });
  }
}

async function runEditJobs(jobs, dryRun, headLines = []) {
  if (!hasIpc || busyAll.value || editing.value) {
    notify('有任务在跑，等它结束再来');
    return;
  }
  taskKind.value = 'edit';
  editing.value = true;
  // 一键流程把前两步（生成资料 / 出头像）的结果带进来，抽屉里能看到整条链路
  lines.value = Array.isArray(headLines) ? [...headLines] : [];
  drawerOpen.value = true;
  push(`  正在${dryRun ? '演练' : '修改'}资料：${jobs.length} 个环境…`);
  try {
    const r = await window.xnowpost.editAccountProfiles({ jobs, dryRun, gap: 4 });
    if (!r.ok && r.message) push(`  ❌ ${r.message}`);
    else {
      // 有环境被跳过就必须说出来：只显示「退出码 0」会让人以为勾的号全登上了（复审 M1）
      if (r.skipped && r.skipped.length) push(`  ⚠️ 跳过 ${r.skipped.length} 个环境（没账号也没邮箱，或没密码）：${r.skipped.join(' / ')}`);
      push(`  进程结束（退出码 ${r.code}）`);
    }
  } catch (e) {
    push(`  ❌ ${e.message}`);
  } finally {
    editing.value = false;
    await refresh(true);
  }
}

async function submitEdit(dryRun) {
  const f = editForm.value;
  if (!f) return;
  const job = { env: f.env };
  if (f.avatar) job.avatar = f.avatar;
  // 只提交真的改过的字段：回填进框里的原值不算改（脚本侧虽有同值保护，但没必要多跑一趟）
  if (f.name.trim() && f.name.trim() !== String(f.nameOrig || '').trim()) job.name = f.name.trim();
  if (f.bio.trim() && f.bio.trim() !== String(f.bioOrig || '').trim()) job.bio = f.bio.trim();
  if (f.newUsername.trim() && f.newUsername.trim() !== f.username) job.newUsername = f.newUsername.trim();
  // 链接只给 TikTok：Ins 网页端的 Website 栏是灰的，传过去只会白跑一趟
  if (f.platform === 'tiktok' && f.link.trim() && f.link.trim() !== String(f.linkOrig || '').trim()) {
    job.link = f.link.trim();
  }
  if (!job.avatar && !job.name && !job.bio && !job.newUsername && !job.link) {
    notify('没有要改的内容');
    return;
  }
  closeEdit();
  await runEditJobs([job], dryRun);
}

async function submitBatch(dryRun) {
  const f = batchForm.value;
  if (!f) return;
  const jobs = batchRows.value
    .map((p) => {
      const job = { env: p.env };
      if (p.name) job.name = p.name;
      if (p.bio) job.bio = p.bio;
      if (f.avatar) job.avatar = f.avatar;
      return job;
    })
    .filter((j) => j.name || j.bio || j.avatar);
  if (!jobs.length) {
    notify('没有要改的内容');
    return;
  }
  // 关弹窗前把这次填的模板/网址/头像记下来（下次换一批号直接用）
  saveBatchCache();
  batchForm.value = null;
  selected.value = [];
  await runEditJobs(jobs, dryRun);
}

onMounted(async () => {
  // 行内 ⋯ 浮层是 fixed 定位：窗口 resize / 任意容器滚动后位置就错了，直接收起（复审 2026-12-21 Q4）
  window.addEventListener('resize', closeRowMenu);
  await refresh();
  loadPublishTimes();
  // 出口连通自动探活：不 await —— 探完要十几秒，不能让列表空着等它
  probeAllIp();
  if (hasIpc) {
    offProgress = window.xnowpost.onAccountProgress((p) => {
      if (p.type === 'line') push(p.text);
      else if (p.type === 'start') push(p.text);
      // 批量出图的逐张进度（2026-12-19）：主进程 onProgress 每张推两次（开始 / 结束）
      else if (p.type === 'avatar') bumpAvaProgress(p.info);
      else if (p.type === 'done') {
        // 任务收尾：立刻刷一次列表和头像（改资料会换掉头像文件，不刷新还是旧图）
        refresh(true);
        loadPublishTimes();
        /**
         * 2026-12-20（老板现场：手动改资料成功，账号页昵称/头像/简介一处没变 → 以为没改成功）：
         * 脚本是「先写 account-profiles.json 再退出」的，主进程的 done 事件可能比那一次写盘早一瞬，
         * 立刻 refresh 会读到改前的值，之后没有任何东西再刷。补一次 1.5 秒后的重读做兜底。
         */
        if (doneRetryTimer) clearTimeout(doneRetryTimer);
        doneRetryTimer = setTimeout(() => {
          doneRetryTimer = null;
          refresh(true);
          loadPublishTimes();
        }, 1500);
      }
    });
    // 发布成功的瞬间主进程就推过来 → 不用等 6 秒轮询
    if (window.xnowpost.onPublishTimesUpdated) {
      offPublishTimes = window.xnowpost.onPublishTimesUpdated((payload) => {
        if (payload && payload.ok) publishTimes.value = payload.latest || {};
      });
    }
    /**
     * 主进程在「改资料」「抓资料」跑完后会广播 `profiles:updated`（2026-12-20 第二轮）。
     * 账号页自己也收一份：抽屉里跑的任务 done 与主进程数据落盘不是同一时刻，
     * 这里再静默重读一次，保证切回来看到的还是最新值。
     */
    if (window.xnowpost.onProfilesUpdated) {
      offProfilesUpdated = window.xnowpost.onProfilesUpdated(() => {
        refresh(true);
        loadPublishTimes();
      });
    }
  }
  // 账号列表卡片变窄 → 3 列被 @container 隐藏 → 展开行 colspan 必须同步改成 6
  if (typeof ResizeObserver !== 'undefined' && listCardEl.value) {
    // 先同步读一次宽度定初值：否则首帧会先按 9 列画一遍再跳成 6 列
    autoNarrow.value = listCardEl.value.getBoundingClientRect().width <= 800;
    cardRo = new ResizeObserver((entries) => {
      const w = entries[0] && entries[0].contentRect ? entries[0].contentRect.width : 0;
      autoNarrow.value = w > 0 && w <= 800;
    });
    cardRo.observe(listCardEl.value);
  }
  // 自动同步：浏览器被手动关掉、或别的窗口改了状态，界面最多 POLL_MS（15 秒）就能跟上
  pollTimer = setInterval(() => {
    if (document.visibilityState !== 'visible') return;
    if (busyAll.value) return;
    refresh(true);
    loadPublishTimes();
  }, POLL_MS);
});

onUnmounted(() => {
  if (cardRo) { cardRo.disconnect(); cardRo = null; }
  if (offProgress) offProgress();
  if (offPublishTimes) offPublishTimes();
  if (offProfilesUpdated) offProfilesUpdated();
  if (pollTimer) clearInterval(pollTimer);
  if (doneRetryTimer) { clearTimeout(doneRetryTimer); doneRetryTimer = null; }
  stopAutoClose();
  window.removeEventListener('resize', closeRowMenu);
});
</script>

<style scoped>
/* ══════════════════════════════════════════════════════════
   账号页（Accounts）
   只写布局与局部细节；卡片底 / 边框 / 圆角来自 .x-card，
   表头背景、行高、行 hover 全部交给 theme.css 的 .x-card thead th / tbody td。
   颜色一律引用 theme.css 变量，不写 hex / rgba（遮罩除外）。
   ══════════════════════════════════════════════════════════ */

/* 整页纵向 flex：撑满内容区，列表卡吃剩下的高度 */
.accounts-page {
  display: flex;
  flex-direction: column;
  gap: var(--sp-3);
  height: 100%;
  min-height: 0;
}

/* ── 顶部指标：一行四个 ── */
.stat-row {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: var(--sp-3);
}

/* ── 标题栏右侧「更多 ▾」浮层 ── */
.acc-more { position: relative; flex: 0 0 auto; }
.acc-more > summary { list-style: none; cursor: pointer; }
.acc-more > summary::-webkit-details-marker { display: none; }
.acc-more > summary::marker { content: ''; }
.acc-pop {
  position: absolute;
  right: 0;
  top: calc(100% + 6px);
  z-index: 60;
  width: 244px;
  padding: var(--sp-2);
  display: flex;
  flex-direction: column;
  gap: 4px;
  border: 1px solid var(--border-strong);
  border-radius: var(--r-md);
  background: var(--surface);
  box-shadow: var(--shadow-2);
}
.acc-pop .pop-sep { height: 1px; margin: 4px 0; background: var(--border); }
.acc-pop .x-mini {
  width: 100%;
  height: var(--ctl-h);
  justify-content: flex-start;
  font-size: var(--fs-callout);
}
.acc-pop .x-select { width: 100%; max-width: none; }

/* ── 新建账号面板 / 批量登录确认卡 ── */
.new-acc { border-color: var(--brand-line); }
.new-acc .x-card-body,
.batch-ask .x-card-body { display: flex; flex-direction: column; gap: var(--sp-2); }
.na-title,
.ba-title { margin: 0; font-size: var(--fs-body); font-weight: 600; color: var(--text); }
.na-plats { display: flex; flex-wrap: wrap; gap: var(--sp-2); }
.na-hint { margin: 0; font-size: var(--fs-callout); line-height: 1.7; color: var(--text-3); }
.batch-ask { max-width: 560px; border-color: var(--warn-line); }
/* 浮层：居中、不吃 flex 收缩（页面流里会被压成 28px 只剩标题） */
.batch-mask {
  position: fixed;
  inset: 0;
  z-index: 300;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--sp-4);
  background: rgba(0, 0, 0, 0.5);
}
.batch-mask .batch-ask { flex: none; width: min(560px, calc(100vw - 48px)); max-width: none; overflow: visible; }
.ba-list { margin: 0; padding-left: 18px; font-size: var(--fs-callout); line-height: 1.9; color: var(--text-2); }
.ba-list b { color: var(--text); }
.ba-warn { margin: 0; font-size: var(--fs-subhead); color: var(--warn); }
.ba-actions { display: flex; gap: var(--sp-2); justify-content: flex-end; }

/* ── 列表卡 ── */
.list-card { display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0; }
.list-card .x-card-head { gap: 10px; flex-wrap: wrap; row-gap: var(--sp-2); }
.list-card .x-card-head h2,
.list-card .x-card-head .x-ic { flex: 0 0 auto; white-space: nowrap; }

.toolbar {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  flex: 1 1 auto;
  min-width: 0;
  flex-wrap: wrap;
}
.toolbar .x-spacer { flex: 1 1 auto; }
.x-tab i { margin-left: 4px; font-style: normal; font-size: var(--fs-footnote); color: var(--text-3); }
.x-tab.on i { color: var(--text-2); }
.search { width: 190px; flex: 0 1 190px; }
.live-hint {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: 0 0 auto;
  font-size: var(--fs-subhead);
  color: var(--text-3);
  white-space: nowrap;
}

/* ── 表格容器 ── */
.tbl-wrap { flex: 1 1 auto; min-height: 240px; overflow: auto; }
.tbl-wrap > table { width: 100%; min-width: 880px; table-layout: fixed; }
.tbl-wrap > table tbody td { white-space: nowrap; overflow: hidden; }

/* 行内展开面板（低频动作） */
.rowact { display: flex; align-items: center; gap: 6px; justify-content: flex-end; }
.rowmore { min-width: 28px; padding: 0 var(--sp-2); }
.rowmore.on { color: var(--brand); border-color: var(--brand-line); background: var(--brand-soft); }
.rowmenu-mask { position: fixed; inset: 0; z-index: 60; }
.rowmenu {
  position: fixed; display: flex; flex-direction: column; align-items: stretch; gap: 4px;
  min-width: 132px; padding: 6px; background: var(--surface-2);
  border: 1px solid var(--border-strong); border-radius: 10px;
  box-shadow: 0 14px 34px rgba(0, 0, 0, 0.5);
  max-height: calc(100vh - 16px); overflow-y: auto;
}
.rowmenu .x-mini { justify-content: flex-start; }
.rowmenu .rm-env {
  font-size: 11px; line-height: 16px; color: var(--muted); padding: 1px 4px 4px;
  border-bottom: 1px solid var(--border); margin-bottom: 2px;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}

/* ── 环境列 ── */
.env-cell { display: flex; align-items: center; gap: 6px; min-width: 0; }
.env {
  flex: 0 0 auto;
  padding: 2px 6px;
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  background: var(--surface-3);
  font-family: var(--font-mono);
  font-size: var(--fs-subhead);
  color: var(--text);
}
/* 平台徽章：pill 变体，中性底 + 细边框，靠形状区分平台而不是靠颜色 */
.plat-tag {
  height: 20px;
  padding: 0 8px;
  border-color: var(--border);
  background: var(--surface-2);
  font-size: var(--fs-footnote);
  color: var(--text-2);
}
.region-tag { height: 18px; padding: 0 6px; font-size: var(--fs-footnote); }

/* ── 账号列：头像 + 名称 + 句柄 + 邮箱 ── */
.acct { display: flex; align-items: center; gap: 10px; min-width: 0; }
.ava {
  width: 30px;
  height: 30px;
  flex: 0 0 30px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--border);
  border-radius: 50%;
  overflow: hidden;
  background: var(--surface-3);
  font-size: var(--fs-footnote);
  font-weight: 600;
  color: var(--text-2);
}
.ava img { width: 100%; height: 100%; object-fit: cover; display: block; }
/* 头像可点：打开账号详情抽屉 */
.ava.clickable { cursor: pointer; transition: box-shadow var(--dur-1) var(--ease), border-color var(--dur-1) var(--ease); }
.ava.clickable:hover { border-color: var(--brand-line); box-shadow: 0 0 0 3px var(--brand-soft); }
.acct-text { flex: 1 1 auto; min-width: 0; overflow: hidden; }
.acct .u {
  display: flex;
  align-items: center;
  gap: 5px;
  overflow: hidden;
  white-space: nowrap;
  font-size: var(--fs-body);
  font-weight: 500;
  color: var(--text);
}
.acct .u .cp,
.acct .u .handle { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.acct .u .handle { flex: 0 1 auto; font-size: var(--fs-subhead); font-weight: 400; color: var(--text-3); }
.acct .vf { width: 12px; height: 12px; flex: 0 0 12px; stroke: var(--brand); fill: none; stroke-width: 2; }
.acct .m { display: flex; align-items: center; gap: 6px; min-width: 0; font-size: var(--fs-footnote); color: var(--text-3); }
.acct .m .mail,
.acct .m .none { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cp { cursor: pointer; border-radius: 3px; }
.cp:hover { color: var(--brand); background: var(--brand-soft); }
.none { color: var(--text-3); opacity: 0.72; }
.counts.mini { display: inline-flex; align-items: center; gap: 2px; flex: 0 0 auto; font-family: var(--font-mono); color: var(--text-3); }
.counts i { font-style: normal; opacity: 0.55; }
.age.mini { flex: 0 0 auto; color: var(--text-3); }
.age.mini.stale { color: var(--warn); }
.rev-badge {
  flex: 0 0 auto;
  padding: 0 5px;
  border: 1px solid var(--warn-line);
  border-radius: var(--r-sm);
  background: var(--warn-soft);
  font-size: var(--fs-footnote);
  line-height: 15px;
  color: var(--warn);
  cursor: help;
}
/* 密码：点眼睛复制；没密码点加号去填 */
.eye {
  display: inline-flex;
  align-items: center;
  flex: 0 0 auto;
  padding: 0 2px;
  border: none;
  background: none;
  cursor: pointer;
  color: var(--text-3);
}
.eye:hover { color: var(--brand); }
.eye svg { width: 13px; height: 13px; stroke: currentColor; fill: none; stroke-width: 1.7; }
.eye.add { color: var(--brand); }

/* ── 状态列（soft pill 堆叠） ── */
.status-cell { display: flex; flex-direction: column; align-items: flex-start; gap: 4px; min-width: 0; max-width: 100%; }
.status-cell .x-tag { max-width: 100%; overflow: hidden; }
.state-fix { font-size: var(--fs-footnote); line-height: 1.3; color: var(--text-3); }
.bad-hint { color: var(--danger); font-weight: 600; }

/* ── 连通 / 出口 IP / 时间列 ── */
/* 连通列（2026-12-13 起顶替原来的「出口 IP」列）：上排状态标签，下排 IP 小字 */
.conn { display: flex; align-items: center; }
.conn-ip {
  margin-top: 2px;
  font-family: var(--font-mono);
  font-size: var(--fs-footnote);
  color: var(--text-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* 老 .ip 保留：账号详情抽屉等别处还在用这一套 */
.ip {
  font-family: var(--font-mono);
  font-size: var(--fs-callout);
  color: var(--text-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pub { line-height: 1.3; }
.pub-at { font-size: var(--fs-callout); color: var(--text-2); }
.pub-ago { font-size: var(--fs-footnote); color: var(--text-3); }

/* ── 勾选后的批量操作条 ── */
.batch-bar {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  padding: 8px 12px;
  border-top: 1px solid var(--border);
  background: var(--surface-2);
}
.batch-bar .x-spacer { flex: 1 1 auto; }
.bb-n { font-size: var(--fs-callout); color: var(--text-2); font-variant-numeric: tabular-nums; }

/* ── 复制反馈 ── */
.toast {
  position: fixed;
  left: 50%;
  bottom: 26px;
  transform: translateX(-50%);
  z-index: 80;
  max-width: 60vw;
  padding: 8px 14px;
  border: 1px solid var(--border-strong);
  border-radius: var(--r-pill);
  background: var(--surface);
  box-shadow: var(--shadow-2);
  font-size: var(--fs-callout);
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* ── 右下角进度抽屉 ── */
.drawer {
  position: fixed;
  right: 22px;
  bottom: 18px;
  z-index: 50;
  width: 360px;
  max-height: 46vh;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid var(--border-strong);
  border-radius: var(--r-md);
  background: var(--surface);
  box-shadow: var(--shadow-2);
}
.dh {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  padding: 10px 12px;
  border-bottom: 1px solid var(--border);
  font-size: var(--fs-callout);
  font-weight: 600;
  color: var(--text);
}
.dh .x-spacer { flex: 1 1 auto; }
.spin {
  width: 13px;
  height: 13px;
  flex: 0 0 13px;
  border: 2px solid var(--brand-line);
  border-top-color: var(--brand);
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}
@keyframes spin { to { transform: rotate(360deg); } }
.done-ic svg { width: 14px; height: 14px; stroke: var(--ok); fill: none; stroke-width: 2.4; }
.dbtn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  border: 1px solid var(--border-strong);
  border-radius: var(--r-sm);
  background: transparent;
  font-family: inherit;
  font-size: var(--fs-subhead);
  color: var(--text-2);
  cursor: pointer;
}
.dbtn:hover { background: var(--surface-3); color: var(--text); }
.dbtn svg { width: 12px; height: 12px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; }
.dbtn.copy:hover { color: var(--brand); border-color: var(--brand-line); }
.dbtn.danger { color: var(--danger); border-color: var(--danger-line); }
.log {
  flex: 1 1 auto;
  min-height: 60px;
  padding: 8px 12px;
  overflow-y: auto;
  font-family: var(--font-mono);
  font-size: var(--fs-footnote);
  line-height: 1.65;
  color: var(--text-2);
}
.logline { white-space: pre-wrap; word-break: break-word; }
.logline.ok { color: var(--ok); }
.logline.bad { color: var(--danger); }
.logline.warn { color: var(--warn); }
.logline.head { color: var(--text); font-weight: 600; }
.bar { height: 3px; background: var(--surface-3); }
.bar i { display: block; height: 100%; background: var(--brand-fill); transition: width var(--dur-3) var(--ease); }
.dmsg { padding: 8px 12px; border-top: 1px solid var(--border); font-size: var(--fs-footnote); color: var(--text-3); }

/* ── 侧滑面板 / 弹窗：遮罩纯黑 62%，无玻璃、无模糊 ── */
.mask {
  position: fixed;
  inset: 0;
  z-index: 60;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  background: rgba(0, 0, 0, 0.62);
}
.panel {
  width: 460px;
  max-width: 92vw;
  height: 100%;
  display: flex;
  flex-direction: column;
  border-left: 1px solid var(--border-strong);
  background: var(--surface);
  box-shadow: var(--shadow-2);
  animation: slidein var(--dur-3) var(--ease);
}
.panel.wide { width: 580px; }
.panel.export-panel { width: min(920px, 92vw); }
.panel.health-wide { width: min(1230px, 96vw); }
@keyframes slidein {
  from { transform: translateX(24px); opacity: 0.6; }
  to { transform: none; opacity: 1; }
}
.ph { display: flex; align-items: center; gap: var(--sp-2); padding: 14px 16px; border-bottom: 1px solid var(--border); }
.ph h3 { flex: 1; margin: 0; font-size: var(--fs-title3); font-weight: 600; color: var(--text); }
.cred-user { margin-left: 8px; font-family: var(--font-mono); font-size: var(--fs-subhead); font-weight: 400; color: var(--text-3); }
.pbody { flex: 1 1 auto; display: flex; flex-direction: column; gap: var(--sp-3); padding: 16px; overflow-y: auto; }
.pf {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  padding: 12px 16px;
  border-top: 1px solid var(--border);
  background: var(--surface-2);
}
.pf .x-spacer { flex: 1 1 auto; }
.frow { display: flex; flex-direction: column; gap: 6px; }
.frow > span { font-size: var(--fs-subhead); color: var(--text-3); }
.frow .x-input { width: 100%; }
.fhint { margin: 0; font-size: var(--fs-subhead); line-height: 1.6; color: var(--text-3); }
.fhint code {
  padding: 1px 4px;
  border-radius: 4px;
  background: var(--brand-soft);
  font-family: var(--font-mono);
  font-size: var(--fs-footnote);
  color: var(--brand);
}
.chk { width: 14px; height: 14px; vertical-align: middle; accent-color: var(--brand); cursor: pointer; }
.envname { padding: 0 2px; border-bottom: 1px dashed var(--brand); color: var(--brand); user-select: none; }
.envname:hover { border-bottom-style: solid; background: var(--brand-soft); }
.export-text {
  width: 100%;
  height: auto;
  min-height: 420px;
  resize: vertical;
  font-family: var(--font-mono);
  font-size: var(--fs-callout);
  line-height: 1.65;
  white-space: pre;
  overflow: auto;
}

/* 简介字数超平台上限：数字变红，保存按钮同时被 canSubmitEdit 关掉（.fhint 权重更高，这里必须叠类） */
.fhint.over-limit { color: var(--danger); font-weight: 600; }

/* ── 头像/预览块 ── */
.pava { display: flex; align-items: center; gap: 10px; }
.pava-act { display: flex; gap: 6px; }
.ava.big { width: 64px; height: 64px; flex: 0 0 64px; border-radius: 16px; font-size: var(--fs-title2); }
.ava.sm { width: 44px; height: 44px; flex: 0 0 44px; border-radius: 12px; font-size: var(--fs-footnote); }
.picked {
  max-width: 150px;
  padding: 2px 6px;
  border-radius: 5px;
  background: var(--surface-3);
  font-family: var(--font-mono);
  font-size: var(--fs-footnote);
  color: var(--text-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.preview {
  max-height: 220px;
  overflow-y: auto;
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  background: var(--surface-2);
}
.pv-head { padding: 7px 10px; border-bottom: 1px solid var(--border); font-size: var(--fs-footnote); color: var(--text-3); }
.pv-head .pv-ava { color: var(--brand); }
.pv-row {
  display: grid;
  grid-template-columns: 54px 1fr 1fr;
  gap: var(--sp-2);
  align-items: center;
  padding: 6px 10px;
  border-bottom: 1px solid var(--border);
  font-size: var(--fs-callout);
}
.pv-row:last-child { border-bottom: none; }
.pv-row b { font-family: var(--font-mono); font-size: var(--fs-footnote); color: var(--text-2); }
.pv-name { color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pv-bio { color: var(--text-3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pv-name.none,
.pv-bio.none { opacity: 0.5; }
.irow { padding: 6px 10px; border-bottom: 1px solid var(--border); font-size: var(--fs-callout); color: var(--text-2); }
.irow:last-child { border-bottom: 0; }
/* 粘贴框：账号文本是等宽对齐的，用等宽字体才能一眼看出哪列串位了 */
.panel.paste-panel { width: 640px; }
/* 导入记录（2026-12-14）：一批一行，批次之间留缝；账户名等宽排，一眼看出这批是哪些号 */
.panel.import-log-panel { width: 720px; max-height: 78vh; }
.ilog-empty { padding: 28px 0; text-align: center; color: var(--text-3); font-size: var(--fs-callout); }
.ilog-row { padding: 9px 0; border-bottom: 1px solid var(--border); }
.ilog-row:last-child { border-bottom: 0; }
.ilog-head { display: flex; align-items: center; gap: 8px; font-size: var(--fs-callout); }
.ilog-time { font-variant-numeric: tabular-nums; color: var(--text-1); }
.ilog-src { padding: 0 6px; border-radius: 4px; background: var(--fill-2); color: var(--text-2); font-size: var(--fs-caption); }
.ilog-src.paste { background: color-mix(in srgb, var(--accent) 18%, transparent); color: var(--accent); }
.ilog-src.back { background: var(--fill-2); color: var(--text-3); }
.ilog-plat { color: var(--text-3); font-size: var(--fs-caption); }
.ilog-count { margin-left: auto; color: var(--text-1); font-variant-numeric: tabular-nums; }
.ilog-tag { padding: 0 5px; border-radius: 4px; border: 1px dashed var(--border); color: var(--text-3); font-size: var(--fs-caption); }
.ilog-acc { margin-top: 4px; display: flex; flex-wrap: wrap; gap: 5px; line-height: 1.6; }
/* 每个号一个可点的胶囊：点开看账号/密码/2FA，每项单独复制 */
.ilog-chip {
  padding: 1px 7px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--surface-2);
  color: var(--text-2);
  font-family: var(--font-mono);
  font-size: var(--fs-caption);
  line-height: 1.7;
  cursor: pointer;
}
.ilog-chip:hover { border-color: var(--brand); color: var(--text); }
.ilog-chip.on { border-color: var(--brand); background: color-mix(in srgb, var(--brand) 16%, transparent); color: var(--text); }
.ilog-chip.dead { text-decoration: line-through; opacity: 0.65; }
.ilog-detail {
  margin: 6px 0 2px;
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  background: var(--surface-2);
  font-size: var(--fs-caption);
}
.idl-line { display: flex; align-items: center; gap: 8px; padding: 2px 0; }
.idl-k { flex: 0 0 42px; color: var(--text-3); }
.idl-v { flex: 1 1 auto; color: var(--text-1); word-break: break-all; }
.idl-v.mono { font-family: var(--font-mono); }
.idl-copy {
  flex: 0 0 auto;
  padding: 0 7px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: transparent;
  color: var(--text-2);
  font-size: var(--fs-caption);
  line-height: 1.7;
  cursor: pointer;
}
.idl-copy:hover:not(:disabled) { border-color: var(--brand); color: var(--brand); }
.idl-copy:disabled { opacity: 0.4; cursor: default; }
.idl-warn { margin-top: 5px; color: var(--warn, var(--text-2)); }
.ilog-file { margin-top: 3px; font-size: var(--fs-caption); color: var(--text-3); word-break: break-all; }
.ilog-skip { margin-top: 3px; font-size: var(--fs-caption); color: var(--warn, var(--text-2)); }
.ilog-path { font-size: var(--fs-caption); color: var(--text-3); word-break: break-all; }
.paste-box {
  width: 100%;
  min-height: 320px;
  flex: 1 1 auto;
  resize: vertical;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  background: var(--surface-2);
  color: var(--text);
  font-family: var(--font-mono);
  font-size: var(--fs-callout);
  line-height: 1.55;
  white-space: pre;
  overflow: auto;
  outline: none;
}
.paste-box:focus { border-color: var(--brand); }
.paste-box::placeholder { color: var(--text-3); opacity: 0.75; }
.irow code {
  display: block;
  margin-top: 2px;
  font-family: var(--font-mono);
  font-size: var(--fs-footnote);
  color: var(--text-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* ── 账号健康体检面板 ── */
.health-head { display: flex; align-items: baseline; margin: 0; font-size: var(--fs-callout); color: var(--text); }
.health-batch {
  margin: 0;
  padding: 6px 10px;
  border: 1px solid var(--warn-line);
  border-radius: var(--r-sm);
  background: var(--warn-soft);
  font-size: var(--fs-subhead);
  color: var(--warn);
}
.health-table { width: 100%; border-collapse: collapse; table-layout: auto; font-size: var(--fs-subhead); }
.health-table th {
  padding: 8px;
  text-align: left;
  font-weight: 500;
  color: var(--text-3);
  border-bottom: 1px solid var(--border);
  white-space: nowrap;
}
.health-table td { padding: 8px; vertical-align: top; border-bottom: 1px solid var(--border); white-space: nowrap; }
.health-table tr.hl-bad { background: var(--danger-soft); }
.health-table tr.hl-warn { background: var(--warn-soft); }
/* 问题列给足宽度并允许换行，否则长句被截成「· 18 个号共用同…」 */
.health-table td.health-issues,
.health-table th:last-child {
  min-width: 240px;
  white-space: normal;
  word-break: break-word;
  line-height: 1.5;
}
.health-issues .iss-high { color: var(--danger); }
.health-issues .iss-mid { color: var(--warn); }

/* 「有勾选」态的小按钮 */
.x-mini.hl { color: var(--brand); border-color: var(--brand-line); background: var(--brand-soft); }
/* 强制登录：被冷却锁住的号专用，红色，和普通「登录」一眼区分 */
.x-mini.hi.force { color: var(--danger); border-color: var(--danger-line); background: var(--danger-soft); }

/* ── 窄容器自适应：卡片窄于 800 就收掉 IP / 上次在线 / 最后发布 ──
   800 与脚本里 ResizeObserver 的 autoNarrow 阈值一致，保证 colspan 和可见列数对得上 */
.x-card { container-type: inline-size; }
@container (max-width: 800px) {
  .tbl-wrap > table .col-opt { display: none; }
  .tbl-wrap > table { min-width: 560px; }
}

/* 断点原本写 1100px，比另外三页（1000/1000/760）保守太多：
   老板机器窗口 1008px 宽，正好被这条压成 2×2，看不到"一排四个指标"的设计本意。
   改成 820px，只有真正窄到放不下四列时才降级。 */
@media (max-width: 820px) {
  .stat-row { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 900px) {
  .search { width: 140px; flex: 1 1 140px; }
}
/* ── 一键改资料（2026-12-13） ── */
/* 必须带 .panel.wide 前缀：`.panel.wide { width: 580px }` 的特异性是 0,2,0，
   光写 `.gen-panel` 压不过它 —— 弹窗实际只有 580px，签名栏被挤成 110px */
.panel.wide.gen-panel { width: min(1120px, 94vw); }
.gen-warn { color: var(--warn); }
.gen-2col { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.gen-2col label { display: flex; align-items: center; gap: 8px; }
.gen-2col label > span { flex: 0 0 auto; font-size: var(--fs-subhead); color: var(--text-3); }
.gen-tools { display: flex; align-items: center; gap: 8px; margin: 4px 0 10px; flex-wrap: wrap; }
.gen-ow { display: flex; align-items: center; gap: 6px; margin-left: 12px; font-size: var(--fs-subhead); color: var(--text-3); }
.gen-ow input { margin: 0; }
.gen-table {
  border: 1px solid var(--border);
  border-radius: 10px;
  max-height: 46vh;
  overflow-y: auto;
}
.gen-row {
  display: grid;
  /* 签名是 30–120 字的长句，给它单列里最大的一份，并且下限卡死 200px ——
     原来写成 1fr 时在 1100 宽窗口里只剩 110px，生成出来的句子只看得见前 6 个字。 */
  grid-template-columns: 26px 48px 140px 140px minmax(200px, 1.6fr);
  gap: 8px;
  align-items: center;
  padding: 6px 10px;
  border-bottom: 1px solid var(--border);
}
/* 用 .gen-row 前缀压过下面的 `.gen-row .x-input { height: 30px }`，否则 textarea 被压回单行高 */
.gen-row .gen-bio {
  height: auto;
  min-height: 48px;
  padding: 6px 8px;
  line-height: 1.35;
  resize: vertical;
  font-family: inherit;
}
.gen-row:last-child { border-bottom: none; }
.gen-row.off { opacity: 0.45; }
.gen-head {
  position: sticky;
  top: 0;
  z-index: 1;
  background: var(--surface);
  font-size: var(--fs-subhead);
  color: var(--text-3);
}
.gen-ava {
  width: 40px;
  height: 40px;
  border-radius: 50%;
  border: 1px dashed var(--border-strong);
  background: var(--ctl-bg);
  color: var(--text-3);
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  cursor: pointer;
  font-size: 16px;
}
.gen-ava:hover { border-color: var(--primary); color: var(--primary); }
.gen-ava img { width: 100%; height: 100%; object-fit: cover; }
.gen-row .x-input { height: 30px; font-size: var(--fs-subhead); }
.gen-logs {
  margin-top: 8px;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--ctl-bg);
  font-size: var(--fs-subhead);
  color: var(--text-3);
  line-height: 1.7;
}

/* 出图进度行（2026-12-19）：跟日志同一行高，取消按钮就放在右端 */
.gen-ava-prog {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  margin-top: 8px;
  font-size: var(--fs-subhead);
  color: var(--text-2);
  font-variant-numeric: tabular-nums;
}
.gen-ava-fail { color: var(--danger); }

/* ── 生成用的配置（人设原型 / 禁用词 / prompt，2026-12-17）── */
.gen-cfg {
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  background: var(--surface-2);
  margin: 6px 0 8px;
}
.gen-cfg > summary {
  padding: 7px 12px;
  cursor: pointer; user-select: none;
  font-size: var(--fs-subhead); color: var(--text-2);
}
.gen-cfg[open] > summary { border-bottom: 1px solid var(--border); }
.gen-cfg-body { display: flex; flex-direction: column; gap: 8px; padding: 10px 12px; }
.gen-cfg-block { display: flex; flex-direction: column; gap: 4px; font-size: var(--fs-subhead); color: var(--text-3); }
.gen-cfg-block textarea { width: 100%; resize: vertical; line-height: 1.5; }
.gen-mono { font-family: var(--font-mono, monospace); font-size: var(--fs-footnote); }
.gen-cfg-ops { display: flex; align-items: center; gap: 8px; }
</style>
