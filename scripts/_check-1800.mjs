#!/usr/bin/env node
/**
 * 18:00（或任意一轮）跑完后的**离线**验收：只看日志 + 账本 + runs 记录，不开浏览器。
 *
 * 为什么需要这个：
 *   `_check-run.mjs` 做三方对照但要读会话目录，`_verify-ledger.mjs` 要逐个开环境
 *   核对内容页（10 个号 5~10 分钟）。18:00 刚跑完时最想知道的只有一件事：
 *   **这一轮到底有几条是真发出去的，账本里那些 confirmed:true 有没有假的。**
 *   这个问题只看日志和账本就能回答，秒级出结果。
 *
 * 判定口径（2026-11-21 定）：
 *   - 一条作品算「真确认」必须同时满足：
 *       ① 日志里出现过 `✅ 审查完成，本条作品已公开`
 *       ② 账本该号当天有 confirmed:true
 *   - 只有 ② 没有 ① → **假成功**（本轮修复要堵的就是这个）
 *   - 日志里 `⏳ 内容页有同 key…但完整标题对不上本条` 出现 N 次 → 第 3 道校验在起作用
 *   - 日志里 `⚠️ 等待审查超时` 特别多 → 判据太严，虽然不是假成功也要人工看一眼
 *
 * 用法：
 *   node scripts\_check-1800.mjs                        # 今天 18:00 那轮
 *   node scripts\_check-1800.mjs --hhmm 0700
 *   node scripts\_check-1800.mjs --date 2026-11-21 --hhmm 1800
 */
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

process.env.XNOWPOST_DATA_DIR ??= join(process.env.APPDATA || '', 'xnowpost');
const DATA = process.env.XNOWPOST_DATA_DIR;

const argv = process.argv.slice(2);
const argOf = (name, dflt) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
};
const today = new Date().toLocaleDateString('sv-SE');
const date = argOf('date', today);
const hhmm = argOf('hhmm', '1800');

const logFile = join(DATA, 'logs', `scheduler-${date}.log`);
const ledgerFile = join(DATA, 'data', 'publish-ledger.jsonl');
const runsDir = join(DATA, 'data', 'runs');

const line = (s = '') => console.log(s);
const head = (s) => { line(); line('─'.repeat(72)); line(s); line('─'.repeat(72)); };

// ─────────────────────────────────────────────────────────────────────────────
// 1. 日志：切出目标轮次
// ─────────────────────────────────────────────────────────────────────────────
head(`① 日志 ${date} ${hhmm.slice(0, 2)}:${hhmm.slice(2)} 那一轮`);

