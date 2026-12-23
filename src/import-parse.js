/**
 * 账号文件解析 —— 全项目唯一一份（界面导入 `accounts:import` 用它，单测也测它）。
 *
 * 为什么重写（2026-12-03 老板提问「万一有的用户不小心没注意 导入的格式不一样，是不是又同样报错」）：
 *   旧实现是「正则里列一串分隔符，一行一行各猜各的」—— `----`、竖线、半角逗号、Tab 四种能读，
 *   全角逗号（中文输入法打的 `，`）、冒号、分号、空格、单横线一律切成 1 段 → 整份文件 0 行 →
 *   只报一句「文件里没解析出账号（第一列用户名、第二列密码）」，用户根本不知道自己哪儿错了。
 *   实测见 .snapshot/probe-import-formats.mjs。
 *
 * 新规则（三条）：
 *   1. **先看整个文件，再决定用哪种分隔符**，不是一行一行各猜各的（同一份文件里的切法必须一致）；
 *   2. **按内容认领字段**：邮箱长得就像邮箱（`xx@yy.zz`）、`gb` 这种两个字母是地区、
 *      剩下第一段是用户名、第二段是密码 —— 所以分隔符用什么其实不敏感；
 *   3. **解析不出就明确说是哪一行、为什么**（issues 带回行号 + 原文 + 原因），
 *      让界面能「只在有疑问时」弹窗，而不是每次都拦人确认。
 *
 * @param {string} raw  文件全文
 * @returns {{
 *   ok: boolean,
 *   rows: Array<{username:string,password:string,email:string,emailPassword:string,totpSecret:string,region:string,line:number}>,
 *   issues: Array<{line:number,text:string,reason:string,blocking:boolean}>,
 *   meta: {total:number,parsed:number,failed:number,splitter:string,uneven:boolean,colCounts:number[]},
 *   message: string
 * }}
 */

/** 邮箱：`xx@yy.zz`（够宽松，只要像邮箱就算） */
const EMAIL = /^[^\s@]+@[^\s@]+\.[A-Za-z]{2,}$/;
/** 国家/地区码：两个字母（gb、us、my、id…） */
const REGION = /^[A-Za-z]{2}$/;
/** base32 形状的 2FA 密钥（A-Z2-7，≥16 位）—— 用来认出被塞错格子的 totp。
 *  只认大写：密钥惯例全大写，这样纯小写的邮箱密码不会被误判成密钥。 */
const BASE32 = /^[A-Z2-7]{16,}$/;
/** 表头行：第一格是列名就不当数据（`用户名----密码` 这种标题行） */
const HEADER = /^(用户名|账号|账户|帐号|user|username|account|账号密码|邮箱|email|e-mail|password|密码|备注|region|地区|totp|2fa)$/i;

/**
 * 候选分隔符，**按优先级从强到弱**。
 * 规则：哪个候选能让 ≥60% 的行切出 ≥2 段，就用它，后面的不再看。
 * 单横线和「混合」放在最后 —— 它们几乎总能命中，但不能抢在结构化的分隔符前面。
 */
export const SPLITTERS = [
  { re: /[-–—─⎯]{3,}/, label: '长横线（如 ----）' },
  { re: /\t+/, label: '制表符（从表格复制）' },
  // 竖线**不能**写成 `+`：表格导出的空列就是「连着的几个竖线」，`a|b||||密钥|gb`
  // 的 `||||` 一旦被当成一个分隔符，中间的空列全部人间蒸发，密钥从第 6 格窜到第 3 格，
  // 撞上「第 3 格必须是邮箱」的检查 —— 老板 2026-12-13 那 18 行就是这么被整行拦掉的。
  { re: /[|｜]/, label: '竖线' },
  { re: /[,，]+/, label: '逗号' },
  { re: /[:：]+/, label: '冒号' },
  { re: /[;；]+/, label: '分号' },
  { re: /\\/, label: '反斜线' },
  { re: /[-–—]{2}/, label: '双横线' },
  { re: /[-–—]/, label: '单横线' },
  { re: /[ \u3000]{2,}/, label: '连续空格' },
  // 同上：竖线单切（保留空列），其余分隔符仍按连续算（制表符/空格连续是缩进，不该切出空列）
  { re: /[-–—─⎯]+|[\t,，;；:：\\\/]+|[|｜]|[ \u3000]+/, label: '混合（自动判断）' },
];

