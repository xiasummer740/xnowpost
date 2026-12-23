/**
 * 发布器入口
 * 遍历产出目录，把未发布的视频发布到各平台
 *
 * ⚠️ 2026-10-19 全盘审查 P0-1/P0-6：扫描逻辑原来在这里自己写了一份，
 *    与 electron/main.js 的三份实现规则各不相同 —— 这里**没有 FAILED 拦截、`--all` 全发、
 *    不认 confirmed、所有条目都发到 accounts[0]**，而无人值守走的正是这一份。
 *    现在统一走 `src/output-scan.js`（纯函数 + 12 条单测），默认只发当天、
 *    跳过 FAILED、默认最多 3 条。老会话必须显式 `--any-date`。
 */
import path from 'path';
import fs from 'fs-extra';
import { publishToTikTok } from './tiktok.js';
import { publishToInstagram } from './instagram.js';
import { envBudgetMs } from './waits.js';
// 总预算分配（宿主给 45 分钟 → 子进程按"还剩多少"分给每一条）
import { planItemBudget, envTotalBudgetMs, humanMin } from './budget.js';
import { resolveDataDir } from '../paths.js';
import { writeJsonAtomicSync } from '../fs-atomic.js';
import { closeFoxProfile } from '../collector/foxprofile.js';
import { scanUnpublished, summarizeSkips, DEFAULT_MAX_PER_RUN } from '../output-scan.js';
import { markerFileFor } from '../publish-marker.js';
import { runPublishPipeline } from './base.js';
import { captionFailToday, bumpCaptionFail, captionGiveUpMessage, CAPTION_FAIL_GIVEUP } from './caption-attempts.js';
// 适配器注册表（唯一注册处）—— 界面和 CLI 两个入口必须看到同一份
import { getAdapter } from './adapters.js';

// 数据目录统一走 paths.js（打包版 = %APPDATA%/xnowpost）
// —— 不要再自己拼 path.resolve('.')，否则安装版会读写安装目录
function outputDir() {
  return path.join(resolveDataDir(), 'output');
}

/** 本地日期 YYYY-MM-DD（本地时区，别用 toISOString —— 凌晨会把日志/目录算到前一天） */
function localToday() {
  return new Date().toLocaleDateString('sv-SE');
}

/**
 * 查找未发布的产出（= 可发布候选）。
 * @param {object} [options]
 * @param {boolean} [options.onlyToday=true] 只认当天（安全默认）
 * @param {number} [options.maxCount=0] 0 = 不限
 */
export function findUnpublished(options = {}) {
  // env：本轮的号。传给扫描器才能做「整号暂停」（未发布的会话自己没有 env，复审 P0）
  const { onlyToday = true, maxCount = 0, platform = '', env = '' } = options;
  const OUTPUT_DIR = outputDir();
  console.log(`  [PUB] DATA_DIR=${resolveDataDir()} OUTPUT_DIR=${OUTPUT_DIR}${platform ? ` 平台=${platform}` : ''}`);

  if (!fs.existsSync(OUTPUT_DIR)) {
    console.log(`  ⚠️ 目录不存在: ${OUTPUT_DIR}`);
    return [];
  }
  const today = localToday();
  // ⚠️ platform 必须传下去：每个平台只看自己那份发布标记，否则 TikTok 发过的内容
  // Ins 会当成"已发布"跳过（2026-11-13 用户口径「不要混在一起」）
  const { items, skipped, pending } = scanUnpublished({ outputDir: OUTPUT_DIR, today, onlyToday, maxCount, platform, env });
  const scope = onlyToday ? `当天 ${today}` : '全部日期（--any-date）';
  console.log(`  📋 扫描范围：${scope}；未发布 ${pending.length} 个，本轮候选 ${items.length} 个`);
  const summary = summarizeSkips(skipped);
  if (summary) console.log(`  ⏭️ 跳过：${summary}`);
  for (const it of items) {
    console.log(`  ✅ 候选 ${it.date}/${it.session}${it.retry ? '（上次卡在发布阶段，重试）' : ''} — ${String(it.title || '').slice(0, 40)}`);
  }
  return items;
}

/**
 * 写 .published 标记（原子写，避免半截 JSON 让下一轮误判为未发布 → 重复上传）。
 * ⚠️ 兜底写入一律带 `confirmed: false` —— 没有"确认点到过 Post"的证据就不许写成成功。
 */
