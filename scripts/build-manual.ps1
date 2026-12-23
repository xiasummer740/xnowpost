# 手工出包（绕过 electron-builder 的下载失败）
#
# 为什么要有这个脚本（2026-11-30）：
#   electron-builder 25.1.8 打包时要去 github 下 electron-v43.0.0-win32-x64.zip（150 MB，8 分片），
#   本机 `%LOCALAPPDATA%\electron\Cache` 里只有 v33 / v41 的包，没有 v43 →
#   下载到第 4 个分片时报 `open ...zip.part3: Access is denied` → app-builder 退出码 1 → 整个打包失败。
#   本地 `node_modules\electron\dist` 明明是完整的 v43（357 MB），但 --dir 模式也走下载路径。
#
# 这个脚本做的事和 electron-builder 等价，但一次下载都不需要：
#   ① 复制本地 electron 运行时到 release\win-unpacked
#   ② exe 直接用**已部署的那个**（图标、版本信息、产品名都是对的，省掉 rcedit）
#   ③ 按 electron-builder.yml 的 files 白名单搭 app.asar 源目录
#   ④ asar pack（scripts/** 与 assets/** 走 unpacked，和 asarUnpack 一致）
#   ⑤ extraResources：xray.exe + config 模板（排除 user.json / schedule.json 等个人文件）
#
# 用法：pwsh -NoProfile -File scripts\build-manual.ps1

$ErrorActionPreference = 'Stop'
# 项目根用脚本自身位置推（scripts\ 的上一级）：本机绝对路径不许写进仓库
$root = Split-Path $PSScriptRoot -Parent
$wu = Join-Path $root 'release\win-unpacked'
$stage = Join-Path $root 'output\_asar-stage'
$asarCli = Join-Path $root 'node_modules\@electron\asar\bin\asar.js'
# 已部署的 exe：图标/版本/产品名都在里面（版本号跟 package.json 走，发版时记得同步）
$sourceExe = 'E:\software\XNOWPost\XNOWPost.exe'

Write-Host '=== 0. 清场 ==='
foreach ($p in @($wu, $stage)) {
  if (Test-Path $p) { Remove-Item $p -Recurse -Force }
}
New-Item -ItemType Directory -Force -Path $wu, $stage | Out-Null

Write-Host '=== 1. 复制 Electron 运行时 ==='
robocopy (Join-Path $root 'node_modules\electron\dist') $wu /E /NFL /NDL /NJH /NJS /NP | Out-Null
Write-Host ("  {0} 个文件 / {1} MB" -f (Get-ChildItem $wu -Recurse -File | Measure-Object).Count,
  [math]::Round((Get-ChildItem $wu -Recurse -File | Measure-Object -Sum Length).Sum / 1MB, 0))

Write-Host '=== 2. 换上有图标/版本的 exe ==='
if (-not (Test-Path $sourceExe)) { throw "找不到可用于取图标的 exe: $sourceExe" }
Remove-Item (Join-Path $wu 'electron.exe') -Force
Copy-Item $sourceExe (Join-Path $wu 'XNOWPost.exe') -Force
# Electron 自带的默认 app 必须删掉，否则启动的是 "Electron" 欢迎页
Remove-Item (Join-Path $wu 'resources\default_app.asar') -Force -ErrorAction SilentlyContinue
Write-Host '  ✅ XNOWPost.exe（图标/版本沿用已部署的那个）'

Write-Host '=== 2b. 把 exe 的版本号改成 package.json 的版本 ==='
# 为什么要手改：这里复用的是"已部署那个 exe"来省掉 rcedit 造图标，但它身上烙的是旧版本号。
# 不改的话，右键属性 = 1.11.15、界面顶栏（app.getVersion() 读 asar 里的 package.json）= 1.12.0，
# 两个数对不上，用户会以为装错了。rcedit 从 electron-builder 的缓存里直接调用（零下载）。
$rcedit = Join-Path $env:LOCALAPPDATA 'electron-builder\Cache\winCodeSign\winCodeSign-2.6.0\rcedit-x64.exe'
if (Test-Path $rcedit) {
  $newVer = (Get-Content (Join-Path $root 'package.json') -Raw | ConvertFrom-Json).version
  & $rcedit (Join-Path $wu 'XNOWPost.exe') --set-file-version $newVer --set-product-version $newVer | Out-Null
  $got = (Get-Item (Join-Path $wu 'XNOWPost.exe')).VersionInfo
  Write-Host "  ✅ exe 版本 $($got.FileVersion) / $($got.ProductVersion)（目标 $newVer）"
} else {
  Write-Host "  ⚠️ 没找到 rcedit，exe 文件属性仍是旧版本号（界面里的版本号是对的）"
}

