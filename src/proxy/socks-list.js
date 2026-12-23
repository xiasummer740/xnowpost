/**
 * SK5（SOCKS5）代理清单解析 —— 一次粘贴一堆，自动识别成 N 条节点。
 *
 * 为什么要有这一层（2026-11-20 用户口径）：
 *   「之前一直都是用一个节点，跑那么多环境不是很安全……我只需要复制粘贴所有的 SK5，
 *     你自动识别有多少条，比方说 10 条，然后我选择 10 个环境，确认后自动帮我分配到指定环境里」
 *   卖家的格式五花八门，小白直接粘过来不可能自己整理，所以这里把常见写法全吃掉。
 *
 * 支持的写法（每行一条，空行/注释行自动跳过）：
 *   socks5://user:pass@host:port        socks5h://host:port（无认证）
 *   host:port:user:pass                 ← 卖家最常见的 4 段冒号格式
 *   user:pass:host:port                 ← 顺序反过来也认（看哪一边像地址）
 *   host:port@user:pass                 host:port（无认证）
 *   user:pass@host:port                 host,port,user,pass（逗号/制表符/空格分隔）
 *   host:port                           行尾可带 |美国|、#备注、(备注) 这类元信息
 *
 * 纯函数，单测 tests/unit/proxy-socks-list.test.js。
 */

// 地址形态：IPv4 / [IPv6] / localhost / 含点的域名。
// ⚠️ 裸十六进制串（`abcd`、`deadbeef`）**不算**地址 —— 否则 `账号:密码:地址:端口`
//    里的账号会被误判成主机，凭据整条丢掉、静默变成免认证连接。
const HOSTLIKE = /^(\d{1,3}(?:\.\d{1,3}){3}|\[[0-9a-fA-F:]+\]|localhost|[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?)+)$/;

function cleanHost(h) {
  return String(h || '').trim().replace(/^\[|\]$/g, '');
}

/** 密码里带裸 `%` 时 decodeURIComponent 会抛，坏一个字符不该让整段清单崩 */
function safeDecode(s) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** 地址是否像主机名/IP（用来区分 4 段格式里哪两段是地址） */
export function looksLikeHost(v) {
  const s = cleanHost(v);
  if (!s) return false;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(s)) {
    return s.split('.').every((n) => Number(n) >= 0 && Number(n) <= 255);
  }
  return HOSTLIKE.test(s);
}

export function validPort(v) {
  const n = Number(String(v || '').trim());
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : 0;
}

