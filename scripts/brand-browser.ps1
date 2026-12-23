# 把 Camoufox 内核的品牌换成 X（XNOW 的首字母），图标换成同风格的 X
#
# 为什么要有这个脚本：这两处改动落在 **用户目录**（%LOCALAPPDATA%\camoufox 里的浏览器本体
# 和 camoufox_data 里的 profile 缓存），不在仓库里。camoufox 一升级、或换机器重装，
# 图标和标题就会退回 "Camoufox" —— 用户就会看到狐狸字样，违反「不能看到狐狸的相关信息」。
# 所以打包/换机之后跑一次这个脚本，把它当成部署步骤，而不是手工一次性操作。
#
# 用法：
#   pwsh -NoProfile -File scripts\brand-browser.ps1              # 换图标 + 改品牌 + 清缓存
#   pwsh -NoProfile -File scripts\brand-browser.ps1 -WhatIf      # 只报告要改什么
#
# 前提：浏览器必须全部关掉（omni.ja 被占用时改不动）。

param(
  [switch]$WhatIf,
  # 品牌名：XNOW 的首字母。窗口标题会是「页面标题 — X」
  [string]$Brand = 'X',
  # 图标源文件（深色圆 + 白色 X，和 XNOWPost 的原子图标同色同底）
  [string]$IconPath = (Join-Path $PSScriptRoot '..\assets\browser-icon-x.ico'),
  # camoufox 数据目录（profile 所在，用来清 startupCache）
  [string]$DataDir = 'E:\software\FoxProfile\camoufox_data'
)

$ErrorActionPreference = 'Stop'

function Find-CamoufoxExe {
  $root = Join-Path $env:LOCALAPPDATA 'camoufox\camoufox\Cache\browsers'
  if (-not (Test-Path $root)) { throw "找不到 camoufox 浏览器缓存目录：$root" }
  $exe = Get-ChildItem $root -Recurse -Filter 'camoufox.exe' -EA SilentlyContinue |
         Where-Object { $_.Length -gt 500KB } | Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if (-not $exe) { throw "在 $root 下没找到 camoufox.exe" }
  return $exe
}

function Find-Rcedit {
  $p = Join-Path $env:LOCALAPPDATA 'electron-builder\Cache\winCodeSign\winCodeSign-2.6.0\rcedit-x64.exe'
  if (Test-Path $p) { return $p }
  throw "找不到 rcedit：$p"
}

function Find-Python {
  # 只用标准库 zipfile，任何 3.x 都行；优先 FoxProfile 的 venv
  foreach ($p in @(
    'E:\software\FoxProfile\.venv\Scripts\python.exe',
    (Join-Path $env:USERPROFILE '.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\python\python.exe')
  )) { if (Test-Path $p) { return $p } }
  $cmd = Get-Command python -EA SilentlyContinue
  if ($cmd) { return $cmd.Source }
  throw '找不到 python'
}

$exe  = Find-CamoufoxExe
$base = Split-Path $exe.FullName -Parent
$omni = Join-Path $base 'browser\omni.ja'

Write-Host "=== 目标 ==="
Write-Host "  exe : $($exe.FullName)"
Write-Host "  omni: $omni"
Write-Host "  品牌: Camoufox → $Brand"

# 关掉浏览器，否则 omni.ja 无法覆盖
$running = Get-Process -Name camoufox -EA SilentlyContinue
if ($running) {
  if ($WhatIf) {
    Write-Host "  [WhatIf] 还有 $($running.Count) 个 camoufox 进程，真实运行时会先关掉它们"
  } else {
    Write-Host "  关掉 $($running.Count) 个 camoufox 进程"
    $running | ForEach-Object { Stop-Process -Id $_.Id -Force -EA SilentlyContinue }
    Start-Sleep -Seconds 3
  }
}

if (-not (Test-Path $IconPath)) { throw "图标文件不存在：$IconPath" }

