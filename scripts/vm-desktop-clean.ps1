$ErrorActionPreference = 'Continue'
$desk = Join-Path $env:USERPROFILE 'Desktop'
$out = 'C:\Windows\Temp\xn-cleanup.txt'
$lines = New-Object System.Collections.ArrayList
function W($s) { [void]$lines.Add($s) }
$pre = @('cdp-', 'vmA-', 'vminstall', 'vm-install', 'install', 'i138', 'v138', 'ver138', 'XNOWPost-Setup')
$cut = Get-Date '2026-12-20 18:00:00'
$all = @(Get-ChildItem -LiteralPath $desk -Force)
W ("total_before=" + $all.Count)
$hits = @()
$skipped = @()
foreach ($f in $all) {
  $n = $f.Name
  $isMine = $false
  foreach ($p in $pre) { if ($n -like ($p + '*')) { $isMine = $true; break } }
  if (-not $isMine) { continue }
  if ($f.LastWriteTime -lt $cut) { $skipped += $f; continue }
  $hits += $f
}
W ("hits=" + $hits.Count + " skipped_old=" + $skipped.Count)
foreach ($f in $skipped) { W ("SKIP_OLD " + $f.Name + " @ " + $f.LastWriteTime) }
$deleted = 0
foreach ($f in $hits) {
  try {
    Remove-Item -LiteralPath $f.FullName -Recurse -Force -ErrorAction Stop
    $deleted++
  } catch {
    W ("KEEP_FAIL " + $f.Name + " :: " + $_.Exception.Message)
  }
}
W ("deleted=" + $deleted)
$rest = @(Get-ChildItem -LiteralPath $desk -Force)
W ("total_after=" + $rest.Count)
foreach ($f in $rest) { W ("LEFT " + $f.Name) }
$lines -join "`r`n" | Set-Content $out -Encoding ASCII
