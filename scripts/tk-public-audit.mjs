/**
 * TikTok 发布后「对外可见性」复核（事后审计，只读，不发任何东西）
 *
 * 为什么需要这个脚本（2026-12-21 实测教训）：
 *   发布器在点 Post 之后只确认一次「本条作品在自己 Studio 列表里变成 Everyone」，
 *   这个确认**在发布那一刻是可信的**（`src\publisher\publish-verify.js` 的 verdictOf
 *   要求本条块内出现「所有人」，且 reviewing 优先级高于 public，有单测钉着）。
 *
 *   但它证明不了 2 小时后还活着。当天实例：
 *     - 6 个号 16:41–17:11 全部 `✅ 审查完成，本条作品已公开`（24–45 秒）
 *     - 19:28 用旁观号复查：TK51 / TK52 / TK54 三条 `Video isn't available`，只剩 3 条可见
 *     - 19:43 复跑，结果一模一样 → 不是抖动，是平台事后撤下
 *
 *   所以这里补的是「事后」那一段：站在**别的号**的登录态去看每条作品的详情页。
 *   自己看自己会被遮罩骗 —— TK53 的主页上那条片子还在，播放器却盖着
 *   `aria-label="Community Guidelines violation"`，Studio 里是 `Content under review` + `Only me`。
 *
 * 用法：
 *   node scripts/tk-public-audit.mjs --watcher TK56
 *   node scripts/tk-public-audit.mjs --watcher TK56 --envs TK49,TK50,TK51 --per-env 2
 *   node scripts/tk-public-audit.mjs --watcher TK56 --only TK51      # 只看一个号
 *
 * 产物：<DATA_DIR>\data\public-audit\<时间戳>.json（UTF-8 直写，不过 PowerShell 管道）
 * 退出码：0 = 全部可见；3 = 有作品对外不可见（需要人工处理）；1 = 脚本自身跑不动
 */
import fs from 'node:fs';
import path from 'node:path';
import { openFoxProfile, closeFoxProfile } from '../src/collector/foxprofile.js';
import { resolveDataDir } from '../src/paths.js';

const argv = process.argv.slice(2);
const has = (k) => argv.includes(k);
const val = (k, d = '') => {
  const i = argv.indexOf(k);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d;
};
const num = (k, d) => {
  const v = Number(val(k, ''));
  return Number.isFinite(v) && v > 0 ? v : d;
};

const WATCHER = (val('--watcher', 'TK56') || 'TK56').toUpperCase();
const PER_ENV = num('--per-env', 1);
const ONLY = val('--only', '').toUpperCase();
const ENVS_ARG = val('--envs', '')
  .split(',')
  .map((s) => s.trim().toUpperCase())
  .filter(Boolean);

// waitUntil 只给 domcontentloaded：TikTok 的 load 事件会被推荐流的长连接拖住，
// 等 load 是白等（实测 30 秒也不来）。
const NAV = { waitUntil: 'domcontentloaded' };
// 撇号必须写字符类：页面用的是排版撇号 ’（U+2019），只写 ASCII ' 会一条都匹配不到。
// 2026-12-21 第一版审计脚本就栽在这，blocked 字段恒 false，只能靠 bodyHead 肉眼判断。
const GONE_RE = /isn['’‘]?t available|currently unavailable|couldn['’‘]?t find this page|content under review|community guidelines/i;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(...a);

// 数据目录：命令行 --data 优先（在虚拟机里用裸 node 跑时，Electron 的那套环境变量不在，
// resolveDataDir() 会退回 code root，把台账找成 ...\app.asar.unpacked\config\user.json）。
const DATA_DIR = val('--data', '') || resolveDataDir();

