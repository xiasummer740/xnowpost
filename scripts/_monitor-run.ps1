# 监测脚本（一次性）：把调度器/应用日志的新增行、以及 output/warmup/runs 的新文件写进一个日志
# 用法：pwsh -NoProfile -File scripts\_monitor-run.ps1 -Minutes 45 -Out output\_diag\monitor-<ts>.log
param(
  [int]$Minutes = 45,
  [string]$Out = "output\_diag\monitor.log"
)
$d = "$env:APPDATA\xnowpost"
$today = Get-Date -Format 'yyyy-MM-dd'
$schedLog = Join-Path $d "logs\scheduler-$today.log"
$appLog = Join-Path $d "logs\app-$today.log"
$outDir = Join-Path $d "output\$today"
$warmDir = Join-Path $d "data\warmup"
$runsDir = Join-Path $d "data\runs"

function Write-Out([string]$line) {
  "{0} {1}" -f (Get-Date -Format 'HH:mm:ss'), $line | Out-File $Out -Append -Encoding UTF8
}

$seen = @{}
foreach ($f in @($schedLog, $appLog)) {
  if (Test-Path $f) { $seen[$f] = (Get-Item $f).Length }
}
$seenOut = @{}; $seenWarm = @{}; $seenRuns = @{}
if (Test-Path $outDir) { Get-ChildItem $outDir | ForEach-Object { $seenOut[$_.Name] = $true } }
if (Test-Path $warmDir) { Get-ChildItem $warmDir | ForEach-Object { $seenWarm[$_.Name] = $true } }
if (Test-Path $runsDir) { Get-ChildItem $runsDir -Filter "$today-*.json" | ForEach-Object { $seenRuns[$_.Name] = $true } }

Write-Out "# monitor start（$Minutes 分钟）"
$end = (Get-Date).AddMinutes($Minutes)
while ((Get-Date) -lt $end) {
  Start-Sleep -Seconds 5
  foreach ($f in @($schedLog, $appLog)) {
    if (-not (Test-Path $f)) { continue }
    $len = (Get-Item $f).Length
    if (-not $seen.ContainsKey($f)) { $seen[$f] = 0 }
    if ($len -gt $seen[$f]) {
      try {
        $fs = [System.IO.File]::Open($f, 'Open', 'Read', 'ReadWrite')
        $fs.Seek($seen[$f], 'Begin') | Out-Null
        $sr = New-Object System.IO.StreamReader($fs)
        $chunk = $sr.ReadToEnd(); $sr.Close(); $fs.Close()
        foreach ($l in ($chunk -split "`r?`n" | Where-Object { $_.Trim() -ne '' })) {
          $tag = if ($f -eq $schedLog) { 'SCHED' } else { 'APP' }
          Write-Out "[$tag] $l"
        }
        $seen[$f] = $len
      } catch { }
    }
  }
  if (Test-Path $outDir) {
    foreach ($e in Get-ChildItem $outDir) {
      if (-not $seenOut.ContainsKey($e.Name)) {
        $seenOut[$e.Name] = $true
        Write-Out "[OUTPUT] 新会话目录 $($e.Name)"
      }
    }
  }
  if (Test-Path $warmDir) {
    foreach ($e in Get-ChildItem $warmDir) {
      if (-not $seenWarm.ContainsKey($e.Name)) {
        $seenWarm[$e.Name] = $true
        Write-Out "[WARMUP] 新证据 $($e.Name)"
      }
    }
  }
  if (Test-Path $runsDir) {
    foreach ($e in Get-ChildItem $runsDir -Filter "$today-*.json") {
      if (-not $seenRuns.ContainsKey($e.Name)) {
        $seenRuns[$e.Name] = $true
        Write-Out "[RUNS] 新轮次记录 $($e.Name)"
      }
    }
  }
}
Write-Out "# monitor end"
