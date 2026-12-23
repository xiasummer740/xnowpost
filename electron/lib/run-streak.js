/**
 * 「同一任务连续失败几轮」——首页任务表打标 + 页首状态条降级用（2026-11-18）。
 *
 * 为什么需要：真机里 `01:00 / 01:48 / 02:30 / 17:37` 同一个「批量生成+发布」连着四轮全失败，
 * 任务表照样写「明天 19:24 批量生成+发布」、页首照样写「一切就绪」—— 用户只能靠自己盯出来。
 * 连续失败必须是一个**一眼能看到**的信号，不是让人去数已完成任务表。
 *
 * 口径（改之前先想清楚，别改成"数所有非 ok"）：
 *   · 只数 `failed / timeout` —— 这两类才是任务真的没跑成；
 *   · `unconfirmed` **不算失败但断链**（2026-11-18 真机修正）：它表示"发过了但没证明公开"，
 *     记录里的原话是「11 个号，成功 10，失败 1（09），发布 10 条，未确认 1 条」——
 *     把它算成失败会让页首出现「已连续失败 4 轮 —— 成功 10，失败 1」这种自相矛盾的告警，
 *     而且停用的任务再也不会跑出 ok 来断链，红条会永远挂着。它去「需人工核对」，不来这里。
 *   · `interrupted`（应用重启打断）、`skipped`（没执行）、`insufficient`（数据不足）、
 *     `partial`（部分号没成）同样**不算失败**，遇到就停止计数（它们不代表任务本身跑挂了）；
 *   · 只有 `jobId` 是正整数的记录参与（手动轮次 jobId=0，没有稳定任务身份，不构成"同一个任务"）。
 *   · **连续段要求 label 一致**（2026-11-18 真机补）：job id 会被复用 —— 真机上 `#27`
 *     11-17 是「养号」、11-18 改成「批量生成+发布」，两种任务的历史被混成一段
 *     「连续失败 4 轮」纯属张冠李戴。改名/换模式 = 换了件事，断链。
 *
 * 纯函数，不碰磁盘 —— 单测在 `tests/unit/run-streak.test.js`。
 */

export const FAIL_RESULTS = ['failed', 'timeout'];

/**
 * 记录里绝大多数号其实跑成了，就不算「这一轮失败」（2026-12-04 加）。
 *
 * 起因：老板看着页首「批量生成+发布 已连续失败 3 轮」来问，翻记录发现每轮 16 个号里
 * 14~15 个都发布成功了，只有 1 个号卡在视频生成环节。整轮 result 记 failed 没错，
 * 但把它算进"连续失败"就是在放大问题：页首喊崩、已发出去的 14 条被埋掉。
 *
 * 判据保守：逐号结论 ≥3 条且 ok 过半才豁免。手写记录/老记录没有 accounts 字段 → 行为不变。
 */
function mostlyOk(rec) {
  const accs = Array.isArray(rec?.accounts) ? rec.accounts : [];
  if (accs.length < 3) return false;
  const okN = accs.filter((a) => a && a.level === 'ok').length;
  return okN >= Math.ceil(accs.length / 2);
}

/**
 * @param {Array<object>} records `data/runs/*.json` 的内容数组（顺序无所谓）
 * @param {object} [opts]
 * @param {number} [opts.minCount] 连续几轮才算"连续失败"（默认 2）
 * @returns {Record<string, {count:number,result:string,reason:string,finishedAtMs:number}>}
 *   只包含达到 minCount 的 jobId
 */
export function computeRunStreaks(records, { minCount = 2 } = {}) {
  const fails = new Set(FAIL_RESULTS);
  const byId = new Map();
  for (const rec of Array.isArray(records) ? records : []) {
    if (!rec || typeof rec !== 'object') continue;
    const id = Number(rec.jobId);
    if (!Number.isInteger(id) || id <= 0) continue;
    const fin = Number(rec.finishedAtMs) || 0;
    if (!fin) continue;
    if (!byId.has(id)) byId.set(id, []);
    byId.get(id).push(rec);
  }

  const out = {};
  for (const [id, list] of byId) {
    list.sort((a, b) => (Number(b.finishedAtMs) || 0) - (Number(a.finishedAtMs) || 0));
    let count = 0;
    let last = null;
    let segLabel = null;
    for (const rec of list) {
      const res = String(rec.result || 'failed');
      if (!fails.has(res)) break;   // 成功 / 部分 / 中断 / 跳过 / 数据不足 / 未确认 → 连续段结束
      if (mostlyOk(rec)) break;     // 多数号已成功（2026-12-04）→ 断链，别拿 1/16 喊"连续失败"
      const label = String(rec.label || '').trim();
      if (segLabel === null) segLabel = label;
      else if (label !== segLabel) break;  // 同一个 id 换了任务（改名/换模式）→ 不是"同一件事"
      count += 1;
      if (!last) last = rec;
    }
    if (count >= minCount) {
      out[id] = {
        count,
        result: String(last.result || 'failed'),
        reason: String(last.reason || '').slice(0, 120),
        label: String(last.label || '').trim(),
        finishedAtMs: Number(last.finishedAtMs) || 0,
        startedAtMs: Number(last.startedAtMs) || 0,
      };
    }
  }
  return out;
}

/**
 * 把「连续失败」补成界面能直接用的形状（2026-11-29 用户报「上面说连续失败、下面说全部成功」）。
 *
 * 真机事故：`#27`（07:00，启用中，天天 ok）和 `#34`（18:00，11-25 之后已停用，11-22~25 连挂
 * 四轮）**label 完全一样**都叫「批量生成+发布」。页首按 id 取最差的那个、文案只印 label →
 * 用户看到"上面说失败 4 轮、下面 07:00 全部成功"，像是界面在乱报。
 *
 * 所以除了 count/reason，还要带上「这条任务现在启不启用、计划几点」：
 *   · `enabled=false` 的任务不会再跑，也就永远跑不出 ok 来断链 → 界面必须明说「已停用」，
 *     否则这条告警会一直挂着（真机从 11-25 挂到记录被 7 天清理为止）。
 *   · `planTime` 用来区分同名的两个任务（`#27 · 07:00` / `#34 · 18:00`）。
 *
 * 只做纯数据，不格式化时间（HH:MM / MM-DD 留在调用方，避免这里的时区依赖）。
 * 单测：`tests/unit/run-streak.test.js`。
 *
 * @param {Array<object>} records `data/runs/*.json` 的内容数组
 * @param {Array<object>} jobs `schedule.json` 里的任务（用来查 enabled / time）
 * @param {object} [opts] 透传给 computeRunStreaks（minCount）
 */
export function buildStreakView(records, jobs, opts = {}) {
  const streaks = computeRunStreaks(records, opts);
  const jobById = new Map(
    (Array.isArray(jobs) ? jobs : []).map((j) => [Number(j?.id) || 0, j]),
  );
  const out = {};
  for (const [id, s] of Object.entries(streaks)) {
    const j = jobById.get(Number(id));
    out[id] = {
      ...s,
      label: s.label || `任务 #${id}`,
      // 找不到这个 id = 任务已从 schedule.json 删掉，当成"不会再跑"
      enabled: j ? j.enabled !== false : false,
      planTime: String(j?.time || ''),
    };
  }
  return out;
}
