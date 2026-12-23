/**
 * 头像生成 —— 把人设里那段英文 look 描述喂给图像模型，出「能当账号头像用的普通人自拍」。
 *
 * 两个关键决定（都是实测逼出来的，别按直觉改）：
 *   1. 模型用 MOSS-Image，不是 Kolors。Kolors 已服务端无响应（100 秒超时），
 *      Tongyi-MAI/Z-Image-Turbo 能出图但右下角带「AI 生成」角标，Qwen-Image 脸太干净像韩剧。
 *      2026-12-13 实测四模型，只有 MOSS-Image 同时做到无水印 + 皮肤有纹理 + 场景有杂物。
 *   2. 串行出图，不并发。同一把 Key 并发 4 路会排队，实测全超时；串行单张 14 秒很稳。
 *
 * 人味靠「负面词」而不是正面词堆砌：AI 味主要来自皮肤太净、光太匀、构图太正。
 * 所以每张都拼一段固定的反摆拍约束，负向约束只能写进正向 prompt 尾部
 * （部分模型不吃 negative_prompt 字段，写字段里等于没写）。
 */

import fs from 'fs';
import path from 'path';
import axios from 'axios';
import { dataPath } from './paths.js';

/** 不摆拍的公共后缀：手机前置、窗光、轻微失焦、衣服普通、背景有点乱 */
const CANDID_SOUND = [
  'candid smartphone selfie', 'taken on a phone front camera',
  'natural daylight from a window', 'visible skin texture and pores',
  'no makeup or very little makeup', 'casual everyday clothing',
  'ordinary home background slightly out of focus',
  'unposed, caught mid-moment', 'slightly off-center framing',
  'amateur photography, minor sensor noise',
].join(', ');

/** 反向约束（写进正向 prompt 尾部，因为有的模型不吃 negative_prompt 字段） */
const NO_AI_LOOK = [
  'no studio retouching', 'no airbrushed skin', 'no beauty filter',
  'no glamour makeup', 'no professional photoshoot', 'no text or watermark',
  'not a 3d render', 'not an illustration',
].join(', ');

/**
 * 找 SiliconFlow Key。
 * 项目根的 .env 里那串是 16 位占位符，真 Key 在用户数据目录的 config/user.json。
 * 占位符一律当没配 —— 否则会拿着假 Key 去请求，报一个看不懂的 401。
 */
export function resolveSiliconflowKey() {
  const fromEnv = String(process.env.SILICONFLOW_API_KEY || '').trim();
  if (fromEnv && fromEnv.length >= 30) return { ok: true, key: fromEnv, source: 'env' };
  // 纯 node 下（测试脚本）没有 Electron 注入的 XNOWPOST_DATA_DIR，
  // dataPath 会退化成当前目录，所以补两条 APPDATA 兜底路径一起找。
  const cands = [];
  try {
    cands.push(dataPath('config', 'user.json'));
  } catch (_) { /* dataPath 不可用就只走下面 */ }
  const appData = String(process.env.APPDATA || '').trim();
  if (appData) {
    cands.push(path.join(appData, 'xnowpost', 'config', 'user.json'));
    cands.push(path.join(appData, 'XNOWPost', 'config', 'user.json'));
  }
  for (const f of cands) {
    try {
      if (!f || !fs.existsSync(f)) continue;
      // 用原生 JSON.parse，不依赖 fs-extra 的 readJsonSync —— 这个模块要能在纯 node 下跑（测试脚本）
      const raw = JSON.parse(fs.readFileSync(f, 'utf8'));
      const v = String(raw?.siliconflowApiKey || '').trim();
      if (v && v.length >= 30) return { ok: true, key: v, source: 'config' };
      if (v) return { ok: false, reason: '设置里的 SiliconFlow Key 是占位符，去「设置」重新填' };
    } catch (_) { /* 换下一个 */ }
  }
  return { ok: false, reason: '没配 SiliconFlow Key（设置 → Key 管理）' };
}

/**
 * 按字节头判断真实图片格式。
 * 实测 SiliconFlow 返回 webp/png 字节但调用方按 .jpg 存，之后任何看图的地方都会报
 * 「扩展名声明 image/jpeg 但内容不是」——所以扩展名必须按内容定，不能按请求参数猜。
 */
