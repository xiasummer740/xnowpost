/**
 * 批量人设生成（账号资料的「脑子」）
 *
 * 为什么不是一个 prompt 让 AI 随便编：
 *   十个号都让 AI 自由发挥，出来的必然是同一个人换十种说法 —— 都「专业」「诚信」「欢迎咨询」，
 *   平台一审就判矩阵号。所以这里把「写什么」和「谁在写」拆开：
 *
 *   ① 业务层（变量）：用户只填一句「你在做什么」，软件判出行业类别
 *   ② 人设层（常量池）：12 种身份原型，每种有年龄区间、视角、语气、头像种子
 *   ③ 映射层（AI）：只做「业务 × 原型 → 具体名字 / 签名 / 用户名」，受硬约束
 *
 * 换用户换业务，变的只是①，②③不动 —— 这就是「一套代码服务所有客户」的落法。
 *
 * 无 Key / AI 失败时走内置行业词库兜底，保证按钮永远能点出结果。
 */

import axios from 'axios';
import { describeAiError } from '../electron/lib/ai-error.js';
import {
  readProfileConfigCached,
  fillProfilePrompt,
  DEFAULT_PERSONAS,
  DEFAULT_BANNED,
  DEFAULT_PROFILE_PROMPT,
} from './profile-config.js';


