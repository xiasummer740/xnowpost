/**
 * 修改 TikTok 账号资料：头像 / 名字（昵称）/ 用户名 / 个人简介
 *
 * 用法：
 *   node scripts/tk-profile-edit.mjs --only TK01 --name "Cora" --bio "UK lifestyle" --avatar D:\\img\\a.jpg
 *   node scripts/tk-profile-edit.mjs --only TK01 --name "Cora" --dry-run     # 只填不保存（推荐先跑）
 *   node scripts/tk-profile-edit.mjs --job C:\\path\\jobs.json                # 批量（界面走这条）
 *
 * job 文件格式：
 *   { "dryRun": false, "jobs": [ { "env":"TK01", "name":"...", "bio":"...",
 *                                 "newUsername":"...", "avatar":"C:\\a.jpg",
 *                                 "link":"https://example.com" } ] }
 *   字段缺省 = 不改那一项。
 *
 * 平台限制（网页版实测）：
 * - 用户名全站唯一，通常 30 天改一次；
 * - 昵称（Name）7 天才能改一次；
 * - 简介最多 80 字。
 *
 * 判定成败的方式：**保存后回主页读回头像 URL / 昵称 / 简介**，一致才算成功。
 * 不靠页面上的错误文案猜（TikTok 的 class 名里带 error 的容器到处都是，之前误判过）。
 */
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { openFoxPage, closeFoxPage } from '../src/collector/foxpw.js';
import { avatarReadbackPlan, avatarRetryDelayMs } from '../src/avatar-verify.js';
import { nameAllowed, usernameAllowed } from '../src/rename-cooldown.js';
import { externalLinkOf } from '../src/profile-link.js';
// 主页资料的正确读法（含计数、SSR JSON 里的权威头像地址）只有一份：
// 「抓资料」脚本用同一模块，改完资料这边才不会把过期 CDN 地址当成「现在的头像」。
import { readProfileData, avatarUrlOf, keepCount, comparableAvatarUrls } from '../src/tk-profile-read.js';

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
const CFG_FILE = path.join(APP_DATA, 'config', 'user.json');
const STATE_FILE = path.join(APP_DATA, 'data', 'env-accounts.json');
const PROFILES_FILE = path.join(APP_DATA, 'data', 'account-profiles.json');
const AVATAR_DIR = path.join(APP_DATA, 'data', 'avatars');
const SHOT_DIR = process.env.XNOWPOST_SHOTS || path.join(APP_DATA, 'output', 'edit-shots');

const argv = process.argv.slice(2);
const has = (k) => argv.includes(k);
const val = (k, d = '') => {
  const i = argv.indexOf(k);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};

const ONLY = val('--only').toUpperCase();
const JOB_FILE = val('--job');
const DRY = has('--dry-run');
const GAP = Number(val('--gap', '4')) || 4;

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

const SEL = {
  name: 'input[placeholder="Name"]',
  bio: 'textarea[data-e2e="edit-profile-bio-input"]',
  username: 'input[placeholder="Username"]',
  file: 'input[type=file]',
  // 网站输入框没有稳定 data-e2e：按顺序试，全不中再走 findLinkInput 的模糊兜底
  link: ['input[data-e2e="edit-profile-website-input"]', 'input[name="website"]', 'input[placeholder*="http"]'],
};

/** 页面可见元素的存在性查询（带尺寸过滤，TikTok 有很多不可见的同名元素） */
async function visible(page, sel, ms = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const ok = await page
      .evaluate((s) => {
        const el = document.querySelector(s);
        if (!el) return false;
        const r = el.getBoundingClientRect();
        return r.width > 40 && r.height > 15;
      }, sel)
      .catch(() => false);
    if (ok) return true;
    await page.waitForTimeout(700);
  }
  return false;
}

/**
 * 在弹窗范围内按文字点按钮。
 * scope='dialog' 只找「包含 Name 输入框的那个弹窗」内的元素，避免点到背后的主页按钮。
 *
 * 为什么要做 elementFromPoint 校验：TikTok 会同时渲染桌面/移动/隐藏的多份按钮，
 * 它们都有非零尺寸（只是被移出视口或被遮住），按坐标点下去等于点空 —— 之前头像
 * 「已上传但没保存」就是点到隐藏副本上。这里要求「这一点最上层的元素确实是我」。
 */
async function clickButton(page, texts, opts = {}) {
  const { scope = 'dialog', prefer = 'largest', mustBeEnabled = false } = opts;
  const box = await page.evaluate(
    ({ texts, scope, prefer, mustBeEnabled }) => {
      const norm = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, '');
      const wants = texts.map(norm);
      const nameInput = document.querySelector('input[placeholder="Name"]');
      let root = document.body;
      // 昵称 7 天冷却时 Name 输入框整块不渲染，scope='dialog' 会退化成整个 body。
      // 这种情况下不许走「被遮挡就 JS 直点」的兜底：页面级 Save 可能是别的弹窗的残留副本。
      let rootIsDialog = false;
      if (scope === 'dialog' && nameInput) {
        let el = nameInput.parentElement;
        while (el && el !== document.body) {
          const cls = String(el.className || '');
          const role = el.getAttribute && el.getAttribute('role');
          if (role === 'dialog' || /Modal|Dialog/i.test(cls)) {
            root = el;
            rootIsDialog = true;
            break;
          }
          el = el.parentElement;
        }
      }
      const diag = [];
      const good = [];
      // 2026-12-07：VM 屏幕 1226x877，Edit profile 弹窗比视口长，Save 落在滚动区下方 →
      // 下面 :139 的 inView 恒为 false → good 为空 → clicked:false，三次重试全空点。
      // 实测截图 .snapshot/tk01-save-fail.png（名字/简介都填对了，就是保存点不到）。
      // 先把候选滚进视口再统一测量，scrollIntoView 是同步的（不带 behavior:'smooth'）。
      const cands = [];
      for (const el of root.querySelectorAll('button,div,span,a,li')) {
        if (!wants.includes(norm(el.textContent))) continue;
        cands.push(el);
      }
      for (const el of cands) {
        try {
          el.scrollIntoView({ block: 'center', inline: 'nearest' });
        } catch (_) {}
      }
      for (const el of cands) {
        const r = el.getBoundingClientRect();
        if (r.width < 28 || r.height < 15 || r.width > 520 || r.height > 120) continue;
        const disabled =
          el.disabled === true ||
          /disabled/i.test(String(el.className || '')) ||
          el.getAttribute('aria-disabled') === 'true';
        const cx = r.x + r.width / 2;
        const cy = r.y + r.height / 2;
        const inView = cx > 2 && cy > 2 && cx < window.innerWidth - 2 && cy < window.innerHeight - 2;
        // 这一点的最上层元素必须落在候选元素内部（否则说明它被遮住或是隐藏副本）
        const top = inView ? document.elementFromPoint(cx, cy) : null;
        const hit = !!(top && (top === el || el.contains(top) || top.contains(el)));
        const item = { i: cands.indexOf(el), x: cx, y: cy, area: r.width * r.height, text: String(el.textContent || '').trim(), disabled, inView, hit };
        diag.push(item);
        if (inView && hit && (!mustBeEnabled || !disabled)) good.push(item);
      }
      const pick = (arr) => {
        if (!arr.length) return null;
        arr.sort((a, b) => (prefer === 'smallest' ? a.area - b.area : b.area - a.area));
        return arr[0];
      };
      const chosen = pick(good);
      if (chosen) return { ...chosen, ok: true };
      // 兜底：按钮本身在视口内、也没禁用，只是最上层元素不是它 —— 典型是右下角实时通知卡片
      // （「XX commented: …」）盖住了 Edit profile 弹窗底部。坐标点不进去，但 JS 直接触发点击可以。
      // 2026-12-18 真机 10 号批量踩到：TK03 连点 3 次「没点到 Save」，弹窗一直不关，整号被判失败。
      // 复审 P1：root 退化成 body（没找到弹窗）时直接禁用这条兜底，别对页面级按钮乱点；
      // disabled 判定跟 good 用同一套口径（mustBeEnabled 才要求可用），否则两套标准互相打架。
      const blockedUsable =
        scope === 'dialog' && !rootIsDialog
          ? []
          : diag.filter((d) => d.inView && !d.hit && (!mustBeEnabled || !d.disabled));
      if (!good.length && blockedUsable.length) {
        const bw = pick(blockedUsable);
        // 复审 P1：不能按坐标回找 —— 同一中心常有嵌套的 button/div/span，find 取文档序第一个，
        // 很可能拿到没挂事件的包装层，点了等于没点却仍报 clicked:true。按索引取回原元素更准。
        const el2 = cands[bw.i];
        if (el2) {
          // 点击目标抬到最近的可点击祖先：内层 span 上 click() 不一定冒泡到 onClick
          window.__tkEditJsTarget = el2.closest('button,[role="button"],a') || el2;
          return { ...bw, ok: false, jsFallback: true };
        }
      }
      // 没通过校验：把候选情况带回去，方便看日志判断是「隐藏副本」还是「按钮本来就灰」
      if (diag.length) return { ...pick(diag), ok: false };
      return null;
    },
    { texts, scope, prefer, mustBeEnabled },
  );
  if (!box) return null;
  if (!box.ok) {
    if (box.jsFallback) {
      const done = await page.evaluate(() => {
        const el = window.__tkEditJsTarget;
        delete window.__tkEditJsTarget;
        if (!el || !el.isConnected) return false;
        // 复审 P2：portal 残留节点也可能 isConnected，宽度为 0 就是不可见的过期副本
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return false;
        el.click();
        return true;
      });
      if (done) return { ...box, clicked: true, viaJs: true };
    }
    // 被遮住/隐藏/禁用，点了也没用，直接告诉调用方
    return { ...box, clicked: false };
  }
  await page.mouse.click(box.x, box.y);
  return { ...box, clicked: true };
}