/** 去掉行尾元信息：`#备注` / `(住宅)` / `（美国）`。竖线不在这里剥——它同时是分隔符，见 parseFields。 */
function stripMeta(line) {
  return String(line || '')
    .replace(/\s*#.*$/, '')
    .replace(/\s*[（(][^（()）]*[)）]\s*$/, '')
    .replace(/^\s+|\s+$/g, '');
}

/**
 * 行尾到期日（2026-12-12 老板：「SK5 添加的时候能不能直接可以设置好到期时间」）。
 *
 * 认这些写法，都当**到期日**而不是备注（粘清单时一次带进来，不用事后逐条点）：
 *   host:port:user:pass:2027-03-15
 *   host:port:user:pass 2027/03/15
 *   host:port:user:pass#2027.03.15
 *   host:port:user:pass|2027-03-15
 * 不认不带年的 `03-15` —— 跨年猜错比不填更糟。
 */
const EXPIRY_RE = /(?:^|[\s:：|｜#,(（[])(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})(?=$|[\s:：|｜#,)）\]])/;

/** 从一行里取到期日（`YYYY-MM-DD`，取不到返回空串） */
export function pickExpiry(line) {
  const m = String(line || '').match(EXPIRY_RE);
  if (!m) return '';
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return '';
  return `${m[1]}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/**
 * 把到期日那一段从行里摘掉**再解析凭据**。
 * 不摘的话 `2027-03-15` 会被当成第 5/6 段账号密码，或者被横杠兜底切成 `2027 03 15`，
 * 把真正的密码挤掉 —— 出口直接变成免认证直连。
 */
function stripExpiry(line) {
  const s = String(line || '');
  const m = s.match(EXPIRY_RE);
  if (!m) return s;
  return `${s.slice(0, m.index)} ${s.slice(m.index + m[0].length)}`;
}

/**
 * 一行 → 段数组。**分隔符无关**：空格 / 制表符 / 逗号 / 分号 / 竖线 / 斜杠 /
 * 反斜杠 / 等号 / 顿号（半角全角都算）一律当分隔符；
 * 冒号（半角全角）保留为字段内分隔，两侧空格先贴紧（`1.2.3.4 : 1080` ≡ `1.2.3.4:1080`）。
 */
function segments(line) {
  return String(line || '')
    .replace(/\s*[:：]\s*/g, ':')
    .split(/[\s,;|｜/\\=，；、]+/)
    .filter(Boolean)
    .flatMap((chunk) => chunk.split(':'))
    .filter(Boolean);
}

/** 地址锚点：找紧挨着的一对（像地址, 像端口）。`地址:端口:账号:密码` 与 `账号:密码:地址:端口` 都靠它定位。 */
function pickAnchor(segs) {
  for (let i = 0; i < segs.length - 1; i++) {
    const host = cleanHost(segs[i]);
    const port = validPort(segs[i + 1]);
    if (port && looksLikeHost(host)) return { i, host, port };
  }
  return null;
}

/**
 * 一行最常见形态的兜底：不认分隔符，靠地址锚点定位，锚点之外的段按顺序当账号/密码。
 * **有凭据就一定带上** —— 绝不因为「看着像免认证」把账号密码丢掉，那是直连出去，不是更安全。
 */
function parseFields(line) {
  const body = stripMeta(line);

  // 竖线歧义：`1.2.3.4:1080|美国` 是行尾备注，`1.2.3.4|1080|u|p` 是分隔符。
  // 判据：竖线后不足两段就当备注剥掉。
  let text = body;
  if (/[|｜]/.test(body)) {
    const tailSegs = body.split(/[|｜]/).slice(1).flatMap((t) => segments(t));
    if (tailSegs.length < 2) text = body.split(/[|｜]/)[0];
  }

  let segs = segments(text);
  let anchor = pickAnchor(segs);

  // 横杠分隔（`ip-port-u-p`）兜底：只有主分隔符没认出锚点时才试，
  // 否则会把含横杠的域名 `proxy-host.com` 切坏。
  if (!anchor && /-/.test(text)) {
    const alt = segments(text.replace(/-/g, ' '));
    if (alt.length > segs.length) {
      segs = alt;
      anchor = pickAnchor(segs);
    }
  }
  if (!anchor) return null;

  const rest = segs
    .filter((_, i) => i !== anchor.i && i !== anchor.i + 1)
    .filter((s) => /^[!-~]+$/.test(s)); // 中文/全角备注不算凭据

  return { host: anchor.host, port: anchor.port, user: rest[0] || '', pass: rest[1] || '' };
}

/** 单行 → node（解析不出来返回 {error}） */
export function parseSocksLine(input) {
  const raw = String(input || '').trim();
  if (!raw) return { error: '空行' };
  // 到期日先摘掉，别让它混进账号密码（见 stripExpiry 注释）
  const original = stripExpiry(raw);

  // ① URI 形态
  const m = original.match(/^([a-z0-9]+):\/\//i);
  if (m) {
    const scheme = m[1].toLowerCase();
    if (!['socks5', 'socks5h', 'socks', 'sk5'].includes(scheme)) {
      return { error: `不是 SK5 链接（${scheme}://）` };
    }
    const body = stripMeta(original.slice(scheme.length + 3));
    const at = body.lastIndexOf('@');
    let user = '';
    let pass = '';
    if (at >= 0) {
      const cred = body.slice(0, at);
      const ci = cred.indexOf(':');
      user = safeDecode(ci < 0 ? cred : cred.slice(0, ci));
      pass = ci < 0 ? '' : safeDecode(cred.slice(ci + 1));
    }
    const hp = parseFields(at >= 0 ? body.slice(at + 1) : body);
    if (!hp) return { error: '地址/端口看不懂' };
    return { host: hp.host, port: hp.port, user: user || hp.user || '', pass: pass || hp.pass || '' };
  }

  // ② `地址:端口@账号:密码` / `账号:密码@地址:端口`（`@` 两侧带空格也认）
  const atForm = original.match(/^([^@]+?)\s*@\s*([^@]+)$/);
  if (atForm && !/:\/\//.test(original)) {
    const left = parseFields(atForm[1]);
    const right = parseFields(atForm[2]);
    const hp = left || right;
    const cred = (left ? atForm[2] : atForm[1]).trim();
    if (hp) {
      const ci = cred.indexOf(':');
      return {
        host: hp.host,
        port: hp.port,
        user: safeDecode(ci < 0 ? cred : cred.slice(0, ci)),
        pass: ci < 0 ? '' : safeDecode(cred.slice(ci + 1)),
      };
    }
  }

  // ③ 其余一律交给「地址锚点」：中间是冒号/空格/逗号/竖线/斜杠/等号/全角标点都不影响
  const fields = parseFields(original);
  if (fields) return fields;

  return { error: '看不懂这一行' };
}

/** xray 的 socks 出站配置 */
export function nodeOutbound(node, tag = 'proxy') {
  const n = node || {};
  return {
    tag,
    protocol: 'socks',
    settings: {
      servers: [
        {
          address: n.host || n.address,
          port: Number(n.port),
          ...(n.user ? { users: [{ user: String(n.user), pass: String(n.pass || '') }] } : {}),
        },
      ],
    },
    streamSettings: { network: 'tcp' },
  };
}

/** 界面展示用：`1.2.3.4:1080 · 有认证(u***)`，绝不回显密码 */
export function describeSocks(node) {
  if (!node) return '空';
  const host = `${node.host || node.address || '?'}:${node.port || '?'}`;
  if (!node.user) return `${host} · 免认证`;
  const u = String(node.user);
  const masked = u.length <= 2 ? `${u[0] || ''}*` : `${u[0]}${'*'.repeat(Math.min(3, u.length - 2))}${u[u.length - 1]}`;
  return `${host} · 有认证(${masked})`;
}

/**
 * 整段文本 → 节点清单。
 * @returns {{ok:boolean, count:number, nodes:Array, rejected:Array<{line:number,text:string,reason:string}>}}
 */
export function parseSocksList(text) {
  const lines = String(text || '').split(/\r?\n/);
  const nodes = [];
  const rejected = [];
  const seen = new Set();
  lines.forEach((raw, i) => {
    const t = String(raw || '').trim();
    if (!t || /^#/.test(t) || /^\/\//.test(t)) return;
    const r = parseSocksLine(t);
    if (r.error) {
      rejected.push({ line: i + 1, text: t.slice(0, 120), reason: r.error });
      return;
    }
    const key = `${r.host}:${r.port}:${r.user || ''}`.toLowerCase();
    if (seen.has(key)) {
      rejected.push({ line: i + 1, text: t.slice(0, 120), reason: '重复（同地址同账号）' });
      return;
    }
    seen.add(key);
    nodes.push({
      index: nodes.length,
      protocol: 'socks5',
      host: r.host,
      port: r.port,
      user: r.user || '',
      pass: r.pass || '',
      raw: t,
      // 粘进来时行尾带的到期日（2026-12-12），交给 mergeNodes/saveNodes 原样落盘
      expiresAt: pickExpiry(t),
      describe: describeSocks(r),
    });
  });
  return { ok: nodes.length > 0, count: nodes.length, nodes, rejected };
}

/** 存盘前把密码留在文件里（要给内核用），但返回给界面的一律脱敏 */
export function publicNode(node) {
  const n = node || {};
  return {
    index: n.index,
    protocol: 'socks5',
    host: n.host,
    port: n.port,
    user: n.user || '',
    hasAuth: !!n.user,
    describe: describeSocks(n),
    // 到期日（YYYY-MM-DD 或空串）。界面自己算剩余天数 —— 主进程不替界面做"今天几号"这种判断，
    // 否则跨零点/时区会各说一套。
    expiresAt: String(n.expiresAt || ''),
  };
}

export default { parseSocksLine, parseSocksList, nodeOutbound, describeSocks, publicNode, looksLikeHost, validPort };
