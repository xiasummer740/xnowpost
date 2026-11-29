# 修复 Chrome「启动就多一个 about:blank 空窗口」
#
# 成因：上次 Chrome 不是正常退出（profile.exit_type 被写成 Crashed，通常伴随任务管理器强杀 /
#       关机打断），下次启动时 Chrome 会走崩溃恢复流程，恢复不到内容就留一个空白标签页；
#       同时 Preferences 里 session.restore_on_startup 缺失（= 默认值），不能把它固定成「打开新标签页」。
#
# 本脚本做三件事（Chrome 必须已全部退出，否则会被进程回写覆盖）：
#   1. profile.exit_type = "Normal"、profile.exited_cleanly = true  —— 清掉崩溃标记
#   2. session.restore_on_startup = 1、session.startup_urls = []     —— 显式「打开新标签页」
#   3. 改之前先把 Preferences 备份成 Preferences.bak-<时间戳>
#
# 用法：
#   pwsh -NoProfile -File scripts\fix-chrome-startup.ps1
#   pwsh -NoProfile -File scripts\fix-chrome-startup.ps1 -Force   # Chrome 没退也能改（不推荐）
param(
  [switch]$Force,
  [string]$ProfileDir = "Default"
)

$ErrorActionPreference = 'Stop'

$userData = Join-Path $env:LOCALAPPDATA 'Google\Chrome\User Data'
$pref = Join-Path $userData "$ProfileDir\Preferences"
if (-not (Test-Path $pref)) {
  Write-Host "找不到 Preferences：$pref"
  exit 1
}

$running = @(Get-Process chrome -ErrorAction SilentlyContinue)
if ($running.Count -gt 0 -and -not $Force) {
  Write-Host ("Chrome 还有 {0} 个进程在跑。先把所有窗口和托盘图标退出（或任务管理器结束全部 chrome.exe），再跑本脚本。" -f $running.Count)
  Write-Host "确认要强改就加 -Force（Chrome 退出时会把内存里的 Preferences 覆盖回来，等于白改）。"
  exit 2
}

$bak = "$pref.bak-$(Get-Date -Format 'yyyyMMdd-HHmmss')"
Copy-Item $pref $bak

$json = Get-Content $pref -Raw -Encoding UTF8 | ConvertFrom-Json -AsHashtable
if (-not $json.ContainsKey('profile')) { $json['profile'] = @{} }
if (-not $json.ContainsKey('session')) { $json['session'] = @{} }

$before = "exit_type=$($json.profile['exit_type']) exited_cleanly=$($json.profile['exited_cleanly']) restore_on_startup=$($json.session['restore_on_startup'])"

$json.profile['exit_type'] = 'Normal'
$json.profile['exited_cleanly'] = $true
$json.session['restore_on_startup'] = 1
if (-not $json.session.ContainsKey('startup_urls')) { $json.session['startup_urls'] = @() }

$text = $json | ConvertTo-Json -Depth 100 -Compress
[System.IO.File]::WriteAllText($pref, $text, (New-Object System.Text.UTF8Encoding($false)))

# 回读校验：真的写进去了才算完成
$after = Get-Content $pref -Raw -Encoding UTF8 | ConvertFrom-Json -AsHashtable
$ok = ($after.profile['exit_type'] -eq 'Normal') -and
      ($after.profile['exited_cleanly'] -eq $true) -and
      ($after.session['restore_on_startup'] -eq 1)

Write-Host "备份：$bak"
Write-Host "修改前：$before"
Write-Host ("修改后：exit_type={0} exited_cleanly={1} restore_on_startup={2}" -f `
  $after.profile['exit_type'], $after.profile['exited_cleanly'], $after.session['restore_on_startup'])
if ($ok) {
  Write-Host "✅ 已修复。现在正常打开 Chrome 只会是一个新标签页。"
  exit 0
} else {
  Write-Host "❌ 回读校验不通过，用备份还原：Copy-Item '$bak' '$pref' -Force"
  exit 1
}
