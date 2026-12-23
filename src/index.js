import 'dotenv/config';
import { generateVideoContent, generatePostContent, setScreenshotContext, setStrategy, getActiveMarket, getActiveStrategy } from './engine/text.js';
import { getStrategy, strategyKeys } from './engine/strategy.js';
import { sanitizeBrand, sanitizeBrandDeep, brandLineFor } from './engine/brand.js';
import { describeScreenshots } from './engine/vision.js';
import { maskPromoCodes } from './engine/mask.js';
import { generateImageToFile, generatePlaceholderToFile, imageQuality } from './engine/image.js';
import { getFontStatus } from './engine/fonts.js';
import { synthesizeAllPlatforms, generateVoiceTrack } from './engine/video.js';
import { prependCoverCard } from './engine/covercard.js';
import { printQualityReport } from './quality.js';
import { fetchBrollForScenes, attachUserMaterials } from './engine/material.js';
import { generateHeroClip } from './engine/i2v.js';
import { pushVideoContent, pushPostContent } from './notifier.js';
import { getSessionDir } from './organizer.js';
import { saveCostLog, getSessionCost, imageUnitPrice } from './engine/cost.js';
import { verifyMediaTools } from './engine/tools.js';
import { validateApiKeys } from './engine/apikey.js';
import { getDeepSeekConfig, getSceneCount, getVideoStyleConfig, getContentPolicy } from './engine/config.js';
import { readProfileOverride } from './market-override.js';
import { resolveDataDir } from './paths.js';
import { writeFileAtomic, writeJsonAtomic } from './fs-atomic.js';
// 自动发布的平台分派只有一份实现（2026-11-29 审计 P0-2）：界面和 CLI 都走这里，
// 以前 index.js 自己写 `if instagram / else TikTok`，与 publish-one.js 漂移了两次。
import { publishOneItem } from './publisher/publish-one.js';
import { envBlockedToday } from './output-scan.js';
import path from 'path';
import fs from 'fs-extra';

const TIME_LABEL = new Date().getHours() < 12 ? '早上' : '晚上';

// 自动发布的耗时预算：必须**小于宿主超时**（调度器 execSync 给 15 分钟），
// 否则进程会在发布中途被强杀 —— 窗口残留、标记可能没写、下一轮重复上传（P2-5）。
const AUTO_PUBLISH_BUDGET_MS = Number(process.env.XNOWPOST_PUBLISH_BUDGET_MS) > 0
  ? Number(process.env.XNOWPOST_PUBLISH_BUDGET_MS)
  : 12 * 60 * 1000;

/**
 * D2（2026-12-08）：CLI 的 Key 回退 —— 环境变量为空时读运行时配置 `config/user.json`。
 *
 * 客户会怎么遇到：他在界面「设置」里把 DeepSeek / 硅基流动 Key 填好了，界面里用得挺好；
 * 然后照着文档跑命令行，得到一句「API Key 未正确配置」，以为软件坏了或者 Key 买错了。
 * 实际 CLI 只读 process.env / .env，而 .env 是模板占位符（sk-your-api-key-here）。
 *
 * 只回填**空着的**环境变量：已经 export 的优先，绝不覆盖。
 * 读不到 / 解析失败一律静默返回，交给后面的 validateApiKeys 正常报错。
 *
 * @returns {{applied:string[], file:string, cfg:object|null, exists:boolean}}
 */
function keysFromRuntimeConfig() {
  const dir = resolveDataDir();
  const file = path.join(dir, 'config', 'user.json');
  const out = { applied: [], file, cfg: null, exists: false };
  try {
    if (!fs.existsSync(file)) return out;
    out.exists = true;
    out.cfg = JSON.parse(fs.readFileSync(file, 'utf-8'));
  } catch (_) {
    return out; // 坏文件不在这里报，交给下面的校验
  }
  if (!out.cfg || typeof out.cfg !== 'object') return out;

  const MAP = [
    ['DEEPSEEK_API_KEY', 'deepseekApiKey'],
    ['SILICONFLOW_API_KEY', 'siliconflowApiKey'],
    ['PEXELS_API_KEY', 'pexelsApiKey'],
  ];
  for (const [envName, field] of MAP) {
    if (String(process.env[envName] || '').trim()) continue; // 环境变量优先
    const v = String(out.cfg[field] || '').trim();
    if (!v) continue;
    process.env[envName] = v;
    out.applied.push(`${envName}←${field}`);
  }
  return out;
}

/**
 * D11（2026-12-08）：`user.json` 里的 `dataDir` 字段指向**别处**时，大字警告。
 *
 * 为什么危险：这个字段指向的不是自己所在的目录（生产机实测：文件在 C:\XNOWPost-data，
 * 字段却写着 AppData 那份所在的目录）。旧代码里有人照着它设 XNOWPOST_DATA_DIR，
 * 结果读到另一份「20 个号里缺 4 个」的 user.json —— TK17/TK18/INS07/INS11 四个号
 * 生成完视频才报「配置中找不到账号: XXX」，白烧一轮约 ¥0.12。客户用命令行几乎必然踩。
 *
 * 处置：**只警告不阻断**（配置确实可能是从别处拷来的，业务上还得能用），
 * 但必须把两个路径都打出来，并明说「以当前生效目录为准，dataDir 字段不参与路径解析」。
 */
function warnDataDirConflict(cfg, cfgFile) {
  if (!cfg || typeof cfg !== 'object') return;
  const declared = String(cfg.dataDir || '').trim();
  if (!declared) return;
  const actual = resolveDataDir();
  let same = false;
  try {
    same = path.resolve(declared).toLowerCase() === path.resolve(actual).toLowerCase();
  } catch (_) {
    same = false;
  }
  if (same) return;
  console.warn('\n⚠️  配置自相矛盾：「user.json 里的 dataDir」和「实际所在目录」不是同一个地方');
  console.warn(`   配置文件: ${cfgFile}`);
  console.warn(`   字段值  : ${declared}`);
  console.warn(`   实际目录: ${actual}`);
  console.warn('   → 本次以「实际目录」为准，dataDir 字段不参与路径解析。');
  console.warn('     若账号数对不上，说明你用的是另一份 user.json，先确认目录再跑。\n');
}

/**
 * 写 FAILED 标记（P1-4）
 * 合成失败/流程异常时留下可被上层（调度器、GUI）识别的痕迹，
 * 同时由退出码给出非零结果 —— 旧实现只打一条警告然后 exit 0，
 * 调度器因此记录"✅ 完成"，半成品 session 被当成有效产出。
 */
async function markFailed(sessionDir, stage, err, extra = {}) {
  try {
    await writeJsonAtomic(path.join(sessionDir, 'FAILED'), {
      stage,
      reason: err?.message || String(err),
      at: new Date().toISOString(),
      ...extra,
    }, 2);
    console.log(`  🚩 已写入失败标记: ${path.join(sessionDir, 'FAILED')}`);
  } catch (e) {
    console.warn(`  ⚠️ 写入 FAILED 标记失败: ${e.message}`);
  }
}

