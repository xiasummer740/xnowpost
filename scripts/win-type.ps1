<#
.SYNOPSIS
  往 XNOWPost 窗口指定坐标点击后粘贴一段文本（剪贴板 + Ctrl+V）。
.PARAMETER X / Y     窗口内相对坐标（点击点，通常是输入框）
.PARAMETER TextFile  要粘贴的文本文件（UTF8）
.PARAMETER DelayMs   粘贴后等待毫秒
#>
param(
  [Parameter(Mandatory=$true)][int]$X,
  [Parameter(Mandatory=$true)][int]$Y,
  [string]$TextFile = '',
  [int]$DelayMs = 1200,
  [switch]$Enter
)
$ErrorActionPreference = 'Stop'
Add-Type @'
using System;
using System.Runtime.InteropServices;
public class W32Type {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, IntPtr e);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int n);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
}
'@
$p = Get-Process -Name XNOWPost -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if (-not $p) { Write-Host '未找到带窗口的 XNOWPost 进程'; exit 1 }
$h = $p.MainWindowHandle
[W32Type]::ShowWindow($h, 9) | Out-Null
[W32Type]::SetForegroundWindow($h) | Out-Null
Start-Sleep -Milliseconds 250

if ($TextFile) {
  Set-Clipboard -Value (Get-Content -Raw -Encoding UTF8 $TextFile)
}
$r = New-Object W32Type+RECT
[W32Type]::GetWindowRect($h, [ref]$r) | Out-Null
$sx = $r.Left + $X
$sy = $r.Top + $Y
[W32Type]::SetCursorPos($sx, $sy) | Out-Null
Start-Sleep -Milliseconds 120
[W32Type]::mouse_event(0x0002, 0, 0, 0, [IntPtr]::Zero)
[W32Type]::mouse_event(0x0004, 0, 0, 0, [IntPtr]::Zero)
Start-Sleep -Milliseconds 250

if ($TextFile) {
  $wsh = New-Object -ComObject WScript.Shell
  $wsh.SendKeys('^a')
  Start-Sleep -Milliseconds 120
  $wsh.SendKeys('^v')
  Start-Sleep -Milliseconds 400
}
if ($Enter) { (New-Object -ComObject WScript.Shell).SendKeys('{ENTER}') }
Start-Sleep -Milliseconds $DelayMs
Write-Host "已点击窗口内 ($X,$Y) → 屏幕 ($sx,$sy) 并粘贴 $(if($TextFile){$TextFile}else{'(无)'})"
