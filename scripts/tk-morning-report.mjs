#!/usr/bin/env node
/**
 * 早上一句「昨晚怎么样」，一条命令就够 —— 只读汇总，不开浏览器、不写业务数据。
 *
 * 2026-12-21 为什么要它：老板要的是「8:30 汇报账号情况与软件情况」，而这两件事的
 * 证据躺在三个不相干的地方 ——
 *   · `<数据目录>\data\warmup\<日期>-<时分>.json`：每个号看了几条、真播几秒、问题是什么
 *   · `<数据目录>\data\runs\*.json`：界面「已完成任务」里显示的那几行
 *   · `<数据目录>\data\public-audit\<stamp>.json`：发布出去的作品对外还看不看得见
 * 以前的做法是人肉 tail 日志 + 猜。本脚本把它们合成一段人话，并把「需要你动手」的事
 * 单独拎出来 —— 尤其**掉登录**：这条不修，那个号接下来每一轮都是 0 条，白耗时间。
 *
 * 用法（guest 里跑，必须带 --data）：
 *   node tk-morning-report.mjs --data C:\XNOWPost-data
 *   node tk-morning-report.mjs --data C:\XNOWPost-data --out C:\XNOWPost-data\data\morning.json
 *
 * 退出码：0 = 生成成功（有没有问题都算成功，本脚本不做判定）；
 *        1 = 跑不动（数据目录不存在 / 没有任何证据文件）。
 */
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const argOf = (name, dflt = '') => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : dflt;
};

const DATA_DIR = path.resolve(argOf('--data', ''));
const OUT = argOf('--out', '');
const SINCE_HOURS = Number(argOf('--since-hours', '24')) || 24;

function fail(msg) {
  console.log(`❌ ${msg}`);
  process.exit(1);
}

if (!DATA_DIR || !fs.existsSync(DATA_DIR)) {
  fail(`--data 指向的数据目录不存在：${DATA_DIR || '(没给)'}\n   界面「设置」里能看到数据目录，一般是 C:\\XNOWPost-data`);
}

const WARMUP_DIR = path.join(DATA_DIR, 'data', 'warmup');
const RUNS_DIR = path.join(DATA_DIR, 'data', 'runs');
const AUDIT_DIR = path.join(DATA_DIR, 'data', 'public-audit');

/** 读目录里的 json，坏的单个跳过（夜里被 kill 时可能留半个文件），按 mtime 倒序 */
function listJson(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.json')) continue;
    const full = path.join(dir, name);
    try {
      const st = fs.statSync(full);
      out.push({ name, full, mtimeMs: st.mtimeMs });
    } catch { /* 读不到就跳过 */ }
  }
  return out.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * 只认 TikTok 那份证据：`2026-12-21-0203.json`。
 * Instagram / YouTube 是 `2026-12-21-instagram.json`、`2026-12-21-youtube.json`（没有时分），
 * 拿错平台会把别的号的成绩算到这一轮上。
 */
const TK_EVIDENCE_RE = /^\d{4}-\d{2}-\d{2}-\d{4}\.json$/;

const warmups = listJson(WARMUP_DIR)
  .filter((f) => TK_EVIDENCE_RE.test(f.name))
  .map((f) => ({ ...f, data: readJson(f.full) }))
  .filter((f) => f.data && Array.isArray(f.data.sessions));

if (!warmups.length) {
  fail(`没找到养号证据（看的是 ${WARMUP_DIR}）。是不是这一晚压根没跑养号？\n   查定时任务：软件「定时任务」页，或 <数据目录>\\data\\runs\\ 里最后一条记录`);
}

const latest = warmups[0].data;

/**
 * 失败归因表。判据来自 `judgeWarmupRun` 写的 problems 原文，一条一条对。
 * 顺序有意义：掉登录排最前 —— 它是最容易被误读成「页面坏了」的那一类。
 */
