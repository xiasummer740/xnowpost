# 把环境窗口"停"到屏幕外：保持可见（IsIconic=false，鼠标事件照常能点），
# 但完全不影响用户操作（不挡屏幕、不抢焦点）。
#
# 为什么不用最小化：2026-10-23 真机 A/B 实测，最小化后 FoxProfile 的鼠标点击不生效
# （养号点「下一条」换不了片）。而移到屏幕外时窗口仍处于"正常显示"状态，
# 点击用的是页面内坐标（相对视口），跟窗口在屏幕上的位置无关，所以完全不受影响。
#
# 用法： powershell -NoProfile -File scripts\park-env.ps1 -Env INS03
#        powershell -NoProfile -File scripts\park-env.ps1 -All
#        powershell -NoProfile -File scripts\park-env.ps1 -All -Restore   # 移回屏幕
#
# ⚠️ 2026-11-15 踩坑：第一版还调了 `SetWindowLongPtr` 去隐藏任务栏按钮，
#    但 user32.dll 里**只有 SetWindowLongPtrA/W**，无后缀的名字不存在 →
#    P/Invoke 抛异常被 -ErrorAction SilentlyContinue 吞掉 → 整个函数提前退出，
#    `-All` 时永远返回 parked 0。现在只保留核心的 SetWindowPos（任务栏图标就留着，
#    它只是个小图标，不影响操作）。
#
# ⚠️ 2026-11-21 踩坑：SetWindowPos 的返回值是「这次调用有没有成功」，**不是
#    「窗口位置有没有改变」**。所以已经把窗口停到屏幕外之后，下一次调用照样返回
#    TRUE → `$done++` → 输出 `parked 1 window(s)` → 主进程 `main.js:7924` 认成
#    「真的挪了 1 个窗口」，每 20 秒刷一行
#    `🅿️ 后台模式看门狗：把 1 个窗口停到屏幕外`。
#    真机实测 2026-11-21 一天刷了 **242 行**，日志被这种假事件淹没。
#    修法：动之前先用 GetWindowRect 读当前位置，已经在目标位置就跳过（幂等）。
param(
  [string]$Env = '',
  [switch]$All,
  [switch]$Restore,
  # 2026-12-10 新增：只救「确实在屏幕外」的窗口。
  # 背景（老板：「我关了这个开关，窗口还是跑到左边看不到」）：
  # 主进程的看门狗原来在「后台模式关」时直接 return —— 于是任何上一轮被 park 过的窗口
  # （或者压根没走 openFoxPage、直接起 camoufox 的路径）永远没人拉回来。
  # 现在开关关着时也每 20 秒兜一次，但用这个开关约束成「只在屏幕外才动」：
  # 已经在屏幕内的窗口连前台都不抢，不会每 20 秒把老板正在用的窗口顶到前面。
  [switch]$OnlyIfParked,
  # 2026-12-11 新增：常驻跟随模式（秒）。
  # 真机逐帧实测的教训（YT01 采集，每 300ms 采一次窗口矩形）：
  #   6389ms 18,0,1006,728   ← 窗口一出现就在正中
  #   7243ms 0,0,1024,738    ← **内核按指纹 screen.avail 把窗口改回左上角满宽**
  #   11220ms 18,0,1006,728  ← 才被摆回来
  # 光靠 Node 侧每 500ms 起一个 powershell 追不动 —— 每次启动就要 1.5~2.5 秒
  # （Add-Type 编译 + CIM 查进程），追上去的时候老板早看见跳了。
  # 现在由**脚本自己**在里面循环：起一次，之后就 150ms 一轮地盯着，
  # 位置一被内核改回去立刻摆正，总耗时只有一个 powershell 启动的价钱。
  [int]$Watch = 0
)

