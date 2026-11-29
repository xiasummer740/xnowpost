<#
.SYNOPSIS  SK5 分配 UI 全链路演示驱动：进页→粘贴→保存→勾6环境→确认分配，逐步截图。
#>
$ErrorActionPreference = 'Continue'
$shot = 'pwsh -NoProfile -File scripts\win-shot.ps1'
$type = 'pwsh -NoProfile -File scripts\win-type.ps1'
$ocr  = 'powershell -NoProfile -File scripts\ocr-shot.ps1'

function Click($x,$y,$wait=500){ Invoke-Expression "$shot -ClickX $x -ClickY $y" | Out-Null; Start-Sleep -Milliseconds $wait }
function Snap($name){ Invoke-Expression "$shot -Out output\$name" | Out-Null; Write-Host "snap $name" }

# 1) 激活并进 SK5 页（第一下可能只是聚焦，点两下）
Click 84 272 700
Click 84 272 1500
Snap 'e2e-01-page.png'

# 2) 粘贴清单
Invoke-Expression "$type -X 560 -Y 250 -TextFile output\sk5-demo.txt -DelayMs 1600" | Out-Null
Snap 'e2e-02-parsed.png'

# 3) 保存清单
Click 1075 295 14000
Snap 'e2e-03-saved.png'

# 4) 勾 6 个环境：行 y=721 全4列 + 行 y=762 前2列
Click 302 721 400
Click 538 721 400
Click 774 721 400
Click 1010 721 400
Click 302 762 400
Click 538 762 400
Start-Sleep -Milliseconds 800
Snap 'e2e-04-pick6.png'

# 5) 确认分配
Click 496 851 30000
Snap 'e2e-05-assigned.png'

Write-Host "DONE"
