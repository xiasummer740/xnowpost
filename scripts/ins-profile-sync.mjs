/**
 * Instagram 资料同步 —— 头像 / 昵称 / 用户名 / 简介 / 粉丝数
 *
 * 2026-11-13 用户要求「资料同步（头像/昵称/简介）」。
 * 对齐 `scripts/tk-profile-sync.mjs` 的产出约定，好让「账号」页两边用同一套字段：
 *   - 写 `<数据目录>/data/account-profiles.json`，**按环境名分键**（TK01 / INS01 互不覆盖）
 *   - 头像下载到 `<数据目录>/data/avatars/<环境>.jpg`（按内容 sha 判断有没有变）
 *
 * Ins 主页的真实结构（2026-11-13 本机实测）：
 *   header 文本形如 `ht7vhj maga 0 posts 0 followers 0 following Edit profile View archive New`
 *   → username 与 nickname 都在这一段里；头像在 header 里的第一个 <img>
 *   → 蓝勾是 header 里的 SVG（aria-label 含 Verified）
 *
 * 用法：
 *   $env:XNOWPOST_DATA_DIR = "$env:APPDATA\xnowpost"
 *   node scripts\ins-profile-sync.mjs                 # 全部 Ins 号
 *   node scripts\ins-profile-sync.mjs --only INS02
 *   node scripts\ins-profile-sync.mjs --dry-run       # 只读不写盘
 */
import fs from 'fs-extra';
import path from 'path';
import crypto from 'node:crypto';
import { openFoxPage, closeFoxPage } from '../src/collector/foxpw.js';
import { resolveDataDir } from '../src/paths.js';

const API = process.env.FOXPROFILE_API || 'http://127.0.0.1:8000/api/v1';
const DATA = resolveDataDir();
const CFG_PATH = path.join(DATA, 'config', 'user.json');
const PROFILES_FILE = path.join(DATA, 'data', 'account-profiles.json');
const AVATAR_DIR = path.join(DATA, 'data', 'avatars');

const argv = process.argv.slice(2);
const has = (k) => argv.includes(k.startsWith('--') ? k : `--${k}`);
const val = (k, d = '') => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 && argv[i + 1] ? String(argv[i + 1]) : d;
};
const ONLY = val('only').toUpperCase();
const DRY = has('dry-run');
const GAP_SEC = Number(val('gap', '4')) || 4;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };

/** 页面内取 Ins 主页头部信息 */
const EXTRACT = () => {
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const vis = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return r.width > 20 && r.height > 20 && cs.visibility !== 'hidden' && cs.display !== 'none';
  };
  const header = document.querySelector('main header') || document.querySelector('header');
  const hText = norm(header ? header.innerText : '');
  const lines = String(header ? header.innerText : '')
    .split('\n').map((s) => s.trim()).filter(Boolean);

  // 头像：header 里第一个尺寸够大的 img（Ins 的头像是 150x150 圆图）
  let avatar = '';
  let avatarLoaded = false;
  if (header) {
    for (const img of header.querySelectorAll('img')) {
      const r = img.getBoundingClientRect();
      if (r.width < 40 || r.height < 40) continue;
      avatar = img.getAttribute('src') || img.getAttribute('data-src') || '';
      avatarLoaded = img.naturalWidth >= 40;
      if (avatar) break;
    }
  }

  // 蓝勾：Ins 用 svg[aria-label="Verified"]
  const verified = !!(
    header && header.querySelector('svg[aria-label="Verified"], svg[aria-label="已验证"]')
  );

  // 数字：header 文本里 "N posts" / "N followers" / "N following"
  const grab = (re) => {
    const m = hText.match(re);
    return m ? m[1].replace(/,/g, '') : '';
  };
  const posts = grab(/([\d.,KMB]+)\s+posts?/i) || grab(/([\d.,KMB]+)\s*篇帖子/i);
  const followers = grab(/([\d.,KMB]+)\s+followers?/i) || grab(/([\d.,KMB]+)\s*位粉丝/i);
  const following = grab(/([\d.,KMB]+)\s+following/i) || grab(/([\d.,KMB]+)\s*个关注/i);

  // 外部链接（bio 里的链接）
  let externalUrl = '';
  if (header) {
    for (const a of header.querySelectorAll('a[href]')) {
      const href = a.getAttribute('href') || '';
      if (/^https?:\/\//.test(href) && !/instagram\.com/.test(href)) { externalUrl = href; break; }
      if (/^\/l\.php\?u=/.test(href)) { externalUrl = decodeURIComponent(href.replace(/^\/l\.php\?u=/, '')); break; }
    }
  }

  return {
    url: location.href,
    headerText: hText.slice(0, 600),
    lines: lines.slice(0, 12),
    avatar,
    avatarLoaded,
    verified,
    posts, followers, following,
    externalUrl,
    // 被停用/要验证时别硬解析
    suspended: /\/accounts\/suspended|We suspended your account|account has been disabled/i.test(location.href + ' ' + (document.body?.innerText || '')),
    /**
     * 需要人工验证（2026-11-13 实测 INS07）：页面写「请验证你是真人来使用你的主页，jodokdl 继续」。
     * 以前只认 `/challenge` 这个 URL，而这种提示是**在主页上盖一层**，URL 还是 /xxx/，
     * 结果被当成"正常抓到 0 粉"—— 用户看到的就是"数据不对"。
     */
    challenge: /\/challenge|\/two_factor|confirm it'?s you|请验证你是真人|确认是本人|需要验证/i
      .test(location.href + ' ' + (document.body?.innerText || '')),
  };
};

