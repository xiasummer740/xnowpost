/**
 * 账号资料生成器的可改配置（2026-12-17）
 *
 * 老板口径：「全盘审查其它所有页面，内容不要写死预填，用户后续是可以自己修改的」。
 *
 * 以前这三样是写死在 src/profile-gen.js 里的常量，用户在界面上一个字都改不了：
 *   ① PERSONAS 12 种人设原型（账号「一键改资料」就是拿这个池子挑人的）
 *   ② BANNED 禁用词（AI 生成的签名里出现这些词就被丢掉）
 *   ③ 生成 prompt 的整段措辞（AI 报错时走内置词库兜底，一个字都改不了）
 *
 * 现在默认值搬到这里，用户在「账号」页「生成资料」那块能改，存 config/profile-config.json。
 * 没改的字段继续吃出厂默认 —— 改一个字只存那一个字，出厂更新还能生效。
 */
import fs from 'fs-extra';
import { dataPath } from './paths.js';

export const PROFILE_CONFIG_REL = 'config/profile-config.json';

// ─────────────────────────────── 人设原型池（出厂）───────────────────────────────
// 每个原型 = 一个「谁在说话」。视角不同，签名就天然不同，不需要 AI 刻意区分。
export const DEFAULT_PERSONAS = [
  {
    key: 'owner',
    label: '老板本人',
    age: [28, 48],
    angle: '自己就是这家生意的主人，说话用「我」，可以提开店多久、进货、发货',
    nameStyle: '全名或「名 + 姓首字母」',
  },
  {
    key: 'staff',
    label: '店员 / 助理',
    age: [22, 38],
    angle: '在别人开的店里做事，视角偏内部：今天忙什么、客人问了什么',
    nameStyle: '普通年轻名字',
  },
  {
    key: 'customer',
    label: '老客户 / 回头客',
    age: [25, 50],
    angle: '自己是买家，分享用过之后的感受，不替卖家说话',
    nameStyle: '普通名字，可带年份数字',
  },
  {
    key: 'observer',
    label: '行业观察者',
    age: [30, 55],
    angle: '聊这个行业的门道和坑，不带货，偶尔才提自己在做什么',
    nameStyle: '偏成熟的名字',
  },
  {
    key: 'newbie',
    label: '刚入行的新手',
    age: [20, 30],
    angle: '刚起步，边学边发，会问问题、会承认自己不懂',
    nameStyle: '年轻化名字',
  },
  {
    key: 'mom',
    label: '带娃同时做事的妈妈',
    age: [28, 42],
    angle: '生活重心是孩子，生意是穿插着做的，语气温和但不软',
    nameStyle: '女性名字',
  },
  {
    key: 'student',
    label: '学生 / 副业青年',
    age: [18, 26],
    angle: '课余时间做，价格敏感，会聊省钱、聊第一单',
    nameStyle: '简短年轻名字',
  },
  {
    key: 'freelancer',
    label: '自由职业者',
    age: [26, 42],
    angle: '靠接单吃饭，讲交付、讲改稿、讲客户要求',
    nameStyle: '职业感名字',
  },
  {
    key: 'craftsman',
    label: '手艺人 / 技术派',
    age: [30, 55],
    angle: '只讲细节和工艺，话少、具体，不煽情',
    nameStyle: '本名为主',
  },
  {
    key: 'traveler',
    label: '在外华人 / 到处跑的人',
    age: [24, 45],
    angle: '人在国外或常出差，跨地域视角，会提时差、物流、汇率',
    nameStyle: '中英皆可',
  },
  {
    key: 'humor',
    label: '有态度的吐槽型',
    age: [22, 38],
    angle: '说话带刺带梗，敢说同行不好，业务是顺带提的',
    nameStyle: '随意，可带符号',
  },
  {
    key: 'lifestyle',
    label: '生活记录型',
    age: [22, 45],
    angle: '发日常为主，业务只是背景板，几乎不推销',
    nameStyle: '温和普通名字',
  },
];