// ─────────────────────────────── 人设原型池 ───────────────────────────────
// 每个原型 = 一个「谁在说话」。视角不同，签名就天然不同，不需要 AI 刻意区分。
// ─────────────────────────── 行业预设（判类 + 兜底词库）───────────────────────────
// match 是关键词兜底；正常情况下由 AI 判类，这里只在 AI 不可用时接管。
// seeds 每条都是**独立成句**的第一人称口述：能单独当签名，也能和同行业任意一条用句号拼起来。
// 不写「这个」「上面说的」这类指代，不写价格/品牌/地名，不吹效果，也不放表情（表情由 bio 侧统一加）。
// 扩到 18 条以上是因为 strict 档按**句子**去重（见 bioSentences）：每出一条约吃掉 1-2 句，
// 词库太少时第 6 个号起就只能靠撞库换候选，shortage 一路堆上去。
export const INDUSTRY_PRESETS = [
  {
    key: 'ecommerce',
    label: '电商 / 卖货',
    match: /电商|代购|淘宝|亚马逊|亚马逊|独立站|shopify|dropship|跨境|卖货|店铺|批发|货源|一件代发|饰品|服装|鞋|包/i,
    personas: ['owner', 'customer', 'newbie', 'mom', 'student', 'staff', 'traveler', 'humor', 'lifestyle', 'freelancer'],
    seeds: [
      '小店刚开张，东西不多，但每一样都是我自己一件件挑回来的',
      '做了几年，最难的时候也没敢换供货商，怕整批货砸在手上',
      '东西好不好我不敢吹，你自己把细节图放大看更实在',
      '每天打包寄出，最远的一单寄到过南半球，路上走了一个多月',
      '不囤货了，现在只做熟客的回头单，卖完再补一点点',
      '价格我压不下去了，但每一分钱花在哪我说得清',
      '拍照用的是手机，光线不对我就等一会儿重新拍一张',
      '款本来就少，卖完就下架，不搞假库存那一套数字',
      '退换我认，但麻烦你先说清楚是哪里不合你的意',
      '仓库是我自己盯着，发错货的账我从来不推给别人',
      '问的人多了我就把尺寸表贴出来，省得一句一句来回解释',
      '不接批量代发，一个人两头都顾不上，容易全做砸',
      '选品我只看两件事，用料实不实，有没有人回头再买',
      '包装是我自己一层层叠的，拆的时候慢一点，别划到手',
      '周末也在回消息，仓库不放假，顾得上的只有我一个',
      '有人在评论区说不好用，那条我也不删，留着给后面的人看',
      '头一批货压了大半年，那笔学费到现在我还记得',
      '下单前想问什么都行，问清楚再买，别急着付款',
      '有人问能不能再便宜点，我只能说用料已经让到底了',
      '发货前地址我会再核一遍，退回来的运费比货本身还贵',
      '新东西我先自己用一阵，用着别扭的就不上架了',
      '照片我一张都不修，褶子和线头你放大了都看得见',
      '一个人对账到深夜，错一笔就得从头翻一遍，很磨人',
      '卖得慢我也接着卖，压着的那批货就当是交学费',
      '货架上还剩几件我照实标着，卖完我会直接说卖完了',
      '有人要发票我也给开，票据上的事情一向不含糊',
      '第一批客人的名字我还留着，回头单我一眼认得出',
      '进货的单据我按月份收在一个盒子里，翻得出来',
      '快递单号我出库就发给你，路上慢了自己也能查',
      '有人问是不是正品，我把进货渠道摆出来给你看',
      '布料的厚薄我自己摸过，照片拍不出的手感我写在描述里',
      '收到货不满意就直接退，我不问理由也不多啰嗦',
      '老客来问什么时候上新，我先给个大概的时间',
      '批发和零售我分开做，混在一起两头都容易出错',
      '我把常被问到的问题写成一页，进来先看那一页就行',
      '单子多的时候我也一单一单核，错单是要自己赔的',
      '有货没货我按库存说话，卖完了不会收你的钱',
      '拆下来的包装纸我都留着再用，能省一点是一点',
      '每天收工前我把第二天要发的单拎出来放一边',
      '有人问我做得累不累，累是累，但我也不想换别的',
    ],
  },
  {
    key: 'service',
    label: '服务 / 咨询',
    match: /服务|咨询|代运营|推广|营销|seo|广告|投放|设计|剪辑|写手|翻译|运营|获客|引流/i,
    personas: ['freelancer', 'owner', 'observer', 'customer', 'newbie', 'traveler', 'craftsman', 'humor', 'lifestyle', 'student'],
    seeds: [
      '接单为生，做不完的会推掉，不硬接，也不拖到最后一刻',
      '只做一件事，做熟了就开始挑客户，不合适的我直接说',
      '前期沟通免费，方案不合适我自己会说，不用你先开口',
      '交付周期我说几天就是几天，要改也得我先开口',
      '客户从三个人做到现在排到下个月，慢是慢，但稳',
      '不接急单，赶出来的东西我自己这关就过不了',
      '第一次合作先做小单，觉得行我们再谈后面的量',
      '改稿轮数提前说好，省得后面一句一句扯不清',
      '报价里写清楚包含什么，谁也别到交活的时候猜',
      '我这人话少，能干的活直接干给你看，不用多说',
      '中途加需求我会重新算一次工期，需要加急再另说',
      '做不完的活我不瞒着，早说总比卡在截止日说好',
      '合作过的客户基本都还在，换人的成本比留下的高',
      '我不做一锤子买卖，做完还得管后面用起来的事',
      '手上同时最多接三个项目，再多我自己就先乱了',
      '方案我先说服自己，说服不了就不发到你手上',
      '有人嫌我慢，做到一半就走了，后来还是回来找我',
      '遇到没听懂的我会先问清楚，不瞎猜你的意思',
      '活多的时候我宁可推掉，也不交一份糊弄的东西',
      '开会之前我先写一页纸，省得聊两小时还没结论',
      '做完我会把过程整理给你，下次你自己也能照着做',
      '接活之前我先看日历，排不进去就直接说没空',
      '有人拿别家的报价来压我，我只讲我这份值在哪',
      '客户的资料我锁在本地，不往外发，也不留副本',
      '合同我写得很短，但每一条都当回事，照着执行',
      '有人只想先聊两句，我也认真答，不收钱就是了',
      '手上的活我按周报进度，卡住了我会先告诉你',
      '我接不了的活就介绍给别人，收不收人情无所谓',
      '做事之前我先问你自己最在意哪一块，不去猜',
      '我会的东西写在明处，不会的部分直接说不做',
      '活交完还有问题，你随时来问，不必觉得不好意思',
      '有人临时改主意，我按新想法重新算一遍时间',
      '我这边不用你天天盯着，有问题我会主动找你',
      '报价前我先看清要做什么，看不懂就先问明白',
      '我做过的活都留着底子，拿出来给你看比说管用',
      '客户那边的对接人换了几轮，事情还是我在跟',
      '我不喜欢拖到最后一晚赶工，能提前的绝不压线',
      '你不满意的地方直接说，我不会先替你找理由',
      '一年到头我只歇两周，剩下的日子全都压在活上',
      '要加钱的事我提前讲清楚，做完再提就是不讲道理',
    ],
  },
  {
    key: 'content',
    label: '内容 / 自媒体',
    match: /自媒体|账号|涨粉|短视频|tiktok|youtube|instagram|内容|博主|网红|矩阵|流量/i,
    personas: ['lifestyle', 'newbie', 'observer', 'humor', 'student', 'freelancer', 'traveler', 'mom', 'owner', 'customer'],
    seeds: [
      '记录为主，顺便回答一些总被重复问到的问题',
      '从零开始做的，进度都发在这里，好坏都留着',
      '不接广告，真有合适的，等问的人多起来再商量',
      '画面拍得不好看，但都是真的，一句台词都没编',
      '更新看心情，一周两三条，实在赶不出来就不赶',
      '剪辑是我自己一点点学的，卡在哪个效果就查到哪',
      '掉粉的时候我也照样发，不装作这件事没发生过',
      '评论我基本都会看，骂得对的我就照着改下一次',
      '选题大多从留言里来，问得最多的那一个先做',
      '一条片子重录七八遍，最后用的往往是第三遍',
      '我不追热点，追不上，追上了也未必讲得清楚',
      '一个人写一个人拍，慢是慢了点，改起来也快',
      '最早只有家里人在看，现在多了些不认识的人',
      '数据都是我自己看的，不拿别人的截图充门面',
      '被限流过几次，原因我写在置顶里，没删评论',
      '脚本我先写在纸上，念着但凡不顺就整段重写',
      '有人问用什么设备拍的，答案就是手里这台旧手机',
      '做不下去的时候停更了两个月，后来还是回来了',
      '有人问怎么开始，我把最早那几条翻出来给他看',
      '录之前先想清楚一句话要讲什么，讲不清就不录',
      '看不懂的评论我一般不回，回过头的都是能聊的',
      '一条做三天也是有的，剪掉了大半才敢发出去',
      '被人拿去搬运我也不追，标一下出处就可以了',
      '半夜想到一个好的开头，我会爬起来记在手机里',
      '一条视频里的每句话我自己都念过好几遍才敢发',
      '有人私信来问细节，我挑着回，回过去的都是实情',
      '剪辑软件我换过好几版，最后用的还是最早那一套',
      '我拍的东西没什么技巧，就是举着手机跟着走',
      '长视频我做不动，短的能坚持，那就先做短的',
      '后台的播放数据我一周看一次，看多了心会乱',
      '有人留言说我教坏小孩，骂得挺重，我认真想了很久',
      '我不是全职干这一行，白天还有别的正经工作在身',
      '拍之前现场我先走一遍，看看光是从哪边来的',
      '以前发的东西我不删，做错了就留着当个记录',
      '一条爆了之后我没接着做同类，怕只会做那一种',
      '有人问我赚不赚钱，我照实说，现在还在贴钱',
      '字幕是我一句一句对上去的，误差控制在一秒内',
      '有时候一个月只更一条，不是懒，是没想清楚',
      '我从不喊人点赞，看完觉得有用再动手指也不迟',
      '有人教我怎么起号，我听过就过，还是按自己的来',
    ],
  },
  {
    key: 'education',
    label: '教育 / 留学 / 移民',
    match: /教育|培训|留学|移民|签证|考试|雅思|托福|课程|辅导|老师|学校|申请|中介/i,
    personas: ['observer', 'customer', 'student', 'mom', 'freelancer', 'owner', 'traveler', 'craftsman', 'newbie', 'staff'],
    seeds: [
      '这条路我自己走过一遍，踩过的坑都写在主页里',
      '我不保证结果，只说自己当年是在哪里踩错的',
      '材料清单我整理过一份，问的人多了我就发出来',
      '家长问得最多的三个问题，我一条一条答清楚',
      '帮人改过几百份材料，翻来覆去最多的错就那几种',
      '申请季那几个月我基本睡不上整觉，材料一天都不能拖',
      '拒信我自己也收过，后来怎么补救的写在评论区',
      '语言成绩不是唯一的路，我按人来判断走哪条',
      '截止日期我提前一周挨个提醒，不临时抓人去赶',
      '先干活再收钱，信任就是这么一点点攒起来的',
      '选校我自己跑过几所，照片现在还留在手机里',
      '跟学生面对面聊半小时，比看十份材料有用得多',
      '我踩过的坑都算给你听，能省下来的部分就省',
      '签证材料我自己递过，缺哪一张纸我心里清楚',
      '有人深夜来问，我第二天一早回他，不装看不见',
      '不劝人出去，也不劝人留下，看你自己要什么',
      '文书我先问你自己想说什么，问清楚了才动笔',
      '带过的学生有的读完就转行，这在我看来也算正常',
      '材料交上去之前我一页页对，错一个字母就得重来',
      '有的学生其实适合先工作两年，这话我也照实说',
      '面试前我陪练两轮，卡壳的地方我记得比他还清',
      '录取信下来的那一刻我也高兴，虽然是他的事',
      '时间表我一律按倒排来做，晚了一天就只能换方案',
      '这份钱不好挣，所以我先讲清楚哪些地方会花',
      '学校那边的邮件我天天看，政策一变我第一时间说',
      '我手里有一份时间表，什么时候该做什么都写着',
      '有人拿假材料来找我递交，这种活我一律不接',
      '有的学校我熟，有的我只了解个大概，我会讲清楚',
      '学生自己写的东西我不代笔，改是可以帮忙改的',
      '我讲东西爱举自己的例子，听不听得进去看缘分',
      '家长着急我能理解，但催不来结果，只能一步步走',
      '有人问要不要报班，我先问他自学到哪一步了',
      '我带的每个人我都留一份进度，翻出来就知道到哪',
      '政策我不做预测，只能讲已经定下来的那几条内容',
      '材料寄出去之前我会再核一遍收件人和邮政编码',
      '有的学生跟我聊完就决定不去了，我也觉得挺好',
      '超出我懂的领域我不接，硬接下来只会耽误人',
      '一次面谈通常聊一个小时，聊不完就下次接着聊',
      '我把常见的坑写成清单，走之前先让人过一遍',
      '成绩出来那天我比学生还在意，虽然不关我的事',
    ],
  },
  {
    key: 'health',
    label: '健康 / 健身 / 养生',
    match: /健身|减肥|健康|养生|瑜伽|营养|私教|塑形|康复|中医|保健/i,
    personas: ['craftsman', 'customer', 'lifestyle', 'newbie', 'mom', 'observer', 'student', 'freelancer', 'humor', 'traveler'],
    seeds: [
      '自己练了几年，现在带几个人一起练，小的也带',
      '我不卖课，先把动作错在哪说清楚，你自己判断',
      '吃这件事我不搞玄学，只看自己记下来的数据',
      '刚开始那两年我也走过弯路，现在能说的都说了',
      '体态问题我看得出，改不改得看你自己练不练',
      '一天只练一小时，剩下的二十三个小时靠日常',
      '伤过的地方我会绕着练，不拿重量去赌那一下',
      '我不建议靠断食减，饿出来的体重基本都守不住',
      '练完第二天酸胀是正常的，疼得不对劲就立刻停',
      '给人排计划我先问作息，目标反而是最后问的',
      '有人练三个月没变化，我看的是他一晚睡几个小时',
      '深蹲膝盖响我自己也有过，怎么调过来的我记得',
      '不追求一个月见效，那种速度大多会反弹回来',
      '录视频是为了看清自己的姿势，不是为了好看',
      '拉伸我放在最后一组，急着走的人我也不硬拦',
      '在家练也完全可以，一条弹力带一张垫子够用',
      '带人之前我先看他的旧伤和体检单，不看不行',
      '练得久的人不用再教，缺的是有人盯着别偷懒',
      '训练记录我一条条写，进步看得见才有人坚持',
      '有人一上来就想练腹肌，我先让他把呼吸练对',
      '膝盖疼的我一律先减量，疼着练只会拖得更久',
      '我自己的饮食也很普通，米饭照吃，量控制住',
      '带人练之前我先问他练成什么样，别空谈目标',
      '天气热的时候我主动把强度降下来，中暑不值当',
      '我带的几个人年纪都不小，强度按人来定，不按表',
      '有人练一半就放弃了，我不劝，等他自己想通',
      '每周我给自己留一天完全不练，身体也需要那一天',
      '测体重我只看趋势，单次称出来的数字不作数',
      '动作做得慢比做得快有用，慢下来才找得到发力',
      '有人买一堆器材，最后常用的还是那两样东西',
      '我教的东西都很基础，花哨的招数撑不过三个月',
      '每天走够步数比额外加练更容易坚持，这话我常讲',
      '想要线条先减脂，练哪一块都得先把体脂降下来',
      '觉得累了就停下来休息，硬撑着练反而是一次退步',
      '呼吸不对的时候动作再标准也没用，先调呼吸',
      '我带人从来不喊口号，练完各自回家，很简单',
      '有人拿网上的视频来问我，我按他身体的情况说',
      '长期坐着的人先练背，腰出问题多半因为背没力',
      '我自己的饮食没什么秘诀，吃得规律就赢了一半',
      '拉伤之后的第一周最关键，千万别急着回去接着练',
    ],
  },
  {
    key: 'beauty',
    label: '美妆 / 时尚 / 护理',
    match: /美妆|化妆|护肤|时尚|穿搭|美甲|美睫|纹绣|发型|护理|香水|服饰/i,
    personas: ['customer', 'lifestyle', 'mom', 'student', 'newbie', 'freelancer', 'owner', 'staff', 'humor', 'traveler'],
    seeds: [
      '手残党友好，教的是我自己每天都在用的那几样',
      '不好用的东西我会直接说不好用，不替谁圆场',
      '素颜上镜，效果你们自己判断，我一张滤镜都不加',
      '做这行几年，最常用的其实还是最早买的那几样',
      '我的皮肤也长过痘，后来怎么好起来的我记着',
      '化妆前先看光线，灯不一样颜色就完全不一样',
      '干皮油皮我都试过，合适哪一个我就说哪一个',
      '眼妆一开始我也画不好，练废过很多次才顺手',
      '换季我自己也会过敏，怎么压下去的我有办法',
      '我不做太夸张的效果，出门能见人就算是过关',
      '动手之前我先把你的肤质问清楚，再决定挑什么',
      '卸不干净涂多少层都白搭，所以这一步我不会省',
      '试色我拍两遍给你看，日光一遍，室内灯下一遍',
      '染烫之后发质一定会变，洗护的东西得跟着换',
      '指甲掉了我不怪别人，是我封层那一步没做好',
      '要更浓的妆我也能做，但会先说清不适合日常',
      '预算有限就先买最基础的那几样，够你用小半年',
      '手不熟的时候宁可慢一点，也比画错了重来快',
      '上脸之前我先在自己手上试一遍，反应大的不用',
      '眉毛画歪了我就重画，五分钟也要画到两边对称',
      '老客户换季会来问我换什么，我按她那时的皮肤说',
      '我不会为了让照片好看去调色，肤色骗不了人',
      '熬夜之后脸什么样我拍过，第二天的补救也拍了',
      '梳妆台乱是真的乱，常用的就那三件，别的都在抽屉',
      '化妆刷我一周洗一次，脏刷子上脸容易冒闭口',
      '有人问我用什么色号，我按她的肤色挑，不照搬',
      '遮瑕我宁可薄薄地叠上两层，也不要一次糊成一块',
      '拍视频我用自然光，补光灯一开颜色就会骗人',
      '面膜敷完记得洗脸，剩下的精华糊一晚上没用',
      '我这手艺是跟店里师傅学的，学到手才敢自己接',
      '有人想一步到位，我先让她把清洁这件事做对',
      '发型要跟脸型配，好看的不好看得看整体搭配',
      '眉毛的颜色跟发色走，差太远一眼就看出别扭',
      '给客人化妆前我先问今天什么场合，日常和上台不一样',
      '化妆品过期了我也扔，舍不得那点钱反而赔皮肤',
      '我画眼线很慢，一笔下去改不动，慢工才出细活',
      '有人觉得自己手笨，其实只是没练过手稳这件事',
      '妆前护肤做够了，后面上的东西才会服帖下来',
      '我拍照不修脸型，脸就是那张脸，改了就认不出',
      '卸妆后我照镜子看两遍，没卸干净第二天就后悔',
    ],
  },
  {
    key: 'food',
    label: '餐饮 / 食品',
    match: /餐饮|餐厅|菜|美食|烘焙|咖啡|奶茶|小吃|food|recipe|厨师|厨房/i,
    personas: ['owner', 'craftsman', 'customer', 'lifestyle', 'mom', 'staff', 'humor', 'newbie', 'traveler', 'observer'],
    seeds: [
      '自己下厨，做完顺手拍一张，拍得不好看也照发',
      '忙的时候一天站十几个小时，两只脚是真的肿',
      '有客人说咸了我就改，改到没人再提咸这件事',
      '不偷工减料，成本就摆在那里，我也不多解释',
      '厨房我不让别人进，火候是我自己盯着的东西',
      '食材都是当天买当天用，剩下的自己吃掉，不留',
      '出餐慢的时候我先跟客人说一声，不让人干等',
      '配方我前后改过很多次，现在这版家里人都说行',
      '早市我一向去得早，好东西都在开市那前半小时',
      '有人嫌味道淡，我把调料放在桌上，你自己加',
      '厨房里放着一台秤，不靠手感估，差一点都看得出',
      '冬天炖得久一点，夏天就做得简单些，看季节',
      '洗锅刷碗也是我自己来，收摊之后这一天才算完',
      '做失败的东西我也拍，糊了就是糊了，不剪掉',
      '外卖和堂食我分开做，路上的时间和锅里的不一样',
      '有客人问配方我就照着说，学得走算是你的本事',
      '一天做多少份我心里有数，卖完就收，不加量',
      '切菜的手法我练了小半年，手上的疤到现在还在',
      '客人少的时候我就试新做法，试成了才写进菜单',
      '汤要吊多久我按钟点算，早一分钟就是不够味',
      '打包盒是我自己一样样挑的，路上洒了算我的事',
      '有人吃不了辣我也能做，锅里分开下就可以了',
      '过夜的东西一律不留，宁可少卖一份也不将就',
      '收摊之后灶台要擦到发亮，第二天下手才顺手',
      '油温我看泡泡，冒得急了就关火等一等再下锅',
      '有人嫌我话多，可是菜是我做的，我得说清楚才安心',
      '米饭我按人头煮，剩下的自己带回家吃，不隔夜',
      '碗筷我自己洗两遍，用热水冲过才敢端到客人面前',
      '客人等急了起身就走，是我出餐慢了，没别的理由',
      '我做的东西不摆盘，端上桌还是热的才最要紧',
      '每天开火之前我先把台面空出来，乱着做不下去',
      '调料我只用常用的那几样，多了反而盖住本味',
      '有人想学我这一手，我就在旁边一步步看着教，不藏私',
      '肉要先腌够时间，急着下锅到最后就是嚼不动',
      '收市之后我会算一遍当天的账，差了就是少收了',
      '有人带小孩一起来，我会把辣的那一份另外分开装好',
      '冰箱我每天清一次，剩下的不留到第二天再用',
      '中午最忙的那两个小时里，我连喝口水的功夫都没有',
      '我不用现成的酱，自己调的慢一点，吃着放心',
      '灶要是坏了我就歇一天，硬撑着做出来是糊弄人',
    ],
  },
  {
    key: 'realestate',
    label: '房产 / 本地服务',
    match: /房产|租房|买房|中介|装修|搬家|家政|维修|二手|车|租车/i,
    personas: ['owner', 'customer', 'observer', 'freelancer', 'traveler', 'craftsman', 'humor', 'staff', 'newbie', 'lifestyle'],
    seeds: [
      '这一片我做了好几年，路怎么走我闭着眼都熟',
      '带看免费，不合适我不会硬推，推了也是白推',
      '合同里有哪几条要看清，我一条一条讲给你听',
      '手上房源一直不多，每一套都是我自己跑过的',
      '房子有什么毛病我先说，省得签完合同再吵起来',
      '看房我陪你走两遍，白天看一遍，晚上再一遍',
      '房东那边我去谈，谈不下来我直接告诉你结果',
      '交房那天我一定到场，水电燃气一样一样对清楚',
      '楼下的噪音我自己去听过，白天和晚上不一样',
      '租房的多是刚上班的年轻人，押金的事我最上心',
      '这行走的人比留下的多得多，我还在这一行待着',
      '合同我留一份原件给你，别只信口头说过的话',
      '有人问哪一套最合适，我会先问他打算住几年',
      '维修我认识几个师傅，动手之前先给你报个价',
      '钥匙我一定亲手交到你手上，不托别人转来转去',
      '看房当天下雨我也去，漏水正好看得出来在哪',
      '行情我从来不预测，涨和跌这两种我都说不准',
      '签之前你多问上几句，比签完再后悔要强得多',
      '看房前我先把周边走一圈，超市多远我心里有数',
      '房子空着的时候我隔几天去看一次，窗要开着',
      '中介费怎么算我写在纸上，签之前你先看清楚',
      '邻居是什么样的人我大致知道，吵不吵我直说',
      '钥匙串我一直随身带着，你要看随时过来找我',
      '有的房子我劝你别租，贵的地方都在后面账单上',
      '房子的面积我按产证上的数字讲，不往上凑数',
      '有人只看照片就想定，我劝他亲自来一趟再看',
      '带看的路线我提前走过，几点太阳照进来我有数',
      '房子里的东西坏了该谁修，合同里必须写明白',
      '我手机里存着每一套的实拍，滤镜一张都没有加',
      '有人问能不能便宜，我只说房东那边给的底线',
      '楼道干不干净我上楼时就留意，那也是生活的一部分',
      '老房子最怕管道出问题，我一般先去卫生间看',
      '有租客半夜打电话说漏水，我第二天一早就过去',
      '交定金之前我一再提醒，钱出去就不好要回来',
      '有的房东不好说话，我宁可换一套，不去硬缠',
      '周边有什么配套我如实讲，没有的我不会编给你',
      '合同里我不留空白，空着的那些最容易被做手脚',
      '房子朝向我自己去看过，坐南朝北我讲得清楚',
      '有人租完想续，我提前一个月问他要不要留下',
      '我做这行靠的是回头客，坑一个人就断一条路',
    ],
  },
  {
    key: 'tech',
    label: '科技 / 软件 / 工具',
    match: /软件|系统|工具|app|saas|开发|编程|代码|自动化|ai|机器人|脚本|插件/i,
    personas: ['craftsman', 'freelancer', 'observer', 'newbie', 'student', 'owner', 'traveler', 'humor', 'lifestyle', 'customer'],
    seeds: [
      '自己写自己用，用着顺手了才发出来给别人试',
      '不讲概念，只放能跑的东西，跑不起来就不写',
      '踩过的坑我都记在文档里，连报错原文一起贴',
      '功能不多，但每一条都能用，用不上的我删了',
      '代码我写得慢，改起来倒是很勤，一天好几版',
      '报错我先自己复现，复现不了就不敢乱说原因',
      '更新之前我会先用上一周，再推给别人去冒险',
      '界面丑我不否认，能用就行，好看这事排在后面',
      '别人提的问题我记在本子上，修完一条划掉一条',
      '半夜爬起来改一个错的事，我自己干过好几次',
      '文档我写得比代码认真，不然没人会用第二次',
      '不做的功能我会写清楚为什么不做，免得重复问',
      '免费的那部分已经够用，不够用的时候再说别的',
      '数据全部存在你自己的本地，怎么处理写在说明里',
      '第一次跑通的那时候我截了图，到现在还存在',
      '我不爱用那些花哨的新框架，稳定比新更要紧',
      '有人嫌我更新慢，我宁可慢一点也不乱推版本',
      '装不上多半是环境不对，日志贴我看看就能判断',
      '一个新功能上线之前，我先把老数据全跑一遍',
      '有人提的需求我常说这次不做，做了反而更麻烦',
      '日志我只打到出问题那一行就够，不写满整屏',
      '配置文件我都留了注释，半年后自己还看得懂',
      '升级要重启我也不愿意，能热更新的就热更新',
      '别人电脑上的问题我远程看，共享屏幕比描述快',
      '我写的东西先给自己用两周，用不下去就不发',
      '有人提的建议我记在清单里，做完一条划掉一条',
      '一版发出去之前，我自己先把所有的按钮点一遍',
      '我不给代码加花架子，能看懂比写得漂亮重要',
      '有人要的功能做得太重，我就换了个更省事的做法',
      '出错信息我尽量写成人能看懂的话，不甩术语',
      '数据我自己每天备份一次，丢过一次就知道疼',
      '有人问能不能离线用，能离线的地方我都做成离线',
      '老电脑跑不动新东西，我就把要求压到最低那档',
      '一个功能上线后我盯几天，出问题就立刻回滚',
      '我从不去争哪个语言更好，能干完活就足够了',
      '有人报的错我复现不了，就照他给的步骤再走一遍',
      '更新我发得很小步，一次只改一件事，好回退',
      '界面上的字我改过好几轮，第一版太长没人愿意看',
      '别人写的代码我先读懂了再动，不懂就先问清楚',
      '我用得顺手的东西才往外推荐，剩下的自己留着',
    ],
  },
  {
    key: 'handmade',
    label: '手工 / 艺术 / 定制',
    match: /手工|定制|艺术|画|陶|木|刺绣|饰品|craft|handmade|设计稿|插画/i,
    personas: ['craftsman', 'owner', 'customer', 'lifestyle', 'student', 'mom', 'freelancer', 'humor', 'observer', 'newbie'],
    seeds: [
      '一件一件做的，急不来，催得太紧我只会做坏',
      '材料是什么就是什么，我不往里面掺别的充数',
      '接定制，但改三稿以上要加钱，这规矩提前说',
      '手上正在做的那几件东西，做到哪都发在这里',
      '每道工序都省不掉，省下哪一步外行也看得见',
      '做坏了就重做，废料堆在角落，攒着提醒自己',
      '尺寸我自己一个个量，差一毫米装起来就不对',
      '工具用旧了才顺手，新的还在跟我磨合，先放着',
      '一批和一批颜色不一样，这是材料本身的脾气',
      '打磨花的时间比做造型还长，也最费眼睛和腰',
      '客户的想法我先画个草图给他看，看对了再动工',
      '实在做不完的订单我会提前说，做不了就退钱',
      '手上早就起了一层茧，也就不觉得疼了，习惯了',
      '工作台我收拾清爽了才走，第二天开工才顺手',
      '样品我都留着，出问题就拿出来对，比照片准',
      '要完全一模一样的两件，我最多只能做到很接近',
      '天冷的时候材料变脆，做起来要更慢，急不得',
      '这东西不适合所有人，喜欢就买，不喜欢就算了',
      '选料都是我自己去挑，颜色对不上的一律换掉',
      '做一件就要坐一整天，站起来的时候腰是僵的',
      '客户发来的图我照着做，但做出来不会一模一样',
      '工期我按手头的活来排，你再催我也不会提前交',
      '缝最后一针之前，我会把全部线头都藏进里面',
      '东西寄出去之前我会拍一张装箱的照片留个底',
      '我用的是最普通的工具，手上功夫比工具更要紧',
      '有人要求赶一个日子，我只能说尽力，不打包票',
      '每件东西我都留个记号，出自谁手我自己认得出来',
      '有人嫌贵，我把材料和工时一样一样算给他听',
      '我做的东西都不大，放在手里刚好，也不占地方',
      '绳子的接口我多绕两圈，宁可难看也别让它松开',
      '有人想要我从前做过的东西，我做不出第二件一样的',
      '卖出去的东西我记得是哪一批，出了问题能追回去',
      '天气好的时候我把活搬到窗边做，光足眼睛也舒服',
      '一个款式做久了会腻，我就换别的样式做上几天',
      '客人寄来的材料我先看一遍，不合适我会直说',
      '上色是最难的一步，差一个层次整件就废掉了',
      '我干活的时候不爱说话，一开口手上就容易出错',
      '手艺是家里长辈教的，我照着做，也照着自己改',
      '做完我会自己用几天，用着别扭就拆了重做一遍',
      '有些活我做不了，工具不够就是不够，我不硬上',
    ],
  },
];

