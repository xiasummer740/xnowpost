$d = "$env:APPDATA\xnowpost"
$today = Get-Date -Format 'yyyy-MM-dd'
$schedLog = Join-Path $d "logs\scheduler-$today.log"
$appLog = Join-Path $d "logs\app-$today.log"
$out = "output\_diag\sched-monitor-172750.log"
$seenSched = 0; $seenApp = 0
if (Test-Path $schedLog) { $seenSched = (Get-Item $schedLog).Length }
if (Test-Path $appLog) { $seenApp = (Get-Item $appLog).Length }
"# monitor start $(Get-Date -Format 'HH:mm:ss')" | Out-File $out -Encoding UTF8
$end = (Get-Date).AddMinutes(50)
while ((Get-Date) -lt $end) {
  Start-Sleep -Seconds 5
  foreach ($pair in @(@{f=$schedLog;n='SCHED'}, @{f=$appLog;n='APP'})) {
    $f = $pair.f
    if (-not (Test-Path $f)) { continue }
    $len = (Get-Item $f).Length
    $seenVar = if ($pair.n -eq 'SCHED') { $seenSched } else { $seenApp }
    if ($len -gt $seenVar) {
      $fs = [System.IO.File]::Open($f, 'Open', 'Read', 'ReadWrite')
      $fs.Seek($seenVar, 'Begin') | Out-Null
      $sr = New-Object System.IO.StreamReader($fs)
      $chunk = $sr.ReadToEnd(); $sr.Close(); $fs.Close()
      $lines = $chunk -split "`r?`n" | Where-Object { $_.Trim() -ne '' }
      foreach ($l in $lines) { "[{0}] {1} {2}" -f (Get-Date -Format 'HH:mm:ss'), $pair.n, $l | Out-File $out -Append -Encoding UTF8 }
      if ($pair.n -eq 'SCHED') { $script:seenSched = $len } else { $script:seenApp = $len }
    }
  }
}
"# monitor end $(Get-Date -Format 'HH:mm:ss')" | Out-File $out -Append -Encoding UTF8