/** 读回指定控件的值 */
async function readField(page, sel) {
  return page.evaluate((s) => {
    const el = document.querySelector(s);
    return el ? String(el.value ?? el.textContent ?? '') : null;
  }, sel);
}

/** 填一个输入框：点进去 → 全选 → 删除 → 逐字符输入；读回不一致再整体插入一次 */
async function setField(page, sel, text) {
  const loc = page.locator(sel);
  await loc.click({ timeout: 15000 });
  await page.waitForTimeout(200);
  await page.keyboard.press('Control+a');
  await page.waitForTimeout(120);
  await page.keyboard.press('Delete');
  await page.waitForTimeout(120);
  if (String(text).includes('\n')) {
    // 多行简介（联系方式 / 网址各占一行）：逐行「打字 + 回车」——跟真人手敲一样，
    // 能正常触发页面的输入事件（insertText 一次性塞进去，TikTok 的 React 有时不认，Save 一直灰）
    const lines = String(text).split('\n');
    for (let k = 0; k < lines.length; k++) {
      if (k) await page.keyboard.press('Enter');
      if (lines[k]) await page.keyboard.type(lines[k]);
    }
  } else {
    await page.keyboard.type(text);
  }
  await page.waitForTimeout(400);
  let got = await readField(page, sel);
  if (String(got || '').trim() !== String(text).trim()) {
    await loc.click({ timeout: 15000 }).catch(() => {});
    await page.keyboard.press('Control+a');
    await page.keyboard.insertText(text);
    await page.waitForTimeout(400);
    got = await readField(page, sel);
  }
  return got;
}

/** 头像地址去掉签名参数再比：TikTok 的 refresh_token / x-signature 每次都不一样，整串比会永远「已变」 */
const avatarKey = (u) => String(u || '').split('?')[0];
/**
 * 简介比对口径：简介可以有多行（联系方式 / 网址各占一行），TikTok 主页把换行渲染成
 * <br> / 块元素，textContent 读回来换行会丢或变成空格 —— 统一压成单空格再比，
 * 否则每次保存都会误报「简介读回不一致」（2026-12-18 改成多行简介时加的）。
 */
const normBio = (s) => String(s || '').replace(/\s+/g, ' ').trim();
/** 链接比对口径：TikTok 会补/去末尾斜杠、改大小写，整串硬比会误报「没写进去」 */
const normLink = (u) => String(u || '').trim().replace(/\/+$/, '').toLowerCase();

/**
 * 找「网站」输入框。
 * 粉丝 <1000 的号 TikTok 根本不渲染这一栏 —— 返回 '' 由调用方记一条跳过，不算整个 job 失败。
 * 模糊兜底只在编辑弹窗容器里找，避免抓到页面顶部的搜索框。
 */
async function findLinkInput(page) {
  for (const sel of SEL.link) {
    const ok = await page
      .evaluate((s) => {
        const el = document.querySelector(s);
        if (!el) return false;
        const r = el.getBoundingClientRect();
        return r.width > 40 && r.height > 15;
      }, sel)
      .catch(() => false);
    if (ok) return sel;
  }
  return page
    .evaluate(() => {
      const anchor =
        document.querySelector('textarea[data-e2e="edit-profile-bio-input"]') ||
        document.querySelector('input[placeholder="Name"]') ||
        document.querySelector('input[placeholder="Username"]');
      let root = document.body;
      let el = anchor && anchor.parentElement;
      while (el && el !== document.body) {
        const role = el.getAttribute && el.getAttribute('role');
        if (role === 'dialog' || /Modal|Dialog/i.test(String(el.className || ''))) {
          root = el;
          break;
        }
        el = el.parentElement;
      }
      const cands = [...root.querySelectorAll('input')].filter((i) => {
        if (i.type === 'file' || i.type === 'password') return false;
        const r = i.getBoundingClientRect();
        if (r.width < 40 || r.height < 15) return false;
        const s = [i.name, i.placeholder, i.getAttribute('data-e2e'), i.getAttribute('aria-label')]
          .map((x) => String(x || ''))
          .join(' ');
        return /website|link|url|http/i.test(s);
      });
      if (!cands.length) return '';
      // 打标记再回传选择器：调用方直接用 setField 填，不必再猜 nth-child
      cands[0].setAttribute('data-xnow-link', '1');
      return 'input[data-xnow-link="1"]';
    })
    .catch(() => '');
}

/**
 * 等平台换头像的上限（2026-12-20 第二轮：45 秒 → 20 秒）。
 *
 * 原来 45 秒是为了「别把成功说成失败」。现在超时也不丢脸了 —— 超时后脚本会把老板选的
 * **源图**直接落成本地缩略图（见下面「未生效」分支），界面立刻就能看到新图，
 * 所以不需要为了等线上真图把批量任务拖那么久（10 个号就省 4 分钟）。
 */
const AVATAR_READBACK_TIMEOUT_MS = 20000;

/**
 * 保存后「等头像真的生效」。
 *
 * 2026-10-19 实测：点完 Save 立刻读主页，TikTok 还没刷新 → 4 个号里 3 个被误判成
 * 「头像地址没变（大概率没真正保存）」，其实全成功了。所以这里改成反复读主页，
 * 读到头像 URL 变了就收工，最多等 AVATAR_READBACK_TIMEOUT_MS（2026-12-20 起 20 秒）。
 */
async function waitAvatarEffective(page, beforeData, username) {
  const t0 = Date.now();
  let attempt = 0;
  for (;;) {
    attempt++;
    const cur = await readProfilePage(page).catch(() => ({ avatar: '', avatarJson: '' }));
    /**
     * 两边必须是同一把尺子（2026-12-20 复审 P1）：保存前读到的常常只有 DOM 缩略图
     * （`cropcenter:100:100.webp`），保存后 SSR JSON 一到手就变成 `cropcenter:1080:1080.jpeg` ——
     * 同一张图、两条路径，按 URL 直接比会得出「换了」，接着下载回来的哈希和本地一样，
     * 又反手报「可能没换成功」。`comparableAvatarUrls` 只在口径一致时才给出两个可比地址。
     */
    const [beforeUrl, afterUrl] = comparableAvatarUrls(beforeData, cur);
    const plan = avatarReadbackPlan({
      beforeUrl,
      afterUrl,
      elapsedMs: Date.now() - t0,
      timeoutMs: AVATAR_READBACK_TIMEOUT_MS,
    });
    if (plan.reason === 'changed') {
      console.log(`     ✅ 头像已生效（第 ${attempt} 次复查，用时 ${Math.round((Date.now() - t0) / 1000)}s）`);
      return { changed: true, page: cur, waits: attempt };
    }
    if (plan.done) {
      console.log(`     ⚠️ ${Math.round(AVATAR_READBACK_TIMEOUT_MS / 1000)} 秒内没读到新头像地址（可能只是延迟，稍后点「拉取资料」再看）`);
      return { changed: false, page: cur, waits: attempt };
    }
    const delay = avatarRetryDelayMs(attempt);
    console.log(`     ⏳ 头像还没刷新，${Math.round(delay / 1000)}s 后复查（第 ${attempt} 次）`);
    await sleep(delay);
    // 重新进主页：TikTok 的头像走的是另一个接口，S PA 不导航往往不重取
    await page
      .goto(`https://www.tiktok.com/@${encodeURIComponent(username)}?lang=en`, { waitUntil: 'commit' })
      .catch(() => {});
    await sleep(2500);
  }
}