# ⚠️ 2026-11-21 又踩一次：`Add-Type -MemberDefinition` **只接受成员定义，不能声明 struct**。
#    第一版把 `public struct RECT` 塞进 -MemberDefinition，配合 -ErrorAction SilentlyContinue，
#    编译失败被吞掉 → `New-Object ParkW.RECT` 报 Cannot find type，位置判断整段不执行，
#    于是又退回"每次都 parked 1"。现在改用 -TypeDefinition 写完整 C#（含命名空间），
#    并且**不再加 -ErrorAction SilentlyContinue**：这类编译错误必须当场炸出来。
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
namespace ParkW {
  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  public class U32 {
    [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
    // 2026-12-06 新增：恢复窗口时真正抢到前台（老板实测「窗口没前置，要手动点才到前面」）
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint attach, uint attachTo, bool fAttach);
    [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
    // 2026-12-11 诊断用：判断窗口到底是"最小化"、"隐藏"还是"位置在屏幕外"
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
    // 2026-12-11 修复用：restore 时必须知道**真实屏幕尺寸**才能判断窗口是不是真的在屏幕里
    [DllImport("user32.dll")] public static extern int GetSystemMetrics(int idx);
  }
  // 2026-12-10 新增：按 PID 枚举**全部**顶层窗口。
  // 事故（老板 12-10 报「测试不许弹桌面」）：原来只用 Process.MainWindowHandle，
  // 而它每个进程只给一个窗口。养号/发布时 camoufox 会再开一个窗口
  // （src/publisher/tiktok.js:511 打开的 tiktokstudio/upload），那个窗口从来不会被 park
  // → 藏了主窗口，第二个窗口照样弹在老板桌面上。
  // 现在改成 EnumWindows 全枚举，类名过滤 MozillaWindowClass（Firefox 内核的顶层窗口）。
  public class Wins {
    delegate bool EnumProc(IntPtr h, IntPtr l);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, System.Text.StringBuilder s, int n);

    // cls 传 null/空 = 不过滤类名（兜底用）
    public static IntPtr[] ForPid(uint pid, string cls) {
      var list = new System.Collections.Generic.List<IntPtr>();
      EnumWindows((h, l) => {
        uint p;
        GetWindowThreadProcessId(h, out p);
        if (p != pid) return true;
        if (!IsWindowVisible(h)) return true;
        if (!string.IsNullOrEmpty(cls)) {
          var sb = new System.Text.StringBuilder(256);
          GetClassName(h, sb, 256);
          if (sb.ToString() != cls) return true;
        }
        list.Add(h);
        return true;
      }, IntPtr.Zero);
      return list.ToArray();
    }
  }
}
'@

$SWP_NOSIZE = 0x0001
$SWP_NOZORDER = 0x0004
$SWP_NOACTIVATE = 0x0010
$SWP_SHOWWINDOW = 0x0040

# 屏幕外的目标坐标（-32000 是 Windows 允许的最小窗口坐标）
$PARK_X = -32000
# 「已经在屏幕外」的判定阈值：留 1000 的余量，避免多屏/DPI 缩放导致的边界抖动
$PARKED_IF_LEFT_AT_MOST = -31000
# 「已经在屏幕内」的判定阈值
$RESTORED_IF_LEFT_AT_LEAST = -1000

function Get-Targets {
  param([string]$envName, [bool]$all)
  $procs = Get-CimInstance Win32_Process -Filter "Name='camoufox.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -and $_.CommandLine -match 'camoufox_data\\' }
  if ($all) {
    return $procs | ForEach-Object {
      $n = if ($_.CommandLine -match 'camoufox_data\\([^\\"]+)') { $Matches[1] } else { '' }
      [pscustomobject]@{ Env = $n; Pid = $_.ProcessId }
    }
  }
  if (-not $envName) { return @() }
  $needle = 'camoufox_data\' + $envName
  return $procs | Where-Object { $_.CommandLine -like ('*' + $needle + '*') } |
    ForEach-Object { [pscustomobject]@{ Env = $envName; Pid = $_.ProcessId } }
}

