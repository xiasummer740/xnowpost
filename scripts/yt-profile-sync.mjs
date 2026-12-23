/**
 * YouTube 抓资料 —— 打开 YouTube Studio 读订阅者/观看/视频数，写 account-profiles.json
 *
 * 为什么需要它（2026-11-15）：`accounts:profileSync` 的分派原来是
 *   `platform === 'instagram' ? 'ins-profile-sync.mjs' : 'tk-profile-sync.mjs'`
 * —— **YouTube 落到 TikTok 脚本**，它去开 `tiktok.com/@handle`，
 * 而 YT01 根本没登录 TikTok → 抓资料必然失败。
 *
 * ⚠️ 选择器说明：YouTube Studio 改版频繁，这里主要靠**整页文本 + 正则**取数，
 * 而不是绑死某个 class。三个数分别来自 Studio 首页的「Channel analytics」卡片：
 *   Subscribers / Views / Videos（中文界面是 订阅者 / 观看次数 / 视频）
 * 真机拿到第一个 YouTube 账号后，如果读不到，先看 `--debug` 打出来的前 800 字。
 *
 * 用法：
 *   node scripts/yt-profile-sync.mjs --only YT01
 *   node scripts/yt-profile-sync.mjs --only YT01 --debug
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openFoxPage, closeFoxPage } from '../src/collector/foxpw.js';
import { resolveDataDir } from '../src/paths.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = resolveDataDir();
const PROFILES_FILE = path.join(DATA_DIR, 'data', 'account-profiles.json');
const CONFIG_FILE = path.join(DATA_DIR, 'config', 'user.json');
// 头像落盘目录（2026-12-07：和 TikTok/Ins 同口径，文件存 <env>.jpg）
const AVATAR_DIR = path.join(DATA_DIR, 'data', 'avatars');
const API = process.env.FOXPROFILE_API || '';

const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const valOf = (f, def = '') => {
  const i = argv.indexOf(f);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : def;
};
const DEBUG = has('--debug');
const ONLY = valOf('--only', '');

function log(m) { console.log(m); }
function readJson(f, fallback) {
  try { return JSON.parse(fs.readFileSync(f, 'utf-8')); } catch { return fallback; }
}

/** 从 "1.2K" / "1,234" / "12.3 万" 这类文本里取数字 */
export function parseCount(raw) {
  const s = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!s) return null;
  // 中文万/亿
  const cn = s.match(/^([\d.,]+)\s*(万|亿)/);
  if (cn) {
    const n = Number(String(cn[1]).replace(/,/g, ''));
    if (!Number.isFinite(n)) return null;
    return Math.round(n * (cn[2] === '亿' ? 1e8 : 1e4));
  }
  const m = s.match(/^([\d.,]+)\s*([KMB])?/i);
  if (!m) return null;
  const n = Number(String(m[1]).replace(/,/g, ''));
  if (!Number.isFinite(n)) return null;
  const unit = (m[2] || '').toUpperCase();
  const mul = unit === 'B' ? 1e9 : unit === 'M' ? 1e6 : unit === 'K' ? 1e3 : 1;
  return Math.round(n * mul);
}

/**
 * 从 Studio 首页文本里解析三个数。
 *
 * ⚠️ 这里踩过两次坑，规则就钉死成「**从数字出发找最近标签**」：
 *
 *   A) 标签在上、值在下：  `Subscribers` `1.2K` `Views` `34,567`
 *   B) 值在上、标签在下：  `1.2K` `Subscribers` `34,567` `Views`
 *
 * 前两版都是「从标签出发找值」，判据怎么调都有反例：
 *   · 直接取 after → 排版 B 把 Views 的值 34,567 当成 Subscribers
 *   · 加「后第二行是标签就改取 before」→ 排版 A 里 Views 后面正好是 Videos，反而取错
 *
 * 现在的做法：遍历每个**数字**，
 *   · 前一行是标签且该标签还没值 → 归它（排版 A）
 *   · 否则后一行是标签且该标签还没值 → 归它（排版 B）
 * 「还没值」这个条件让排版 B 里 `34,567` 不会重复占 Subscribers，而是正确落到 Views。
 */
