/**
 * 养号评论词库 —— 内置默认 + 用户在界面自己改。
 *
 * 为什么有这个文件（2026-12-16 老板口径）：
 *   「评论发什么内容比较好呢，你帮我想」
 *   「我账号很多而且要长期养号，不要重复」
 *   「这些评论内容不要写死预填，增加一个页面让用户真实填入，用户后续是可以自己修改的」
 *
 * 两条硬规矩（以后改词库别破）：
 *   1. **绝不出现生意词**：涨粉 / 播放 / 粉丝 / 单量 / 价格 / 多少钱 / 私信 / VX / 微信 /
 *      TG / 主页 / 简介 / 链接 / 接单 / 代运营。评论里出现这类词 = 自己交代是营销号；
 *      TikTok 会把相同文本在多个号下的出现做比对，一比就关联到同一批号。
 *   2. **只评论视频内容本身**（画面、说法、细节、数字），不评价对方账号，不引导私聊。
 *
 * 与关键词库（warmup-keywords.js）的一个关键区别：
 *   关键词用逗号分隔没问题；评论天然带逗号（「讲得好，但落地真难」），
 *   所以 parseComments 只按**换行**切，不认逗号 —— 否则一句话会被劈成两条半句。
 *
 * 为什么词要这么多：一个号一条评论要留好几天，池子太小时 LRU 很快转回开头，
 * 同一个号反复说同一句话 = 最明显的机器特征。260 条配 LRU（见 pickComment）
 * 撑得住 20 个号跑一个月不撞车。
 */

/** 中文通用：刷什么赛道都用得上，不绑品类 */
const ZH_COMMON = [
  // 共鸣 / 认同
  '这个思路我居然没想到',
  '第 3 点太真实了',
  '我最近也在折腾这个',
  '讲得比那些卖课的说得清楚',
  '做这行最难的就是坚持',
  '终于有人讲明白了',
  '我踩过一模一样的坑',
  '学到了，谢谢分享',
  '感觉这个方向确实可以做',
  '说到心坎上了',
  '原来一直是我理解错了',
  '我也是被这个问题卡住的',
  '这个坑我也掉进去过',
  '看完感觉自己白干半年',
  '这才叫经验，不是背课文',
  '我一开始也不信，试了才知道',
  '说得太对了，没人愿意讲这个',
  '这句我截图了',
  '我卡在这一步快两个月了',
  '早两年看到能少走好多弯路',
  '同行看了不说话',
  '这就是我每天的状态',
  '我以为只有我这样',
  '一模一样，连顺序都一样',
  '看到这条我愣了三秒',
  '感觉被说中了',
  '我就是那个反面教材',
  '说得轻巧，做起来要命',
  '这次终于不是废话视频了',
  '我承认我做不到这么细',
  // 追问细节
  '请问这个周期大概多久',
  '这个数据是哪个平台看的',
  '细节能再展开讲讲吗',
  '请问用什么工具统计的',
  '你这账号多久做起来的',
  '第一步具体怎么开始的',
  '有具体步骤吗，光看不太懂',
  '能出一期细讲吗',
  '请问一开始投了多少',
  '这个时间点是怎么定的',
  '你用的是免费工具还是付费的',
  '求个关键词，我自己去搜',
  '想问问新手最容易忽略哪一步',
  '有踩坑清单吗',
  '这个适合兼职做吗',
  '你一天花多少时间在这上面',
  '中途放弃过吗',
  // 经验交流（有立场，不空洞）
  '我这边效果比你说的差不少，可能是类目问题',
  '我的情况和你不太一样，效果差很多',
  '试过，没那么快，但方向是对的',
  '我做了三个月，前两个月基本没动静',
  '关键还是选品，后面的都好办',
  '我们组也是这么干的，确实省事',
  '换了三次才摸到门道',
  '客户最在意的其实不是这个',
  '我那批货就栽在物流上',
  '前期别贪多，一个做透就行',
  '这话得加一句：得先有钱烧',
  '我按这个改了一版，数据是好看了点',
  '成本压不下来，其他都白说',
  '我们小团队照这个走，勉强跑得动',
  '这行门槛低，但做好很难',
  '我最大的问题不是不会，是没时间',
  '说得对，但大部分人撑不到那一步',
  '真实情况是前半年都在交学费',
  '我劝退过三个朋友，都回来干了',
  '看得出来是真做过，不是拼的',
  // 轻松 / 玩笑（别带攻击性）
  '看到最后一句笑出来了',
  '这个选品思路挺野',
  '有点东西，不是随口说',
  '讲得好，但落地真难',
  '关注了，等你更新',
  '收藏了慢慢看',
  '我怀疑你在偷看我电脑',
  '这波操作我服',
  '评论区比视频精彩',
  '来晚了，先占个位',
  '这个点发视频，你是懂流量的',
  '第一条就这么硬',
  '说人话，我听懂了',
  '你这更新速度可以啊',
  '半夜刷到，睡意全无',
  '简单粗暴，我喜欢',
  '别停，继续说',
  '我信了，你呢',
  '这条我转发给我搭档了',
  '下次拍长点，我还没看够',
  // 具体化的夸（不空洞）
  '这个成本控制得真好',
  '镜头拍得很舒服',
  '讲得不急不慢，能听进去',
  '信息密度比我想的高',
  '你这个例子举得太具体了',
  '难得讲得这么干净',
  '没有一句废话',
  '节奏剪得不错',
  '这个对比图一看就懂',
  '讲事实不吹牛，难得',
  '数据摆出来就服人',
  '你把过程拍下来这点很实在',
  // 短句（真人经常只打三五个字）
  '有道理',
  '受教了',
  '确实',
  '同感',
  '有用',
  '说到点上了',
  '我记下了',
  '正准备做这个',
  '刚好需要',
  '太实在了',
  '说到我了',
  '先赞后看',
  '蹲个后续',
  '这个可以有',
  '真的假的',
];