// ─────────────────────────────── 禁用词（出厂）───────────────────────────────
// 这些词一出现，十个号看起来就是同一个人 —— 平台侧最常见的就是这种矩阵痕迹
export const DEFAULT_BANNED = [
  '专业团队', '优质服务', '值得信赖', '一站式', '多年经验', '诚信经营',
  '欢迎咨询', '点击链接', '私信下单', '官方', '旗舰', 'best', 'official',
  'trusted', 'premium service', 'dm me', 'click the link',
];

/** 生成 prompt 的出厂措辞。占位符用单花括号包住，renderProfilePrompt 会替换 */
export const DEFAULT_PROFILE_PROMPT = `你是社媒账号人设规划师。给一家做「{business}」的生意，规划 {count} 个不同的账号人设。

业务信息：
- 做什么：{business}
- 具体卖点 / 提供的产品服务：{offer}
- 目标客户：{audience}
- {regionLine}
- 联系方式：{contact}
- 网址：{site}

这 {count} 个号都在围绕这门业务发内容，但必须是 {count} 个**不同的人**，不是同一个人的 {count} 种说法。

优先从这些身份里挑（同一身份最多用 2 次）：
{suggested}

硬规则（违反任何一条即视为失败）：
1. 名字像真人。英语区用常见人名（Sarah M / Daniel Reyes 这种），中文区用中文名。禁止 Shop / Store / Global / Best / Official / Trade / Service 这类店名感词。
2. 签名正文 {bioMin}–{bioMax} 个字符，最多 1 个 emoji。联系方式和网址由程序自动追加在最后两行，**不要写进正文**（正文就按 {bioMin}–{bioMax} 写，别再留位置）。
3. **每条签名的第一句必须让陌生人一眼看出这个号是做什么的**：直接点出「做什么」里的业务、岗位、在卖什么（例：「帮中国工厂做出海网站推广」「做德国留学代办」），不许整条只写「靠回头客」「慢慢做」这类看不出行当的空话。第一句先把身份说清楚，后面的句子再说做法、态度、细节。
4. {count} 条签名的**句式结构必须各不相同**：有的先说身份再说态度，有的先说客户常问再说身份，有的说发货/交付，有的只写一句态度——但每条都必须含上面那条身份。
5. 禁止这些词：{banned}。
6. 不要再写微信号、WhatsApp、网址或「联系我」之类的联系方式（程序统一加在最后两行）。
7. 不要出现具体价格、折扣、日期、承诺结果（"保证""一定能"）。
8. 年龄跨度要拉开：至少要有 3 个 35 岁以上的，至少 2 个 30 岁以下的。
9. 性别大致均衡（{genderMin}–{genderMax} 人）。

每套还要给一段头像描述 look（英文，直接喂给图像模型），必须**人与人之间完全不同**：
- 种族/肤色、年龄、发型发色、脸部特征（有无胡子、雀斑、痣）、服装、场景（厨房 / 车里 / 阳台 / 街边 / 办公桌）、光线（阴天窗光 / 傍晚 / 室内顶灯）
- 风格必须是「手机随手拍」，不是摄影棚。禁止出现：studio lighting、professional photoshoot、airbrushed、model、glamour
- 同一个人设的 look 要和签名里的身份对得上（带娃的妈妈就别给成二十岁男生）

只输出 JSON，不要任何解释：
{"industry":"行业类别（10 字内）","personas":[{"name":"","username":"","bio":"","personaType":"原型 key","age":30,"gender":"female|male","look":"英文头像描述","city":"所在城市"}]}`;

/** 出厂默认的一份配置（页面「恢复默认」用） */
export const DEFAULT_PROFILE_CONFIG = {
  personas: DEFAULT_PERSONAS,
  bannedWords: DEFAULT_BANNED,
  promptTemplate: DEFAULT_PROFILE_PROMPT,
};

const str = (v) => (typeof v === 'string' ? v : '');

/** 一条原型洗干净：没有 key / label 的直接丢掉（会被下游当原型找不到） */
function cleanPersona(p) {
  if (!p || typeof p !== 'object') return null;
  const key = str(p.key).trim();
  const label = str(p.label).trim();
  if (!key || !label) return null;
  const age = Array.isArray(p.age) ? p.age.map((n) => Number(n)).filter(Number.isFinite) : [];
  const lo = age.length ? Math.max(16, Math.min(80, Math.trunc(age[0]))) : 25;
  const hi = age.length > 1 ? Math.max(16, Math.min(80, Math.trunc(age[1]))) : lo;
  return {
    key,
    label,
    age: lo > hi ? [hi, lo] : [lo, hi],
    angle: str(p.angle).trim(),
    nameStyle: str(p.nameStyle).trim(),
  };
}