function extOf(buf) {
  if (buf.length > 12 && buf[0] === 0x89 && buf[1] === 0x50) return '.png';
  if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) return '.jpg';
  if (buf.length > 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return '.webp';
  return '.png';
}

/**
 * 一条人设 → 一句出图 prompt。
 * look 由 profile-gen 产出，已经是「White British woman, late 30s, shoulder-length wavy auburn hair…」
 * 这种完整英文描述；没有 look 时按名字/年龄/性别拼一个兜底，不让整批卡住。
 */
export function buildAvatarPrompt(persona = {}) {
  const look = String(persona.look || '').trim();
  const gender = persona.gender === 'male' ? 'man' : 'woman';
  const age = Number(persona.age) || 30;
  const subject = look || `a ${age} year old ${gender}, ordinary everyday appearance`;
  return `${subject}, ${CANDID_SOUND}, ${NO_AI_LOOK}`;
}

/** 文件名只留字母数字，中文名转拼音不现实，直接用序号兜底保证唯一 */
function safeId(persona, i) {
  const raw = String(persona.username || persona.name || '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return raw || `p${i + 1}`;
}

/**
 * 批量出头像。
 *
 * @param {Array} personas  人设数组，每项至少含 look（或 name/age/gender）
 * @param {object} opts
 *   - apiKey      不传就自己找
 *   - model       默认 MOSS-Image
 *   - outDir      默认 用户数据目录 data/avatars/gen-<时间戳>
 *   - force       true = 已有 avatar 的也重出（默认跳过，保护用户自己传的头像）
 *   - gapMs       两张之间歇多久，默认 600ms
 *   - signal      取消用：标准 AbortSignal，或 { aborted: true } 这种简单标记，两种都认。
 *                 取消不抛异常 —— 已经出好的图要能拿回去，只把 cancelled 标成 true。
 *   - onProgress  (info) => void，info = {index,total,name,status,ms,file,error,reason}
 *                 status: 'start'（每张开始前）| 'ok' | 'fail' | 'skip' | 'cancel'
 * @returns {Promise<{ok, dir, files:[{index,name,file}], failed:[{index,name,error}], skipped:[{index,name,reason}], cancelled:boolean}>}
 */
/** 免费 AI 生图地址（Pollinations，flux 模型，不需要 Key） */
const FREE_AI_ENDPOINT = 'https://image.pollinations.ai/prompt/';

/** 取消/中止错误：带可识别的 name，让调用方能一眼认出、不再当成普通失败 */
function abortError(msg = '已取消') {
  const e = new Error(msg);
  e.name = 'AbortError';
  return e;
}

/** 判断一次捕获是不是「用户取消」：AbortSignal 抛的 / axios CanceledError / 文案含取消 */
function isAbortErr(e) {
  if (!e) return false;
  if (e.name === 'AbortError' || e.name === 'CanceledError') return true;
  if (e.code === 'ERR_CANCELED') return true;
  return /已取消|canceled|cancelled/i.test(String(e.message || e));
}

/** 串行下载一张免费 AI 图；返回原始 jpeg（右下角带 pollinations.ai 水印，存盘前必须裁掉） */
async function fetchFreeAiImage(prompt, opts = {}) {
  const tries = Number.isFinite(opts.tries) ? opts.tries : 4;
  // 取消后不能再重试 4 轮（一轮最长 120 秒），否则点取消要干等好几分钟
  const signal = opts.signal || null;
  const axiosSignal = signal && typeof signal.addEventListener === 'function' ? signal : undefined;
  let lastErr = null;
  for (let k = 0; k < tries; k++) {
    if (signal && signal.aborted) throw abortError();
    const seed = Math.floor(Math.random() * 1e9);
    const url = `${FREE_AI_ENDPOINT}${encodeURIComponent(prompt)}?width=1024&height=1024&seed=${seed}&model=flux&nologo=true&referrer=xnowpost`;
    try {
      const r = await axios.get(url, { responseType: 'arraybuffer', timeout: 120000, signal: axiosSignal });
      const buf = Buffer.from(r.data);
      // 200 不一定是图：排队 / 风控时 Pollinations 会回一段 HTML/JSON 文本（复审 2026-12-18 P1-7）
      const isImg = buf.length > 8 && (
        (buf[0] === 0x89 && buf[1] === 0x50) || // PNG
        (buf[0] === 0xff && buf[1] === 0xd8) || // JPEG
        (buf[0] === 0x52 && buf[1] === 0x49)    // RIFF / WebP
      );
      if (isImg) return buf;
      throw new Error(`免费 AI 返回的不是图片：${buf.slice(0, 60).toString('utf8').replace(/\s+/g, ' ')}`);
    } catch (e) {
      if (signal && signal.aborted) throw abortError();
      const raw = e.response?.data;
      let body = '';
      try {
        body = Buffer.isBuffer(raw) ? raw.toString('utf8') : typeof raw === 'string' ? raw : JSON.stringify(raw || '');
      } catch (_) { /* 拿不到 body 就只用 axios 的 message */ }
      // Pollinations 免费额度：每个网络 45 秒只能出 1 张，超了会回
      // {"code":"FREE_LIMIT","message":"Free limit reached: 1 image every 45 seconds per network. Retry after 37s…"}
      const m = /Retry after (\d+)\s*s/i.exec(body || '');
      const waitMs = m ? (Number(m[1]) + 2) * 1000 : 15000;
      lastErr = new Error((body && body.slice(0, 160)) || e.message || String(e));
      if (k < tries - 1) await sleepOrAbort(waitMs, signal);
    }
  }
  throw lastErr || new Error('免费 AI 失败');
}

/**
 * 裁掉右下角水印：Pollinations 匿名请求每张图右下角都盖一行 pollinations.ai（nologo 参数已不生效）。
 * 做法：底部裁掉 13% 高度，再横向居中取同样宽度，保持正方形（768 输出）；
 * 用 Electron 主进程内置的 nativeImage，纯 node 环境拿不到就原样返回。
 */
async function cropOffWatermark(buf, keepRatio = 0.87) {
  try {
    const { nativeImage } = await import('electron');
    const img = nativeImage.createFromBuffer(buf);
    const { width: w, height: h } = img.getSize();
    if (!w || !h) return buf;
    const side = Math.round(h * keepRatio);
    const x = Math.max(0, Math.round((w - side) / 2));
    const out = img
      .crop({ x, y: 0, width: side, height: side })
      .resize({ width: 768, height: 768, quality: 'best' })
      .toJPEG(92);
    return out && out.length ? out : buf;
  } catch (_) {
    return buf;
  }
}

/**
 * 可打断的等待。
 * 标准 AbortSignal 走 abort 事件，立刻醒；只有 {aborted} 的简单标记没有事件，100ms 轮询一次。
 * 取消一律不抛异常 —— 吐出来的只是「不用再等了」，由调用方自己看 .aborted 决定停不停。
 */
function sleepOrAbort(ms, signal) {
  return new Promise((resolve) => {
    if (!(ms > 0)) return resolve();
    // 已经取消的就别等：abort 事件是一次性的，进来之前就触发过的话监听器等不到它
    if (signal && signal.aborted) return resolve();
    let settled = false;
    let timer = null;
    let poll = null;
    const finish = () => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (poll) clearInterval(poll);
      try {
        if (signal && typeof signal.removeEventListener === 'function') signal.removeEventListener('abort', finish);
      } catch (_) { /* 简单标记没有这个 API */ }
      resolve();
    };
    timer = setTimeout(finish, ms);
    if (signal && typeof signal.addEventListener === 'function') signal.addEventListener('abort', finish, { once: true });
    else poll = setInterval(() => { if (signal && signal.aborted) finish(); }, 100);
  });
}