/**
 * 从 header 文本里解析 用户名 / 昵称 / 简介。
 * 实测形态（英文界面）：
 *   `Note...`  `ht7vhj`  `maga`  `0 posts` `0 followers` `0 following`  `Edit profile` ...
 *   （`Note...` 是 Ins 的 Notes 功能提示，不是用户资料）
 *
 * 2026-11-13 第一次跑错位了：把 `Note...` 当用户名、`ht7vhj` 当昵称、`maga` 当简介。
 * 所以有目标用户名时**以它为锚点**：锚点之后第一行是昵称、再往下是简介；
 * 没有目标用户名才退回"第一行当用户名"的老逻辑。
 */
export function parseHeader(lines, wantUser = '') {
  /**
   * ⚠️ 中文标签不能用 `\b`：JS 的 \b 只在 \w（ASCII 字母数字）和非 \w 之间成立，
   * 「2 篇帖子」里 `篇帖子` 前后都是非 \w 字符 → `\b篇帖子\b` **永远匹配不上**，
   * 于是中文界面的统计行会被当成昵称/简介（2026-11-13 单测抓到的）。
   * 现在中文按「数字 + 单位」的整体形态判。
   *
   * ⚠️ 还必须支持多语言：同一个号在不同出口地区会显示不同语言。
   * 2026-11-13 INS03 有一次整页是俄语（`0 подписчиков` / `Редактировать профиль`），
   * 解析直接把统计行当成简介了。所以常见语言都列进来 —— 光靠 `?hl=en` 不够稳（偶发失效）。
   */
  const STAT_WORDS = '(posts?|followers?|following'
    + '|публикаций|подписчиков|подписок'          // 俄语
    + '|publicaciones|seguidores|siguiendo'        // 西语
    + '|publicações|seguidores|seguindo'           // 葡语
    + '|postingan|pengikut|mengikuti'              // 印尼语
    + '|publications|abonnés|abonnements'          // 法语
    + '|beiträge|follower|gefolgt'                 // 德语
    + ')';
  const isStat = (s) => {
    const t = s.trim();
    if (new RegExp(`^[\\d.,]+[KMB万]?\\s*${STAT_WORDS}$`, 'i').test(t)) return true;
    if (/^[\d.,]+[KMB万]?\s*(篇帖子|位粉丝|个关注|个粉丝|关注者|帖子)$/.test(t)) return true;
    if (new RegExp(`\\b${STAT_WORDS}\\b`, 'i').test(t)) return true;
    return false;
  };
  const BTN_WORDS = '(edit profile|view archive|new|follow|following|message'
    + '|редактировать профиль|посмотреть архив|добавить|подписаться|написать'   // 俄语
    + '|editar perfil|ver archivo|nueva|seguir|mensaje'                          // 西语
    + '|editar perfil|ver arquivo|nova|seguir|mensagem'                          // 葡语
    + '|edit profil|ikuti|pesan'                                                 // 印尼语
    + '|modifier le profil|voir l\'archive|suivre|envoyer un message'            // 法语
    + '|profil bearbeiten|abonnieren|nachricht'                                  // 德语
    + '|编辑主页|查看存档|关注|发消息|已关注|新增'
    + ')';
  const isButton = (s) => new RegExp(`^${BTN_WORDS}$`, 'i').test(s.trim());
  const isCount = (s) => /^[\d.,KMB]+$/i.test(s.trim());
  // 平台提示行（Note… / 你可能有新消息 之类），不是用户资料
  const isPlatformHint = (s) => /^note(\.\.\.|…)?$/i.test(s.trim()) || /^see translation$/i.test(s.trim());

  const clean = lines.filter((s) => s && !isStat(s) && !isButton(s) && !isCount(s) && !isPlatformHint(s));
  const user = String(wantUser || '').replace(/^@/, '').trim();

  let username = '';
  let nickname = '';
  let bio = '';

  if (user) {
    // 锚点：找到等于目标用户名的那一行（Ins 有时显示 @handle）
    const idx = clean.findIndex((s) => s.replace(/^@/, '').trim() === user);
    if (idx >= 0) {
      username = user;
      const after = clean.slice(idx + 1);
      nickname = after[0] || '';
      bio = after.slice(1).join('\n').trim();
    }
  }

  if (!username) {
    // 没有目标用户名（或页面上没出现）：第一段"像 handle 的"当用户名
    for (let i = 0; i < clean.length; i++) {
      const s = clean[i];
      if (/^[A-Za-z0-9._]{2,30}$/.test(s) && !/\.\.\.$/.test(s)) {
        username = s;
        const after = clean.slice(i + 1);
        nickname = after[0] || '';
        bio = after.slice(1).join('\n').trim();
        break;
      }
    }
  }

  // 昵称和用户名一样时不算昵称
  if (nickname && nickname.replace(/^@/, '') === username) {
    nickname = '';
    const rest = bio ? bio.split('\n') : [];
    bio = rest.join('\n').trim();
  }
  // 「No bio yet. / 暂无简介」是平台占位，不是用户写的
  if (/^(no bio yet\.?|暂无简介。?)$/i.test(bio)) bio = '';

  return { username, nickname, bio };
}

