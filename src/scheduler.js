import 'dotenv/config';
import cron from 'node-cron';
import { spawn, spawnSync } from 'child_process';
import path from 'path';
import fs from 'fs-extra';
import { dataPath, resolveCodeRoot } from './paths.js';
import { writeJsonAtomicSync } from './fs-atomic.js';
import { todayStr } from './organizer.js';
import { checkRun, firedKeysFromRuns } from './run-dedupe.js';
import { checkLogins, resolveEnvs, allConfigEnvs, describeLogin, dropMissingAccounts } from './login-state.js';
// 平台 → 养号脚本 的唯一映射（表里没有 = 未接，明确跳过而不是回落 TikTok）
import { WARM_SCRIPTS, warmScriptFor } from './warmup-scripts.js';
import { buildRunRecord, resultFromRunWithRetry, pickSession, writeRunRecord, RUNS_REL } from './scheduled-run.js';
import { parseAccountResults, createAccountCollector } from './run-accounts.js';
// 补跑今天错过的任务（默认关；应用启动时按 XNOWPOST_CATCH_UP=1 才补）
import { pickCatchUpJobs, describeCatchUp } from './catch-up.js';
// 任务串行排队（不丢轮）+ 超时连进程树一起结束 + 跨进程互斥
import { createSerialQueue } from './serial-queue.js';
import { killTree } from './process-tree.js';
import * as runLock from './run-lock.js';
import { orderBatchAccounts, summarizeBatch, batchResult, perAccountBudgetMs, totalBudgetMs } from './batch-plan.js';

/**
 * 这个环境属于哪个平台（按配置里的 accounts 查）。
 * 平台隔离的基础函数：养号/发布/批量都要知道"这批号是哪个平台的"，
 * 否则会拿 TikTok 的脚本去跑 Ins 的号（2026-11-13 加 Ins 时补的）。
 */
function platformOfEnv(env, cfg, fallback = 'tiktok') {
  const e = String(env || '').trim().toUpperCase();
  if (!e) return fallback;
  const list = (cfg && Array.isArray(cfg.accounts)) ? cfg.accounts : [];
  const hit = list.find((a) => String(a.bitEnvId || a.browserEnv || a.name || '').toUpperCase() === e);
  return hit ? String(hit.platform || fallback).toLowerCase() : fallback;
}

// 代码目录（打包版 = app.asar.unpacked）与数据目录（%APPDATA%/xnowpost）是两回事：
// 子进程 cwd 用代码目录才能定位 src/*.js；日志与 TG 配置必须用数据目录，
// 否则安装版会读到安装目录里的旧配置（告警看似发送实则失败）。
const CODE_ROOT = resolveCodeRoot();
const LOG_DIR = dataPath('logs');
const USER_CONFIG_FILE = dataPath('config', 'user.json');
const SCHEDULE_FILE = dataPath('config', 'schedule.json');
const MAX_RETRIES = 2;
const RETRY_DELAY = 60_000;
const MIN = 60_000;