/** 把线上真实头像下载下来（TikTok 已裁成 200x200 方图），界面缩略图才和真号一致 */
async function downloadAvatar(url, env) {
  if (!url) return '';
  try {
    fs.mkdirSync(AVATAR_DIR, { recursive: true });
    /**
     * 必须带 `_cb` + `no-cache`（2026-12-20，和 tk-profile-sync 的 downloadAvatar 对齐）：
     * 同一个 CDN 地址在换头像的窗口期会继续吐旧图，不带缓存指令时 Node 也可能复用连接缓存，
     * 于是「下到了新地址、存下去还是旧脸」，内容哈希一比就变成「可能没换成功」。
     */
    const sep = url.includes('?') ? '&' : '?';
    const res = await fetch(`${url}${sep}_cb=${Date.now()}`, {
      headers: { 'User-Agent': 'Mozilla/5.0', 'Cache-Control': 'no-cache' },
    });
    if (!res.ok) return '';
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 500) return '';
    const dest = path.join(AVATAR_DIR, `${env}.jpg`);
    fs.writeFileSync(dest, buf);
    const other = path.join(AVATAR_DIR, `${env}.png`);
    if (fs.existsSync(other)) fs.rmSync(other, { force: true });
    return dest;
  } catch (_) {
    return '';
  }
}

/** 读主页三件套 + 头像地址 */
/**
 * 保存后的「二次确认」。
 *
 * 2026-10-20 实测（TK01/TK02）：点完 Save，编辑资料弹窗会先关掉，紧接着 TikTok 再弹一层
 *   「Set nickname?」「You can only change your nickname once every 7 days」+ Cancel / Confirm
 * 不点 Confirm 就等于放弃改动 —— 弹窗已经关了，看起来像成功，实际一个字段都没保存。
 * 这个脚本以前只等「编辑弹窗关闭」就去年读主页，所以每次都读回旧值。
 *
 * 只在这种**明确签名**的确认框上点 Confirm；其它弹窗（放弃作品、未知框）一律不碰。
 */
const CONFIRM_SIG =
  /Set (?:your )?nickname\?|Change (?:your )?nickname\?|Set (?:your )?username\?|Change (?:your )?username\?|change your nickname once every 7 days|change your username once every 30 days|Changing your nickname|Changing your username|昵称.{0,8}(7|七)\s*天|用户名.{0,8}(30|三十)\s*天/i;

async function readConfirmSig(page) {
  return page
    .evaluate((src) => {
      const re = new RegExp(src, 'i');
      const txt = String(document.body.innerText || '').replace(/\s+/g, ' ');
      return re.test(txt) ? txt.slice(0, 240) : '';
    }, CONFIRM_SIG.source)
    .catch(() => '');
}

async function confirmSavePrompts(page, maxWaitMs = 12000) {
  const confirmed = [];
  let locked = false;
  const t0 = Date.now();
  let clicks = 0;
  while (Date.now() - t0 < maxWaitMs) {
    const sig = await readConfirmSig(page);
    if (!sig) {
      if (confirmed.length) break; // 确认过且框没了 = 收工
      // 前 4 秒没出现就认为这次改动不需要二次确认（只改简介时通常不弹）
      if (Date.now() - t0 > 4000) break;
      await page.waitForTimeout(600);
      continue;
    }
    if (clicks >= 2) break; // 最多点两次，绝不连环点
    const c = await clickButton(page, ['Confirm', '确认', '确定'], { scope: 'page', prefer: 'smallest' });
    if (!c || !c.clicked) {
      await page.waitForTimeout(800);
      continue;
    }
    clicks++;
    confirmed.push(String(sig).slice(0, 60));
    // 点完只等「框消失」，不再无条件补点第二下。
    // 2026-10-20 事故：旧版每 1.5 秒再点一次 Confirm，第二下把「刚改过的昵称」又提交一遍，
    // TikTok 于是弹「You can't change your nickname because you just changed it in the last 7 days」——
    // 那是我们自己点出来的假警报，第一次其实已经改成功（TK06 就是这样：日志报失败，主页已是新昵称）。
    let gone = false;
    for (let i = 0; i < 6 && !gone; i++) {
      await page.waitForTimeout(1000);
      gone = !(await readConfirmSig(page));
    }
    if (!gone) continue; // 框还在 = 可能真有第二层确认，允许再点一次
    const refused = await page
      .evaluate(() => {
        const t = String(document.body.innerText || '').replace(/\s+/g, ' ');
        return /can'?t change your nickname|can not change your nickname|昵称.{0,12}(不能|无法).{0,6}(改|修改)/i.test(t)
          ? t.slice(0, 200)
          : '';
      })
      .catch(() => '');
    if (refused) {
      locked = true;
      console.log('     ⚠️ TikTok 拒绝改昵称：7 天内已经改过一次（本次昵称不会生效）');
    }
    break;
  }
  return { confirmed, locked };
}

/**
 * 打开「编辑资料」弹窗，最多试 3 次。
 *
 * 2026-10-20 实测：主路径按文字点 Edit profile 有时点不到（页面上有两份同名按钮 +
 * 隐藏在视口外的副本），以前靠一次兜底 locator，兜底也失败就整号判死
 * （TK06 连续两次「编辑资料弹窗没出现」，其实再点一次就开）。
 * 现在：规范选择器优先 → 文字兜底 → 都没开就等 1.5 秒重试，最多 3 轮。
 */
/**
 * 打开页面，被"另一次导航"打断时重试。
 * 2026-10-20 实测：头像上传/保存后紧接着 goto，FoxProfile 那边上一跳还没落地，
 * 就报 `NS_BINDING_ABORTED` / `NS_ERROR_CONNECTION_REFUSED` —— 5 个号因为这一句被判失败，
 * 其实头像已经换好了（只是没走到回读）。重试 3 次即可，别把它当成号坏了。
 */
/** 轮询等 Save 变亮（TikTok 改用户名时有异步可用性校验） */
async function waitSaveEnabled(page, timeoutMs = 10000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const st = await page
      .evaluate(() => {
        const b = [...document.querySelectorAll('button')].find((x) => /^(save|保存)$/i.test(String(x.textContent || '').trim()));
        return b ? !!b.disabled : null;
      })
      .catch(() => null);
    if (st === false) return true;
    await sleep(600);
  }
  return false;
}

async function gotoSafe(page, url, tries = 3) {
  for (let i = 1; i <= tries; i++) {
    try {
      await page.goto(url, { waitUntil: 'commit' });
      return true;
    } catch (e) {
      const msg = String(e && e.message ? e.message : e);
      if (i === tries) throw e;
      console.log(`     ↻ 页面打开被打断（${msg.slice(0, 40)}…），2 秒后重试`);
      await sleep(2000);
    }
  }
  return false;
}

async function openEditModal(page) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    if (await visible(page, SEL.bio, 800)) return { ok: true, attempt, how: 'already-open' };
    let how = '';
    const loc = page.locator('[data-e2e="edit-profile-entrance"]');
    const n = await loc.count().catch(() => 0);
    if (n > 0) {
      const ok1 = await loc.click({ timeout: 12000 }).then(() => true).catch(() => false);
      if (ok1) how = 'entrance';
    }
    if (!how) {
      const e = await clickButton(page, ['Edit profile', '编辑资料'], { scope: 'page' });
      if (e && e.clicked) how = 'text';
    }
    if (how && (await visible(page, SEL.bio, 20000))) return { ok: true, attempt, how };
    await sleep(1500);
  }
  return { ok: false };
}

