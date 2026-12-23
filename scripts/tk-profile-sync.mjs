/**
 * 拉取 TikTok 账号资料：头像 / 昵称 / 粉丝 / 关注 / 赞 / 地区
 *
 * 用法：
 *   node scripts/tk-profile-sync.mjs                # 全部环境（跳过没有用户名的）
 *   node scripts/tk-profile-sync.mjs --only TK01    # 只跑一个
 *   node scripts/tk-profile-sync.mjs --stale 24     # 只要超过 24 小时没更新的
 *   node scripts/tk-profile-sync.mjs --dry-run
 *
 * 产出：<DATA_DIR>/data/account-profiles.json + <DATA_DIR>/data/avatars/<env>.jpg
 * 界面（账号页）读它来显示头像与数据，登录完可以自动补。
 *
 * 为什么不做数据接口调用：TikTok 的 /api/user/detail 需要 X-Bogus 签名，
 * 直接请求必然 403。走真实页面 DOM 反而稳（跟人工看的一致）。
 */
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { openFoxPage, closeFoxPage } from '../src/collector/foxpw.js';
import { judgeProfileCompleteness, isNavigationInterrupted } from '../src/profile-quality.js';
import { guardUsernameWrite, findUsernameOwners, normUsername } from '../src/account-ledger.js';
import { externalLinkOf } from '../src/profile-link.js';
// 页面读取逻辑只有一份（2026-12-20）：改资料脚本也用它，别再各写一套 ——
// 两套实现漂移正是「抓资料修好了、改资料还把旧头像写回去」的来源。
import { PROFILE_EXTRACT as EXTRACT, avatarUrlOf, keepCount } from '../src/tk-profile-read.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const API = process.env.FOXPROFILE_API || 'http://127.0.0.1:8000/api/v1';
/**
 * 2026-12-06 修（True bug，和 2026-12-02 在 tk-login-batch.mjs 修的是同一个坑，这里漏改了）：
 * 数据目录由主进程用 XNOWPOST_DATA_DIR 传下来（生产是 C:\XNOWPost-data），
 * 硬编码 %APPDATA%\xnowpost 会读到另一套**旧的空数据** ——
 * 表现就是：点「抓资料」打印「目标 0 个环境」，登录也记不进账号库。
 * 命令行手跑（没这个变量）时仍回退 %APPDATA%，方便临时调试。
 */
const APP_DATA = process.env.XNOWPOST_DATA_DIR
  ? path.resolve(String(process.env.XNOWPOST_DATA_DIR || "").trim())
  : (process.env.APPDATA ? path.join(process.env.APPDATA, 'xnowpost') : path.join(ROOT, 'runtime'));
const APP_CFG = path.join(APP_DATA, 'config', 'user.json');
const STATE_FILE = path.join(APP_DATA, 'data', 'env-accounts.json');
const PROFILES_FILE = path.join(APP_DATA, 'data', 'account-profiles.json');
const AVATAR_DIR = path.join(APP_DATA, 'data', 'avatars');

const argv = process.argv.slice(2);
const has = (k) => argv.includes(k);
const val = (k, d = '') => {
  const i = argv.indexOf(k);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};

const ONLY = val('--only').toUpperCase();
const DRY = has('--dry-run');
const GAP = Number(val('--gap', '3')) || 3;
const STALE_HOURS = Number(val('--stale', '0')) || 0;
/**
 * 2026-12-07 老板真机：「你现在跑的是那个 分不清平台吗」。
 *
 * 真的分不清。这个脚本是 **TikTok 专用**的，但环境集合取自
 * `cfg.accounts` + `state` 的全部键 —— 里面混着 INS01/02/04/05/06/07/11。
 * 不带 `--only` 跑一次，它会去开 Instagram 环境然后走 TikTok 的资料卡选择器，
 * 结果每条都报「页面没加载出资料卡（可能被验证/未登录）」—— 7 个号白跑一遍。
 *
 * 现在按环境名前缀收口：非 TK 环境一律跳过，并把跳过的数量打出来，
 * 免得以后有人再以为「全量抓资料」是全平台。
 */