/**
 * D12（2026-12-08）：写「已发出但未确认」标记 —— **不写 FAILED**。
 *
 * 为什么要独立文件：`.published`（发布器点 Post 瞬间写入，`confirmed:false`）和 `FAILED`
 * 同时存在时，界面一处显示「已发布」、一处显示「失败」，客户不知道要不要重发 ——
 * 这正是重复发帖的诱因。但两件事本身都没错：
 *   · 真点过 Post → 必须留证据，否则下一轮 `scanUnpublished` 会重传（一条变四条）
 *   · 没拿到"已公开"证据 → 必须告诉客户去后台核对
 * 错的只是把它们塞进同一个「失败」语义里。所以改用独立标记：
 *   `PENDING_CONFIRM.json` = 已发出、待人工核对（既不是失败，也不是成功）
 *
 * 兼容：
 *   · `output-scan.js#classifySession` 认这个文件 → skip，并在界面上归入「需要处理」
 *   · 老数据里的 `FAILED(published:true)` 仍按 `failed-published` 处理，行为不变
 *   · `.published` 仍在，所以「不许重发」这条安全线没有放松
 */
async function markPendingConfirm(sessionDir, err, extra = {}) {
  try {
    await writeJsonAtomic(path.join(sessionDir, 'PENDING_CONFIRM.json'), {
      stage: '发布未确认',
      reason: err?.message || String(err || ''),
      at: new Date().toISOString(),
      published: true,
      ...extra,
    }, 2);
    console.log(`  ⏸️ 已写入「待确认」标记: ${path.join(sessionDir, 'PENDING_CONFIRM.json')}`);
  } catch (e) {
    /**
     * 兜底（复审 2026-12-08 提出）：**这里不能只警告**。
     *
     * `.published` 的写入在 `tiktok.js:457` 和 `publish-one.js` 里同样是 try-catch 吞异常，
     * 若两者因同一原因（目录不可写、磁盘满）一起失败，这个会话就变成"什么标记都没有"
     * → 下一轮 `scanUnpublished` 判 `publish` → **一条内容发两次**。
     * 所以 PENDING_CONFIRM 写失败时退回老写法 `FAILED{published:true}`：
     * `classifySession` 对它的处置是 skip（reason=`failed-published`），安全线不断。
     */
    console.warn(`  ⚠️ 写入待确认标记失败: ${e.message}（退回 FAILED 兜底）`);
    try {
      await writeJsonAtomic(path.join(sessionDir, 'FAILED'), {
        stage: '发布未确认',
        reason: err?.message || String(err || ''),
        at: new Date().toISOString(),
        published: true,
        note: 'pending-confirm-fallback',
        ...extra,
      }, 2);
    } catch (e2) {
      console.error(`  ❌ 兜底标记也写不进去，本条下一轮有重复发布风险: ${e2.message}`);
    }
  }
}

/** 分镜图路径（01 起编号，与 video.js 的 concat 列表一致） */
function slidePathOf(slidesDir, idx) {
  return path.join(slidesDir, `scene_${String(idx + 1).padStart(2, '0')}.png`);
}

// 品牌官网行：以前硬编码成 "xnow.taikon.top" 拼在每条文案末尾，
// 与「不出现网址」的合规规则自相矛盾。改成 config 里的 content.brandUrl，
// 默认留空；想引流就填上。规则本身在 engine/brand.js 的 brandLineFor（可单测）。
function brandLine() {
  return brandLineFor(getContentPolicy() || {});
}

// 封面第 4 页那行按钮文字也是"留网址"：画在图上比写在文案里传播更广。
// 「不留联系方式」开着就留空（客户口径「绝对不许留微信 / QQ / 网址」）。
function coverCtaUrl() {
  const cp = getContentPolicy() || {};
  if (cp.noContact) return '';
  // 兜底不给默认域名：装到别的用户机器上，不填就留空，不能把本项目的域名印到人家视频上
  return readProfileOverride().brandUrl || '';
}

// 本次生成时用户当场选的截图（控制台通过环境变量传来）
function readUserImages() {
  const raw = process.env.XNOWPOST_USER_IMAGES;
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.filter(p => typeof p === 'string' && p) : [];
  } catch (_) {
    return [];
  }
}

/**
 * 把文案写成 `文案.txt`（发布器当标题用）+ `描述.txt`（中英双语 Description）。
 * 抽成独立函数是为了让「只生成文案」模式（--text-only）和视频流程**共用同一份写法** ——
 * 复制一份迟早会漂移（一边改了标签规则、另一边没改）。
 * @returns {{tagLine:string, bilingual:string}}
 */
