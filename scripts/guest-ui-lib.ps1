# 虚拟机内「真实鼠标键盘」公共函数库（被 guest-ui.ps1 拼在每个动作脚本前面）
# 只用 user32 的真事件：SetCursorPos 移光标、mouse_event 按下抬起、Ctrl+V 粘贴文本。
# 不碰任何配置文件，所有改动都通过界面点击发生 —— 等价于人在 guest 桌面上操作。
# 注意：输出统一用英文标记，避免 guest 中文代码页回读乱码。

Add-Type -AssemblyName System.Windows.Forms | Out-Null
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class XU {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, IntPtr e);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern IntPtr FindWindow(string cls, string name);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
}
"@

# Windows 的前台锁：后台进程直接 SetForegroundWindow 会被静默忽略（我们踩到了 ——
# 截图还停在浏览器上，后续按键全打进了错误的窗口）。
# 老办法：先模拟一次 ALT 键让系统认为「用户有输入」，再 SetForegroundWindow 就放行。
function ForceForeground([IntPtr]$h) {
  if ($h -eq [IntPtr]::Zero) { return $false }
  [XU]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero)
  [XU]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 120
  if ([XU]::IsIconic($h)) { [XU]::ShowWindow($h, 9) | Out-Null }   # SW_RESTORE
  [XU]::BringWindowToTop($h) | Out-Null
  [XU]::SetForegroundWindow($h) | Out-Null
  Start-Sleep -Milliseconds 350
  [XU]::SetForegroundWindow($h) | Out-Null
  Start-Sleep -Milliseconds 200
  return $true
}

$script:Log = New-Object System.Collections.Generic.List[string]
function Say([string]$m) { $script:Log.Add($m); Write-Output $m }

# 把 xnowpost 主窗口拉到前台并最大化（坐标才可预期）
function FocusApp {
  # FindWindow 按标题找不到（Electron 的窗口标题带隐藏字符），改成按进程主窗口句柄
  $p = Get-Process -Name XNOWPost -ErrorAction SilentlyContinue |
       Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
  if (-not $p) { Say 'FAIL find-process'; return $false }
  $h = $p.MainWindowHandle
  Say ("INFO title={0}" -f $p.MainWindowTitle)
  [XU]::ShowWindow($h, 3) | Out-Null   # SW_MAXIMIZE
  ForceForeground $h | Out-Null
  Start-Sleep -Milliseconds 600
  $r = New-Object XU+RECT
  [XU]::GetWindowRect($h, [ref]$r) | Out-Null
  Say ("INFO window={0},{1} {2}x{3}" -f $r.Left, $r.Top, ($r.Right - $r.Left), ($r.Bottom - $r.Top))
  return $true
}

function Click([int]$x, [int]$y, [int]$pause = 220) {
  [XU]::SetCursorPos($x, $y) | Out-Null
  Start-Sleep -Milliseconds 90
  [XU]::mouse_event(0x0002, 0, 0, 0, [IntPtr]::Zero)   # LEFT DOWN
  Start-Sleep -Milliseconds 60
  [XU]::mouse_event(0x0004, 0, 0, 0, [IntPtr]::Zero)   # LEFT UP
  Start-Sleep -Milliseconds $pause
  Say ("OK click {0},{1}" -f $x, $y)
}

function DClick([int]$x, [int]$y) {
  Click $x $y 120
  Click $x $y 220
  Say ("OK dclick {0},{1}" -f $x, $y)
}

# 粘贴一段文本：先进剪贴板，再按 Ctrl+V（真人也是这么填长密码/密钥的）
function Paste([string]$text) {
  try { Set-Clipboard -Value $text -ErrorAction Stop }
  catch { [System.Windows.Forms.Clipboard]::SetText($text) }
  Start-Sleep -Milliseconds 120
  [XU]::keybd_event(0x11, 0, 0, [UIntPtr]::Zero)            # CTRL down
  [XU]::keybd_event(0x56, 0, 0, [UIntPtr]::Zero)            # V down
  Start-Sleep -Milliseconds 60
  [XU]::keybd_event(0x56, 0, 2, [UIntPtr]::Zero)            # V up
  [XU]::keybd_event(0x11, 0, 2, [UIntPtr]::Zero)            # CTRL up
  Start-Sleep -Milliseconds 200
  Say ("OK paste len={0}" -f $text.Length)
}

# 单键：TAB / ENTER / ESC / BACKSPACE / CTRL+A / CTRL+V ...
function Keys([string]$seq) {
  [System.Windows.Forms.SendKeys]::SendWait($seq)
  Start-Sleep -Milliseconds 180
  Say ("OK keys {0}" -f $seq)
}

