/**
 * 从一轮任务的输出里认出「哪个号成了、哪个号没成」。
 *
 * 为什么要有这个文件（2026-11-01 用户口径）：
 *   首页要一张「已完成任务 + 完成情况」的表，得能逐号说清成功/失败。
 *   这些信息以前只存在于 `logs/scheduler-<日期>.log` 的文字里 —— 主进程要展示，
 *   只能去 grep 日志文本，而日志措辞随时会改（CLAUDE.md 明令不许靠日志文字判成败）。
 *   所以：调度器跑完时**顺手把逐号结论解析成数据**写进轮次记录（`accounts` 字段），
 *   界面只读记录。日志怎么改措辞，这里跟着改一处即可。
 *
 * ⚠️ 只解析**明确的行首图标**（✅ / ⚠️ / ❌），和 `electron/lib/log-lines.js` 同一套规矩：
 *   别按「行里出现失败两个字」判断（`不算推送失败` 这种会误判）。
 * ⚠️ 必须排除 `🌐 打开指纹环境 / ✅ 指纹环境 TK05 已关闭` 这类环境开关行：
 *   它们同样以 ✅ 开头、同样带 TKxx，混进来会把刚失败的号"覆盖成成功"。
 */

const LEVEL_BY_ICON = new Map([
  ['✅', 'ok'],
  ['⚠', 'warn'],
  ['❌', 'error'],
]);

/** 行首第一个码位（不能用字符类：⚠️ 的变体选择符会把 emoji 拆开，见 log-lines.js 的坑） */
function headOf(line) {
  return [...line][0] || '';
}

function levelOf(line) {
  return LEVEL_BY_ICON.get(headOf(line)) || '';
}

/** 环境开关行，一律不算「这个号跑了什么」 */
const NOISE = /指纹环境|已启动|已关闭|窗口缩到任务栏/;

/**
 * 一行 → { env, level, text } 或 null
 *
 * 认这三种写法（都来自实测日志）：
 *   养号  `✅ TK01 看了 40 条（真播 40 条，共 562 秒） · 赞4`
 *   养号  `⚠️ TK05 看了 4 条（真播 3 条，共 38 秒） · 无动作 · 卡住11次`
 *   养号  `❌ TK09 养号失败：环境 TK09 的浏览器进程起来了，但页面 150 秒都没就绪…`
 *   批量  `✅ 批量 · 账号 01（1/11） 完成` / `❌ 批量 · 账号 01（1/11） 失败：…`
 *   采集  `✅ 01: {"views":4,…} (@demo_legacy_handle)` / `❌ 03: …`
 */
export function parseAccountLine(raw) {
  const line = String(raw || '').replace(/^\[[^\]]*\]\s*/, '').trim();   // 去掉日志时间戳
  if (!line) return null;
  const level = levelOf(line);
  if (!level) return null;
  if (NOISE.test(line)) return null;

  // ① 养号 / 发布这类按环境名报的
  /**
   * ⚠️ 2026-11-14：这里原来只认 `TK\d{2}` —— Ins 养号的收尾行是
   * `✅ INS09  正常完成  看 11 条/189 秒 · 赞 1 · 关注 0`，一条都匹配不到。
   * 于是调度器跑完 Ins 养号后「已完成任务」表写着"这轮没记逐号结论"（实际跑了，只是解析丢了）。
   * 用户问「INS 养号定时闹钟全流程正常吗」就是卡在这一环。
   * 现在认 `TK01` / `INS01` 两种前缀，数字 1~3 位，且不区分大小写。
   */
  let m = line.match(/^(?:✅|⚠️?|❌)\s*([A-Z]{2,5}\d{1,3})\b/i);
  if (m) return { env: m[1].toUpperCase(), level, text: clip(line) };

  // ② 批量：`✅ 批量 · 账号 01（1/11） 完成`
  m = line.match(/^(?:✅|⚠️?|❌)\s*批量\s*·\s*账号\s*(\d{1,2})/);
  if (m) return { env: 'TK' + String(m[1]).padStart(2, '0'), level, text: clip(line) };

  // ②b 批量（多平台）：`✅ 批量 · INS01 …` / `✅ 批量 · YT01 …`
  // 前缀只认 TK|INS 会把 YouTube 漏掉 → 那轮又变成"没记逐号结论"（2026-11-29 修）。
  m = line.match(/^(?:✅|⚠️?|❌)\s*批量\s*·\s*([A-Z]{2,5}\d{1,3})/i);
  if (m) return { env: m[1].toUpperCase(), level, text: clip(line) };

  // ③ 采集：`✅ 01: {…}`（两位数账号序号 + 冒号）
  m = line.match(/^(?:✅|⚠️?|❌)\s*(\d{2}):\s/);
  if (m) return { env: 'TK' + m[1], level, text: clip(line) };

  return null;
}

