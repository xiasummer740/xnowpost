import 'dotenv/config';
import fs from 'fs-extra';
import { dataPath, resolveDataDir } from '../paths.js';
// 凭据加密（2026-12-01）：读取自动兼容明文/密文；本进程只读不写
import { readSecureJson } from '../secure-store.js';
import { writeJsonAtomicSync } from '../fs-atomic.js';
import { todayStr } from '../organizer.js';
import { openBitProfile, closeBitProfile, closeAllBitProfiles, connectBrowser, closeBrowser } from './browser.js';
import { openFoxProfile, closeFoxProfile, closeAllFoxProfiles } from './foxprofile.js';
import { normalizeResult, resolveUsername } from './result.js';
import { scrapeTikTok } from './scrapers/tiktok.js';
import { scrapeXiaohongshu } from './scrapers/xiaohongshu.js';
import { scrapeFacebook } from './scrapers/facebook.js';
import { scrapeInstagram } from './scrapers/instagram.js';
import { scrapeYouTube } from './scrapers/youtube.js';
import { scrapeX } from './scrapers/x.js';
import { generateDailyReport } from '../analyzer/daily.js';
import { openDB, ensureDB } from '../db.js';

// 数据目录统一走 paths.js 这个唯一入口（安装版 = %APPDATA%/xnowpost）
const DB_PATH = dataPath('data', 'analytics.db');
const CONFIG_PATH = dataPath('config', 'user.json');
const ACCOUNT_META_PATH = dataPath('data', 'account-meta.json');
const COLLECT_META_PATH = dataPath('data', 'collect-meta.json');

const SCRAPERS = {
  tiktok: scrapeTikTok,
  xiaohongshu: scrapeXiaohongshu,
  facebook: scrapeFacebook,
  instagram: scrapeInstagram,
  youtube: scrapeYouTube,
  x: scrapeX,
};

const PROFILE_URL_BUILDERS = {
  tiktok: (u) => `https://www.tiktok.com/${u}`,
  instagram: (u) => `https://www.instagram.com/${encodeURIComponent(u)}/`,
  youtube: (u) => `https://www.youtube.com/@${encodeURIComponent(u)}`,
  x: (u) => `https://x.com/${encodeURIComponent(u)}`,
  facebook: (u) => `https://www.facebook.com/${encodeURIComponent(u)}`,
  xiaohongshu: (u) => `https://www.xiaohongshu.com/user/profile/${encodeURIComponent(u)}`,
};

/** 保存/更新账号元数据（用户名、主页链接等） */
function saveAccountMeta(account, platform, username) {
  try {
    let meta = {};
    if (fs.existsSync(ACCOUNT_META_PATH)) meta = fs.readJsonSync(ACCOUNT_META_PATH);
    // 主页链接按平台拼（2026-11-12 加 Ins：以前只有 tiktok 分支，其它平台点「主页」没反应）
    const clean = String(username || '').replace(/^@/, '').trim();
    const build = PROFILE_URL_BUILDERS[platform];
    const profileUrl = clean && build ? build(clean) : '';
    meta[account] = { platform, username, profileUrl, updatedAt: new Date().toISOString() };
    writeJsonAtomicSync(ACCOUNT_META_PATH, meta, 2);   // 原子写，避免半截 JSON
  } catch (e) {
    console.warn(`  ⚠️ 保存账号元数据失败: ${e.message}`);
  }
}

/** 将用户名写回 user.json 配置，日报直接从配置读取无需手动填写 */
function saveUsernameToConfig(account, username) {
  try {
    if (!fs.existsSync(CONFIG_PATH)) return;
    const cfg = fs.readJsonSync(CONFIG_PATH);
    const acc = cfg.accounts?.find(a => a.name === account);
    if (acc && acc.username !== username) {
      acc.username = username;
      writeJsonAtomicSync(CONFIG_PATH, cfg, 2);        // 用户配置也必须原子写
      console.log(`  ✅ 已保存用户名 ${username} 到配置`);
    }
  } catch (e) {
    console.warn(`  ⚠️ 保存用户名到配置失败: ${e.message}`);
  }
}

