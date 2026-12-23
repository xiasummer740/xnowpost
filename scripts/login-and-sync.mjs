/**
 * 登录并顺手抓资料 —— **不关浏览器**（2026-11-15 祥哥要求）
 *
 * 祥哥原话：
 *   「登录按钮打开环境后，后台每 5 秒查一次登录态，检测到登录成功
 *     → 在同一个浏览器里静默抓资料 → 关环境。
 *     比方说再执行发布 或者养号 采集任务的时候 **你不能关呀**」
 *
 * 所以最终行为是：
 *   ① 打开环境（visible，用户要登录）
 *   ② 导航到该平台的**登录后首页**
 *   ③ 每 5 秒查一次登录态（读本地 cookie 库，不碰页面，很轻）
 *   ④ 检测到登录成功 → **在同一个浏览器里**抓资料（不新开窗口）
 *   ⑤ **窗口保持开启**（`--keep-open`，默认开）—— 用户接下来可能直接跑
 *      发布/养号/采集，关掉就要重开等 30 秒，纯浪费
 *
 * 用法：
 *   node scripts/login-and-sync.mjs --env YT01
 *   node scripts/login-and-sync.mjs --env YT01 --timeout 600       # 最多等 10 分钟
 *   node scripts/login-and-sync.mjs --env YT01 --close-after-sync  # 抓完就关（不要开）
 *
 * 输出是给人看的：每步一行，退出码 0=已登录且抓到，2=超时未登录，1=出错。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openFoxPage, closeFoxPage } from '../src/collector/foxpw.js';
import { resolveDataDir } from '../src/paths.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = resolveDataDir();
const CONFIG_FILE = path.join(DATA_DIR, 'config', 'user.json');
const PROFILES_FILE = path.join(DATA_DIR, 'data', 'account-profiles.json');
const API = process.env.FOXPROFILE_API || '';

const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const valOf = (f, def = '') => {
  const i = argv.indexOf(f);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : def;
};

const ENV = valOf('--env', '');
const PLATFORM = valOf('--platform', '');          // 不传就查配置
const TIMEOUT_SEC = Number(valOf('--timeout', '900')) || 900;
const POLL_MS = 5000;
const CLOSE_AFTER_SYNC = has('--close-after-sync'); // 默认**不关**

/** 每个平台登录后的首页（登录成功后应该能停在这里） */
const HOME = {
  youtube: 'https://studio.youtube.com/?hl=zh-CN',
  tiktok: 'https://www.tiktok.com/tiktokstudio?lang=zh-Hans',
  instagram: 'https://www.instagram.com/?hl=zh-cn',
  facebook: 'https://www.facebook.com/',
  x: 'https://x.com/home',
  xiaohongshu: 'https://creator.xiaohongshu.com/',
};

/** 每平台"已登录"的判据（在页面里跑，只看 URL 和几个标志元素） */
const LOGGED_IN_PROBE = {
  youtube: () => {
    const u = location.href;
    if (/accounts\.google\.com|signin/i.test(u)) return false;
    // 登录后 Studio 一定有「创建」按钮或频道头像
    return !!(document.querySelector('#create-icon, ytcp-button#create-icon, ytcp-profile-avatar, #avatar-btn'));
  },
  tiktok: () => /tiktokstudio|upload/i.test(location.href) && !/login/i.test(location.href),
  instagram: () => !/accounts\/login/i.test(location.href) && !!document.querySelector('nav'),
  facebook: () => !/login/i.test(location.href),
  x: () => !/i\/flow\/login|login/i.test(location.href),
  xiaohongshu: () => !/login/i.test(location.href),
};

function readJson(f, fallback) {
  try { return JSON.parse(fs.readFileSync(f, 'utf-8')); } catch { return fallback; }
}
function log(m) { console.log(m); }

/** 从 Studio 首页文本解析三个数（和 yt-profile-sync.mjs 同一套口径） */
function parseCount(raw) {
  const s = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!s) return null;
  const cn = s.match(/^([\d.,]+)\s*(万|亿)/);
  if (cn) {
    const n = Number(String(cn[1]).replace(/,/g, ''));
    return Number.isFinite(n) ? Math.round(n * (cn[2] === '亿' ? 1e8 : 1e4)) : null;
  }
  const m = s.match(/^([\d.,]+)\s*([KMB])?/i);
  if (!m) return null;
  const n = Number(String(m[1]).replace(/,/g, ''));
  if (!Number.isFinite(n)) return null;
  const u = (m[2] || '').toUpperCase();
  return Math.round(n * (u === 'B' ? 1e9 : u === 'M' ? 1e6 : u === 'K' ? 1e3 : 1));
}