/**
 * 中文口语短评 + 生活类通用。
 *
 * 为什么单独一档：老板的号刷的不全是生意内容 —— 推荐页会给猫、美食、旅行、装修，
 * 这些视频下面用「第 3 点太真实了」就很怪，一句话就露馅是复制粘贴。
 * 生活类必须有自己的应答词，这也正是"像个真人"最关键的地方。
 */
const ZH_MORE = [
  // 更口语的短评
  '这也太真实了',
  '说到我心里去了',
  '我早就想这么干了',
  '好家伙，直接说到根上',
  '这谁顶得住啊',
  '我哭死',
  '太顶了',
  '这不就是我',
  '笑死，太准了',
  '我先码住',
  '记小本本上了',
  '今天的视频没白刷',
  '刷到就是缘分',
  '这条必须留个言',
  '手滑点进来，结果看完了',
  '本来想划走的，看完了',
  '我居然看完了',
  '一口气看了你三条',
  '讲得我想立刻去试试',
  '太真实了，我沉默了',
  // 追问（具体到能接话）
  '中间那步能不能再慢一点',
  '这个数据有来源吗',
  '你用的什么设备拍的',
  '这背景音乐叫什么',
  '具体是哪家，不方便说就算了',
  '你说的这个在哪个城市',
  '一开始需要准备什么',
  '新手先做哪一步比较好',
  '这个要多少本金才能开始',
  '你自己做了多久才有效果',
  '有没有更便宜的做法',
  '遇到最坑的一次是什么',
  '后面还有第 4 点吗',
  '这个方法是通用还是只适合某一类',
  '能不能出个懒人版',
  // 经验 / 立场
  '我做了半年，前面全是白忙',
  '这个事得熬，熬不住的早走了',
  '说实话大部分人都坚持不下来',
  '我身边做这个的十个剩一个',
  '关键还是执行，方法都差不多',
  '我也是这么过来的，熬过了就好了',
  '前期投入确实大，回本慢',
  '我一开始也想着快，后来发现慢就是快',
  '这行没有捷径，只有次数',
  '客户不看你多专业，只看你靠不靠谱',
  '真实感受：比上班累，但自由',
  '我就是照这个思路做的，还行',
  '试了，效果一般，可能我没做到位',
  '这个方法对我这边不太适用',
  '换了两个方向才找到适合自己的',
  '我现在最大的问题就是时间不够',
  // 生活 / 宠物 / 美食 / 旅行 / 日常（刷到非生意内容时用这批）
  '这个看着就好吃',
  '第一次见这么做，学到了',
  '这个也太治愈了吧',
  '看完心情都好了',
  '这一幕我等了好久',
  '好可爱，忍不住笑',
  '这是什么品种，太好看了',
  '这个地方在哪里，想去',
  '拍得比实景还好看',
  '这段我愿意再看一遍',
  '这个细节处理得太舒服了',
  '你家猫也太配合了',
  '这手艺是真的练过的',
  '声音好听',
  '这个配色我很喜欢',
  '这种生活我也想要',
  '看着就很解压',
  '讲真这个画面质感很好',
  '我能看一整天',
  '太会拍了吧',
  '这一下就把我看饿了',
  '下次带我去',
  '这个环境下拍出来真好看',
  '没想到还能这么做',
  '简单几步就出效果，厉害',
];