const ONLY_MISSING = has('--missing');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readJson = (f) => {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8')) || {};
  } catch (_) {
    return {};
  }
};
const writeJson = (f, o) => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(o, null, 2));
};

/**
 * 页面内取账号信息（注册时间 / 邮箱 / 内部昵称）。
 * 注意：这个接口的 country_code 实测是 0（网页端不给地区），
 * 所以地区只能靠账号文件里那一列，接口只用来拿 create_time。
 */
const FETCH_INFO = async () => {
  const out = { createTime: '', email: '', screenName: '', region: '' };
  try {
    const r = await fetch('/passport/web/account/info/?aid=1988&app_language=en&channel=tiktok_web&device_platform=web', {
      credentials: 'include',
    });
    const j = await r.json();
    const d = (j && j.data) || {};
    if (d.create_time) out.createTime = new Date(Number(d.create_time) * 1000).toISOString();
    out.email = d.email || '';
    out.screenName = d.screen_name || '';
    // 万一以后接口开始给地区，这里能自动接上
    const reg = d.region || d.region_code || d.country || '';
    if (reg && reg !== '0') out.region = String(reg).toUpperCase();
  } catch (_) {
    /* 拿不到就算了 */
  }
  return out;
};

function regionFromAccountFile(env, cfg, state) {
  const acc = (cfg.accounts || []).find((a) => String(a.bitEnvId || '').toUpperCase() === env) || {};
  const st = state[env] || {};
  const raw = String(acc.region || st.region || '').trim().toLowerCase();
  const map = { gb: 'GB', uk: 'GB', us: 'US', de: 'DE', fr: 'FR', jp: 'JP', ca: 'CA', au: 'AU' };
  return map[raw] || (raw ? raw.toUpperCase() : '');
}