# ── 跟随模式的外层循环（2026-12-11）────────────────────────────────────────
# $Watch -gt 0 时脚本自己在这里转圈，不再退出后由 Node 反复重启它：
# 起一次 powershell 要 1.5~2.5 秒（Add-Type 编译 + CIM 查进程），
# 而内核把窗口改回左上角只要几十毫秒 —— 追不上就必然被老板看见"跳"。
$watchEnd = if ($Watch -gt 0) { (Get-Date).AddSeconds($Watch) } else { $null }
$watchT0 = Get-Date
$round = 0
# 复审指出的坑：原来汇总/诊断输出挂在 `$round -eq 1` 上，但 watch 模式下第一轮
# 进程往往还没起来（走 continue），那一轮永远到不了这里 → 汇总一次都不打，
# 调用方 fox-window.js 靠 `moved N` 判断，于是 done 恒 false。
# 改成「第一个真正看到窗口的那一轮」报一次。
$announced = $false
$fgDone = $false
# 2026-12-11：跟随模式每轮都 `Get-CimInstance Win32_Process` 太慢（实测单次 1~2 秒，
# 真机复测窗口仍有 4.6 秒挂在左上角）。进程列表只在「还没有目标」或每 20 轮
# （≈3 秒）刷新一次，其余轮次直接用缓存 pid —— 一轮压到几十毫秒，才追得上内核改尺寸。
$cacheTargets = @()
$cacheAt = 0
do {
$round++
# 超时判断必须在**循环最开头**：中间的 `continue`（找不到进程时）会跳过循环尾部，
# 放在尾部就永远执行不到 —— 冒烟测试 `-Watch 2` 卡了 180 秒就是这么来的。
if ($null -ne $watchEnd -and (Get-Date) -ge $watchEnd) { break }

$targets = @()
if ($cacheTargets.Count -gt 0 -and -not $All.IsPresent -and $round -gt 1) {
  # 已有目标且还在跟随窗口期：直接用缓存的 pid，省掉 1~2 秒的进程枚举。
  # 每 20 轮（≈3 秒）刷新一次，防止浏览器重启换了 pid 之后一直盯旧句柄。
  if ($round -eq 2 -or ($round % 20) -eq 0) {
    $fresh = @(Get-Targets -envName $Env -all $false)
    if ($fresh.Count -gt 0) { $cacheTargets = $fresh }
  }
  $targets = $cacheTargets
} else {
  $targets = @(Get-Targets -envName $Env -all $All.IsPresent)
  $cacheTargets = $targets
}
# 2026-12-11 诊断：老板报「YT01 采集时浏览器窗口始终不出现」。
# 光看 "restored N" 分不清是「没找到进程」还是「找到了但窗口句柄是 0」，
# 这里把每个候选进程和它被枚举到的窗口数一起打出来，日志里能直接看出卡在哪一步。
if ($targets.Count -eq 0) {
  if ($Watch -gt 0) {
    # 跟随模式：采集刚点下去，camoufox 进程还没起来 —— 等它，别 exit
    Start-Sleep -Milliseconds 120
    continue
  }
  $allFox = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -match 'camoufox|firefox|chrome' })
  $seen = ($allFox | ForEach-Object { "$($_.Name)#$($_.ProcessId)" }) -join ','
  Write-Output "no process found (env=$Env; 机器上 camoufox/firefox/chrome 进程: $($allFox.Count) [$seen])"
  exit 0
}
if (-not $announced) { $announced = $true }
if ($announced -and $round -ge 1 -and -not $script:dbgDone) {
  $script:dbgDone = $true
  Write-Output ("dbg targets=" + (($targets | ForEach-Object { "$($_.Env)#$($_.Pid)" }) -join ','))
}

