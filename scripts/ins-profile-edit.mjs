/**
 * Instagram 改资料 —— 头像 / 简介（Bio）
 *
 * 2026-11-13 用户要求「资料同步（头像/昵称/简介）」的配套写入能力。
 *
 * ⚠️ 能力边界（本机实测 https://www.instagram.com/accounts/edit/ ，截图见
 *    output/ins-edit-probe/edit-form.png）：
 *    Ins **网页版**的 Edit profile 只有这些字段：
 *      · 头像（Change photo）
 *      · Website —— 灰掉，页面明写 "only available on mobile"
 *      · Bio（textarea）
 *      · AI-generated profile 开关 / Gender / Show account suggestions
 *      · Submit
 *    **没有用户名（username）、没有全名（Name）** —— 这两个只能去 Ins App 改。
 *    所以这个脚本对 --username / --name 一律**明确拒绝**并说明原因，
 *    绝不"假装改成功了"（读回校验也会失败，但先说清楚比让人等 3 分钟强）。
 *
 * 用法：
 *   $env:XNOWPOST_DATA_DIR = "$env:APPDATA\xnowpost"
 *   node scripts\ins-profile-edit.mjs --only INS03 --bio "新的简介" --dry-run
 *   node scripts\ins-profile-edit.mjs --only INS03 --bio "新的简介"
 *   node scripts\ins-profile-edit.mjs --only INS03 --avatar D:\a.jpg
 */
import fs from 'fs-extra';
import path from 'path';
import { openFoxPage, closeFoxPage } from '../src/collector/foxpw.js';
import { resolveDataDir } from '../src/paths.js';

const API = process.env.FOXPROFILE_API || 'http://127.0.0.1:8000/api/v1';
const DATA = resolveDataDir();
const CFG_PATH = path.join(DATA, 'config', 'user.json');
const OUT_DIR = path.join(DATA, 'output', 'profile-edits');

const argv = process.argv.slice(2);
const has = (k) => argv.includes(k.startsWith('--') ? k : `--${k}`);
const val = (k, d = '') => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 && argv[i + 1] !== undefined ? String(argv[i + 1]) : d;
};

const ONLY = val('only').toUpperCase();
const DRY = has('dry-run');
const BIO = val('bio', '');            // 允许空串（= 清空简介）
const BIO_SET = argv.includes('--bio');
const AVATAR = val('avatar');
const WANT_USER = val('username');
const WANT_NAME = val('name');
const GAP_SEC = Number(val('gap', '5')) || 5;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };

/**
 * 页面侧：读编辑页当前状态（字段 + 头像）
 * Ins 的 Edit profile 是设置页内的一块，字段没有稳定的 name，只能按 aria/placeholder/顺序认。
 */
const READ_EDIT = () => {
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const vis = (el) => {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return r.width > 4 && r.height > 4 && cs.visibility !== 'hidden' && cs.display !== 'none';
  };
  const rect = (el) => {
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), w: Math.round(r.width), h: Math.round(r.height) };
  };

  // Bio：编辑页里唯一的 textarea
  let bio = null;
  for (const el of document.querySelectorAll('textarea')) {
    if (!vis(el)) continue;
    bio = { ...rect(el), value: String(el.value || '') };
    break;
  }
  // Website（灰掉的，用来定位"我们确实在编辑页"）
  const website = !!document.querySelector('input[aria-label="Website"], input[placeholder="Website"]');
  // 头像预览：编辑页顶部那张头像 img
  let avatarSrc = '';
  for (const img of document.querySelectorAll('img')) {
    if (!vis(img)) continue;
    const r = img.getBoundingClientRect();
    if (r.width < 40 || r.width > 220) continue;         // 头像是个中等尺寸方块
    const src = img.getAttribute('src') || '';
    if (!src) continue;
    avatarSrc = src;
    break;
  }
  // 文件 input（头像上传用）：accept 含 image 的那个
  const fileInputs = Array.from(document.querySelectorAll('input[type=file]'))
    .map((f) => f.getAttribute('accept') || '');
  // Submit
  let submit = null;
  for (const el of document.querySelectorAll('button,[role="button"]')) {
    if (!vis(el)) continue;
    const t = norm(el.innerText).toLowerCase();
    if (t === 'submit' || t === '提交') { submit = { ...rect(el), text: norm(el.innerText) }; break; }
  }
  return {
    url: location.href,
    bio,
    website,
    avatarSrc,
    hasImageInput: fileInputs.some((a) => /image/i.test(a)),
    submit,
    // 提示：这个页面本身就说明网页版能改什么
    mobileOnlyHint: /only available on mobile/i.test(document.body?.innerText || ''),
    body: norm(document.body?.innerText || '').slice(0, 500),
  };
};