const CAUSES = [
  { re: /掉登录/, kind: '掉登录', todo: '重新登录这个环境（打开该环境登一次即可）' },
  { re: /没有一条视频真的在播放|播放被拦|白屏/, kind: '平台不给播', todo: '等平台放行，或先手动开一次看有没有验证码' },
  { re: /总观看只有|基本等于没看/, kind: '几乎没播', todo: '这个号打开就能播但播不动，先手动开一次看是否有验证码/限流提示' },
  { re: /翻页|卡住|推不动/, kind: '翻页故障', todo: '多半是 TikTok 页面结构变了，要修选择器' },
  { re: /读不到动作按钮/, kind: '页面改版', todo: '动作按钮选择器失效，要修' },
  { re: /只养了|样本太少|提前退场/, kind: '提前退场', todo: '看同一号的日志，判断是被拦还是脚本自己退了' },
  { re: /一条视频都没看|页面可能没打开/, kind: '页面没开', todo: '看日志里 FoxProfile 有没有起来' },
];

/** ISO(UTC) → 本地时间字符串。证据里的 `at` 是 UTC，直接切片会差 8 小时（12-16 22:41 其实是 12-17 06:41）。 */
function localText(iso) {
  const t = Date.parse(String(iso || ''));
  if (!Number.isFinite(t)) return '';
  return new Date(t).toLocaleString('sv-SE').slice(0, 16);
}

function classify(session) {
  const text = [session.error, ...(session.problems || [])].filter(Boolean).join('；');
  for (const c of CAUSES) if (c.re.test(text)) return c;
  return { kind: '其他', todo: text ? '看日志' : '' };
}

const sessions = latest.sessions || [];
const planned = Array.isArray(latest.accounts) ? latest.accounts : [];
const okList = sessions.filter((s) => s && s.ok);
const badList = sessions.filter((s) => s && !s.ok);
const notRun = planned.filter((env) => !sessions.some((s) => s && s.env === env));

const lines = [];
const push = (s = '') => lines.push(s);

const at = latest.at || (warmups[0].mtimeMs ? new Date(warmups[0].mtimeMs).toISOString() : '');
push(`══ 养号：${latest.finished ? '已跑完' : '**没跑完**（进程可能被中断）'} ══`);
push(`证据：${warmups[0].name}${at ? `   开始：${localText(at)}` : ''}`);
push(`计划 ${planned.length} 个号 → 实际跑了 ${sessions.length} 个 → 成功 ${okList.length} 个`);
if (notRun.length) push(`⚠️ 没跑到：${notRun.join(' ')}（到截止时间 / 被中断）`);
push('');

if (okList.length) {
  const videos = okList.reduce((s, x) => s + (x.videos || 0), 0);
  const sec = okList.reduce((s, x) => s + (x.watchedSec || 0), 0);
  const acts = okList.reduce((s, x) => s + Object.values(x.counts || {}).reduce((a, b) => a + b, 0), 0);
  push(`✅ 成功的 ${okList.length} 个：共看 ${videos} 条 / ${sec} 秒 / 动作 ${acts} 次`);
  // 只列前 12 个：早上第一屏要能一眼扫完，44 个号全铺开反而看不出哪个短
  const shown = okList.slice(0, 12);
  const more = okList.length - shown.length;
  push(`   ${shown.map((s) => `${s.env}(${s.videos || 0}条)`).join('  ')}${more > 0 ? `  …另 ${more} 个` : ''}`);
  push('');
}

if (badList.length) {
  push(`❌ 没养成的 ${badList.length} 个：`);
  for (const s of badList) {
    const c = classify(s);
    const why = [s.error, ...(s.problems || [])].filter(Boolean).join('；') || '没给原因';
    push(`   ${s.env}  [${c.kind}] ${why}`);
  }
  push('');
  push('需要你动手的：');
  let n = 0;
  for (const s of badList) {
    const c = classify(s);
    if (!c.todo) continue;
    n += 1;
    push(`   ${n}) ${s.env} —— ${c.todo}`);
  }
  if (!n) push('   （没有需要人工介入的，都是平台侧抖动）');
  push('');
}

// 归因计数：软件本身的问题（翻页/选择器）和账号问题分开看
const buckets = {};
for (const s of badList) {
  const c = classify(s);
  buckets[c.kind] = (buckets[c.kind] || 0) + 1;
}
if (Object.keys(buckets).length) {
  push(`异常分类：${Object.entries(buckets).map(([k, v]) => `${k} ${v}`).join(' · ')}`);
  push('');
}