# 备份到 .snapshot（只留第一次的那份，重复跑不会覆盖原版）
$snap = Join-Path $PSScriptRoot '..\.snapshot\browser-brand-backup'
New-Item -ItemType Directory -Force -Path $snap | Out-Null
$exeBak  = Join-Path $snap 'camoufox.exe.bak'
$omniBak = Join-Path $snap 'omni.ja.bak'
if (-not (Test-Path $exeBak))  { Copy-Item $exe.FullName $exeBak -Force;  Write-Host "  备份 exe  → $exeBak" }
if (-not (Test-Path $omniBak)) { Copy-Item $omni $omniBak -Force;         Write-Host "  备份 omni → $omniBak" }

if ($WhatIf) {
  Write-Host '[WhatIf] 到此为止'
  exit 0
}

# ---- 1. exe 图标 ----
$rcedit = Find-Rcedit
& $rcedit $exe.FullName --set-icon $IconPath
if ($LASTEXITCODE -ne 0) { throw "rcedit 改图标失败，exit=$LASTEXITCODE" }
Write-Host '  ✅ exe 图标已换'

# ---- 2. branding（omni.ja 里的 4 个 locale 文件）----
# 改动写在工作区再搬回去：直接往 %LOCALAPPDATA% 下写新文件会被拒绝（实测 Python 建 .new 报 Permission denied）
$py  = Find-Python
$tmp = Join-Path $PSScriptRoot '..\output\_omni-brand-new.ja'
$pyCode = @"
import zipfile, os, sys
src, dst, brand = sys.argv[1], sys.argv[2], sys.argv[3]
members = {
    "localization/en-US/branding/brand.ftl",
    "chrome/en-US/locale/branding/brand.properties",
    "chrome/en-US/locale/branding/brand.dtd",
    "chrome/en-US/locale/browser/appstrings.properties",
}
if os.path.exists(dst): os.remove(dst)
zin  = zipfile.ZipFile(src, "r")
zout = zipfile.ZipFile(dst, "w", zipfile.ZIP_DEFLATED)
old  = b"Camoufox"
new  = brand.encode()
changed = {}
for info in zin.infolist():
    data = zin.read(info.filename)
    if info.filename in members and old in data:
        changed[info.filename] = data.count(old)
        data = data.replace(old + b" Sync", new + b" Sync").replace(old, new)
    zi = zipfile.ZipInfo(info.filename, date_time=info.date_time)
    zi.compress_type  = info.compress_type
    zi.external_attr  = info.external_attr
    zi.internal_attr  = info.internal_attr
    zi.create_system  = info.create_system
    zout.writestr(zi, data)
zin.close(); zout.close()
for k, v in changed.items(): print("  %3d 处  %s" % (v, k))
print("  total", sum(changed.values()))
"@
$pyCode | & $py - $omni $tmp $Brand
if ($LASTEXITCODE -ne 0) { throw '改写 omni.ja 失败' }
Copy-Item $tmp (Join-Path $base 'browser\omni.ja') -Force
Remove-Item $tmp -Force -EA SilentlyContinue
Write-Host '  ✅ 品牌串已换（browser.ftl / brand.properties / brand.dtd / appstrings.properties）'

# ---- 3. 清 startupCache（不清的话旧品牌串还从缓存里读回来）----
$cleared = 0
if (Test-Path $DataDir) {
  Get-ChildItem $DataDir -Directory -EA SilentlyContinue | ForEach-Object {
    $sc = Join-Path $_.FullName 'startupCache'
    if (Test-Path $sc) { Remove-Item $sc -Recurse -Force -EA SilentlyContinue; $cleared++ }
  }
}
Write-Host "  ✅ 清了 $cleared 个 startupCache"

Write-Host ''
Write-Host '完成。开一个环境确认：窗口标题应为「页面标题 — X」，任务栏图标为深色圆 + X。'