# 2026-12-06：两个方向不能用同一套 flags。
#   · park（挪到屏幕外）：必须 NOZORDER + NOACTIVATE，绝不打扰老板当前正在用的窗口；
#   · restore（找回屏幕）：**必须**去掉这两个，否则窗口只是被挪回 (120,120)，
#     Z 序一点没动 —— 实测就是「窗口回来了但压在别的窗口后面，得手动点一下才到前面」。
# 2026-12-11 再改：restore 必须**连尺寸一起摆正**。
#   老板原话「浏览器窗口没用摆正」——上一版只挪位置不动尺寸，
#   窗口本身 988x768 大于屏幕可用区，挪到 (120,120) 后右下角 (1108,888) 直接出屏，
#   右边和下边被切掉。现在 restore 走 SWP_SHOWWINDOW（不带 NOSIZE），
#   把窗口裁到屏幕可用范围内再放到左上角。
$flags = if ($Restore) {
  $SWP_SHOWWINDOW
} else {
  $SWP_NOSIZE -bor $SWP_NOZORDER -bor $SWP_NOACTIVATE -bor $SWP_SHOWWINDOW
}
$done = 0
$seen = 0
$skipped = 0
# 屏幕尺寸只取一次（restore 摆正和可见面积判定都要用）
$SCREEN_W = [ParkW.U32]::GetSystemMetrics(0)
$SCREEN_H = [ParkW.U32]::GetSystemMetrics(1)
foreach ($t in $targets) {
  $p = Get-Process -Id $t.Pid -ErrorAction SilentlyContinue
  if (-not $p) { continue }
  # 2026-12-10：改成枚举该进程**全部**可见顶层窗口（原来只有 MainWindowHandle = 每进程一个）。
  # 子进程（contentproc）没有顶层窗口 → 下面 ForPid 返回空 → 自然跳过。
  $hwnds = @([ParkW.Wins]::ForPid([uint32]$t.Pid, 'MozillaWindowClass'))
  $clsNote = 'mozilla'
  if ($hwnds.Count -eq 0) {
    # 2026-12-17 真机实测（第 4 轮养号 6 个号全中）：Camoufox 156 的顶层窗口类名不是
    # MozillaWindowClass，mozilla_wins=0 且 MainWindowHandle 也是 0 → 每次「窗口没能拉到最前」。
    # 退一步：不过滤类名，枚举该 pid 的全部可见顶层窗口（ForPid 传空串就是不过滤）。
    $hwnds = @([ParkW.Wins]::ForPid([uint32]$t.Pid, $null))
    $clsNote = 'any-window'
  }
  if ($hwnds.Count -eq 0 -and $p.MainWindowHandle -ne 0) {
    # 兜底：类名不是 MozillaWindowClass 的内核版本，只拿主窗口也比完全不管强
    $hwnds = @($p.MainWindowHandle)
    $clsNote = 'fallback-main'
  }
  # 诊断：只在第一次真正看到窗口时打，跟随模式否则会刷爆日志
  if (-not $script:dbgWinDone) { $script:dbgWinDone = $true
    Write-Output "  dbg pid=$($t.Pid) mozilla_wins=$($hwnds.Count) via=$clsNote main=$($p.MainWindowHandle)"
  }
  foreach ($h0 in $hwnds) {
    if ($script:dbgWinDone2 -ne $true) { $script:dbgWinDone2 = $true
      $r0 = [ParkW.RECT]::new()
      $ok0 = [ParkW.U32]::GetWindowRect($h0, [ref]$r0)
      Write-Output ("    dbg hwnd={0} rectok={1} rect={2},{3},{4},{5} iconic={6} visible={7}" -f `
        $h0, $ok0, $r0.Left, $r0.Top, $r0.Right, $r0.Bottom, `
        [ParkW.U32]::IsIconic($h0), [ParkW.U32]::IsWindowVisible($h0))
    }
  }
  if ($hwnds.Count -eq 0) { continue }
  foreach ($h in $hwnds) {
  $seen++
  $movedNow = $false

  # 幂等：已经在目标位置就不动（SetWindowPos 返回的是"调用成功"，不是"位置变了"）
  # 2026-12-06 补：Restore 时「已在屏幕内」**不能直接跳过** —— 窗口可能就在屏幕内、但被别的窗口压着，
  # 那正是老板「还得手动点一下才到前面」的第二种情形。位置不用动，前台仍然要抢（见下面 if ($Restore)）。
  $rect = [ParkW.RECT]::new()
  $needMove = $true
  if ([ParkW.U32]::GetWindowRect($h, [ref]$rect)) {
    # 复审指出的坑：GetWindowRect 失败时 rect 全 0 → onScreen 判真 →
    # $tw/$th 落到下限 320/240 → 把浏览器窗口缩成 320x240。宽高为 0 一律跳过这个句柄。
    if (($rect.Right - $rect.Left) -le 0 -or ($rect.Bottom - $rect.Top) -le 0) { continue }
    if (-not $Restore -and $rect.Left -le $PARKED_IF_LEFT_AT_MOST) { $skipped++; continue }
    if ($Restore) {
      # 2026-12-11 修老板报的核心 bug：「窗口开到正常显示，但采集时浏览器就是不出来」。
      # 真机探针抓到的现场：`rect=-908,0,80,768 iconic=False visible=True`
      # —— 窗口左边 -908，整块几乎都在屏幕外，只露 80px。
      # 老判定是 `Left >= -1000` 就算"已在屏幕内"→ 直接放过、不移动，
      # 于是脚本输出 `restored 1 window(s) (moved 0)`，日志打 `🪟 已拉到最前面`，
      # 屏幕上却什么都没有。判断标准改成**按可见面积占比**：
      # 窗口与屏幕的交集不足一半就算"趴在外面"，必须挪回来。
      # （不用"完全落在屏幕内"是因为窗口本身可能比屏幕大，那样会每轮都挪一次。）
      $wx1 = [Math]::Max($rect.Left, 0)
      $wy1 = [Math]::Max($rect.Top, 0)
      $wx2 = [Math]::Min($rect.Right, $SCREEN_W)
      $wy2 = [Math]::Min($rect.Bottom, $SCREEN_H)
      $iw = [Math]::Max(0, $wx2 - $wx1)
      $ih = [Math]::Max(0, $wy2 - $wy1)
      $wAll = [Math]::Max(1, $rect.Right - $rect.Left)
      $hAll = [Math]::Max(1, $rect.Bottom - $rect.Top)
      $visibleRatio = ($iw * $ih) / [double]($wAll * $hAll)
      # 2026-12-11 老板：「浏览器窗口没用摆正」。
      # 判定必须是**完整落在屏幕内**才算数：上一版用"可见面积 ≥50%"，
      # 结果 `120,120,1108,888` 这种右边下边都被切掉的窗口被判成"已摆正"，
      # moved 0 直接放过。摆正动作本身是幂等的（摆完尺寸必 ≤ 屏幕），不会反复挪。
      $onScreen = ($rect.Left -ge 0) -and ($rect.Top -ge 0) `
        -and ($rect.Right -le $SCREEN_W) -and ($rect.Bottom -le ($SCREEN_H - 20))
      if ($onScreen) {
        # OnlyIfParked（看门狗兜底用）：已经在屏幕内 → 彻底跳过，连前台都不抢，
        # 否则每 20 秒把老板正在用的窗口顶到最前
        if ($OnlyIfParked) { $skipped++; continue }
        # 普通 restore（采集启动时调）：即使窗口已在屏幕内，也再摆一次到正中。
        # 老板要的是「窗口正常显示时直接出现在正中」——内核启动时给的是左上角 (0,0)，
        # 只有主动摆过去才会居中。摆完位置就是居中值，下次再摆在同一点，幂等无副作用。
      } else {
        Write-Output ("  dbg 窗口没摆正（rect={0},{1},{2},{3} 屏幕={4}x{5} 可见={6:P0}），摆到正中" -f `
          $rect.Left, $rect.Top, $rect.Right, $rect.Bottom, $SCREEN_W, $SCREEN_H, $visibleRatio)
      }
    }
  }

  $x = if ($Restore) { 0 } else { $PARK_X }
  $y = if ($Restore) { 0 } else { $PARK_X }
  # HWND_TOP（0）= 放到 Z 序最前；park 时因为带了 NOZORDER，这个参数被忽略
  $after = [IntPtr]::Zero
  if ($needMove) {
    try {
      if ($Restore) {
        # 2026-12-11「浏览器窗口没用摆正」→ 老板再提「应该直接在窗口正中打开」。
        # 位置改成屏幕正中（而不是左上角），尺寸裁到屏幕可用区内。
        #
        # 试过两版都不行，记在这里免得再走：
        #   ① 「尺寸取当前尺寸再算居中」——内核把窗口撑成 0,0,1024,738 时算出 cx=0、tw=1024，
        #      判定成"已经在正中"直接放过，于是那 4 秒窗口一直贴在左上角满宽。
        #   ② 「第一眼看到的矩形定死当目标」——若 watch 第一次看到窗口时它**已经被撑满**，
        #      就把满宽定成了目标，之后每轮都认为达标。真机实测 6899ms 就已经是 0,0,1024,738。
        # 现在用**固定边距**：宽永远 ≤ 屏宽-36（左右各留 18），高 ≤ 屏高-40（留任务栏）。
        # 1024x768 的机器上目标恒为 18,0,988,728 —— 与当前值无关，算几轮都一样，天然幂等。
        $mx = 18 * 2
        $tw = [Math]::Min([Math]::Max(320, $rect.Right - $rect.Left), [Math]::Max(320, $SCREEN_W - $mx))
        $th = [Math]::Min([Math]::Max(240, $rect.Bottom - $rect.Top), [Math]::Max(240, $SCREEN_H - 40))
        $cx = [Math]::Max(0, [int](($SCREEN_W - $tw) / 2))
        $cy = [Math]::Max(0, [int](($SCREEN_H - 40 - $th) / 2))
        # 已经在目标矩形就什么都不做（跟随模式 150ms 一轮，无谓的 SetWindowPos 会闪）
        $tolPx = 4
        $alreadyCentered = ([Math]::Abs($rect.Left - $cx) -le $tolPx) -and ([Math]::Abs($rect.Top - $cy) -le $tolPx) `
          -and ([Math]::Abs(($rect.Right - $rect.Left) - $tw) -le $tolPx) -and ([Math]::Abs(($rect.Bottom - $rect.Top) - $th) -le $tolPx)
        if (-not $alreadyCentered) {
          if ([ParkW.U32]::SetWindowPos($h, $after, $cx, $cy, $tw, $th, $flags)) { $done++; $movedNow = $true }
        }
      } elseif ([ParkW.U32]::SetWindowPos($h, $after, $x, $y, 0, 0, $flags)) {
        $done++
      }
    } catch { }
  }

  # 2026-12-11 跟随模式埋点：每轮把「时间 / 实际 rect / 目标 rect / 有没有动手」写进日志。
  # 老板要的是「不跳」，而"跳没跳"只能靠时间线说话 —— 事后第 3 方采样器在 vmrun 会话里
  # 起不来（进程被回收），所以由脚本自己记，取回来就是产品真实行为的时间线。
  if ($Watch -gt 0 -and ($line -ne $script:lastLine)) {
    $script:lastLine = $line
    $wl = Join-Path $env:TEMP 'park-watch.log'
    $line = "{0}ms  rect={1},{2},{3},{4}  target={5},{6},{7},{8}" -f `
      [int]((Get-Date) - $script:watchT0).TotalMilliseconds, `
      $rect.Left, $rect.Top, $rect.Right, $rect.Bottom, $cx, $cy, $tw, $th
    if ($movedNow) { $line += '  MOVED' }
    $line | Out-File $wl -Append -Encoding UTF8
  }

  # 2026-12-06 老板实测：「浏览器窗口没有前置，还是我手动点才到前面的」。
  # 光把窗口挪回屏幕内不够 —— Windows 的前台锁会让 SetForegroundWindow 常被静默拒绝，
  # 标准绕法：先把本线程附加到当前前台窗口的线程上，再抢前台，抢完解绑。
  # 2026-12-11 跟随模式：只在**真正挪过窗口**的那一轮抢前台。
  # 每 150ms 抢一次会让老板点不了别的窗口（轮询把前台抢回去，等于鼠标失灵）。
  if ($Restore -and (-not $fgDone -or $movedNow)) {
    $fgDone = $true
    try {
      [ParkW.U32]::ShowWindow($h, 9) | Out-Null          # SW_RESTORE：从最小化/隐藏恢复
      $fg = [ParkW.U32]::GetForegroundWindow()
      $fgPid = [uint32]0
      $fgThread = [ParkW.U32]::GetWindowThreadProcessId($fg, [ref]$fgPid)
      $myThread = [ParkW.U32]::GetCurrentThreadId()
      $attached = $false
      if ($fgThread -ne 0 -and $fgThread -ne $myThread) {
        $attached = [ParkW.U32]::AttachThreadInput($myThread, $fgThread, $true)
      }
      [ParkW.U32]::BringWindowToTop($h) | Out-Null
      $fgOk = [ParkW.U32]::SetForegroundWindow($h)
      if ($attached) { [ParkW.U32]::AttachThreadInput($myThread, $fgThread, $false) | Out-Null }
      if (-not $fgOk) { Write-Output "  (前台抢占被系统拒绝，窗口已在最前 Z 序但可能未激活)" }
    } catch { }
  }
  }
}

if ($Restore) {
  # 2026-12-06：这里报 $seen（找到几个窗口）而不是 $done（移动了几个）。
  # 原因：Restore 时「窗口已在屏幕内」不会移动，但那并不等于失败 ——
  # 调用方 fox-window.js 靠 "restored <N>" 判断要不要重试，用 $done 会把
  # "窗口本来就在屏幕上（只是被压着，已抢前台）"误判成"没找到窗口"。
  # 跟随模式（$Watch）下每轮都打会把日志刷爆，只在第一轮报一次"确实找到窗口了"。
  if (-not $announcedOut) { $announcedOut = $true
    Write-Output "restored $seen window(s) (moved $done, already on screen $skipped)"
  }
} else {
  if (-not $announcedOut) { $announcedOut = $true
    Write-Output "parked $done window(s) (of $seen candidates, $skipped already off-screen)"
  }
}

  if ($null -eq $watchEnd) { break }
  if ((Get-Date) -ge $watchEnd) { break }
  # 跟随期内 60ms 一轮：够快（内核改尺寸到被摆回来 < 200ms），又不至于把 CPU 吃满
  Start-Sleep -Milliseconds 60
} while ($true)

if ($null -ne $watchEnd) {
  Write-Output "watch done (rounds=$round)"
}
