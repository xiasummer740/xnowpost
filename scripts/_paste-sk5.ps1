# 把一批「各种分隔符」的 SK5 粘进 SK5 分配页的粘贴区，只为看识别条数与认证标记。
# 只粘不点按钮 —— 不写清单、不动台账。
param([string]$Text, [int]$ClickX = 650, [int]$ClickY = 300)
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class W {
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, IntPtr pid);
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool f);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, IntPtr e);
  [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr h);
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, System.Text.StringBuilder s, int n);
  public struct RECT { public int Left, Top, Right, Bottom; }
}
"@
Add-Type -AssemblyName System.Windows.Forms

$procs = Get-Process -Name XNOWPost -ErrorAction SilentlyContinue
if (-not $procs) { "❌ 没找到 XNOWPost"; exit 1 }
$hwnd = ($procs | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1).MainWindowHandle
if ($hwnd -eq 0) {
  # 退一步：枚举里挑面积最大的可见顶层窗口
  $cand = $procs | ForEach-Object { $_.MainWindowHandle } | Where-Object { $_ -ne 0 }
  if (-not $cand) { "❌ 没有主窗口句柄"; exit 1 }
  $hwnd = $cand[0]
}

$fg = [W]::GetForegroundWindow()
$fgT = [W]::GetWindowThreadProcessId($fg, [IntPtr]::Zero)
$me = [W]::GetCurrentThreadId()
if ($fgT -ne $me) { [W]::AttachThreadInput($me, $fgT, $true) | Out-Null }
[W]::ShowWindow($hwnd, 9) | Out-Null
[W]::BringWindowToTop($hwnd) | Out-Null
[W]::SetForegroundWindow($hwnd) | Out-Null
if ($fgT -ne $me) { [W]::AttachThreadInput($me, $fgT, $false) | Out-Null }
Start-Sleep -Milliseconds 500

$r = New-Object W+RECT
[W]::GetWindowRect($hwnd, [ref]$r) | Out-Null
$sx = $r.Left + $ClickX
$sy = $r.Top + $ClickY
[W]::SetCursorPos($sx, $sy) | Out-Null
Start-Sleep -Milliseconds 200
[W]::mouse_event(0x0002, 0, 0, 0, [IntPtr]::Zero)
Start-Sleep -Milliseconds 80
[W]::mouse_event(0x0004, 0, 0, 0, [IntPtr]::Zero)
Start-Sleep -Milliseconds 400

Set-Clipboard -Value $Text
Start-Sleep -Milliseconds 300
[System.Windows.Forms.SendKeys]::SendWait("^a")
Start-Sleep -Milliseconds 150
[System.Windows.Forms.SendKeys]::SendWait("^v")
Start-Sleep -Milliseconds 900
"已粘贴 → 点击点 ($sx,$sy)"