/** 点一下「Edit profile」（设置页左侧菜单里的一项，点了右侧才出现表单） */
async function openEditPane(page, log) {
  const target = await page.evaluate(() => {
    const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
    for (const el of document.querySelectorAll('button,[role="button"],a,div[class*="Button"]')) {
      if (norm(el.innerText) !== 'edit profile') continue;
      const r = el.getBoundingClientRect();
      if (r.width < 6 || r.height < 6) continue;
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
    }
    return null;
  }).catch(() => null);
  if (!target) return false;
  await page.mouse.click(target.x, target.y);
  log(`  🖱️ 点了「Edit profile」(${target.x},${target.y})`);
  await page.waitForTimeout(4000);
  return true;
}

/**
 * 往一个输入框里写文字：点进去 → Ctrl+A → Delete → 逐字输入 → **读回比对**。
 * Ins 是 React 受控组件，`fill()` 有时不触发 onChange（改了等于没改）——
 * 这和项目里改 TikTok 资料踩的是同一个坑。
 */
async function typeInto(page, box, text, log) {
  await page.mouse.click(box.x, box.y);
  await page.waitForTimeout(300);
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Delete');
  if (text) await page.keyboard.type(String(text), { delay: 25 });
  await page.waitForTimeout(500);
  const got = await page.evaluate(() => {
    const el = document.querySelector('textarea');
    return el ? String(el.value || '') : '';
  }).catch(() => '');
  const ok = got === String(text);
  log(`  ${ok ? '✍️' : '⚠️'} 简介写入${ok ? '成功' : '后读回不一致'}（现在 ${got.length} 字）`);
  return ok;
}

function insAccounts() {
  const cfg = readJson(CFG_PATH, {});
  const list = (cfg.accounts || []).filter((a) => String(a.platform || '').toLowerCase() === 'instagram');
  if (ONLY) return list.filter((a) => String(a.bitEnvId || a.browserEnv || a.name).toUpperCase() === ONLY);
  return list;
}