/**
 * 读主页（名字 / 用户名 / 简介 / 头像 / 粉丝关注赞 / 外链）。
 *
 * 2026-12-20 改：这里原来只读 DOM，头像那条尤其中招 ——
 * TikTok 换过头像后 `<img>` 的 src 还指着旧图的 CDN 地址，于是「改成功了」也把旧图写进
 * `account-profiles.json`。现在整块搬进 `src/tk-profile-read.js`（「抓资料」用的是同一份），
 * 头像按 SSR JSON 的 `avatarLarger` 优先取，取证注释在模块里的 avatarJsonOf 上方。
 *
 * 顺带把粉丝/关注/赞也读回来：改完资料界面上的数字一直停在上一轮「抓资料」的值，
 * 老板看到的就是「软件没同步」。
 */
async function readProfilePage(page) {
  const d = await readProfileData(page);
  if (!d) {
    return {
      name: '',
      handle: '',
      bio: '',
      avatar: '',
      avatarJson: '',
      linkHref: '',
      followers: '',
      following: '',
      likes: '',
      statsJson: null,
      countsSeen: {},
      verified: false,
      blocked: false,
    };
  }
  return {
    name: d.nickname || '',
    handle: String(d.handle || '').trim().replace(/^@/, ''),
    bio: d.bio || '',
    avatar: d.avatar || '',
    avatarJson: d.avatarJson || '',
    linkHref: d.linkHref || '',
    followers: d.followers || '',
    following: d.following || '',
    likes: d.likes || '',
    /**
     * SSR JSON 的计数（权威）。必须一起带出来，否则 `keepCount` 只看到 DOM 那半渲染的文本
     * → 改完资料写回的还是旧数（2026-12-20 第二轮实测 TK04 following 写成 10、线上是 17）。
     */
    statsJson: d.statsJson || null,
    countsSeen: d.countsSeen || {},
    verified: !!d.verified,
    blocked: !!d.blocked,
  };
}

/** 弹窗内的提示文字（只在「名字被限制」这类场景用，长度卡住，避免抓到页面正文） */
async function readDialogNotes(page) {
  return page.evaluate(() => {
    // 昵称 7 天冷却时 Name 输入框整块不渲染 —— 不能再只认它，改成三个控件任一当锚点
    const nameInput =
      document.querySelector('input[placeholder="Name"]') ||
      document.querySelector('input[placeholder="Username"]') ||
      document.querySelector('textarea[data-e2e="edit-profile-bio-input"]');
    if (!nameInput) return [];
    let root = document.body;
    let el = nameInput.parentElement;
    while (el && el !== document.body) {
      const cls = String(el.className || '');
      if ((el.getAttribute && el.getAttribute('role') === 'dialog') || /Modal|Dialog/i.test(cls)) {
        root = el;
        break;
      }
      el = el.parentElement;
    }
    const out = [];
    for (const node of root.querySelectorAll('div,span,p,label')) {
      if (node.children.length > 2) continue;
      const t = (node.textContent || '').trim();
      if (!t || t.length > 90) continue;
      const r = node.getBoundingClientRect();
      if (r.width < 10 || r.height < 6) continue;
      if (!/[a-z]{3,}/i.test(t)) continue;
      out.push(t);
    }
    return [...new Set(out)].slice(0, 12);
  });
}

/** 等裁剪框消失（Apply 之后会有一小段过渡，太早点 Save 会点空） */
async function waitNoCropDialog(page, ms = 12000) {  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const still = await page
      .evaluate(() => {
        const norm = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, '');
        for (const el of document.querySelectorAll('button,div,span')) {
          if (!['apply', '应用', 'next', '下一步'].includes(norm(el.textContent))) continue;
          const r = el.getBoundingClientRect();
          if (r.width > 28 && r.height > 15 && r.width < 520) return true;
        }
        return false;
      })
      .catch(() => false);
    if (!still) return true;
    await page.waitForTimeout(700);
  }
  return false;
}

/** 上传/裁剪是否还在处理中（有 loading 圈、进度条就别急着保存） */
async function waitUploadSettled(page, ms = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const busy = await page
      .evaluate(() => {
        const sels = ['[class*="loading"]', '[class*="Loading"]', '[class*="spinner"]', '[role="progressbar"]', '[class*="Uploading"]'];
        for (const s of sels) {
          for (const el of document.querySelectorAll(s)) {
            const r = el.getBoundingClientRect();
            if (r.width > 8 && r.height > 6) return true;
          }
        }
        return false;
      })
      .catch(() => false);
    if (!busy) return true;
    await page.waitForTimeout(800);
  }
  return false;
}

function buildJobs() {
  if (JOB_FILE) {
    const spec = readJson(JOB_FILE);
    const list = Array.isArray(spec.jobs) ? spec.jobs : [];
    return { dryRun: DRY || !!spec.dryRun, jobs: list };
  }
  const name = val('--name');
  const bio = val('--bio');
  const newUsername = val('--username');
  const avatar = val('--avatar');
  const link = val('--link');
  if (!ONLY) throw new Error('要么用 --job 给批量任务，要么用 --only TK01 指定单个环境');
  if (!name && !bio && !newUsername && !avatar && !link) {
    throw new Error('没有要改的字段（--name / --bio / --username / --avatar / --link）');
  }
  return { dryRun: DRY, jobs: [{ env: ONLY, name, bio, newUsername, avatar, link }] };
}