function markUnconfirmedMarker(sessionPath, url = '', reason = '发布器未写入标记，兜底写为未确认', platform = 'tiktok', env = '') {
  // 文件名必须按平台走 `markerFileFor()`：老代码写死 `.published`，
  // 于是 Ins 的"未确认"标记会污染 TikTok 的标记文件（2026-11-15 同批修的）。
  // env 必须写进去：`output-scan` 的「整号暂停」靠它认号，缺了这条标记就等于没拦（复审 P1）
  const envKey = String(env || '').trim().toUpperCase();
  writeJsonAtomicSync(path.join(sessionPath, markerFileFor(platform)), {
    publishedAt: new Date().toISOString(),
    platform,
    ...(envKey ? { env: envKey } : {}),
    url,
    confirmed: false,
    note: 'post-clicked-unconfirmed',
    unconfirmedReason: reason,
  }, 2);
}

/**
 * 这个环境名属于哪个平台（按配置里的 accounts[].bitEnvId / browserEnv 查）。
 *
 * 为什么不能只靠调用方传 platform：内容目录里不记平台（生成阶段与平台无关），
 * 真正决定"这条发到哪"的是**发到哪个环境的哪个号**。让 --env TK01 自己查出 tiktok、
 * --env INS01 查出 instagram，比让每个调用方都记得传对更不容易错。
 */
export function platformOfEnv(envId) {
  const env = String(envId || '').trim().toUpperCase();
  if (!env) return '';
  try {
    const cfgPath = path.join(resolveDataDir(), 'config', 'user.json');
    if (!fs.existsSync(cfgPath)) return '';
    const cfg = fs.readJsonSync(cfgPath);
    const hit = (cfg.accounts || []).find((a) =>
      String(a.bitEnvId || a.browserEnv || '').toUpperCase() === env);
    return hit ? String(hit.platform || 'tiktok') : '';
  } catch (_) {
    return '';
  }
}

/**
 * 发布所有未发布的内容
 * @param {object} options
 * @param {string} [options.envId] - 浏览器环境名，如 TK01（不传则跳过浏览器操作）
 * @param {string} [options.apiKey] - 已废弃：浏览器内核不需要 API 密钥
 * @param {string} [options.platform] - 指定平台（默认全部）
 * @param {number} [options.maxCount] - 最多发布几个（默认 3 条，0 = 不限）
 * @param {boolean} [options.onlyToday] - 只发当天（默认 true）
 * @param {number} [options.budgetMs] - 单条内容的发布耗时预算（P2-5，默认取环境变量/30 分钟）
 */
