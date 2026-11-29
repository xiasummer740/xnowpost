/**
 * Instagram 转专业账号（Creator / Business）
 *
 * 为什么需要：Ins **个人号没有数据分析**（触达/互动/粉丝增长全都没有），
 * 主页只能看到粉丝数/关注数/帖子数。2026-11-13 实测 INS02/INS03 都是个人号，
 * `/account/insights/`、`/professional_dashboard/` 全部 404 —— 不是选择器问题，是账号类型不够。
 *
 * 入口（本机实测）：https://www.instagram.com/accounts/account_type_and_tools/
 *   页面里有按钮 **「Switch to professional account」**。
 *   （`/accounts/convert/`、`/accounts/professional_account/` 都是 404，别走那两条）
 *
 * ⚠️ **这是不可逆的账号变更**，所以：
 *   · 默认就是演练（只走到"最后的确认"之前，什么都不改）
 *   · 真要转必须显式加 `--yes`
 *   · 转完推荐逻辑会变（专业号的内容分发和推荐和个人号不同），这是产品决策，不是技术细节
 *
 * 用法：
 *   node scripts\ins-switch-professional.mjs --only INS03 --dry-run     # 默认，只看到入口
 *   node scripts\ins-switch-professional.mjs --only INS03 --yes --category creator
 */
import fs from 'fs-extra';
import path from 'path';
import { openFoxPage, closeFoxPage } from '../src/collector/foxpw.js';
import { resolveDataDir } from '../src/paths.js';

const API = process.env.FOXPROFILE_API || 'http://127.0.0.1:8000/api/v1';
const DATA = resolveDataDir();
const CFG_PATH = path.join(DATA, 'config', 'user.json');
const OUT_DIR = path.join(DATA, 'output', 'ins-professional');
const ENTRY_URL = 'https://www.instagram.com/accounts/account_type_and_tools/?hl=en';

const argv = process.argv.slice(2);
const has = (k) => argv.includes(k.startsWith('--') ? k : `--${k}`);
const val = (k, d = '') => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 && argv[i + 1] !== undefined ? String(argv[i + 1]) : d;
};
const ONLY = val('only').toUpperCase();
const YES = has('yes');
const DRY = !YES;                       // 默认演练：不显式 --yes 一律不动
const CATEGORY = (val('category', 'creator') || 'creator').toLowerCase();

const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const READ = () => {
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const vis = (el) => {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return r.width > 4 && r.height > 4 && cs.visibility !== 'hidden' && cs.display !== 'none';
  };
  const rect = (el) => {
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
  };
  const find = (re) => {
    for (const el of document.querySelectorAll('button,[role="button"],a,div[class*="Button"]')) {
      if (!vis(el)) continue;
      const t = norm(el.innerText);
      if (!t || t.length > 40 || !re.test(t)) continue;
      return { text: t, ...rect(el) };
    }
    return null;
  };
  return {
    url: location.href,
    body: norm(document.body?.innerText || '').slice(0, 600),
    switchBtn: find(/^switch to professional account$/i),
    creatorBtn: find(/^creator$/i),
    businessBtn: find(/^business$/i),
    nextBtn: find(/^(next|下一步)$/i),
    doneBtn: find(/^(done|完成|switch to professional|confirm|确认)$/i),
    alreadyPro: /professional dashboard|专业账号后台/i.test(document.body?.innerText || ''),
  };
};