async function writeContentFiles(sessionDir, c) {
  // 品牌兜底（2026-11-04 用户口径：不要出现上游品牌，用我的品牌 XNOW）。
  // 引擎侧 text.js 已经归一过一次，这里再跑一遍是因为**发布器读的是这两个 txt**：
  // 标题/描述只要漏一个上游招牌名，发出去就撤不回来（幂等，不会改写正常的 XNOW）。
  const pf = readProfileOverride();
  const rebranded = sanitizeBrandDeep(c, pf.brand);
  if (rebranded.length) {
    console.log(`🏷️ 写盘前品牌归一：${rebranded.slice(0, 6).join(', ')}${rebranded.length > 6 ? ` 等 ${rebranded.length} 处` : ''}`);
  }
  // 标签规范化：英文标签原文常带空格（"#secure browsing"），TikTok 只把空格前那段当标签，
  // 后面变成普通文字 → 白写。统一去掉空格（#SecureBrowsing / #securebrowsing 都能被索引），
  // 并按小写去重，避免 #VPN 和 #vpn 重复占位。
  const normTag = (t) => sanitizeBrand(String(t || ''), pf.brand).replace(/^#/, '').replace(/\s+/g, '').trim();
  const seenTag = new Set();
  const tagLine = [...(c.tags_zh || []), ...(c.tags_en || [])]
    .map(normTag)
    .filter((t) => {
      if (!t) return false;
      const k = t.toLowerCase();
      if (seenTag.has(k)) return false;
      seenTag.add(k);
      return true;
    })
    .map((t) => '#' + t)
    .join(' ');
  const desc = `${c.title_zh}\n${c.title_en}\n\n${(c.scenes || []).map((s, i) => `${i + 1}. ${s.scene_text_zh}`).join('\n')}\n\n${tagLine}${brandLine()}`;
  await writeFileAtomic(path.join(sessionDir, '文案.txt'), desc, 'utf-8');

  // 发布用 Description（中英双语）：国内用户看中文、海外用户看英文。
  // 在**生成阶段**就定稿，发布器直接原样粘贴，不再临时拼装 —— 这样文案是"一处生成、多处一致"。
  /**
   * 取前两屏 + **最后一屏**（2026-11-14 用户口径「主要以网站涨粉 播放 点赞 为主」）：
   * 原来只取前两屏 —— 而 CTA（"0.03元起，官网下单自动交付"）通常写在**最后一句**，
   * 发布器贴的是 `描述.txt`，那份里没有 CTA，观众看完根本不知道去哪买，等于白投。
   * 现在补最后一屏：痛点（前两屏）+ 卖点/CTA（末屏）都在描述里。
   */
  const scenes = c.scenes || [];
  const pickIdx = new Set();
  if (scenes.length) {
    pickIdx.add(0);
    if (scenes.length > 1) pickIdx.add(1);
    pickIdx.add(scenes.length - 1);   // CTA 一般在末屏
  }
  const pairLines = [];
  for (const idx of [...pickIdx].sort((a, b) => a - b)) {
    const s = scenes[idx];
    if (!s) continue;
    if (s.scene_text_zh) pairLines.push(s.scene_text_zh);
    if (s.scene_text_en) pairLines.push(s.scene_text_en);
  }
  // 发布用标签不要全量：TikTok 一条挂 14 个标签观感很差，也稀释权重。
  // 中英交替取 6 个（前半英文给海外、后半中文给国内）。
  const asciiTag = (t) => /^[A-Za-z0-9_]+$/.test(t);
  const allTags = tagLine.split(/\s+/).filter(Boolean);
  const enTags = allTags.filter((t) => asciiTag(t.slice(1)));
  const zhTags = allTags.filter((t) => !asciiTag(t.slice(1)));
  const picked = [];
  while (picked.length < 6 && (enTags.length || zhTags.length)) {
    if (picked.length % 2 === 0 && enTags.length) picked.push(enTags.shift());
    else if (zhTags.length) picked.push(zhTags.shift());
    else if (enTags.length) picked.push(enTags.shift());
    else break;
  }
  const postTagLine = picked.join(' ');

  /**
   * 品牌官网必须写进 `描述.txt`（2026-11-13 抓到的真 bug）：
   * 上面那行 `文案.txt` 一直带 `${brandLine()}`，但**视频走的是 `描述.txt`**
   * （TikTok/Ins 发布器读的是它）—— 于是真机发出去的文案里没有官网，
   * 只有 `文案.txt` 那份带（没人看那份）。用户口径是「推 xnow.taikon.top」，
   * 官网丢了等于这条广告白投。两份都加，别再漏。
   */
  const bilingual = [c.title_zh || '', c.title_en || '', pairLines.join('\n'), `${postTagLine}${brandLine()}`]
    .filter((s) => String(s || '').trim())
    .join('\n\n');
  await writeFileAtomic(path.join(sessionDir, '描述.txt'), bilingual, 'utf-8');
  return { tagLine, bilingual };
}

async function runVideoPipeline(sessionDir, index, topic) {
  let workDir;
  console.log(`\n🎬 === 视频 ===`);

  // 用户这次上传了截图 → 先读图，再写文案。
  // 顺序很关键：必须在 generateVideoContent 之前，否则文案还是凭空写的，
  // 画面和文案两张皮（这正是之前的问题）。
  const shots = readUserImages();
  if (shots.length) {
    const desc = await describeScreenshots(shots, { apiKey: process.env.SILICONFLOW_API_KEY });
    setScreenshotContext(desc);
    if (desc) console.log(`  🧠 文案将围绕截图内容展开`);
  } else {
    setScreenshotContext('');
  }

  const c = await generateVideoContent(topic);
  console.log(`  ✅ ${c.title_zh}`);

  await fs.ensureDir(sessionDir);

  // 文案与双语描述的写法抽到 writeContentFiles()（--text-only 模式共用同一份）
  await writeContentFiles(sessionDir, c);

  let ok = false;
  try {
    workDir = path.join(sessionDir, '_video');
    const slidesDir = path.join(workDir, 'slides');
    await fs.ensureDir(slidesDir);

    // ⭐ 先配音，再生图（省钱顺序）。
    // 配音免费但最容易坏（微软轮换令牌 → 403，实测过一次）；
    // 生图每张 ≈¥0.02。先配音：坏在配音上只损失 DeepSeek 的 ¥0.0095；
    // 先配图：坏在配音上要烧掉 9 张图 ≈¥0.18 才失败。
    console.log('  🗣️ 先做配音（失败则一分钱不花在生图上）...');
    const voiceTrack = await generateVoiceTrack(workDir, c);

    // 实拍素材（免费）：有 Pexels Key 时优先用真实拍摄的画面，
    // 没有 Key / 搜不到 → 自动回退 AI 静态图 + 运镜，不影响出片。
    // 放在生图之前：它免费，而每张 AI 图 ≈¥0.02。
    const style = getVideoStyleConfig();
    const scenes = c.scenes;

    // 用户自带截图优先于一切素材源 —— 自己的后台/产品截图比图库更贴切，
    // 而且完全免费（只是本地转码）。
    // 来源优先级：控制台当场选的图片（环境变量） > 设置里的素材目录
    let materialSource = style.materialsDir;
    const shotsEnv = readUserImages();
    if (shotsEnv.length) materialSource = shotsEnv;
    // 截图只占少数几镜（默认 2），其余交给实拍 / AI 画面
    const maxShotScenes = Number(style.materialsMaxScenes) > 0
      ? Math.min(Number(style.materialsMaxScenes), 4) : 2;

    // 自动打码：截图里常印着优惠码／邀请码，不该出现在成片里。
    // 只在"本次上传了截图"时触发（素材目录模式不动用户原图）。
    if (Array.isArray(materialSource) && materialSource.length && getContentPolicy().maskPromoCode) {
      try {
        const masked = await maskPromoCodes(materialSource.slice(0, maxShotScenes), {
          apiKey: process.env.SILICONFLOW_API_KEY,
          outDir: path.join(sessionDir, '_masked'),
        });
        if (masked.maskedCount > 0) console.log(`  🔒 已打码 ${masked.maskedCount} 处优惠码`);
        for (const r of masked.reasons || []) console.log(`  ⚠️ ${r}`);
        materialSource = masked.paths;
      } catch (e) {
        console.log(`  ⚠️ 打码流程异常（跳过，不影响出片）: ${e.message}`);
      }
    }

    const materials = await attachUserMaterials(workDir, materialSource, scenes.length, {
      maxScenes: maxShotScenes,
    });
    const materialIdx = new Set(materials.indices || []);
    if (materials.ok) {
      console.log(`  🖼️ 用户素材 ${materials.indices.length}/${scenes.length} 镜` +
        `（${materials.fileCount} 张图，来自 ${materials.source}）`);
    } else if (materialSource) {
      console.log(`  🖼️ 未使用用户素材（${materials.reason}）`);
    }
    // 开场镜图生视频（唯一付费的画面增强，默认关闭）：这几镜不当实拍素材搜索对象
    // 已有用户素材的分镜也跳过 —— 用户给的图比 AI 生成更可信
    const heroCount = style.heroI2V ? Math.min(style.heroScenes, scenes.length) : 0;
    const heroIdx = Array.from({ length: heroCount }, (_, i) => i).filter(i => !materialIdx.has(i));

    const broll = await fetchBrollForScenes(workDir, scenes, { skipIndices: [...heroIdx, ...materialIdx] });
    const brollIdx = new Set(broll.indices || []);
    if (broll.ok) {
      console.log(`  🎞️ 实拍素材 ${broll.fetched}/${broll.total} 镜（Pexels，免费）`);
    } else {
      console.log(`  🎞️ 未使用实拍素材（${broll.reason}）`);
    }

    // === 开场镜：先生成首帧 AI 图，再交给 Wan2.2 让它动起来 ===
    // 用图生视频（不是文生视频）是为了让产品/人物在多镜之间保持一致。
    const generatedImages = new Set();
    for (const idx of heroIdx) {
      const slidePath = slidePathOf(slidesDir, idx);
      try {
        await generateImageToFile({
          prompt: scenes[idx].image_desc,
          filepath: slidePath,
          width: 1080, height: 1920, index: idx + 1,
          title: scenes[idx].scene_text_zh, subtitle: scenes[idx].scene_text_en,
          market: getActiveMarket(),
          strategyKey: getActiveStrategy(),
          shotType: scenes[idx].shot_type, cameraMove: scenes[idx].camera_move, mood: scenes[idx].mood,
        });
        generatedImages.add(idx);
      } catch (err) {
        console.log(`  ⚠️ 开场镜第${idx + 1}镜首帧生成失败: ${err.message} → 改用实拍素材`);
        continue;
      }
      const outClip = path.join(workDir, 'broll', `scene_${String(idx + 1).padStart(2, '0')}.mp4`);
      const r = await generateHeroClip({
        imagePath: slidePath,
        prompt: scenes[idx].image_desc,
        outPath: outClip,
        apiKey: process.env.SILICONFLOW_API_KEY,
      });
      if (r.ok) {
        brollIdx.add(idx);
        console.log(`  🎬 第${idx + 1}镜使用 AI 图生视频（首帧 ¥${imageUnitPrice().toFixed(2)} + I2V）`);
      } else {
        console.log(`  ⚠️ 图生视频失败: ${r.reason} → 第${idx + 1}镜回退「AI 图 + 运镜」`);
      }
    }

    // 并发生成（每批3张，比串行快3倍）
    // ⭐ 已有实拍素材的分镜**完全不生图**：一张 ¥0.02，9 镜全有素材就省 ¥0.18，
    // 这才是"实拍素材比 AI 图便宜"真正落地的地方（否则素材免费了、图照旧花钱）。
    const BATCH = 3;
    const needIdx = scenes.map((_, i) => i)
      .filter(i => !brollIdx.has(i) && !generatedImages.has(i) && !materialIdx.has(i));
    const failedIdx = new Set();
    const savedImages = brollIdx.size;
    const savedMoney = savedImages * imageUnitPrice();
    if (needIdx.length === 0) {
      console.log(`  🎨 全部分镜已有实拍素材，跳过生图（省 ¥${savedMoney.toFixed(2)}）`);
    } else {
      console.log(`  🎨 生成 ${needIdx.length}/${scenes.length} 张分镜图（并发${BATCH}）` +
        (savedImages > 0 ? `，另外 ${savedImages} 镜用实拍素材，省 ¥${savedMoney.toFixed(2)}` : '') + '...');
    }
    for (let i = 0; i < needIdx.length; i += BATCH) {
      const batch = needIdx.slice(i, i + BATCH);
      await Promise.all(batch.map((idx) => {
        const s = scenes[idx];
        return generateImageToFile({
          prompt: s.image_desc,
          filepath: slidePathOf(slidesDir, idx),
          width: 1080, height: 1920, index: idx + 1,
          title: s.scene_text_zh, subtitle: s.scene_text_en,
          market: getActiveMarket(),
          strategyKey: getActiveStrategy(),
          shotType: s.shot_type, cameraMove: s.camera_move, mood: s.mood,
        }).catch(err => {
          failedIdx.add(idx);
          console.log(`  ⚠️ 第${idx+1}张失败: ${err.message}`);
        });
      }));
    }

    // P2-1：单张分镜图失败不能拖垮整段视频 ——
    // 旧实现只是吞掉异常，而 concat 列表照样引用缺失文件 → 整段合成失败。
    // 这里用**不花钱**的纯 Canvas 占位图补齐，保证画面与配音时间轴一一对应。
    for (const idx of [...failedIdx].sort((a, b) => a - b)) {
      if (await fs.pathExists(slidePathOf(slidesDir, idx))) continue;
      try {
        await generatePlaceholderToFile({
          filepath: slidePathOf(slidesDir, idx),
          width: 1080, height: 1920, index: idx + 1,
          title: scenes[idx]?.scene_text_zh || '',
          strategyKey: getActiveStrategy(),
        });
      } catch (e) {
        console.warn(`  ⚠️ 第${idx+1}张占位图也失败: ${e.message}`);
      }
    }

    // 独立封面（失败不阻塞）
    console.log('  🎨 封面...');
    try {
      await generateImageToFile({
// 封面底图**不许出文字**：2026-10-20 21:50 那片封面是 Kolors 按 "movie poster style"
        // 生出来的乱码英文海报字（"TINKI DIVIDED SWIND ED 7"），底下再叠我们的标题就很乱。
        // 海报感靠光影/构图给，字只能由 Canvas 叠加（那才是可控的中文标题 + 网址）。
        prompt: `${c.title_en}, cinematic dark backdrop, neon rim light, shallow depth of field, ` +
          // no signage / no storefront 是 2026-11-05 补的：光写 "no text" 挡不住 Kolors 往街景里
          // 塞霓虹招牌（实拍抽帧里标题正上方一块绿色灯牌带着字母轮廓，模糊但很抢眼）。
          // 禁掉整类物体比禁笔画有效。
          `clean product-tech mood, abstract background, no signage, no storefront, no street signs, ` +
          `no billboards, no text, no letters, no words, no watermark, no logo`,
        filepath: path.join(sessionDir, '封面.png'),
        width: 1080, height: 1920, index: 0,
        title: c.title_zh, subtitle: c.title_en,
        market: getActiveMarket(),
        strategyKey: getActiveStrategy(),
        tags: [...(c.tags_zh||[]), ...(c.tags_en||[])],
      });
    } catch (err) {
      console.log('  ⚠️ 封面失败: ' + err.message);
    }

    // 若有限流降级，明确告知：成片能出，但画面是占位图
    if (imageQuality.canvasFallbacks > 0) {
      console.warn(`  ⚠️ ${imageQuality.canvasFallbacks} 张为 Canvas 占位图（非 AI 生成）——成片画面质量下降`);
    }

    // 合成视频（FFmpeg 直接输出到 sessionDir/video.mp4，不经过临时目录）
    // ⚠️ 不再吞异常：合成失败必须让上层拿到非零结果 + FAILED 标记（P1-4）
    console.log('  🎬 合成...');
    const videoOut = path.join(sessionDir, 'video.mp4');
    // 复用上面已经生成好的音轨，不重复合成配音
    const vr = await synthesizeAllPlatforms(workDir, c, videoOut, voiceTrack);
    if (!vr || !(await fs.pathExists(vr))) {
      throw new Error('视频合成未产出文件（video.mp4 不存在）');
    }
    const size = (await fs.stat(vr)).size;
    if (size === 0) throw new Error('视频合成产出了 0 字节文件');
    // 文件大小那行已由 src/engine/video.js 的 synthOne() 打过（✅ video.mp4 (x.xMB)），
    // 这里不再重复 —— 2026-10-19 日志里同一行出现两遍，看着像合成了两次。

    // 🖼️ 开头封面卡：把 封面.png 贴到正片最前面 1.6 秒。
    // 不这么做的话，第一帧是分镜的 fade-in（全黑），平台自动封面也是黑的，
    // 刷到的人根本不知道这条视频讲什么（用户实拍反馈 2026-10-18）。
    // 失败不影响成片：回退成原来的 video.mp4，只记一笔日志。
    const coverPath = path.join(sessionDir, '封面.png');
    if (await fs.pathExists(coverPath)) {
      const tCard = Date.now();
      try {
        await prependCoverCard(vr, coverPath, { seconds: 1.6 });
        const nsize = (await fs.stat(vr)).size;
        console.log(`  ✅ 开头封面卡已加（+1.6s，${((Date.now() - tCard) / 1000).toFixed(1)}s，${(nsize / 1024 / 1024).toFixed(1)}MB）`);
      } catch (err) {
        console.log(`  ⚠️ 封面卡失败（成片照常用）: ${err.message}`);
      }
    } else {
      console.log('  ⚠️ 没有 封面.png，跳过开头封面卡');
    }

    // 📋 成片自检卡（2026-10-20 v1.6.46）：响度/时长/字幕/文案一次全测，出片即出证据。
    // 只测不改：任何一项没达标都只打印，不阻断发布。
    try {
      const assFile = (await fs.readdir(workDir).catch(() => []))
        .find((f) => /^sub_.*\.ass$/i.test(f));
      printQualityReport({
        videoFile: vr,
        scenes: c.scenes || [],
        assFile: assFile ? path.join(workDir, assFile) : null,
      });
    } catch (err) {
      console.log(`  ⚠️ 自检卡失败（不影响成片）: ${err.message}`);
    }

    // P2-12：视频产出后推送通知（此前 pushVideoContent 导入了却从未调用）
    const pushRes = await pushVideoContent(c, index, vr, TIME_LABEL);
    // 「未配置 TG」的提示由 notifier.pushVideoContent() 自己打，这里不再打一遍（同义两条）
    if (!pushRes.skipped && !pushRes.ok) console.log(`  ⚠️ 视频推送失败（不影响产出）: ${pushRes.error}`);

    ok = true;
    return { content: c, videoPath: vr };
  } finally {
    // 只有**成功**才清理中间产物。
    // 失败时必须保留 slides/ 和配音 —— 那是已经付过钱的素材（9 张图 ≈¥0.18），
    // 旧实现在 finally 里无条件删除，导致重试要重新付费。
    if (workDir && ok) {
      await fs.remove(workDir).catch(() => {});
    } else if (workDir) {
      console.warn(`  💾 已保留中间产物（已付费素材）: ${workDir}`);
    }
  }
}

async function runPostPipeline(sessionDir, index, topic, textName = '文案.txt') {
  console.log(`\n🟢 === 图文 ===`);
  const c = await generatePostContent(topic);
  console.log(`  ✅ ${c.title_zh}`);

  await fs.ensureDir(sessionDir);

  const zhs = (c.body_zh||'').split(/[。！？\n]/).filter(s=>s.trim().length>4);
  const ens = (c.body_en||'').split(/[.!?\n]/).filter(s=>s.trim().length>4);

  const cards = [
    { idx:1, title:c.title_zh, sub:c.title_en, points:[zhs[0],zhs[1]].filter(Boolean), prompt:c.image_desc },
    // 卡 2/4 以前在 prompt 里硬写了 XNOW —— 生图模型只会把字母画成乱码（实测），
    // 品牌由 Canvas 叠字负责，prompt 里不再出现任何品牌/网址（2026-11-04）。
    { idx:2, title:zhs[0]||c.title_zh, sub:ens[0]||'', points:[zhs[2],zhs[1]].filter(Boolean), prompt:`clean service dashboard UI mockup showing ${c.title_en}, modern minimal interface, no text` },
    { idx:3, title:zhs[1]||zhs[0]||'', sub:ens[1]||'', points:[zhs[2],ens[0]].filter(Boolean), prompt:`social media marketing results, ${ens[0]||c.title_en}, success visualization, no text` },
    // 封面第 4 页的按钮行 = 配置页「品牌网址」。没配就沿用内置域名（老机器行为一字不变）。
    // 「不留联系方式」开着时留空，见 coverCtaUrl。
    { idx:4, title:zhs[2]||'立即体验', sub:coverCtaUrl(), points:[zhs[0],'秒级交付 无需密码'].filter(Boolean), prompt:`${c.title_en}, call-to-action composition, energetic orange gold, no text` },
  ];

  for (const card of cards) {
    await generateImageToFile({
      prompt: card.prompt,
      filepath: path.join(sessionDir, `p${index}_${String(card.idx).padStart(2,'0')}.png`),
      width: 1080, height: 1920, index: card.idx,
      title: card.title, subtitle: card.sub,
      points: card.points,
      market: getActiveMarket(),
      strategyKey: getActiveStrategy(),
      tags: [...(c.tags_zh||[]), ...(c.tags_en||[])],
    });
  }

  // 标签必须去空格：`#social media management` 在 TikTok 里只有 #social 生效，
  // 后面全变成正文（2026-10-18 22:52 图文实测中招）。中文标签同样去空格并按小写去重。
  const normTagP = (t) => String(t || '').replace(/^#/, '').replace(/\s+/g, '').trim();
  const seenP = new Set();
  const postTags = [];
  for (const raw of [...(c.tags_zh || []), ...(c.tags_en || [])]) {
    const t = normTagP(raw);
    if (!t) continue;
    const k = t.toLowerCase();
    if (seenP.has(k)) continue;
    seenP.add(k);
    postTags.push(t);
  }
  const tags = postTags.map((t) => '#' + t).join(' ');
  const desc = `${c.title_zh}\n${c.title_en}\n\n${c.body_zh}\n\n${c.body_en}\n\n${tags}${brandLine()}`;
  // ⚠️ auto 模式会先跑视频再跑图文，两者不能抢同一个 文案.txt：
  //    发布器读的是 文案.txt 作为视频标题，所以图文另存一份
  await writeFileAtomic(path.join(sessionDir, textName), desc, 'utf-8');

  const imagePath = path.join(sessionDir, `p${index}_01.png`);
  const pushRes = await pushPostContent(c, index, imagePath, TIME_LABEL);
  // 同视频：「未配置 TG」由 notifier 自己打，这里不重复
  if (!pushRes.skipped && !pushRes.ok) console.log(`  ⚠️ 图文推送失败（不影响产出）: ${pushRes.error}`);

  console.log('  ✅ 4张轮播图');
  return { content: c, imagePath };
}

async function main() {
  const args = process.argv.slice(2);
  const mode = args.includes('--video-only') ? 'video'
    : args.includes('--post-only') ? 'post'
      : args.includes('--text-only') ? 'text'
        : 'auto';

  // 解析可选参数
  const topicIdx = args.indexOf('--topic');
  const topic = topicIdx !== -1 && topicIdx + 1 < args.length ? args[topicIdx + 1] : '';

  const autoPublish = args.includes('--auto-publish');
  const accountIdx = args.indexOf('--account');
  const accountName = accountIdx !== -1 && accountIdx + 1 < args.length ? args[accountIdx + 1] : '';

  // === 参数体检（2026-12-08 夜加）===
  // 背景：客户或自动化打错一个字（--hlep / --acount）以前会被静默忽略，于是按默认
  // auto 模式直接开跑 —— DeepSeek 与生图费用当场花出去，客户却以为只是"看个帮助"。
  // 这里把未知参数挡在**任何花钱步骤之前**（本段在预检 0 之前，key 校验之前）。
  if (args.includes('--help') || args.includes('-h')) {
    console.log(`
XNOWPost 引擎 — 命令行用法

  node src/index.js [选项]

内容模式（不传 = auto：视频 + 图文）
  --video-only        只做视频（可自动发布）
  --post-only         只做图文（不能自动发布，TikTok 发布器只认 mp4）
  --text-only         只出文案（不配音、不生图，最省钱）

发到哪个号
  --account <名称>    账号 name，如 02 / INS01 / YT01（配置里那个 name）
  --auto-publish      生成完立刻发布。不传则**只生成不发**

内容方向
  --topic <文字>      指定选题，不传按权重抽签
  --strategy <key>    定向业务线，不传按权重抽签

其他
  -h, --help          显示本帮助并退出（不花任何钱）
`);
    return 0;
  }
  {
    const KNOWN_FLAGS = ['--video-only', '--post-only', '--text-only', '--auto-publish'];
    const KNOWN_WITH_VALUE = ['--topic', '--account', '--strategy'];
    const unknown = [];
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (KNOWN_FLAGS.includes(a)) continue;
      if (KNOWN_WITH_VALUE.includes(a)) { i++; continue; }
      unknown.push(a);
    }
    if (unknown.length > 0) {
      console.error(`\n❌ 无法识别的参数：${unknown.join(' ')}`);
      console.error('   为避免误生成 / 误发布 / 误花钱，本次什么都没做。');
      console.error('   加 --help 可查看全部可用参数。\n');
      return 1;
    }
    // 带值参数后面缺值（如 `--account` 结尾），单独点名，比"未知参数"更好懂
    for (const k of KNOWN_WITH_VALUE) {
      const idx = args.indexOf(k);
      if (idx !== -1 && (idx + 1 >= args.length || args[idx + 1].startsWith('--'))) {
        console.error(`\n❌ 参数 ${k} 后面缺少值（例如 ${k} 02）`);
        console.error('   本次什么都没做。\n');
        return 1;
      }
    }
  }

  // 定向业务线（可选）：--strategy ad_delivery 只出投放业务的内容，
  // 不传就按权重抽签（定时任务/界面按钮都不传，行为不变）。
  const stratIdx = args.indexOf('--strategy');
  const strategyKey = stratIdx !== -1 && stratIdx + 1 < args.length ? args[stratIdx + 1].trim() : '';
  if (strategyKey) {
    const picked = getStrategy(strategyKey);
    if (!picked) {
      console.error(`\n❌ 未知业务线 --strategy ${strategyKey}`);
      console.error(`   可选: ${strategyKeys().map(k => `${k}(${getStrategy(k).label})`).join('  ')}\n`);
      return 1;
    }
    setStrategy(strategyKey);
    console.log(`🎯 本次定向业务线: ${picked.label}（${strategyKey}）`);
  }

  // === D2 + D11（2026-12-08）：Key 来源回退 + dataDir 自相矛盾告警 ===
  // 必须在下面的 Key 校验之前：客户在界面「设置」里配好 Key 后跑命令行，不该被拦。
  // 放在任何花钱步骤之前 —— 这里只读一个 JSON，零成本。
  const runtimeCfg = keysFromRuntimeConfig();
  if (runtimeCfg.applied.length > 0) {
    console.log(`\n🔑 Key 来源：运行时配置 ${runtimeCfg.file}`);
    console.log(`   已回填环境变量：${runtimeCfg.applied.join('、')}`);
    console.log('   （环境变量里已有的不会被覆盖；想强制用别的 Key 就先 export 再跑）\n');
  }
  warnDataDirConflict(runtimeCfg.cfg, runtimeCfg.file);

  // === 预检 0：图文 + 自动发布的组合不可能成功（P2-2）===
  // TikTok 发布器只支持视频（需要 mp4），旧实现会在**烧完 DeepSeek + 4 张生图费用之后**
  // 才抛"没有视频可发布"。这里提前失败，一分钱都不花。
  if (mode === 'post' && autoPublish && accountName) {
    console.error('\n❌ --post-only 与 --auto-publish 不能同时使用：');
    console.error('   TikTok 自动发布器目前只支持视频（需要 mp4），图文轮播暂无自动发布通道。');
    console.error('   请去掉 --auto-publish，或把该闹钟的模式改为"仅视频"。\n');
    return 1;
  }
  // 只出文案当然没有东西可发（2026-10-19 助手实测：说"约 ¥0.01 只出文案"，
  // 结果跑了整条视频流程 —— 因为 --text-only 当时根本不存在，mode=text 被当成了 auto）。
  if (mode === 'text' && autoPublish && accountName) {
    console.error('\n❌ --text-only 与 --auto-publish 不能同时使用：只出文案，没有成片可发。\n');
    return 1;
  }

  // 插画/视频模式要调用 DeepSeek 与硅基流动，占位符 Key 一定 401。
  // 放在任何花钱步骤之前：仓库里的 .env 是模板（sk-your-api-key-here），
  // 命令行直接跑会拿占位符去请求，报错信息里只有一句看不懂的 401。
  // text 模式只走 DeepSeek，不需要硅基流动（不配音、不生图）。
  if (mode === 'auto' || mode === 'video' || mode === 'text') {
    const keys = [{ value: process.env.DEEPSEEK_API_KEY, label: 'DeepSeek Key（DEEPSEEK_API_KEY）' }];
    // text 模式不配音、不生图，硅基流动的 Key 用不到 → 没配也不该拦
    if (mode !== 'text') keys.push({ value: process.env.SILICONFLOW_API_KEY, label: '硅基流动 Key（SILICONFLOW_API_KEY）' });
    const keyProblems = validateApiKeys(keys);
    if (keyProblems.length > 0) {
      console.error('\n❌ API Key 未正确配置，已中止（未产生任何费用）:');
      keyProblems.forEach(p => console.error(`   · ${p}`));
      console.error('\n   说明: 命令行按这个顺序找 Key：环境变量 → .env → 数据目录的 config/user.json。');
      console.error('         三者都没有才会报这一句。安装版由主进程从「设置」注入，无需 .env。\n');
      return 1;
    }
  }

  // === 启动预检：外部依赖缺失就直接退出 ===
  // 放在建目录 / 写 cost.json 之前：失败时磁盘上不留痕迹，
  // 更不会先烧掉 DeepSeek 与生图费用再失败
  let toolBanner = '';
  if (mode === 'auto' || mode === 'video') {
    const missing = [];
    const timedOutOnly = [];
    const tools = verifyMediaTools();
    const LABELS = { ffmpeg: 'ffmpeg', ffprobe: 'ffprobe', edgeTts: 'edge-tts', edgeTtsSpeech: 'edge-tts 语音合成' };
    // 只有 edge-tts 这两个探测容忍超时：它是 pip 生成的 Python 启动器，冷启动天生慢。
    // ffmpeg / ffprobe 是原生 exe，1 秒内就该答话，超时按真缺失处理（继续跑也是白烧钱）。
    const TIMEOUT_TOLERANT = new Set(['edgeTts', 'edgeTtsSpeech']);
    for (const [name, r] of Object.entries(tools)) {
      if (r.ok) continue;
      // 超时 ≠ 损坏：机器负载高时 edge-tts 冷启动会顶掉探测预算，
      // 这种情况不该把整轮砍掉（2026-12-09 INS04 就是这样被误杀的）。
      if (r.timedOut && TIMEOUT_TOLERANT.has(name)) timedOutOnly.push(`${LABELS[name] || name} (${r.path}) — ${r.error}`);
      else missing.push(`${LABELS[name] || name} (${r.path}) — ${r.error}`);
    }
    if (missing.length > 0) {
      console.error('\n❌ 缺少视频合成所需的系统工具，已中止（未产生任何 API 费用）:');
      missing.forEach(m => console.error(`   · ${m}`));
      console.error('\n   安装建议: winget install Gyan.FFmpeg   /   pip install -U edge-tts');
      if (!tools.edgeTtsSpeech.ok) {
        console.error('   提示: edge-tts 版本能打印但合成失败，通常是客户端过期（微软轮换了令牌）');
        console.error('         升级即可: pip install -U edge-tts\n');
      }
      return 1;
    }
    if (timedOutOnly.length > 0) {
      console.warn('\n⚠️ 工具探测超时（不代表工具损坏，本轮继续）:');
      timedOutOnly.forEach(m => console.warn(`   · ${m}`));
      console.warn('   若随后配音真的失败，再按「pip install -U edge-tts」处理\n');
    }
    const ver = (tools.ffmpeg.version.match(/version\s+(\S+)/) || [, '?'])[1];
    toolBanner = ` | 🧰 ffmpeg ${ver}`;
  }

  // 统一会话目录（只建一次）
  const sessionDir = getSessionDir();

  console.log(`\n🚀 XNOWPost — ${new Date().toLocaleString('zh-CN')}`);
  console.log(`📅 ${sessionDir} | 模式: ${mode}${topic ? ` | 主题: ${topic}` : ''}${toolBanner}\n`);

  // 配置自检日志（P2-11：config/default.json 现在真的生效，实际用了什么一眼可见）
  if (mode !== 'post') {
    const ds = getDeepSeekConfig();
    console.log(`⚙️ 模型 ${ds.model} | 温度 ${ds.temperature} | max_tokens ${ds.maxTokens} | 分镜 ${getSceneCount()}（config/default.json）`);
  }
  // 中文字体缺失 → 图片里的中文会变方块（P2-27：以前只在 image.js 里静默 warn）
  const font = getFontStatus();
  if (!font.ok) {
    console.warn(`⚠️ 中文字体不可用（${font.error}）→ 产出图片中的中文会显示为方块，请确认系统字体或改用英文文案`);
  }

  // 先保存空费用记录，保证 cost.json 一定存在
  try { await saveCostLog(sessionDir); } catch (_) {}

  // === 跑流水线 ===
  // auto 模式 = 视频 + 图文（调度器里这个模式就叫"视频+图文"，旧实现从不跑图文）
  // 两条流程各自捕获失败，任一条失败都要非零退出（P1-4）
  const failures = [];
  if (mode === 'text') {
    // 只出文案：DeepSeek 一轮 + 写 文案.txt/描述.txt，不配音、不生图、不合成、不发布。
    // 这是助手 run_engine(mode='text') 承诺的"约 ¥0.01"。以前没有这个分支，
    // mode=text 被当成 auto → 跑了整条视频流程（2026-10-19 22:29 实测，多花 ¥0.02、多等 3 分钟）。
    try {
      const shots = readUserImages();
      if (shots.length) {
        const desc = await describeScreenshots(shots, { apiKey: process.env.SILICONFLOW_API_KEY });
        setScreenshotContext(desc);
      } else {
        setScreenshotContext('');
      }
      const c = await generateVideoContent(topic);
      await fs.ensureDir(sessionDir);
      await writeContentFiles(sessionDir, c);
      console.log(`  ✅ 文案已生成（只出文案，不配音/不生图/不合成/不发布）: ${c.title_zh}`);
    } catch (err) {
      failures.push({ stage: '文案', err });
      console.error(`\n❌ 文案生成失败: ${err.message}`);
    }
  }
  if (mode !== 'post' && mode !== 'text') {
    try {
      await runVideoPipeline(sessionDir, 1, topic);
    } catch (err) {
      failures.push({ stage: '视频', err });
      console.error(`\n❌ 视频流程失败: ${err.message}`);
    }
  }
  if (mode !== 'video' && mode !== 'text') {
    try {
      // auto 模式图文文案另存，避免覆盖视频用的 文案.txt
      await runPostPipeline(sessionDir, 1, topic, mode === 'auto' ? '文案_图文.txt' : '文案.txt');
    } catch (err) {
      failures.push({ stage: '图文', err });
      console.error(`\n❌ 图文流程失败: ${err.message}`);
    }
  }

  // 费用落盘（P2-20：这里必须 await，旧实现未等待就 process.exit，费用记录直接丢）
  await saveCostLog(sessionDir);
  const cost = getSessionCost();
  console.log(`\n💰 DeepSeek ¥${cost.deepseek.toFixed(4)} + Kolors ¥${cost.kolors.toFixed(2)} (${cost.kolorsCount ?? 0}张) = ¥${cost.total.toFixed(2)}`);

  const videoOk = !failures.some(f => f.stage === '视频');
  let publishedOk = false;
  // 「点了 Post 但没能证明已公开」—— 既不算成功，也不许重发（2026-10-19 P0-2）
  let publishUnconfirmed = false;

  // === 自动发布（闹钟模式：生成后直接发布到指定账号） ===
  if (autoPublish && accountName && videoOk) {
    console.log(`\n📤 自动发布到账号: ${accountName}`);
    const configPath = path.join(resolveDataDir(), 'config', 'user.json');
    let config;
    try {
      config = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
    } catch (e) {
      // 2026-12-08 夜修（D6）：以前这里只抛一句 ENOENT，客户看到的是
      // "读取配置失败 (F:\...\xnowpost\config\user.json)"，既不知道数据目录是什么，
      // 也不知道自己界面里明明填好了账号为什么读不到。
      // 真实成因几乎总是：命令行没设 XNOWPOST_DATA_DIR，于是回退到代码目录。
      console.error(`\n  ❌ 读不到账号配置：${configPath}`);
      console.error(`     原因：${e.code === 'ENOENT' ? '这个路径下没有 user.json' : e.message}`);
      console.error(`     当前数据目录：${resolveDataDir()}`);
      console.error('     ────────────────────────────────────────────');
      console.error('     怎么办（任选其一）：');
      console.error('       ① 从软件界面启动（界面会自动把数据目录传下来）');
      console.error('       ② 命令行前先设置数据目录，例如：');
      console.error('          Windows PowerShell:  $env:XNOWPOST_DATA_DIR="<你的数据目录>"');
      console.error('          CMD:                 set XNOWPOST_DATA_DIR=<你的数据目录>');
      console.error('       ③ 确认这次「生成」和「发布」用的是**同一个**数据目录，');
      console.error('          否则会像刚才一样：片生成在 A 目录，发布器去 B 目录找，找不到。');
      console.error('     ────────────────────────────────────────────\n');
      failures.push({ stage: '发布', err: e });
      await markFailed(sessionDir, '发布配置', e);
      return 1;
    }

    /**
     * 2026-12-14（真机撞出来的）：账号名**两种写法都要认**。
     *
     * 账号库里 TikTok 的 name 是短名 `01`、`TK17` 混着存的（历史数据就这样），
     * 而任务设定页「全选」写进去的是环境全名 `TK01…TK49`。
     * 原来这里只做 `a.name === accountName` 全等比较 —— 结果：
     * 界面全选 45 个号，一轮跑下来 45 个全部 `❌ 配置中找不到账号: TK01`，
     * 每个号还先烧掉一次生成成本才报错。老板看到的是「点了没反应，日志全是失败」。
     * 现在：先按原样全等，再按「短名 ↔ 环境名」等价比较（01 ≡ TK01，INS01 ≡ INS01）。
     */
    const envOf = (name) => {
      const n = String(name || '').trim().toUpperCase();
      if (/^\d+$/.test(n)) return `TK${n.padStart(2, '0')}`;
      return n;
    };
    const account = config.accounts?.find(a => a.name === accountName)
      || config.accounts?.find(a => envOf(a.name) === envOf(accountName));
    if (!account) {
      console.error(`  ❌ 配置中找不到账号: ${accountName}`);
      return 1;
    }
    if (!account.bitEnvId) {
      console.error(`  ❌ 账号 ${accountName} 未配置比特环境 ID`);
      return 1;
    }

    // 查找生成的视频文件
    const files = await fs.readdir(sessionDir);
    const videoFile = files.find(f => f.endsWith('.mp4'));
    const txtFile = files.find(f => f === '文案.txt');

    if (!videoFile) {
      console.error('  ❌ 没有找到生成的视频文件');
      return 1;
    }

    try {
      /**
       * 按**这个账号的平台**选发布器（2026-11-13 用户口径「每个不同的平台是要分开的」）。
       *
       * 2026-11-29 审计（P0-2）：这里原来是 `if instagram / else 走 TikTok`，
       * 于是 platform=youtube 的号（配置里真实存在 YT01）被丢进 TikTok Studio 上传。
       * 真实证据：scheduler-2026-11-28.log 13:45 那轮 #36「📤 自动发布 → TikTok（YT01）」
       * +「📹 打开 TikTok Studio...」连试 3 次全失败 → 轮次记录 failed，
       * DeepSeek/生图/配音和时间每轮白烧，内容一次都没发到 YouTube；
       * 若该环境恰好还有 TikTok 会话，就是"把 YouTube 的内容发到 TikTok"（点了 Post 收不回）。
       *
       * 现在统一走 publish-one.js#publishOneItem —— 界面对 `publishOne()` 也是这一份分派：
       * 适配器优先（youtube）→ 老实现（tiktok/instagram）→ 都不匹配就明确失败，不再兜底成 tiktok。
       */
      const acctPlatform = String(account.platform || 'tiktok').toLowerCase();

      /**
       * 2026-12-21 复审 P0：「整号暂停」在这条路上根本不存在。
       *
       * 界面上那条规则是在 `output-scan.js#scanUnpublished` 里做的（按号收集
       * 「点过 Post 没确认」的会话，命中就跳过这个号的全部候选）。但**自动发布
       * 不挑候选** —— 调度器/CLI 拿到的是本轮刚生成的那个 `sessionDir`，直接
       * `publishOneItem`。于是同一个号当天已经有一条卡在审核，这一轮生成完照样
       * 再发一条，把「同号连出两条」的护栏绕得一干二净（TK54/TK56 就是这么来的）。
       *
       * 发之前单独问一句；被暂停就本轮不发、**不写 FAILED**（内容还没发出去，
       * 明天应该还能发，标了 FAILED 反而会让它进「失败重试」的歧义分支）。
       */
      try {
        const blockedToday = envBlockedToday({
          outputDir: path.join(resolveDataDir(), 'output'),
          env: account.bitEnvId,
          platform: acctPlatform,
        });
        if (blockedToday) {
          console.error(`\n  🚫 账号 ${accountName}（${account.bitEnvId}）今天已有一条「点过发布未确认」的作品，整号暂停：本轮不发布，等人工核对内容页\n`);
          return 4;
        }
      } catch (_) { /* 检查本身出错不拦发布：发布失败的真实代价更大 */ }

      const r = await publishOneItem({
        item: {
          path: sessionDir,
          title: '',
          txtFile: txtFile ? path.join(sessionDir, txtFile) : undefined,
        },
        envId: account.bitEnvId,
        apiKey: config.bitApiKey || '',
        budgetMs: AUTO_PUBLISH_BUDGET_MS,
        platform: acctPlatform,
        log: (_level, msg) => console.log(`  ${String(msg || '').trim()}`),
      });
      const url = r.url || '';
      // 「点了 Post 但没证明公开」既不算成功、也不许重发（语义不变，来源从标记文件改成返回值）
      if (r.unconfirmed) publishUnconfirmed = true;
      else if (!r.ok) throw new Error(r.message || `发布失败（${acctPlatform}）`);
      if (publishUnconfirmed) {
        // 视频确实点过 Post → published:true，让下一轮**不会**重发；但本轮如实报"未确认"
        await markPendingConfirm(sessionDir, new Error('已点击发布按钮，但预算内无法确认已公开'));
        console.error(`  ⚠️ 已点击发布但结果未确认 📁 ${sessionDir}\n`);
        return 3;
      }
      console.log(`  ✅ 自动发布完成 ${url ? `(${url})` : ''}`);
      publishedOk = true;
    } catch (pubErr) {
      // publishToTikTok 在 Post 点击后会写 .published 标记，
      // 并且 postedYet=true 时只警告不抛错。
      // 能走到这里的 catch，说明发布确实没开始（没点 Post 按钮）或者结果未确认。
      // 调度器已配置为 auto-publish 模式不重试，避免重跑 engine 浪费钱。
      console.error(`  ❌ 自动发布失败: ${pubErr.message}`);
      await markFailed(sessionDir, '自动发布', pubErr);
      return 1;
    }
  } else if (autoPublish && accountName && !videoOk) {
    console.error('\n❌ 视频流程失败，跳过自动发布（没有可发布的 mp4）');
  }

  if (failures.length > 0) {
    // published 字段：即使部分环节失败，视频可能已经真的发出去了，
    // 上层（调度器/GUI）据此判断要不要重跑，避免重复发布
    await markFailed(sessionDir, failures.map(f => f.stage).join('+'), failures[0].err, { published: publishedOk });
    console.error(`\n❌ 结束但不完整：失败环节 ${failures.map(f => f.stage).join('、')} 📁 ${sessionDir}\n`);
    return 1;
  }

  console.log(`✅ 完成！📁 ${sessionDir}\n`);
  return 0;
}

// ⚠️ 旧实现是裸 main()：Promise 未 await、没有 catch，
//    reject 后进程可能以 exit 0 结束（正是 P1-4 的"失败也成功"）。P2-25
main()
  .then(code => {
    process.exitCode = typeof code === 'number' ? code : 0;
    // 兜底：若还有残留句柄把进程拖住，2 秒后强制退出（给 stdout 留出 flush 时间，
    // 否则调度器那边会看到被截断的日志）
    setTimeout(() => process.exit(process.exitCode || 0), 2000).unref();
  })
  .catch(err => {
    console.error('\n❌ 未捕获异常: ' + (err?.stack || err));
    process.exitCode = 1;
    setTimeout(() => process.exit(1), 2000).unref();
  });

process.on('unhandledRejection', (reason) => {
  console.error('❌ unhandledRejection: ' + (reason?.stack || reason));
  process.exitCode = 1;
  // 2026-12-02 审查 P2-12：只设退出码不管用。
  // 上面那个 2 秒兜底只挂在 main().then() 里，异常若发生在 main 之外（引擎里未 await 的
  // Promise），事件循环还有 ffmpeg/axios/浏览器句柄 → 进程挂着不退出，调度器要等
  // 45 分钟超时才判「未确认」，这期间一直占着账号环境。3 秒足够 stdout flush，然后强制退。
  setTimeout(() => process.exit(1), 3000).unref();
});

process.on('uncaughtException', (err) => {
  console.error('❌ uncaughtException: ' + (err?.stack || err));
  process.exitCode = 1;
  setTimeout(() => process.exit(1), 3000).unref();
});