/** 英文通用：搬运号 / 外语号用 */
const EN_COMMON = [
  'this actually makes sense',
  'been looking for this for weeks',
  'the third point hit me hard',
  'how long did this take you',
  'saving this for later',
  'i made the exact same mistake',
  'way clearer than most videos on this',
  'can you go deeper on this part',
  'starting out and this helps',
  'underrated take honestly',
  "didn't think of it this way",
  'my results were the opposite lol',
  'what tool are you using here',
  'this is the part nobody talks about',
  'feels like you read my mind',
  'wait this changes everything',
  'good stuff, following for more',
  'still struggling with this part',
  'solid advice, no fluff',
  'needed to hear this today',
  'i tried this for two months, slow but it works',
  'the cost part is what kills most people',
  'wish i saw this a year ago',
  'bookmarking this',
  'straight to the point',
  'first time someone explained it properly',
  'same situation here',
  'my first attempt failed exactly here',
  'this is real experience not theory',
  'how do you keep track of all this',
  'does this still work in 2026',
  'what would you do differently starting over',
  'the small details matter most',
  'been doing this 3 years, can confirm',
  'finally someone honest about the numbers',
  'took me way longer than that lol',
  'quality content, no clickbait',
  'this deserves more views',
  'keeping this on repeat',
  'please make a longer version',
  'that comparison was so clear',
  'i screenshotted this',
  'my team needed to hear this',
  'not gonna lie, this surprised me',
  'the timeline is realistic for once',
  'this is the boring part everyone skips',
  'thanks for showing the failed attempts too',
  'how much time per day does this take',
  'following for the next one',
  'second attempt worked for me',
  'this popped up at the perfect time',
  'exactly what i needed today',
  'never thought about it like that',
  'been doing it wrong this whole time',
  'this is gold',
  'take my follow',
  'you just saved me hours',
  'simple and it works',
  'no one else says this out loud',
  'tried it, can confirm it works',
  'the honest version, thanks',
  'made me rethink my whole plan',
  'how did i not know this',
  'you explain better than a paid course',
  'putting this into practice tomorrow',
  'realistic and no hype',
  'this part always gets skipped',
  'genuinely useful',
  'took notes',
  'second time watching this',
  'respect for showing the real numbers',
  'sending this to my partner',
  'waiting for part two',
  'that detail makes all the difference',
  'learned more here than in a year of scrolling',
  'clean explanation',
  'finally a realistic timeline',
];

/** 兼容旧调用：默认词库 = 中文 + 英文全量 */
export const DEFAULT_COMMENTS = [...ZH_COMMON, ...ZH_MORE, ...EN_COMMON];

/**
 * 预设：选中只是把词填进编辑框，用户随时继续增删（跟关键词库同一套交互）。
 * 第一条是默认。
 */
export const COMMENT_PRESETS = [
  { id: 'mixed', name: '中英混合（默认）', comments: DEFAULT_COMMENTS },
  { id: 'zh', name: '纯中文', comments: [...ZH_COMMON, ...ZH_MORE] },
  { id: 'en', name: '纯英文', comments: EN_COMMON },
];

/** 按 preset id 取词；找不到返回空（调用方决定退回默认） */
export function commentsOfPreset(id) {
  const p = COMMENT_PRESETS.find((x) => x.id === String(id || ''));
  return p ? [...p.comments] : [];
}