/**
 * 补成一份能直接用的配置。
 * 坏字段各自回落出厂，一个字段写坏不连累别的（跟 warmup-defaults 同一个套路）。
 */
export function normalizeProfileConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};

  const personasIn = Array.isArray(src.personas) ? src.personas.map(cleanPersona).filter(Boolean) : [];
  // 允许用户整个删空：空数组 = 用回出厂池（不能真给一个空池，那样生成一条都挑不出人）
  const personas = personasIn.length ? personasIn : DEFAULT_PERSONAS;

  const bannedIn = Array.isArray(src.bannedWords)
    ? src.bannedWords
    : typeof src.bannedWords === 'string'
      ? src.bannedWords.split(/[\n,，、]+/)
      : null;
  const bannedWords = (bannedIn || []).map((w) => str(w).trim()).filter(Boolean);
  // 禁用词列表允许被清空（用户就是不想禁任何词）—— 靠 null 与 [] 区分：
  // 没传 = 用出厂；传了空数组/空串 = 真的不要禁用词
  const bannedFinal = bannedIn === null ? DEFAULT_BANNED : [...new Set(bannedWords)];

  const promptTemplate = str(src.promptTemplate).trim() ? src.promptTemplate : DEFAULT_PROFILE_PROMPT;

  return { personas, bannedWords: bannedFinal, promptTemplate };
}

export function readProfileConfig(file) {
  const target = file || dataPath(PROFILE_CONFIG_REL);
  let raw = {};
  try {
    if (fs.existsSync(target)) raw = fs.readJsonSync(target);
  } catch {
    raw = {}; // 坏了用出厂，生成照常能点
  }
  return normalizeProfileConfig(raw);
}

let _cache = null;
let _cacheStamp = '';

/**
 * 带 mtime 缓存的读：文件没变就不重复解析。
 * 为什么要验 mtime（复审 P1）：生成一批号会调十几次 cfg()，不缓存太费；
 * 但只缓存不验时间，用户手改 profile-config.json（或另一个进程写了）就拿不到新值。
 */
export function readProfileConfigCached(file) {
  const target = file || dataPath(PROFILE_CONFIG_REL);
  let stamp = 'none';
  try {
    const st = fs.statSync(target);
    stamp = `${st.mtimeMs}:${st.size}`;
  } catch {
    stamp = 'none';
  }
  const key = `${target}|${stamp}`;
  if (_cache && _cacheStamp === key) return _cache;
  _cache = readProfileConfig(target);
  _cacheStamp = key;
  return _cache;
}

export function writeProfileConfig(raw, file) {
  const target = file || dataPath(PROFILE_CONFIG_REL);
  const clean = normalizeProfileConfig(raw);
  // 跟出厂一模一样的字段不落盘：用户改一个字只存那一个字，出厂更新还能生效
  const out = {};
  if (JSON.stringify(clean.personas) !== JSON.stringify(DEFAULT_PERSONAS)) out.personas = clean.personas;
  if (JSON.stringify(clean.bannedWords) !== JSON.stringify(DEFAULT_BANNED)) out.bannedWords = clean.bannedWords;
  if (clean.promptTemplate !== DEFAULT_PROFILE_PROMPT) out.promptTemplate = clean.promptTemplate;
  fs.ensureDirSync(target.replace(/[\\/][^\\/]+$/, ''));
  const tmp = `${target}.${process.pid}.tmp`; // 带 pid：两个进程同时写不会抢同一个临时文件
  fs.writeJsonSync(tmp, out, { spaces: 2 });
  fs.moveSync(tmp, target, { overwrite: true });
  return clean;
}

/** 占位符替换：只换认得的名字，不认识的留着（用户能看见自己写戳了） */
export function fillProfilePrompt(template, vars) {
  return String(template).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
}
