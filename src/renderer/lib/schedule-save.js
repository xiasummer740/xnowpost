/**
 * 定时页保存时的「不归界面管的任务」保留逻辑（2026-11-15 真机事故）。
 *
 * 事故：给 YouTube / Instagram 加了两条 `collect`、两条 `publish` 闹钟后，
 * 定时页只画「一个采集面板 + 非 collect 的闹钟」：
 *   · `save()` 把**所有 collect 任务都过滤掉**，再按面板生成一条 —— 于是按平台的采集任务被删；
 *   · `publish` 不在模式按钮里，那一行渲染不出来。
 * 20:41 祥哥点了一次「保存全部」，4 条任务（含 06:10 YouTube 采集、08:40 YouTube 发布）当场消失。
 *
 * 这里的口径：**界面没展示/没管理的任务，保存时必须原样带回去**。
 * 这样即使以后再加新模式的闹钟，也不会被一次保存静默删掉。
 */

/** 只留纯数据：`_` 开头的是界面临时字段（浮层坐标、搜索词…），写盘会让 prompt/schedule 变脏 */
export function stripUiFields(job) {
  const out = {}
  for (const [k, v] of Object.entries(job || {})) {
    if (String(k).startsWith('_')) continue
    out[k] = v
  }
  return out
}

/**
 * 采集面板只管理「第一条 collect 任务」；其余 collect 任务（按平台分开的）要原样保留。
 *
 * @param {object[]} allJobs       页面内存里的全部任务
 * @param {number|string} managedId 采集面板正在编辑的那条的 id
 * @returns {object[]} 需要原样写回的 collect 任务（已去掉界面字段）
 */
export function preserveUnmanagedCollectJobs(allJobs, managedId) {
  const mid = Number(managedId)
  return (Array.isArray(allJobs) ? allJobs : [])
    .filter((j) => j && j.mode === 'collect')
    .filter((j) => Number(j.id) !== mid)
    .map(stripUiFields)
}

/**
 * 界面完全不认识的模式（既不在 MODE_OPTIONS，也不是 collect）也要保留 ——
 * 老数据里有 auto/post，未来还会加新模式。硬删等于丢用户的定时。
 */
export function preserveUnknownModeJobs(allJobs, knownModes) {
  const known = new Set((knownModes || []).map(String))
  return (Array.isArray(allJobs) ? allJobs : [])
    .filter((j) => j && j.mode && !known.has(String(j.mode)))
    .map(stripUiFields)
}

/**
 * 按 id 去重（保留第一次出现）。
 *
 * 2026-11-15 自测发现的二次事故：修完"保留额外任务"之后点一次「保存全部」→ 13 条任务
 * （collect 被算成"界面不认识的模式"又保留了一遍：11/31/32 外面多出 36/37/38）。
 * 保存前统一过一遍，宁可少一条也不能让同一条闹钟每天跑两次。
 */
export function dedupeById(jobs) {
  const seen = new Set()
  const out = []
  for (const j of (Array.isArray(jobs) ? jobs : [])) {
    if (!j) continue
    const key = j.id == null ? `_noid_${out.length}` : String(j.id)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(j)
  }
  return out
}
