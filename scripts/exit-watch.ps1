# exit-watch.ps1 —— 出口巡检（只读，不改任何配置）
#
# 每跑一次：逐个环境走自己的 socks5 端口问 ip-api，拿出口 IP / 城市 / 时区 / ASN，
# 与 profiles.json 里写的 timezone 比对。时区不一致 = 平台扣分项，必须点名。
#
# 用法（A 机）：
#   pwsh -NoProfile -File scripts\exit-watch.ps1
#   pwsh -NoProfile -File scripts\exit-watch.ps1 -OutDir 'C:\XNOWPost-data\logs\exit-watch'
#
# 产物：
#   <OutDir>\latest.json      最近一次的完整结果（含每行）
#   <OutDir>\yyyy-MM-dd.log   每次一行的汇总
#   <OutDir>\alert.log        只有「有时区不符 / 探不到出口」才写，追加
#
# 判据：mismatch > 0 或 noProbe > 0 → 退出码 1（便于计划任务/上层判断）

param(
    [string]$ProfilesPath = (Join-Path $env:LOCALAPPDATA 'FoxProfile\profiles.json'),
    [string]$OutDir = 'C:\XNOWPost-data\logs\exit-watch',
    [int]$TimeoutSec = 7,
    [int]$MaxEnvs = 0
)

$ErrorActionPreference = 'Continue'

if (-not (Test-Path -LiteralPath $ProfilesPath)) {
    Write-Output "找不到 profiles.json：$ProfilesPath"
    exit 2
}

New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

try {
    $data = Get-Content -LiteralPath $ProfilesPath -Raw -Encoding UTF8 | ConvertFrom-Json
} catch {
    Write-Output "profiles.json 解析失败：$($_.Exception.Message)"
    exit 2
}

$keys = @($data.PSObject.Properties.Name | Sort-Object)
if ($MaxEnvs -gt 0) { $keys = @($keys | Select-Object -First $MaxEnvs) }

$rows = New-Object System.Collections.ArrayList

foreach ($k in $keys) {
    $v = $data.$k
    $proxy = [string]$v.proxy
    $port = ($proxy -replace '^.*:', '')
    $tzProfile = [string]$v.timezone

    $body = ''
    if ($port -match '^\d+$') {
        $raw = & curl.exe -s --max-time $TimeoutSec --socks5-hostname ("127.0.0.1:" + $port) `
            'http://ip-api.com/json/?fields=status,query,as,isp,city,regionName,timezone,hosting'
        if ($raw -is [array]) { $raw = $raw -join ' ' }
        $body = [string]$raw
    }

    $ip = ''; $asn = ''; $isp = ''; $city = ''; $region = ''; $tzExit = ''; $hosting = $false
    if ($body -match '"query"\s*:\s*"([^"]*)"')      { $ip     = $Matches[1] }
    if ($body -match '"as"\s*:\s*"([^"]*)"')         { $asn    = $Matches[1] }
    if ($body -match '"isp"\s*:\s*"([^"]*)"')        { $isp    = $Matches[1] }
    if ($body -match '"city"\s*:\s*"([^"]*)"')       { $city   = $Matches[1] }
    if ($body -match '"regionName"\s*:\s*"([^"]*)"') { $region = $Matches[1] }
    if ($body -match '"timezone"\s*:\s*"([^"]*)"')   { $tzExit = $Matches[1] }
    if ($body -match '"hosting"\s*:\s*true')         { $hosting = $true }

    $ok = ($tzExit -ne '')
    $mismatch = ($ok -and $tzProfile -ne '' -and $tzExit -ne $tzProfile)

    [void]$rows.Add([pscustomobject]@{
        env       = $k
        port      = $port
        ip        = $ip
        city      = $city
        region    = $region
        isp       = $isp
        asn       = $asn
        hosting   = $hosting
        profileTz = $tzProfile
        exitTz    = $tzExit
        probed    = $ok
        mismatch  = $mismatch
    })
}

$stamp = Get-Date -Format 'yyyy-MM-dd HH:mm:ss'
$probed   = @($rows | Where-Object { $_.probed })
$bad      = @($rows | Where-Object { $_.mismatch })
$noProbe  = @($rows | Where-Object { -not $_.probed })
$asnTop   = ($probed | Group-Object asn | Sort-Object Count -Descending | Select-Object -First 3 |
             ForEach-Object { "$($_.Name)×$($_.Count)" }) -join '，'

$result = [pscustomobject]@{
    checkedAt   = $stamp
    profilePath = $ProfilesPath
    total       = $rows.Count
    probed      = $probed.Count
    mismatch    = $bad.Count
    noProbe     = $noProbe.Count
    asnTop3     = $asnTop
    rows        = $rows
}
$result | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $OutDir 'latest.json') -Encoding UTF8

$dayLog = Join-Path $OutDir ((Get-Date -Format 'yyyy-MM-dd') + '.log')
Add-Content -LiteralPath $dayLog -Encoding UTF8 -Value (
    "[{0}] 总{1} 探到{2} 时区不符{3} 探不到{4} | ASN {5}" -f
    $stamp, $rows.Count, $probed.Count, $bad.Count, $noProbe.Count, $asnTop
)

$problems = @()
foreach ($r in $bad)     { $problems += "疑似时区不符 $($r.env)：指纹写 $($r.profileTz)，实际出口 $($r.exitTz)（$($r.city) $($r.ip)）" }
foreach ($r in $noProbe) { $problems += "出口探不到 $($r.env)：端口 $($r.port) 没有回应（可能没在跑，或代理挂了）" }

if ($problems.Count -gt 0) {
    Add-Content -LiteralPath (Join-Path $OutDir 'alert.log') -Encoding UTF8 -Value (
        "[{0}] {1} 项异常" -f $stamp, $problems.Count
    )
    foreach ($p in $problems) {
        Add-Content -LiteralPath (Join-Path $OutDir 'alert.log') -Encoding UTF8 -Value ("    " + $p)
    }
}

Write-Output ("[{0}] 总{1} 探到{2} 时区不符{3} 探不到{4}" -f $stamp, $rows.Count, $probed.Count, $bad.Count, $noProbe.Count)
foreach ($p in $problems) { Write-Output ("  · " + $p) }

if ($problems.Count -gt 0) { exit 1 }
exit 0