/** 台账：env → username。两份位置都认（生产在 config/user.json，早期在根目录）。 */
function readAccounts() {
  const cands = [path.join(DATA_DIR, 'config', 'user.json'), path.join(DATA_DIR, 'user.json')];
  for (const p of cands) {
    if (!fs.existsSync(p)) continue;
    try {
      const j = JSON.parse(fs.readFileSync(p, 'utf8'));
      const rows = Array.isArray(j.accounts) ? j.accounts : [];
      const map = new Map();
      for (const a of rows) {
        if (!a || String(a.platform || '').toLowerCase() !== 'tiktok') continue;
        if (!a.username) continue;
        // ⚠️ 环境标识在 bitEnvId（`TK49`），不是 name —— name 只是纯数字 `"49"`。
        // 2026-12-21 第一版拿 name 当键，`--only TK51` 直接找不到号、退出码 1。
        const env = String(a.bitEnvId || a.browserEnv || '').toUpperCase();
        if (!env) continue;
        map.set(env, String(a.username));
      }
      if (map.size) return { path: p, map };
    } catch (e) {
      log(`  ⚠️ ${p} 解析失败：${e.message}`);
    }
  }
  return { path: '', map: new Map() };
}

/**
 * 阶段一：每个号开自己的环境，从公开主页取最近 N 条 video id。
 * 一次只开一个环境（单出口 IP，并发=自己举报自己），所以严格串行。
 */
async function collectOwn(envs, handleOf) {
  const out = [];
  for (const env of envs) {
    const handle = handleOf.get(env) || '';
    const rec = { env, handle, vids: [], postItems: 0, ok: false };
    if (!handle) {
      rec.error = '台账里没有这个环境的 username';
      out.push(rec);
      continue;
    }
    let page = null;
    try {
      const opened = await openFoxProfile(env, undefined, { minimize: true });
      page = opened.page;
      await page.goto(`https://www.tiktok.com/@${handle}`, NAV).catch(() => {});
      await page.waitForTimeout(9000);
      const info = await page.evaluate(() => {
        const items = Array.from(document.querySelectorAll('[data-e2e="user-post-item"]'));
        const links = items
          .map((el) => {
            const a = el.querySelector('a[href*="/video/"]');
            return a ? a.getAttribute('href') : '';
          })
          .filter(Boolean);
        const txt = (document.body.innerText || '').replace(/\s+/g, ' ').trim();
        return { postItems: items.length, links: links.slice(0, 12), bodyHead: txt.slice(0, 200) };
      });
      rec.postItems = info.postItems;
      rec.vids = info.links
        .map((h) => (h.match(/\/video\/(\d+)/) || [])[1])
        .filter(Boolean)
        .slice(0, PER_ENV);
      rec.bodyHead = info.bodyHead;
      rec.ok = rec.vids.length > 0;
      if (!rec.ok) rec.error = '主页上没抓到 video 链接（登录失效或主页为空）';
    } catch (e) {
      rec.error = e.message;
    } finally {
      if (page) await closeFoxProfile(env).catch(() => {});
      out.push(rec);
      log(`  ${rec.ok ? '✅' : '❌'} ${env} @${handle || '?'} → ${rec.vids.length} 条 (主页共 ${rec.postItems})${rec.error ? '  ' + rec.error : ''}`);
    }
  }
  return out;
}

/** 阶段二：用旁观号的登录态逐条访问详情页，判断别人能不能看到。 */
async function checkAsWatcher(rows) {
  const jobs = [];
  for (const r of rows) for (const vid of r.vids) jobs.push({ env: r.env, handle: r.handle, vid });
  if (!jobs.length) return [];

  const got = [];
  let page = null;
  try {
    const opened = await openFoxProfile(WATCHER, undefined, { minimize: true });
    page = opened.page;
    for (const job of jobs) {
      const rec = { ...job, url: `https://www.tiktok.com/@${job.handle}/video/${job.vid}` };
      try {
        await page.goto(rec.url, NAV).catch(() => {});
        await page.waitForTimeout(7000);
        const seen = await page.evaluate((goneSrc) => {
          const gone = new RegExp(goneSrc, 'i');
          const masks = Array.from(document.querySelectorAll('[aria-label]'))
            .map((el) => el.getAttribute('aria-label'))
            .filter((v) => v && /violation|unavailable|review|restricted/i.test(v))
            .slice(0, 4);
          const txt = (document.body.innerText || '').replace(/\s+/g, ' ').trim();
          const hasVideoEl = !!document.querySelector('video');
          // 「看不见」的判据：有明确的 gone 文案，或者压根没有 video 元素
          const goneHit = gone.test(txt);
          return {
            hasVideoEl,
            goneHit,
            visible: hasVideoEl && !goneHit,
            masks,
            desc: (
              document.querySelector('[data-e2e="browse-video-desc"], [data-e2e="video-desc"]')?.innerText || ''
            )
              .replace(/\s+/g, ' ')
              .trim()
              .slice(0, 80),
            bodyHead: txt.slice(0, 200),
          };
        }, GONE_RE.source);
        Object.assign(rec, seen, { ok: true });
      } catch (e) {
        rec.error = e.message;
      }
      got.push(rec);
      log(`  ${rec.visible ? '✅ 可见' : '❌ 不可见'} ${rec.env} @${rec.handle} ${rec.vid}${rec.masks.length ? '  遮罩:' + rec.masks.join('|') : ''}`);
    }
  } finally {
    if (page) await closeFoxProfile(WATCHER).catch(() => {});
  }
  return got;
}

