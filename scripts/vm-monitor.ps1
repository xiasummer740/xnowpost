# 盯盘：每 8 分钟拍一张应用日志页，存到 .reports\20261221-vm10\monitor\
# 用途：老板要「全程盯、监测、记录」，这批图是 8:30 汇报的原始证据。
$ErrorActionPreference = 'Continue'
$root = Split-Path $PSScriptRoot -Parent
$outDir = Join-Path $root '.reports\20261221-vm10\monitor'
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
for ($i = 1; $i -le 24; $i++) {
  Start-Sleep -Seconds 480
  $tag = Get-Date -Format 'HHmm'
  & pwsh -NoProfile -File (Join-Path $PSScriptRoot 'guest-ui.ps1') -BodyFile (Join-Path $root '.tmp\ui\t86-check.ps1') -Wait -Shot -TimeoutSec 120 2>&1 | Out-Null
  $png = Join-Path $root '.tmp\ui\shot.png'
  if (Test-Path $png) { Copy-Item $png (Join-Path $outDir "log-$tag.png") -Force }
  Write-Output "[$tag] 第 $i 次采样完成"
}
Write-Output '监盘结束'
