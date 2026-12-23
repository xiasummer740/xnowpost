# 浏览器内核守护（XNOWPost 托管用）
#
# 2026-10-28 用户口径：「两个软件结合使用，用起来也比较麻烦，能整合成一个软件吗」
# → XNOWPost 里做「浏览器环境」页，内核退成**后台服务**，日常不再出现它的窗口。
#
# 2026-11-30 用户口径：「把狐狸写进 xnowpost，包括界面图标都换成 xnowpost，用户不能看到狐狸的相关信息」
# → ① 内核默认无界面（改的是内核自己的 src/main.py，不再依赖这里设变量）
#    ② 入口换成 XNOWPostCore.exe（pythonw.exe 的副本改名），进程列表里看不到 python
#    ③ 本脚本不写任何产品名，日志只说「内核 / 后台服务」
#
# 为什么必须无界面：
#   内核原本是 Flet 桌面应用，**点 × = 整个后端退出**（日志 `Session was garbage collected`
#   → `API server shutdown requested`）。2026-10-23 和 2026-10-28 各踩了一次，
#   每次都是 11 个环境全部不可用、定时任务全哑。无界面模式只跑 API，就没东西可关。
#
# 用法：
#   powershell -NoProfile -File scripts\foxprofile-guard.ps1               # 确保后台服务在跑（无界面）
#   powershell -NoProfile -File scripts\foxprofile-guard.ps1 -WithUI       # 需要调指纹时临时开界面
#   powershell -NoProfile -File scripts\foxprofile-guard.ps1 -Restore      # 把界面窗口恢复到前台
param(
  [switch]$Restore,
  [switch]$WithUI,
  [int]$WaitSeconds = 90,
  # 内核根目录：XNOWPost 主进程会传（包内内核 = <安装目录>\resources\kernel）
  [string]$CoreRoot = ''
)

# 内核安装目录：调用方传 > 环境变量 > 老开发机默认
$root = if ($CoreRoot) { $CoreRoot } elseif ($env:XNOWPOST_CORE_ROOT) { $env:XNOWPOST_CORE_ROOT } else { 'E:\software\FoxProfile' }
$api = 'http://127.0.0.1:8000/api/v1'
$mini = Join-Path $PSScriptRoot 'minimize-foxprofile.ps1'

function Test-Api {
  try { $null = Invoke-RestMethod -Uri "$api/browser" -TimeoutSec 3; return $true } catch { return $false }
}

if ($Restore) {
  & powershell -NoProfile -ExecutionPolicy Bypass -File $mini -Restore
  exit 0
}

# ── 清孤儿内核（2026-12-22 治本）────────────────────────────────────────
# B 上实测一次启动能留下 4 个 pythonw、两套孤儿链：老 %LOCALAPPDATA%\FoxProfile\.venv
# 一套 + 包内 resources\kernel 一套，抢到 8000 的那套是老的，另一套就一直空转。
# 判据只用两条，缺一不可：① 父进程已不存在（活着的 app 实例一个都不碰）
#                        ② 不持有 8000 端口（正在服务的那套动不得）
# 这样内核正常应答时也能顺手把空转的清掉，而不是等它哪天自己垮。
$holder = 0
try {
  $conn = Get-NetTCPConnection -LocalPort 8000 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($conn) { $holder = [int]$conn.OwningProcess }
} catch { }
$livePid = @{}
Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | ForEach-Object { $livePid[[int]$_.ProcessId] = $true }
$kernelStale = @(
  Get-CimInstance Win32_Process -Filter "Name='pythonw.exe' OR Name='python.exe' OR Name='XNOWPostCore.exe'" -ErrorAction SilentlyContinue |
    Where-Object {
      $_.CommandLine -and
      ($_.CommandLine -match 'src[\\/]main\.py' -or $_.CommandLine -match '-m\s+src\.main') -and
      [int]$_.ProcessId -ne $holder -and
      -not $livePid[[int]$_.ParentProcessId]
    }
)
if ($kernelStale.Count -gt 0) {
  foreach ($p in $kernelStale) { try { Stop-Process -Id $p.ProcessId -Force -ErrorAction Stop } catch { } }
  Start-Sleep -Seconds 2
  Write-Output "killed-orphan-kernel $($kernelStale.Count) holder=$holder"
}