(async () => {
  const t0 = Date.now();
  const { path: userPath, map } = readAccounts();
  if (!map.size) {
    log(`❌ 读不到任何 TikTok 账号（找过 ${path.join(DATA_DIR, 'config', 'user.json')} 和 ${path.join(DATA_DIR, 'user.json')}）`);
    log('   虚拟机里裸 node 跑时加 --data C:\\XNOWPost-data');
    process.exit(1);
  }

  let envs = ENVS_ARG.length ? ENVS_ARG : Array.from(map.keys());
  if (ONLY) envs = envs.filter((e) => e === ONLY);
  // 旁观号自己不参与「被检查」——它要腾出来看别人；它自己的片子留给你单独 --only 查
  const targets = envs.filter((e) => e !== WATCHER);
  if (!targets.length) {
    log(`❌ 待检列表为空（--watcher ${WATCHER} 把仅有的号都排除了）`);
    process.exit(1);
  }

  log(`🔍 对外可见性审计  DATA=${DATA_DIR}`);
  log(`   台账：${userPath}（${map.size} 个 TikTok 号）`);
  log(`   旁观号：${WATCHER}   待检：${targets.length} 个   每号取 ${PER_ENV} 条`);
  log(`   阶段一：各号自己主页取最新作品`);

  const own = await collectOwn(targets, map);
  log(`   阶段二：用 ${WATCHER} 的登录态逐条访问详情页`);
  const checked = await checkAsWatcher(own);

  const visible = checked.filter((r) => r.visible).length;
  const gone = checked.filter((r) => r.ok && !r.visible).length;
  const failed = checked.filter((r) => !r.ok).length;
  const report = {
    watcher: WATCHER,
    at: new Date().toISOString(),
    dataDir: DATA_DIR,
    ledger: userPath,
    perEnv: PER_ENV,
    own,
    checked,
    summary: { total: checked.length, visible, gone, failed, seconds: Math.round((Date.now() - t0) / 1000) },
  };

  const outDir = path.join(DATA_DIR, 'data', 'public-audit');
  fs.mkdirSync(outDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const outFile = path.join(outDir, `${stamp}.json`);
  // 直写 UTF-8：经 PowerShell 管道落盘会把中文变 GBK 乱码（`鉁? 鎸囩汗鐜`）
  fs.writeFileSync(outFile, JSON.stringify(report, null, 2), 'utf8');
  // --out 再写一份固定路径：虚拟机里跑完要 copyFileFromGuestToHost，
  // 带时间戳的文件名没法在宿主机上写死，固定副本省一次列目录。
  const outCopy = val('--out', '');
  if (outCopy) {
    try {
      fs.writeFileSync(outCopy, JSON.stringify(report, null, 2), 'utf8');
    } catch (e) {
      log(`  ⚠️ --out 写入失败：${e.message}`);
    }
  }

  log('');
  log(`📊 合计 ${checked.length} 条：可见 ${visible} · 不可见 ${gone} · 没查成 ${failed} · 用时 ${report.summary.seconds}s`);
  if (gone) {
    log('   不可见的号：');
    for (const r of checked.filter((x) => x.ok && !x.visible)) {
      log(`     - ${r.env} @${r.handle} /video/${r.vid}${r.masks.length ? '  遮罩:' + r.masks.join('|') : ''}`);
    }
  }
  log(`📎 报告：${outFile}`);
  process.exit(gone ? 3 : 0);
})();