export async function publishAll(options = {}) {
  const {
    envId,
    apiKey,
    maxCount = DEFAULT_MAX_PER_RUN,
    onlyToday = true,
    budgetMs,
    dryRun = false,
  } = options;
  // 平台：显式传入优先；否则按环境名去配置里查（--env INS01 → instagram）
  // 都没查到就按 tiktok（历史默认，也是唯一全能力平台）
  const platform = String(options.platform || platformOfEnv(envId) || 'tiktok').toLowerCase();
  // envId 传下去：同一个号只要有一条「点过 Post 未确认」，本次调用就该整号不发
  const items = findUnpublished({ onlyToday, maxCount: 0, platform, env: envId });

  if (items.length === 0) {
    console.log('📭 没有未发布的内容');
    return { published: 0, total: 0, failed: 0, skipped: 0, unconfirmed: 0, deferred: 0 };
  }
  if (!envId && platform !== 'tiktok') {
    console.log(`  ⚠️ 发 ${platform} 必须指定环境（--env），本轮当成跳过`);
  }

  // 上限在扫描之后截断（扫描已经把"为什么没发"写进日志了）
  const limit = Number(maxCount) > 0 ? Number(maxCount) : 0;
  const toPublish = limit ? items.slice(0, limit) : items;
  if (limit && items.length > limit) {
    console.log(`📦 待发布 ${items.length} 个，本轮只处理 ${limit} 个（多余的下轮继续）`);
  } else {
    console.log(`📦 待发布 ${items.length} 个，本轮全部处理`);
  }
  let published = 0;
  let failed = 0;
  let skipped = 0;
  let unconfirmed = 0;
  let deferred = 0;

  // 总预算：调度器通过 XNOWPOST_PUBLISH_TOTAL_MS 给；命令行手动跑时没有 → 只受单条上限约束
  const totalBudgetMs = Number(options.totalBudgetMs) > 0 ? Number(options.totalBudgetMs) : envTotalBudgetMs();
  const perItemCapMs = Number(budgetMs) > 0 ? Number(budgetMs) : envBudgetMs();
  const startedMs = Date.now();
  if (totalBudgetMs > 0) {
    console.log(`🧮 本轮总预算 ${humanMin(totalBudgetMs)}（单条最多 ${humanMin(perItemCapMs)}，按剩余时间逐条分配）`);
  }

  try {
  for (let idx = 0; idx < toPublish.length; idx++) {
    const item = toPublish[idx];
    // 每一条开跑前重新分配：剩余不够就明确收工，绝不启动一个"必然被宿主掐死"的发布
    const plan = planItemBudget({
      totalBudgetMs,
      elapsedMs: Date.now() - startedMs,
      perItemCapMs,
    });
    if (!plan.ok) {
      deferred = toPublish.length - idx;
      console.log(`\n🧮 本轮总预算用完（剩余 ${humanMin(plan.remainingMs)}），还剩 ${deferred} 条没发 —— 留给下一轮，不冒险开新的一条`);
      break;
    }
    const itemBudgetMs = plan.itemBudgetMs;
    const remainMin = Number.isFinite(plan.remainingMs) ? `，本轮剩余 ${humanMin(plan.remainingMs)}` : '';
    console.log(`\n📤 发布: ${item.date}/${item.session}（本条预算 ${humanMin(itemBudgetMs)}${remainMin}）`);
    console.log(`   ${item.title}`);

    try {
      /**
       * ① 先问**新抽象层**有没有这个平台的适配器（2026-11-15 起，YouTube 是第一个）。
       *
       * 走这条路时，预算 / dry-run 检查点 / 标记写入 / 确认语义 / 账本 / 清理
       * 全部由 `runPublishPipeline()` 统一处理 —— 这里只负责翻译结果。
       */
      const adapter = getAdapter(platform);
      if (adapter) {
        if (!envId) {
          console.log('  ⚠️ 未配置浏览器环境名，跳过浏览器发布');
          skipped++;
          continue;
        }
        // 标题/描述：文案.txt 第一行当标题，全文当描述（YouTube 描述框能吃多行）
        let title = String(item.title || '');
        let description = '';
        try {
          const txt = item.txtFile && fs.existsSync(item.txtFile)
            ? fs.readFileSync(item.txtFile, 'utf-8')
            : '';
          if (!title && txt) title = txt.split('\n')[0].trim();
          description = txt;
        } catch { /* 读不到就只发标题 */ }

        const r = await runPublishPipeline({
          adapter,
          sessionPath: item.path,
          files: {
            videoFile: item.videoFile ? path.join(item.path, item.videoFile) : null,
            imageFiles: (item.imageFiles || []).map((f) => path.join(item.path, f)),
          },
          meta: { title, description },
          envId,
          budgetMs: itemBudgetMs,
          dryRun,
          log: console.log,
        });

        if (r.reason === 'dry-run') {
          console.log(`  🧪 演练完成（${platform} 未发布，也不标记为已发）`);
          skipped++;
          continue;
        }
        if (r.confirmed) {
          console.log(`  ✅ 发布成功并已确认: ${r.url || '(链接未知)'}`);
          published++;
          continue;
        }
        // 没点过发布按钮 = 真失败（`open` / `upload` / `fillMeta` / `prepare` 任一步炸的），
        // 以前这里一律说「已点击发布按钮，但结果未确认」—— 用户去平台上一看**根本没有这条内容**，
        // 而程序既不重试也不重发，内容就这么静默丢了（2026-11-29 修）。
        if (!r.clicked) {
          console.log(`  ❌ 发布失败（没走到点发布按钮那一步，可以在下一轮重试）: ${r.reason || '未知原因'}`);
          failed++;
          continue;
        }
        // 点过按钮但没确认 → 不算成功、也不重发
        console.log(`  ⚠️ 已点击发布按钮，但结果未确认（${r.reason || '未知原因'}）—— 不重试、不重发，请人工核对`);
        unconfirmed++;
        continue;
      }

      if (platform === 'tiktok' || platform === 'instagram') {
        if (!envId) {
          console.log('  ⚠️ 未配置浏览器环境名，跳过浏览器发布');
          skipped++;
          continue;
        }
        /**
         * 文案连续填不准的刹车（2026-12-17 复审 P0-3）。
         *
         * 这条路直连老发布器，既不经 `base.js` 也不经 `publish-one.js`，
         * 三处刹车一处都盖不到 → 每轮重开环境 + 整段重传视频，永远不收敛。
         */
        if (!dryRun) {
          const already = captionFailToday(item.path, { platform });
          if (already >= CAPTION_FAIL_GIVEUP) {
            console.log(`  ⏹️ ${captionGiveUpMessage(already)}`);
            skipped++;
            continue;
          }
        }
        let url;
        try {
          url = platform === 'instagram'
            ? await publishToInstagram({
              sessionPath: item.path,
              videoFile: item.videoFile ? path.join(item.path, item.videoFile) : null,
              // 图文轮播（2026-11-13）：没有 mp4 但有 ≥2 张图时走这条路
              imageFiles: (item.imageFiles || []).map(f => path.join(item.path, f)),
              titleFile: item.txtFile,
              envId,
              budgetMs: itemBudgetMs,
              dryRun,
            })
            : await publishToTikTok({
              sessionPath: item.path,
              videoFile: item.videoFile ? path.join(item.path, item.videoFile) : null,
              imageFiles: item.imageFiles.map(f => path.join(item.path, f)),
              titleFile: item.txtFile,
              envId,
              apiKey,
              budgetMs: itemBudgetMs,
              /**
               * 🧪 必须传 dryRun（2026-11-15 修的真 bug）。
               *
               * 上面 Ins 那个分支传了、TikTok 这个分支漏了 → `--dry-run` 对 TikTok **完全无效**，
               * 一路真发。实锤：12:13 / 12:38 两次 `--dry-run --env TK01` 分别把
               * am_0826、am_0748 真的发了出去（`.published` 里 confirmed:true）。
               * 演练模式的安全网不能只覆盖一半平台。
               */
              dryRun,
            });
        } catch (e) {
          if (e?.code === 'CAPTION_INCOMPLETE' && !dryRun) {
            const n = bumpCaptionFail(item.path, e, { platform });
            console.log(`  ⚠️ 文案没填准（今天第 ${n} 次，连续 ${CAPTION_FAIL_GIVEUP} 次后本条当天停发）`);
          }
          throw e;
        }
        /**
         * 标记文件名必须**按平台区分**（2026-11-15 修的真 bug）。
         *
         * 老代码硬编码 `'.published'`，而 Ins 的发布器写的是 `.published-instagram.json`
         * （`markerFileFor('instagram')`）→ 这里永远读不到 →
         *   ① 兜底 `markUnconfirmedMarker()` 往 `.published` 里写一条"未确认"（污染 TikTok 的标记文件）
         *   ② 再把这个自己刚写的"未确认"读出来 → **Ins 发布成功也被记成 unconfirmed**
         * 这就是「Ins 发布成功率看起来特别低」的根源之一。
         *
         * `markerFileFor()` 早就写在 `publish-marker.js` 里了，只是这个入口没用它。
         */
        const markerPath = path.join(item.path, markerFileFor(platform));
        if (dryRun) {
          // 演练不写/不改 .published（不然这条内容会被永久跳过，等于静默丢掉）
          console.log('  🧪 演练完成（未发布，也不标记为已发）');
          skipped++;
          continue;
        }
        if (!fs.existsSync(markerPath)) {
          markUnconfirmedMarker(item.path, typeof url === 'string' ? url : '', '发布器未写入标记，兜底写为未确认', platform, envId);
        }
        let marker = {};
        try { marker = fs.readJsonSync(markerPath); } catch (_) { /* ignore */ }
        // 🔴 2026-10-19 P0-2：未确认**不算成功**（原来这里只打一行 warning 然后 published++，
        //    调度器就记「✅ 完成任务」，真实结果无人知晓）。
        if (marker && (marker.confirmed === false || marker.note === 'post-clicked-unconfirmed')) {
          unconfirmed++;
          console.log(`  ⚠️ 已点击发布按钮，但结果未确认（${marker.unconfirmedReason || '未知原因'}）—— 不重试、不重发，请人工核对`);
          continue;
        }
        console.log(`  ✅ 发布成功并已确认: ${url || '(链接未知)'}`);
      } else {
        console.log(`  ⚠️ 不支持的平台: ${platform}（已接通：tiktok / instagram / youtube）`);
        skipped++;
        continue;
      }

      published++;
    } catch (err) {
      // 图文 session 没有 mp4 → 发布器只支持视频，这是"已知不支持"而非故障，
      // 计入 skipped，避免调度器每轮都因为图文目录告警
      if (/没有视频可发布/.test(err.message || '')) {
        console.log(`  ⏭️ 跳过（发布器目前只支持视频）: ${err.message}`);
        skipped++;
      } else if (/演练模式/.test(err.message || '')) {
        // 演练模式在点发布前主动停止：既没发布也不算失败，更不能写 .published
        console.log(`  🧪 演练完成（未发布）: ${err.message}`);
        skipped++;
      } else {
        console.error(`  ❌ 发布失败: ${err.message}`);
        failed++;
      }
      // 继续发布下一个，不中断
    }
  }

  console.log(
    `\n📊 发布完成: ${published}/${toPublish.length}`
    + `${skipped ? `（跳过 ${skipped}）` : ''}`
    + `${failed ? `（失败 ${failed}）` : ''}`
    + `${unconfirmed ? `（未确认 ${unconfirmed}）` : ''}`
    + `${deferred ? `（预算用完、留到下一轮 ${deferred}）` : ''}`,
  );
  if (unconfirmed) {
    console.log('   ℹ️ 未确认 = 点过 Post 但没能证明已公开：不算成功、也不重发（重发会产生重复作品），请人工核对');
  }
  if (deferred) {
    console.log(`   ℹ️ 本轮总预算 ${humanMin(totalBudgetMs)} 用完，剩下 ${deferred} 条没动（下一轮会自动接着发）`);
  }
  return { published, total: toPublish.length, failed, skipped, unconfirmed, deferred };
  } finally {
    // 发完把浏览器窗口关掉（发布器原来从头到尾**没有**关环境的地方，
    // 每跑一轮就留一个 camoufox 窗口，越跑越多、还占着 cookie 库）。
    // 调试想留窗口看现场：设 XNOWPOST_KEEP_BROWSER=1。
    if (envId && platform === 'tiktok' && process.env.XNOWPOST_KEEP_BROWSER !== '1') {
      console.log('  🧹 关闭浏览器窗口...');
      await closeFoxProfile(envId).catch((e) => console.warn(`  ⚠️ 关闭环境失败: ${e.message}`));
      const left = await import('../collector/foxprofile.js')
        .then((m) => m.foxRunning())
        .catch(() => []);
      if (Array.isArray(left) && left.length) {
        console.log(`  ⚠️ 仍有环境在运行: ${left.join(', ')}`);
      } else {
        console.log('  ✅ 已确认没有残留环境');
      }
    }
  }
}