function loadAccounts() {
  try {
    if (fs.existsSync(CONFIG_PATH)) {
      const cfg = fs.readJsonSync(CONFIG_PATH);
      return cfg.accounts || [];
    }
  } catch (_) {}
  return [];
}

async function saveStats(db, account, platform, date, stats) {
  const sql = 'INSERT OR REPLACE INTO daily_stats (date, account, platform, metric, value) VALUES (?, ?, ?, ?, ?)';
  db.transaction(() => {
    for (const [metric, value] of Object.entries(stats)) {
      if (typeof value === 'number' && Number.isFinite(value)) {
        db.run(sql, [date, account, platform, metric, value]);
      }
    }
  });
}


export async function collectAll(filterAccounts = null, opts = {}) {
  const filterPlatform = String(opts.platform || '').trim().toLowerCase();
  // 本地日期（原来用 toISOString() 是 UTC，北京时间 00:00–08:00 会记成"昨天"，与日报查询错位）
  const date = todayStr();
  await ensureDB(DB_PATH);

  // 读取浏览器引擎配置
  //   browserType = 'FoxProfile'（默认，浏览器内核浏览器）
  //               = 'bitbrowser'（旧的比特浏览器，保留兼容）
  let bitApiKey = '';
  let engine = 'FoxProfile';
  let foxApi = '';
  try {
    if (fs.existsSync(CONFIG_PATH)) {
      const cfg = fs.readJsonSync(CONFIG_PATH);
      bitApiKey = cfg.bitApiKey || '';
      if (cfg.browserType === 'bitbrowser') engine = 'bitbrowser';
      foxApi = cfg.foxApiBase || '';
    }
  } catch (_) {}

  const useFox = engine === 'FoxProfile';
  console.log(`🧩 浏览器引擎: ${useFox ? '浏览器内核浏览器' : '比特浏览器'}`);

  // 采集前清理所有残留窗口，防止堆积
  console.log('🧹 清理残留浏览器窗口...');
  if (useFox) await closeAllFoxProfiles(foxApi);
  else await closeAllBitProfiles(bitApiKey);

  let accounts = loadAccounts();
  // 过滤指定账号
  // ⚠️ 要记下"这是不是只采了一部分号"（2026-11-07）：
  // 日报页顶部的「采集完成 10/11 个账号」读的是当天**最后一轮**证据，
  // 而单号重采也会写一份证据。如果那份不区分，重采完 02 号，页头就会变成
  // 「采集完成 1/1 个账号」—— 看起来像当天只采了一个号，属于新的误导。
  // 所以部分采集的证据单独命名（collect-HHMM-single.json），readCollectEvidence 不认它。
  /**
   * `totalEnabled` 是"全量"的基数 —— **必须按本次采集的平台算**（2026-11-14 修）。
   *
   * 踩的坑：配置里有 19 个号（11 TikTok + 8 Ins），定时任务 06:00 只采 11 个 TikTok 号，
   * 于是 `11 < 19` 被判成"部分采集"（scoped=true）→ **永远不写 collect-meta.json**
   * → 日报页永远停在最后一次"非 scoped"的日期（实测卡在 11/12，而库里今天有 56 条）。
   *
   * 对那个平台来说 11 个就是全部，就该写戳。所以平台过滤后要重算基数。
   */
  let totalEnabled = accounts.length;
  let scoped = false;
  // 平台过滤（2026-11-13）：一个采集任务只管一个平台
  if (filterPlatform) {
    const before = accounts.length;
    accounts = accounts.filter(a => String(a.platform || 'tiktok').toLowerCase() === filterPlatform);
    console.log(`📋 只采 ${filterPlatform} 平台：${before} → ${accounts.length} 个账号`);
    if (!accounts.length) {
      // 不能 `return`：一律 return 会让退出码是 0，调度器/手动采集都记「✅ 完成」，
      // 而实际上一个号都没采（2026-11-29 修）。配置指错了平台是要人改的事，
      // 重试没有任何意义 —— 单独用退出码 5 表示「没有可采的账号」，调度器不重试。
      const err = new Error(`配置里没有 ${filterPlatform} 平台的账号（这个任务指向了一个没有账号的平台，请先加号或改任务的平台）`);
      err.noAccounts = true;
      throw err;
    }
    // 该平台的号全采 → 算全量（写 collect-meta），不再一律 scoped
    totalEnabled = accounts.length;
    scoped = false;
  }
  if (filterAccounts && filterAccounts.length > 0) {
    accounts = accounts.filter(a => filterAccounts.includes(a.name));
    if (accounts.length === 0) {
      // 同上：静默 return 会被记成成功，而实际什么都没采
      const err = new Error(`没有匹配的账号（指定了 ${filterAccounts.join(',')}，配置里找不到），检查账号名称是否正确`);
      err.noAccounts = true;
      throw err;
    }
    scoped = accounts.length < totalEnabled;
    console.log(`📋 将采集 ${accounts.length}/${totalEnabled} 个账号: ${accounts.map(a => a.name).join(', ')}${scoped ? '（部分采集）' : ''}`);
  }

  if (accounts.length === 0) {
    console.log('⚠️ 未配置账号，请在配置页添加账号');
    console.log('   或者使用旧版 CDP 模式...');
    // 旧模式兼容：直接连 CDP
    await collectLegacy(date);
    return;
  }

  const allResults = [];
  const failures = [];
  let insufficientCount = 0;   // 分析页只给「--」且什么都没拿到
  let partialCount = 0;        // 分析页只给「--」，但主页读到了粉丝/关注/获赞
  // 本地已有的用户名（Studio 分析页不给 @handle，靠这个兜底）
  let envAccounts = {};
  try {
    const p = dataPath('data', 'env-accounts.json');
    envAccounts = readSecureJson(p, {}, { dataDir: resolveDataDir() }) || {};
  } catch (_) {}
  // 整个采集过程共用一个连接：每个账号采集完立刻原子落盘（db.persist）
  const db = await openDB(DB_PATH);

  try {
    for (const acc of accounts) {
      console.log(`\n📊 采集账号: ${acc.name} (${acc.platform})`);

      // 环境标识：浏览器内核用环境名（如 TK01），比特用 32 位环境 ID
      const envId = String(acc.browserEnv || acc.bitEnvId || '').trim();
      if (!envId) {
        console.log(`  ⚠️ 跳过账号 ${acc.name}（未配置浏览器环境）`);
        failures.push({ account: acc.name, platform: acc.platform, reason: '未配置浏览器环境' });
        continue;
      }

      let opened = null;
      try {
        opened = useFox
          ? await openFoxProfile(envId, foxApi, { minimize: true })   // 采集只读，窗口缩到任务栏
          : await openBitProfile(envId, bitApiKey);
      } catch (e) {
        console.log(`  ⚠️ 跳过账号 ${acc.name}（${e.message}）`);
        failures.push({ account: acc.name, platform: acc.platform, reason: e.message });
        continue;
      }
      if (!opened) {
        console.log(`  ⚠️ 跳过账号 ${acc.name}（浏览器环境打开失败）`);
        failures.push({ account: acc.name, platform: acc.platform, reason: '浏览器环境打开失败' });
        continue;
      }

      const { context } = opened;
      const fn = SCRAPERS[acc.platform];
      if (!fn) {
        console.log(`  ⚠️ 不支持的平台: ${acc.platform}`);
        if (useFox) await closeFoxProfile(envId, foxApi);
        else await closeBitProfile(envId, bitApiKey);
        continue;
      }

      let page = null;
      try {
        page = await context.newPage();
        console.log(`  📡 ${acc.platform}: 开始采集...`);
        // ⚠️ 进采集器**之前**就要把已知用户名带上（2026-11-07）。
        // TikTok 的 Studio 分析页不显示 @handle，`pickAtUsername` 常常抓空；
        // 而分析页跑完还要顺路读主页资料卡（粉丝/关注/获赞）—— 主页地址就是靠这个 handle 拼的。
        // 以前只传 acc.username（配置里没填就是空串），于是：
        //   handle 空 → scrapers/tiktok.js 里 `username ? scrapeProfileCounts(...) : null` → 主页整段跳过
        //   → 这个号只入库分析页 5 项，粉丝/关注/获赞 全是「—」。
        // 现场证据：output/2026-11-07/collect-1106.json 的 11 号正是这一种。
        // 现在把 env-accounts.json / 配置里的用户名提前解析出来一起传下去。
        const knownUser = resolveUsername('', envAccounts, accounts, envId, acc.name);
        const result = await fn(page, { account: acc.name, username: knownUser || acc.username || '' });
        const { stats, username, insufficient, partial, missing } = normalizeResult(result);
        // 页面抓不到用户名就用本地已有的（env-accounts.json > 配置 accounts[].username）
        const finalUsername = resolveUsername(username, envAccounts, accounts, envId, acc.name);

        // 保存用户名（写两份：元数据文件 + user.json 配置，日报直接从配置读取）
        if (finalUsername) {
          saveAccountMeta(acc.name, acc.platform, finalUsername);
          saveUsernameToConfig(acc.name, finalUsername);
        }

        if (stats) {
          await saveStats(db, acc.name, acc.platform, date, stats);
          db.persist();   // 原子写：进程被杀也不会把整个历史库截断
          allResults.push({ account: acc.name, platform: acc.platform, stats, username: finalUsername, missing });
          console.log(`  ✅ ${acc.name}: ${JSON.stringify(stats)}${finalUsername ? ' (@' + finalUsername + ')' : ''}`);
          if (partial) {
            partialCount++;
            // 别只说"只拿到主页数字"：现在能精确说出缺哪几项（2026-11-07）
            console.log(`  ⚠️ ${acc.name}: 这一轮没采全，缺 ${missing.length} 项：${missing.join(', ') || '未知'}`);
          }
        } else if (insufficient) {
          insufficientCount++;
          console.log(`  ℹ️ ${acc.name}: 数据不足（TikTok 只给「--」占位，不是页面结构问题）`);
          failures.push({ account: acc.name, platform: acc.platform, reason: '数据不足（页面显示 --）', insufficient: true });
        } else {
          console.log(`  ⚠️ ${acc.name}: 无数据（未登录或页面结构变化，详见上方日志）`);
          failures.push({ account: acc.name, platform: acc.platform, reason: '未解析到指标' });
        }
      } catch (err) {
        console.error(`  ❌ ${acc.name}: ${err.message}`);
        failures.push({ account: acc.name, platform: acc.platform, reason: err.message });
      } finally {
        // 2026-12-02 审查 P2-13：page.close() 原来写在 try 末尾，抓取函数一抛错就跳过，
        // 这个号的标签页会一直留在 context 里（继续截图/写日志），11 个号连着跑越跑越卡。
        // 现在统一在 finally 关，成功失败都关得掉；关不掉也不许盖住真正的错误。
        if (page) await page.close().catch(() => {});
        // 无论成功失败都要关闭浏览器窗口，防止堆积
        if (useFox) await closeFoxProfile(envId, foxApi);
        else await closeBitProfile(envId, bitApiKey);
      }
    }

    // 采集证据：每轮都留一份（很小的 JSON），失败/数据不足时靠它复盘，界面也读它
    // 为什么要有：以前"什么都没采到"只体现在 stdout 里（调度器用 spawnSync，退出才回放），
    // 用户看到的却是界面上的「今天已采集」+ ✅ 完成。
    try {
      const evidence = {
        date,
        at: new Date().toISOString(),
        atLocal: new Date().toLocaleString('zh-CN', { hour12: false }),
        ok: allResults.length > 0,
        total: accounts.length,
        // scoped=true 表示这一轮只采了部分账号（单号重采 / 手动勾了几个），
        // 别让它在日报页头部冒充"当天全量那轮"
        scoped,
        totalEnabled,
        collected: allResults.length,
        /**
         * insufficient 只算「真的数据不足」（分析页全是 --、一个数字都没拿到）。
         * 2026-11-29 修：旧写法写成 `insufficientCount + partialCount`，把
         * "拿到主页粉丝/关注/获赞、只缺播放点赞评论" 的号也算成数据不足 →
         * 日报页会用「TikTok 只返回 -- 占位」去解释一个其实已经拿到数据的号。
         * 两者含义不同，界面文案也不同，所以分开存。
         */
        insufficient: insufficientCount,
        notFull: insufficientCount + partialCount,
        partial: partialCount,
        accounts: allResults.map((r) => ({
          account: r.account,
          platform: r.platform,
          metrics: Object.keys(r.stats).length,
          // 缺哪几项写进证据：界面和复盘都要靠它，不能只有个 metrics 计数
          missing: Array.isArray(r.missing) ? r.missing : [],
        })),
        failures,
      };
      const stamp = new Date().toTimeString().slice(0, 5).replace(':', '');
      // 部分采集单独命名：readCollectEvidence 只认 collect-HHMM.json（全量轮次）
      writeJsonAtomicSync(dataPath('output', date, `collect-${stamp}${scoped ? '-single' : ''}.json`), evidence, 2);
    } catch (e) {
      console.warn(`  ⚠️ 保存采集证据失败: ${e.message}`);
    }

    // 保存采集时间戳 —— **只有真的采到数据才写**
    // 否则界面会拿今天的时间戳去配一页空白/旧数据，等于骗人（2026-10-19 事故）
    //
    // ⚠️ 部分采集（单号重采）不写这个戳（2026-11-07）：
    // 它记的是"今天这一轮全量采集采到了几个号"，被 1 个号的重采覆盖成 `accounts: 1`，
    // 日报页头和 Dashboard 的采集概览就会说"今天只采了 1 个账号"。
    // 单号的结果已经落在 collect-HHMM-single.json，界面按号读得到，不需要动这个全局戳。
    if (allResults.length > 0 && !scoped) {
      try {
        writeJsonAtomicSync(COLLECT_META_PATH, {
          date,
          collectedAt: new Date().toISOString(),
          collectedAtLocal: new Date().toLocaleString('zh-CN', { hour12: false }),
          accounts: allResults.length,
        }, 2);
      } catch (e) {
        console.warn(`  ⚠️ 保存采集时间戳失败: ${e.message}`);
      }
    } else if (allResults.length > 0) {
      // 部分采集：数据已入库，只是不动"今天全量那轮"的戳。别让日志说成"没数据"
      console.log(`  ℹ️ 部分采集（${allResults.length} 个号）已入库，不覆盖「今天已采集」的时间戳`);
    } else {
      console.log('  ⚠️ 本轮没有任何数据入库，不更新「已采集」时间戳');
    }

    // 生成日报：必须把 db 传进去，否则"环比 ↑↓"永远是死代码（查询不到昨天的数据）
    if (allResults.length > 0) {
      await generateDailyReport(date, allResults, db);
    }
  } finally {
    db.close();
  }

  if (failures.length > 0) {
    console.log(`\n⚠️ ${failures.length} 个账号采集失败：${failures.map(f => `${f.account}(${f.reason})`).join('; ')}`);
    if (insufficientCount > 0) {
      console.log(`   ℹ️ 其中 ${insufficientCount} 个号是「数据不足」：Studio 分析页指标显示为「--」，`);
      console.log('     意思是这些号还没有可统计的播放/粉丝数据（不是采集器选错地方）。');
    }
  }
  if (partialCount > 0) {
    // 逐号列出缺了哪几项：只说"N 个号只拿到主页数字"会让人以为缺的永远是播放/点赞/评论，
    // 实际 2026-11-07 那轮里有号是反过来（分析页拿到了、主页三项全丢）。
    console.log(`\n⚠️ ${partialCount}/${allResults.length} 个号这一轮没采全（数据已入库，缺的项空着）：`);
    for (const r of allResults) {
      if (!Array.isArray(r.missing) || r.missing.length === 0) continue;
      console.log(`   ${r.account}: 缺 ${r.missing.length} 项 → ${r.missing.join(', ')}`);
    }
    console.log('   缺项会留空（界面上显示「—」），下次采集自动补；要立刻补就单独重采这个号。');
  }
  // 全军覆没时必须非零退出，否则调度器会把"什么都没采到"记成 ✅ 完成
  if (allResults.length === 0 && failures.length > 0) {
    const allInsufficient = insufficientCount === failures.length;
    const why = allInsufficient
      ? `全部 ${failures.length} 个账号数据不足（TikTok 分析页只给「--」占位），未获得任何数据`
      : `全部 ${failures.length} 个账号采集失败，未获得任何数据`;
    const err = new Error(why);
    // 退出码 2 = 纯"数据不足"：重试没有意义（等数据长出来才有用），调度器据此不重试
    err.insufficient = allInsufficient;
    throw err;
  }

  console.log(`\n✅ 数据采集完成（${allResults.length}/${accounts.length} 个账号有数据）`);
}