// 万能兜底（连行业都判不出时用）
const GENERIC_PRESET = {
  key: 'generic',
  label: '通用',
  match: /.*/,
  personas: DEFAULT_PERSONAS.map((p) => p.key),
  seeds: [
    '在做的事情记在这里，慢慢更，急也急不出内容',
    '我不怎么会写介绍，有问题直接问，答得实在',
    '刚开始做，边做边学，哪里做错了就改回来就是了',
    '做了一段时间了，有想聊的东西可以直接找我',
    '自己一个人干，忙起来回消息会慢一点，见谅',
    '不懂的地方我直接说不懂，不装行家糊弄过去',
    '有活干的时候先干活，闲下来了才发一点东西',
    '走过的弯路写在评论里，给后面的人少踩一次',
    '手工活多，机器干不了的那部分全部我自己来',
    '做事都有个先后顺序，全乱了的话我自己先烦',
    '客户的要求我先记下来，做不到的地方就说明',
    '东西算不上完美，用得顺手就够，不用样样讲究',
    '家里人也在帮忙，忙的时候一起上，闲时一起歇',
    '遇到不懂的地方我就去问同行，不硬撑着装懂',
    '做完一件算一件，不吹后面还有多大的量等着',
    '想聊的直接留言，我基本都会回，慢一点而已',
    '做事情之前我先想清楚最坏会怎样，能接受才动手',
    '有人问我做多久了，我按真正开始那天算，不往前凑',
    '手上的活做完了才接下一个，不把日子排太满',
    '答应下来的事我都记在纸上，忘了就翻出来看一眼',
    '不熟的东西我不瞎推荐，怕耽误了你的正经事',
    '忙的时候消息回得慢一些，但一条都不会漏掉',
    '遇到比我懂的人我先听着，听明白了再开口说话',
    '做砸过一次，那次之后我把整个流程重写了一遍',
    '我做事算慢的，但答应下来的时间基本上都会守住',
    '有人夸我两句我就记着，下一次做得更好一点',
    '每天做完我会把当天的活捋一遍，看漏了什么没有',
    '我这边没有什么团队，所有事情都是自己一个人扛',
    '有人问得细，我答得也细，糊弄过去没什么意思',
    '早上先把最要紧的事情做完，剩下的慢慢来就行',
    '我做的东西不算精致，但经得住用，这是底线',
    '有人等着急，我能加急就加，加不了就说清楚',
    '交出去之前我会自己再看一遍，错字都改掉才发',
    '我不太会推销自己，做得好不好你看着判断就行',
    '闲下来的时候我学点新东西，早晚有一天用得上',
    '遇到比我做得好的，我照着学，不装作看不见',
    '有人找我合作，我先看他做事的方式再答复人家',
    '我把常犯的错列在一张纸上，动手之前先看一遍',
    '一天能做多少我心里有数，绝不硬撑着接更多',
    '我做这行没什么诀窍，就是一件一件把它做完',
  ],
};