async function main() {
  const cfg = readJson(APP_CFG);
  const state = readJson(STATE_FILE);
  const profiles = readJson(PROFILES_FILE);

  // 环境 → 用户名
  const targets = [];
  const skippedOther = [];        // 不是 TK 前缀（INS/YT …），本脚本不管
  const skippedHaveProfile = [];  // --missing 模式下已有头像、跳过
  const envs = new Set([
    ...(cfg.accounts || []).map((a) => String(a.bitEnvId || a.browserEnv || '').toUpperCase()),
    ...Object.keys(state),
  ]);
  for (const env of [...envs].filter(Boolean).sort()) {
    if (ONLY && env !== ONLY) continue;
    // 平台收口（2026-12-07）：这个脚本只认 TK 前缀，INS/YT 不属于它管
    if (!/^TK\d+$/i.test(env)) {
      skippedOther.push(env);
      continue;
    }
    const acc = (cfg.accounts || []).find((a) => String(a.bitEnvId || a.browserEnv || '').toUpperCase() === env) || {};
    const username = String(acc.username || (state[env] || {}).username || '').trim();
    if (!username) continue;
    /**
     * 2026-12-07 老板：「只需要跑没跑的」。
     * 原来只有 `--stale N`（按小时判新鲜），默认 0 = 全都重跑一遍。
     * `--missing` 换成**有没有抓过**这个判据：没有 avatarUrl 才跑。
     */
    if (ONLY_MISSING && profiles[env] && profiles[env].avatarUrl) {
      skippedHaveProfile.push(env);
      continue;
    }
    if (STALE_HOURS > 0) {
      const at = profiles[env] && profiles[env].fetchedAt ? Date.parse(profiles[env].fetchedAt) : 0;
      if (at && Date.now() - at < STALE_HOURS * 3600 * 1000) continue;
    }
    targets.push({ env, username });
  }

  console.log('');
  console.log('  ═══ TikTok 账号资料拉取 ═══');
  console.log(`  FoxProfile: ${API}`);
  console.log(`  目标 ${targets.length} 个环境${DRY ? '（预演，不启动浏览器）' : ''}`);
  for (const t of targets) console.log(`   · ${t.env}  @${t.username}`);
  if (skippedOther.length) {
    console.log(`   （跳过 ${skippedOther.length} 个非 TikTok 环境：${skippedOther.join(' ')}）`);
  }
  if (skippedHaveProfile.length) {
    console.log(`   （跳过 ${skippedHaveProfile.length} 个已有头像的环境：${skippedHaveProfile.join(' ')}）`);
  }
  console.log('');

  if (DRY || !targets.length) {
    if (!targets.length) console.log('  没有可拉取的环境（先登录账号，或在配置页填用户名）');
    return;
  }

  fs.mkdirSync(AVATAR_DIR, { recursive: true });
  let ok = 0;
  let bad = 0;

  for (const { env, username } of targets) {
    console.log(`  ── ${env} @${username} ──`);
    let closed = false;
    try {
      const { page } = await openFoxPage(env, API, { minimize: true });   // 只读：不用看窗口，缩到任务栏
      // ⚠️ 必须带 cache-buster：2026-10-20 实测，不带参数的 /@user 会被 Camoufox/TikTok 边缘缓存住，
      // 读回来的是**上一次**的昵称/简介/头像地址（用户口径「资料抓的不准」就是它），
      // 而错得"很像真的"（字段齐全、头像也能下载），比报错更难发现。
      const profileUrl = `https://www.tiktok.com/@${encodeURIComponent(username)}?lang=en&_r=${Date.now()}`;
      // 2026-10-21 13:41 实测：TikTok 自己会把带参数的地址**跳回干净地址**
      // （`Navigation ... is interrupted by another navigation to https://www.tiktok.com/@user`），
      // Playwright 把这个跳转当成异常抛出来 → 整轮判失败，而页面其实已经打开了。
      // 这种"页面自己跳转"对我们无害（目标还是同一个主页），容忍它，继续等资料卡。
      try {
        await page.goto(profileUrl, { waitUntil: 'commit' });
      } catch (e) {
        const msg = String(e?.message || '');
        if (!/interrupted by another navigation|NS_BINDING_ABORTED|navigation aborted/i.test(msg)) throw e;
        console.log('     ↪️ 页面自己跳回了不带参数的地址（TikTok 会去掉 ?_r=），继续等资料卡');
      }
      // 等资料卡出现（最多 25 秒）；头像 <img> 真的加载出来（naturalWidth>=40）才算数
      let data = null;
      for (let i = 0; i < 25; i++) {
        await page.waitForTimeout(1000);
        data = await page.evaluate(EXTRACT).catch(() => null);
        if (data && (data.nickname || data.followers) && data.avatarLoaded) break;
      }
      // 被打断/读到空 → 再试一次（TikTok 去掉参数后可能直接吃缓存；换一种参数再要一次）
      if (!data || (!data.nickname && !data.followers)) {
        console.log('     🔁 第一次没读到资料卡，换参数再要一次...');
        try {
          await page.goto(`https://www.tiktok.com/@${encodeURIComponent(username)}?lang=en&_t=${Date.now()}`, {
            waitUntil: 'commit',
          });
        } catch (e) {
          if (!isNavigationInterrupted(e)) throw e;
        }
        for (let i = 0; i < 25; i++) {
          await page.waitForTimeout(1000);
          data = await page.evaluate(EXTRACT).catch(() => null);
          if (data && (data.nickname || data.followers) && data.avatarLoaded) break;
        }
      }
      if (!data || (!data.nickname && !data.followers)) {
        throw new Error('页面没加载出资料卡（可能被验证/未登录）');
      }
      if (data.blocked && !data.followers) throw new Error('页面要求登录或人机验证');
      // 再读一遍：两次一致才采信（防止拿到半渲染的中间态）
      await page.waitForTimeout(2500);
      const data2 = await page.evaluate(EXTRACT).catch(() => null);
      if (data2 && (data2.nickname || data2.followers)) {
        const diff = ['nickname', 'bio', 'followers', 'following', 'likes'].filter((k) => data2[k] !== data[k]);
        if (diff.length) console.log(`     ℹ️ 两次读数不一致（${diff.join('/')}）→ 用后一次`);
        data = data2;
      }

      let info = { createTime: '', email: '', screenName: '', region: '' };
      try {
        info = (await page.evaluate(FETCH_INFO)) || info;
      } catch (_) {
        /* 拿不到就算了 */
      }
      // 地区：接口不给 → 用账号文件里那一列（登录时写进状态文件）
      let region = info.region || regionFromAccountFile(env, cfg, state);

      // 头像落盘（CDN 图不需要登录态）
      // 除了存图，还要存**内容哈希**：只比 URL 会被签名参数骗过去，
      // 只有哈希才能回答「线上这张到底换没换」（2026-10-20 被平台换回头像就是这样发现的）。
      const prev = profiles[env] || {};
      let avatarFile = '';
      const downloadAvatar = async (url) => {
        const sep = url.includes('?') ? '&' : '?';
        const res = await fetch(`${url}${sep}_cb=${Date.now()}`, {
          headers: { 'User-Agent': 'Mozilla/5.0', 'Cache-Control': 'no-cache' },
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length < 500) throw new Error(`图片太小（${buf.length} 字节）`);
        return buf;
      };
      /**
       * 取哪个头像地址：页面 JSON 优先，DOM 兜底（2026-12-20）。
       * 只用 DOM 会一直抓回旧图 —— 取证写在 src/tk-profile-read.js 的 avatarJsonOf 上方。
       */
      const avatarSrc = avatarUrlOf(data);
      if (avatarSrc && /^https?:/.test(avatarSrc)) {
        try {
          let usedSrc = avatarSrc;
          let buf = await downloadAvatar(usedSrc);
          let sha = crypto.createHash('sha1').update(buf).digest('hex');
          // 和上次一模一样时再确认一次：可能页面上还是缓存的旧 src
          if (prev.avatarSha && sha === prev.avatarSha) {
            await page.waitForTimeout(3000);
            const again = await page.evaluate(EXTRACT).catch(() => null);
            const againSrc = avatarUrlOf(again);
            // 比「去掉签名参数」的地址：CDN 每次请求签名都不同，
            // 直接比整串会让「确实没变」也进这个分支，白等 3 秒还多下一次图
            // 更准一层：先比 URL 里的 32 位资源 ID（同一张图的 avatarLarger /
            // avatarMedium 只差 CDN 域名与尺寸，路径不同但资源 ID 相同）
            const keyOf = (u) => {
              const s = String(u || '');
              const m = s.match(/([0-9a-f]{32})/);
              return m ? m[1] : s.split('?')[0];
            };
            if (againSrc && keyOf(againSrc) !== keyOf(usedSrc)) {
              console.log('     ℹ️ 头像地址变了（刚才是缓存的旧地址）→ 重新下载');
              usedSrc = againSrc;
              buf = await downloadAvatar(usedSrc);
              sha = crypto.createHash('sha1').update(buf).digest('hex');
            }
          }
          const f = path.join(AVATAR_DIR, `${env}.jpg`);
          fs.writeFileSync(f, buf);
          avatarFile = f;
          // 写回的 avatarUrl 用真正下载的那条，排错时能一眼看出源来自 JSON 还是 DOM
          data.avatar = usedSrc;
          data.avatarSha = sha;
          if (prev.avatarSha && prev.avatarSha !== sha) {
            console.log(`     🖼️ 头像内容变了：${prev.avatarSha.slice(0, 8)} → ${sha.slice(0, 8)}`);
          }
          if (!data.avatarJson) {
            console.log('     ⚠️ SSR JSON 没取到头像地址 → 退回页面 DOM 的 <img>（那可能是旧图）');
          }
        } catch (e) {
          console.log(`     ⚠️ 头像下载失败：${e.message}`);
          // 下载失败就保留上一次的结论，别把已有信息抹掉
          data.avatarSha = prev.avatarSha || '';
          // URL 也要留住：SSR JSON 有值但下载失败时 data.avatar 可能还是空的，
          // 空 avatarUrl 配非空 avatarSha 会让 profile-quality 误判「没头像」
          data.avatar = data.avatar || prev.avatarUrl || '';
        }
      }

      /**
       * 账号名的来源优先级：页面 DOM > 接口 screen_name > config 手填。
       *
       * 2026-12-09 修的坑：原来这里直接 `|| username` 退回 config 手填值，
       * 而新建环境时 config 的用户名常是从老环境复制过来的 ——
       * TK12/13/14 的名字就这么被抄成了 TK04/01/03，账号页因此把三个**不同的号**
       * 显示成「重复绑定」，老板信了、删过环境。来源记进 `usernameSource`。
       *
       * 2026-12-10 复审⑥：`screen_name` 不一定是 handle，也可能是「XNOW·官方｜涨粉节点」
       * 这种显示名，直接当用户名会把资料库搅得更脏。只接受长得像 handle 的形态
       * （2~30 位、字母数字下划线点、不含空格与中文）。
       */
      const looksLikeHandle = (s) => /^@?[A-Za-z0-9._]{2,30}$/.test(String(s || '').trim());
      const handlePage = String(data.handle || '').replace(/^@/, '').trim();
      const rawScreen = String(info.screenName || '').trim();
      const handleApi = looksLikeHandle(rawScreen) ? rawScreen.replace(/^@/, '') : '';
      let handle = handlePage || handleApi || username;
      const handleSource = handlePage ? 'page' : handleApi ? 'api' : username ? 'config' : '';
      if (handleSource === 'config') {
        console.log(`     ⚠️ ${env} 页面和接口都没拿到 @用户名，沿用配置里手填的「${username}」（判断重复时会当成不可信来源）`);
      }
      /**
       * 2026-12-13 补（老板第三次问「怎么又重名了」，前两次只加了日志没设防）：
       * 配置里手填的用户名**本身就是重名源头** —— 新建环境时它常是从上一个环境复制过来的，
       * 于是 TK12/13/14 的名字被抄成了 TK04/01/03。这里在**写回台账之前**先查重：
       *   · 来源是 config 且这个名字已被别的环境占用 → 不写回，只把资料存下来并标 `usernameUntrusted`
       *   · 来源是 page/api（真打开那个号抓到的）→ 允许覆盖，那是号真改名了
       * 台账一旦被写脏，界面就会报「重复绑定」、老板就会删环境 —— 宁可少写一条。
       */
      let untrustedDup = '';
      if (handleSource === 'config') {
        const owners = (findUsernameOwners(state, { platform: 'tiktok' }).get(normUsername(handle)) || [])
          .filter((e) => e !== String(env).toUpperCase());
        if (owners.length) {
          untrustedDup = owners.join('、');
          console.log(`     ⛔ ${env} 配置里的「${handle}」其实是 ${untrustedDup} 的号 → 不写回台账（资料照存，标记为不可信）`);
        }
      }
      // 「No bio yet.」是 TikTok 的空简介占位文案，不是用户写的简介 —— 存成空串，
      // 否则界面/日报会把平台的默认提示当成"他自己写的"，这也是"资料不准"的一种。
      const bioRaw = String(data.bio || '').trim();
      const bio = /^no bio yet\.?$/i.test(bioRaw) ? '' : bioRaw;
      /**
       * 主页外链：解包 TikTok 跳转页 + 剔掉站内链接，口径与改资料脚本的读回校验共用一份。
       * 页面没渲染出链接区（抓早了 / 改版）时保留上次的值，别把老板挂好的网址抹成空串；
       * 只有确认看到了链接区，才认「这个链接确实没了」。
       */
      const externalUrl = externalLinkOf(data.linkHref || '')
        || (data.linkSeen ? '' : (prev.externalUrl || ''));
      const sha = data.avatarSha || prev.avatarSha || '';
      /**
       * 「平台把头像换回了」判定（2026-12-20 重写，老板现场：改成功却挂红标）。
       *
       * 旧写法只要 `sha !== intended` 就打标，可 `intended` 只在改资料脚本
       * 「45 秒内看到页面头像地址变化」时才更新 —— TikTok 换头像经常几分钟才生效，
       * 那一次整块被跳过 → intended 永远停在更早的一次。于是线上已经是老板刚换的
       * 新图，这里还拿两周前的记录去比，一比就不等，界面挂「头像被换回」，
       * 看的人自然以为没改成功。
       *
       * 现在多两条「认账」分支，都表示"线上这张其实就是我们自己换的，只是记录没跟上"：
       *   · prev.avatarPendingAt —— 上次改头像时平台还没生效，脚本主动记了待核实
       *   · prev.avatarChangedAt > prev.avatarIntendedAt —— 我们最后一次上传之后，
       *     线上头像已经变过，说明那次上传后来生效了，旧的 intended 作废
       * 认账时把 intended 归到当前线上哈希并清掉标记；只有真的"我们传完后平台又变回去"
       * 才继续挂标。
       */
      let intended = prev.avatarIntendedSha || '';
      let intendedAt = prev.avatarIntendedAt || '';
      let pendingAt = prev.avatarPendingAt || '';
      // 这一拍的 intended 是「认账认来的」还是「改头像时真记下的」。
      // 认账只许发生一次：否则平台把头像回滚成旧图时，会被下一次认账继续吞掉，
      // 「被换回」永远报不出来。
      let adopted = !!prev.avatarIntendedAdopted;
      let reverted = !!(intended && sha && sha !== intended);
      if (reverted) {
        /**
         * 认账判据（复审两轮之后收紧到这里）。
         *   · 只认「上次改头像时平台还没生效」留下的待核实标记，且 24 小时内；
         *   · 还必须确认线上换成了**改之前没见过的那张**（`sha !== prev.avatarSha`）——
         *     平台把头像回滚就是又变回改之前那张，这条不成立，照样报「被换回」。
         * 不拿 `avatarChangedAt > avatarIntendedAt` 当证据：这两个时间戳是同一轮
         * 相邻两行写进去的，先后顺序跨毫秒就会倒挂（复审 P2）。
         */
        /**
         * 2 小时就够（2026-12-20 复审 P1-5：原来是 24 小时，等于一整天里平台真把头像
         * 换回旧图也会被当成"还没生效"吞掉）。TikTok 换头像的实际生效窗口是分钟级。
         */
        const fresh = !!pendingAt && Date.now() - Date.parse(pendingAt) < 2 * 3600 * 1000;
        /**
         * 「改之前那张」的基准（复审 P0-1）：改资料超时顶源图时会把 `avatarSha` 写成源图哈希，
         * 真正的线上旧图哈希存在 `avatarShaBefore`。两个字段都认，后者优先。
         */
        const beforeSha = String(prev.avatarShaBefore || prev.avatarSha || '');
        const unchanged = !!sha && sha === beforeSha;
        const becameNewImage = !!sha && sha !== beforeSha;
        /**
         * 「传了，但平台还没生效」（2026-12-20 第二轮）。
         *
         * 改资料脚本现在超时也会把源图落成本地缩略图，并把 sha/意图记成源图的哈希；
         * 这时线上若**还是改之前那张**，`sha !== intended` 会成立 —— 但那是延迟，不是回滚。
         * 只要待核实标记新鲜且线上一点没变，就保持 pending、不挂「被换回」。
         */
        if (pendingAt && fresh && unchanged) {
          console.log(
            `  ⏳ ${env} 头像还在等平台生效（上传 ${intended.slice(0, 8)}，线上仍是 ${sha.slice(
              0,
              8,
            )}）→ 保持待核实，不挂「被换回」`,
          );
          reverted = false;
        } else if (!adopted && becameNewImage && (fresh || !pendingAt)) {
          console.log(
            `  ℹ️ ${env} 线上头像换成了一张记录之外的新图（记录 ${intended.slice(0, 8)} → 线上 ${sha.slice(
              0,
              8,
            )}，改之前是 ${String(prev.avatarSha || '').slice(0, 8) || '空'}）→ 按"我们换的那张延迟生效"认账`,
          );
          intended = sha;
          intendedAt = new Date().toISOString();
          pendingAt = '';
          adopted = true;
          reverted = false;
        } else if (pendingAt && !fresh) {
          // 过期标记一次性消费掉，否则以后真被换回时会被它一直盖住
          pendingAt = '';
        }
      }
      /**
       * 计数/昵称取值的规矩（2026-12-20，复审 P1-2 的出口）：
       *   · 抓到值 → 用新值
       *   · 元素在、文本空 → 平台把这个数藏了（隐私设置）→ 清空旧值，别一直挂陈数据
       *   · 元素不在 → 页面还没渲染完 / 抓早了 → 保留上一轮的有效值
       */
      // 取值规矩只在 src/tk-profile-read.js#keepCount 里写一份（改资料脚本共用）
      const keepField = (k) => keepCount(prev, data, k);
      profiles[env] = {
        /**
         * 2026-12-13 复审第 3 条：抄来的名字**不进 username**。
         * 以前这里写 `username: handle`，哪怕 handle 是从别的环境抄来的 config 值 ——
         * 台账守住了，但界面如果从 profiles 读名字，重名现象会在界面上原样复现。
         * 现在脏名只留在 `usernameSuspect` 里供排查，`username` 留空等下次抓到真名再填。
         */
        username: untrustedDup ? '' : handle,
        usernameSuspect: untrustedDup ? handle : '',
        /** 名字从哪来的：page=页面真抓到 / api=接口 screen_name / config=配置里手填（不可全信） */
        usernameSource: handleSource,
        /** 非空 = 这个名字属于别的环境（配置抄错），不要当真名用（2026-12-13 加） */
        usernameUntrusted: untrustedDup,
        // 昵称同理：空值不覆盖旧值，否则抓到一半就写盘会把名字清空（复审 P1-2）
        nickname: data.nickname || prev.nickname || '',
        /**
         * 只存**文件名**（2026-12-07）。
         *
         * 以前存的是 `path.join(AVATAR_DIR, env + '.jpg')` 的绝对路径快照，
         * 数据目录一搬（`%APPDATA%\xnowpost` → `C:\XNOWPost-data`）记录就全指旧目录，
         * 界面表现为「几个号没头像」且不报错。读方
         * `electron/main.js` 的 `resolveAvatarFile` 会拼当前数据目录。
         */
        // 下载失败时别把已有文件名抹成空（读方会回落到标准路径，但 json 里的记录就丢了）；
        // 历史数据里可能是绝对路径快照，这里一律归成纯文件名（口径见上面 avatarFile 注释）
        avatarFile: avatarFile
          ? path.basename(avatarFile)
          : prev.avatarFile
            ? path.basename(String(prev.avatarFile))
            : '',
        avatarUrl: data.avatar || '',
        avatarSha: sha,
        avatarChangedAt:
          prev.avatarSha && sha && prev.avatarSha !== sha
            ? new Date().toISOString()
            : prev.avatarChangedAt || prev.fetchedAt || '',
        // 改资料脚本上传成功后写进来，用来判断"线上这张还是不是我们传的那张"
        avatarIntendedSha: intended,
        avatarIntendedAt: intendedAt,
        avatarPendingAt: pendingAt,
        avatarIntendedAdopted: adopted,
        // 「改前线上哈希」只在还没判完时留着（真回滚要它来人工核对），认账后清掉
        avatarShaBefore: reverted ? String(prev.avatarShaBefore || '') : '',
        avatarReverted: reverted,
        avatarRevertedAt: reverted ? prev.avatarRevertedAt || new Date().toISOString() : '',
        followers: keepField('followers'),
        following: keepField('following'),
        likes: keepField('likes'),
        bio,
        externalUrl,
        verified: !!data.verified,
        region,
        createTime: info.createTime || '',
        email: info.email || '',
        /**
         * 改名冷却的时间戳（改资料脚本写，界面按它算"几天内不能再改"）。
         * 这个写回对象是**新建**的、不带 `...prev`，漏列的键会被整条丢掉 ——
         * 以前就漏了这两个，每跑一次「抓资料」冷却就重置一次（复审 P1-4）。
         */
        nameChangedAt: prev.nameChangedAt || '',
        usernameChangedAt: prev.usernameChangedAt || '',
        fetchedAt: new Date().toISOString(),
      };
      writeJson(PROFILES_FILE, profiles);
      if (reverted) {
        console.log(
          `  ⚠️ ${env} 头像已经不是我们上传的那张了（线上 ${sha.slice(0, 8)} ≠ 上传 ${intended.slice(0, 8)}）→ 疑似被平台换回`,
        );
      }

      // 顺手把真实用户名补进状态文件
      /**
       * 2026-12-13：写台账前必须过守卫（同一个号被别的环境占着就不写，见 src/account-ledger.js）。
       * 以前这里是 `state[env] = {...state[env], username: handle}` 无条件覆盖 ——
       * 就是它把 TK12/13/14 的名字抄成 TK04/01/03，也是老板第三次问「怎么又重名」的现场。
       * 只有页面/接口真抓到的名字才允许改已有的值（号真改名了），config 兜底值只用来补空。
       */
      if (untrustedDup) {
        // 已判定是抄来的名字：一个字都不写进台账
      } else {
        const g = guardUsernameWrite(state, env, handle, {
          platform: 'tiktok',
          source: handleSource,
          force: handleSource === 'page' || handleSource === 'api',
        });
        if (g.write) {
          state[env] = { ...(state[env] || {}), username: g.username };
          writeJson(STATE_FILE, state);
        } else if (g.reason === 'dup') {
          console.log(`     ⛔ ${env} 的「${handle}」已被 ${(g.conflictWith || []).join('、')} 占用 → 台账不写，避免出现重复绑定`);
        } else if (g.reason === 'would-overwrite') {
          console.log(`     ⚠️ ${env} 台账里是「${g.previous}」，这次抓到「${handle}」（来源 ${handleSource || '未知'}）→ 保留原值，人工确认后再改`);
        }
      }

      // ⚠️ 抓到了 ≠ 资料是好的：2026-10-20 23:36 实测 TK07 昵称被平台退回成用户名、简介为空，
      // 旧代码照样打 ✅，看日志的人会以为一切正常。现在把这种情况单独标出来。
      const nickStr = String(data.nickname || '').trim();
      // 判定口径与单测共用一份（tests/unit/profile-quality.test.js）
      const { problems } = judgeProfileCompleteness({
        username: handle, nickname: nickStr, bio, avatarUrl: data.avatar, avatarSha: sha,
      });
      const mark = problems.length ? '⚠️' : '✅';
      console.log(
        `  ${mark} ${env} ${nickStr || handle} · 粉丝 ${data.followers || '?'} / 关注 ${data.following || '?'} / 赞 ${data.likes || '?'} · 地区 ${region || '?'}`,
      );
      if (externalUrl) console.log(`     🔗 主页链接: ${externalUrl.slice(0, 80)}`);
      if (problems.length) {
        console.log(`     ↳ ${problems.join('、')}（资料抓取成功，但账号资料不完整，多半是平台侧改的）`);
      }
      ok++;
    } catch (e) {
      console.log(`  ❌ ${env} 失败：${e.message}`);
      bad++;
    } finally {
      if (!closed) {
        try {
          await closeFoxPage(env, API);
        } catch (_) {
          /* 已经关了 */
        }
        closed = true;
      }
    }
    await sleep(GAP * 1000);
  }

  console.log('');
  console.log(`  合计：成功 ${ok} 个，失败 ${bad} 个`);
  console.log(`  资料文件：${PROFILES_FILE}`);
}

main().catch((e) => {
  console.log(`  ❌ 拉取失败：${e.message}`);
  process.exitCode = 1;
});