/**
 * 旧版 CDP 直连（兼容无账号配置）
 */
async function collectLegacy(date) {
  const db = await openDB(DB_PATH);
  const result = await connectBrowser();
  if (!result) {
    console.log('❌ 无法连接浏览器，跳过');
    db.close();
    return;
  }

  const { context } = result;
  const results = [];
  const failed = [];

  try {
    for (const [name, fn] of Object.entries(SCRAPERS)) {
      let page = null;
      try {
        page = await context.newPage();
        console.log(`  📡 ${name}: 开始采集...`);
        const { stats } = normalizeResult(await fn(page, { account: 'default', username: '' }));
        if (stats) {
          await saveStats(db, 'default', name, date, stats);
          results.push({ account: 'default', platform: name, stats });
          console.log(`  ✅ ${name}: ${JSON.stringify(stats)}`);
        } else {
          console.log(`  ⚠️ ${name}: 无数据`);
          failed.push(name);
        }
      } catch (err) {
        console.error(`  ❌ ${name}: ${err.message}`);
        failed.push(name);
      } finally {
        // 同 P2-13：失败也要关标签页
        if (page) await page.close().catch(() => {});
      }
    }

    if (results.length > 0) {
      db.persist();
      await generateDailyReport(date, results, db);
    }
  } finally {
    await closeBrowser();
    db.close();
  }

  if (failed.length) console.log(`  ⚠️ 失败/无数据的平台: ${failed.join(', ')}`);
}

