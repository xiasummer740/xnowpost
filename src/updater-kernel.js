/**
 * 自动更新装不上的判定逻辑（纯函数，单测 tests/unit/updater-kernel.test.js）。
 *
 * 背景（2026-12-25 A 机 166 → 176 在线升级失败）：
 *   1.13.176 已经完整下载到 `%LOCALAPPDATA%\xnowpost-updater\pending\`（239 MB，sha512 与 latest.yml 一致），
 *   点「立即安装」后应用退出又起来，版本还是 166；安装目录里所有文件时间戳仍停在 166 那天。
 *   真凶是内核 XNOWPostCore.exe —— 它是 detached 起的长驻进程，占着 `resources\kernel\python\` 里的
 *   python.exe / dll。NSIS 静默安装覆盖不了被占用的文件，就整包回滚，而静默模式不弹任何错误。
 *   这里把「哪些进程该在安装前结束」「上次下载的版本到底装上没」抽成纯函数，便于复跑验证。
 */

/** Windows 路径统一成小写 + 单反斜杠，用于前缀比较 */
function normPath(p) {
  return String(p || '').trim().replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
}

/**
 * 从 PowerShell 的 `pid|ExecutablePath` 输出里挑出「安装目录内」的进程号。
 * 只认安装目录内的路径：用户别处装的 python（跑脚本、别的工具）绝不能杀。
 *
 * @param {string} stdout  Get-CimInstance 输出，每行 `1234|C:\...\XNOWPostCore.exe`
 * @param {string} installDir 安装目录（含 XNOWPost.exe 的目录）
 * @returns {number[]} 去重升序的 pid
 */
export function pickKernelPids(stdout, installDir) {
  const dir = normPath(installDir);
  const out = new Set();
  for (const line of String(stdout || '').split(/\r?\n/)) {
    const s = line.trim();
    if (!s) continue;
    const i = s.indexOf('|');
    if (i <= 0) continue;
    const pid = Number(s.slice(0, i));
    const exe = normPath(s.slice(i + 1));
    if (!Number.isInteger(pid) || pid <= 0) continue;
    // 拿不到可执行路径的（权限不足）不动：杀错进程比装不上更糟
    if (!exe) continue;
    if (!dir) continue;
    if (exe === dir || exe.startsWith(dir + '\\')) out.add(pid);
  }
  return [...out].sort((a, b) => a - b);
}

/**
 * 版本号逐段比较（数字段），忽略前导 v 与非数字后缀。
 * @returns {number} a>b 返回 1，相等 0，a<b 返回 -1
 */
export function compareVersion(a, b) {
  const parse = (v) => {
    const raw = String(v || '').trim().replace(/^v/i, '');
    const parts = [];
    for (const seg of raw.split('.')) {
      const m = /^(\d+)/.exec(seg);
      if (!m) break;
      parts.push(Number(m[1]));
      // '176-beta' 这种带预发布后缀的段：收录 176 之后就停，
      // 否则 '1.13.176-beta.2' 会被当成 1.13.176.2 而「大于」正式版 1.13.176。
      if (seg !== m[1]) break;
    }
    return parts;
  };
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x > y) return 1;
    if (x < y) return -1;
  }
  return 0;
}

/**
 * 「上次下载了 vX 但现在的版本还是 vY」= 上次安装没成功，返回一句给人看的提示；否则 null。
 * 这句话会进应用日志和「关于」弹窗，是用户唯一能看到的失败线索。
 */
export function pendingInstallWarning(downloadedVersion, currentVersion) {
  const d = String(downloadedVersion || '').trim();
  const c = String(currentVersion || '').trim();
  if (!d) return null;
  if (!c) return `上次下载的 v${d} 没确认装上，建议再点一次「立即安装」`;
  if (compareVersion(d, c) <= 0) return null;
  return `上次下载的 v${d} 没装上（现在还是 v${c}）：安装前没关掉内核进程 / 文件被占用会让安装器整包回滚`;
}

/**
 * 解析「已下载待安装」的记录文件内容。
 * 必须去掉 BOM —— 2026-12-25 B 机实测：PowerShell 的 `Set-Content -Encoding utf8`
 * 写出来的就是带 BOM 的，`JSON.parse` 遇 BOM 直接抛，于是自检静默失效
 * （日志里一条警告都没有，等于这功能没做）。这里统一兜住，坏的当没有。
 *
 * @param {string} raw 文件原文
 * @returns {{version: string, at?: string}|null}
 */
export function parsePendingRecord(raw) {
  const text = String(raw || '').replace(/^\uFEFF/, '').trim();
  if (!text) return null;
  try {
    const o = JSON.parse(text);
    if (!o || typeof o !== 'object') return null;
    const version = String(o.version || '').trim();
    if (!version) return null;
    return { version, at: o.at ? String(o.at) : '' };
  } catch (_) {
    return null;
  }
}