export function extractFromText(text) {
  /**
   * ⚠️ innerText 里同一行的单元格是用 **制表符** 分隔的（2026-11-15 真机抓到的原文）：
   *   `观看次数\t0\t` / `观看时长（小时）\t0.0\t`
   * 第一版只按 `\n` 切，于是「观看次数」和它的值挤在一行：
   *   · 这一行以中文开头 → `parseCount()` 返回 null → views 永远解析不到（落盘是 null）
   *   · 而「当前订阅人数」是两行，所以订阅能读到 0 —— 看起来像"只有观看次数坏了"
   * 现在先把制表符统一成换行，再按行处理。
   */
  const lines = String(text || '').replace(/\t+/g, '\n').split('\n').map((l) => l.trim()).filter(Boolean);
  /**
   * ⚠️ 标签以**真机实测**为准（2026-11-15 YT01 中文界面读到的原文）：
   *   `频道分析 当前订阅人数 0 … 摘要 过去 28 天 观看次数 0 观看时长（小时）0.0`
   * 所以订阅是「**当前订阅人数**」，不是「订阅者」。英文界面同理是 Subscribers。
   * `观看时长（小时）` 是**干扰项**，靠下面"别抢别人值"的规则排掉。
   * 0 视频的新频道不会渲染「视频」标签，所以 videos 允许缺失。
   */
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
    if (prevKey && out[prevKey] === undefined) {
      out[prevKey] = n;          // 排版 A：标签在上
      continue;
    }
    /**
     * 中间夹着**别的指标**时不能抢（真实 Studio 里有 Watch time (hours) 这种）：
     *   `Watch time (hours)` `120` `Videos` `42`
     * `120` 的上一行是文字（不是数字、也不是我们认的三个标签），说明它属于那一段，
     * 不归给下一行的 Videos。少了这条，videos 会被写成 120。
     */
    const prevLine = lines[i - 1];
    if (prevLine !== undefined && parseCount(prevLine) == null && !prevKey) continue;
    if (nextKey && out[nextKey] === undefined) {
      out[nextKey] = n;          // 排版 B：值在上
    }
  }
  // 按固定顺序返回，便于断言
  const ordered = {};
  for (const [k] of labels) if (out[k] !== undefined) ordered[k] = out[k];
  return ordered;
}

/**
 * 从频道页文本里取 @handle（2026-11-15 真机校准）。
 *
 * 真机拿到的频道页文本（YT01）：
 *   `跳过导航 创建 首页 Shorts 订阅 我 夏天 @夏天-j8o7j 详细了解此频道 …`
 * Studio 首页**不显示** handle，频道页头部才显示 —— 所以同步时顺路开一次频道页。
 * handle 允许中文（YouTube 2024 起支持），所以不能只匹配 `[A-Za-z0-9._-]`。
 *
 * @param {string} text 频道页文本
 * @returns {string} 不带 @ 的 handle；取不到返回空串
 */