function envMs(name, fallback) {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

// 子进程超时预算（可用 XNOWPOST_TIMEOUT_* 环境变量覆盖）。
// P2-5：发布实际耗时预算 ≈33 分钟，原来统一 15 分钟（900s）会在发布中途杀掉子进程，
// 比特窗口残留、`.published` 未写 → 下一轮重复上传；超时一律按"未确认"处理（见 runOnce）。
const TIMEOUTS = {
  collect: envMs('XNOWPOST_TIMEOUT_COLLECT_MS', 15 * MIN),
  engine: envMs('XNOWPOST_TIMEOUT_ENGINE_MS', 30 * MIN),
  // 发布：这个 45 分钟是**本轮发布的总时间**（不再是"每条 30 分钟 × 不限条数"的对不上）。
  // 真实宿主超时 = 它 + PUBLISH_SLACK_MS，总预算通过 XNOWPOST_PUBLISH_TOTAL_MS 交给子进程，
  // 由子进程逐条分配（src/publisher/budget.js）。
  publish: envMs('XNOWPOST_TIMEOUT_PUBLISH_MS', 45 * MIN),
  // 养号：每号默认 10 分钟 + 账号间隔，2~3 个号一轮约 25~40 分钟
  warmup: envMs('XNOWPOST_TIMEOUT_WARMUP_MS', 45 * MIN),
};
// 宿主比子进程多留的收尾时间（关浏览器、写标记/账本、写轮次记录）
const PUBLISH_SLACK_MS = 5 * MIN;
// 批量任务里每个号的发布留量：生成完顺路发布，单号最长等 25 分钟（含内容审查）。
// 2026-12-01 改：原来 15 分钟不够 —— 生成+上传+检查就吃掉 10 分钟，留给 TikTok 审查
// 只剩 3~5 分钟，21:19 TK06、20:49 TK01 都是预算到点被 break，日志却写"审查 10 分钟超时"，
// 把"预算不够"误报成"审查太慢"。给到 25 分钟后，审查慢的号也能等到公开；
// 审查快的号（多数 3.5 分钟就公开）根本用不到这么多，总时长不会翻倍。
const BATCH_PUBLISH_ALLOW_MS = 25 * MIN;

// 找到真正的 node.exe（不用 process.execPath 因为 electron.exe 是 GUI 程序，windowsHide 对它无效）
function findNodeExe() {
  // 1. 优先用同目录下的 node.exe（electron 自带的）
  const selfNode = path.join(path.dirname(process.execPath), 'node.exe');
  if (fs.existsSync(selfNode)) return selfNode;
  // 2. PATH 查找（spawnSync + 数组参数，不经过 shell）
  try {
    const r = spawnSync('where', ['node'], { encoding: 'utf-8', windowsHide: true, shell: false, timeout: 10_000 });
    const line = (r.stdout || '').trim().split('\n')[0];
    if (line) return line.trim();
  } catch (_) {}
  // 3. fallback
  return 'node';
}

const NODE_EXE = findNodeExe();

// 默认配置（首次启动时写入）
const DEFAULT_JOBS = [
  { id: 1, time: '07:00', mode: 'auto',  label: '视频+图文', enabled: false, account: '' },
  { id: 2, time: '19:00', mode: 'video', label: '仅视频',    enabled: false, account: '' },
];

// 所有活跃的 cron 任务引用，用于热重载
let cronTasks = [];

/**
 * 「一个闹钟一天只跑一次」的守卫状态（2026-11-18 重复发布事故后加的，见 src/run-dedupe.js）。
 *
 * 键是 `<本地日期>-<jobId>`。入队前就登记 —— RUN_QUEUE 只能挡并发，挡不住「上一轮刚跑完，
 * 排队的第二份立刻开始」，而发布类任务重跑就是重复上传。
 * 启动时会从今天的 `data/runs/<日期>-<HHMM>-<jobId>.json` 还原，重启也绕不过去。
 */
const FIRED_TODAY = new Set();
// 显式解除守卫（调试用）：XNOWPOST_ALLOW_RERUN=1
const ALLOW_RERUN = process.env.XNOWPOST_ALLOW_RERUN === '1';
// 每条闹钟被触发过几次 —— 出现 ≥2 就是「重复触发」，日志里一眼能看见
const FIRE_COUNTS = new Map();
// 每条闹钟上一次的 time（热重载时对比，用来判断"用户把时间改掉了"）
const LAST_JOB_TIME = new Map();

function seedFiredToday() {
  try {
    const dir = dataPath(RUNS_REL);
    if (!fs.existsSync(dir)) return;
    const day = todayStr();
    const keys = firedKeysFromRuns(fs.readdirSync(dir), day);
    for (const k of keys) FIRED_TODAY.add(k);
    if (keys.size) log(`🔒 今天已跑过的闹钟 ${keys.size} 个，已登记（同日重复触发会被跳过）`);
  } catch (e) {
    log(`⚠️ 读取今日轮次记录失败（不影响运行，只是重启后可能不再拦重复触发）: ${e.message || e}`);
  }
}

function getLogPath() {
  // 用本地日期（toISOString 是 UTC，北京时间 00:00–08:00 会写进前一天的日志）
  const d = todayStr();
  fs.ensureDirSync(LOG_DIR);
  return path.join(LOG_DIR, `scheduler-${d}.log`);
}

function localStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${todayStr()} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function log(msg) {
  const line = `[${localStamp()}] ${msg}`;
  console.log(line);
  try {
    fs.appendFileSync(getLogPath(), line + '\n');
  } catch (e) {
    console.error(`日志写入失败: ${e.message}`);
  }
}

async function sendAlert(message) {
  try {
    const axios = (await import('axios')).default;
    const config = fs.existsSync(USER_CONFIG_FILE) ? fs.readJsonSync(USER_CONFIG_FILE) : {};
    if (config.tgBotToken && config.tgChannelId) {
      await axios.post(`https://api.telegram.org/bot${config.tgBotToken}/sendMessage`, {
        chat_id: config.tgChannelId,
        text: `🚨 XNOW 定时任务告警\n\n${message}`,
        parse_mode: 'HTML',
      });
    }
  } catch (e) {
    log(`告警推送失败: ${e.message}`);
  }
}

/**
 * 这一轮的子进程输出（只留最近 400 行）。
 * 用途：从引擎的 `📅 …/am_0830 | 模式: video` 拿到本轮会话目录，写进轮次记录；
 * 不为了"看日志"把整轮输出留在内存里（一天 11 轮、每轮上千行）。
 */
let captureLines = null;
const CAPTURE_MAX = 400;
// 引擎的 `📅 …/am_0830 | 模式: video` 是本轮第 2~3 行 —— 被 400 行滚动缓冲挤掉之后，
// 轮次记录的 session 就是空串，回报退化成「没看到成片也没看到发布记录」。
// 所以开头这些行单独留住（它们才是"这轮到底做了什么"的证据）。
const CAPTURE_KEEP_HEAD = 40;

// 批量任务的计数（发布了几条 / 有几条没确认），每轮开始清零
let runCounters = null;

// 逐号结论**流式**收集：captureLines 只留 400 行，批量轮一个号就几百行，
// 前几个号的「✅ 批量 · 账号 01（1/11） 完成」会被滚动淘汰 → 事后解析永远是空数组
// （2026-11-03 实测：11-02 / 11-03 两轮批量在首页都显示「这轮没记逐号结论」）。
let runAccounts = null;

/** 子进程输出按行转发到调度器日志 */
function forward(text) {
  if (!text) return;
  for (const line of String(text).split('\n')) {
    const one = line.trim();
    if (!one) continue;
    log(one);
    // 批量任务要统计"这一轮到底发出去几条"：日志缓冲会被滚动淘汰，所以边转发边计数
    if (runCounters) {
      if (/\.published 已确认公开|发布成功并已确认/.test(one)) runCounters.published += 1;
      if (/未确认（|没能确认公开|确认公开失败/.test(one)) runCounters.unconfirmed += 1;
    }
    if (captureLines) {
      captureLines.push(one);
      // 只从「开头之外」滚动淘汰：CAPTURE_KEEP_HEAD 之前的位置不动
      if (captureLines.length > CAPTURE_MAX) captureLines.splice(CAPTURE_KEEP_HEAD, 1);
    }
    // 逐号结论边转发边收（不受 400 行缓冲影响）
    if (runAccounts) runAccounts.push(one);
  }
}

/** 执行一次子进程（参数走数组、shell:false → 无命令注入面）
 *
 * 2026-10-29 改造：原来是 `spawnSync` —— 跑的时候整个事件循环被占死，
 *   ① node-cron 到点也触发不了 → 上一轮跨过下一轮的分钟，那一轮**当天直接消失**；
 *   ② 超时只杀直接子进程，浏览器/ffmpeg 留在后台占 cookies；
 *   ③ stdout 退出时才回放，日志里一整轮的时间戳全是同一个（复盘看不出卡在哪）。
 * 现在改成异步 spawn + 逐行转发：cron 准时触发（进串行队列），超时用 taskkill /T /F，
 * 日志时间是真实的。
 */
function runOnce(args, { timeoutMs, env = null }) {
  return new Promise((resolve) => {
    let settled = false;
    let timedOut = false;
    let timer = null;
    let child = null;
    const finish = (r) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(r);
    };

    try {
      child = spawn(NODE_EXE, args, {
        cwd: CODE_ROOT,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,   // CLAUDE.md 硬规则：绝不允许 CMD 弹窗
        shell: false,        // 参数是数组，不拼 shell 字符串（原实现可被账号名注入）
        env: env ? { ...process.env, ...env } : process.env,
      });
    } catch (e) {
      return finish({ ok: false, timeout: false, code: null, message: `启动/执行失败: ${e.message}` });
    }

    // 增量转发：一轮跑到哪一步、几点几分，日志里都是真的。
    // ⚠️ 必须自己攒行：stdout 的 chunk 边界不等于行边界，直接 forward(chunk) 会把一行
    //    切成两半（`📅 …/am_0830` 被切开 → pickSession 抓不到 → 轮次记录 session 空）。
    let outBuf = '';
    let errBuf = '';
    const pump = (chunk, isErr) => {
      const text = (isErr ? (errBuf += chunk) : (outBuf += chunk));
      const lines = text.split('\n');
      const rest = lines.pop() || '';
      if (isErr) errBuf = rest; else outBuf = rest;
      for (const line of lines) forward(line + '\n');
    };
    const flushRest = () => {
      if (outBuf) { forward(outBuf + '\n'); outBuf = ''; }
      if (errBuf) { forward(errBuf + '\n'); errBuf = ''; }
    };
    if (child.stdout) child.stdout.on('data', (b) => pump(b.toString('utf-8'), false));
    if (child.stderr) child.stderr.on('data', (b) => pump(b.toString('utf-8'), true));

    timer = setTimeout(async () => {
      timedOut = true;
      const res = await killTree(child.pid, { onLog: log });
      if (res.ok) log(`⏱️ 超时 ${Math.round(timeoutMs / 1000)}s，已连同子进程树一起结束（PID ${child.pid}）`);
      /**
       * 2026-12-01 全流程审查 P0-6：杀掉进程树也可能失败
       * （安全软件拦 taskkill / 进程变成僵尸 / 句柄被占用）。
       *
       * 老代码只在 `child.on('close')` 里结算这一轮：进程不出 close 时这个 Promise
       * 永不 settle，`serial-queue` 的 tail 就永久挂住 —— 之后**所有**闹钟静默不跑，
       * 日志里只有一行超时，界面上灯还是亮的。整晚白丢比杀不掉一个进程严重得多。
       *
       * 现在：再等 20 秒还不 close 就强制按超时结算，并把 PID 记进
       * `data/stuck-pids.json`，下一轮开跑前可以照单清理。
       */
      if (!settled) {
        log(`⚠️ 结束 PID ${child.pid} 后 20 秒内没收到退出回执 —— 到点就按超时结算，不卡住后面的任务`);
        const forceTimer = setTimeout(() => {
          if (settled) return;
          try {
            const p = dataPath('data', 'stuck-pids.json');
            const prev = fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf-8')) : [];
            const list = Array.isArray(prev) ? prev : [];
            list.push({ pid: child.pid, at: new Date().toISOString(), label: String((args && args[0]) || '') });
            fs.writeFileSync(p, JSON.stringify(list.slice(-50), null, 2));
          } catch (_) { /* 记不下来也要把这一轮结算掉 */ }
          finish({
            ok: false,
            timeout: true,
            code: null,
            message: `超时 ${Math.round(timeoutMs / 1000)}s，进程拒绝退出（PID ${child.pid} 已记入 stuck-pids.json）`,
          });
        }, 20000);
        if (typeof forceTimer.unref === 'function') forceTimer.unref();
      }
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();

    child.on('error', (e) => { flushRest(); finish({ ok: false, timeout: false, code: null, message: `启动/执行失败: ${e.message}` }); });
    child.on('close', (code, signal) => {
      flushRest();   // 最后一行可能没有换行符
      if (timedOut) {
        return finish({ ok: false, timeout: true, code: null, message: `超时 ${Math.round(timeoutMs / 1000)}s（已连进程树一起结束）` });
      }
      if (signal) {
        return finish({ ok: false, timeout: false, code: null, message: `被信号结束 (${signal})` });
      }
      if (code !== 0) return finish({ ok: false, timeout: false, code, message: `退出码 ${code}` });
      finish({ ok: true, timeout: false, code: 0, message: '' });
    });
  });
}

async function runWithRetry(args, label, { kind = 'engine', retryOnFail = true, timeoutMs: timeoutOverride = 0, env = null } = {}) {
  // 养号这类「一批账号串行」的任务预算要按账号数算，所以允许调用方覆盖
  const timeoutMs = Number(timeoutOverride) > 0 ? Number(timeoutOverride) : (TIMEOUTS[kind] || TIMEOUTS.engine);
  const maxAttempts = retryOnFail ? MAX_RETRIES + 1 : 1;
  let lastMessage = '';
  let sawTimeout = false;

  for (let i = 0; i < maxAttempts; i++) {
    // 措辞与 electron/main.js 的状态识别对齐（START_RE 认"任务开始"、DONE_RE 认"完成/失败"）
    log(`🚀 ${label} 任务开始（超时预算 ${Math.round(timeoutMs / 1000)}s）`);
    const r = await runOnce(args, { timeoutMs, env });

    if (r.ok) {
      log(`✅ ${label} 完成`);
      return { ok: true };
    }

    // 退出码 2 = 采集器明确报"数据不足"（页面只有「--」占位）。
    // 这种不是偶发故障，重试只会再开 10 个浏览器窗口白跑 2.5 分钟 —— 直接按"未采到数据"结束。
    // 行内必须同时出现 ❌ 和 失败：界面「调度进度」用 /❌\s*.+?失败/ 判断任务已结束。
    if (r.code === 2) {
      log(`❌ ${label} 失败：数据不足（TikTok 分析页只返回「--」占位，本轮不重试）`);
      log('   ℹ️ 这不是采集器故障：这些账号还没有可统计的播放/粉丝数据，等有数据后会自己恢复。');
      return { ok: false, insufficient: true, reason: '数据不足（分析页只有「--」占位）' };
    }

    // 退出码 3 = 「点了发布按钮，但没能证明已公开」（2026-10-19 P0-2）。
    // 既不算成功（旧实现记 ✅，真实结果无人知晓），也不能重试（重试会重复上传同一作品）。
    // 界面的调度进度靠 `⚠️ … 未确认` 这行判定已结束（electron/main.js 的 END_RE）。
    if (r.code === 3) {
      log(`⚠️ ${label} 未确认：已点击发布按钮但无法确认公开（不重试、不重发，请到 TikTok 后台核对）`);
      return { ok: false, unconfirmed: true, reason: '已点击发布按钮但无法确认公开' };
    }

    // 退出码 4 = 养号「部分成功」：有的号没养成（播放被拦 / 翻页推不动 / 启动没就绪），
    // 但别的号确实看了、点了。
    // 既不能记整轮失败（用户会以为熬夜白跑，实际 8/10 真的养了），也不能重试
    // （重试 = 再点一遍赞）。所以单独一个结果：部分完成，谁没养成写在日志里。
    // ⚠️ 措辞别再写成「播放被拦或白屏」（2026-10-30 踩过）：那只是一半原因，
    // 真实的还有「翻页卡住」「启动没就绪」，笼统归因会让人白查半小时。
    if (r.code === 4) {
      log(`⚠️ ${label} 部分完成：有账号没养成（逐号明细见上：播放被拦 / 翻页卡住 / 启动没就绪），本轮不重试`);
      return { ok: true, partial: true, reason: '有账号没养成（播放被拦 / 翻页卡住 / 启动没就绪）' };
    }

    // 退出码 5 = 「没有可采的账号」：任务指向的平台一个号都没有，或 --accounts 给的号不存在。
    // 这是配置问题，重试（每次再开一堆环境探测）纯属白跑，直接报失败让人去改配置。
    if (r.code === 5) {
      log(`❌ ${label} 失败：没有可采的账号（${(r.message || '').trim().slice(0, 120) || '平台没配号 / 指定的号不存在'}），本轮不重试`);
      return { ok: false, reason: '没有可采的账号（配置里找不到这个平台/这些账号）' };
    }

    lastMessage = r.message;
    if (r.timeout) {
      sawTimeout = true;
      // 超时 = 未确认：子进程被杀，产物/发布状态未知。既不能算成功，也不能盲目重试
      // （重试会重复上传同一个视频 / 重复计费），因此按失败处理并告警。
      log(`⏱️ ${label} ${r.message}：按失败处理（未确认：产物状态未知，请人工确认，本轮不重试）`);
      break;
    }

    log(`❌ ${label} 第${i + 1}次失败: ${r.message}`);
    if (i < maxAttempts - 1) {
      log(`⏳ 等待 ${RETRY_DELAY / 1000}s 后重试...`);
      await new Promise(r => setTimeout(r, RETRY_DELAY));
    }
  }

  const head = sawTimeout ? '⏱️ 定时任务<b>未确认</b>（按失败处理）' : '⛔ 定时任务失败';
  // 只有真的重试过才写「已重试 N 次」：retryOnFail:false（养号就是）跑一次就失败时，
  // 旧文案会告诉用户「已重试 2 次」，等于凭空多出两次不存在的尝试，复盘时最误导人。
  const retried = maxAttempts > 1;
  const msg = `${head} <b>${label}</b>\n${sawTimeout ? '原因: 执行超时，子进程已被强制结束，需要人工确认产物/发布状态，本轮未重试' : (retried ? `已重试 ${MAX_RETRIES} 次均失败\n原因: ${lastMessage}` : `原因: ${lastMessage || '退出码非 0'}`)}\n时间: ${new Date().toLocaleString('zh-CN')}\n日志: ${getLogPath()}`;
  log(msg);
  await sendAlert(msg);
  return {
    ok: false,
    timeout: sawTimeout,
    reason: sawTimeout
      ? `执行超时，子进程已被强制结束（重试 ${MAX_RETRIES} 次也无效前就停了）`
      : retried ? `已重试 ${MAX_RETRIES} 次均失败：${lastMessage || '退出码非 0'}` : (lastMessage || '退出码非 0'),
  };
}

function parseCron(timeStr) {
  const [h, m] = String(timeStr).split(':').map(Number);
  if (!Number.isInteger(h) || !Number.isInteger(m)) return null;
  // 越界的时间（如 "99:99"）会让 node-cron 抛异常，这里先挡掉
  if (h < 0 || h > 23 || m < 0 || m > 59) return null;
  return `${m} ${h} * * *`;
}

/** 账号名安全化：只用于参数值，不做 shell 拼接；过滤掉会被当成选项的前导 '-' */
function safeAccountList(value) {
  const raw = Array.isArray(value) ? value : String(value || '').split(',');
  const list = raw.map(s => String(s).trim()).filter(Boolean);
  const bad = list.filter(s => s.startsWith('-'));
  if (bad.length) log(`⚠️ 忽略可疑账号名（不能以 - 开头）: ${bad.join(', ')}`);
  return list.filter(s => !s.startsWith('-'));
}

/** 这一轮**计划**覆盖哪些环境 —— 写进轮次记录，界面才能把「缺的号」灰着列出来 */
function plannedEnvs(job) {
  try {
    const cfg = loadUserConfig();
    const list = safeAccountList(job.collectAccounts || job.warmupAccounts || job.accounts || job.accountsList || job.account);
    const envs = list.length ? resolveEnvs(list.join(','), cfg) : allConfigEnvs(cfg);
    return (Array.isArray(envs) ? envs : []).filter(Boolean);
  } catch (_) {
    return [];   // 这只是一行展示字段，算不出来不能影响整轮
  }
}

/** 读用户配置（账号 → 环境的映射都在这里） */
function loadUserConfig() {  try {
    return fs.readJsonSync(USER_CONFIG_FILE);
  } catch (e) {
    log(`⚠️ 读不到 user.json（${e.message}），无法预检登录态`);
    return {};
  }
}

/**
 * 发布前登录态预检。
 *
 * 背景：2026-10-18 08:35 那轮定时，账号已经掉登录了，任务照样启动引擎、跑满
 * 5 分钟，到上传视频才发现页面是登录页，只留一个 FAILED 目录。
 *
 * 规则（宁可放过，不可误杀）：
 *   - state === 'out'      → 确定没登录，拦；
 *   - state === 'unknown'  → 库不存在/被占用/没 node:sqlite，只提示不拦；
 *   - state === 'in'       → 放行。
 */
async function precheckLogin(envs) {
  const list = (Array.isArray(envs) ? envs : [envs]).filter(Boolean);
  if (!list.length) return { out: [], unknown: [], all: [] };
  const map = await checkLogins(list);
  const all = list.map(e => map[e]);
  for (const one of all) log(`   🔐 ${describeLogin(one)}`);
  return {
    all,
    out: all.filter(r => r.state === 'out'),
    unknown: all.filter(r => r.state === 'unknown'),
  };
}

/**
 * `runWithRetry()` 的返回值 → runJob 的统一形状 `{ result, reason }`。
 * 三个调用点（采集 / 发布 / 引擎）共用这一份映射，别各写各的。
 */
function outcomeOf(r) {
  return { result: resultFromRunWithRetry(r), reason: r && !r.ok ? (r.reason || '') : '' };
}

async function runJob(job) {
  const cfg = loadUserConfig();

  if (job.mode === 'collect') {
    // 如果保存了勾选的账号，只采集这些账号
    // 已删除的账号剔掉（2026-11-15 真机：删了号，定时里还留着 → 白开环境）
    const { kept: accounts, dropped: droppedCollect } = dropMissingAccounts(safeAccountList(job.collectAccounts), cfg);
    if (droppedCollect.length) log(`⚠️ 这些账号已从配置删除，本轮采集跳过：${droppedCollect.join(', ')}`);
    const args = ['src/collector/index.js'];
    if (accounts.length) args.push('--accounts', accounts.join(','));

    /**
     * 平台隔离（2026-11-13）：
     * 没勾具体账号时按**闹钟记录的 platform** 采，别把两个平台混在一轮里 ——
     * 采集器虽然会按每个号自己的平台选 scraper，但混着采会让
     * 「采集完成 3/14」这类口径、以及未登录预检全都失去意义。
     */
    const collectPlats = new Set();
    if (accounts.length) {
      for (const e of resolveEnvs(accounts.join(','), cfg)) collectPlats.add(platformOfEnv(e, cfg));
    } else if (job.platform) {
      collectPlats.add(String(job.platform).toLowerCase());
    }
    if (collectPlats.size > 1) {
      log(`⏭️ 跳过「${job.label || job.time}」：采集闹钟勾了跨平台的账号（${[...collectPlats].join('、')}）。`);
      log('   请在「定时」页按平台分开勾选（一个采集闹钟只管一个平台）。');
      return { result: 'skipped', reason: `采集闹钟跨了多个平台：${[...collectPlats].join('、')}` };
    }
    const collectPlatform = [...collectPlats][0] || '';
    if (collectPlatform) {
      args.push('--platform', collectPlatform);
      log(`📊 采集平台：${collectPlatform}`);
    }

    // 采集不拦（采集器自己会跳过未登录的号），但先把「谁没登录」写进日志，
    // 否则只能等一轮跑完看「7 个账号采集失败」才知道
    const envs = accounts.length ? resolveEnvs(accounts.join(','), cfg) : allConfigEnvs(cfg);
    // 采集也要浏览器内核：2026-11-16 06:04 那轮 07 号就是「浏览器内核未运行（127.0.0.1:8000 连不上）」
    // 导致 followers/following/total_likes 三项没采到 —— 和养号/发布同一类环境抖动，先探测+拉起。
    await preflightFoxProfile(`采集 ${job.label || job.time}`);
    const pre = await precheckLogin(envs);
    if (pre.out.length) {
      log(`⚠️ 以下环境未登录，采集大概率会失败：${pre.out.map(r => r.env).join(', ')}`);
      log('   请到账号页点「启动」→ 手动登录（或用「批量登录」），再等下一轮。');
    }
    // 2026-12-02 审查 P1-11：超时按账号数算，别用固定 15 分钟。
    // 单个号典型 60~120 秒（关其他环境 → 开环境最多等 150 秒 → 抓页面 → 关窗），
    // 11 个号光开浏览器就吃掉 15 分钟预算 → 宿主强杀、整轮判失败，
    // 而且**超时一律不重试**（下面 runWithRetry 的 timeout 分支直接 break），
    // 用户看到的是「采集失败」，其实只是预算不够。
    // 口径对齐养号分支：每号 3 分钟 + 5 分钟余量，且不低于默认值。
    const collectBudgetMin = Math.ceil(envs.length * 3 + 5);
    const collectTimeoutMs = Math.max(TIMEOUTS.collect, collectBudgetMin * MIN);
    if (collectTimeoutMs > TIMEOUTS.collect) {
      log(`⏱️ ${envs.length} 个号采集：预算放宽到 ${collectBudgetMin} 分钟（默认 ${Math.round(TIMEOUTS.collect / MIN)} 分钟不够）`);
    }
    return outcomeOf(await runWithRetry(args, job.label, { kind: 'collect', timeoutMs: collectTimeoutMs }));
    // daily.js 已被 collector/index.js 内部调用，无需单独执行
  } else if (job.mode === 'publish') {
    /**
     * 平台隔离（2026-11-13）：
     * 发布闹钟必须知道"发到哪个平台"，否则 `src/publisher/index.js` 默认走 tiktok，
     * 把 Ins 的内容也塞给 TikTok 的发布器（或者反过来）。
     * 目标账号 = 这个闹钟点名的账号；没点名就用该平台配置里的第一个。
     */
    const pickAccount = safeAccountList(job.account)[0] || '';
    const targetEnvs = pickAccount ? resolveEnvs(pickAccount, cfg) : [];
    const targetEnv = targetEnvs[0] || '';
    const platform = job.platform
      ? String(job.platform).toLowerCase()
      : platformOfEnv(targetEnv || allConfigEnvs(cfg)[0], cfg);

    // 只预检**这个平台**的环境（别拿 TikTok 的登录态去拦 Ins 的发布）
    const platEnvs = (cfg.accounts || [])
      .filter((a) => String(a.platform || 'tiktok').toLowerCase() === platform)
      .map((a) => String(a.bitEnvId || a.browserEnv || '').toUpperCase())
      .filter(Boolean);
    const envs = targetEnv ? [targetEnv] : platEnvs;
    // 发布要真开浏览器点按钮：浏览器内核没起时先自动拉起（审计 P1-5）
    await preflightFoxProfile(`发布 ${job.label || job.time}`);
    const pre = await precheckLogin(envs);
    if (envs.length && pre.out.length === envs.length) {
      log(`⏭️ 跳过「${job.label || job.time}」：${platform} 的 ${envs.length} 个环境全都没登录。`);
      log('   发布一定是失败，本轮不启动发布器（省时间、不留 FAILED 目录）。');
      await sendAlert(`⏭️ 定时发布已跳过\n${platform} 所有环境都未登录：${envs.join(', ')}\n时间: ${new Date().toLocaleString('zh-CN')}\n请先到账号页登录。`);
      return { result: 'skipped', reason: `所有环境都没登录（${envs.join('、')}），没启动发布器` };
    }
    if (pre.out.length) {
      log(`⚠️ 这些环境未登录，本轮发布会跳过/失败：${pre.out.map(r => r.env).join(', ')}`);
    }

    const pubArgs = ['src/publisher/index.js', '--all', '--platform', platform];
    /**
     * 发布闹钟**必须点名账号**（2026-11-21 修正）。
     *
     * 原来这里写的是「没点名就用该平台配置里的第一个账号」，日志还写着
     * 「每个平台的号各发各的」—— 但发布器那边根本没有"各发各的"这个能力：
     * 不带 --env 时它只会退回配置里第一个环境，于是所有待发内容全塞进一个号。
     * 两句谎叠在一起，谁都没发现，只是因为最近没有 publish 模式的闹钟在跑。
     *
     * 内容属于哪个号，只有**生成那一刻**知道（batch 模式逐号 `--account NN`）。
     * publish 模式下 output 里只剩一堆会话，会话里也不记目标环境；
     * 凭"第一个环境"猜，猜错就是把 A 号的内容发到 B 号，且点了 Post 收不回来。
     * 所以没点名就明确不执行，让用户去定时页补账号，而不是静默发错号。
     */
    if (!targetEnv) {
      log('❌ 发布闹钟没有点名账号（account 为空）：不知道待发内容该发到哪个号，本轮不执行。');
      log('   内容属于哪个号只有生成时知道；凭"第一个环境"猜 = 可能把 A 号的内容发到 B 号。');
      log('   处理：到定时页给这个闹钟点明账号，或改用「批量生成+发布」模式（生成时就定好发给谁）。');
      return { result: 'failed', reason: '发布闹钟未点名账号，未执行（避免发错号）' };
    }
    pubArgs.push('--env', targetEnv);
    log(`📤 发布平台：${platform}（目标环境 ${targetEnv}）`);
    return outcomeOf(await runWithRetry(pubArgs, job.label, {
      kind: 'publish',
      // 不重试：发布是不可逆动作。
      // 2026-12-02 审查 P1-7：原来这里没写 retryOnFail，publishAll 在 failed>0 时退出码 1，
      // 于是 runWithRetry 会**把整批重扫重发 3 次** —— 同一批视频反复往 TikTok 草稿里传，
      // 更糟的是 tiktok.js 的兜底点击路径在 btn.click() 之后才写 .published，
      // 万一进程正好在那一瞬被宿主超时杀掉，下一轮就会把已经发出去的内容再发一遍。
      // 宁可这一轮报失败让老板自己看日志，也不能重复发布（点出去就收不回来）。
      retryOnFail: false,
      // 宿主超时 = 子进程总预算 + 收尾余量；总预算交给子进程逐条分配，
      // 这样"待发 2 条"时不会第一条吃掉 30 分钟、第二条被宿主掐死半路。
      timeoutMs: TIMEOUTS.publish + PUBLISH_SLACK_MS,
      env: { XNOWPOST_PUBLISH_TOTAL_MS: String(TIMEOUTS.publish) },
    }));
  } else if (job.mode === 'warmup') {
    // 养号：按勾选顺序一个号一个号养（同一时刻只开一个环境，共用 IP 不能并发）。
    // 每号时长在区间里随机抽（界面「8 分 ~ 15 分 随机/号」）。
    // 不重试（retryOnFail:false）：重跑等于再来一遍真实的点赞/关注，宁可少跑也不重复扣分。
    const fixed = Number(job.warmupMinutes);
    let lo = Number(job.warmupMinutesMin) > 0 ? Math.round(Number(job.warmupMinutesMin)) : 0;
    let hi = Number(job.warmupMinutesMax) > 0 ? Math.round(Number(job.warmupMinutesMax)) : 0;
    if (!lo && !hi && fixed > 0) { lo = hi = Math.round(fixed); }   // 兼容只有 warmupMinutes 的老配置
    if (!lo && !hi) { lo = 8; hi = 15; }
    if (!hi) hi = lo;
    if (!lo) lo = hi;
    if (hi < lo) [lo, hi] = [hi, lo];
    lo = Math.max(1, Math.min(60, lo));
    hi = Math.max(lo, Math.min(60, hi));

    const rawAccounts = safeAccountList(job.warmupAccounts || job.account);
    // 已经删掉的账号不要再开环境（2026-11-15 真机：定时里还留着被删的 INS03/04/06，
    // 下一轮会去开三个不存在环境、各失败一次白耗几分钟）
    const { kept: accounts, dropped } = dropMissingAccounts(rawAccounts, cfg);
    if (dropped.length) log(`⚠️ 这些账号已从配置删除，本轮跳过：${dropped.join(', ')} —— 建议到定时页把它们取消勾选`);
    if (!accounts.length) {
      log(`⏭️ 跳过「${job.label || job.time}」：这个养号闹钟还没勾选账号。`);
      log('   到「定时」页点「选择要养的账号」勾上要养的号（可多选，会按顺序一个一个养）。');
      return { result: 'skipped', reason: '养号闹钟没勾选账号（不知道该养谁）' };
    }
    const envs = resolveEnvs(accounts.join(','), cfg);

    /**
     * 平台隔离（2026-11-13 用户口径「每个不同的平台是要分开的，不要混在一起」）：
     *   一个养号闹钟只能养**同一个平台**的号。
     *   TikTok 和 Ins 的养号脚本、页面结构、动作判据完全不一样，
     *   混在一个闹钟里会把 Ins 的号丢给 tk-warmup 跑（那套是刷 TikTok 推荐页的）。
     */
    const plats = new Set(envs.map((e) => platformOfEnv(e, cfg)));
    if (plats.size > 1) {
      log(`⏭️ 跳过「${job.label || job.time}」：这个闹号的账号跨了多个平台（${[...plats].join('、')}）。`);
      log('   不同平台的养号脚本不能混在一个闹钟里 —— 请在「定时」页按平台分开建闹钟。');
      return { result: 'skipped', reason: `养号闹钟混了多个平台：${[...plats].join('、')}` };
    }
    const platform = [...plats][0] || 'tiktok';
    /**
     * 养号脚本按平台分派（2026-11-15 加 YouTube 时改正）。
     * 以前是 `platform === 'instagram' ? ins-warmup : tk-warmup` —— 任何第三个平台
     * （youtube / facebook / x）都会落到 **TikTok 养号**上，等于拿 YT01 去刷 TikTok 推荐页，
     * 跑完还不知道自己跑错了。映射表在 `src/warmup-scripts.js`（有单测）；
     * 表里没有的平台 = 养号未接，明确跳过，不猜。
     */
    const warmScript = warmScriptFor(platform);
    if (!warmScript) {
      log(`⏭️ 跳过「${job.label || job.time}」：${platform} 的养号脚本还没接（已接：${Object.keys(WARM_SCRIPTS).join(' / ')}）`);
      return { result: 'skipped', reason: `${platform} 养号未接` };
    }
    if (platform !== 'tiktok') log(`🎯 这个闹钟是 ${platform} 的养号（脚本 ${warmScript}）`);

    const pre = await precheckLogin(envs);
    if (envs.length && pre.out.length === envs.length) {
      log(`⏭️ 跳过「${job.label || job.time}」：${envs.length} 个环境全都没登录，养号没有意义。`);
      return { result: 'skipped', reason: `所有环境都没登录（${envs.join('、')}）` };
    }
    if (pre.out.length) log(`⚠️ 这些环境未登录，本轮养号会跳过/失败：${pre.out.map((r) => r.env).join(', ')}`);

    // 超时按「账号数 × 最长时长 + 号间歇脚 + 开浏览器开销」算，别用固定 45 分钟：
    // 10 个号每个最多 15 分钟就要 2.5 小时，固定预算会把后半程直接掐掉。
    // 2026-10-29 实测：`launchAndWait` 等页面通道最多 150 秒 + 收尾关窗，
    // +1.5 分钟偏紧（11 个号时任何两个慢号就把后面的号顶掉），改 +3 分钟。
    const perAccountMax = hi + 3;              // +3 分钟：开/关浏览器、等页面通道(≤150s)、首页加载
    const gapMaxMin = (accounts.length - 1) * 2;  // 号与号之间最多歇 120 秒
    const budgetMin = Math.ceil(accounts.length * perAccountMax + gapMaxMin + 5);
    const timeoutMs = Math.max(TIMEOUTS.warmup, budgetMin * MIN);

    log(`👥 养号排队 ${accounts.length} 个号：${accounts.join(' → ')}`);
    log(`🎲 每号随机 ${lo}~${hi} 分钟（各自独立抽），最长预算约 ${budgetMin} 分钟`);
    // 浏览器内核是外部服务：夜里挂掉时整轮会逐个环境失败（近 469 次养号里 20 次是这个原因）
    // 标签别再写成「养号 养号」：任务名本身常就叫"养号"，那就只带时间
    await preflightFoxProfile(job.label && job.label !== '养号' ? `养号·${job.label}` : `养号 ${job.time || ''}`.trim());
    const args = [
      warmScript,
      '--accounts', envs.length ? envs.join(',') : accounts.join(','),
      '--minutes-min', String(lo),
      '--minutes-max', String(hi),
    ];
    // XNOWPOST_FROM_SCHEDULER=1：养号脚本的互斥闸门要知道「这轮是定时任务自己起的」
    // （2026-11-16 19:54：命令行起的 TK01 把正在养号的 INS08 浏览器关了）
    return outcomeOf(await runWithRetry(args, job.label, {
      kind: 'warmup', retryOnFail: false, timeoutMs,
      env: { XNOWPOST_FROM_SCHEDULER: '1' },
    }));
  } else if (job.mode === 'batch') {
    // ── 批量：生成 + 发布，一个闹钟一串账号 ─────────────────────────────
    // 用户口径（2026-10-29）：「我设置闹钟开始，然后选择几个账号，你就按顺序生成、发布完就完事了」。
    // 以前要排 11 个「每 5 分钟一个」的闹钟，还得猜"一轮给多少分钟"——
    // 现在就是一个闹钟、一串账号，按顺序一个一个做，做完就结束。
    // 时间按账号数算（不再是固定 45 分钟那一套），中途某个号失败只跳过它，不影响后面的号。
    const rawPicks = safeAccountList(job.accounts || job.accountsList || job.warmupAccounts || job.account);
    // 已经删掉的账号不要再开环境（和养号分支 554 行同一个理由，2026-11-29 补上）：
    // 定时里留着被删的号 → 每个号都会去开一个不存在的环境、失败一次、白等几分钟，
    // 最后汇总成「N 个号成功 0，失败 N」，看着像批量功能坏了，其实就是账号列表没清理。
    const { kept: picks, dropped: droppedBatch } = dropMissingAccounts(rawPicks, cfg);
    if (droppedBatch.length) {
      log(`⚠️ 这些账号已从配置删除，本轮跳过：${droppedBatch.join(', ')} —— 建议到定时页把它们取消勾选`);
    }
    if (!picks.length) {
      log(`⏭️ 跳过「${job.label || job.time}」：这个批量闹钟还没勾选账号。`);
      log('   到「定时」页点「选择要处理的账号」勾上要跑的号（可多选，会按顺序一个一个跑）。');
      return { result: 'skipped', reason: '批量闹钟没勾选账号（不知道该跑谁）' };
    }
    // 顺序按配置里的账号顺序（勾选顺序可能乱），保证"01 → 02 → …"这种可预期的顺序
    const queue = orderBatchAccounts({
      picks,
      configAccounts: (cfg.accounts || []).map((a) => a.name),
    });

    const wantPublish = job.autoPublish !== false;
    // 每个号的预算：生成（TIMEOUTS.engine）+ 发布留量。发布在这个进程里顺路做，
    // 所以不能只给生成的那 30 分钟，否则发布必然被掐在半路。
    const perAccountMs = perAccountBudgetMs({
      engineMs: TIMEOUTS.engine,
      publishAllowMs: BATCH_PUBLISH_ALLOW_MS,
      wantPublish,
    });
    const totalMs = totalBudgetMs({ count: queue.length, perAccountMs, tailMs: 5 * MIN });

    log(`👥 批量任务：${queue.length} 个号按顺序跑 —— ${queue.join(' → ')}`);
    log(`   ${wantPublish ? '每个号：生成 → 自动发布' : '每个号：只生成，不发布'}；`
      + `单号最多 ${Math.round(perAccountMs / MIN)} 分钟，整轮最多 ${Math.round(totalMs / MIN)} 分钟`);
    log('   中途某个号失败只跳过它，后面的号继续（不会因为一个号没登录就整轮不跑）。');

    const pre = await precheckLogin(resolveEnvs(queue.join(','), cfg));
    const loggedOutEnvs = new Set(pre.out.map((r) => String(r.env || '').trim()));

    const done = [];      // 成功
    const failedList = []; // 失败
    const skippedList = []; // 跳过
    const unconfirmedList = []; // 点过 Post 但没确认公开（不算失败，但也不是成功）
    let published = 0;
    let unconfirmed = 0;

    // 2026-12-02 审查 P2-17：totalMs 原来只出现在上面那行日志里，从没真正截断过。
    // 11 个号 × 55 分钟 = 上限 10 小时，会跨过当天后面所有闹钟（它们只能串行干等）。
    const batchStartMs = Date.now();
    for (let i = 0; i < queue.length; i += 1) {
      const account = queue[i];
      const tag = `账号 ${account}（${i + 1}/${queue.length}）`;
      if (i > 0 && Date.now() - batchStartMs + perAccountMs > totalMs) {
        const left = queue.slice(i);
        log(`⏱️ 整轮额度 ${Math.round(totalMs / MIN)} 分钟用完，剩下 ${left.length} 个号本轮跳过：${left.join(', ')}`);
        log('   要跑完就少勾几个号，或把这个闹钟提前 —— 每个号都给了完整预算，硬塞会把后面的闹钟全拖后。');
        for (const a of left) {
          skippedList.push(a);
          if (runAccounts) runAccounts.set(resolveEnvs(a, cfg)[0] || a, 'warn', `⏱️ ${a} 本轮额度用完，跳过`);
        }
        break;
      }
      // 登录态：未登录的号直接跳过（生成出来也发不出去，还白花钱）
      const envsOfThis = resolveEnvs(account, cfg);
      const outNow = envsOfThis.filter((e) => loggedOutEnvs.has(e));
      if (outNow.length && outNow.length === envsOfThis.length) {
        log(`⏭️ ${tag} 未登录，跳过（不生成、不发布，省 API 费用）`);
        skippedList.push(account);
        // 跳过的号也要留结论：否则首页只会把它画成"没有结论"，看起来像记录丢了
        if (runAccounts) runAccounts.set(envsOfThis[0] || account, 'warn', `⏭️ ${tag} 未登录，跳过（没生成、没发布）`);
        continue;
      }
      const args = ['src/index.js', '--video-only', '--account', account];
      if (wantPublish) args.push('--auto-publish');
      runCounters = { published: 0, unconfirmed: 0 };
      const r = await runWithRetry(args, `批量 · ${tag}`, {
        kind: 'engine',
        retryOnFail: false,          // 自动发布模式绝不重试（重试=重复上传/重复计费）
        timeoutMs: perAccountMs,
      });
      published += runCounters.published;
      unconfirmed += runCounters.unconfirmed;
      runCounters = null;
      if (r && r.ok) done.push(account);
      else if (r && r.insufficient) skippedList.push(account);
      // 「未确认」不是失败（2026-11-29 修）：点过 Post 但没证明公开，重发会造成重复作品，
      // 所以既不重试也不记 error —— 上面 696 行的行内结论早就按 warn 记了，
      // 但这里的汇总列表还把它塞进 failedList，于是同一轮里「⚠️ 未确认」和「失败 1」同时出现，
      // 用户看到的就是"下面说未确认、上面说失败"。
      else if (r && r.unconfirmed) unconfirmedList.push(account);
      else failedList.push(account);
      // 逐号结论：`🚀/✅ 批量 · 账号 NN 完成` 是**这里** log 出来的汇总行，不进 forward()，
      // 所以必须显式登记，不然首页那轮永远是"没记逐号结论"（2026-11-04 07:00 实测）。
      if (runAccounts) {
        const envName = envsOfThis[0] || account;
        // 「未确认」不是失败：点过 Post 但没证明公开，重发会造成重复作品，所以既不重试也不记 error。
        const unconfirmed = !!(r && r.unconfirmed);
        const lv = (r && r.ok) ? 'ok' : (unconfirmed || (r && r.insufficient)) ? 'warn' : 'error';
        // 原因必须取 reason：runWithRetry 的返回值里**没有 message 字段**（只有 result/reason/timeout），
        // 2026-11-21 前这里写的是 (r && r.message)，于是所有失败号在轮次记录里都只有「失败」两个字，
        // 12:10 那轮 4 个失败（TK03/05/08/09）的真实原因全丢了，复盘时无从下手。
        const why = (r && r.ok) ? ''
          : `——${(r && (r.reason || r.message)) || '没拿到原因（退出码非 0，详见当轮日志）'}`;
        const word = lv === 'ok' ? '完成' : unconfirmed ? '未确认' : '失败';
        const head = lv === 'ok' ? '✅' : lv === 'warn' ? '⚠️' : '❌';
        runAccounts.set(envName, lv, `${head} ${tag} ${word}${why}`);
      }
    }

    const summary = summarizeBatch({
      total: queue.length,
      done,
      failed: failedList,
      skipped: skippedList,
      unconfirmedList,
      published,
      unconfirmed,
      wantPublish,
    });
    if (failedList.length || unconfirmed) {
      log(`⚠️ 批量任务跑完：${summary}`);
      await sendAlert(`⚠️ 批量任务（${job.label || job.time}）\n${summary}\n时间: ${new Date().toLocaleString('zh-CN')}`);
    } else {
      log(`✅ 批量任务跑完：${summary}`);
    }
    const result = batchResult({ total: queue.length, done, failed: failedList, unconfirmed: unconfirmedList });
    return { result, reason: summary };
  } else {
    // 🔴 如果闹钟指定了账号，会加自动发布参数（作为独立 argv 元素传递，不拼字符串）
    const account = String(job.account || '').trim();
    const hasAccount = !!account && !account.startsWith('-');
    if (account && account.startsWith('-')) log(`⚠️ 忽略可疑账号名: ${account}`);

    // TikTok 的「相册/图片」自动发布通道从未实现：
    // 图文产出没有 mp4，自动发布会必然失败。引擎侧已改成**在花任何 API 费用前**退出 1，
    // 这里再拦一层，连子进程都不启动，避免每分钟空转一次 + 重试等待。
    if (job.mode === 'post' && hasAccount) {
      log(`⏭️ 跳过「图文 + 指定账号」闹钟（${job.label || job.time}）：`);
      log('   TikTok 图文自动发布通道未实现，图文产出没有 mp4，自动发布必然失败。');
      log('   请把该闹钟的「账号」去掉（改为纯图文生成），或删除这个闹钟。');
      log('   为避免白烧 API 费用，本轮不生成、不发布、不重试。');
      return { result: 'skipped', reason: 'TikTok 图文自动发布通道未实现（图文产出没有 mp4），本轮没生成也没发布' };
    }

    // 指定了账号（= 会自动发布）时先验登录态：没登录就别花 API 费用生成
    if (hasAccount) {
      const envs = resolveEnvs(account, cfg);
      const pre = await precheckLogin(envs);
      if (pre.out.length) {
        log(`⏭️ 跳过「${job.label || job.time}」（账号 ${account}）：该环境未登录。`);
        log(`   ${pre.out.map(r => describeLogin(r)).join('；')}`);
        log('   自动发布会卡在登录页，本轮不生成、不发布、不重试（省 API 费用）。');
        await sendAlert(
          `⏭️ 定时任务已跳过\n账号 ${account}（${pre.out.map(r => r.env).join(',')}）未登录\n时间: ${new Date().toLocaleString('zh-CN')}\n请到账号页登录后再等下一轮。`,
        );
        return {
          result: 'skipped',
          reason: `账号 ${account} 的环境没登录，本轮没花 API 费用、没生成也没发布`,
        };
      }
    }

    const args = ['src/index.js'];
    if (job.mode === 'video') args.push('--video-only');
    else if (job.mode === 'post') args.push('--post-only');

    if (hasAccount) args.push('--auto-publish', '--account', account);

    // 自动发布模式不重试：重试会跑完整 engine 生成新内容，浪费钱
    // 超时（未确认）在 runWithRetry 内部一律不重试，避免重复上传/重复计费
    return outcomeOf(await runWithRetry(args, job.label, { kind: 'engine', retryOnFail: !hasAccount }));
  }
}

/**
 * 跑一轮 + 落一条「轮次结果」记录。
 *
 * 记录写在 `<数据目录>/data/runs/<日期>-<HHMM>-<jobId>.json`，主进程监听这个目录，
 * 把结果**主动说进 AI 助手对话** —— 否则 00:30 / 08:30 那些轮次跑完，
 * 用户不问就永远不知道成没成（`reportEngineRun()` 只覆盖界面/助手叫的轮次）。
 *
 * 写记录本身绝不能让任务失败：整段包在 try 里，出错只打一行日志。
 */

// 串行队列：所有闹钟轮次一个接一个跑（同一时刻只有一个子进程 / 一个指纹环境）
const RUN_QUEUE = createSerialQueue({
  onQueued: (ahead, job) => {
    const name = (job && (job.label || job.time)) || '任务';
    log(`⏳ 上一轮还没跑完，「${name}」已排队（前面还有 ${ahead} 个）—— 这一轮不会丢，跑完就接着来`);
  },
});
// 跨进程锁文件（调度器 ↔ 界面手动发布/采集共用），等界面那头最多 20 分钟
const LOCK_FILE = runLock.lockFile(dataPath(''));
const LOCK_WAIT_MS = 20 * 60 * 1000;

async function runJobTracked(job) {
  // 同一天同一 job 只跑一轮（2026-11-18：批量轮跑完 10 秒后被第二次触发，差点整轮重发）
  const guard = checkRun({ job, day: todayStr(), fired: FIRED_TODAY, allowRerun: ALLOW_RERUN });
  if (guard.skip) {
    log(`⏭️ ${guard.reason}`);
    return { result: 'skipped', reason: '今天已经跑过（防重复发布，已跳过重复触发）' };
  }
  // 入队即登记：排队期间再来一次触发也只算一轮；进程被杀则下次启动会从 runs 记录还原
  FIRED_TODAY.add(guard.key);
  // 串行队列：cron 到点就入队；前面还没跑完就排队等着（老实现是 spawnSync 占死事件循环，
  // 跨过下一轮的分钟 = 那一轮当天静默消失。宁可晚几分钟，也不能悄悄少发一条）。
  // guard.key 一起传下去：万一这轮因为「等锁超时」被放弃，要能把刚登记的键撤回（见 executeJob）。
  return RUN_QUEUE.push(() => executeJob(job, guard.key), job);
}

/**
 * 任务前的浏览器内核预检（2026-11-15 审计 P1-5）。
 *
 * 近 469 次养号里 20 次失败是「浏览器内核未运行 / Browser is still starting」——
 * 浏览器内核是外部服务，夜里挂掉/被关掉时整轮任务会逐个环境失败。
 * `ensureFoxProfile()` 会先探活、没起就自动拉起来并等最多 60 秒；拿不到只告警不拦
 * （宁可放过，让任务自己再试一次）。
 */
async function preflightFoxProfile(what) {
  try {
    const { ensureFoxProfile } = await import('./collector/foxprofile.js');
    const ok = await ensureFoxProfile(process.env.FOXPROFILE_API || undefined, { waitSeconds: 60 });
    if (!ok) log(`⚠️ 浏览器内核预检未通过（${what}）—— 这一轮可能因环境起不来而失败`);
    else log(`🧩 浏览器内核就绪（${what}）`);
    return ok;
  } catch (e) {
    log(`⚠️ 浏览器内核预检异常（${what}）：${e.message || e}`);
    return false;
  }
}

/** 真正跑一轮（已进入串行队列，同一时刻只有一个） */
async function executeJob(job, firedKey = '') {
  // 跨进程互斥：界面上手动「发布 / 采集」时，调度器别去抢同一个指纹环境
  // （openFoxPage 会 foxStopOthers 把对方的浏览器关掉，两边都失败）。
  const acquired = await runLock.waitForLock(LOCK_FILE, {
    kind: job.mode === 'warmup' ? 'warmup' : 'job',
    timeoutMs: LOCK_WAIT_MS,
    onWait: (m) => log(m),
  });
  /**
   * 2026-12-01 全流程审查 P0-4：抢不到锁就**放弃本轮**。
   *
   * 老行为是「占用超过 20 分钟，本轮仍然继续（总比整晚不干活好）」。
   * 两个调度器同时活着时（主进程被强杀、node 子进程没跟着死，重开应用又拉起一个），
   * 「继续」= 同一个环境被开两次、同一账号重复发布、浏览器被 foxStopOthers 互相关掉。
   * 少跑一轮只是少一轮，重复发布会被平台当成机器人 —— 孰重孰轻很清楚。
   * 放弃也要落一条 skipped 记录，界面能看见「为什么没跑」，不是静默消失。
   */
  const lockMissed = acquired.ok ? '' : (runLock.describeHolder(acquired.holder) || '另一个任务');
  if (lockMissed) {
    log(`⛔ ${lockMissed} 占着锁超过 ${Math.round(LOCK_WAIT_MS / 60000)} 分钟 —— 本轮跳过，不重复跑`);
  }
  const beatTimer = acquired.ok
    ? setInterval(() => { try { runLock.beat(LOCK_FILE, { kind: job.mode === 'warmup' ? 'warmup' : 'job' }); } catch (_) { /* ignore */ } }, runLock.BEAT_MS)
    : null;
  if (beatTimer && typeof beatTimer.unref === 'function') beatTimer.unref();

  const startedAtMs = Date.now();
  captureLines = [];
  runCounters = null;   // 计数只在批量分支里用，别把上一轮的数字带进来
  runAccounts = createAccountCollector();   // 逐号结论流式收集（见 forward()）
  let outcome = { result: 'failed', reason: '' };
  try {
    if (lockMissed) {
      // 2026-12-02 审查 P1-8：等锁超时被放弃的这一轮，必须把入队时登记的键**撤回**。
      // 原来只写一条 skipped 就完事：FIRED_TODAY 里已经有这条 job、runs 里也落了一条记录，
      // 于是当天 cron 再触发被去重拦住、catch-up（catch-up.js:53 按 ran.has(id) 判）也认为
      // 「今天跑过了」—— 结果是**这一条当天再也没有第二次机会，用户完全不知道内容没发**。
      // 撤回后：当天还剩的时间窗里再触发一次就能补上；真补不上，界面也仍然只有一条 skipped 记录可查。
      if (firedKey) {
        FIRED_TODAY.delete(firedKey);
        log('   ↺ 已撤回「今天跑过」登记 —— 今天剩下的时间里再触发还能补上这一轮');
      }
      outcome = { result: 'skipped', deferred: true, reason: `等锁超时（${lockMissed}），本轮不跑，稍后还能补` };
    } else {
      outcome = (await runJob(job)) || { result: 'ok', reason: '' };
    }
  } catch (e) {
    outcome = { result: 'failed', reason: String((e && e.message) || e) };
    log(`⚠️ 任务异常（${job.label}）: ${outcome.reason}`);
  } finally {
    const lines = captureLines || [];
    captureLines = null;
    // 逐号结论优先用流式收集的那份；流式一条都没收到（老路径/异常退出）再退回扫缓冲行
    const streamedAccounts = runAccounts ? runAccounts.list() : [];
    runAccounts = null;
    try {
      // 会话目录从引擎自己的 `📅 …/am_0830` 行里取：比"猜最新目录"准，
      // 也不会把上一轮（或手动发布）的会话算成本轮产物。
      const sess = pickSession(lines);
      const record = buildRunRecord({
        job,
        startedAtMs,
        finishedAtMs: Date.now(),
        result: outcome.result,
        reason: outcome.reason,
        // 2026-12-02 审查 P1-8：等锁超时被放弃的一轮，标记成 deferred 落进 runs 记录。
        // catch-up.js 见到它就不算「今天跑过」，当天还有机会补上（见 pickCatchUpJobs 的过滤）。
        deferred: outcome.deferred === true,
        date: sess ? sess.date : todayStr(),
        session: sess ? sess.session : '',
        logFile: getLogPath(),
        // 逐号结论（谁成了、谁没成）：首页「已完成任务」表读的就是这个字段。
        // ⚠️ 不能用 lines 现算：批量轮一个号几百行，captureLines 早把前面的完成行淘汰了。
        accounts: streamedAccounts.length ? streamedAccounts : parseAccountResults(lines),
        // 计划覆盖哪些号：界面拿它和 accounts 对比，缺的号灰着列出来（别让它"什么都没说"）。
        planned: plannedEnvs(job),
      });
      writeRunRecord(dataPath(RUNS_REL), record);
    } catch (e) {
      log(`⚠️ 轮次记录写入失败（不影响任务本身）: ${e.message}`);
    }
    runCounters = null;
    clearInterval(beatTimer);
    if (acquired.ok) {
      try { runLock.release(LOCK_FILE); } catch (_) { /* ignore */ }
    }
  }
  return outcome;
}

/**
 * 「一个闹钟都没启用」不能只写一行日志就静默返回（2026-11-19 事故）。
 *
 * 那天 08:03 热重载读到全部 disabled 之后，调度器**一整天没有注册任何任务**：
 * 18:00 的批量发布、19:00 的养号一声不响地全没跑，日志里只有一行
 * `⚠️ 没有启用的定时任务`，被后面几百行输出淹掉，直到第二天翻记录才发现整天白丢。
 *
 * 现在做三件事：
 *   ① 落一份 `data/schedule-status.json`（界面/巡检脚本可读，能显示"当前 0 个启用"）；
 *   ② 每 30 分钟重复告警一次（而不是只在重载那一下说一遍）——按天算，一整天会留 20+ 条，
 *      翻日志不可能漏；
 *   ③ 恢复启用后主动清掉告警定时器 + 把状态文件改回 enabled。
 */
const SCHEDULE_STATUS_FILE = () => dataPath('data', 'schedule-status.json');
let disabledWatchTimer = null;
let disabledSince = '';

function reportAllDisabled(jobs) {
  const total = Array.isArray(jobs) ? jobs.length : 0;
  if (!disabledSince) disabledSince = new Date().toISOString();
  const note = total === 0
    ? 'schedule.json 是空数组'
    : `配置里 ${total} 个闹钟全部 enabled=false`;

  log(`⚠️ 没有启用的定时任务 —— ${note}，今天不会有任何定时任务执行`);
  // 2026-11-19 的教训：这行以前只说一次，之后就彻底没声了

  try {
    writeJsonAtomicSync(SCHEDULE_STATUS_FILE(), {
      at: new Date().toISOString(),
      since: disabledSince,
      enabled: 0,
      total,
      note,
      hint: '若这不是你手动关的，检查界面「定时」页的开关；scheduler.js 的 DEFAULT_JOBS 模板本身全是 enabled:false，配置读坏也会落到这个状态',
    }, 2);
  } catch (e) {
    log(`⚠️ 写 schedule-status.json 失败: ${e.message || e}`);
  }

  if (!disabledWatchTimer) {
    disabledWatchTimer = setInterval(() => {
      log(`🚨 仍在「没有启用的定时任务」状态（自 ${disabledSince}），今天不会执行任何闹钟 —— 请到「定时」页检查开关`);
    }, 30 * 60 * 1000);
    if (disabledWatchTimer.unref) disabledWatchTimer.unref(); // 别因为这个定时器挡住进程退出
  }
}

function stopDisabledWatch() {
  if (disabledWatchTimer) {
    clearInterval(disabledWatchTimer);
    disabledWatchTimer = null;
    log('✅ 定时任务恢复启用（之前处于「没有启用的定时任务」状态）');
  }
  if (disabledSince) {
    disabledSince = '';
    try {
      writeJsonAtomicSync(SCHEDULE_STATUS_FILE(), {
        at: new Date().toISOString(),
        enabled: 'ok',
      }, 2);
    } catch (_) { /* 状态文件写失败不影响调度 */ }
  }
}

// 加载配置并注册 cron
//
// ⚠️ `lastGoodJobs`：读失败时**不许**落 DEFAULT_JOBS（2026-11-29 修）。
// 原来 catch 里 `jobs = DEFAULT_JOBS`，而 DEFAULT_JOBS 全是 disabled → `enabled.length === 0`
// → `reportAllDisabled` + return，**所有闹钟当场全停**。而 schedule.json 有那么一瞬间被写坏
// （两个进程同时写、磁盘满、断电）是很常见的，用户会看到「今天什么都没跑」，
// 日志里只有一行"⚠️ 读取失败，使用默认配置"，根本看不出这是把实盘计划清空了。
// 现在：读失败就**沿用上一次成功读到的计划**；连一次都没读到才什么都不注册
// （也绝不写盘覆盖用户的 schedule.json —— 只有"文件不存在"才写默认值）。
let lastGoodJobs = null;

function loadSchedule() {
  // 清理旧任务
  cronTasks.forEach(t => t.stop());
  cronTasks = [];

  let jobs;
  try {
    if (fs.existsSync(SCHEDULE_FILE)) {
      jobs = fs.readJsonSync(SCHEDULE_FILE);
    } else {
      fs.ensureDirSync(path.dirname(SCHEDULE_FILE));
      writeJsonAtomicSync(SCHEDULE_FILE, DEFAULT_JOBS, 2);   // 原子写，避免半截 JSON 导致下次读取失败
      jobs = DEFAULT_JOBS;
    }
  } catch (e) {
    log(`⚠️ 读取 schedule.json 失败: ${e.message}`);
    if (lastGoodJobs) {
      log(`   ↳ 沿用上一次成功读取的 ${lastGoodJobs.length} 条任务（不清空计划，等文件修好会自动重载）`);
      jobs = lastGoodJobs;
    } else {
      log('   ↳ 启动后一次都没读到过配置，本轮不注册任何闹钟（不覆盖文件，下次变化会重试）');
      return;
    }
  }

  if (!Array.isArray(jobs)) {
    if (lastGoodJobs) {
      log('⚠️ schedule.json 格式不是数组 —— 沿用小一次成功读取的计划，不覆盖文件');
      jobs = lastGoodJobs;
    } else {
      log('⚠️ schedule.json 格式不是数组，且没有可沿用的计划 —— 本轮不注册闹钟');
      return;
    }
  }
  lastGoodJobs = jobs;

  const enabled = jobs.filter(j => j && j.enabled);
  if (enabled.length === 0) {
    reportAllDisabled(jobs);
    return;
  }
  stopDisabledWatch();

  // 改了时间的闹钟 → 解除它「今天已经跑过」的登记。
  // 2026-11-21 真实踩到：用户把 #23 从 12:10 挪到 18:00（id 没变），12:10 跑完已登记
  // `2026-11-21-23`，于是 18:00 触发时被「同一天只跑一次」守卫**静默跳过**，
  // 用户以为任务坏了，实际是白等一晚。
  // 守卫要防的是「同一时刻被重复触发」（2026-11-18 17:37/18:21 连发两轮的事故），
  // 不是防「用户重新安排到另一个时间点」—— 后者本来就该按新时间跑。
  // 只在热重载时有"上次时间"可比；进程刚启动时 LAST_JOB_TIME 为空，不做判断。
  for (const job of enabled) {
    const id = job && job.id != null ? String(job.id) : '';
    if (!id) continue;
    const now = String(job.time || '');
    const prev = LAST_JOB_TIME.get(id);
    if (prev != null && prev !== now) {
      const key = `${todayStr()}-${id}`;
      if (FIRED_TODAY.delete(key)) {
        log(`🔓 #${id} 时间从 ${prev} 改成 ${now}，已解除今天「跑过了」的登记（按新时间照常触发）`);
      }
    }
    LAST_JOB_TIME.set(id, now);
  }

  for (const job of enabled) {
    const cronExpr = parseCron(String(job.time || ''));
    if (!cronExpr) {
      log(`⚠️ 跳过无效时间: ${job.time}`);
      continue;
    }
    // cron 回调里的异步异常必须自己接住：Node 15+ 的未处理 rejection 会直接杀掉调度器进程
    let task;
    try {
      task = cron.schedule(cronExpr, () => {
        // 触发溯源（2026-11-18 补）：谁被触发、几点、第几次。那次「一轮刚跑完又起一轮」时
        // 日志里只有 `⏳ 已排队`，看不出第二次触发的来源；现在每次触发单独一行，
        // 同一 job 一天出现两条以上触发行 = 重复触发，runJobTracked 的守卫会跳过其中多余的。
        const n = (FIRE_COUNTS.get(job.id) || 0) + 1;
        FIRE_COUNTS.set(job.id, n);
        log(`⏱️ 闹钟触发 #${job.id} ${job.time} ${job.label}（第 ${n} 次，expr="${cronExpr}"）`);
        // runJobTracked 内部已经 catch 了异常并落记录；这里再兜一层，
        // 因为 cron 回调里的未处理 rejection 会直接杀掉整个调度器进程。
        runJobTracked(job).catch(e => log(`⚠️ 任务异常（${job.label}）: ${e.message || e}`));
      }, { timezone: 'Asia/Shanghai' });
    } catch (e) {
      log(`⚠️ 注册定时任务失败（${job.time} ${job.label}）: ${e.message}`);
      continue;
    }
    cronTasks.push(task);
    log(`  ⏰ #${job.id} ${job.time} → ${job.label} ${job.mode !== 'collect' ? `(${job.mode})` : ''}  expr="${cronExpr}"`);
  }
}

// ===== 热重载：监听 schedule.json 变化 =====
//
// ⚠️ 原来是「防抖 5 秒 + watchFile 轮询 3 秒」，两个数字写反了：watchFile 只在 mtime 变了
// 才回调一次，5 秒内的第二次改动**根本不会再触发回调** → 那次保存永远不被加载，
// 用户看到的是「改了闹钟、调度器日志没动静，等到点上没跑」。
// 现在改成 trailing debounce：每次变化重置计时器，静默 1.5 秒后统一加载一次
// —— 连续保存多次也只加载最终那一版，而且**不会丢**。
let reloadTimer = null;
function watchSchedule() {
  try {
    fs.watchFile(SCHEDULE_FILE, { interval: 2000 }, () => {
      if (reloadTimer) clearTimeout(reloadTimer);
      reloadTimer = setTimeout(() => {
        reloadTimer = null;
        log('🔄 检测到配置变化，重新加载定时任务...');
        loadSchedule();
      }, 1500);
    });
  } catch (e) {
    log(`⚠️ 文件监听启动失败: ${e.message}`);
  }
}

// ===== 启动 =====
console.log('\n[Scheduler] XNOW Scheduler');
console.log(`  -> config: ${SCHEDULE_FILE}`);
console.log(`  -> logs:   ${LOG_DIR}`);
console.log(`  -> cwd:    ${CODE_ROOT}`);
console.log(`  -> timeout: collect ${TIMEOUTS.collect / 1000}s / engine ${TIMEOUTS.engine / 1000}s / publish ${(TIMEOUTS.publish + PUBLISH_SLACK_MS) / 1000}s（其中发布总预算 ${TIMEOUTS.publish / 1000}s，逐条分配）`);
console.log(`  -> retry: ${MAX_RETRIES} times, hot-reload enabled\n`);

/**
 * 单实例闸门（2026-12-01 全流程审查 P0-4）。
 *
 * 为什么需要：主进程被强杀（任务管理器 / 崩溃 / 断电）时 `node.exe` 子进程不会
 * 跟着死，重开应用又 `spawn` 一个调度器 —— 两个进程读同一份 schedule.json，
 * 各自 cron 到点，**同一个账号同一轮跑两遍**，还互相抢浏览器环境。
 *
 * 用 run-lock 而不是裸 PID 文件：锁带心跳，进程真死了 30 分钟后自动可接管，
 * 不会因为 PID 被其它进程复用而把调度器永久锁死。
 *
 * 2026-12-02 审查 P2-20：闸门**必须抢在注册 cron 之前**（原来排在 watchSchedule 之后）。
 * 第二个实例在「loadSchedule 注册完全部闹钟 → 才抢锁」那几百毫秒里已经挂上了所有
 * cron 任务和文件监听；万一「到点触发」正好落在这个窗口（应用在整分重启时最常见），
 * 就会出现短暂双触发 —— 虽然 FIRED_TODAY 能兜住，但两条触发日志互相打架、run-lock 还要争抢。
 */
const INSTANCE_LOCK_FILE = runLock.lockFile(dataPath('data', 'scheduler-instance.lock'));
/**
 * 单实例锁的过期时间比运行锁短得多（2026-12-02 审查 P1-9）。
 *
 * 运行锁（data/run.lock）用 30 分钟：真实任务可能跑很久，心跳偶尔漏一拍不该被抢。
 * 但**调度器自己的**单实例锁不一样：它每 30 秒 beat 一次，10 分钟没心跳只可能是进程没了。
 * 原来也用 30 分钟，撞上「上一个调度器被杀、它的 PID 又被系统复用给别的进程」时，
 * `pidAlive()` 返回 true → 新调度器认定「已经有一个在跑」→ 直接退出，
 * 于是**当天所有闹钟一个都不响，用户只看到应用打开了、什么也没发生**。
 * 缩到 10 分钟后：最坏晚 10 分钟就能接手，当天还能补跑（catch-up）。
 */
const INSTANCE_STALE_MS = 10 * 60 * 1000;
const instance = runLock.tryAcquire(INSTANCE_LOCK_FILE, { kind: 'scheduler', staleMs: INSTANCE_STALE_MS });
if (!instance.ok) {
  log(`⛔ 已经有一个调度器在跑（${runLock.describeHolder(instance.holder)}）—— 本进程退出，避免同一账号重复跑`);
  // 退出码必须是 1：原来写 0，主进程那边看起来是「正常结束」，日志里也翻不出问题；
  // 真撞上 PID 复用（锁其实是别人留下的）时，用户只会觉得「定时任务莫名其妙不跑」。
  log('   如果确认没有别的调度器在跑（上一个进程被强杀、PID 被系统复用），');
  log(`   等 ${Math.round(INSTANCE_STALE_MS / 60000)} 分钟让心跳过期后重启应用即可自动接手。`);
  process.exit(1);
}

seedFiredToday();   // 先把「今天已经跑过哪些闹钟」从 data/runs 还原，重启也不会重跑第 2 次
loadSchedule();
watchSchedule();

/**
 * 补跑今天错过的任务（2026-11-15 审计 P0-1，默认关）。
 *
 * 为什么放在启动阶段：应用没开 = 调度器不在 = 那一轮静默消失。用户开了「补跑」后，
 * 应用一启动就把**今天已经过点、但没有记录**的任务补跑一遍（串行队列，不会并发）。
 * 口径在 `src/catch-up.js`（10 条单测）：过点 ≥5 分钟、不超过 12 小时、当天跑过的不补。
 */
async function runCatchUp() {
  if (process.env.XNOWPOST_CATCH_UP !== '1') return;
  try {
    let jobs = [];
    try { jobs = fs.existsSync(SCHEDULE_FILE) ? fs.readJsonSync(SCHEDULE_FILE) : []; } catch { jobs = []; }
    const dir = dataPath(RUNS_REL);
    const today = new Date().toLocaleDateString('sv-SE');
    const runsToday = [];
    try {
      for (const f of fs.readdirSync(dir)) {
        if (!f.startsWith(today) || !f.endsWith('.json')) continue;
        try { runsToday.push(fs.readJsonSync(path.join(dir, f))); } catch { /* 坏文件跳过 */ }
      }
    } catch { /* 没记录目录 = 没跑过 */ }
    const now = new Date();
    const nowMin = now.getHours() * 60 + now.getMinutes();
    const picked = pickCatchUpJobs({ jobs, runsToday, nowMin });
    if (!picked.length) { log('⏱️ 补跑：今天没有需要补的任务'); return; }
    log(`⏱️ 补跑：今天错过 ${picked.length} 条 —— ${picked.map(describeCatchUp).join('、')}`);
    for (const item of picked) {
      log(`⏱️ 补跑开始：${describeCatchUp(item)}`);
      try {
        // 走串行队列，行为和准点触发完全一致（记录 / 回报 / 锁都一样）
        // eslint-disable-next-line no-await-in-loop
        const r = await runJobTracked(item.job);
        log(`⏱️ 补跑结束：${describeCatchUp(item)} → ${r && r.result ? r.result : 'ok'}`);
      } catch (e) {
        log(`⚠️ 补跑异常（${describeCatchUp(item)}）：${e.message || e}`);
      }
    }
  } catch (e) {
    log(`⚠️ 补跑流程异常：${e.message || e}`);
  }
}

const instanceBeat = setInterval(() => {
  try { runLock.beat(INSTANCE_LOCK_FILE, { kind: 'scheduler' }); } catch (_) { /* ignore */ }
}, runLock.BEAT_MS);
if (typeof instanceBeat.unref === 'function') instanceBeat.unref();
const releaseInstance = () => { try { runLock.release(INSTANCE_LOCK_FILE); } catch (_) { /* ignore */ } };
process.on('exit', releaseInstance);
process.on('SIGINT', () => { releaseInstance(); process.exit(0); });
process.on('SIGTERM', () => { releaseInstance(); process.exit(0); });

process.stdin.resume();
runCatchUp().catch((e) => log(`⚠️ 补跑启动异常：${e.message || e}`));
console.log('[Scheduler] ready (' + cronTasks.length + ' tasks)\n');
