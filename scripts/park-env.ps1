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
  [switch]$Restore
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

$targets = @(Get-Targets -envName $Env -all $All.IsPresent)
if ($targets.Count -eq 0) { Write-Output 'no process found'; exit 0 }

$flags = $SWP_NOSIZE -bor $SWP_NOZORDER -bor $SWP_NOACTIVATE -bor $SWP_SHOWWINDOW
$done = 0
$seen = 0
$skipped = 0
foreach ($t in $targets) {
  $p = Get-Process -Id $t.Pid -ErrorAction SilentlyContinue
  # 只有主进程带 MainWindowHandle，子进程（contentproc）是 0 —— 跳过它们
  if (-not $p -or $p.MainWindowHandle -eq 0) { continue }
  $seen++
  $h = $p.MainWindowHandle

  # 幂等：已经在目标位置就不动（SetWindowPos 返回的是"调用成功"，不是"位置变了"）
  $rect = [ParkW.RECT]::new()
  if ([ParkW.U32]::GetWindowRect($h, [ref]$rect)) {
    if (-not $Restore -and $rect.Left -le $PARKED_IF_LEFT_AT_MOST) { $skipped++; continue }
    if ($Restore -and $rect.Left -ge $RESTORED_IF_LEFT_AT_LEAST) { $skipped++; continue }
  }

  $x = if ($Restore) { 120 } else { $PARK_X }
  $y = if ($Restore) { 120 } else { $PARK_X }
  try {
    if ([ParkW.U32]::SetWindowPos($h, [IntPtr]::Zero, $x, $y, 0, 0, $flags)) { $done++ }
  } catch { }
}

if ($Restore) {
  Write-Output "restored $done window(s) (of $seen candidates, $skipped already on screen)"
} else {
  Write-Output "parked $done window(s) (of $seen candidates, $skipped already off-screen)"
}