// ── 轮次记录（界面「已完成任务」看到的那几行）──────────────────────────────
const sinceMs = Date.now() - SINCE_HOURS * 3600 * 1000;
const runs = listJson(RUNS_DIR)
  .map((f) => ({ ...f, data: readJson(f.full) }))
  .filter((f) => f.data && (Number(f.data.finishedAtMs) || 0) >= sinceMs)
  .slice(0, 12);
if (runs.length) {
  push(`══ 近 ${SINCE_HOURS} 小时的轮次（${runs.length} 条，界面里看到的就是这些）══`);
  for (const r of runs) {
    const d = r.data;
    const when = localText(d.finishedAt);
    push(`   ${when}  ${d.label || '(无标题)'}  → ${d.result}${d.reason ? `（${d.reason}）` : ''}`);
  }
  push('');
} else {
  push(`（近 ${SINCE_HOURS} 小时没有轮次记录：${RUNS_DIR} 里最新的都更早。要么这一晚没跑定时任务，要么跑的时候没落记录）`);
  push('');
}

// ── 作品可见性（Round 44 的 tk-public-audit 结果）──────────────────────────
const audits = listJson(AUDIT_DIR).map((f) => ({ ...f, data: readJson(f.full) })).filter((f) => f.data);
if (audits.length) {
  const a = audits[0].data;
  /**
   * 字段名是实测来的，别猜：tk-public-audit 写的是
   *   `checked[]`（逐条：env / vid / url / hasVideoEl / goneHit / visible / desc）
   *   `summary{}`（total / visible / gone / failed / seconds）
   * 而 `own[].ok` 是「这个号的作品列表抓到了没有」，**不是**作品可见 —— 拿它当可见性会全绿。
   */
  const rows = Array.isArray(a.checked) ? a.checked : [];
  const sum = a.summary || {};
  const total = Number(sum.total) > 0 ? Number(sum.total) : rows.length;
  const visible = Number.isFinite(Number(sum.visible)) ? Number(sum.visible) : rows.filter((r) => r && r.visible).length;
  const gone = Number.isFinite(Number(sum.gone)) ? Number(sum.gone) : total - visible;
  push('══ 作品对外可见性（最后一次复核）══');
  push(`   ${audits[0].name}（用 ${a.watcher || '?'} 的登录态看的，${localText(a.at)}）：共 ${total} 条，可见 ${visible} 条，不可见 ${gone} 条`);
  for (const r of rows) {
    if (r && r.visible === false) {
      const title = String(r.desc || '').replace(/\s+/g, ' ').slice(0, 42);
      push(`   ❌ ${r.env} ${r.vid || ''}${title ? ` —— 标题「${title}」` : ''}`);
    }
  }
  if (gone > 0) push('   打不开 = 被撤/审核中，原因平台不给。文案里「涨曝光/涨播放/涨粉」这类承诺是撤片高发区，先去掉再发。');
  push('');
} else {
  push(`（还没有作品可见性复核结果：${AUDIT_DIR} 是空的。跑 tk-public-audit.mjs 才会有）`);
  push('');
}

const report = lines.join('\n');
console.log(report);

if (OUT) {
  try {
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, JSON.stringify({
      at: new Date().toISOString(),
      dataDir: DATA_DIR,
      warmup: {
        file: warmups[0].name,
        finished: !!latest.finished,
        planned,
        sessions: sessions.map((s) => ({
          env: s.env, ok: !!s.ok, videos: s.videos || 0, playedCount: s.playedCount || 0,
          watchedSec: s.watchedSec || 0, counts: s.counts || {}, problems: s.problems || [],
          loginBlocked: !!s.loginBlocked, error: s.error || '',
        })),
      },
      runs: runs.map((r) => r.data),
      audit: audits.length ? {
        file: audits[0].name,
        watcher: audits[0].data.watcher || '',
        at: audits[0].data.at || '',
        summary: audits[0].data.summary || {},
        checked: audits[0].data.checked || [],
      } : null,
      report,
    }, null, 2), 'utf8');
    console.log(`\n（JSON 已写：${OUT}）`);
  } catch (e) {
    console.log(`⚠️ JSON 没写成（不影响上面的报告）：${e.message}`);
  }
}