async function main() {
  const { dryRun, jobs } = buildJobs();
  const state = readJson(STATE_FILE);
  const cfg = readJson(CFG_FILE);
  const profiles = readJson(PROFILES_FILE);

  const targets = jobs
    .map((j) => {
      const env = String(j.env || '').toUpperCase();
      const acc =
        (cfg.accounts || []).find((a) => String(a.bitEnvId || a.browserEnv || '').toUpperCase() === env) || {};
      const username = String((state[env] || {}).username || acc.username || '').trim();
      return { ...j, env, username };
    })
    .filter((j) => j.env);

  console.log('');
  console.log('  ═══ TikTok 账号资料修改 ═══');
  console.log(`  FoxProfile: ${API}`);
  console.log(`  目标 ${targets.length} 个环境${dryRun ? '（演练：只填不保存）' : ''}`);
  for (const t of targets) {
    const parts = [];
    if (t.avatar) parts.push('头像');
    if (t.name) parts.push(`名字=${t.name}`);
    if (t.newUsername) parts.push(`改名→${t.newUsername}`);
    if (t.bio) parts.push(`简介=${String(t.bio).slice(0, 20)}${String(t.bio).length > 20 ? '…' : ''}`);
    if (t.link) parts.push(`链接=${String(t.link).slice(0, 40)}`);
    console.log(`   · ${t.env} @${t.username || '?'} → ${parts.join(' / ') || '（无改动，跳过）'}`);
  }
  console.log('');

  if (!targets.length) {
    console.log('  没有目标环境');
    return;
  }

  let ok = 0;
let failedLike = 0; // 保存成功但头像内容没变（假成功），单列一类
  let bad = 0;
  let skipped = 0;

  for (const t of targets) {
    // 本地改名冷却守卫：昵称 7 天 / 用户名 30 天，冷却期内直接跳过该字段（跳过不是失败）
    const prof = profiles[t.env] || {};
    if (t.name) {
      const cd = nameAllowed(prof.nameChangedAt);
      if (!cd.allowed) {
        console.log(
          `  ⏭️ ${t.env} 昵称还在冷却期（还要 ${cd.remainDays} 天，${String(cd.nextAt).slice(0, 10)} 之后可改）→ 本轮跳过昵称，继续改其它字段`,
        );
        t.nameSkipped = true;
        t.name = '';
      }
    }
    if (t.newUsername) {
      const cd = usernameAllowed(prof.usernameChangedAt);
      if (!cd.allowed) {
        console.log(
          `  ⏭️ ${t.env} 用户名还在冷却期（还要 ${cd.remainDays} 天，${String(cd.nextAt).slice(0, 10)} 之后可改）→ 本轮跳过用户名，继续改其它字段`,
        );
        t.newUsername = '';
      }
    }
    const todo = Boolean(t.name || t.bio || t.newUsername || t.avatar || t.link);
    if (!todo) {
      skipped++;
      continue;
    }
    if (!t.username) {
      console.log(`  ❌ ${t.env} 不知道用户名（先在账号页导入账号文件或登录一次）`);
      bad++;
      continue;
    }
    console.log(`  ── ${t.env} @${t.username} ──`);
    let page = null;
    let shot = '';
    try {
      const opened = await openFoxPage(t.env, API);
      page = opened.page;

      // 0) 先记下改动前的头像/昵称，保存后要靠它判断到底成没成
      await gotoSafe(page, `https://www.tiktok.com/@${encodeURIComponent(t.username)}`);
      await sleep(6000);
      const before = await readProfilePage(page);
      if (!before.handle) {
        console.log('     ⚠️ 主页没读到用户名，可能没登录或页面没加载完，继续尝试');
      }

      // 1) 打开「编辑资料」（规范选择器优先 → 文字兜底 → 重试，最多 3 轮）
      const opened2 = await openEditModal(page);
      if (!opened2.ok) throw new Error('编辑资料弹窗没出现（入口点了 3 次都没打开）');
      if (opened2.attempt > 1) console.log(`     入口重试第 ${opened2.attempt} 次才打开（${opened2.how}）`);

      // 1.5) 先给「现在的头像」拍个指纹：换完头像后文件哈希必须变，否则等于没换。
      //      2026-10-20 事故：TK03/TK06/TK10 报「✅ 头像已生效」（只比了 URL，签名参数每跳都变），
      //      实际头像还是那张老黄图 —— URL 变了不代表图变了。
      /**
       * 2026-12-07 修：这里原本硬编码 `%APPDATA%\xnowpost\data\avatars\<env>.jpg`。
       *
       * 但数据目录早就搬到 `C:\XNOWPost-data`（`XNOWPOST_DATA_DIR` / `config.dataDir`），
       * 于是 `hashOf` 每次读到不存在的文件 → 返回空串 → `avatarHashBefore` 恒空 →
       * 「换完头像，文件哈希必须变」这道校验**永远判不出来**，等于没校验。
       * 改用本文件已有的 `AVATAR_DIR`（跟着 resolveDataDir 走），并兼容 .png。
       */
      const avatarFileFor = (env) => {
        const jpg = path.join(AVATAR_DIR, `${env}.jpg`);
        if (fs.existsSync(jpg)) return jpg;
        const png = path.join(AVATAR_DIR, `${env}.png`);
        if (fs.existsSync(png)) return png;
        return jpg;
      };
      const avatarFile = avatarFileFor(t.env);
      const hashOf = (p) => {
        try {
          return crypto.createHash('sha1').update(fs.readFileSync(p)).digest('hex');
        } catch {
          return '';
        }
      };
      const avatarHashBefore = hashOf(avatarFile);
      let avatarSuspect = false;
      // 2) 头像：上传 → 等裁剪框 → Apply → 等裁剪框消失
      if (t.avatar) {
        if (!fs.existsSync(t.avatar)) throw new Error(`头像文件不存在：${t.avatar}`);
        const fl = page.locator(SEL.file);
        if ((await fl.count()) === 0) throw new Error('页面里没有文件选择器，头像上传失败');
        await fl.setInputFiles(t.avatar);
        console.log('     已提交头像文件，等待处理…');
        await sleep(3000);

        // 裁剪框可能晚一点才出来，给它 8 秒
        let cropClicked = null;
        for (let i = 0; i < 10 && !cropClicked; i++) {
          const c = await clickButton(page, ['Apply', '应用', 'Next', '下一步'], { scope: 'page', prefer: 'largest' });
          if (c && c.clicked) cropClicked = c;
          else await sleep(800);
        }
        if (cropClicked) {
          console.log(`     裁剪确认: ${cropClicked.text}`);
          const gone = await waitNoCropDialog(page);
          if (!gone) console.log('     ⚠️ 裁剪框似乎还开着，稍后仍会尝试保存');
        } else {
          console.log('     没有出现裁剪框，直接进入保存');
        }
        const settled = await waitUploadSettled(page);
        console.log(settled ? '     头像处理完成' : '     ⚠️ 头像好像还在处理，仍会尝试保存');
        await sleep(800);
      }

      // 3) 名字
      // TikTok 改了弹窗：昵称进入 7 天冷却后，Name 输入框会**整个不渲染**（只剩一行提示
      // 「Your nickname can only be changed every 7 days. You can change it again after Oct 26, 2026.」），
      // 这时 page 里只有 Username input 和 Bio textarea。
      // 2026-10-20 事故：脚本还在等 input[placeholder="Name"]，于是 10 个号全报「弹窗没出现」，
      // 其实弹窗开着、只是没有昵称框（这些号刚改过昵称）。
      if (t.name) {
        const hasName = await visible(page, SEL.name, 3000);
        if (!hasName) {
          const when = await page
            .evaluate(() => {
              const t = String(document.body.innerText || '').replace(/\s+/g, ' ');
              const m = t.match(/change it again after ([A-Za-z]{3,9} \d{1,2}, \d{4})/i);
              return m ? m[1] : '';
            })
            .catch(() => '');
          t.nameSkipped = true;
          console.log(
            `     ⚠️ 昵称框不在（TikTok 7 天冷却${when ? `，${when} 之后可再改` : ''}）→ 本轮跳过昵称，继续改其它字段`,
          );
        } else {
          const got = await setField(page, SEL.name, t.name);
          if (String(got || '').trim() !== String(t.name).trim()) {
            throw new Error(`名字没写进去（读回「${got}」）`);
          }
          console.log(`     名字 → ${t.name}`);
        }
      }

      // 4) 用户名：TikTok 会异步校验可用性，提示「This username isn't available.」时 Save 一直是灰的。
      //    2026-12-18 真机 TK26 实测：ashley.ward / ashley.ward23 都被占用 → 连跑两次都是
      //    「弹窗里已经是目标值（Save 一直灰）」→ 主页读回 No bio yet → 白等判失败。
      //    所以这里边填边看提示，被占就自动换一个（原候选 + 2 位数字，最多换 5 次），换到能用为止。
      if (t.newUsername) {
        let want = String(t.newUsername).trim();
        let okName = false;
        for (let k = 0; k < 5 && !okName; k++) {
          const got = await setField(page, SEL.username, want);
          if (String(got || '').trim() !== want) {
            throw new Error(`用户名没写进去（读回「${got}」）`);
          }
          await sleep(2000); // 等 TikTok 的用户名可用性校验回来（实测 3~5 秒）
          const readBad = async () => {
            const notes = await readDialogNotes(page);
            return notes.find((n) => /isn['’]?t available|not available|unavailable|taken|in use|已被占用|不可用/i.test(n)) || '';
          };
          let bad = await readBad();
          // 换名之后上一轮的旧提示不一定立刻消失（复审 2026-12-18 P1-8）：隔 1.6 秒再读一次，
          // 两次都报「不可用」才算真的被占用
          if (bad) {
            await sleep(1600);
            bad = await readBad();
          }
          if (!bad) {
            okName = true;
            t.newUsername = want;
            console.log(`     用户名 → ${want}`);
            break;
          }
          console.log(`     ⚠️ 用户名 ${want} 被占用（${bad.slice(0, 40)}）→ 换一个再试`);
          want = `${want.slice(0, 20)}${Math.floor(Math.random() * 90) + 10}`;
        }
        if (!okName) throw new Error(`用户名换了几次都被占用（最后一个试的 ${want}）`);
      }

      // 5) 简介
      if (t.bio) {
        const got = await setField(page, SEL.bio, t.bio);
        if (String(got || '').trim() !== String(t.bio).trim()) {
          throw new Error(`简介没写进去（读回「${String(got).slice(0, 30)}」）`);
        }
        console.log(`     简介 → ${String(t.bio).slice(0, 30)}${String(t.bio).length > 30 ? '…' : ''}`);
      }

      // 5.5) 网站链接：粉丝 <1000 的号 TikTok 不给这一栏，找不到就记一条跳过，其余字段照常保存
      const linkWanted = String(t.link || '').trim();
      let linkNote = '';
      if (linkWanted) {
        const linkSel = await findLinkInput(page);
        if (!linkSel) {
          linkNote = '这个号还没有网站栏（TikTok 要粉丝 1000 以上才出现），链接已跳过';
          console.log(`     ⏭️ ${linkNote}`);
        } else {
          const got = await setField(page, linkSel, linkWanted);
          if (normLink(got) !== normLink(linkWanted)) {
            throw new Error(`网站链接没写进去（读回「${String(got).slice(0, 60)}」）`);
          }
          console.log(`     网站链接 → ${linkWanted}`);
        }
      }

      // 6) 演练：直接取消
      if (dryRun) {
        const c = await clickButton(page, ['Cancel', '取消'], { scope: 'dialog' });
        console.log(`  ✅ ${t.env} 演练完成（未保存${c && c.clicked ? '' : '，没找到可点的取消按钮，直接关环境'}）`);
        ok++;
        continue;
      }

      // 7) 保存：只点弹窗里那个「Save」，点完必须看到弹窗关闭，否则重试
      let closed = false;
      let lastNotes = [];
      for (let attempt = 1; attempt <= 3 && !closed; attempt++) {
        const saveBtn = await clickButton(page, ['Save', '保存'], { scope: 'dialog', prefer: 'largest' });
        if (!saveBtn) throw new Error('弹窗里没找到 Save 按钮');
        if (saveBtn.disabled) {
          // Save 是灰的有两种原因，必须分开：
          //  ① 值已经等于服务端（幂等重跑 / 上次已写进去但回读失败）→ 直接去核实；
          //  ② 改用户名时 TikTok 会做**异步可用性校验**（实测 ~3~5 秒），校验没回来之前按钮就是灰的。
          // 2026-10-20 踩过：填完 demo_legacy_handle 立刻看按钮 → 灰 → 当成"已经是目标值"，
          // 于是报「用户名已保存」其实一个字都没提交。
          const okLater = await waitSaveEnabled(page, 10000);
          if (okLater) {
            console.log('     等可用性校验通过后 Save 亮了，重试提交');
            continue;
          }
          // Save 一直灰不一定是「已经是目标值」：改用户名时用户名被占用 / 校验没过也会灰，
          // 这时跳过去主页核实等于拿错的新用户名去读不存在的主页（2026-12-18 真机 TK26：
          // 日志成了「弹窗里已经是目标值」→ 主页读回 No bio yet → 白等 3 分钟判失败）。
          // 所以先把弹窗里的报错文案读出来，有错就照实抛。
          const notes = await readDialogNotes(page);
          /**
           * ⚠️ 这里**不能**用裸 `available`（2026-12-19 修）：
           * TikTok 校验用户名**可用**时弹的正是 `This username is available.` ——
           * 裸 `available` 会把这句**好消息**匹配成"报错"，于是可用用户名被当成失败抛掉，
           * 这个号白白跳过（Save 灰着本来就是在等这句校验结果）。
           * 现在只认否定式：`isn't available` / `not available` / `unavailable`，
           * 和上面第 762 行 `readBad` 的口径一致 —— 同一个判定别写两套写法。
           */
           const errLine = notes.find((n) =>
             /taken|in use|isn['’]?t available|not available|unavailable|already|can['’]?t|cannot|too many|try again|限制|占用|已被|不能|失败/i.test(n),
           );
          if (errLine) throw new Error(`保存按钮一直是灰的：${errLine}`);
          console.log('     弹窗里已经是目标值（Save 一直灰）→ 直接去主页核实');
          closed = true;
          break;
        }
        if (!saveBtn.clicked) {
          console.log(`     ⚠️ 第 ${attempt} 次没点到 Save（按钮被遮住或不在视口内），重试`);
          await sleep(1200);
          continue;
        }
        console.log(`     已点保存${attempt > 1 ? `（第 ${attempt} 次）` : ''}，等待写入…`);

        const t0 = Date.now();
        while (Date.now() - t0 < 15000) {
          const open = await page
            .evaluate((s) => {
              const el = document.querySelector(s);
              if (!el) return false;
              const r = el.getBoundingClientRect();
              return r.width > 40 && r.height > 15;
            }, SEL.name)
            .catch(() => false);
          if (!open) {
            closed = true;
            break;
          }
          await page.waitForTimeout(800);
        }
        if (!closed) {
          lastNotes = await readDialogNotes(page);
          console.log(`     ⚠️ 弹窗还开着，稍后重试保存`);
          await sleep(1500);
        }
      }

      if (!closed) {
        shot = path.join(SHOT_DIR, `${t.env}-${Date.now()}.png`);
        try {
          fs.mkdirSync(SHOT_DIR, { recursive: true });
          const b64 = await page.screenshot();
          if (b64) fs.writeFileSync(shot, Buffer.from(b64, 'base64'));
        } catch (_) {
          /* 截图失败不影响结论 */
        }
        const hint = lastNotes.filter((n) => /only be changed|taken|try again|too many|can't|cannot|限制|不能|失败/i.test(n));
        throw new Error(
          `保存没成功（弹窗一直没关闭）${hint.length ? `：${hint.slice(0, 3).join(' / ')}` : ''}` +
            `${shot ? `（截图 ${shot}）` : ''}`,
        );
      }

      // 7.5) 保存后 TikTok 还会弹一层「Set nickname? … Cancel / Confirm」的二次确认。
      //      不点 Confirm = 放弃改动（弹窗已关，看起来成功，实际什么都没保存）。
      const cp = await confirmSavePrompts(page);
      if (cp.confirmed.length) {
        console.log(`     已点确认（${cp.confirmed.length} 层）：${cp.confirmed[0]}`);
      }

      // 8) 回主页读回校验（这是唯一可信的成功判据）
      const finalName = t.newUsername || t.username;
      await gotoSafe(page, `https://www.tiktok.com/@${encodeURIComponent(finalName)}?lang=en`);
      await sleep(7000);
      let after = await readProfilePage(page);

      // 头像单独处理：TikTok 有延迟，必须反复读到它变，不能读一次就判死
      let avatarChanged = false;
      if (t.avatar) {
        const r = await waitAvatarEffective(page, before, finalName);
        avatarChanged = r.changed;
        // 生效时直接用最后一次读回结果（比 after 更新，还带着新的粉丝/关注/赞）
        if (r.changed && r.page) after = r.page;
        /**
         * 地址没变 ≠ 头像没换（2026-12-20）。
         *
         * 保存前那次读主页有时还没拿到 SSR JSON，只拿到 DOM 的旧地址（DOM 换过头像也长期指着旧图，
         * 1.13.142 抓资料那条路的同一条病根）。这时「换没换」用地址判断不出来 ——
         * 跨口径比会误报「已生效」，同口径比又会一直「没变」。
         * 那就直接看内容：从线上权威源下一张，和换之前的本地文件哈希比，内容变了就是换了。
         * 判成「已换」后走下面同一条落盘路径（会再下一次，代价是这张图多一个请求）。
         */
        if (!avatarChanged) {
          const probeUrl = avatarUrlOf(after);
          if (probeUrl && /^https?:/.test(probeUrl)) {
            const probeDest = await downloadAvatar(probeUrl, t.env);
            const hProbe = probeDest ? hashOf(probeDest) : '';
            if (hProbe && avatarHashBefore && hProbe !== avatarHashBefore) {
              console.log('     ℹ️ 头像地址没变，但线上那张图的内容变了 → 按「已换」处理');
              avatarChanged = true;
            }
          }
        }
      }

      const diffs = [];
        if (t.avatar && !avatarChanged)
          diffs.push(
            `头像地址 ${Math.round(AVATAR_READBACK_TIMEOUT_MS / 1000)} 秒内没变（可能只是延迟，稍后「拉取资料」可核实）`,
          );
      if (t.name && !t.nameSkipped && after.name !== t.name) diffs.push(`名字读回「${after.name}」`);
      if (t.bio && normBio(after.bio) !== normBio(t.bio)) diffs.push(`简介读回「${after.bio.slice(0, 24)}」`);
      if (t.newUsername && after.handle !== t.newUsername) diffs.push(`用户名读回「${after.handle}」`);
      // 主页上的链接是 TikTok 跳转页，先用同一份纯函数还原再比，否则永远对不上
      let afterLink = externalLinkOf(after.linkHref || '');
      if (linkWanted && !linkNote && normLink(afterLink) !== normLink(linkWanted)) {
        diffs.push(`网站链接读回「${afterLink.slice(0, 40) || '空'}」`);
      }

      // 昵称/简介/用户名的读回不一致要**反复读几次**才判失败。
      // 2026-10-20 事故：TK06 明明改成功（主页已是新昵称），这里读到的是旧的缓存页 → 误报失败，
      // 于是又白跑了两轮。所以：带随机参数重新打开（绕开缓存）+ 每次间隔 8 秒，最多读 3 次，
      // 3 次都还是旧值才认账。
      const hard = diffs.filter((d) => !d.startsWith('头像'));
      let lastStill = [];
      for (let i = 0; hard.length && i < 3; i++) {
        await sleep(8000);
        await gotoSafe(page, `https://www.tiktok.com/@${encodeURIComponent(finalName)}?lang=en&_r=${Date.now()}`).catch(() => {});
        await sleep(6000);
        const again = await readProfilePage(page);
        lastStill = [];
        if (t.name && !t.nameSkipped && again.name !== t.name) lastStill.push(`名字读回「${again.name}」`);
        if (t.bio && normBio(again.bio) !== normBio(t.bio)) lastStill.push(`简介读回「${again.bio.slice(0, 24)}」`);
        if (t.newUsername && again.handle !== t.newUsername) lastStill.push(`用户名读回「${again.handle}」`);
        const againLink = externalLinkOf(again.linkHref || '');
        if (linkWanted && !linkNote && normLink(againLink) !== normLink(linkWanted)) {
          lastStill.push(`网站链接读回「${againLink.slice(0, 40) || '空'}」`);
        }
        if (!lastStill.length) {
          after = again;
          afterLink = againLink;
          diffs.length = 0;
          break;
        }
      }
      /**
       * 2026-12-20 修（老板现场：手动改资料「修改成功了」，回账号页昵称/头像/简介一处没变，
       * 人以为整轮白跑）。这里原来是 `throw`，而它发生在下面第 1048 行「写 account-profiles.json」
       * **之前** —— 只要有一项读回不一致（最常见是昵称撞上 TikTok 的 7 天冷却，或 CDN 还没换图），
       * 本轮**已经改成功**的头像/简介/链接就会连本地缓存一起被丢掉，界面重读到的仍是改前的值。
       * 现在改成：不一致只并进 diffs、本轮记「部分成功」，照常往下落盘 —— 下面写的是最后一次
       * 读回来的真值（after / afterLink），平台上是旧值的字段写进去也是旧值，不会写错。
       */
      const partial = lastStill.length > 0;
      if (partial) {
        const why = cp.locked ? '（TikTok 提示：昵称 7 天内只能改一次，本轮昵称被拒）' : '';
        // lastStill 和上面的 diffs 说的是同一件事（同一个字段两次读回都不对），先清掉旧条目再去重
        const prefixOf = (s) => String(s).split('读回')[0];
        const covered = new Set(lastStill.map(prefixOf));
        for (let i = diffs.length - 1; i >= 0; i--) {
          if (covered.has(prefixOf(diffs[i]))) diffs.splice(i, 1);
        }
        diffs.push(`${lastStill.join('，')}${why}`);
      }

      if (diffs.length) {
        console.log(`  ⚠️ ${t.env} 已保存，但${diffs.join('，')}`);
      }

      // 9) 更新本地缓存
      const prev = profiles[t.env] || {};
      const nowIso = new Date().toISOString();
      // 头像内容哈希：本地出图前要用它躲开全库已经用过的脸（main.js collectAvatarShas 读这个字段）。
      // 只有真的换了头像才算 —— 手机上换过的头像这边不知道，所以只在本脚本写成功时刷新。
      let avatarSha = '';
      if (t.avatar && avatarUrlOf(after) && avatarUrlOf(after) !== prev.avatarUrl) {
        try {
          /**
           * 这里必须是 **sha1**：`avatarSha` 这个字段全库只有一套口径 ——
           * tk-profile-sync / ins-profile-sync / yt-profile-sync 都算 sha1，
           * 本文件下面 1143 行写回也是 sha1（`hashOf`）。
           * 2026-12-20 复审发现这里算的是 sha256，于是「改资料」跑一拍写 64 位、
           * 「抓资料」跑一拍写 40 位，两套值互相比较永远不等 ——
           * `avatarChangedAt` 每轮都被刷成"刚变过"，头像相关判定整个失准。
           */
          avatarSha = crypto.createHash('sha1').update(fs.readFileSync(t.avatar)).digest('hex');
        } catch (_) {
          avatarSha = '';
        }
      }
      profiles[t.env] = {
        ...prev,
        username: t.newUsername || prev.username || t.username,
        /**
         * partial（有字段平台上没落实）时**不许**回退到 t.name / t.bio ——那正是没写进去的新值，
         * 落进缓存等于把「没改成的」标成「已改」的，界面会显示一个平台上不存在的昵称/简介。
         * 只认最后一次读回来的真值（after），读不到就保留原值。
         */
        nickname: after.name || (partial ? '' : t.name) || prev.nickname || '',
        bio: after.bio || (partial ? '' : t.bio) || prev.bio || '',
        /**
         * 粉丝/关注/赞（2026-12-20 补）。
         *
         * 老板现场：软件里改资料「✅ 成功」，回账号页粉丝数还是 2546、主页已经是 2549 ——
         * 因为这三个数只有「抓资料」脚本写，改资料这条路径根本不碰它们，界面永远落后一轮。
         * 现在改完顺手读回来（就在同一个主页页面上），不用再点「抓资料」。
         * 取值规矩和抓资料同一条（src/tk-profile-read.js#keepCount）：
         * 页面没渲染出计数元素时保留旧值，别把 2549 抹成空。
         */
        followers: keepCount(prev, after, 'followers'),
        following: keepCount(prev, after, 'following'),
        likes: keepCount(prev, after, 'likes'),
        avatarUrl: avatarUrlOf(after) || prev.avatarUrl || '',
        avatarAt: nowIso,
        fetchedAt: nowIso,
        ...(avatarSha ? { avatarSha } : {}),
        // 改名冷却记录：只在字段真的被改了（已填、未被平台锁定、回读一致、和改前不同）时才写
        ...(t.name && !t.nameSkipped && after.name === t.name && after.name !== prev.nickname
          ? { nameChangedAt: nowIso }
          : {}),
        ...(t.newUsername && after.handle === t.newUsername && t.newUsername !== t.username
          ? { usernameChangedAt: nowIso }
          : {}),
        // 主页外链落进 profiles（界面「已挂链接」和「抓资料」读的是同一个字段）
        ...(linkWanted && !linkNote && afterLink ? { externalUrl: afterLink } : {}),
      };
      writeJson(PROFILES_FILE, profiles);
      if (t.newUsername) {
        state[t.env] = { ...(state[t.env] || {}), username: t.newUsername };
        writeJson(STATE_FILE, state);
        // 配置文件里还有一份 username（`config/user.json` 的 accounts[].username）。
        // 2026-10-20 漏过这里：TK01 改名成 demo_legacy_handle 后只有 env-accounts 变了，
        // 采集器仍按旧 handle 打开 `@demo_old_handle` → 404 → 「主页没读出粉丝/关注/获赞」。
        try {
          const cfg = readJson(CFG_FILE);
          if (cfg && Array.isArray(cfg.accounts)) {
            let touched = false;
            for (const a of cfg.accounts) {
              if ((a.bitEnvId || a.browserEnv) === t.env || `0${a.name}` === t.env.replace('TK', '0')) {
                if (a.username !== t.newUsername) {
                  a.username = t.newUsername;
                  touched = true;
                }
              }
            }
            if (touched) writeJson(CFG_FILE, cfg);
          }
        } catch (e) {
          console.log(`     ⚠️ 配置文件里的用户名没同步（${e.message}）`);
        }
      }

      // 顺手把新头像存一份，界面能立刻看到（avatarFile 是界面读 data URI 的依据）
      // 注意：**下载线上那张**（TikTok 已裁成 200x200 方图），不是拷原图 ——
      // 拷原图会和真号显示不一致（界面缩略图跟真号对不上）。
      if (t.avatar && avatarChanged) {
        let dest = await downloadAvatar(avatarUrlOf(after), t.env);
        if (!dest) {
          // 下载失败才退回「拷原图」，至少界面能显示新图
          try {
            fs.mkdirSync(AVATAR_DIR, { recursive: true });
            const srcExt = path.extname(t.avatar).toLowerCase();
            dest = path.join(AVATAR_DIR, `${t.env}${srcExt === '.png' ? '.png' : '.jpg'}`);
            fs.copyFileSync(t.avatar, dest);
            const other = path.join(AVATAR_DIR, `${t.env}${srcExt === '.png' ? '.jpg' : '.png'}`);
            if (fs.existsSync(other)) fs.rmSync(other, { force: true });
          } catch (_) {
            dest = '';
          }
        }
        if (dest) {
          const hAfter = hashOf(dest);
          // 只存文件名（2026-12-07 同 tk-profile-sync：绝对路径搬家就断），
          // 读方 electron/main.js 的 resolveAvatarFile 拼当前数据目录
          profiles[t.env].avatarFile = path.basename(dest);
          profiles[t.env].hasAvatar = true;
          profiles[t.env].avatarUrl = avatarUrlOf(after) || profiles[t.env].avatarUrl || '';
          // 记下"我们上传的这张"的哈希：以后任何一次资料同步都能据此回答
          // 「线上这张还是不是我们换的那张」——只比 URL 会被签名参数骗过去。
          if (!avatarSuspect) {
            // 同一个时间戳给两行用：分别 new Date() 会在跨毫秒时造出
            // 「changedAt 比 intendedAt 还晚」的假象（复审 P2）
            const nowIso = new Date().toISOString();
            profiles[t.env].avatarSha = hAfter;
            profiles[t.env].avatarIntendedSha = hAfter;
            profiles[t.env].avatarIntendedAt = nowIso;
            profiles[t.env].avatarChangedAt = nowIso;
            profiles[t.env].avatarReverted = false;
            profiles[t.env].avatarRevertedAt = '';
            // 生效了就把待核实标记消费掉，别让它留着以后被误认账（复审 P0-2）
            delete profiles[t.env].avatarPendingAt;
            // 这一张是真上传的，不是「认账」来的 → 允许下一次同步再认一次账
            delete profiles[t.env].avatarIntendedAdopted;
          }
          writeJson(PROFILES_FILE, profiles);
          console.log(`     🖼️ 头像缩略图已更新：${path.basename(dest)}（哈希 ${hAfter.slice(0, 8)}）`);
          // 内容比对：URL 变了不代表图变了（TikTok 的 CDN 会先返回旧图，签名参数每次都不同）
          if (avatarHashBefore && hAfter === avatarHashBefore) {
            avatarSuspect = true;
            console.log('     ⚠️ 下载回来的头像和换之前一模一样（哈希相同）→ 实际没换成，需要重试这张');
          }
        }
      }
      /**
       * 头像没在 45 秒内生效 ≠ 没换成功（2026-12-20）。
       *
       * TikTok 换头像经常要几分钟才生效（CDN 缓存 + 审核），`waitAvatarEffective`
       * 只看 45 秒。以前这里 `if (t.avatar && avatarChanged)` 一票否决：没看到变就
       * 整块跳过 —— 本地缩略图、`avatarIntendedSha`、「被换回」标记全都不动，
       * 于是「我们到底传了哪张」永远停在更早的一次。下次「抓资料」拿线上图和这个
       * 陈旧值一比，就报「头像被换回」，老板看到的是「明明改成功了却说没成功」。
       *
       * 现在留一个待核实标记，由 tk-profile-sync 在真能看到新图时认账（不打标记）。
       */
      if (t.avatar && !avatarChanged && !avatarSuspect) {
        /**
         * 平台还没生效也要**先给界面看**（2026-12-20 第二轮，老板现场：批量改资料后
         * 账号行头像没变；我直连抓 SSR 发现线上早就是新图了，本地记录还停在旧图）。
         *
         * 原因：TikTok 换头像要几十秒到几分钟才在页面/SSR 里体现，脚本等 45 秒（现 20 秒）
         * 就放弃，然后整块跳过 —— 本地缩略图、avatarSha 全都不动，界面只能继续显示旧图。
         *
         * 现在改成：超时就把**老板选的那张源图**落成本地缩略图，并把 sha/意图/时间戳都记成它。
         * 界面立刻显示新图（老板要的「改完就同步」）；线上真图由下一次资料同步校正 ——
         * 那时 sync 会走「线上换成记录之外的新图 → 认账」分支，或者走
         * 「线上还是原来那张 → 还没生效」分支（都不挂红标）。
         */
        const nowPend = new Date().toISOString();
        let dest = '';
        try {
          fs.mkdirSync(AVATAR_DIR, { recursive: true });
          const srcExt = path.extname(t.avatar).toLowerCase();
          dest = path.join(AVATAR_DIR, `${t.env}${srcExt === '.png' ? '.png' : '.jpg'}`);
          fs.copyFileSync(t.avatar, dest);
          const other = path.join(AVATAR_DIR, `${t.env}${srcExt === '.png' ? '.jpg' : '.png'}`);
          if (fs.existsSync(other)) fs.rmSync(other, { force: true });
        } catch (_) {
          dest = '';
        }
        if (dest) {
          const hSrc = hashOf(dest);
          profiles[t.env].avatarFile = path.basename(dest);
          profiles[t.env].hasAvatar = true;
          if (hSrc) {
            profiles[t.env].avatarSha = hSrc;
            profiles[t.env].avatarIntendedSha = hSrc;
            /**
             * 「改之前线上那张」的哈希（2026-12-20 复审 P0-1）。
             *
             * 上面把 `avatarSha` 换成了源图哈希（界面靠它换缓存键，才能立刻显示新图）。
             * 但 `avatarSha` 同时是 tk-profile-sync 判断「线上还没变 / 换成了新的」的基准 ——
             * 基准被改掉，sync 就会把旧图认成"我们那张延迟生效"，之后真新图来了反而挂「被换回」。
             * 所以把真正的改前值单存一份，sync 用 `avatarShaBefore` 比（比完即清）。
             */
            profiles[t.env].avatarShaBefore = String(prev.avatarSha || '');
            profiles[t.env].avatarIntendedAt = nowPend;
            profiles[t.env].avatarChangedAt = nowPend;
            profiles[t.env].avatarReverted = false;
            profiles[t.env].avatarRevertedAt = '';
          }
        }
        profiles[t.env].avatarPendingAt = nowPend;
        // 上一轮「认账」认来的标记要一并复位：这一张是刚上传的，
        // 下次抓资料若看到新图就该能再认一次账（复审 P1-3）
        delete profiles[t.env].avatarIntendedAdopted;
        writeJson(PROFILES_FILE, profiles);
        console.log(
          `     ⏳ ${t.env} 头像平台上还没生效（>${Math.round(AVATAR_READBACK_TIMEOUT_MS / 1000)} 秒），已用你选的源图顶上（${profiles[t.env].avatarFile || '无文件'}），下次「抓资料」自动校正`,
        );
      }

      console.log(
        `  ${avatarSuspect || partial ? '⚠️' : '✅'} ${t.env} 已保存 → 名字「${after.name}」${t.newUsername ? ` 用户名 @${after.handle}` : ''}${
          t.avatar ? ` 头像${avatarSuspect ? '⚠️ 可能没换成功（内容没变）' : avatarChanged ? '已更新' : '未变化'}` : ''
        }${t.bio ? ` 简介「${after.bio.slice(0, 24)}」` : ''}${
          linkWanted ? (linkNote ? ' 链接跳过（这个号还没有网站栏）' : ` 链接「${afterLink.slice(0, 40)}」`) : ''
        }${after.followers ? ` 粉丝 ${after.followers}` : ''}`,
      );
      if (partial) {
        console.log(`     ↳ ${t.env} 有字段平台上没落实（见上），但已改成功的部分已写入本地缓存，界面会立即显示`);
      }
      if (avatarSuspect || partial) failedLike++;
      else ok++;
    } catch (e) {
      console.log(`  ❌ ${t.env} 失败：${e.message}`);
      bad++;
    } finally {
      if (page) {
        try {
          await closeFoxPage(t.env, API);
        } catch (_) {
          /* 已关 */
        }
      }
    }
    await sleep(GAP * 1000);
  }

  console.log('');
  console.log(
    `  合计：成功 ${ok} 个${failedLike ? `，部分成功 ${failedLike} 个（有字段平台上没落实，成功项已入缓存）` : ''}${bad ? `，失败 ${bad} 个` : ''}${
      skipped ? `，跳过 ${skipped} 个` : ''
    }`,
  );
  if (ok && !dryRun) {
    console.log('  提示：资料已改，头像缩略图已自动更新；账号页会自动刷新（也可手动点「刷新」）。');
  }
  /**
   * 有号失败时给个非零退出码：主进程 `accounts:editProfiles` 拿 `lastCode === 0 || lastCode === 3`
   * 判 ok（electron/main.js:8312），以前这里不管失败都退 0 → 界面永远报成功。
   */
  if (bad && !process.exitCode) process.exitCode = 1;
}

main().catch((e) => {
  console.log(`  ❌ ${e.message}`);
  process.exitCode = 1;
});