function insAccounts() {
  const cfg = readJson(CFG_PATH, {});
  const list = (cfg.accounts || []).filter((a) => String(a.platform || '').toLowerCase() === 'instagram');
  if (ONLY) return list.filter((a) => String(a.bitEnvId || a.browserEnv || a.name).toUpperCase() === ONLY);
  return list;
}

async function downloadAvatar(url) {
  const sep = url.includes('?') ? '&' : '?';
  const res = await fetch(`${url}${sep}_cb=${Date.now()}`, {
    headers: { 'User-Agent': 'Mozilla/5.0', 'Cache-Control': 'no-cache' },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 500) throw new Error(`图片太小（${buf.length} 字节）`);
  return buf;
}

async function main() {
  const list = insAccounts();
  if (!list.length) {
    console.error('配置里没有 instagram 账号');
    process.exit(1);
  }
  fs.ensureDirSync(AVATAR_DIR);
  const profiles = readJson(PROFILES_FILE, {});
  console.log(`Instagram 资料同步：${list.length} 个号${DRY ? '（演练：只读不写盘）' : ''}`);

  const results = [];
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    const env = String(a.bitEnvId || a.browserEnv || a.name).toUpperCase();
    // ⚠️ 必须是 let：下面「用户名没填时自动识别」会改写它
    let wantUser = String(a.username || '').replace(/^@/, '').trim();
    const rec = { env, username: wantUser, ok: false, note: '', data: null };
    console.log(`\n──── ${env} @${wantUser} ────`);

    let page = null;
    try {
      const opened = await openFoxPage(env, API, { minimize: true });
      page = opened.page;

      /**
       * 用户名没填时自动识别（2026-11-13，第二版：改用**权威接口**）。
       *
       * 第一版从 ins 首页侧栏头像的链接猜 —— **会猜错**：
       * 实测 INS06 猜成 `amrajaneesh.nr_108`（262 帖 513 粉，明显不是新号），
       * 而它真正登录的是 `rygkott`。原因是首页混着推荐流，`img[alt*="profile picture"]`
       * 和 `a[href="/xxx/"]` 里既有自己的也有别人的，取"第一个"靠运气。
       *
       * 权威来源：`GET /api/v1/accounts/edit/web_form_data/`（带 cookie 就能读）
       *   → `{ form_data: { username: "rygkott", email: "..." } }`
       * 这个接口返回的就是"当前登录账号"，不会混进别人。
       * 顺带还能拿到 email（以后做账号核对有用）。
       */
      let viewerEmail = '';
      /**
       * **每次抓都用接口核对一遍实际登录账号**（2026-11-13 用户口径「你抓的不准 不对，重新抓」）。
       *
       * 只在 `username` 为空时才识别是不够的：配置里可能留着**上次抓错的名字**
       * （实测 INS06 配置里写着 `amrajaneesh.nr_108`，实际登录的是 `rygkott`），
       * 那样每次都会照着错名字去抓，越抓越错。
       * 现在：无论配置有没有值，都先读 `/api/v1/accounts/edit/web_form_data/`，
       * 对不上就以**实际登录的账号**为准，并把结果写回配置。
       */
      {
        await page.goto('https://www.instagram.com/?hl=en', { waitUntil: 'domcontentloaded' });
        await page.waitForTimeout(wantUser ? 3500 : 5000);
        const who = await page.evaluate(async () => {
          const csrf = (document.cookie.match(/csrftoken=([^;]+)/) || [])[1] || '';
          try {
            const res = await fetch('/api/v1/accounts/edit/web_form_data/', {
              credentials: 'include',
              headers: {
                'X-IG-App-ID': '936619743392459',
                'X-CSRFToken': csrf,
                'X-Requested-With': 'XMLHttpRequest',
              },
            });
            const j = await res.json();
            const f = (j && j.form_data) || {};
            return { ok: true, username: String(f.username || ''), email: String(f.email || '') };
          } catch (e) {
            return { ok: false, err: String(e.message || e) };
          }
        }).catch((e) => ({ ok: false, err: String(e.message || e) }));

        if (who && who.ok && who.username) {
          viewerEmail = who.email || '';
          if (wantUser && wantUser !== who.username) {
            console.log(`  ⚠️ 配置里写的是 @${wantUser}，但当前实际登录的是 @${who.username} → 以实际登录为准`);
            wantUser = who.username;
          } else if (!wantUser) {
            wantUser = who.username;
            console.log(`  🔎 从登录态识别到当前账号 @${who.username}${viewerEmail ? `（${viewerEmail}）` : ''}`);
          }
        } else if (!wantUser) {
          // 接口不可用才退回侧栏（并明确提示不如接口可靠）
          const guessed = await page.evaluate(() => {
            const nav = document.querySelector('nav') || document.querySelector('[role="navigation"]');
            const scope = nav || document;
            for (const img of scope.querySelectorAll('img[alt]')) {
              const alt = String(img.getAttribute('alt') || '');
              if (!/profile picture|头像/i.test(alt)) continue;
              const a = img.closest('a[href^="/"]');
              const m = a ? String(a.getAttribute('href')).match(/^\/([A-Za-z0-9._]{2,30})\/?/) : null;
              if (m) return m[1];
            }
            return '';
          }).catch(() => '');
          if (guessed) {
            wantUser = guessed;
            console.log(`  🔎 接口不可用，退回侧栏识别到 @${guessed}（不如接口可靠，请核对）`);
          } else {
            throw new Error('没填用户名、也没能从登录态识别出来 —— '
              + '请在「配置 → 账号列表」里填上 Ins 用户名，或先确认这个环境已经登录');
          }
        }
      }

      // /<username>/ 比直接开首页可靠：首页可能被推荐流占满
      // `?hl=en` 是让界面尽量走英文（多语言兜底还是要靠 parseHeader 的词表）
      const url = `https://www.instagram.com/${encodeURIComponent(wantUser)}/?hl=en`;
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(5000);

      /**
       * GDPR 同意页拦截（2026-12-07 老板真机「盯浏览器」才发现的）。
       *
       * 英国/欧洲出口的号（如 INS04 @tadyvaah4，出口 72.245.201.219）打开任何
       * instagram.com 页面都会被重定向到
       *   /consent/?flow=ad_free_subscription&params=...
       * 中间一个蓝色 `Get started` 按钮，页面上**没有任何资料结构**。
       * 于是 EXTRACT 读到空 → `posts=? followers=?`、`⚠️ 没读到头像地址`，
       * 而旧代码 `rec.ok = true` 无条件置真 → 界面还显示「已拉取」。
       *
       * 这里先自动点掉同意页（只点一次，点不掉就报明确原因），
       * 免得每次都要人工过一遍，也免得把「被挡住」误当成「抓到了」。
       */
      const consentGuarded = await (async () => {
        const onConsent = () => /\/consent\//.test(page.url());
        if (!onConsent()) return { blocked: false, clicked: false };
        console.log('  🛡️ 被 Instagram 的「数据用于广告」同意页拦住（欧洲/英国出口常见）→ 自动过');
        /**
         * 这是**多屏**流程，而且第二屏必须先选中一个单选才能点 Continue。
         * 2026-12-07 盯浏览器实测到的完整流程：
         *
         *   第 1 屏：`Choose if we process your data for ads` + 蓝色 `Get started`
         *   第 2 屏：`Want to subscribe or continue using our products free of charge with ads?`
         *            ○ Subscribe to use without ads   (HUF2,350/月)
         *            ○ Use free of charge with ads    ← 必须选这个（灰色 Continue 才会亮）
         *            [Continue]  ← 未选时是 disabled
         *   之后可能还有 1~2 屏（Allow all cookies 之类）
         *
         * 只点按钮文字永远过不去：Continue 是 disabled，点了没反应，
         * URL 一直停在 `/consent/`。所以每轮按「选单选 → Continue → 其它按钮」
         * 的优先级只做一个动作，最多 8 轮。
         */
        let anyClicked = false;
        for (let round = 1; round <= 8; round++) {
          if (!onConsent()) break;
          const step = await page.evaluate(() => {
            const norm = (e) => String(e.innerText || e.textContent || '').trim().toLowerCase();
            const visible = (e) => {
              const r = e.getBoundingClientRect();
              return r.width > 0 && r.height > 0;
            };
            const click = (e) => {
              try { e.click(); return true; } catch { return false; }
            };

            // ① 选「免费含广告」那一项 —— **只有还没选中时才选**
            //    （2026-12-07：第一版没判 checked，于是 2~8 轮疯狂重复「选中」，
            //     永远轮不到点 Continue，白跑 8 轮还是停在同意页）
            const pick = ['use free of charge with ads', 'free of charge with ads', 'use free with ads',
              '使用免费', '免费使用', '含广告'];
            const rows = [...document.querySelectorAll(
              'label, [role="radio"], [role="checkbox"], div[tabindex], li, [data-visualcompletion]',
            )].filter(visible);
            let alreadyPicked = false;
            for (const w of pick) {
              for (const r of rows) {
                const t = norm(r);
                if (!t || t.length > 260) continue;
                if (!t.includes(w)) continue;
                const radio = r.querySelector('input[type="radio"], [role="radio"]');
                const isOn = radio
                  ? (radio.checked === true || radio.getAttribute('aria-checked') === 'true')
                  : (r.getAttribute('aria-checked') === 'true');
                if (isOn) { alreadyPicked = true; break; }
                if (radio && click(radio)) return `选中「${w}」`;
                if (click(r)) return `选中「${w}」`;
              }
              if (alreadyPicked) break;
            }

            // ② Continue / Next / Done（只有选完单选才会 enabled）
            for (const w of ['continue', 'next', 'done', '确认', '继续', '下一步']) {
              for (const b of [...document.querySelectorAll('button, [role="button"], div[role="button"]')].filter(visible)) {
                const t = norm(b);
                if (t !== w && !t.startsWith(w)) continue;
                if (b.disabled || b.getAttribute('aria-disabled') === 'true') continue;
                if (click(b)) return `点「${b.innerText.trim()}」`;
              }
            }

            // ③ 第一屏 / 兜底的通过类按钮
            /**
             * Meta 的同意流程每一屏按钮文案都不同，2026-12-07 盯浏览器+页面 dump
             * 实测到的完整 6 屏（都踩过一遍才知道）：
             *   1 `Get started`
             *   2 选 `Use free of charge with ads`（单选，不选 Continue 是灰的）
             *   3 `Continue`
             *   4 `Agree`
             *   5 `Continue with personalized ads`
             *   6 `Confirm` / `Go back`  ← 最后一屏
             * 所以词表要按这个顺序覆盖，漏一个就卡在那一屏。
             */
            for (const w of [
              'get started', 'agree', 'confirm', 'done', 'finish', 'got it', 'ok',
              'allow all cookies', 'allow all', 'accept all cookies', 'accept all', 'accept',
              '同意并继续', '确认', '完成', '同意', '允许全部', '接受全部',
            ]) {
              for (const b of [...document.querySelectorAll(
                'button, [role="button"], a[role="button"], div[tabindex]',
              )].filter(visible)) {
                const t = norm(b);
                if (!t || t.length > 40) continue;
                /**
                 * 短词必须精确匹配：`'ok'` 用 includes 会命中 "c**ok**ies"，
                 * 把不该点的元素点掉。≤4 字符的词只认完全相等。
                 */
                const hit = w.length <= 4 ? t === w : (t === w || t.startsWith(w) || t.includes(w));
                if (hit) {
                  if (click(b)) return `点「${b.innerText.trim()}」`;
                }
              }
            }
            return '';
          }).catch(() => '');
          if (step) {
            anyClicked = true;
            console.log(`  🛡️ 第 ${round} 轮：${step}`);
            await page.waitForTimeout(4500);
          } else {
            /**
             * 卡住时把这一屏的**真实结构**打出来（2026-12-07：
             * 只靠截图抓不到时机，第三屏长什么样全靠猜）。
             * 有这段，下次有人遇到新的一屏能直接把按钮文案补进上面的词表。
             */
            const dump = await page.evaluate(() => {
              const vis = (e) => {
                const r = e.getBoundingClientRect();
                return r.width > 0 && r.height > 0;
              };
              const btns = [...document.querySelectorAll(
                'button, [role="button"], a[role="radio"], input[type="radio"], input[type="checkbox"], [role="checkbox"]',
              )].filter(vis).slice(0, 40).map((e) => {
                const t = String(e.innerText || e.textContent || '').trim().slice(0, 40);
                const flag = e.disabled || e.getAttribute('aria-disabled') === 'true' ? '(禁用)' : '';
                const chk = e.checked || e.getAttribute('aria-checked') === 'true' ? '(已选)' : '';
                return `${e.tagName.toLowerCase()}${e.type ? `[${e.type}]` : ''}${flag}${chk} "${t}"`;
              });
              return {
                url: location.href,
                text: String(document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 700),
                btns,
              };
            }).catch(() => ({}));
            console.log(`  🛡️ 第 ${round} 轮：卡住，当前 ${dump.url || '?'}`);
            if (dump.text) console.log(`  🛡️ 页面文本：${dump.text}`);
            if (dump.btns && dump.btns.length) console.log(`  🛡️ 可点元素：${dump.btns.join(' | ')}`);
            await page.waitForTimeout(3000);
            break;
          }
        }
        if (!onConsent() && anyClicked) {
          // 过了同意页 → 回到资料页（同意流程常把页面带到首页）
          if (!page.url().includes(wantUser)) {
            await page.goto(url, { waitUntil: 'domcontentloaded' }).catch(() => {});
            await page.waitForTimeout(5000);
          }
          console.log('  ✅ 同意页已过');
        }
        return { blocked: onConsent(), clicked: anyClicked };
      })();
      if (consentGuarded.blocked) {
        throw new Error(
          'Instagram 的「数据用于广告」同意页挡住，自动点了 '
          + 'Get started / Allow all 仍没通过 —— 这个号在浏览器里手工点一次就能过（出口在英国/欧洲时常见）',
        );
      }

      // 等头像/统计数字出来（新号主页可能慢）
      let d = null;
      for (let attempt = 0; attempt < 8; attempt++) {
        d = await page.evaluate(EXTRACT).catch(() => null);
        if (d && (d.avatarLoaded || d.followers || d.posts)) break;
        await page.waitForTimeout(1500);
      }
      if (!d) throw new Error('读不到主页（页面可能是空白）');
      /**
       * 账号状态要记进 profiles（2026-11-13）：
       * cookie 有效 ≠ 账号可用。INS01 被 Ins 停用后 cookie 还在，
       * 账号页只看 cookie 会显示「已登录」，用户根本不知道这个号已经废了。
       */
      if (d.suspended) {
        if (!DRY) profiles[env] = { ...(profiles[env] || {}), platform: 'instagram', accountState: 'suspended', accountStateAt: new Date().toISOString() };
        const err = new Error('账号已被停用（/accounts/suspended），资料同步没有意义');
        err.accountState = 'suspended';
        throw err;
      }
      if (d.challenge) {
        if (!DRY) profiles[env] = { ...(profiles[env] || {}), platform: 'instagram', accountState: 'challenge', accountStateAt: new Date().toISOString() };
        const err = new Error('账号要求人工验证（/challenge）');
        err.accountState = 'challenge';
        throw err;
      }

      const parsed = parseHeader(d.lines, wantUser);
      const prev = profiles[env] || {};
      const out = {
        username: parsed.username || wantUser,
        nickname: parsed.nickname || '',
        bio: parsed.bio || '',
        avatarUrl: d.avatar || '',
        followers: d.followers || '',
        following: d.following || '',
        posts: d.posts || '',
        verified: !!d.verified,
        externalUrl: d.externalUrl || '',
        platform: 'instagram',
        fetchedAt: new Date().toISOString(),
        // 保留 TikTok 那套字段名，好让账号页两边读同一份
        avatarFile: prev.avatarFile || '',
        avatarSha: prev.avatarSha || '',
        avatarChangedAt: prev.avatarChangedAt || '',
      };

      console.log(`  👤 @${out.username}${out.nickname ? ` · ${out.nickname}` : ''}${out.verified ? ' ✔' : ''}`);
      console.log(`  📊 posts=${out.posts || '?'} followers=${out.followers || '?'} following=${out.following || '?'}`);
      if (out.bio) console.log(`  📝 简介: ${out.bio.replace(/\n/g, ' ⏎ ').slice(0, 100)}`);
      if (out.externalUrl) console.log(`  🔗 链接: ${out.externalUrl.slice(0, 80)}`);

      // 头像
      if (out.avatarUrl && /^https?:/.test(out.avatarUrl)) {
        if (DRY) {
          console.log('  🖼️ 演练：不下载头像');
        } else {
          try {
            const buf = await downloadAvatar(out.avatarUrl);
            const sha = crypto.createHash('sha1').update(buf).digest('hex');
            const file = path.join(AVATAR_DIR, `${env}.jpg`);
            fs.writeFileSync(file, buf);
            // 只存文件名（2026-12-07 同 tk-profile-sync）：绝对路径一搬家就断，
            // 读方 electron/main.js 的 resolveAvatarFile 拼当前数据目录
            out.avatarFile = path.basename(file);
            out.avatarSha = sha;
            if (prev.avatarSha && prev.avatarSha !== sha) {
              out.avatarChangedAt = new Date().toISOString();
              console.log(`  🖼️ 头像内容变了：${prev.avatarSha.slice(0, 8)} → ${sha.slice(0, 8)}`);
            } else {
              out.avatarChangedAt = prev.avatarChangedAt || '';
              console.log(`  🖼️ 头像已更新（${Math.round(buf.length / 1024)} KB${prev.avatarSha === sha ? '，内容和上次一样' : ''}）`);
            }
          } catch (e) {
            console.log(`  ⚠️ 头像下载失败：${e.message}（保留上一次的）`);
            out.avatarFile = prev.avatarFile || '';
            out.avatarSha = prev.avatarSha || '';
          }
        }
      } else {
        console.log('  ⚠️ 没读到头像地址');
      }

      if (!DRY) {
        /**
         * 2026-12-07 修「假成功」。
         *
         * 原写法这两行是**无条件**执行的：
         *   `profiles[env] = { ...prev, ...out, accountState: 'ok' }`
         *   `rec.ok = true`
         * 于是「posts=? followers=? 没读到头像」这种彻底空的抓取，也写进资料表、
         * 也标账号健康、汇总打 ✅ —— 界面上那个「24/24 已拉取」就是这么来的，
         * 实际 INS04/INS05 一个字段都没有。老板盯浏览器才发现（同意页挡着）。
         *
         * 现在：三个数全空 **且** 没拿到头像地址 = 什么都没抓到 → 抛错走失败分支，
         * 不覆盖已有资料、不把账号标成 ok。
         */
        const nothingGot =
          !out.avatarUrl
          && out.posts == null && out.followers == null && out.following == null;
        if (nothingGot) {
          throw new Error(
            '三个数和头像一个都没读到（页面结构不对/被同意页或验证挡住）—— '
            + '已保留上一次的资料，账号状态没动',
          );
        }
        // 抓到了 → 账号健康，清掉之前的异常标记
        profiles[env] = { ...prev, ...out, accountState: 'ok', accountStateAt: new Date().toISOString() };
        /**
         * 把识别到的用户名写回 `config/user.json`（2026-11-13）：
         * 不写回去的话，下次抓资料还得再"从登录态识别"一遍，而且
         * 采集器 / 发布器的 `resolveUsernameForEnv()` 读的是配置 —— 空的话它们也用不了。
         */
        try {
          const backfill = String(out.username || '').replace(/^@/, '').trim();
          if (backfill) {
            const cfgPath = path.join(DATA, 'config', 'user.json');
            if (fs.existsSync(cfgPath)) {
              const c = fs.readJsonSync(cfgPath);
              const hit = (c.accounts || []).find((a) => [a.bitEnvId, a.browserEnv, a.name]
                .filter(Boolean).map((x) => String(x).toUpperCase()).includes(env));
              if (hit && String(hit.username || '').trim() !== backfill) {
                hit.username = backfill;
                if (!hit.platform) hit.platform = 'instagram';
                fs.writeJsonSync(cfgPath, c, { spaces: 2 });
                console.log(`  💾 用户名已写回配置：@${backfill}`);
              }
            }
          }
        } catch (e) {
          console.log(`  ⚠️ 用户名写回配置失败（不影响本次结果）：${String(e.message || e)}`);
        }
      }
      rec.ok = true;
      rec.data = out;
      // 汇总行也要显示**识别后**的用户名（不然自动识别的号会显示成 "@"）
      rec.username = out.username || wantUser || '';
    } catch (e) {
      rec.note = String(e.message || e);
      console.log(`  ❌ ${rec.note}`);
    } finally {
      if (page) { try { await closeFoxPage(env, API); } catch { /* ignore */ } }
    }
    results.push(rec);
    if (GAP_SEC > 0 && i < list.length - 1) await sleep(GAP_SEC * 1000);
  }

  if (!DRY) {
    fs.ensureDirSync(path.dirname(PROFILES_FILE));
    fs.writeFileSync(PROFILES_FILE, `${JSON.stringify(profiles, null, 2)}\n`, 'utf8');
    console.log(`\n💾 已写入 ${PROFILES_FILE}`);
  }

  const ok = results.filter((r) => r.ok).length;
  console.log('\n════════ 汇总 ════════');
  for (const r of results) {
    console.log(`${r.ok ? '✅' : '❌'} ${r.env} @${r.username}${r.ok ? '' : ` —— ${r.note}`}`);
  }
  console.log(`\n成功 ${ok}/${results.length}`);
  /**
   * 2026-12-07 真机踩到：`process.exit()` 直接退，Windows 上会崩在
   *   `Assertion failed: !(handle->flags & UV_HANDLE_CLOSING), src\win\async.c:94`
   * 退出码变成 `-1073740791`(0xC0000409)。
   *
   * 此时**资料已经写盘成功了**（上面那行「💾 已写入」），但主进程只看退出码，
   * 界面就报「❌ 失败」—— 假失败，比真失败更误导人。
   *
   * 改成：先设 exitCode，给事件循环 300ms 让 CDP/管道 handle 收干净，再硬退。
   */
  const code = ok === results.length ? 0 : (ok === 0 ? 1 : 3);
  process.exitCode = code;
  setTimeout(() => process.exit(code), 300);
}

const isMain = process.argv[1] && process.argv[1].includes('ins-profile-sync');
if (isMain) {
  main().catch((e) => {
    console.error('\n❌ 资料同步失败:', e && e.stack ? e.stack : e);
    process.exit(1);
  });
}

export { EXTRACT };