// 直接运行时
const isMain = process.argv[1] && (
  process.argv[1].includes('collector') ||
  process.argv[1].includes('index.js')
);

if (isMain && !process.argv[1].includes('src/index.js')) {
  // 解析 --accounts 参数：只采集指定的账号
  const accIdx = process.argv.indexOf('--accounts');
  const filterAccounts = accIdx > -1 && accIdx + 1 < process.argv.length
    ? process.argv[accIdx + 1].split(',').map(s => s.trim()).filter(Boolean)
    : null;

  /**
   * --platform：只采这个平台的号（2026-11-13 平台隔离）。
   * 不传 = 老行为（采全部）。采集器内部本来就按每个账号自己的 platform 选 scraper，
   * 这个参数只是让"一个定时任务只管一个平台"这件事能落到实处。
   */
  const platIdx = process.argv.indexOf('--platform');
  const filterPlatform = platIdx > -1 && platIdx + 1 < process.argv.length
    ? String(process.argv[platIdx + 1]).trim().toLowerCase()
    : '';

  if (filterAccounts) console.log(`📋 过滤账号: ${filterAccounts.join(', ')}`);
  if (filterPlatform) console.log(`📋 过滤平台: ${filterPlatform}`);

  collectAll(filterAccounts, { platform: filterPlatform }).then(async () => {
    // ⚠️ 别在 collectAll 一 resolve 就 process.exit()：2026-10-20 10:00 那轮采完 10 个号、
    // 证据已写成 ok/10/10，退出时却撞上 libuv
    // `Assertion failed: !(handle->flags & UV_HANDLE_CLOSING)`（退出码 0xC0000409），
    // 调度器据此判失败重试了 3 次、白跑 25 分钟。根因是强制退出时还有 handle 在关闭中。
    // 现在先把退出码挂上，给事件循环 1.5 秒把手柄关干净，再显式退出。
    process.exitCode = 0;
    await new Promise((r) => setTimeout(r, 1500));
    process.exit(0);
  }).catch(err => {
    console.error('\n❌ 采集失败:', err.message || err);
    // 退出码 2 = 只是"数据不足"（页面全是 -- 占位）：调度器据此不重试、不当成偶发故障
    // 退出码 5 = "没有可采的账号"（平台没配号 / 指定的号不存在）：重试也没用，等配置改
    process.exitCode = err && err.insufficient ? 2 : err && err.noAccounts ? 5 : 1;
    setTimeout(() => process.exit(process.exitCode), 800);
  });
}