async function main() {
  const cfg = readJson(CFG_PATH, {});
  const list = (cfg.accounts || []).filter((a) => String(a.platform || '').toLowerCase() === 'instagram');
  const targets = ONLY ? list.filter((a) => String(a.bitEnvId || a.browserEnv || a.name).toUpperCase() === ONLY) : list;
  if (!targets.length) {
    console.error(ONLY ? `没找到 ${ONLY}` : '配置里没有 instagram 账号');
    process.exit(1);
  }
  fs.ensureDirSync(OUT_DIR);

  console.log('Instagram 转专业账号');
  console.log(DRY
    ? '🧪 演练模式：只打开入口页确认能不能转，**不会做任何改动**（真转要加 --yes）'
    : '⚠️ 真转模式（--yes）：这会**永久改变账号类型**，推荐逻辑会跟着变');

  for (const a of targets) {
    const env = String(a.bitEnvId || a.browserEnv || a.name).toUpperCase();
    console.log(`\n──── ${env} @${String(a.username || '').replace(/^@/, '')} ────`);
    let page = null;
    try {
      const opened = await openFoxPage(env, API, { visible: true });
      page = opened.page;
      await page.goto(ENTRY_URL, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(7000);

      let st = await page.evaluate(READ).catch(() => null);
      if (!st) throw new Error('读不到入口页');

      if (st.alreadyPro) {
        console.log('  ℹ️ 这个号看起来已经是专业账号了（页面上有 Professional dashboard）');
        continue;
      }

      // 页面上有时要等一下按钮才渲染出来
      for (let i = 0; i < 4 && !st.switchBtn; i++) {
        await page.waitForTimeout(2500);
        st = await page.evaluate(READ).catch(() => null);
      }
      if (!st.switchBtn) {
        const shot = path.join(OUT_DIR, `${env}-entry-${Date.now()}.png`);
        try { fs.writeFileSync(shot, await page.screenshot()); } catch { /* ignore */ }
        throw new Error(`入口页里找不到「Switch to professional account」按钮`
          + `（URL: ${st.url}；页面片段: ${String(st.body).slice(0, 120)}；截图: ${path.basename(shot)}）`);
      }

      console.log(`  ✅ 找到入口：「${st.switchBtn.text}」(${st.switchBtn.x},${st.switchBtn.y})`);

      if (DRY) {
        console.log('  🧪 演练：入口可用，但没有点它（真转要加 --yes）');
        console.log('     注意：转成专业号后，内容的推荐分发规则会和现在不同；这是一次不可逆的账号变更');
        continue;
      }

      // 真转：点入口 → 选类别 → 一路 Next/Done
      await page.mouse.click(st.switchBtn.x, st.switchBtn.y);
      await page.waitForTimeout(4000);

      // 选 Creator / Business
      st = await page.evaluate(READ).catch(() => null);
      const wantCat = CATEGORY === 'business' ? (st && st.businessBtn) : (st && st.creatorBtn);
      if (wantCat) {
        console.log(`  🖱️ 选类别「${wantCat.text}」`);
        await page.mouse.click(wantCat.x, wantCat.y);
        await page.waitForTimeout(2500);
        const nx = await page.evaluate(READ).catch(() => null);
        if (nx && nx.nextBtn) {
          await page.mouse.click(nx.nextBtn.x, nx.nextBtn.y);
          await page.waitForTimeout(3000);
        }
      } else {
        console.log(`  ⚠️ 页面上没看到类别选项（Creator/Business），可能流程变了 —— 截图留档后停止`);
        try { fs.writeFileSync(path.join(OUT_DIR, `${env}-nocat-${Date.now()}.png`), await page.screenshot()); } catch { /* ignore */ }
        continue;
      }

      // 后面几屏（联系信息/确认）尽量往下推，但**不填任何个人信息**
      for (let round = 1; round <= 4; round++) {
        st = await page.evaluate(READ).catch(() => null);
        if (!st) break;
        if (st.alreadyPro) break;
        const go = st.doneBtn || st.nextBtn;
        if (!go) break;
        console.log(`  第 ${round} 步：点「${go.text}」`);
        await page.mouse.click(go.x, go.y);
        await page.waitForTimeout(3500);
      }

      await page.goto(`https://www.instagram.com/${encodeURIComponent(String(a.username || '').replace(/^@/, ''))}/?hl=en`,
        { waitUntil: 'domcontentloaded' }).catch(() => {});
      await page.waitForTimeout(4000);
      const after = await page.evaluate(READ).catch(() => null);
      if (after && after.alreadyPro) {
        console.log('  ✅ 已转成专业账号（主页出现 Professional dashboard）');
        // 顺手更新配置里的标记，让平台页能显示"已有 insights 能力"
        try {
          const c2 = readJson(CFG_PATH, {});
          const hit = (c2.accounts || []).find((x) => String(x.bitEnvId || x.browserEnv || x.name).toUpperCase() === env);
          if (hit) { hit.professional = true; fs.writeFileSync(CFG_PATH, JSON.stringify(c2, null, 2) + '\n', 'utf8'); }
        } catch { /* ignore */ }
      } else {
        console.log('  ⚠️ 走完了流程但主页没看到 Professional dashboard —— 可能没转成（也可能刚转完还没生效），请自己到 App 里确认');
        try { fs.writeFileSync(path.join(OUT_DIR, `${env}-after-${Date.now()}.png`), await page.screenshot()); } catch { /* ignore */ }
      }
    } catch (e) {
      console.log(`  ❌ ${String(e.message || e)}`);
    } finally {
      if (page) { try { await closeFoxPage(env, API); } catch { /* ignore */ } }
    }
    if (targets.length > 1) await sleep(5000);
  }
}

const isMain = process.argv[1] && process.argv[1].includes('ins-switch-professional');
if (isMain) {
  main().catch((e) => {
    console.error('\n❌ 失败:', e && e.stack ? e.stack : e);
    process.exit(1);
  });
}

export { READ, ENTRY_URL };