function clip(s, n = 80) {
  const t = String(s).replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n) + '…' : t;
}

/**
 * 整轮输出 → 逐号结论（同一账号出现多次时以**最后一次**为准：重试后的那次才是真的）
 * @returns {Array<{env: string, level: 'ok'|'warn'|'error', text: string}>}
 */
export function parseAccountResults(lines = []) {
  const byEnv = new Map();
  for (const line of Array.isArray(lines) ? lines : []) {
    const hit = parseAccountLine(line);
    if (hit) byEnv.set(hit.env, hit);
  }
  return [...byEnv.values()].sort((a, b) => a.env.localeCompare(b.env));
}

/**
 * 逐号结论 + 「计划覆盖的账号」+ 「预检跳过的账号」→ 表格要画的那一排
 *
 * 为什么要有它（2026-11-03 用户口径）：「还有其它账号呢，什么状态也没说呀」——
 * 14:00 那轮养号配置的是 11 个号，记录里只有 8 个（旧的 400 行缓冲把 01/02/03 挤掉了），
 * 表格就只画 8 个 chip，用户没法判断那 3 个号是「没让它跑」还是「跑了没记录」。
 *
 * 现在按 `planned` 补位：有结论的用结论，没结论的给一条 `level:'none'`（界面灰显）——
 * 缺几号、缺哪几号，一眼看见。`planned` 里没有、但确实有结论的号也照画（老记录没 planned）。
 *
 * 2026-12-13 加第三参 `dropped`（`[{env, reason}]`，调度器预检判死的号）：
 *   这些号**这轮根本没让它跑**，画成灰牌但写清原因（未登录 / 已封禁 / 要验证），
 *   而且**不计入 missing** —— 「跳过」和「缺」是两件事：缺 = 该跑却没结论（可能漏了），
 *   跳过 = 明确没跑（有原因）。以前把它们从 planned 里删掉，界面上就彻底消失了。
 *   ⚠️ 也**不要**塞进 `accounts`：`run-level.js` 见到 warn 就判「部分完成」，
 *   27 个号全养满也会被染成黄牌。
 *
 * @returns {{rows: Array<{env:string, level:string, text:string, missing?:boolean, skipped?:boolean}>, missing: string[], skipped: string[], empty: boolean}}
 */