/** 关键词兜底判类（AI 不可用时才走这里） */
export function classifyIndustry(text) {
  const t = String(text || '');
  for (const p of INDUSTRY_PRESETS) {
    if (p.match.test(t)) return p;
  }
  return GENERIC_PRESET;
}

// ─────────────────────────────── 硬约束 ───────────────────────────────
// 这些词一出现，十个号看起来就是同一个人 —— 平台侧最常见的就是这种矩阵痕迹
export const BIO_MIN = 30;
// TikTok 个人简介平台上限就是 80 字（scripts/tk-profile-edit.mjs 头部实测记录）。
// 以前写 120：生成出来的长简介在页面上被平台截断，尾部的联系方式/网址直接被切掉（2026-12-18 老板真机发现）。
export const BIO_MAX = 80;

// 兼容导出：老代码 import { PERSONAS } 还是出厂池（用户改过的走 cfg()）
export const PERSONAS = DEFAULT_PERSONAS;
export const BANNED = DEFAULT_BANNED;

/**
 * 用户改过的配置（config/profile-config.json），没改的落回出厂。
 * 每次生成前读一次 —— 改完立刻生效，不用重启。
 */
export function reloadProfileConfig() {
  return cfg();
}
/**
 * 当前配置（带 mtime 缓存，见 readProfileConfigCached）：
 * 文件没动过不重复解析；用户手改 json 或主进程写盘后立刻拿到新值。
 */
function cfg() {
  try {
    const c = readProfileConfigCached();
    if (c && c.personas && c.personas.length) return c;
  } catch (_) {}
  return { personas: DEFAULT_PERSONAS, bannedWords: DEFAULT_BANNED, promptTemplate: DEFAULT_PROFILE_PROMPT };
}

/** 检查一条文案是否合规，返回问题列表（空 = 通过） */
/**
 * 收尾清理：AI 常把联系方式直接贴在中文句号后面（「…物流，天天算。wa.me/xxx」），
 * 看着就是机器接上去的。中文标点后紧贴字母/数字时补一个空格，人写字会留这个空。
 */
function tidyBio(s) {
  return String(s || '')
    .replace(/([。！？；])(?=[A-Za-z0-9@:_/])/g, '$1 ')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

export function validateBio(bio) {  const s = String(bio || '').trim();
  const problems = [];
  if (s.length < BIO_MIN) problems.push(`太短(${s.length})`);
  if (s.length > BIO_MAX) problems.push(`太长(${s.length})`);
  const low = s.toLowerCase();
  for (const b of cfg().bannedWords) {
    if (low.includes(b.toLowerCase())) problems.push(`禁用词:${b}`);
  }
  const emoji = (s.match(/\p{Extended_Pictographic}/gu) || []).length;
  if (emoji > 1) problems.push(`emoji 太多(${emoji})`);
  return problems;
}

/** 用户名的可用化：只留安全字符，去首尾符号 */
export function normalizeUsername(raw) {
  return String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9._]/g, '')
    .replace(/^[._]+|[._]+$/g, '')
    .slice(0, 24);
}

// ─────────────────────────────── 全库去重 ───────────────────────────────
// 三档策略（批量改资料时加）：loose 只保用户名；standard 再加名字；strict 连签名一起避。
export const DEDUPE_LEVELS = ['loose', 'standard', 'strict'];
/** 签名指纹长度：前 30 字（空白归一后），用于全库撞车比对 */
export const BIO_FINGERPRINT_LEN = 30;

/** 档位归一：缺省/写错一律按最严的 strict（宁可多避让，也不能撞库） */
export function normalizeDedupeLevel(level) {
  const s = String(level || '').trim().toLowerCase();
  return DEDUPE_LEVELS.includes(s) ? s : 'strict';
}

