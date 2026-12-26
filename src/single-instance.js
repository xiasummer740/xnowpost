/**
 * 单实例锁的判定（2026-12-24 虚拟机 B「双击 XNOWPost 没反应」事故）。
 *
 * 事故链（取证：launch.log + tasklist + 进程启动时间）：
 *   1. 2026-12-23 19:48 一个静默安装器（`XNOWPost-Setup-1.13.157.exe /S`）经 vmtoolsd 在服务会话
 *      （session 0）里跑起来并挂住；它拉起的 XNOWPost 主进程 pid=4244 也在 session 0，
 *      SESSIONNAME=Services —— 窗口句柄有、但老板桌面（Console，session 1）根本看不见。
 *   2. 老板 12-24 14:48 / 14:49 / 15:56 三次双击桌面图标，新进程都在 Console 会话，
 *      `app.requestSingleInstanceLock()` 拿不到锁 → 只写一行 launch.log 就静默退出 → 「没反应」。
 *   3. 旧代码里服务会话抢到锁的实例只记一条警告就继续常驻；被拒的实例也没有任何自愈动作。
 *
 * 这里只做纯判定（可单测）；tasklist / taskkill / app.relaunch 这些动作在 electron/main.js。
 * 判据刻意保守：读不到自己会话名时只按老路退出，绝不误杀可见实例。
 */

/**
 * 清场后还剩不可见实例时，要不要再弹一次 UAC 提权清理。
 * 2026-12-24 虚拟机 B 实测：桌面双击拿到的令牌是 UAC 过滤过的（普通权限），而残留实例可能是
 * 管理员/服务宿主拉起的（高完整性），普通权限 taskkill 直接「拒绝访问」——这时只有提权能清。
 * 但提权会弹一个没人应答就**悬挂在桌面上**的 UAC 框，所以**开机自启那条路一律不弹**：
 * 登录瞬间没人守在那儿点，弹出来只会把桌面卡住。
 */
export function shouldEscalate({ left = [], autoStart = false } = {}) {
  return !autoStart && Array.isArray(left) && left.length > 0;
}

/** 把 `tasklist /FO CSV /NH` 的文本解析成进程行；提示行（无匹配）与脏行一律跳过 */
export function parseTasklistCsv(text) {
  const out = [];
  if (!text || typeof text !== 'string') return out;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line.startsWith('"')) continue;   // 提示行（"信息: 没有运行的任务…"）不以引号开头
    const cols = [];
    let cur = '';
    let inQ = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQ && line[i + 1] === '"') { cur += '"'; i++; } else { inQ = !inQ; }
      } else if (ch === ',' && !inQ) {
        cols.push(cur); cur = '';
      } else {
        cur += ch;
      }
    }
    cols.push(cur);
    if (cols.length < 4) continue;
    const pid = Number(cols[1]);
    if (!Number.isInteger(pid) || pid <= 0) continue;
    out.push({
      name: String(cols[0] || ''),
      pid,
      session: String(cols[2] || ''),
      sessionId: Number(cols[3]),
      mem: String(cols[4] || ''),
    });
  }
  return out;
}

/**
 * 现场里跑在服务会话（session 0）的 XNOWPost —— 也就是「窗口看不见、却可能持着单实例锁」的那些。
 * 判定与清场后复检共用一处，避免两处正则各写一遍漂移。
 */
export function hiddenHolders(procs, selfPid = 0) {
  return (Array.isArray(procs) ? procs : [])
    .filter((p) => p && p.pid !== selfPid && /^xnowpost(\.exe)?$/i.test(String(p.name || '')) && p.session === 'Services')
    .map((p) => p.pid);
}

/**
 * 单实例决策。
 * @param {object} p
 * @param {boolean} p.gotLock       app.requestSingleInstanceLock() 的返回值
 * @param {boolean} [p.isSelfcheck] --selfcheck / --selfcheck-region 放行
 * @param {number}  [p.selfPid]     当前进程 pid
 * @param {string}  [p.selfSession] 当前进程所在会话名（Console / Services / 读不到时为空）
 * @param {Array<{name:string,pid:number,session:string}>} [p.procs] tasklist 列出的进程
 * @param {boolean} [p.takeoverTried] 本进程是不是「接管后重启来的」（带 --si-takeover）：
 *        接管过一次仍拿不到锁就不再重启，返回 'giveup' 落日志退出，避免无限重启风暴。
 * @returns {{action:'run'|'leave'|'takeover'|'giveup'|'exit', kill:number[], reason:string}}
 */
export function decideSingleInstance({ gotLock, isSelfcheck = false, selfPid = 0, selfSession = '', procs = [], takeoverTried = false } = {}) {
  if (isSelfcheck) {
    return { action: 'run', kill: [], reason: '自检进程（--selfcheck）不参与单实例，放行' };
  }
  const me = String(selfSession || '');
  if (gotLock) {
    if (me === 'Services') {
      return { action: 'leave', kill: [], reason: '本实例跑在服务会话（session 0）：窗口桌面看不见，还会挡住双击 → 写日志后让出锁退出' };
    }
    return { action: 'run', kill: [], reason: '拿到锁，常驻运行' };
  }
  // 没拿到锁：只有「自己在可见的 Console 会话 + 现场确有跑在 Services 的 XNOWPost」才接管
  const hidden = hiddenHolders(procs, selfPid);
  if (me === 'Console' && hidden.length > 0) {
    if (takeoverTried) {
      return {
        action: 'giveup',
        kill: hidden,
        reason: `已接管过一次，仍被服务会话实例持锁（PID ${hidden.join('、')}）→ 不再重启，落日志退出`,
      };
    }
    return {
      action: 'takeover',
      kill: hidden,
      reason: `持锁的是看不见的服务会话实例（PID ${hidden.join('、')}），清掉后重新启动接管`,
    };
  }
  return { action: 'exit', kill: [], reason: '已有实例在跑（可见实例会把窗口拉回前台），本进程退出' };
}