export function mergePlannedAccounts(accounts = [], planned = [], dropped = []) {
  const list = (Array.isArray(accounts) ? accounts : []).filter((a) => a && a.env);
  const planList = (Array.isArray(planned) ? planned : [])
    .map((e) => String(e || '').trim())
    .filter(Boolean);
  // env → 原因（原因可能为空串，所以用 has() 判存在，不能用真值判断）
  const dropMap = new Map();
  for (const d of Array.isArray(dropped) ? dropped : []) {
    const env = String((d && d.env) || (typeof d === 'string' ? d : '')).trim();
    if (!env) continue;
    dropMap.set(env, String((d && d.reason) || '').trim());
  }
  // 一条结论都没有 = 「这轮没记逐号结论」，和「缺了某几个号」是两件事：
  // 前者画一排灰牌等于把 11 个号都说成"缺"，但结果又写着「全部成功」——用户会当成自相矛盾。
  // 所以全空时不补位，交给界面说「这轮没记逐号结论（计划 11 个号）」。
  // 跳过的号即使在这一支也要报出来（它跟"有没有记下来"无关，是确实没让它跑）。
  if (!list.length) {
    const skippedOnly = planList.filter((env) => dropMap.has(env));
    return {
      rows: [],
      missing: planList.filter((env) => !dropMap.has(env)),
      skipped: [...new Set(skippedOnly)],
      empty: true,
    };
  }
  const byEnv = new Map();
  for (const a of list) byEnv.set(String(a.env).trim(), a);
  const rows = [];
  const missing = [];
  const skipped = [];
  const seen = new Set();
  for (const env of planList) {
    if (seen.has(env)) continue;
    seen.add(env);
    const hit = byEnv.get(env);
    if (hit) {
      rows.push(hit);
      byEnv.delete(env);
      continue;
    }
    if (dropMap.has(env)) {
      const why = dropMap.get(env) || '预检未通过';
      rows.push({ env, level: 'none', text: `本轮跳过：${why}`, skipped: true });
      skipped.push(env);
      continue;
    }
    rows.push({ env, level: 'none', text: '本轮没有这个号的结论（没跑到它，或记录没落地）', missing: true });
    missing.push(env);
  }
  for (const hit of byEnv.values()) rows.push(hit);
  return { rows, missing, skipped, empty: false };
}

/**
 * 流式收集逐号结论（**边跑边收**，不靠事后翻整轮输出）
 *
 * 为什么要有它（2026-11-03 发现）：调度器只留最近 400 行输出（开头固定 40 行），
 * 批量轮一个号就有几百行、11 个号一轮 ⇒ 前几个号的 `✅ 批量 · 账号 01（1/11） 完成`
 * 早就被滚动淘汰了。于是 `parseAccountResults(captureLines)` 返回空数组，
 * 首页「已完成任务」表 11-02 / 11-03 两轮批量都显示「这轮没记逐号结论」——
 * 而日志里 11 条完成行一条不少。逐号结论必须**在转发时**就攒下来。
 */
export function createAccountCollector() {
  const byEnv = new Map();
  return {
    /** 吃一行原始输出；是逐号行就记下（返回命中的那条，便于调用方打点） */
    push(raw) {
      const hit = parseAccountLine(raw);
      if (hit) byEnv.set(hit.env, hit);
      return hit;
    },
    /**
     * 直接登记一条结论 —— 给「结论不是子进程输出」的分支用。
     *
     * 2026-11-04 07:00 的教训：批量轮的 `✅ 批量 · 账号 01（1/11） 完成` 是**调度器自己**
     * `log()` 打的汇总行，根本不经过 `forward()`（forward 只吃子进程 stdout）→ 流式收集
     * 一条也收不到 → 首页那轮显示「11 个号 · 缺 11」的灰牌，而结果明明写着「全部成功」。
     * 批量分支自己数出来的 `done / failedList / skippedList` 才是权威来源，直接 set 进来。
     */
    set(env, level, text) {
      const key = String(env || '').trim();
      if (!key) return null;
      const item = {
        env: key,
        level: ['ok', 'warn', 'error'].includes(level) ? level : 'ok',
        text: String(text || ''),
      };
      byEnv.set(key, item);
      return item;
    },
    /** 已收到的账号数 */
    get size() {
      return byEnv.size;
    },
    /** 收尾：同一账号取最后一次，按环境名排序 */
    list() {
      return [...byEnv.values()].sort((a, b) => a.env.localeCompare(b.env));
    },
  };
}

/** 汇总成界面上的三个数 */
export function summarizeAccountResults(list = []) {
  const rows = Array.isArray(list) ? list : [];
  return {
    total: rows.length,
    ok: rows.filter((r) => r.level === 'ok').length,
    warn: rows.filter((r) => r.level === 'warn').length,
    error: rows.filter((r) => r.level === 'error').length,
  };
}