Write-Host '=== 3. 搭 app.asar 源目录 ==='
foreach ($d in @('electron', 'dist', 'src', 'assets')) {
  $s = Join-Path $root $d
  if (-not (Test-Path $s)) { Write-Host "  ⚠️ 跳过（不存在）: $d"; continue }
  robocopy $s (Join-Path $stage $d) /E /NFL /NDL /NJH /NJS /NP | Out-Null
}
# scripts 只带白名单（和 electron-builder.yml 的 files 段一致）
$scriptWhitelist = @(
  'tk-login-batch.mjs', 'tk-profile-sync.mjs', 'tk-profile-edit.mjs',
  'ins-login-batch.mjs', 'ins-profile-sync.mjs', 'yt-profile-sync.mjs',
  'login-and-sync.mjs', 'ins-warmup.mjs', 'ins-profile-edit.mjs', 'ins-switch-professional.mjs',
  'env-title-watch.ps1', 'minimize-env.ps1', 'park-env.ps1', 'minimize-foxprofile.ps1',
  'foxprofile-guard.ps1', 'grow-broll-library.mjs', 'tk-warmup.mjs', 'yt-warmup.mjs',
  'set-firefox-occlusion-prefs.mjs'
)
New-Item -ItemType Directory -Force -Path (Join-Path $stage 'scripts') | Out-Null
$missing = @()
foreach ($s in $scriptWhitelist) {
  $f = Join-Path (Join-Path $root 'scripts') $s
  if (Test-Path $f) { Copy-Item $f (Join-Path $stage 'scripts') -Force } else { $missing += $s }
}
if ($missing.Count) { Write-Host ("  ⚠️ 缺脚本: {0}" -f ($missing -join ', ')) }
Write-Host ("  scripts: {0} 个" -f (Get-ChildItem (Join-Path $stage 'scripts') -File).Count)
Copy-Item (Join-Path $root 'package.json') $stage -Force

Write-Host '=== 3b. 复制生产依赖到 asar ==='
# ⚠️ 漏了这步的后果（2026-11-30 第一次就踩了）：exe 能起，但主进程一加载就
#    `ERR_MODULE_NOT_FOUND: Cannot find package fs-extra` → 弹 "A JavaScript error occurred
#    in the main process" 对话框，界面根本不出现。
#    electron-builder 会自动做依赖树分析，手搓必须自己补。
$nmSrc = Join-Path $root 'node_modules'
$nmDst = Join-Path $stage 'node_modules'
New-Item -ItemType Directory -Force -Path $nmDst | Out-Null
Push-Location $root
$lsOut = & npm ls --omit=dev --all --parseable 2>$null
Pop-Location
$depCount = 0
foreach ($l in $lsOut) {
  $p = "$l".Trim()
  if (-not $p) { continue }
  if ($p -notlike "$nmSrc*") { continue }
  $rel = $p.Substring($nmSrc.Length).TrimStart('\')
  robocopy $p (Join-Path $nmDst $rel) /E /NFL /NDL /NJH /NJS /NP | Out-Null
  $depCount++
}
"  生产依赖 $depCount 个 / $([math]::Round((Get-ChildItem $nmDst -Recurse -File | Measure-Object -Sum Length).Sum/1MB,1)) MB"

Write-Host '=== 4. asar 打包 ==='
# ⚠️ 坑（2026-11-30 第一次就踩了）：commander 里重复的 `--unpack-dir` 是**后者覆盖前者**，
#    写成 `--unpack-dir scripts --unpack-dir assets` 实际只解了 assets，
#    scripts 全留在 asar 里 → Electron 无法 spawn 里面的 .ps1/.mjs（asar 内文件不能直接执行）。
#    必须用一个 glob 表达式一次给全。
& node $asarCli pack $stage (Join-Path $wu 'resources\app.asar') --unpack-dir '{scripts,assets}' --unpack '**/*.node'
# `.node` 是原生模块（@napi-rs/canvas 之类），必须在 asar 外面，否则 dlopen 失败。
if ($LASTEXITCODE -ne 0) { throw 'asar pack 失败' }
$asarSize = [math]::Round((Get-Item (Join-Path $wu 'resources\app.asar')).Length / 1MB, 1)
Write-Host "  ✅ app.asar $asarSize MB"
"  unpacked: $((Get-ChildItem (Join-Path $wu 'resources\app.asar.unpacked') -Recurse -File -EA SilentlyContinue | Measure-Object).Count) 个文件"

Write-Host '=== 5. extraResources（代理内核 + 配置模板）==='
$binDst = Join-Path $wu 'resources\app.asar.unpacked\bin'
New-Item -ItemType Directory -Force -Path $binDst | Out-Null
robocopy (Join-Path $root 'resources\bin') $binDst /E /NFL /NDL /NJH /NJS /NP | Out-Null
$cfgDst = Join-Path $wu 'resources\app.asar.unpacked\config'
New-Item -ItemType Directory -Force -Path $cfgDst | Out-Null
# ⚠️ 绝不把个人配置打进包：user.json 有 API Key、schedule.json 是个人闹钟
robocopy (Join-Path $root 'config') $cfgDst /E /XF user.json schedule.json window-state.json *.log /NFL /NDL /NJH /NJS /NP | Out-Null
"  bin: $((Get-ChildItem $binDst -File -EA SilentlyContinue).Name -join ', ')"
"  config: $((Get-ChildItem $cfgDst -Recurse -File -EA SilentlyContinue | Measure-Object).Count) 个文件（已排除个人配置）"

Write-Host '=== 6. 成品核对 ==='
foreach ($f in @('XNOWPost.exe', 'resources\app.asar', 'resources\app.asar.unpacked\scripts\foxprofile-guard.ps1',
                 'resources\app.asar.unpacked\bin\xray.exe', 'resources\app.asar.unpacked\config\default.json')) {
  $p = Join-Path $wu $f
  if (Test-Path $p) { Write-Host "  ✅ $f" } else { Write-Host "  ❌ 缺 $f" }
}
$total = [math]::Round((Get-ChildItem $wu -Recurse -File | Measure-Object -Sum Length).Sum / 1MB, 0)
Write-Host "  总计 $total MB"