/** 名字比对键：去首尾空白、压连续空白、小写 */
function nameKey(name) {
  return String(name || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * 签名指纹：**顺序无关**。
 *
 * 2026-12-18 真机实测（TK05 / TK11）：词库把「接单为生…」和「只做一件事…」两句换了个先后，
 * 前 30 字就不一样了，严格档判成两条不同签名，人一眼看出是同一句。所以先按句号/换行切句、
 * 每句取「首 6 + 尾 6」字，排序后再拼 —— 顺序怎么换都是同一个指纹。
 * 取首+尾而不是只取前 12：签名首句统一带业务身份（「<业务>，<种子句>」）后，只取前 12 会让
 * 同一业务下所有号的前 12 字相同、整批被当同一条（2026-12-18 实测只出 3 条）。
 * 只有一句时退回原来的「前 30 字」口径。
 */
export function bioFingerprint(bio) {
  // 尾行（联系方式 / 网址）不进指纹：旧格式「正文 | 微信x」和新格式「正文\n微信x\n网址」
  // 正文一样就必须算同一条（复审 2026-12-18 P2-2，standard 档只比指纹）。
  const s = stripBioTail(bio);
  // 退化保护（复审缺陷 2）：正文被削到极短（剥尾行剥错了、或 AI 只写了一句四个字的自我介绍）时，
  // 「首 6 + 尾 6」取样对每个号都算出同一个值 —— 指纹几乎全体相同，standard 档把整批判成同一条、
  // strict 档一路 continue 到 shortage，而人一眼看的是「这两个号的签名根本不一样」。
  // 这时退回**整条原文**的前 30 字（压空白 + 小写）：短正文 + 不同尾行至少还能区分开。
  if (s.replace(/\s+/g, '').length < BIO_FINGERPRINT_MIN_BODY) {
    return String(bio || '').replace(/\s+/g, ' ').trim().slice(0, BIO_FINGERPRINT_LEN).toLowerCase();
  }
  const parts = s
    .split(/[。！？!?；;\n]+/)
    .map((x) => x.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .map((x) => {
      const t = x.toLowerCase();
      return t.length <= 12 ? t : `${t.slice(0, 6)}…${t.slice(-6)}`;
    });
  if (parts.length <= 1) return s.replace(/\s+/g, ' ').slice(0, BIO_FINGERPRINT_LEN).toLowerCase();
  // 400：多句签名（身份句 + 2 句正文 + 尾两行）每句 13 字，160 会截掉末句、漏判「只差末句」的重复
  return parts.sort().join('§').slice(0, 400);
}

/** 句子去重的最短长度：短于这个字数的句子（「有问题直接问」这类）当口头语，不算撞车 */
export const BIO_SENTENCE_MIN = 8;

/**
 * 正文退化阈值：剥掉尾行后正文短于这个字数时，指纹退回整条原文（见 bioFingerprint）。
 * 6 的理由：指纹取样是「首 6 + 尾 6」，正文短于 6 字时首尾两段必然重叠、不同正文也取成同一个串。
 */
export const BIO_FINGERPRINT_MIN_BODY = 6;

/**
 * 把一条签名切成句子（**句子级去重**的比对口径）。
 *
 * 指纹（bioFingerprint）是整条签名的指纹，两条签名只要有一句相同、别的不同，指纹就不一样，
 * 人还是一眼看出是同一批号 —— 2026-12-18 真机 TK05 / TK11 就是这样：
 * 「接单为生，做不完的会推掉，不硬接」这句同时出现在两条里。所以 strict 档要按**句子**比对。
 *
 * 口径：先切掉「|」后面的联系方式/网址尾缀（那不是正文，粘上去会把最后一句改成另一句，
 * 同一句话带尾缀和不带尾缀就比对不上），再按 。！？；换行切句、压空白、小写、
 * 只留长度 ≥ BIO_SENTENCE_MIN 的句子。
 */
/**
 * 联系方式 / 网址放简介最后两行（2026-12-18 老板要求：不要跟正文挤在同一行，
 * 也不要只有一部分号带 —— 一条简介的最后两行固定是 联系方式、网址）。
 */
export function bioTailLines(input = {}) {
  const lines = [];
  const contact = String(input.contact || '').trim();
  const site = String(input.site || '').trim();
  if (contact) lines.push(contact);
  if (site) lines.push(site);
  return fitTailLines(lines);
}

/**
 * 尾部两行太长（长网址 / 带追踪参数的联系方式）时按行截短：
 * 正文至少要留 BIO_MIN 个字 —— 否则 room 被顶到 30、词库两句放不下 → 整批 0 条（复审 2026-12-18 P1-1）。
 */
export function fitTailLines(lines) {
  const arr = (Array.isArray(lines) ? lines : []).map((x) => String(x || '').trim()).filter(Boolean);
  if (!arr.length) return arr;
  const maxTail = BIO_MAX - BIO_MIN - 1; // 留 1 个换行给正文
  if (arr.join('\n').length <= maxTail) return arr;
  const each = Math.max(8, Math.floor(maxTail / arr.length) - 1);
  return arr.map((x) => (x.length > each ? x.slice(0, each) : x));
}

/** 句末标点（含英文句号 / 省略号 / 引号 / 括号）：有它就不是尾行 */
const BIO_END_PUNCT = /[。！？!?；;.…’”」』）)]$/;

/** 带协议 / @ 的硬链接标志 */
const BIO_LINK_HEAD = /^(https?:\/\/|www\.|wa\.me|t\.me|@|tel:|mailto:)/i;
/** 联系方式关键词（后面跟账号）：这类行必须能剥，不受「正文不能短于 BIO_MIN」保护 */
const BIO_CONTACT_HINT = /(wechat|whatsapp|weixin|telegram|instagram|vx|wx|qq|tele|phone|e-?mail|微信|电话|手机|联系)/i;
/** 裸域名：用户填的网址常常不带 https://（`xnow.taikon.top`） */
const BIO_DOMAIN_LIKE = /^[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/i;
/** 地区尾行（AI 会写 `📍德国`）：它属于尾部，不是正文，所以也不受「正文不能短于 BIO_MIN」保护 */
const BIO_REGION_HEAD = /^📍/;
/** 这行是不是「不是正文」的尾行标记：链接 / 联系方式 / 地区 */
function looksLikeBioTailMarker(line) {
  return looksLikeBioTailLink(line) || BIO_REGION_HEAD.test(String(line || '').trim());
}

/**
 * 这一行是不是「链接 / 联系方式」。
 *
 * 为什么单独拎出来判：长度保护（剥完正文不能短于 BIO_MIN）只该保护**正文行**，
 * 链接和联系方式行必须照剥 —— 否则「正文 20 字的一行 + 微信行 + 网址行」这种短签名，
 * 尾行永远剥不掉、被当正文句子灌进去重集合，两个号换成同一个微信就判成「两条不同签名」。
 */
function looksLikeBioTailLink(line) {
  const s = String(line || '').trim();
  if (!s) return false;
  if (BIO_LINK_HEAD.test(s)) return true;
  if (/@[^\s]+\.[a-z]{2,}/i.test(s)) return true;
  if (BIO_DOMAIN_LIKE.test(s)) return true;
  return BIO_CONTACT_HINT.test(s) && s.length <= 30;
}

/**
 * 把签名里已经挂上的尾缀剥掉，留下正文。
 *
 * 两种历史形态都要认：
 *  - 新格式：正文换行 + 联系方式行 + 网址行（最后几行没有句末标点）
 *  - 旧格式：`正文 | 联系方式 · 网址`（同一行，2026-12-18 之前）
 *
 * 判据（复审 2026-12-18 P1-2 + 复审缺陷 1）：
 *  - 最多剥 2 行；这两条现在都真的在执行：剥完剩下的正文短于 BIO_MIN 就不剥
 *    （不然 AI 写的多行正文最后一行会被吃掉）
 *  - 「短于 60 字或长得像链接/联系方式/地区」才算尾行：长网址（>60 字）也要认得出来
 *  - 链接 / 联系方式 / 📍地区行不受上面那条长度保护：它们不是正文，剥不掉才是错
 */
export function stripBioTail(bio) {
  const s = String(bio || '').trim();
  if (!s) return '';
  const lines = s.split('\n').map((x) => x.trim());
  const likeTail = (line) => {
    if (!line) return true;
    if (BIO_END_PUNCT.test(line)) return false;
    return line.length <= 60 || looksLikeBioTailLink(line);
  };
  // 正文长度（去掉空白再算）：剥尾行前先量一遍
  const bodyLen = (arr) => arr.join('').replace(/\s+/g, '').length;
  let cut = 0;
  // 最多剥 2 行（联系方式 + 网址）：AI 写的两行正文 + 两行尾缀时，正文两行都还在
  while (lines.length - cut > 1 && cut < 2) {
    const line = lines[lines.length - 1 - cut];
    if (!likeTail(line)) break;
    // 长度保护（复审缺陷 1）：上面注释一直声称「剥完剩下的正文不能短于 BIO_MIN」，循环里却没这条检查 ——
    // 多行正文的最后一行只要没句末标点又 ≤60 字，就会被当尾行剥掉：正文只剩半句、bioFingerprint 跟着退化，
    // 而那句被剥掉的正文还会被当成尾行从句子去重里消失。剥之前算一遍剩余正文，短了就不剥。
    // 链接 / 联系方式行不受这条保护：它们本来就不是正文，剥不掉才是错。
    if (!looksLikeBioTailMarker(line) && bodyLen(lines.slice(0, lines.length - cut - 1)) < BIO_MIN) break;
    cut += 1;
  }
  const kept = lines.slice(0, lines.length - cut);
  // 旧格式的 `|` 尾缀不属于正文
  return kept.join('\n').split(/[|｜]/)[0].trim();
}

/**
 * 正文 + 尾部两行拼装，总长压在 BIO_MAX（TikTok 上限 80 字）以内。
 * 正文末尾没句号就补一个 —— 词库句子本身不带标点，直接接联系方式会读成半句话。
 * 句号的位置先留出来，别到最后把正文最后一个字砍掉（复审 P1-3：「时间」被砍成「时」）。
 */
export function composeBio(body, tailLines = []) {
  const lines = fitTailLines(tailLines);
  const tail = lines.length ? `\n${lines.join('\n')}` : '';
  const room = Math.max(1, BIO_MAX - tail.length);
  let text = stripBioTail(String(body || '').trim());
  if (!text) return tail.replace(/^\n/, '');
  const endsPunct = /[。！？.!?…]$/.test(text);
  if (text.length + (endsPunct ? 0 : 1) > room) {
    const budget = Math.max(1, room - 1);
    const cut = text.slice(0, budget);
    const se = Math.max(cut.lastIndexOf('。'), cut.lastIndexOf('！'), cut.lastIndexOf('？'));
    if (se >= budget * 0.6) {
      text = cut.slice(0, se + 1);
    } else {
      text = `${cut.replace(/[ ,，.。!?！？;；:：、]+$/, '')}。`;
      if (text.length > room) text = `${text.slice(0, room - 1)}。`;
    }
  } else if (!endsPunct) {
    text += '。';
  }
  return text + tail;
}

/**
 * 把一批签名统一换成「正文 + 联系方式 + 网址（各占一行）」的格式。
 * AI 路径用（词库路径在 presetProfiles 里自己拼）。
 */
export function attachBioTail(list, tailLines = []) {
  const lines = (Array.isArray(tailLines) ? tailLines : []).map((x) => String(x || '').trim()).filter(Boolean);
  if (!lines.length) return 0;
  const callerHasRegion = lines.some((x) => /^📍/.test(x));
  let n = 0;
  for (const p of list) {
    const raw = String(p.bio || '');
    const body = stripBioTail(raw);
    // 地区行保留（复审缺陷 3）：AI 自己会在签名尾部写「📍<地区>」，stripBioTail 把它当尾行剥掉后，
    // 下面只用 contact/site 重拼，地区就永久丢了。这里从原文里把它捡回来接在尾部 ——
    // 地点行本来属于尾部（不占正文额度），且只在「调用方没给地区行、正文里也没残留地区行」时才加，
    // 保证不重复地区行、总长不超 BIO_MAX（80）。
    const ownRegion =
      callerHasRegion || body.includes('📍') ? '' : (raw.match(/^📍[^\n]*$/m) || [''])[0].trim();
    const next = composeBio(body, ownRegion ? fitTailLines([...lines, ownRegion]) : lines);
    if (next && next !== p.bio) {
      p.bio = next;
      n += 1;
    }
  }
  return n;
}

export function bioSentences(bio) {
  const s = String(bio || '').trim();
  if (!s) return [];
  const body = stripBioTail(s); // 尾行（联系方式 / 网址）不属于正文
  return body
    .split(/[。！？!?；;\n]+/)
    .map((x) => x.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .map((x) => x.toLowerCase())
    .filter((x) => x.length >= BIO_SENTENCE_MIN);
}

/**
 * AI 给的签名是否看得出「做什么」：把业务拆成 2 字词，任一个出现在签名里就算。
 * 拉丁字母占比过半的签名按外语区处理（中文 2 字词没法核），放行。
 * 全不命中 → false，调用方拒掉候选（AI 无视 prompt 规则 3 时的程序兜底：
 * 老板 2026-12-18「别人都不知道我是干啥的」）。
 */
export function bioMentionsBusiness(bio, business) {
  const b = String(business || '')
    .replace(/[\s，,。、；;：:！!？?（）()【】\[\]「」"'’]+/g, '')
    .toLowerCase();
  if (b.length < 2) return true;
  const text = String(bio || '').toLowerCase();
  const compact = text.replace(/\s+/g, '');
  const latin = (text.match(/[a-z]/g) || []).length;
  if (compact.length && latin / compact.length >= 0.5) return true;
  for (let i = 0; i + 2 <= b.length; i += 1) {
    if (text.includes(b.slice(i, i + 2))) return true;
  }
  return false;
}

/**
 * opts.exclude 归一：五个数组都可缺省。
 * bios 洗成指纹（整条签名比对），biosRaw 保留原文（切句子用，strict 档的句子级去重靠它），
 * sentences 是已经拆好的句子（fillProfiles 往生成侧传的就是这个，presetProfiles 靠它避开用过的句子）。
 *
 * sentences 必须把 bios 里的句子一起算进来：调用方（界面 IPC、批量脚本）通常只给整条 bios，
 * 只认 ex.sentences 的话生成侧一句都不避讳，白造一堆候选再被逐条拒掉 —— 批量时直接堆成 shortage。
 * 2026-12-18 真机 10 号批量才发现：界面路径 collectProfileExclude 从不传 sentences。
 */
function normalizeExclude(exclude) {
  const ex = exclude && typeof exclude === 'object' ? exclude : {};
  const arr = (v) => (Array.isArray(v) ? v : []);
  return {
    names: arr(ex.names).map(nameKey).filter(Boolean),
    usernames: arr(ex.usernames).map((u) => normalizeUsername(u)).filter(Boolean),
    bios: arr(ex.bios).map(bioFingerprint).filter(Boolean),
    biosRaw: arr(ex.bios).map((b) => String(b ?? '').trim()).filter(Boolean),
    sentences: [
      ...arr(ex.sentences),
      ...arr(ex.bios).flatMap((b) => bioSentences(String(b ?? ''))),
    ]
      .map((x) => String(x ?? '').replace(/\s+/g, ' ').trim().toLowerCase())
      .filter(Boolean),
  };
}

// ─────────────────────────────── AI 生成 ───────────────────────────────

function buildPrompt(input, count, excludeNames = [], excludeBios = []) {
  const c = cfg();
  const { business, offer, audience, contact, site, region } = input;
  const preset = classifyIndustry(`${business} ${offer}`);
  // 只把「本行业适合的原型」告诉 AI，避免它给十个号全写成老板
  // 用户把原型的 key 改了名之后，行业预设里那串老 key 会全部对不上 —— 一个都对不上
  // 就整池列给 AI（复审 P1：以前会算出一串空行，AI 拿到的「优先身份」是空的）
  const knownKeys = preset.personas.filter((k) => c.personas.some((x) => x.key === k));
  const pool = knownKeys.length ? knownKeys : c.personas.map((p) => p.key);
  const suggested = pool
    .map((k) => {
      const p = c.personas.find((x) => x.key === k);
      return p ? `- ${p.key}（${p.label}）：${p.angle}` : '';
    })
    .filter(Boolean)
    .join('\n');

  const regionLine = region
    ? `目标地区：${region}（名字和人设的年龄、城市要符合这个地区的真实人口，不要全给二十几岁的网红脸）`
    : '目标地区：未指定，按业务语言习惯选';

  // 措辞本身也是用户可改的（config/profile-config.json 的 promptTemplate，
  // 页面「账号 → 生成资料」那块能编辑）。占位符清单见 src/profile-config.js
  const genderMin = Math.max(2, Math.round(count / 3));
  // 尾部两行（联系方式 / 网址）由 attachBioTail 自动追加：AI 只写正文，
  // 字数上限按「80 减掉尾部两行」给，免得写满 80 被 composeBio 截掉半句。
  const tailLines = bioTailLines(input);
  if (region) tailLines.push(`📍${region}`);
  // 拼上 region 后重新 fit 一次（与 presetProfiles 同一口径：3 行一起挤进 49 字上限）
  const tailFitted = fitTailLines(tailLines);
  const tailBlockLen = tailFitted.length ? tailFitted.join('\n').length + 1 : 0;
  const bioBodyMax = Math.max(BIO_MIN, BIO_MAX - tailBlockLen - 1);
  const prompt = fillProfilePrompt(c.promptTemplate, {
    business,
    offer: offer || '（用户没细说，你自己从"做什么"里推断，不要编造具体价格和品牌）',
    audience: audience || '（未指定，从业务推断）',
    regionLine,
    contact: contact || '（无）',
    site: site || '（无）',
    count,
    suggested,
    banned: c.bannedWords.slice(0, 12).join('、'),
    bioMin: BIO_MIN,
    bioMax: bioBodyMax,
    genderMin,
    genderMax: count - genderMin,
  });
  // 全库去重：用户模板里没有占位符也没关系，避让清单直接接在 prompt 尾部
  const avoidNames = (Array.isArray(excludeNames) ? excludeNames : []).map(nameKey).filter(Boolean);
  const avoidBios = (Array.isArray(excludeBios) ? excludeBios : []).map(bioFingerprint).filter(Boolean);
  if (!avoidNames.length && !avoidBios.length) return prompt;
  const avoid = [];
  if (avoidNames.length) {
    avoid.push(`- 已被占用的名字（共 ${avoidNames.length} 个，禁止复用，也不要用只差一个字母/谐音的变体）：${avoidNames.slice(0, 60).join('、')}`);
  }
  if (avoidBios.length) {
    avoid.push(`- 已被占用的签名开头（共 ${avoidBios.length} 条，句式/开头不要重复）：${avoidBios.slice(0, 40).join(' / ')}`);
  }
  return `${prompt}\n\n全库去重避让：\n${avoid.join('\n')}`;
}


/**
 * 生成 N 套人设。
 *
 * @param {object} opts
 * @param {string} opts.business  必填：用户填的「你在做什么」
 * @param {string} [opts.offer]   卖点
 * @param {string} [opts.audience] 目标客户
 * @param {string} [opts.contact] 联系方式
 * @param {string} [opts.site]    网址
 * @param {string} [opts.region]  地区
 * @param {number} [opts.count]   数量，默认 10
 * @param {string} [opts.apiKey]  DeepSeek Key（不给就读环境变量）
 * @param {string} [opts.baseURL] 自建网关
 * @param {(msg:string)=>void} [opts.onProgress]
 */
export async function generateProfiles(opts = {}) {
  const count = Math.max(1, Math.min(50, Number(opts.count) || 10));
  const business = String(opts.business || '').trim();
  if (!business) throw new Error('请先填「你在做什么」');

  const input = {
    business,
    offer: String(opts.offer || '').trim(),
    audience: String(opts.audience || '').trim(),
    contact: String(opts.contact || '').trim(),
    site: String(opts.site || '').trim(),
    region: String(opts.region || '').trim(),
  };

  const apiKey = String(opts.apiKey || process.env.DEEPSEEK_API_KEY || '').trim();
  const baseURL = String(opts.baseURL || process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').trim();
  const log = typeof opts.onProgress === 'function' ? opts.onProgress : () => {};
  // 全库已占用的名字/用户名/签名指纹（fillProfiles 传进来；不传 = 空集）
  const genExclude = normalizeExclude(opts.exclude);

  // 项目根 .env 里那串是 16 位占位符：拿它去请求只会拿到 401，白等一轮超时还看不出原因。
  // 长度不够一律当「没配」处理，直接走内置词库（复审 P1-3 的同一类问题）。
  if (!apiKey || apiKey.length < 20) {
    log(apiKey ? 'Key 太短（像是占位符），用内置词库生成' : '没有 DeepSeek Key，用内置词库生成');
    return {
      industry: classifyIndustry(business).label,
      source: 'preset',
      // 必须带上原因：界面要显示「AI 报错：没配 Key」，否则老板看到「内置词库」四个字
      // 会以为这是正常路径，不知道自己去「设置」填个 Key 就能拿到真人级的人设。
      error: apiKey ? 'Key 太短（像是占位符）' : '还没填 DeepSeek Key',
      personas: presetProfiles(input, count, { exclude: genExclude }),
    };
  }

  log(`让 AI 规划 ${count} 个人设…`);

  /**
   * 发一次 chat/completions（axios，不是 OpenAI SDK）。
   *
   * 为什么必须换掉 SDK（复审缺陷 5）：SDK 的 fetch 是 undici —— electron\main.js:3730-3738 有实测记录：
   *   同一把 Key、同一台机器，`node` 里用 SDK 连打 5 次全通（0.4~0.9s），
   *   但在 **Electron 主进程**里必然 0.6~0.8s 就 `Premature close`
   *   （连 `/models` 这种 GET 用 axios 都正常，只有 SDK 的请求挂）。
   * 主进程里凡是要稳定的请求一律走 axios（node:https），这里跟 main.js 的 deepSeekChatMain 同一套栈：
   * 带 Authorization 头、HTTP 4xx/5xx 判成异常并带 status、超时不挂死、失败重试 1 次。
   * 返回值仍是 `{ data }`（OpenAI 的 `{ choices }` 就在 data 里），调用方解析口径不变。
   */
  const chatCompletions = async ({ model, messages, temperature, maxTokens }) => {
    const url = `${String(baseURL).replace(/\/+$/, '')}/chat/completions`;
    const started = Date.now();
    const totalAttempts = 2; // 首次 + 重试 1 次（传输中途断开这类瞬时故障重试一次通常就好）
    let lastErr = null;
    let used = 0;
    for (let attempt = 0; attempt < totalAttempts; attempt += 1) {
      used = attempt + 1;
      try {
        const r = await axios.post(
          url,
          {
            model,
            messages,
            temperature,
            max_tokens: maxTokens,
            response_format: { type: 'json_object' },
          },
          {
            headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
            // 一次要出 10 条人设（max_tokens 4096），30s 实测会掐断长输出
            timeout: 90000,
            validateStatus: () => true,
          },
        );
        if (r.status >= 400) {
          const e = new Error(r.data?.error?.message || `HTTP ${r.status}`);
          e.status = r.status;
          throw e;
        }
        return { data: r.data };
      } catch (e) {
        lastErr = e;
        const status = Number(e?.status || e?.response?.status) || 0;
        log(`AI 请求失败（第 ${used} 次）：${e?.message || e}`);
        // 4xx（429 限流除外）重试也没用：Key 错 / 参数错，直接出去
        if (status >= 400 && status < 500 && status !== 429) break;
      }
    }
    // 错误分类交给 describeAiError（和「测试连接」共用一套人话文案）：传输中途断开 / 超时 / Key 无效
    // 分得开，界面才不会把断连当「Key 坏了」；抛出的 message 直接进 result.error 给界面显示
    const msg = describeAiError(lastErr, {
      provider: 'DeepSeek 人设生成',
      elapsedMs: Date.now() - started,
      attempts: used,
    });
    throw Object.assign(new Error(msg), {
      status: Number(lastErr?.status || lastErr?.response?.status) || 0,
      cause: lastErr,
    });
  };

  // AI 一次常给不满（实测 10 条只给 9 条，个别还会被长度 / 禁用词刷掉）。
  // 再要一轮比用固定词库补强得多：兜底句是死的，十条里混一条一眼就能看出。
  const cleaned = [];
  // 四个集合都从「全库已占用」起步：AI 给的候选撞上就跳过
  const usedNames = new Set(genExclude.names);
  const usedUsernames = new Set(genExclude.usernames);
  const usedBios = new Set(genExclude.bios);
  const usedSentences = new Set(genExclude.sentences);
  let industry = '';

  const absorb = (list) => {
    for (const p of list) {
      if (cleaned.length >= count) break;
      const name = String(p.name || '').trim();
      const bio = tidyBio(p.bio);
      if (!name || !bio) continue;
      // AI 无视 prompt「第一句说清做什么」时程序兜底：看不出业务就丢掉，后面由词库补
      if (!bioMentionsBusiness(bio, business)) {
        log(`跳过「${name}」：签名看不出是做什么的`);
        continue;
      }
      const nk = nameKey(name);
      if (usedNames.has(nk)) continue;
      const problems = validateBio(bio);
      if (problems.length) {
        log(`跳过「${name}」：${problems.join(', ')}`);
        continue;
      }
      const bf = bioFingerprint(bio);
      if (usedBios.has(bf)) {
        log(`跳过「${name}」：签名与已有重复`);
        continue;
      }
      // 句子级去重（strict 档才带 sentences 过来）：任何一个 ≥8 字的句子跟已用过的撞上都跳过 ——
      // 「…不硬接。只做一件事…」和「…另外一句。接单为生，做不完的会推掉，不硬接」指纹不同，人却一眼看穿
      const sents = bioSentences(bio);
      // 门条件不能挂在「调用方传了句子」上：首次批量生成时全库为空、genExclude.sentences 就是 []，
      // 整段检查会被跳过，同批共用句的候选全收进来，靠 accepts 一个个拒，+4 的余量一吃完就 shortage
      // （复审 2026-12-18 P1-1）。改看内部 already-used 集合，本批已收候选的句子也在里面。
      if (usedSentences.size && sents.some((x) => usedSentences.has(x))) {
        log(`跳过「${name}」：签名里有跟已有的重复的句子`);
        continue;
      }
      let uname = normalizeUsername(p.username || name.replace(/\s+/g, '.'));
      if (!uname) uname = normalizeUsername(name) || `user${cleaned.length + 1}`;
      // AI 路径也要带 3 位数字后缀：TikTok 上 `ashley.ward` 这种裸名几乎都被占用
      // （2026-12-18 真机 TK26 实测两个都被提示 isn't available）；有 Key 时走的正是这条路径（复审 P1-4）
      if (uname && !/\d$/.test(uname)) {
        uname = `${uname.slice(0, 20)}${100 + ((cleaned.length * 37) % 900)}`;
      }
      if (usedUsernames.has(uname)) {
        // 先留出后缀位再截断（与 fillProfiles 的 claim 同一口径：满 24 字符也不会死循环）
        const base = uname;
        let n = 1;
        while (usedUsernames.has(uname) && n < 200) {
          n += 1;
          const suffix = String(n);
          uname = `${base.slice(0, Math.max(1, 24 - suffix.length))}${suffix}`;
        }
        if (usedUsernames.has(uname)) uname = `u${Date.now().toString(36)}${n}`.slice(0, 24);
      }
      usedUsernames.add(uname);
      usedNames.add(nk);
      usedBios.add(bf);
      for (const x of sents) usedSentences.add(x);

      cleaned.push({
        name,
        username: uname,
        bio,
        personaType: String(p.personaType || '').trim() || 'owner',
        age: Number(p.age) || 30,
        gender: p.gender === 'male' ? 'male' : 'female',
        look: String(p.look || '').trim(),
        city: String(p.city || '').trim(),
        avatar: '', // 由 avatar-gen 回填
      });
    }
  };

  // n = 这轮要几条；已产出的名字一起传过去，让 AI 避开
  const ask = async (n) => {
    const { data } = await chatCompletions({
      model: opts.model || 'deepseek-chat',
      messages: [{ role: 'user', content: buildPrompt(input, n, [...usedNames], [...usedBios]) }],
      temperature: 1.0, // 人设要发散，这里不能用低温
      maxTokens: 4096,
    });
    // 解析口径不变：SDK 的 resp.choices[0].message.content ↔ axios 的 r.data.choices[0].message.content
    const j = JSON.parse(data?.choices?.[0]?.message?.content || '{}');
    if (!industry && j.industry) industry = String(j.industry).slice(0, 20);
    return Array.isArray(j.personas) ? j.personas : [];
  };

  let errMsg = '';
  try {
    absorb(await ask(count));
    if (cleaned.length < count) {
      log(`第一轮 ${cleaned.length}/${count} 条，再补一轮…`);
      absorb(await ask(count - cleaned.length));
    }
  } catch (e) {
    errMsg = e.message || String(e);
    log(`AI 失败（${errMsg}）`);
  }

  if (!cleaned.length) {
    log('AI 没给出可用人设，用内置词库兜底');
    return {
      industry: industry || classifyIndustry(business).label,
      source: 'preset',
      personas: presetProfiles(input, count, {
        skipNames: usedNames,
        skipUsernames: usedUsernames,
        skipBios: usedBios,
        industryHint: industry,
        // 句子级去重也要下传：不给的话词库不预过滤已用句，AI 给不满条数时整批只出得来 1 条
        // （复审 2026-12-18 P1-2）
        exclude: { sentences: genExclude.sentences },
      }),
      error: errMsg || 'AI 无可用输出',
    };
  }

  if (cleaned.length < count) {
    log(`仍差 ${count - cleaned.length} 条，用内置词库补齐`);
    cleaned.push(
      ...presetProfiles(input, count - cleaned.length, {
        skipNames: usedNames,
        skipUsernames: usedUsernames,
        skipBios: usedBios,
        industryHint: industry,
        // 同上（复审 2026-12-18 P1-2）
        exclude: { sentences: genExclude.sentences },
      })
    );
  }

  // 联系方式 / 网址：每一条都带，各占简介最后一行（老板 2026-12-18 要求）。
  // 以前按 i%2 / i%3 抽样，跨库去重跳过大量候选之后 i 变得很大，很多号一条都带不上。
  const tailAll = bioTailLines(input);
  if (input.region) tailAll.push(`📍${input.region}`);
  attachBioTail(cleaned, tailAll);

  return {
    industry: (industry || classifyIndustry(business).label).slice(0, 20),
    source: errMsg ? 'mixed' : 'ai',
    personas: cleaned,
    ...(errMsg ? { error: errMsg } : {}),
  };
}

// ─────────────────────────────── 兜底词库 ───────────────────────────────
const FIRST_M = ['james', 'daniel', 'michael', 'ryan', 'kevin', 'brian', 'mark', 'eric', 'adam', 'jason'];
const FIRST_F = ['sarah', 'emily', 'jessica', 'ashley', 'megan', 'laura', 'anna', 'kate', 'nina', 'rachel'];
const LAST = ['miller', 'reyes', 'cole', 'baker', 'ward', 'fox', 'hayes', 'brook', 'lane', 'stone'];
const CITIES = ['Manchester', 'Austin', 'Toronto', 'Melbourne', 'Chicago', 'Bristol', 'Seattle', 'Dublin', 'Perth', 'Denver'];

/**
 * 无 AI 时的兜底：用行业词库 + 原型池拼出 N 条。
 * 质量不如 AI，但保证「点了就有」，且十个人口吻仍然不同。
 */
export function presetProfiles(input, count, opts = {}) {
  let preset = classifyIndustry(`${input.business || ''} ${input.offer || ''}`);
  // AI 已经判过一次行业，补齐时以它为准 —— 否则「独立站」会被关键词判成电商，
  // 补出来的兜底句是「小店刚开张」，跟「帮企业做推广」完全对不上。
  if (opts.industryHint) {
    const hint = String(opts.industryHint);
    const byHint =
      INDUSTRY_PRESETS.find((p) => p.label === hint) ||
      INDUSTRY_PRESETS.find((p) => hint.includes(p.label) || p.label.includes(hint)) ||
      INDUSTRY_PRESETS.find((p) => p.match.test(hint));
    if (byHint) preset = byHint;
  }
  // 要避开的集合：全库已占用的（opts.exclude）+ 调用方点名的（skip*）+ 本函数自己已经产出的
  const ex = opts.exclude && typeof opts.exclude === 'object' ? opts.exclude : {};
  const toArr = (v) => (v instanceof Set ? [...v] : Array.isArray(v) ? v : []);
  const seenNames = new Set([...toArr(ex.names), ...toArr(opts.skipNames)].map(nameKey).filter(Boolean));
  const skipUsernames = new Set(
    [...toArr(ex.usernames), ...toArr(opts.skipUsernames)].map((u) => normalizeUsername(u)).filter(Boolean)
  );
  const seenBios = new Set(
    [...toArr(ex.bios), ...toArr(opts.skipBios)].map(bioFingerprint).filter(Boolean)
  );
  const out = [];
  const contact = String(input.contact || '').trim();
  const site = String(input.site || '').trim();
  const region = String(input.region || '').trim();
  // 简介最后两行固定是 联系方式、网址（老板 2026-12-18 要求）
  const rawTail = bioTailLines({ contact, site });
  if (region) rawTail.push(`📍${region}`);
  const tailLines = fitTailLines(rawTail);
  const tailBlock = tailLines.length ? `\n${tailLines.join('\n')}` : '';
  // 正文可用字数 = 80 减尾部两行、再减 1 个给结尾句号（别把正文最后一个字挤掉，复审 P1-3）
  const bodyRoom = Math.max(BIO_MIN, BIO_MAX - tailBlock.length - 1);

  // 签名第一句必须先说清「做什么」（老板 2026-12-18：别人都不知道我是干啥的）。
  // 身份用老板填的业务原话，跟第一句词库句合成一句话 —— 单独成句的话 20 个号一模一样，
  // 句子级去重（bioSentences）会把整批判成共用句；合成含不同种子句的长句，每条才不重样。
  const bizRaw = String(input.business || '')
    .trim()
    .replace(/[。．.!！?？，,、；;：:]+$/, '')
    .replace(/\s+/g, ' ');
  // 以「做 / 我在做」开头的业务先剥掉开头动词，免得模板拼出「主要做做德国留学代办」
  const bizStripped = bizRaw.replace(/^(我)?(一直|主要|专门|专)?(在)?做/, '').trim();
  const biz = (bizStripped || bizRaw).slice(0, 16);
  const introTpls = biz
    ? [
        (s) => `${biz}，${s}`,
        (s) => `一直在做${biz}，${s}`,
        (s) => `${biz}这行，${s}`,
        (s) => `主要做${biz}，${s}`,
        (s) => `专做${biz}，${s}`,
      ]
    : [(s) => s];

  // 同上：行业预设里的 key 对不上用户改过的原型池时，退回整池轮着来，
  // 别整批塌到 personas[0] 一个人身上（复审 P1）
  const allKeys = cfg().personas.map((p) => p.key);
  const knownKeys = (preset.personas || []).filter((k) => allKeys.includes(k));
  const order = knownKeys.length ? knownKeys : allKeys;
  // 句子级去重：exclude.sentences（strict 档才带）里的句子已经用掉了，不能再用进任何候选。
  // 不先筛掉的话，词库里 24 句翻来覆去只有那么几种拼法，第一个号之后每个候选都跟已出的撞句，
  // fillProfiles 只能一路拒下去 —— 真机实测整批只出得来 1 条（详见 fillProfiles 的 accepts）。
  const seedKey = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const usedSent = new Set(toArr(ex.sentences).map(seedKey).filter(Boolean));
  const seeds = (Array.isArray(preset.seeds) ? preset.seeds : []).filter((s) => !usedSent.has(seedKey(s)));

  // 去重之后「要 N 条」可能要跳过不少候选，多给余量；到顶还凑不够就返回现有条数（fillProfiles 记 shortage）
  const maxAttempts = Math.max(count * 20, 400);
  // 本次调用里已经被拼进候选的句子：同一批两个号用同一句，人一眼就看穿
  const taken = new Set();
  /**
   * 给第 i 条候选拼正文。
   *
   * 词库里每句都是能独立成立的一句话，用空格相接会读成病句（「…不硬接 只做一件事…」），
   * 必须用句号断开。一个号取两句：够 BIO_MIN（40–80 字），又把占用的句子压到最少 ——
   * 一句重复就露馅，占得越少，同一份词库能撑的号越多。
   */
  const takeBody = (i, room = BIO_MAX) => {
    const parts = [];
    // 本次候选从 taken 里新占的句子。候选最后可能被丢掉（正文太短 / 指纹撞车），
    // 那时这些句子必须还回 taken（复审缺陷 4）——以前 pick() 一记就永不归还，
    // 一个被丢掉的候选白白吃掉 2–3 句，后面的候选更容易缺句，一路堆成 shortage。
    const claimed = [];
    // 每条出口都把「本次新占的句子」一并带出去，调用方 continue 前调 release() 退回
    const done = (text) => ({
      text,
      release: () => {
        for (const x of claimed) taken.delete(x);
      },
    });
    const pick = (from, fits) => {
      for (let k = 0; k < seeds.length; k += 1) {
        const s = seeds[(from + k) % seeds.length];
        if (taken.has(s)) continue;
        if (fits && !fits(s)) continue;
        // 这句放不下（加上去超过 room）就换下一句，别白占句子
        if (!fits && parts.length && parts.join('。').length + 1 + s.length > room) continue;
        taken.add(s);
        claimed.push(s);
        return s;
      }
      return '';
    };
    // 第一句：业务身份 + 第一句词库句合一句（整句长度必须放得进 room）
    const tpl = introTpls[i % introTpls.length];
    const first = pick(i, (s) => tpl(s).length <= room);
    if (first) {
      parts.push(tpl(first));
    } else {
      // room 被长尾顶到下限 30、16 字业务 + 最短种子句都凑不进一句：
      // 身份仍放前面，整句截到 room（不同号用不同种子 → 截出来仍各不相同），
      // 不许整批塌成 0 条或 1 条（复审 2026-12-18 P1-1）
      const seg = pick(i);
      if (seg) {
        let line = tpl(seg).slice(0, Math.max(1, room - 1));
        // 截断点落在半句上就往回退到最近逗号，但只许退到种子句里（保 biz 后至少 6 字种子内容），
        // 退到 biz 后面会把种子全切掉、各号只剩 5 种模板 → 第 6 号起指纹撞车（复审 2026-12-18 第二轮 P1）
        const j = Math.max(line.lastIndexOf('，'), line.lastIndexOf('、'), line.lastIndexOf('；'));
        if (j >= biz.length + 6 && j < line.length - 1) line = line.slice(0, j);
        line = line.replace(/[，,、；;：:\s]+$/, '');
        if (line.length >= 8) return done(`${line}。`);
      }
      if (biz) {
        const bare = biz.slice(0, Math.max(1, room - 1));
        if (bare.length >= 4) return done(`${bare}。`);
      }
      return done('');
    }
    // 一个号再取 0–2 句：放得下才补（身份句占了位置，两名 + 联系方式 + 网址不一定塞得下）
    for (let d = 1; d < 3; d += 1) {
      const seg = pick(i + d);
      if (!seg) break;
      parts.push(seg);
    }
    // 还不够 BIO_MIN（词库被改短时）继续往下补，补到够长为止
    for (let k = 0; parts.join('。').length < BIO_MIN && k < seeds.length; k += 1) {
      const seg = pick(i + 3 + k);
      if (!seg) break;
      parts.push(seg);
    }
    return done(parts.join('。').slice(0, room));
  };
  for (let i = 0; out.length < count && i < maxAttempts; i += 1) {
    if (taken.size >= seeds.length) break; // 词库的句子用完了，再转也拼不出新的
    const pkey = order[i % order.length];
    const proto = cfg().personas.find((p) => p.key === pkey) || cfg().personas[0];
    const gender = ['mom', 'customer', 'lifestyle', 'student'].includes(pkey) && i % 3 !== 0 ? 'female' : i % 2 === 0 ? 'male' : 'female';

    // 名字调度：i 的前两位（十进制）决定名和姓的组合，前 100 个候选互不重名；
    // 超过 100 个加中间名首字母继续扩（老公式 10 个一组循环，批量 50 个号时后面全是重名）。
    const first = (gender === 'male' ? FIRST_M : FIRST_F)[i % 10];
    const last = LAST[(i + Math.floor(i / 10)) % 10];
    const round = Math.floor(i / 100);
    const mid = round > 0 ? ` ${'abcdefghijklmnopqrstuvwxyz'[(round - 1) % 26]}.` : '';
    const name = `${first[0].toUpperCase()}${first.slice(1)}${mid} ${last[0].toUpperCase()}${last.slice(1)}`;
    const nk = nameKey(name);
    if (seenNames.has(nk)) continue;

    // 签名正文：每条候选只拿**两句**没用过的词库句（从 i 起轮着取，第 i 个号和第 i+1 个号取到的对子不同）。
    // 两句拼起来 40–80 字，本身就在 BIO_MIN–BIO_MAX 之间；一句 ≥8 字的话重复就露馅，
    // 所以一个号占两句、整批不重样 —— 词库 N 句就够 N/2 条号用。
    const draft = takeBody(i, bodyRoom);
    const body = draft.text;
    // 词库单句最短 20 字：尾部两行占位多时（长网址）正文只放得下一句，不能按 BIO_MIN(30) 一刀切掉
    // —— 否则整批 0 条（复审 2026-12-18 P1-1）
    // 仅剩身份兜底句（biz 12–16 字 + 句号）也放行：至少每条都看得出是做什么的
    if (body.length < 20 && !(biz && body.length >= 8)) {
      draft.release(); // 这条候选不要了：把本次占的句子退回 taken，别让死掉的候选吃空词库
      continue;
    }

    // 联系方式 / 网址：固定的最后两行（老板 2026-12-18 要求，所有号都带，不再按 i 抽样）
    const bio = composeBio(body, tailLines);
    const bf = bioFingerprint(bio);
    if (seenBios.has(bf)) {
      draft.release(); // 指纹撞车同样退句子：死掉的候选不许吃空词库（复审缺陷 4）
      continue;
    }

    // 用户名带 3 位数字后缀：TikTok 上 `ashley.ward` / `ashley.ward23` 这种都被占用
    // （2026-12-18 真机 TK26 实测两个都提示 isn't available），Save 一直灰、整号失败。
    const num = 100 + ((i * 37) % 900);
    let uname = normalizeUsername(`${first}.${last}${num}`);
    if (skipUsernames.has(uname)) uname = normalizeUsername(`${first}.${last}${num}${i % 7}`);
    if (skipUsernames.has(uname)) uname = `${uname}${10 + i}`;

    const age = proto.age[0] + ((i * 5) % (proto.age[1] - proto.age[0] + 1));
    seenNames.add(nk);
    seenBios.add(bf);
    out.push({
      name,
      username: uname,
      bio,
      personaType: pkey,
      age,
      gender,
      look: `${gender === 'male' ? 'man' : 'woman'}, ${age} years old, ${
        gender === 'male' ? 'short hair' : 'shoulder-length hair'
      }, casual clothes, ${CITIES[i % CITIES.length]} street or small room background, phone selfie, natural overcast daylight, visible skin texture`,
      city: CITIES[i % CITIES.length],
      avatar: '',
    });
  }
  return out;
}

// ──────────────────── 部分保留：填了的不动，只补空格 ────────────────────

/**
 * 给一批账号补资料：**已经填好的一律不动，只补空着的格子**。
 *
 * 这条规则是「有的号我名字/头像早就备好了」的落地方式，也是整块交互的地基：
 *   - 表格里非空的格子 = 用户定的，生成器一根手指都不许碰
 *   - 空着的格子 = 要生成的，按「人」成套补
 *   - 想重新生成某个字段 → 把那个格子清空再点生成，不需要额外的「解锁」开关
 *
 * 「按人成套」指一个人设整条分配给一个人，不会出现 A 的名字配 B 的签名。
 * 只缺用户名的（名字签名都定好了）从名字派生，不浪费一条人设。
 *
 * @param {Array} slots  [{ env, name, username, bio, avatar }]，空/缺省 = 要生成
 * @param {object} opts  同 generateProfiles（business/offer/audience/contact/site/region/count 无关字段忽略）
 * @param {{names?:string[],usernames?:string[],bios?:string[]}} [opts.exclude] 全库已占用的值（可缺省/空数组）
 * @param {'strict'|'standard'|'loose'} [opts.level] 去重档位，默认 strict
 *   - loose：只保 username 唯一（老行为）
 *   - standard：username 全库唯一；name 不与 exclude.names / 本批重复
 *   - strict：username / name / bio 全库不重复；bio 先比整条签名指纹，再比**句子** ——
 *     任何一个 ≥8 字的句子跟已用过的撞上就换下一个候选（见 bioSentences）
 * @returns {Promise<{ok, industry, source, error, slots, filled, shortage}>}
 */
export async function fillProfiles(slots = [], opts = {}) {
  const list = (Array.isArray(slots) ? slots : []).map((s, i) => ({
    env: String(s?.env || `#${i + 1}`),
    name: String(s?.name || '').trim(),
    username: String(s?.username || '').trim(),
    bio: String(s?.bio || '').trim(),
    avatar: String(s?.avatar || '').trim(),
  }));
  if (!list.length) return { ok: false, reason: '没有账号', slots: [], filled: { name: 0, username: 0, bio: 0 }, shortage: 0 };

  const level = normalizeDedupeLevel(opts.level);
  const exclude = normalizeExclude(opts.exclude);

  // 已有的用户名先占位，生成的名字不许撞 —— 撞了在平台上会直接提示「用户名已被占用」。
  // 全库已占用的用户名一起进集合（小写）：三档都保证 username 全库唯一。
  const usedUsernames = new Set([
    ...list.map((s) => normalizeUsername(s.username)).filter(Boolean),
    ...exclude.usernames,
  ]);
  const claim = (want) => {
    const raw = normalizeUsername(want) || 'user';
    let u = raw;
    let n = 1;
    let guard = 0;
    while (usedUsernames.has(u)) {
      n += 1;
      guard += 1;
      // 必须**先留出后缀位置再截断**：raw 满 24 字符时 `${raw}${n}`.slice(0,24) 拼出来还是 raw 本身，
      // 循环条件永远成立 → 死循环卡死主进程（复审 P0-1）。
      const suffix = String(n);
      u = `${raw.slice(0, Math.max(1, 24 - suffix.length))}${suffix}`;
      if (guard > 200) {
        // 极端情况（同名太多）兜底成时间戳，保证一定能退出去
        u = `u${Date.now().toString(36)}${guard}`.slice(0, 24);
        break;
      }
    }
    usedUsernames.add(u);
    return u;
  };

  // 本批已有 + 全库已占用的名字 / 签名指纹：standard 查名字，strict 连签名前 30 字一起查
  const usedNames = new Set([
    ...list.map((s) => nameKey(s.name)).filter(Boolean),
    ...exclude.names,
  ]);
  const usedBios = new Set([
    ...list.map((s) => bioFingerprint(s.bio)).filter(Boolean),
    ...exclude.bios,
  ]);
  // 句子级去重（strict）：exclude.bios 原文 + 本批已填好的签名，逐句拆开灌进来。
  // 只比指纹不够 —— 两条签名共用一个句子、其余不同，指纹也是两条，人还是一眼看穿（真机 TK05/TK11）。
  const usedSentences = new Set([
    ...list.flatMap((s) => bioSentences(s.bio)),
    ...(exclude.biosRaw || []).flatMap((b) => bioSentences(b)),
    // 调用方只交句子、不交整条签名时同样算占用（复审 2026-12-18 P1：只读 biosRaw 的话，
    // exclude.sentences 这条通道等于没有，界面若只传 sentences 就漏了）
    ...(Array.isArray(exclude.sentences) ? exclude.sentences : []),
  ]);

  /** 候选签名是否跟已用过的句子撞车（strict 档专用；短于 8 字的句子不算） */
  const sharesSentence = (bio) => bioSentences(bio).some((x) => usedSentences.has(x));

  // 只有名字或签名空的人才需要新人设
  const needCount = list.filter((s) => !s.name || !s.bio).length;
  const filled = { name: 0, username: 0, bio: 0 };
  let industry = '';
  let source = 'none';
  let error = '';
  let pool = [];

  if (needCount > 0) {
    // 把已占用的值一起带给生成侧：AI prompt 里避开、内置词库直接跳过（loose 不管名字/签名）
    const genExclude = {
      names: level === 'loose' ? [] : [...usedNames],
      usernames: [...usedUsernames],
      bios: level === 'strict' ? [...usedBios] : [],
      // 生成侧也要知道「哪些句子已经用掉了」：内置词库靠它只挑没用过的句子拼签名，
      // AI 侧 absorb 靠它拒掉共用句子的候选（只在 strict 档传，standard / loose 不查句子）
      sentences: level === 'strict' ? [...usedSentences] : [],
    };
    // 候选要留余量：跨库去重后撞库是常态（词库同一行业来回就那几句），
    // 只按需求数出候选，撞掉一条就补不上，shortage 直接堆起来（2026-12-18 真机 + 单测都撞到）。
    // 候选要留余量：跨库去重后撞库是常态（词库同一行业来回就那几句），
    // 只按需求数出候选，撞掉一条就补不上，shortage 直接堆起来（2026-12-18 真机 + 单测都撞到）。
    // 复审 P1-3：needCount 接近 50 时 `needCount + 4` 被 50 顶成 0 余量 → 取两个口径里大的那个。
    const res = await generateProfiles({
      ...opts,
      count: Math.min(50, Math.max(needCount + 4, needCount * 2)),
      exclude: genExclude,
    });
    industry = res.industry || '';
    source = res.source || '';
    error = res.error || '';
    pool = Array.isArray(res.personas) ? res.personas : [];
  }

  // 候选能不能写进这个格子：只比对「本次真的要写」的字段，用户已填好的字段不参与
  const accepts = (s, p) => {
    if (!s.name) {
      if (!nameKey(p.name)) return false;
      if (level !== 'loose' && usedNames.has(nameKey(p.name))) return false;
    }
    if (!s.bio) {
      const fp = bioFingerprint(p.bio);
      if (!fp) return false;
      // strict：整条指纹撞了换下一个；指纹不同但共用句子的也换（standard / loose 不查句子）
      if (level === 'strict' && (usedBios.has(fp) || sharesSentence(p.bio))) return false;
    }
    return true;
  };

  let pi = 0; // 候选游标：撞库的候选直接跳过，换下一个
  let usedPersonas = 0; // 真正分到人设的格子数（算 shortage 用）
  for (const s of list) {
    const needPersona = !s.name || !s.bio;
    if (needPersona) {
      let p = null;
      while (pi < pool.length) {
        const cand = pool[pi];
        pi += 1;
        if (accepts(s, cand)) {
          p = cand;
          break;
        }
      }
      if (!p) continue; // 人设不够 / 全被避让掉，这个格子留空，界面提示重试
      usedPersonas += 1;
      const hadName = !!s.name;
      if (!s.name) {
        s.name = p.name;
        filled.name += 1;
        usedNames.add(nameKey(s.name));
      }
      if (!s.bio) {
        s.bio = p.bio;
        filled.bio += 1;
        usedBios.add(bioFingerprint(s.bio));
        // 通过之后立刻占位：同一次 fillProfiles 里的后面几个格子也不许再用这些句子
        for (const x of bioSentences(s.bio)) usedSentences.add(x);
      }
      // look/age 等只用于出头像，用户已有的字段不受影响
      s.look = p.look || '';
      s.age = Number(p.age) || 0;
      s.gender = p.gender || '';
      s.personaType = p.personaType || '';
      s.city = p.city || '';
      if (!s.username) {
        // 名字是用户自己定的就从名字派生 —— 否则会出「Lisa Wong / chenlifeng88」这种对不上的组合
        s.username = claim(hadName ? s.name : p.username || s.name);
        filled.username += 1;
      }
    } else if (!s.username) {
      // 名字和签名都定好了，只是缺用户名 —— 从名字派生，不占人设名额
      s.username = claim(s.name);
      filled.username += 1;
    }
  }

  const shortage = Math.max(0, needCount - usedPersonas);
  return {
    ok: true,
    industry,
    source,
    error,
    slots: list,
    filled,
    shortage,
    ...(shortage ? { reason: `还差 ${shortage} 条人设没生成出来，再点一次生成即可` } : {}),
  };
}

export default {
  PERSONAS,
  INDUSTRY_PRESETS,
  classifyIndustry,
  generateProfiles,
  presetProfiles,
  validateBio,
  normalizeUsername,
  bioFingerprint,
  bioSentences,
  fillProfiles,
};