export async function generateAvatars(personas = [], opts = {}) {
  const list = Array.isArray(personas) ? personas : [];
  const log = typeof opts.onProgress === 'function' ? opts.onProgress : () => {};
  if (!list.length) return { ok: false, reason: '没有要生成头像的人', files: [], failed: [], skipped: [] };

  // 取消口子只有一个：读 signal.aborted。标准 AbortSignal 和 {aborted} 简单标记都长这样。
  // 只有真 AbortSignal 能交给 axios —— 传 {aborted} 那种会让 axios 内部的
  // addEventListener 崩掉（它默认 config.signal 是断点对象），所以这里分两路。
  const signal = opts.signal || null;
  const isCancelled = () => {
    if (!signal) return false;
    try { return !!signal.aborted; } catch (_) { return false; }
  };
  const axiosSignal = signal && typeof signal.addEventListener === 'function' ? signal : undefined;

  // 显式传进来的 key 也要过占位符这道关：项目根的 .env 里那串就是 16 位占位符，
  // 直接拿去请求会得到一个看不懂的 401（复审 P1-3）。
  const argKey = opts.apiKey ? String(opts.apiKey).trim() : '';
  const keyInfo = argKey
    ? (argKey.length >= 30
      ? { ok: true, key: argKey, source: 'arg' }
      : { ok: false, reason: '传进来的 SiliconFlow Key 只有几位，是占位符，去「设置」填真的' })
    : resolveSiliconflowKey();
  // 免费 AI 兜底（Pollinations，不需要 Key）：2026-12-18 老板真机反馈「本地画的头像太 low，
  // 要 AI 做的」，而 SiliconFlow 余额不足 → 有这条路头像才不会断档（本地 canvas 只当最后的兜底）。
  const allowFree = opts.freeFallback !== false;
  if (!keyInfo.ok && !allowFree) return { ok: false, reason: keyInfo.reason, files: [], failed: [], skipped: [] };

  const model = String(opts.model || 'OpenMOSS-Team/MOSS-Image');
  // 生图端点可配：默认走硅基流动，用户换供应商（OpenAI 兼容 / 自建）时由主进程传进来。
  // 空串或未传 = 保持原行为，不改老用户的出图路径。
  const imageBase = String(opts.baseUrl || 'https://api.siliconflow.cn/v1/images').replace(/\/+$/, '');
  const size = String(opts.size || '1024x1024');
  const gapMs = Number.isFinite(opts.gapMs) ? Number(opts.gapMs) : 600;
  const force = !!opts.force;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const outDir = String(opts.outDir || dataPath('data', 'avatars', `gen-${stamp}`));
  fs.mkdirSync(outDir, { recursive: true });

  const files = [];
  const failed = [];
  const skipped = [];
  let cancelled = false;
  // SiliconFlow 连续失败计数：余额不足 / 网络不通时，每张都要先白等一次超时（最长 60 秒），
  // 20 张就是 20 次白等（复审 2026-12-18 P1-6 建议④）。连败 2 张后本轮直接走免费 AI。
  let sfFails = 0;

  for (let i = 0; i < list.length; i += 1) {
    const p = list[i] || {};
    const label = String(p.name || p.username || `第${i + 1}个`);

    // 取消在每张开始前查一次：被取消就一张新的都不发，已出的文件照样带回去
    if (isCancelled()) {
      cancelled = true;
      log({ index: i, total: list.length, name: label, status: 'cancel' });
      break;
    }

    // 用户自己已经有头像的不动 —— 这是他明确要的「有现成头像就别生成」
    if (!force && String(p.avatar || '').trim()) {
      skipped.push({ index: i, name: label, reason: '已有头像' });
      log({ index: i, total: list.length, name: label, status: 'skip', reason: '已有头像' });
      continue;
    }

    const t0 = Date.now();
    const prompt = buildAvatarPrompt(p);
    log({ index: i, total: list.length, name: label, status: 'start' });
    let buf = null;
    let provider = '';
    const errs = [];
    // 1) SiliconFlow（MOSS-Image，质量最好；要有余额）
    // 只在「还有免费 AI 兜底」时才肯放弃 SF：allowFree=false 意味着 SF 是唯一路径，
    // 那时跳过它就等于把后面的号全判失败
    if (keyInfo.ok && (sfFails < 2 || !allowFree)) {
      try {
        const resp = await axios.post(
          `${imageBase}/generations`,
          {
            model,
            prompt,
            image_size: size,
            batch_size: 1,
            // 每张随机种子，否则同一段 look 反复出同一张脸
            seed: Math.floor(Math.random() * 1e9),
          },
          {
            headers: { Authorization: `Bearer ${keyInfo.key}`, 'Content-Type': 'application/json' },
            // MOSS 实测 14 秒，留 3 倍余量；不是 180 秒——真卡住要早点报错，别让用户干等
            timeout: 60000,
            signal: axiosSignal,
          }
        );
        const url = resp.data?.images?.[0]?.url || resp.data?.data?.[0]?.url;
        if (!url) throw new Error('接口没返回图片地址');
        // 生图接口回 200 = Key 和余额都没问题。CDN 拉图失败不能算「SiliconFlow 不可用」，
        // 否则两次拉图 502 就把后面的号全判给免费 AI（复审 review-131 P2-3）
        try {
          const img = await axios.get(url, { responseType: 'arraybuffer', timeout: 60000, signal: axiosSignal });
          buf = Buffer.from(img.data);
          provider = 'siliconflow';
        } catch (e2) {
          if (isAbortErr(e2)) throw e2;
          errs.push(`SiliconFlow 出图成功但下载失败：${e2.message || e2}`);
        }
        sfFails = 0; // 生图请求成功即视为 SF 可用，计数清零
      } catch (e) {
        if (isAbortErr(e)) {
          cancelled = true;
          log({ index: i, total: list.length, name: label, status: 'cancel' });
          break;
        }
        const msg = e.response?.data?.message || e.message || String(e);
        sfFails += 1;
        errs.push(`SiliconFlow：${msg}`);
        const giveUpSf = sfFails >= 2 && allowFree;
        log({
          index: i,
          total: list.length,
          name: label,
          // 'sf-fail' 不是本张的终态：免费 AI 还可能救回来，界面不该把它算进失败张数
          status: 'sf-fail',
          error: `SiliconFlow 失败（${msg}）${allowFree ? (giveUpSf ? '，本轮后面不再试 SiliconFlow，全部走免费 AI' : '，改用免费 AI') : ''}`,
        });
      }
    }
    // 2) 免费 AI（Pollinations flux）：不要 Key；右下角有 pollinations.ai 水印，存盘前裁掉
    if (!buf && allowFree) {
      try {
        const raw = await fetchFreeAiImage(prompt, { signal });
        buf = await cropOffWatermark(raw);
        provider = 'pollinations';
      } catch (e) {
        if (isAbortErr(e)) {
          cancelled = true;
          log({ index: i, total: list.length, name: label, status: 'cancel' });
          break;
        }
        const msg = e.response?.data?.message || e.message || String(e);
        errs.push(`免费 AI：${msg}`);
      }
    }
    if (buf) {
      // 扩展名一律按字节头定：pollinations 也会回 webp/png，硬写 .jpg 就是「扩展名与内容不符」——
      // 之后任何按 content-type 读图的地方都会报错（electron/main.js:7732-7747 记的就是这个坑）。
      const ext = extOf(buf);
      const file = path.join(outDir, `${String(i + 1).padStart(2, '0')}-${safeId(p, i)}${ext}`);
      fs.writeFileSync(file, buf);
      const ms = Date.now() - t0;
      files.push({ index: i, name: label, file, ms, provider });
      log({ index: i, total: list.length, name: label, status: 'ok', file, ms });
    } else {
      const msg = errs.join('；') || '一张都没出来';
      failed.push({ index: i, name: label, error: msg });
      log({ index: i, total: list.length, name: label, status: 'fail', error: msg });
    }

    if (i < list.length - 1 && gapMs > 0) {
      // 免费 AI 每网络 45 秒 1 张：连着要第二张必然撞限流，出图之间至少歇 47 秒
      const rest = provider === 'pollinations' ? Math.max(gapMs, 47000) : gapMs;
      // 歇的这一段也要能被打断，否则点取消要空等 47 秒才停
      await sleepOrAbort(rest, signal);
    }
  }

  return {
    ok: files.length > 0,
    dir: outDir,
    model,
    files,
    failed,
    skipped,
    cancelled,
    reason: files.length ? '' : (cancelled ? '已取消' : (failed[0]?.error || '一张都没出来')),
  };
}