if (-not (Test-Api)) {
  # 后端已死：这时还活着的 flet 窗口都是**孤儿**（不清就会叠出两个窗口）
  $orphans = @(Get-Process -Name flet -ErrorAction SilentlyContinue)
  if ($orphans.Count -gt 0) {
    foreach ($p in $orphans) { try { $p.Kill() } catch { } }
    Start-Sleep -Seconds 2
    Write-Output "killed-orphan-flet $($orphans.Count)"
  }

  # 入口两种布局，都要认：
  #   包内内核（2026-12-22 A'）：<root>\python\pythonw.exe —— embeddable Python，自带 python311.dll
  #   老开发机/老用户：     <root>\.venv\Scripts\pythonw.exe —— 需要基座 Python，不可重定位
  # 优先改名成 XNOWPostCore.exe（进程列表里看不到 python），复制失败就直接用原名。
  $coreExe = Join-Path $root 'python\XNOWPostCore.exe'
  $srcExe = Join-Path $root 'python\pythonw.exe'
  if (-not (Test-Path $coreExe) -and (Test-Path $srcExe)) {
    try { Copy-Item $srcExe $coreExe -Force; Write-Output "created-core-exe" } catch { }
  }
  if (-not (Test-Path $coreExe)) { $coreExe = $srcExe }
  if (-not (Test-Path $coreExe)) {
    $coreExe = Join-Path $root '.venv\Scripts\XNOWPostCore.exe'
    if (-not (Test-Path $coreExe)) {
      $venvExe = Join-Path $root '.venv\Scripts\pythonw.exe'
      if (Test-Path $venvExe) {
        # 同目录复制不改 pyvenv.cfg 的相对位置，实测 sys.prefix 仍指向 .venv
        try { Copy-Item $venvExe $coreExe -Force; Write-Output "created-core-exe" } catch { }
      }
    }
    if (-not (Test-Path $coreExe)) { $coreExe = Join-Path $root '.venv\Scripts\pythonw.exe' }
  }
  if (-not (Test-Path $coreExe)) { Write-Output "not running, no core exe"; exit 1 }

  Write-Output "starting-headless"
  # 无界面是内核自己的默认值（src/main.py 的 _headless()），这里显式写一遍只是让意图明确
  $env:FOXPROFILE_HEADLESS = '1'
  # ⚠️ 浏览器窗口必须照常开：用户从「环境」页点启动就是要**看见**那个窗口。
  #    内核的管理界面开关和浏览器窗口开关是两个变量，别混。
  #    （2026-10-28 踩过：只关界面结果浏览器也被 -headless 起来，桌面上一片安静。）
  $env:FOXPROFILE_BROWSER_HEADLESS = '0'
  # 等浏览器真正可用的上限（秒）。默认 90 秒在高负载/连开多个环境时不够：
  # 超了之后 launch 返回 202「still starting」，调用方拿到一个点不动的浏览器
  # （2026-10-29 14:00 养号 6/11 就是这么废的）。调到 150 秒，配合应用侧
  # launchAndWait 的页面通道探针，双保险。
  $env:FOXPROFILE_LAUNCH_TIMEOUT = '150'
  if ($WithUI) { $env:FOXPROFILE_HEADLESS = '0' }        # 临时调指纹：放行界面
  # ⚠️ 必须 -WindowStyle Hidden：否则 Start-Process 会开一个可见的控制台（黑窗口闪一下）
  Start-Process -FilePath $coreExe -ArgumentList 'src\main.py' -WorkingDirectory $root -WindowStyle Hidden

  $ok = $false
  for ($i = 0; $i -lt [math]::Ceiling($WaitSeconds / 2); $i++) {
    Start-Sleep -Seconds 2
    if (Test-Api) { $ok = $true; break }
  }
  if (-not $ok) { Write-Output "started but api timeout"; exit 1 }
  if ($WithUI) { Start-Sleep -Seconds 3 }              # 等窗口建出来再最小化
}

$profiles = 0
try { $profiles = @((Invoke-RestMethod -Uri "$api/profiles" -TimeoutSec 10).profiles).Count } catch { }
$uiWindows = @(Get-Process -Name flet -ErrorAction SilentlyContinue).Count
Write-Output "api-ok profiles=$profiles ui-windows=$uiWindows"

# 带界面模式：窗口收进任务栏（服务不受影响）。无界面模式没有窗口，不用管。
if ($uiWindows -gt 0) {
  & powershell -NoProfile -ExecutionPolicy Bypass -File $mini
}