/** 单条评论最长多少字（TikTok 评论框能放更多，但长句像文案，短句才像真人） */
export const COMMENT_MAX_LEN = 60;

/**
 * 把界面/命令行传来的文本解析成评论数组。
 *
 * **只按换行切**（理由见文件头）：评论里本来就有逗号，按逗号切会把一句话劈成两条。
 * 也兼容 `\r\n`（Windows 记事本复制过来的样子）。
 *
 * @param {string|string[]} raw
 * @param {{max?:number}} [opts] max = 最多收多少条，默认 2000
 */
export function parseComments(raw, { max = 2000 } = {}) {
  const lines = Array.isArray(raw) ? raw : String(raw || '').split(/\r?\n/);
  const seen = new Set();
  const out = [];
  for (const line of lines) {
    const s = String(line || '').replace(/\s+/g, ' ').trim();
    if (!s) continue;
    const cut = s.slice(0, COMMENT_MAX_LEN);
    const key = cut.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cut);
    if (out.length >= max) break;
  }
  return out;
}

/** 把评论数组变回界面用的多行文本 */
export function joinComments(list) {
  return (Array.isArray(list) ? list : []).filter(Boolean).join('\n');
}

/**
 * 挑一条评论，尽量不跟最近用过的重复。
 *
 * 策略（比"随机 + 记已用"更省心，也不需要冷却窗口参数）：
 *   1. 池子里还有**从没用过**的 → 只在这些里随机。这保证前 N 次绝对不重复。
 *   2. 全用过了 → 按最后使用时间升序，取**最久没用的前 30%** 里随机。
 *      刚说过的词排在队尾，短期内不会被抽到；池子空了也能自己转起来。
 *
 * 纯函数：不改入参，rng 可注入（单测用固定序列）。
 *
 * @param {string[]} pool 评论池（已解析）
 * @param {{used?:Record<string,number>}} [state] 状态，used[文本] = 最后使用时间戳
 * @param {() => number} [rng]
 * @returns {string} 没词库时返回空串
 */
export function pickComment(pool, state, rng = Math.random) {
  const list = (Array.isArray(pool) ? pool : []).filter((x) => typeof x === 'string' && x);
  if (!list.length) return '';
  const used = (state && typeof state === 'object' && state.used) || {};
  const idx = (n) => {
    const r = Number(rng());
    const k = Number.isFinite(r) ? Math.floor(Math.abs(r) * n) : 0;
    return Math.min(n - 1, Math.max(0, k));
  };
  const fresh = list.filter((c) => !Number(used[c]));
  if (fresh.length) return fresh[idx(fresh.length)];
  const sorted = list.slice().sort((a, b) => (Number(used[a]) || 0) - (Number(used[b]) || 0));
  const head = sorted.slice(0, Math.max(1, Math.ceil(sorted.length * 0.3)));
  return head[idx(head.length)];
}

/** 记一条已用（返回新状态，不改入参 —— 便于单测和"先试算再落盘"） */
export function markCommentUsed(state, text, atMs = Date.now()) {
  const base = state && typeof state === 'object' ? state : {};
  const used = { ...(base.used || {}) };
  const key = String(text || '').trim();
  if (key) used[key] = Number(atMs) || Date.now();
  return { ...base, used };
}

/**
 * 清掉状态里已经从词库删掉的词。
 * 不做的话，用户改十次词库文件就膨胀成几千行历史记录，看不出什么在用。
 */
export function pruneCommentState(state, pool) {
  const base = state && typeof state === 'object' ? state : {};
  const keep = new Set((Array.isArray(pool) ? pool : []).filter(Boolean));
  const used = {};
  for (const [k, v] of Object.entries(base.used || {})) {
    if (keep.has(k)) used[k] = v;
  }
  return { ...base, used };
}

/** 还剩多少条没用过（界面显示"池子新鲜度"，让老板知道该加词了） */
export function freshCount(pool, state) {
  const list = (Array.isArray(pool) ? pool : []).filter(Boolean);
  const used = (state && state.used) || {};
  return list.filter((c) => !Number(used[c])).length;
}