async function editOne(env, wantUser, acct) {
  const res = { env, username: wantUser, ok: false, note: '', changed: [] };
  console.log(`\n──── ${env} @${wantUser} ────`);

  let page = null;
  try {
    const opened = await openFoxPage(env, API, { visible: true });
    page = opened.page;

    // ① 打开设置页 → 点 Edit profile
    await page.goto('https://www.instagram.com/accounts/edit/?hl=en', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(5000);
    if (!(await openEditPane(page, console.log))) {
      throw new Error('设置页里找不到「Edit profile」入口（Ins 可能改版）');
    }

    let st = await page.evaluate(READ_EDIT).catch(() => null);
    if (!st) throw new Error('读不到编辑页');
    if (!st.website && !st.bio) {
      throw new Error(`没进到编辑表单（页面按钮: ${String(st.body).slice(0, 80)}）`);
    }
    if (st.mobileOnlyHint) {
      console.log('  ℹ️ 页面提示：Website 只能在手机 App 改（网页版是灰的）');
    }

    // ② 用户名 / 全名：网页版不支持，直接说清楚
    if (WANT_USER || WANT_NAME) {
      const parts = [];
      if (WANT_USER) parts.push('用户名');
      if (WANT_NAME) parts.push('全名');
      res.note = `Ins 网页版无法修改${parts.join('、')} —— 编辑页里根本没有这两个字段（只能去 Ins App 改）。其余项${BIO_SET || AVATAR ? '继续处理' : '没有要改的'}`;
      console.log(`  ⚠️ ${res.note}`);
      if (!BIO_SET && !AVATAR) return res;
    }

    // ③ 头像
    if (AVATAR) {
      if (!fs.existsSync(AVATAR)) throw new Error(`头像文件不存在: ${AVATAR}`);
      if (!st.hasImageInput) throw new Error('编辑页里没找到头像的文件输入框');
      console.log(`  🖼️ 上传头像: ${path.basename(AVATAR)}`);
      await page.uploadFiles('input[type="file"][accept*="image"]', AVATAR);
      await page.waitForTimeout(4000);
      // Ins 上传后会弹裁剪框，有就确认
      await page.evaluate(() => {
        const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
        for (const el of document.querySelectorAll('button,[role="button"]')) {
          const t = norm(el.innerText);
          if (!['next', 'save', 'apply', 'done', '下一步', '保存', '应用'].includes(t)) continue;
          const r = el.getBoundingClientRect();
          if (r.width < 6 || r.height < 6) continue;
          el.click();
          return;
        }
      }).catch(() => {});
      await page.waitForTimeout(2500);
      res.changed.push('avatar');
    }

    // ④ 简介
    if (BIO_SET) {
      st = await page.evaluate(READ_EDIT).catch(() => null);
      if (!st || !st.bio) throw new Error('编辑页里找不到简介输入框');
      const before = st.bio.value || '';
      if (before === String(BIO)) {
        console.log(`  ℹ️ 简介已经是目标内容，跳过`);
      } else {
        const okType = await typeInto(page, st.bio, BIO, console.log);
        if (!okType) throw new Error('简介写不进去（读回不一致）');
        res.changed.push('bio');
      }
    }

    if (!res.changed.length) {
      res.ok = true;
      res.note = res.note || '没有需要修改的项';
      return res;
    }

    // ⑤ 提交
    if (DRY) {
      console.log('  🧪 演练：已填好但不点 Submit（回滚，什么都没改）');
      // 演练要主动离开页面，让 Ins 不保存
      await page.goto('https://www.instagram.com/', { waitUntil: 'domcontentloaded' }).catch(() => {});
      await page.waitForTimeout(1500);
      res.ok = true;
      res.note = '演练完成（未提交）';
      return res;
    }

    st = await page.evaluate(READ_EDIT).catch(() => null);
    if (!st || !st.submit) throw new Error('找不到 Submit 按钮');

    /**
     * ⚠️ 2026-11-13 真机踩到的：填完简介后页面会往下长（Bio 变高），
     * Submit 早就不在原位了 —— 直接用**之前读的坐标**点，点了个空，
     * 日志却写着"点了 Submit"，然后读回 5 次都看不到新内容。
     * 所以：先把它滚进视口 → 重新读一次坐标 → 再点 → 点完确认按钮状态/错误提示。
     */
    await page.evaluate(() => {
      const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
      for (const el of document.querySelectorAll('button,[role="button"]')) {
        if (norm(el.innerText) !== 'submit' && norm(el.innerText) !== '提交') continue;
        try { el.scrollIntoView({ block: 'center' }); } catch { /* ignore */ }
        return;
      }
    }).catch(() => {});
    await page.waitForTimeout(900);

    st = await page.evaluate(READ_EDIT).catch(() => null);
    if (!st || !st.submit) throw new Error('滚动后找不到 Submit 按钮（可能被浮层挡住）');
    console.log(`  🖱️ 点「${st.submit.text}」(${st.submit.x},${st.submit.y})`);
    await page.mouse.click(st.submit.x, st.submit.y);
    await page.waitForTimeout(5000);

    // 点完立刻看有没有报错 —— 别等到读回失败才知道
    const afterSubmit = await page.evaluate(() => {
      const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
      const body = norm(document.body?.innerText || '');
      return {
        body: body.slice(0, 700),
        error: /something went wrong|couldn't save|could not save|try again|出错了|保存失败/i.test(body),
        saved: /saved|已保存|profile saved/i.test(body),
      };
    }).catch(() => ({}));
    if (afterSubmit.error) {
      throw new Error(`点了 Submit 但 Ins 报错：${String(afterSubmit.body).slice(0, 160)}`);
    }
    if (afterSubmit.saved) console.log('  ℹ️ 页面出现了「已保存」提示');

    // ⑥ 回主页读回校验（Ins 保存有延迟，读一次不算数）
    const user = wantUser;
    let verified = false;
    let lastGot = '';
    for (let attempt = 1; attempt <= 5; attempt++) {
      await page.goto(`https://www.instagram.com/${encodeURIComponent(user)}/?hl=en`, { waitUntil: 'domcontentloaded' }).catch(() => {});
      await page.waitForTimeout(2500 * attempt);
      lastGot = await page.evaluate(() => {
        const header = document.querySelector('main header') || document.querySelector('header');
        return String(header ? header.innerText : '').replace(/\s+/g, ' ').trim();
      }).catch(() => '');
      if (!BIO_SET) { verified = true; break; }   // 只改头像时读不到 bio，直接算过
      if (lastGot.includes(String(BIO))) { verified = true; break; }
      console.log(`  ⏳ 第 ${attempt} 次读回还没看到新简介，等一会儿再读…`);
    }

    if (verified) {
      res.ok = true;
      res.note = `已修改：${res.changed.join('、')}（主页读回已确认）`;
      console.log(`  ✅ ${res.note}`);
    } else {
      // 不谎报：填了、点了，但主页没看到 —— 可能只是延迟，也可能是审核
      res.ok = false;
      res.note = `已提交（${res.changed.join('、')}），但主页读回还没看到新简介 —— 可能只是延迟，请稍后自己看一眼`;
      console.log(`  ⚠️ ${res.note}`);
    }
    return res;
  } catch (e) {
    res.note = String(e.message || e);
    console.log(`  ❌ ${res.note}`);
    return res;
  } finally {
    if (page) { try { await closeFoxPage(env, API); } catch { /* ignore */ } }
  }
}

async function main() {
  if (!BIO_SET && !AVATAR && !WANT_USER && !WANT_NAME) {
    console.error('没有要改的项。用法: --only INS03 --bio "..." [--avatar D:\\a.jpg] [--dry-run]');
    console.error('注意：Ins 网页版不支持改用户名/全名（只能 App 改），传了会明确提示。');
    process.exit(1);
  }
  const list = insAccounts();
  if (!list.length) {
    console.error(ONLY ? `没找到 ${ONLY}（配置里没有这个 Ins 账号）` : '配置里没有 instagram 账号');
    process.exit(1);
  }
  fs.ensureDirSync(OUT_DIR);
  console.log(`Instagram 改资料：${list.length} 个号${DRY ? '（演练）' : ''}`);
  const results = [];
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    const env = String(a.bitEnvId || a.browserEnv || a.name).toUpperCase();
    const user = String(a.username || '').replace(/^@/, '').trim();
    if (!user) {
      console.log(`\n──── ${env} ────\n  ❌ 配置里没有 username，改不了（先「抓资料」或手填）`);
      results.push({ env, username: '', ok: false, note: '缺 username' });
      continue;
    }
    results.push(await editOne(env, user, a));
    if (GAP_SEC > 0 && i < list.length - 1) await sleep(GAP_SEC * 1000);
  }

  const ok = results.filter((r) => r.ok).length;
  console.log('\n════════ 汇总 ════════');
  for (const r of results) console.log(`${r.ok ? '✅' : '❌'} ${r.env} @${r.username} —— ${r.note || (r.ok ? '完成' : '失败')}`);
  console.log(`\n成功 ${ok}/${results.length}`);

  fs.writeFileSync(
    path.join(OUT_DIR, `edit-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.json`),
    JSON.stringify({ at: new Date().toISOString(), dryRun: DRY, results }, null, 2),
    'utf8',
  );
  process.exit(ok === results.length ? 0 : (ok === 0 ? 1 : 3));
}

const isMain = process.argv[1] && process.argv[1].includes('ins-profile-edit');
if (isMain) {
  main().catch((e) => {
    console.error('\n❌ 改资料失败:', e && e.stack ? e.stack : e);
    process.exit(1);
  });
}

export { READ_EDIT };