function extractYouTube(text) {
  const lines = String(text || '').split('\n').map((l) => l.trim()).filter(Boolean);
  const labels = [
    ['subscribers', /^(Subscribers?|订阅者|订阅人数|当前订阅人数|订阅总数)$/i],
    ['views', /^(Views?|Video views?|观看次数|总观看次数|观看)$/i],
    ['videos', /^(Videos?|视频数|视频|已发布视频)$/i],
  ];
  const keyOf = (s) => {
    const t = String(s || '').trim();
    if (!t) return '';
    const hit = labels.find(([, p]) => p.test(t));
    return hit ? hit[0] : '';
  };
  const out = {};
  for (let i = 0; i < lines.length; i++) {
    const n = parseCount(lines[i]);
    if (n == null) continue;
    const prevKey = keyOf(lines[i - 1]);
    const nextKey = keyOf(lines[i + 1]);
    if (prevKey && out[prevKey] === undefined) { out[prevKey] = n; continue; }
    const prevLine = lines[i - 1];
    if (prevLine !== undefined && parseCount(prevLine) == null && !prevKey) continue;
    if (nextKey && out[nextKey] === undefined) out[nextKey] = n;
  }
  return out;
}

async function main() {
  if (!ENV) {
    log('❌ 需要 --env（例如 --env YT01）');
    process.exit(1);
  }
  const cfg = readJson(CONFIG_FILE, {});
  const accounts = Array.isArray(cfg.accounts) ? cfg.accounts : [];
  const acc = accounts.find((a) => [a.bitEnvId, a.browserEnv, a.name]
    .filter(Boolean).some((x) => String(x).toUpperCase() === ENV.toUpperCase())) || {};
  const platform = String(PLATFORM || acc.platform || 'tiktok').toLowerCase();
  const home = HOME[platform] || HOME.tiktok;
  const probe = LOGGED_IN_PROBE[platform] || LOGGED_IN_PROBE.tiktok;

  log(`\n──── ${ENV}（${platform}）登录并抓资料 ────`);
  let page = null;
  let loggedIn = false;

  try {
    // ① 打开环境（**visible**：用户要看着登录）
    const opened = await openFoxPage(ENV, API, { visible: true });
    page = opened.page;
    log(`  ① 环境已打开`);

    // ② 导航到登录后首页
    await page.goto(home, { waitUntil: 'domcontentloaded', timeout: 45000 })
      .catch((e) => log(`  ⚠️ 首页加载超时（继续）: ${String(e.message || e).split('\n')[0]}`));
    await page.waitForTimeout(4000);
    log(`  ② 已导航到 ${home}`);

    // ③ 轮询登录态
    log(`  ③ 等你在浏览器里登录（每 ${POLL_MS / 1000} 秒查一次，最多 ${Math.round(TIMEOUT_SEC / 60)} 分钟）...`);
    const t0 = Date.now();
    let lastHint = 0;
    while (Date.now() - t0 < TIMEOUT_SEC * 1000) {
      const ok = await page.evaluate(probe).catch(() => false);
      if (ok) { loggedIn = true; break; }
      const waited = Math.round((Date.now() - t0) / 1000);
      if (waited - lastHint >= 30) {
        lastHint = waited;
        log(`     …还在等（已 ${waited} 秒）—— 请在浏览器窗口里完成登录`);
      }
      await page.waitForTimeout(POLL_MS);
    }

    if (!loggedIn) {
      log(`  ⏱️ 等了 ${Math.round(TIMEOUT_SEC / 60)} 分钟还没检测到登录 —— 窗口留着，你继续操作`);
      log(`     （退出码 2，前端会提示"未检测到登录"）`);
      process.exitCode = 2;
      return;   // finally 里**不关**窗口
    }

    log(`  ④ 检测到登录成功（约 ${Math.round((Date.now() - t0) / 1000)} 秒）`);

    // ④ 同一个浏览器里抓资料
    let nums = {};
    let avatarUrl = '';
    if (platform === 'youtube') {
      await page.goto(home, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
      await page.waitForTimeout(6000);
      const text = await page.evaluate(() => document.body.innerText || '').catch(() => '');
      nums = extractYouTube(text);
      avatarUrl = await page.evaluate(() => {
        const img = document.querySelector('ytcp-profile-avatar img, #avatar-btn img, img#img');
        return img ? img.src : '';
      }).catch(() => '');
    } else {
      // 其它平台先只记"已登录"，资料交给各自的 profile-sync 脚本
      log(`  ℹ️ ${platform} 的资料解析还没接进这里，跳过后面的写文件`);
    }

    if (Object.keys(nums).length) {
      const profiles = readJson(PROFILES_FILE, {});
      profiles[ENV] = {
        ...(profiles[ENV] || {}),
        env: ENV,
        platform,
        username: String(acc.username || profiles[ENV]?.username || ''),
        nickname: String(profiles[ENV]?.nickname || ''),
        followers: nums.subscribers ?? profiles[ENV]?.followers ?? null,
        following: profiles[ENV]?.following ?? null,
        total_likes: profiles[ENV]?.total_likes ?? null,
        views: nums.views ?? profiles[ENV]?.views ?? null,
        videos: nums.videos ?? profiles[ENV]?.videos ?? null,
        avatarUrl: avatarUrl || profiles[ENV]?.avatarUrl || '',
        fetchedAt: new Date().toISOString(),
      };
      try {
        fs.mkdirSync(path.dirname(PROFILES_FILE), { recursive: true });
        fs.writeFileSync(PROFILES_FILE, JSON.stringify(profiles, null, 2), 'utf-8');
        log(`  ⑤ 资料已写入：订阅 ${nums.subscribers ?? '—'} · 观看 ${nums.views ?? '—'} · 视频 ${nums.videos ?? '—'}`);
      } catch (e) {
        log(`  ⚠️ 写 account-profiles.json 失败: ${e.message}`);
      }
    }

    /**
     * ⑤ 顺手采一次数据（2026-12-10 老板口径：「账号登陆后…都会完成采集动作吗」）。
     *
     * 为什么插在这里：窗口本来就已经开着、登录态刚验过，导航一次就能把
     * 粉丝/播放/点赞抓进 `daily_stats`，比事后再单开一个采集闹钟省 30~60 秒。
     *
     * ⚠️ 不能放 finally：`processed / catch` 分支无论如何都会走到 finally，
     * 那等于「登录失败也采集」——页面还在登录页，采到的只会是 0 或空。
     * 本脚本的 finally 又特意不关窗口，所以这里也不需要它收尾。
     */
    try {
      const { collectAndLog } = await import('../src/collector/quick.js');
      await collectAndLog(page, log, { env: ENV });
    } catch (e) {
      // 采集失败绝不能把「登录成功」这个结果弄丢
      log(`  ⚠️ 顺手采数跳过（不影响登录结果）：${String(e.message || e).slice(0, 120)}`);
    }

    // ⑤ 登录态写回配置（后面发布/养号要靠它判断）
    try {
      const fresh = readJson(CONFIG_FILE, {});
      const list = Array.isArray(fresh.accounts) ? fresh.accounts : [];
      const hit = list.find((a) => [a.bitEnvId, a.browserEnv, a.name]
        .filter(Boolean).some((x) => String(x).toUpperCase() === ENV.toUpperCase()));
      if (hit && !hit.loggedInAt) {
        hit.loggedInAt = new Date().toISOString();
        fs.writeFileSync(CONFIG_FILE, JSON.stringify(fresh, null, 2), 'utf-8');
      }
    } catch { /* 写不进去不影响 */ }

    if (CLOSE_AFTER_SYNC) {
      log('  ⑥ --close-after-sync：按参数关闭环境');
      try { await closeFoxPage(ENV, API); } catch { /* ignore */ }
      page = null;
    } else {
      log('  ⑥ **窗口保持开启** —— 接下来可以直接跑发布/养号/采集，不用重开环境');
    }
  } catch (e) {
    log(`  ❌ ${String(e.message || e).split('\n')[0]}`);
    process.exitCode = 1;
  } finally {
    // ⚠️ 默认**不关**：祥哥「再执行发布或者养号采集任务的时候你不能关呀」
    if (page && CLOSE_AFTER_SYNC) {
      try { await closeFoxPage(ENV, API); } catch { /* ignore */ }
    }
  }
}

const isMain = process.argv[1] && process.argv[1].includes('login-and-sync');
if (isMain) {
  main().catch((e) => {
    console.error('\n❌ 登录任务异常:', e && e.stack ? e.stack : e);
    process.exit(1);
  });
}