export function extractHandle(text) {
  const s = String(text || '');
  // 优先取频道头部区块（避免正文/描述里 @ 到别人）
  const m = s.match(/(?:^|\s)@([^\s@/?#]{2,60})/);
  if (!m) return '';
  // 行尾常见标点剔掉
  return m[1].replace(/[.,;:!?，。；：！？、)]+$/, '').trim();
}

/**
 * 从 Studio 的 URL 里取频道 id（`studio.youtube.com/channel/UCxxxx?...`）。
 * @param {string} url
 * @returns {string} `UC…` 或空串
 */
export function extractChannelId(url) {
  const m = String(url || '').match(/\/channel\/(UC[\w-]{10,})/);
  return m ? m[1] : '';
}

/**
 * 从频道页头部取「几个视频」。
 *
 * 2026-11-15 真发三条之后才发现：**Studio 首页的摘要卡里没有「视频数」**
 * （只有 当前订阅人数 / 观看次数 / 观看时长），所以 `videos` 一直是 `—`；
 * 而公开频道页头部写着 `@夏天-j8o7j · 3 个视频` —— 那才是唯一来源。
 *
 * @param {string} text
 * @returns {number|null}
 */
export function extractVideoCount(text) {
  const t = String(text || '').replace(/\s+/g, ' ');
  const m = t.match(/([\d][\d,.]*[KMB]?|[一二三四五六七八九十]+)\s*(?:个视频|个短视频|videos?|Shorts?)/i);
  if (!m) return null;
  const raw = m[1];
  const cn = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 }[raw];
  if (cn) return cn;
  const n = parseCount(raw);
  return Number.isFinite(n) ? n : null;
}

async function main() {
  const cfg = readJson(CONFIG_FILE, {});
  const accounts = Array.isArray(cfg.accounts) ? cfg.accounts : [];
  let targets = accounts.filter((a) => String(a.platform || '').toLowerCase() === 'youtube');
  if (ONLY) {
    const want = ONLY.toUpperCase();
    targets = targets.filter((a) => [a.bitEnvId, a.browserEnv, a.name]
      .filter(Boolean).some((x) => String(x).toUpperCase() === want));
  }
  if (!targets.length) {
    log(ONLY ? `❌ 没找到 YouTube 环境 ${ONLY}` : '❌ 配置里没有 platform=youtube 的账号');
    process.exit(1);
  }

  const profiles = readJson(PROFILES_FILE, {});
  let ok = 0;
  let failed = 0;

  for (const acc of targets) {
    const env = String(acc.bitEnvId || acc.browserEnv || acc.name || '').trim();
    if (!env) continue;
    log(`\n──── ${env} 抓 YouTube 资料 ────`);
    let page = null;
    try {
      // 只读任务 → minimize（park 到屏幕外会让部分脚本读不到渲染后的数字）
      const opened = await openFoxPage(env, API, { minimize: true });
      page = opened.page;

      await page.goto('https://studio.youtube.com/?hl=zh-CN', {
        waitUntil: 'domcontentloaded', timeout: 45000,
      }).catch((e) => log(`  ⚠️ Studio 加载超时（继续）: ${String(e.message || e).split('\n')[0]}`));
      await page.waitForTimeout(8000);

      const url = page.url();
      if (/accounts\.google\.com|signin/i.test(url)) {
        throw new Error(`${env} 未登录 Google（当前在 ${url.slice(0, 70)}）`);
      }

      /**
       * 读页面文本，**空就重载一次**。
       * 2026-11-15 实测：环境刚被上一个任务关掉、立刻再开时，`page.goto` 会拿到
       * `NS_ERROR_ABORT`（导航被另一次导航打断）→ innerText 是空的。只读一次就判失败
       * 会得到一个假结论「Studio 页面内容为空」，跟真实状态（登录正常、数据正常）不符。
       */
      const readText = () => page.evaluate(() => document.body.innerText || '').catch(() => '');
      let text = await readText();
      if (!text || text.length < 30) {
        log('  ⚠️ 页面内容为空，重载一次再读...');
        await page.reload({ waitUntil: 'domcontentloaded' }).catch((e) => log(`  ⚠️ 重载失败: ${String(e.message || e).split('\n')[0]}`));
        await page.waitForTimeout(8000);
        text = await readText();
      }
      if (!text || text.length < 30) throw new Error('Studio 页面内容为空（重载后仍为空，可能还没渲染完）');
      if (DEBUG) log(`  页面前 800 字:\n${text.replace(/\s+/g, ' ').slice(0, 800)}`);

      const nums = extractFromText(text);
      /**
       * 头像（2026-12-07）：原来只认 `ytcp-profile-avatar img / #avatar-btn img / img#img`
       * 三个选择器，真机 YT01 一个都没命中 → `avatarUrl` 空 → 头像永远不下载。
       *
       * 现在按「越具体越优先」排一串候选，并真的检查 `naturalWidth`（命中隐藏的
       * 1×1 占位图等于没命中）。全空时打诊断，方便下次直接照着实测结果补选择器。
       */
      const avatarProbe = await page.evaluate(() => {
        const cands = [
          'ytcp-profile-avatar img',
          '#avatar-btn img',
          'img#img',
          'ytcp-navigation-drawer #avatar img',
          'ytcp-app-header #avatar img',
          '#avatar img',
          'img[alt*="头像" i]',
          'img[alt*="avatar" i]',
          'img[alt*="profile picture" i]',
          'yt-img-shadow img',
        ];
        for (const sel of cands) {
          for (const img of document.querySelectorAll(sel)) {
            const src = img.currentSrc || img.src || '';
            if (!/^https?:/.test(src)) continue;
            if (img.naturalWidth && img.naturalWidth <= 4) continue;
            return { url: src, sel, w: img.naturalWidth || 0 };
          }
        }
        // 兜底：所有 https 开头、尺寸够大的 img，取第一个（Studio 顶部那块通常是头像）
        const all = [...document.querySelectorAll('img')]
          .map((i) => ({ url: i.currentSrc || i.src || '', w: i.naturalWidth || 0 }))
          .filter((x) => /^https?:/.test(x.url) && x.w >= 32);
        return { url: all[0] ? all[0].url : '', sel: all[0] ? '(兜底:第一个大图)' : '', w: all[0] ? all[0].w : 0, count: all.length };
      }).catch(() => ({ url: '' }));
      const avatarUrl = avatarProbe.url || '';
      if (avatarUrl) {
        log(`  🖼️ 头像地址已取到（${avatarProbe.sel}${avatarProbe.w ? `, ${avatarProbe.w}px` : ''}）`);
      } else {
        log(`  ⚠️ 没找到头像地址（候选选择器全空，页面上≥32px 的图 ${avatarProbe.count || 0} 张）—— 头像这一项跳过，其余字段照常`);
      }

      /**
       * handle / 频道名：Studio 首页不显示 handle，只有频道页头部有。
       * 同一个环境里顺路开一次频道页（不额外开窗口），拿到 @handle 写进 username ——
       * 采集器要用它拼 `https://www.youtube.com/@handle`，空着采集就只能靠主页兜底。
       */
      const channelId = extractChannelId(page.url());
      let handle = '';
      let nickname = '';
      let videoCount = null;
      if (channelId) {
        await page.goto(`https://www.youtube.com/channel/${channelId}`, {
          waitUntil: 'domcontentloaded', timeout: 45_000,
        }).catch((e) => log(`  ⚠️ 频道页加载超时（继续）: ${String(e.message || e).split('\n')[0]}`));
        await page.waitForTimeout(6000);
        const info = await page.evaluate(() => {
          const scope = document.querySelector('yt-page-header-renderer, #page-header, ytd-c4-tabbed-header-renderer, ytd-channel-name');
          const headText = scope ? String(scope.innerText || '') : '';
          const bodyText = String(document.body.innerText || '');
          return {
            head: headText.slice(0, 300),
            head800: bodyText.replace(/\s+/g, ' ').slice(0, 800),
            title: document.querySelector('meta[property="og:title"]')?.content || '',
            canonical: document.querySelector('link[rel="canonical"]')?.href || '',
          };
        }).catch(() => ({}));
        handle = extractHandle(info?.head || '') || extractHandle(info?.head800 || '');
        nickname = String(info?.title || '').replace(/\s*-\s*YouTube$/, '').trim();
        /**
         * 视频数：Studio 首页摘要卡里根本没有这一项（只有 订阅/观看/时长），
         * 频道页头部的 `@handle · 3 个视频` 才是来源。
         */
        videoCount = extractVideoCount(info?.head || '') ?? extractVideoCount(info?.head800 || '');
        // canonical 有可能直接是 /@handle（部分频道）→ 再兜一次
        if (!handle) handle = extractHandle(info?.canonical || '');
        if (DEBUG) log(`  频道页: handle=${handle || '—'} nickname=${nickname || '—'} videos=${videoCount ?? '—'} canonical=${info?.canonical || '—'}`);
        if (!handle) log('  ⚠️ 频道页没解析到 @handle（账号页的 username 仍需人工填）');
        // 回 Studio 首页，避免后续逻辑以为还在频道页
        await page.goto('https://studio.youtube.com/?hl=zh-CN', {
          waitUntil: 'domcontentloaded', timeout: 45_000,
        }).catch(() => {});
        await page.waitForTimeout(2500);
      }

      const got = Object.keys(nums);
      if (!got.length) throw new Error('三个数一个都没解析到（拿 --debug 看页面文本）');

      /**
       * 头像落盘（2026-12-07 补）。
       *
       * 老板真机：「16 条全是绝对路径，其它平台的呢 你有看吗，就只看 tiktok 的吗」——
       * 之前本脚本只把 `avatarUrl` 存进 profiles，**从不下载文件**，
       * 而界面判据是 `hasAvatar = fs.existsSync(data/avatars/<env>.jpg)`，
       * 于是 YouTube 号永远显示字母占位，抓多少次都一样。
       *
       * 现在和 TikTok/Ins 一致：下载到 `data/avatars/<env>.jpg`，只写**文件名**
       * （读方 `electron/main.js` 的 `resolveAvatarFile` 拼当前数据目录，
       * 数据目录再搬也不会断）。下载失败只告警，不影响资料其它字段。
       */
      let avatarBase = String(profiles[env]?.avatarFile || '');
      let avatarSha = String(profiles[env]?.avatarSha || '');
      if (avatarUrl && /^https?:/.test(avatarUrl)) {
        try {
          const sep = avatarUrl.includes('?') ? '&' : '?';
          const res = await fetch(`${avatarUrl}${sep}_cb=${Date.now()}`, {
            headers: { 'User-Agent': 'Mozilla/5.0', 'Cache-Control': 'no-cache' },
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const buf = Buffer.from(await res.arrayBuffer());
          if (buf.length < 500) throw new Error(`图片太小（${buf.length} 字节）`);
          fs.mkdirSync(AVATAR_DIR, { recursive: true });
          const dest = path.join(AVATAR_DIR, `${env}.jpg`);
          fs.writeFileSync(dest, buf);
          avatarBase = path.basename(dest);
          avatarSha = crypto.createHash('sha1').update(buf).digest('hex');
        } catch (e) {
          log(`  ⚠️ ${env} 头像下载失败：${String(e.message || e).split('\n')[0]}（资料其它字段照常写入）`);
        }
      }

      profiles[env] = {
        ...(profiles[env] || {}),
        env,
        platform: 'youtube',
        // handle 优先用刚解析到的；解析不到就保留配置里/上次的值（别把已有 handle 冲成空）
        username: String(handle || acc.username || profiles[env]?.username || ''),
        nickname: String(nickname || profiles[env]?.nickname || ''),
        channelId: channelId || profiles[env]?.channelId || '',
        // YouTube 口径：订阅者 → followers，观看 → views，视频数 → videos
        followers: nums.subscribers ?? profiles[env]?.followers ?? null,
        following: null,
        total_likes: null,
        views: nums.views ?? profiles[env]?.views ?? null,
        // 视频数：Studio 摘要卡没有这一项，来源是频道页头部的「N 个视频」
        videos: nums.videos ?? videoCount ?? profiles[env]?.videos ?? null,
        avatarUrl: avatarUrl || profiles[env]?.avatarUrl || '',
        avatarFile: avatarBase,
        avatarSha,
        fetchedAt: new Date().toISOString(),
      };
      log(`  ✅ ${env}: 订阅 ${nums.subscribers ?? '—'} · 观看 ${nums.views ?? '—'} · 视频 ${nums.videos ?? videoCount ?? '—'}`
        + ` · handle ${handle || '—'} · 频道名 ${nickname || '—'}`);
      ok++;
    } catch (e) {
      log(`  ❌ ${env}: ${String(e.message || e).split('\n')[0]}`);
      failed++;
    } finally {
      if (page) {
        try { await closeFoxPage(env, API); } catch { /* ignore */ }
      }
    }
  }

  if (ok) {
    try {
      fs.mkdirSync(path.dirname(PROFILES_FILE), { recursive: true });
      fs.writeFileSync(PROFILES_FILE, JSON.stringify(profiles, null, 2), 'utf-8');
      log(`\n✅ 已写入 ${PROFILES_FILE}`);
    } catch (e) {
      log(`\n⚠️ 写文件失败: ${e.message}`);
    }
  }
  log(`\n合计：成功 ${ok} / 失败 ${failed}`);
  /**
   * 2026-12-07 同 ins-profile-sync 的坑：直接 `process.exit()` 在 Windows 上会崩
   *   `Assertion failed: !(handle->flags & UV_HANDLE_CLOSING), src\win\async.c:94`
   * 退出码 `-1073740791`(0xC0000409)。资料此时已写盘，主进程只看退出码 → 界面报「❌ 失败」。
   * 先设 exitCode，给事件循环 300ms 收 handle，再硬退。
   */
  const code = failed && !ok ? 1 : 0;
  process.exitCode = code;
  setTimeout(() => process.exit(code), 300);
}

/**
 * 只有「直接 node 这个文件」才跑 main。
 * ⚠️ 别用 `process.argv[1].includes('yt-profile-sync')` —— 单测文件叫
 * `yt-profile-sync.test.js` 也包含这串，会**在测试里把整个抓取流程跑起来**
 * （2026-11-15 就这么踩了：`node --test` 报「配置里没有 platform=youtube 的账号」）。
 */
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((e) => {
    console.error('\n❌ 抓资料失败:', e && e.stack ? e.stack : e);
    process.exit(1);
  });
}