// 直接运行时
const isMain = process.argv[1] && (
  process.argv[1].includes('publisher') ||
  process.argv[1].includes('publish')
);

if (isMain) {
  const args = process.argv.slice(2);
  // ⚠️ 必须有 --help 分支：2026-11-21 15:59 实测 `node src\publisher\index.js --help`
  //    参数没被识别 → 静默走默认发布流程 → 真去开浏览器上传视频（好在停在「等待检查完成」没点 Post）。
  //    想看用法永远不该触发发布。
  if (args.includes('--help') || args.includes('-h')) {
    console.log(`用法：node src\\publisher\\index.js [选项]

  --env TK01        发到指定指纹环境（**必填**：不传就退出，不再退回第一个环境——猜错=发错号）
  --account 01      发到指定账号（配置里的 name，会换算成环境名）
  --platform tiktok 平台（tiktok / instagram / youtube；传了 --env 会自动推断）
  --max N           本轮最多发 N 条（0 = 不限）
  --all             当天全部待发（不限条数）
  --any-date        允许发非当天的旧会话（慎用：会发出老内容）
  --dry-run         走到「点发布」之前停下，只验证流程通不通，什么都不发

默认：只发当天、最多 ${DEFAULT_MAX_PER_RUN} 条。不传 --env/--account 会**直接退出**（不猜号）。
本命令会**真实发布**，只想看用法就停在这一屏。`);
    process.exit(0);
  }
  // 安全默认：只发当天、最多 3 条。老会话必须显式 --any-date（P0-1 护栏）
  const options = { budgetMs: envBudgetMs(), onlyToday: true, maxCount: DEFAULT_MAX_PER_RUN };

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--env') options.envId = args[++i];
    else if (args[i] === '--account') options.account = String(args[++i] || '').trim();
    else if (args[i] === '--platform') options.platform = args[++i];
    else if (args[i] === '--max') {
      const n = parseInt(args[++i], 10);
      if (Number.isFinite(n) && n >= 0) options.maxCount = n;
    } else if (args[i] === '--all') {
      // 语义收紧：--all = 「当天全部」（不限条数），**不再**意味着把两个月的积压全推出去
      options.maxCount = 0;
    } else if (args[i] === '--any-date') {
      options.onlyToday = false;
      console.log('  ⚠️ --any-date：允许发布非当天的旧会话（慎用，会发出老内容）');
    } else if (args[i] === '--dry-run') {
      options.dryRun = true;
      console.log('  🧪 --dry-run：走到「点发布」之前停下，只验证流程通不通（什么都不发）');
    } else if (args[i] === '--include-old') {
      options.onlyToday = false;
      console.log('  ⚠️ --include-old：同 --any-date（兼容旧写法）');
    }
  }

  // 从 config 读取浏览器环境名（走数据目录，打包后才不会读到安装目录里的模板配置）
  const configPath = path.join(resolveDataDir(), 'config', 'user.json');
  if (fs.existsSync(configPath)) {
    try {
      const cfg = fs.readJsonSync(configPath);
      // --account 01 → 环境名（定时页里 account 存的是 name，不是环境名）
      // ⚠️ 以前硬编码拼 `TK01`，加 Ins 之后 INS01 这种环境就找不到 —— 改成：
      //    先用配置里这个账号真正配的环境名，找不到才退回旧规则 TK+序号。
      if (!options.envId && options.account) {
        const hit = (cfg.accounts || []).find((a) => String(a.name) === String(options.account));
        const configured = hit && (hit.browserEnv || hit.bitEnvId);
        const isTiktok = !hit || !hit.platform || String(hit.platform) === 'tiktok';
        const fallback = isTiktok
          ? `TK${String(options.account).replace(/^TK/i, '').padStart(2, '0')}`
          : `${String(hit.platform).toUpperCase()}${String(options.account).replace(/^[A-Za-z]+/i, '').padStart(2, '0')}`;
        options.envId = configured || fallback;
        if (hit && hit.platform) options.platform = options.platform || hit.platform;
        console.log(`  🎯 --account ${options.account} → 环境 ${options.envId}${hit && hit.platform ? `（${hit.platform}）` : ''}`);
      }
      /**
       * 没有 --env / --account 时**不许猜**，直接不执行（2026-11-21 真实事故）。
       *
       * 事故经过：15:59 有人为了看用法跑了 `node src\publisher\index.js --help`。
       * 当时这个文件的 argv 解析里还没有 help 分支 → 未识别参数被静默忽略 → 走到下面
       * 原来那段"退回配置里第一个环境" → 选中 TK01 → 把本该发 TK03 的 pm_1216
       * 传进了 TK01 的号（停在「等待检查完成」，没点 Post，所以零损失，纯属运气）。
       *
       * 更早的同一类事故：`--all` 不带 --env 时把所有待发内容都发到第一个环境，
       * 一次就把多个号的内容全塞进一个号。
       *
       * 为什么不能靠猜：内容属于哪个账号，只有**调用方**知道（--env / --account）。
       * 本命令只有 output 目录里的一堆会话，会话里也不记目标环境；凭"第一个可用环境"
       * 推断没有任何依据，猜错就是把 A 号的内容发到 B 号，而且点了 Post 就收不回来。
       * 宁可这一轮不发（退出码 1，调用方能看见），也不要静默发错号。
       */
      if (!options.envId) {
        console.error('\n❌ 没指定 --env / --account：不知道这些内容该发到哪个账号，本轮不执行。');
        console.error('   内容属于哪个号只有调用方知道，猜错就是发错号，而且点了 Post 收不回来。');
        console.error('   正确写法：node src\\publisher\\index.js --env TK03 --max 1');
        console.error('   只想看用法：node src\\publisher\\index.js --help\n');
        process.exit(1);
      }
      options.apiKey = cfg.bitApiKey || '';
    } catch (_) {}
  }

  publishAll(options).then(r => {
    console.log(`\n✅ 发布器完成 (${r.published}/${r.total})${r.unconfirmed ? ` 未确认 ${r.unconfirmed}` : ''}`);
    // 退出码：0 = 全部确认成功；1 = 有失败；3 = 只有"点了发布但未确认"
    // （调度器见到 3 不重试、也不记成功 —— 与采集器的"数据不足=2"同一套约定）
    let code = 0;
    if (r.failed > 0) code = 1;
    else if (r.unconfirmed > 0) code = 3;
    process.exit(code);
  }).catch(err => {
    console.error('\n❌ 发布器失败:', err);
    process.exit(1);
  });
}