let runLines = [];
if (!existsSync(logFile)) {
  line(`  ❌ 日志不存在：${logFile}`);
} else {
  const all = readFileSync(logFile, 'utf8').split('\n');
  /**
   * ⚠️ 轮次边界不能按「🚀 任务开始」切 —— **批量任务每个号都有自己的**
   * `🚀 批量 · 账号 NN（N/11） 任务开始`，按它切会把一整轮切成 11 段，
   * 于是「✅ 审查完成」只统计到第一个号，账本里其它 6 个 confirmed 全被误判成假成功
   * （2026-11-21 12:10 那轮第一次跑就踩到了：日志确认 1 / 账本 confirmed 7）。
   *
   * 正确边界：整轮起点 = 含 `（1/` 的那条（第一个号），终点 = 下一条 `（1/` 或文件末尾。
   * 单号任务（非 batch）没有 `（1/11）` → 退回任意 `🚀 … 任务开始`。
   */
  const batchStarts = [];
  const anyStarts = [];
  all.forEach((l, i) => {
    if (!/🚀/.test(l) || !/任务开始/.test(l)) return;
    anyStarts.push({ i, l });
    if (/（1\/\d+）/.test(l)) batchStarts.push({ i, l });
  });
  const starts = batchStarts.length ? batchStarts : anyStarts;
  const target = `[${date} ${hhmm.slice(0, 2)}:${hhmm.slice(2)}`;
  let pick = starts.find((s) => s.l.includes(target));
  if (!pick && starts.length) {
    // 没有精确到分钟的，取时间戳 <= hhmm 的最后一轮
    const hm = Number(hhmm);
    const before = starts.filter((s) => {
      const m = s.l.match(/\[(\d{4}-\d{2}-\d{2}) (\d{2}):(\d{2})/);
      return m && `${m[2]}${m[3]}` <= String(hm).padStart(4, '0');
    });
    pick = before[before.length - 1];
  }
  if (!pick) {
    line(`  ⚠️ 日志里没有找到 ${hhmm} 附近的「任务开始」行（共 ${starts.length} 轮）`);
    if (starts.length) {
      line('  已有轮次：');
      starts.forEach((s) => line('    ' + s.l.slice(0, 110)));
    }
  } else {
    const nextIdx = starts.find((s) => s.i > pick.i)?.i ?? all.length;
    runLines = all.slice(pick.i, nextIdx);
    line(`  ✅ 找到轮次：${pick.l.slice(0, 130)}`);
    line(`     行数 ${runLines.length}`);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. 关键行统计
// ─────────────────────────────────────────────────────────────────────────────
const count = (re) => runLines.filter((l) => re.test(l)).length;
const grab = (re, n = 6) => runLines.filter((l) => re.test(l)).slice(0, n);

const stats = {
  located: count(/🎯 已在内容页定位到本条作品/),
  published: count(/✅ 审查完成，本条作品已公开/),
  titleMismatch: count(/但完整标题对不上本条/),
  // 只认明确的超时/未确认收尾行：不能匹配「发布预算…未确认请人工核对」这种每号都打的提示行
  timeout: count(/⚠️ 等待审查超时|⚠️ 内容页等待超时|按「未确认」收尾|未确认到公开/),
  retry: count(/🔄 第 \d+\/\d+ 次重试/),
  rejected: count(/发布被拒|❌.*被拒/),
  failed: count(/❌.*失败/),
  batchDone: count(/✅ 批量 · 账号/),
};

head('② 关键行统计');
const rows = [
  ['🎯 定位到本条作品', stats.located, '正常路径（>0 说明 newestOnly + matchesOwnTitle 认到了）'],
  ['✅ 审查完成已公开', stats.published, '★ 真正成功的条数，应等于账本 confirmed'],
  ['⏳ 标题对不上本条', stats.titleMismatch, '第 3 道校验在起作用（撞了前 6 字但不是本条）'],
  ['⚠️ 超时/未确认', stats.timeout, '宁可超时也不假成功；太多说明判据过严'],
  ['🔄 重试', stats.retry, '>0 说明有可重试错误'],
  ['❌ 发布被拒', stats.rejected, '拒绝不重试（防一条变四条）'],
  ['❌ 失败', stats.failed, ''],
  ['✅ 批量逐号完成', stats.batchDone, ''],
];
line('  ' + '项目'.padEnd(22) + '次数'.padEnd(8) + '说明');
for (const [k, v, note] of rows) {
  const flag = v === 0 ? ' ' : '•';
  line(`  ${flag} ${k.padEnd(20)} ${String(v).padEnd(8)} ${note}`);
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. 账本
// ─────────────────────────────────────────────────────────────────────────────
head(`③ 账本 ${date} 的确认情况`);

let ledgerRows = [];
if (!existsSync(ledgerFile)) {
  line(`  ❌ 账本不存在：${ledgerFile}`);
} else {
  const recs = readFileSync(ledgerFile, 'utf8').split('\n').filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  ledgerRows = recs.filter((r) => (r.date === date) || String(r.at || '').startsWith(date));
  const confirmed = ledgerRows.filter((r) => r.confirmed === true);
  const byEnv = {};
  for (const r of ledgerRows) {
    const e = r.account || r.env || '?';
    byEnv[e] = byEnv[e] || { total: 0, confirmed: 0, titles: [] };
    byEnv[e].total++;
    if (r.confirmed === true) { byEnv[e].confirmed++; byEnv[e].titles.push((r.title || '').slice(0, 24)); }
  }
  line(`  当天账本行 ${ledgerRows.length}，其中 confirmed:true ${confirmed.length}`);
  line('  号 | 行数 | confirmed | 标题');
  for (const e of Object.keys(byEnv).sort()) {
    const b = byEnv[e];
    line(`  ${e} | ${String(b.total).padEnd(4)} | ${String(b.confirmed).padEnd(9)} | ${[...new Set(b.titles)].join(' / ').slice(0, 70)}`);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. runs 记录
// ─────────────────────────────────────────────────────────────────────────────
head(`④ runs 记录 ${date}-${hhmm}-*`);
if (!existsSync(runsDir)) {
  line(`  ❌ runs 目录不存在`);
} else {
  const files = readdirSync(runsDir).filter((f) => f.startsWith(`${date}-${hhmm}-`));
  if (!files.length) {
    line(`  ⚠️ 没有 ${date}-${hhmm}-*.json（这一轮没写记录 / 还没跑完）`);
    const latest = readdirSync(runsDir).filter((f) => f.startsWith(date)).sort();
    if (latest.length) line(`  今天已有：${latest.join(', ')}`);
  } else {
    for (const f of files) {
      const j = JSON.parse(readFileSync(join(runsDir, f), 'utf8'));
      line(`  ${f}: result=${j.result} / reason=${j.reason || '-'} / 耗时 ${j.durationMs ? Math.round(j.durationMs / 1000) + 's' : '-'}`);
      if (Array.isArray(j.accounts)) {
        for (const a of j.accounts) line(`      ${a.level === 'ok' ? '✅' : a.level === 'warn' ? '⚠️' : '❌'} ${a.env} ${String(a.text || '').slice(0, 90)}`);
      }
      if (Array.isArray(j.planned)) line(`      计划覆盖 ${j.planned.length} 个号：${j.planned.join(', ')}`);
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 5. 判定
// ─────────────────────────────────────────────────────────────────────────────
head('⑤ 判定');
const confirmedCount = ledgerRows.filter((r) => r.confirmed === true).length;
const problems = [];

if (confirmedCount > 0 && stats.published === 0) {
  problems.push(`🚨 **假成功**：账本 confirmed:true 有 ${confirmedCount} 条，但日志里一条「✅ 审查完成，本条作品已公开」都没有`);
}
if (confirmedCount > stats.published && stats.published > 0) {
  problems.push(`⚠️ 账本 confirmed(${confirmedCount}) 多于日志确认(${stats.published})，差额 ${confirmedCount - stats.published} 条要人工核对`);
}
if (stats.timeout >= 5) {
  problems.push(`⚠️ 超时/未确认 ${stats.timeout} 次，判据可能过严（不是假成功，但产出会少）`);
}
if (stats.retry > 0 && stats.rejected > 0) {
  problems.push(`⚠️ 既有重试又有被拒：确认「拒绝不重试」生效（防一条变四条）`);
}
if (!runLines.length) {
  problems.push('⚠️ 没定位到本轮日志，先确认这一轮是否真的跑了');
}

if (!problems.length) {
  line('  ✅ 未发现异常：');
  line(`     日志确认 ${stats.published} 条 / 账本 confirmed ${confirmedCount} 条`);
  if (stats.published === 0 && confirmedCount === 0) {
    line('     两边都是 0 —— 这轮可能确实一条都没发出去（看 ①②③ 里的失败原因）');
  }
} else {
  for (const p of problems) line('  ' + p);
}

line();
line(`下一步（要平台侧证据才跑）：`);
line(`  node scripts\\_verify-ledger.mjs --date ${date}`);
line(`  node scripts\\_check-run.mjs --date ${date} --hhmm ${hhmm}`);
line();