# 覆盖输入框里的旧值：Ctrl+A（真 keybd_event）→ Ctrl+V。
# SendKeys 发不进 Electron 的输入框（BS 删不动、^a 选不中，都是踩出来的），
# 只有 keybd_event 这一层才对得上。
function ReplaceText([string]$text) {
  try { Set-Clipboard -Value $text -ErrorAction Stop } catch { [System.Windows.Forms.Clipboard]::SetText($text) }
  Start-Sleep -Milliseconds 120
  [XU]::keybd_event(0x11, 0, 0, [UIntPtr]::Zero)
  [XU]::keybd_event(0x41, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 70
  [XU]::keybd_event(0x41, 0, 2, [UIntPtr]::Zero)
  [XU]::keybd_event(0x11, 0, 2, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 120
  [XU]::keybd_event(0x11, 0, 0, [UIntPtr]::Zero)
  [XU]::keybd_event(0x56, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 70
  [XU]::keybd_event(0x56, 0, 2, [UIntPtr]::Zero)
  [XU]::keybd_event(0x11, 0, 2, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 220
  Say ("OK replace len={0}" -f $text.Length)
}

function WaitMs([int]$ms) { Start-Sleep -Milliseconds $ms; Say ("OK wait {0}" -f $ms) }

# 把某个环境的浏览器窗口拉到前台（窗口标题形如「TK22 — TikTok Studio — …」）
# 多开时这是唯一可靠的定位方式：不按标题找，点击就会落到别的号窗口上。
function FocusBrowser([string]$tag) {
  for ($i = 0; $i -lt 40; $i++) {
    $p = Get-Process -Name camoufox, chrome, msedge, firefox -ErrorAction SilentlyContinue |
         Where-Object { $_.MainWindowTitle -and $_.MainWindowTitle -like "*$tag*" } | Select-Object -First 1
    if ($p) {
      [XU]::ShowWindow($p.MainWindowHandle, 3) | Out-Null
      ForceForeground $p.MainWindowHandle | Out-Null
      Start-Sleep -Milliseconds 700
      Say ("OK browser {0} pid={1}" -f $p.MainWindowTitle, $p.Id)
      return $true
    }
    Start-Sleep -Milliseconds 1500
  }
  Say ("FAIL browser-not-found {0}" -f $tag)
  return $false
}

# 当前前台窗口是谁（排查点击落错窗口）
function WhoForeground {
  $h = [XU]::GetForegroundWindow()
  $p = Get-Process | Where-Object { $_.MainWindowHandle -eq $h } | Select-Object -First 1
  if ($p) { Say ("INFO foreground={0} pid={1}" -f $p.MainWindowTitle, $p.Id) } else { Say 'INFO foreground=?' }
}

# 地址栏导航（Ctrl+L → 粘贴 → 回车）。
# 用它是因为 TikTok 登录首屏会在「扫码」和「账号密码」之间随机切换，
# 点到二维码页就白跑一轮；直接进 /login/phone-or-email/email 表单页最稳定。
function GoUrl([string]$url) {
  try { Set-Clipboard -Value $url -ErrorAction Stop } catch { [System.Windows.Forms.Clipboard]::SetText($url) }
  Start-Sleep -Milliseconds 150
  [XU]::keybd_event(0x11, 0, 0, [UIntPtr]::Zero)
  [XU]::keybd_event(0x4C, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 80
  [XU]::keybd_event(0x4C, 0, 2, [UIntPtr]::Zero)
  [XU]::keybd_event(0x11, 0, 2, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 250
  [XU]::keybd_event(0x11, 0, 0, [UIntPtr]::Zero)
  [XU]::keybd_event(0x56, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 80
  [XU]::keybd_event(0x56, 0, 2, [UIntPtr]::Zero)
  [XU]::keybd_event(0x11, 0, 2, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 350
  [XU]::keybd_event(0x0D, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 80
  [XU]::keybd_event(0x0D, 0, 2, [UIntPtr]::Zero)
  Say ("OK go-url {0}" -f $url)
}

# 组合键（Ctrl + 某个 VK）。SendKeys 在 Electron 里不生效，只能走 keybd_event。
function CtlKey([byte]$vk) {
  [XU]::keybd_event(0x11, 0, 0, [UIntPtr]::Zero)
  [XU]::keybd_event($vk, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 80
  [XU]::keybd_event($vk, 0, 2, [UIntPtr]::Zero)
  [XU]::keybd_event(0x11, 0, 2, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 250
  Say ("OK ctrl+0x{0:x2}" -f $vk)
}

function PressKey([byte]$vk) {
  [XU]::keybd_event($vk, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 70
  [XU]::keybd_event($vk, 0, 2, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 250
  Say ("OK key 0x{0:x2}" -f $vk)
}

# 用软件自带的命令面板跳页（Ctrl+K → 输入页面名 → 回车）。
# 左侧导航的 y 坐标会随页面滚动漂移，点错过好几次（封禁档案 / 养号设置 / 任务设定 混着中招）。
function GoPage([string]$name) {
  CtlKey 0x4B            # Ctrl+K
  Start-Sleep -Milliseconds 700
  try { Set-Clipboard -Value $name -ErrorAction Stop } catch { [System.Windows.Forms.Clipboard]::SetText($name) }
  Start-Sleep -Milliseconds 150
  [XU]::keybd_event(0x11, 0, 0, [UIntPtr]::Zero)
  [XU]::keybd_event(0x56, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 70
  [XU]::keybd_event(0x56, 0, 2, [UIntPtr]::Zero)
  [XU]::keybd_event(0x11, 0, 2, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 700
  PressKey 0x0D          # Enter
  Start-Sleep -Milliseconds 1800
  Say ("OK go-page {0}" -f $name)
}

# 滚轮：steps > 0 往下滚，< 0 往上滚（120 = 标准一格）
function Scroll([int]$steps) {
  for ($i = 0; $i -lt [math]::Abs($steps); $i++) {
    $d = if ($steps -gt 0) { [uint32]4294967176 } else { [uint32]120 }
    [XU]::mouse_event(0x0800, 0, 0, $d, [IntPtr]::Zero)
    Start-Sleep -Milliseconds 140
  }
  Say ("OK scroll {0}" -f $steps)
}
