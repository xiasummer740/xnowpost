# 一键打包并部署到生产安装目录（桌面图标指向的那个）
# 用法：在项目根执行  powershell -ExecutionPolicy Bypass -File scripts\deploy-prod.ps1
# 作用：打包 → 覆盖 E:\software\XNOWPost → 启动，桌面双击用的就是最新代码

$ErrorActionPreference = 'Stop'
# 项目根用脚本自身位置推（scripts\ 的上一级）：本机绝对路径不许写进仓库
$proj = Split-Path $PSScriptRoot -Parent
$dst  = 'E:\software\XNOWPost'
$src  = Join-Path $proj 'release\win-unpacked'

Write-Host "=== 1/5 关掉正在运行的生产版 ===" -ForegroundColor Cyan
Get-Process -Name XNOWPost -ErrorAction SilentlyContinue | ForEach-Object {
  Write-Host "  关 pid=$($_.Id)"
  Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue
}
Start-Sleep -Seconds 2

Write-Host "=== 2/5 打包（vite build + electron-builder）===" -ForegroundColor Cyan
Push-Location $proj
try { node scripts/package.mjs } finally { Pop-Location }
if ($LASTEXITCODE -ne 0) { Write-Host "❌ 打包失败，退出码 $LASTEXITCODE" -ForegroundColor Red; exit 1 }

Write-Host "=== 3/5 校验产物 ===" -ForegroundColor Cyan
$asar = Join-Path $src 'resources\app.asar'
if (-not (Test-Path $asar)) { Write-Host "❌ 没找到 $asar" -ForegroundColor Red; exit 1 }
Write-Host ("  app.asar {0} B  改于 {1}" -f (Get-Item $asar).Length, (Get-Item $asar).LastWriteTime)

Write-Host "=== 4/5 备份并覆盖安装目录 ===" -ForegroundColor Cyan
$bak = Join-Path $dst ('.bak-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
New-Item -ItemType Directory -Force -Path $bak | Out-Null
Copy-Item (Join-Path $dst 'XNOWPost.exe') $bak -Force -ErrorAction SilentlyContinue
Copy-Item (Join-Path $dst 'resources\app.asar') (Join-Path $bak 'app.asar') -Force -ErrorAction SilentlyContinue
Write-Host "  备份: $bak"
robocopy $src $dst /E /XO /R:1 /W:1 /NFL /NDL /NJH /NJS /NP | Out-Null
if ($LASTEXITCODE -ge 8) { Write-Host "❌ robocopy 失败 $LASTEXITCODE" -ForegroundColor Red; exit 1 }
Write-Host ("  装入: app.asar {0} B" -f (Get-Item (Join-Path $dst 'resources\app.asar')).Length)

Write-Host "=== 5/5 启动生产版 ===" -ForegroundColor Cyan
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
# -WindowStyle Hidden：必须给，否则 check-windows-hide.mjs 判失败（npm run verify 过不去）
Start-Process -FilePath (Join-Path $dst 'XNOWPost.exe') -WindowStyle Hidden
Start-Sleep -Seconds 8
$p = Get-Process -Name XNOWPost -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle }
if ($p) { Write-Host "✅ 已启动：$($p.MainWindowTitle)" -ForegroundColor Green }
else { Write-Host "⚠️ 起来了但没抓到窗口标题，看一眼任务栏" -ForegroundColor Yellow }

Write-Host ""
Write-Host "回滚命令（如果要退回上一版）：" -ForegroundColor DarkGray
Write-Host "  Copy-Item '$bak\XNOWPost.exe' '$dst\' -Force; Copy-Item '$bak\app.asar' '$dst\resources\' -Force" -ForegroundColor DarkGray