/** 切一行；中间的空段要保留（`a｜b｜｜｜｜gb` 的空列一旦被吞掉，后面的 gb 就会串到邮箱那格） */
function splitLine(text, re) {
  const parts = String(text).split(re).map((s) => s.trim());
  while (parts.length && parts[parts.length - 1] === '') parts.pop();
  return parts;
}

/** 这组切法算不算「切开了」：至少 2 段，且第一段非空 */
function isSplit(parts) {
  return parts.length >= 2 && parts[0] !== '';
}

/**
 * 把切出来的段按内容认领成字段。
 * @returns {{header?:true, username?:string, password?:string, email?:string, emailPassword?:string, totpSecret?:string, region?:string, cols?:number}}
 */
function claim(parts) {
  if (parts.length >= 2 && HEADER.test(parts[0])) return { header: true };

  const p = parts.map((s) => String(s == null ? '' : s).trim());
  let username = p[0] || '';
  let password = p[1] || '';
  let email = '';
  let emailPassword = '';
  let totp = '';
  let region = '';

  // ① 先找邮箱做锚点（从第 3 格开始找：前两格固定是用户名和密码）
  const emailIdx = p.findIndex((s, i) => i >= 2 && EMAIL.test(s));

  if (emailIdx > 0) {
    email = p[emailIdx];
    emailPassword = p[emailIdx + 1] || '';
    // 邮箱之后的剩余段：两个字母的当地区，长串的（≥16 位）当 2FA 密钥
    for (const s of p.slice(emailIdx + 2)) {
      if (!s) continue;
      if (!region && REGION.test(s)) region = s.toLowerCase();
      else if (!totp && s.length >= 16) totp = s;
    }
  } else {
    // ② 没有邮箱锚点 → 老老实实按位置读（`用户名｜密码｜邮箱｜邮箱密码｜2FA｜地区`）
    email = p[2] || '';
    emailPassword = p[3] || '';
    totp = p[4] || '';
    region = p[5] || '';
  }

  // ③ 两个字母的绝不是 2FA 密钥：`用户名｜密码｜邮箱｜邮箱密码｜gb` 的第 5 格是地区
  //    （2026-12-02 的旧逻辑；不修的话登录时会拿 gb 去生成验证码，必然失败）
  if (!region && REGION.test(totp)) {
    region = totp.toLowerCase();
    totp = '';
  }
  // ④ 只有 3 格且第 3 格是 `gb`：那是地区，不是邮箱
  if (email && !EMAIL.test(email) && REGION.test(email) && !region) {
    region = email.toLowerCase();
    email = '';
  }
  /**
   * ⑤ 第 3 格其实是地区时，第 4 格被当成「邮箱密码」了 —— 但 32 位 base32 长串分明是 2FA 密钥。
   * 2026-12-12：老板给的 12 个 TK 号是 `用户名｜密码｜地区｜2FA密钥` 这个四列形状，
   * 旧逻辑把密钥塞进 emailPassword、totpSecret 留空 → 登录页要验证码时算不出来，只能人工接手。
   * 判据只认 base32 字符集（A-Z2-7）且 ≥16 位，普通邮箱密码（含 #/符号/小写混杂）不会误伤。
   */
  if (!email && !totp && BASE32.test(emailPassword)) {
    totp = emailPassword;
    emailPassword = '';
  }

  return { username, password, email, emailPassword, totpSecret: totp, region, cols: p.length };
}

