const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('xnowpost', {
  // 是否为开发版（通过 main process 传入的可靠标记）
  isDev: process.argv.find(a => a.startsWith('--xnowpost-dev='))?.split('=')[1] === 'true',

  // 配置
  getConfig: () => ipcRenderer.invoke('config:get'),
  saveConfig: (config) => ipcRenderer.invoke('config:save', config),
  // 养号全局默认值（2026-12-10）：左侧「养号设置」页一次配好，闹钟留空时用它
  getWarmupDefaults: () => ipcRenderer.invoke('warmupDefaults:get'),
  saveWarmupDefaults: (raw) => ipcRenderer.invoke('warmupDefaults:save', raw),
  // 评论词库页专用：只改自己那几个字段，不冲掉养号设置页填的值（2026-12-16）
  patchWarmupDefaults: (raw) => ipcRenderer.invoke('warmupDefaults:patch', raw),
  getCommentStats: (raw) => ipcRenderer.invoke('comments:stats', raw),
  resetCommentUsed: () => ipcRenderer.invoke('comments:resetUsed'),
  // 日报文案模板（2026-12-17）：推 TG 的标题/指标简称/分隔线，原来是写死的
  getReportTemplate: () => ipcRenderer.invoke('reportTemplate:get'),
  saveReportTemplate: (raw) => ipcRenderer.invoke('reportTemplate:save', raw),
  // 生成指令（提示词）可视化编辑（2026-12-10）：出厂原文只读，用户改过的优先
  listPrompts: () => ipcRenderer.invoke('prompts:list'),
  getPrompt: (key) => ipcRenderer.invoke('prompts:get', key),
  savePrompt: (key, text) => ipcRenderer.invoke('prompts:save', key, text),
  resetPrompt: (key) => ipcRenderer.invoke('prompts:reset', key),
  // 常用参数旋钮（字幕字数 / 镜头秒数 / 正文长短 / 标签数 / 报的起价）
  getPromptParams: () => ipcRenderer.invoke('prompts:params'),
  savePromptParams: (patch) => ipcRenderer.invoke('prompts:saveParams', patch),
  resetPromptParams: () => ipcRenderer.invoke('prompts:resetParams'),
  testApi: (type, key) => ipcRenderer.invoke('config:test', type, key),
  // DeepSeek 模型列表 + 「请求的模型实际被路由到哪个模型」
  aiModels: () => ipcRenderer.invoke('ai:models'),
  // AI 助手（对话 + 动作确认）。写操作只有经由 assistantAnswer 传 approve 才会执行。
  assistantSend: (text) => ipcRenderer.invoke('assistant:send', text),
  assistantAnswer: (approvals) => ipcRenderer.invoke('assistant:answer', approvals),
  assistantState: () => ipcRenderer.invoke('assistant:state'),
  assistantReset: () => ipcRenderer.invoke('assistant:reset'),
  // 撤销一次写操作（30 分钟内有效，只能撤改配置/改定时）
  assistantUndo: (id) => ipcRenderer.invoke('assistant:undo', id),
  /**
   * 订阅「助手主动回报」（跑完的生成/发布任务自动把结果推回对话）。
   * 返回取消订阅函数，页面卸载时调用，避免热更新后重复累积监听。
   */
  onAssistantUpdate: (callback) => {
    const handler = (_event, payload) => { try { callback(payload); } catch (_) { /* 忽略渲染错误 */ } };
    ipcRenderer.on('assistant:update', handler);
    return () => ipcRenderer.removeListener('assistant:update', handler);
  },
  testBit: (apiKey, opts) => ipcRenderer.invoke('config:testBit', apiKey, opts),
  listFoxProfiles: () => ipcRenderer.invoke('config:foxProfiles'),
  getDataDir: () => ipcRenderer.invoke('config:getDataDir'),
  selectDataDir: (opts) => ipcRenderer.invoke('config:selectDir', opts),
  pickImages: () => ipcRenderer.invoke('config:pickImages'),
  // 拖拽进来的 File 对象在 Electron 32+ 已经没有 .path 了，
  // 必须走 webUtils.getPathForFile 才能拿到真实路径
  getPathForFile: (file) => {
    try { return webUtils.getPathForFile(file); } catch (_) { return ''; }
  },
  // 粘贴的剪贴板图片没有路径，只能把字节交给主进程落盘
  savePastedImage: (buffer, ext) => ipcRenderer.invoke('config:savePastedImage', buffer, ext),
  migrateData: (newDir) => ipcRenderer.invoke('config:migrateData', newDir),

  // 引擎
  runEngine: (mode, topic, options) => ipcRenderer.invoke('engine:run', mode, topic, options),
  cancelEngine: () => ipcRenderer.invoke('engine:cancel'),
  getEngineStatus: () => ipcRenderer.invoke('engine:status'),
  getFailureCount: () => ipcRenderer.invoke('engine:failureCount'),

  // 日志
  getLogs: () => ipcRenderer.invoke('logs:get'),
  getLogsByDate: (date) => ipcRenderer.invoke('logs:history', date),
  clearLogs: () => ipcRenderer.invoke('logs:clear'),
  openLogFolder: () => ipcRenderer.invoke('logs:openFolder'),
  onLog: (callback) => {
    const listener = (_event, entry) => callback(entry);
    ipcRenderer.on('engine:log', listener);
    return () => ipcRenderer.removeListener('engine:log', listener);
  },

  // 历史
  getHistory: () => ipcRenderer.invoke('history:list'),
  readSession: (dir) => ipcRenderer.invoke('session:read', dir),
  getThumbnail: (dir) => ipcRenderer.invoke('session:thumbnail', dir),
  openOutputDir: () => ipcRenderer.invoke('shell:openOutput'),
  openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url),
  exportCsv: (content, name) => ipcRenderer.invoke('export:csv', content, name),

  // 费用
  getLatestCost: () => ipcRenderer.invoke('cost:latest'),

  // 采集数据
  runCollect: (accounts) => ipcRenderer.invoke('collect:run', accounts),
  cancelCollect: () => ipcRenderer.invoke('collect:cancel'),
  getLatestCollect: () => ipcRenderer.invoke('collect:latest'),
  getDailyReport: (date) => ipcRenderer.invoke('report:daily', date),
  getTrend: (days) => ipcRenderer.invoke('report:trend', days),
  // 某天的「发布侧」结果（发了 N 条 / 失败 M 条 / 未确认 K 条）—— 日报页用
  getPublishDay: (date) => ipcRenderer.invoke('report:publishDay', date),
  pushReport: (date) => ipcRenderer.invoke('report:push', date),

  // 自动更新
  checkUpdate: () => ipcRenderer.invoke('update:check'),
  downloadUpdate: () => ipcRenderer.invoke('update:download'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  onUpdateAvailable: (callback) => {
    const listener = (_event, info) => callback(info);
    ipcRenderer.on('update:available', listener);
    return () => ipcRenderer.removeListener('update:available', listener);
  },
  onUpdateNotAvailable: (callback) => {
    const listener = () => callback();
    ipcRenderer.on('update:not-available', listener);
    return () => ipcRenderer.removeListener('update:not-available', listener);
  },
  onUpdateProgress: (callback) => {
    const listener = (_event, progress) => callback(progress);
    ipcRenderer.on('update:progress', listener);
    return () => ipcRenderer.removeListener('update:progress', listener);
  },
  onUpdateDownloaded: (callback) => {
    const listener = () => callback();
    ipcRenderer.on('update:downloaded', listener);
    return () => ipcRenderer.removeListener('update:downloaded', listener);
  },
  onUpdateError: (callback) => {
    const listener = (_event, message) => callback(message);
    ipcRenderer.on('update:error', listener);
    return () => ipcRenderer.removeListener('update:error', listener);
  },

  // 引擎进度
  onProgress: (callback) => {
    const listener = (_event, progress) => callback(progress);
    ipcRenderer.on('engine:progress', listener);
    return () => ipcRenderer.removeListener('engine:progress', listener);
  },

  // 调度器状态实时推送
  onEngineStatusPush: (callback) => {
    const listener = (_event, status) => callback(status);
    ipcRenderer.on('engine:status-push', listener);
    return () => ipcRenderer.removeListener('engine:status-push', listener);
  },

  // 定时任务
  getSchedules: () => ipcRenderer.invoke('schedule:list'),
  saveSchedules: (jobs) => ipcRenderer.invoke('schedule:save', jobs),
  // 清掉闹钟名单里已经删掉的号（主进程直接写盘，用户不用手动点保存）
  pruneScheduleGhosts: () => ipcRenderer.invoke('schedule:pruneGhosts'),
  getScheduleProgress: () => ipcRenderer.invoke('schedule:progress'),
  // 首页「今天要跑的任务」表（主进程算好状态，界面只显示）
  getSchedulePlan: () => ipcRenderer.invoke('schedule:plan'),
  // 懒人设定（任务组）：一个闹钟 = 多平台 × 多任务 × 跑一次/循环
  getScheduleRunning: () => ipcRenderer.invoke('schedule:running'),
  stopScheduleCurrent: (opts) => ipcRenderer.invoke('schedule:stopCurrent', opts || {}),
  getScheduleGroups: () => ipcRenderer.invoke('schedule:groups'),
  saveScheduleGroups: (payload) => ipcRenderer.invoke('schedule:saveGroups', payload),
  migrateScheduleGroups: () => ipcRenderer.invoke('schedule:migrateGroups'),
  getRecentRuns: (args) => ipcRenderer.invoke('runs:recent', args),

  // 网络节点（内置 xray 内核）：小白只做一件事 = 把 vless:// 链接粘进来
  proxyStatus: () => ipcRenderer.invoke('proxy:status'),
  proxyImportNode: (payload) => ipcRenderer.invoke('proxy:importNode', payload),
  proxyTest: () => ipcRenderer.invoke('proxy:test'),
  proxyRestart: () => ipcRenderer.invoke('proxy:restart'),
  proxyClear: () => ipcRenderer.invoke('proxy:clear'),
  proxyParseSk5: (payload) => ipcRenderer.invoke('proxy:parseSk5', payload),
  proxyExportSk5: (payload) => ipcRenderer.invoke('proxy:exportSk5', payload),
  proxySaveSk5: (payload) => ipcRenderer.invoke('proxy:saveSk5', payload),
  proxyAssignSk5: (payload) => ipcRenderer.invoke('proxy:assignSk5', payload),
  proxyClearSk5: () => ipcRenderer.invoke('proxy:clearSk5'),
  proxyListBackups: () => ipcRenderer.invoke('proxy:listBackups'),
  proxyRestoreBackup: (payload) => ipcRenderer.invoke('proxy:restoreBackup', payload),
  // SK5 清单单条编辑 / 单条删除（2026-11-21）：index 不改、台账同步前移的规则在主进程里
  proxyUpdateNode: (payload) => ipcRenderer.invoke('proxy:updateNode', payload),
  proxyDeleteNode: (payload) => ipcRenderer.invoke('proxy:deleteNode', payload),
  // 批量设置到期日（十几个一起买的，多选后一次设）：不重建内核，纯元数据
  proxySetExpiry: (payload) => ipcRenderer.invoke('proxy:setExpiry', payload),
  proxyProbeNodes: (payload) => ipcRenderer.invoke('proxy:probeNodes', payload),
  // 一键删掉体检不通的节点，被它占着的环境一起解绑（2026-12-12）
  proxyPurgeDead: (payload) => ipcRenderer.invoke('proxy:purgeDead', payload),

  // 浏览器环境（浏览器内核托管面：新建 / 删除 / 启动 / 停止 / 测出口）
  // 2026-10-28：整合成一个软件 —— 这个界面替代浏览器内核的窗口
  listBrowserEnvs: () => ipcRenderer.invoke('envs:list'),
  createBrowserEnv: (payload) => ipcRenderer.invoke('envs:create', payload),
  startBrowserEnv: (env) => ipcRenderer.invoke('envs:start', env),
  stopBrowserEnv: (env) => ipcRenderer.invoke('envs:stop', env),
  deleteBrowserEnv: (payload) => ipcRenderer.invoke('envs:delete', payload),
  ipCheckBrowserEnv: (env) => ipcRenderer.invoke('envs:ipCheck', env),
  ensureBrowserService: () => ipcRenderer.invoke('envs:ensureService'),

  // 账号（批量登录可视化）
  listAccounts: () => ipcRenderer.invoke('accounts:list'),  pickAccountFile: () => ipcRenderer.invoke('accounts:pickFile'),
  // 2026-12-09：把「只在内核里、还没进配置」的环境补进 user.json.accounts
  ensureAccounts: (names) => ipcRenderer.invoke('accounts:ensure', { names }),
  /** 封禁档案（2026-12-06）：被删死号的用户名/邮箱留档，加号前先查 */
  listAccountArchive: () => ipcRenderer.invoke('archive:list'),
  checkAccountArchive: (q) => ipcRenderer.invoke('archive:check', q),
  removeAccountArchive: (index) => ipcRenderer.invoke('archive:remove', index),
  /** 账号库：需手机验证的号（读 data/need-phone-verify.txt） */
  readAccountLibrary: () => ipcRenderer.invoke('accounts:library'),
  openAccountInbox: () => ipcRenderer.invoke('accounts:openInbox'),
  backupAccountFiles: () => ipcRenderer.invoke('accounts:backupFiles'),
  saveAccountCredentials: (payload) => ipcRenderer.invoke('accounts:saveCredentials', payload),
  detectAccountRegion: (payload) => ipcRenderer.invoke('accounts:detectRegion', payload),
  exportAccountsText: (payload) => ipcRenderer.invoke('accounts:exportText', payload),
  backupAccountSecrets: () => ipcRenderer.invoke('accounts:backupSecrets'),
  runAccountLogin: (opts) => ipcRenderer.invoke('accounts:run', opts),
  cancelAccountLogin: () => ipcRenderer.invoke('accounts:cancel'),
  syncAccountProfiles: (opts) => ipcRenderer.invoke('accounts:syncProfiles', opts),
  getAccountAvatar: (env) => ipcRenderer.invoke('accounts:avatar', env),
  // 删除账号：环境 + 配置 + 资料缓存 + 头像 + 凭据一起清（2026-11-13）
  removeAccount: (payload) => ipcRenderer.invoke('accounts:remove', payload),
  // 账号健康自检（2026-11-14）：语言/时区与出口 IP 是否矛盾、同 IP 几个号、行为节奏
  accountsHealth: (opts) => ipcRenderer.invoke('accounts:health', opts),
  // 后台模式即时开关（2026-11-14）：切换时立刻把已开着的浏览器窗口 park/恢复
  parkAllEnvs: (payload) => ipcRenderer.invoke('envs:parkAll', payload),
  // 平台页一键添加账号：算下一个环境名 + 新建浏览器内核环境 + 绑定平台（2026-11-15）
  addPlatformAccount: (payload) => ipcRenderer.invoke('platforms:addAccount', payload),
  // 首启体检（2026-12-01）：首页卡片用，只读不启动
  healthCheck: () => ipcRenderer.invoke('health:check'),
  startKernel: () => ipcRenderer.invoke('health:startKernel'),
  // 凭据加密（2026-12-01）：状态 / 开关 / 口令包导出导入
  secretsStatus: () => ipcRenderer.invoke('secrets:status'),
  secretsSetEncryption: (on) => ipcRenderer.invoke('secrets:setEncryption', on),
  secretsExport: (password) => ipcRenderer.invoke('secrets:export', password),
  secretsImport: (password) => ipcRenderer.invoke('secrets:import', password),
  // 登录并在同一浏览器里抓资料，窗口保持开启（2026-11-15）
  loginAndSync: (payload) => ipcRenderer.invoke('accounts:loginAndSync', payload),
  importAccountFile: (file, opts) => ipcRenderer.invoke('accounts:import', file, opts),
  importAccountLog: (opts) => ipcRenderer.invoke('accounts:importLog', opts),
  importAccountPreview: (file, opts) => ipcRenderer.invoke('accounts:importPreview', file, opts),
  importAccountTemplate: () => ipcRenderer.invoke('accounts:importTemplate'),
  copyText: (text) => ipcRenderer.invoke('accounts:copy', text),
  pickAccountImage: () => ipcRenderer.invoke('accounts:pickImage'),
  previewAccountImage: (file) => ipcRenderer.invoke('accounts:imagePreview', file),
  editAccountProfiles: (opts) => ipcRenderer.invoke('accounts:editProfiles', opts),
  genAccountProfiles: (opts) => ipcRenderer.invoke('accounts:genProfiles', opts),
  // 账号资料生成器的可改配置（2026-12-17）：人设原型 / 禁用词 / prompt 措辞
  getProfileConfig: () => ipcRenderer.invoke('profileConfig:get'),
  saveProfileConfig: (raw) => ipcRenderer.invoke('profileConfig:save', raw),
  resetProfileConfig: () => ipcRenderer.invoke('profileConfig:reset'),
  // AI 助手的可改配置（2026-12-17）：系统提示词 + 示例提问
  getAssistantConfig: () => ipcRenderer.invoke('assistantConfig:get'),
  saveAssistantConfig: (raw) => ipcRenderer.invoke('assistantConfig:save', raw),
  genAccountAvatars: (opts) => ipcRenderer.invoke('accounts:genAvatars', opts),
  // 取消正在跑的批量头像（2026-12-19）：只 abort，已经出好的图保留
  cancelAccountAvatars: () => ipcRenderer.invoke('avatars:cancel'),
  backupAccountCookies: (envs) => ipcRenderer.invoke('accounts:backup', envs),
  launchAccountEnv: (env, action) => ipcRenderer.invoke('accounts:launch', env, action),
  // 每个账号最后一次发布成功的时间（账本 + .published）
  getPublishTimes: () => ipcRenderer.invoke('accounts:publishTimes'),
  onPublishTimesUpdated: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('accounts:publishTimesUpdated', listener);
    return () => ipcRenderer.removeListener('accounts:publishTimesUpdated', listener);
  },
  onAccountProgress: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('accounts:progress', listener);
    return () => ipcRenderer.removeListener('accounts:progress', listener);
  },
  /**
   * 资料被改过 / 被抓过（2026-12-20 第二轮）：所有页面收到就重读。
   * 以前只有账号页在 done 时自己刷，账号库 / 平台页 / 日报都是进页面才读一次。
   */
  onProfilesUpdated: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('profiles:updated', listener);
    return () => ipcRenderer.removeListener('profiles:updated', listener);
  },

  // 发布（opts 可指定 { maxCount, budgetMs }）
  runPublish: (opts) => ipcRenderer.invoke('publish:run', opts),
  getPendingPublish: () => ipcRenderer.invoke('publish:pending'),

  // 应用
  restartApp: () => ipcRenderer.invoke('app:restart'),

  // 「我的要求」—— 界面上那段人话（2026-12-01）
  // get 回来 { text, defaultText, isDefault }；save 空内容会返回 { ok:false, error }
  requirementsGet: () => ipcRenderer.invoke('requirements:get'),
  requirementsSave: (text) => ipcRenderer.invoke('requirements:save', text),
  requirementsReset: () => ipcRenderer.invoke('requirements:reset'),
  requirementsTranslate: (brief) => ipcRenderer.invoke('requirements:translate', brief),
});