export function parseAccountText(raw) {
  const text = String(raw || '').replace(/^\uFEFF/, '');
  const lines = [];
  text.split(/\r?\n/).forEach((line, i) => {
    const t = line.replace(/[\uFEFF\u200B]/g, '').trim();
    if (!t) return;                       // 空行
    if (/^[#/]/.test(t)) return;           // 注释行
    lines.push({ no: i + 1, text: t });
  });

  const meta = { total: lines.length, parsed: 0, failed: 0, splitter: '', uneven: false, colCounts: [] };
  if (!lines.length) {
    return { ok: false, rows: [], issues: [], meta, message: '文件里没有任何内容（空文件或全是注释行）' };
  }

  // ① 选分隔符：先看整个文件，谁能让最多的行切出 ≥2 段就用谁
  let chosen = null;
  for (const s of SPLITTERS) {
    const hit = lines.filter((l) => isSplit(splitLine(l.text, s.re))).length;
    if (hit / lines.length >= 0.6) { chosen = { ...s, hit }; break; }
  }
  if (!chosen) {
    // 全都不达标（比如每行写法都不一样）→ 取命中率最高的那个兜底
    let best = null;
    for (const s of SPLITTERS) {
      const hit = lines.filter((l) => isSplit(splitLine(l.text, s.re))).length;
      if (hit > 0 && (!best || hit > best.hit)) best = { ...s, hit };
    }
    chosen = best;
  }
  meta.splitter = chosen ? chosen.label : '';

  const rows = [];
  const issues = [];
  const colTally = new Map();

  for (const l of lines) {
    const parts = chosen ? splitLine(l.text, chosen.re) : [l.text];
    if (!isSplit(parts)) {
      issues.push({
        line: l.no,
        text: l.text,
        reason: `切不出用户名和密码（只切出 ${parts.length} 段）`,
        blocking: true,
      });
      continue;
    }
    const f = claim(parts);
    if (f.header) continue;               // 表头行，静默跳过
    if (!f.username) {
      issues.push({ line: l.no, text: l.text, reason: '第一段（用户名）是空的', blocking: true });
      continue;
    }
    if (!f.password) {
      issues.push({ line: l.no, text: l.text, reason: '第二段（密码）是空的 —— 是不是多打了个分隔符？', blocking: true });
      continue;
    }
    if (f.cols > 6) {
      // 段数过多最常见的成因：密码里本身带了分隔符（比如密码是 `ab----cd`）
      issues.push({
        line: l.no,
        text: l.text,
        reason: `切成了 ${f.cols} 段（最多只认 6 段）—— 密码里是不是带了这个分隔符？`,
        blocking: true,
      });
      continue;
    }
    if (f.email && !EMAIL.test(f.email)) {
      // 第 3 格既不是邮箱、也不是地区码 —— 十有八九是密码里带了分隔符，把密码切断了。
      // 这种**必须拦**：悄悄导进去的话，密码是错的，登录时百思不得其解。
      issues.push({
        line: l.no,
        text: l.text,
        reason: `第 3 格「${f.email.slice(0, 24)}」既不像邮箱也不是地区码 —— 密码里是不是带了这个分隔符？`,
        blocking: true,
      });
      continue;
    }
    colTally.set(f.cols, (colTally.get(f.cols) || 0) + 1);
    rows.push({
      line: l.no,
      username: f.username,
      password: f.password,
      email: f.email || '',
      emailPassword: f.emailPassword || '',
      totpSecret: f.totpSecret || '',
      region: f.region || '',
    });
  }

  meta.parsed = rows.length;
  meta.failed = issues.filter((i) => i.blocking).length;
  meta.colCounts = [...colTally.keys()].sort((a, b) => a - b);
  // 列数不一致（前几行 5 列、后几行 2 列）：不算错，但要让界面提示一句
  meta.uneven = meta.colCounts.length > 1;

  if (!rows.length) {
    const why = issues.length
      ? `读了 ${lines.length} 行，一行都没解析出来。第一行长这样：${issues[0].text.slice(0, 60)}`
      : '文件里没有可用的账号行';
    return { ok: false, rows, issues, meta, message: why };
  }

  return { ok: true, rows, issues, meta, message: '' };
}
