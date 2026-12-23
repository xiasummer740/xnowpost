# cdp-eval.ps1 —— 通过 Chrome DevTools Protocol 在页面里执行 JS
# 为什么用它：界面自动化被两件事卡住 —— ① Chrome 的 self-XSS 粘贴保护
# ② guest 微软拼音的全角模式把 $ ( [ 转成 ￥ （ 【。CDP 直接发表达式，两条都不受影响。
# 前提：程序启动时带 --remote-debugging-port=9222
# 用法：powershell -ExecutionPolicy Bypass -File C:\Users\yg\cdp-eval.ps1 -JsFile C:\Users\yg\job.js -Out C:\Users\yg\job.out
param(
  [Parameter(Mandatory = $true)][string]$JsFile,
  [int]$Port = 9222,
  [string]$Out = '',
  [int]$TimeoutSec = 150
)

$ErrorActionPreference = 'Stop'
$result = [ordered]@{ ok = $false; step = ''; payload = '' }

try {
  # 1) 找页面 target
  $result.step = 'list-targets'
  $targets = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/json" -TimeoutSec 10
  $page = $targets | Where-Object { $_.type -eq 'page' } | Select-Object -First 1
  if (-not $page) { throw '没有可用的 page target（程序可能没带 --remote-debugging-port 启动）' }
  $result.payload = $page.webSocketDebuggerUrl

  # 2) 连 WebSocket
  $result.step = 'connect'
  $ws = New-Object System.Net.WebSockets.ClientWebSocket
  $ct = [System.Threading.CancellationToken]::None
  $ws.ConnectAsync([Uri]$page.webSocketDebuggerUrl, $ct).Wait(15000) | Out-Null
  if ($ws.State -ne 'Open') { throw "WebSocket 未连上，状态 $($ws.State)" }

  # 3) 发 Runtime.evaluate
  $result.step = 'evaluate'
  $js = [IO.File]::ReadAllText($JsFile, [Text.Encoding]::UTF8)
  $msgObj = @{
    id     = 1
    method = 'Runtime.evaluate'
    params = @{
      expression     = $js
      awaitPromise   = $true
      returnByValue  = $true
      timeout        = $TimeoutSec * 1000
      userGesture    = $true
    }
  }
  $json = $msgObj | ConvertTo-Json -Depth 8 -Compress
  $bytes = [Text.Encoding]::UTF8.GetBytes($json)
  $seg = New-Object 'System.ArraySegment[byte]' -ArgumentList @(,$bytes)
  $ws.SendAsync($seg, [System.Net.WebSockets.WebSocketMessageType]::Text, $true, $ct).Wait(15000) | Out-Null

  # 4) 收响应（可能分片 / 可能先收到事件消息）
  $result.step = 'receive'
  $deadline = (Get-Date).AddSeconds($TimeoutSec)
  $buf = New-Object byte[] 262144
  $final = $null
  while ((Get-Date) -lt $deadline) {
    $ms = New-Object System.IO.MemoryStream
    $more = $true
    while ($more) {
      # 用带超时的 Wait 代替 .Result 同步阻塞：超时即抛错退出，避免无限挂死，
      # 也不会在同一 socket 上并发第二个 ReceiveAsync
      $rem = [int]($deadline - (Get-Date)).TotalMilliseconds
      if ($rem -le 0) { throw "收数据超时（${TimeoutSec}s 内页面无响应）" }
      $task = $ws.ReceiveAsync((New-Object 'System.ArraySegment[byte]' -ArgumentList @(,$buf)), $ct)
      if (-not $task.Wait($rem)) { throw "收数据超时（${TimeoutSec}s 内页面无响应）" }
      $r = $task.Result
      if ($r.MessageType -eq [System.Net.WebSockets.WebSocketMessageType]::Close) { $more = $false; break }
      $ms.Write($buf, 0, $r.Count)
      $more = -not $r.EndOfMessage
    }
    if (-not $more -and $ms.Length -eq 0) { continue }
    $text = [Text.Encoding]::UTF8.GetString($ms.ToArray())
    if (-not $text) { continue }
    $obj = $text | ConvertFrom-Json
    # 只认我们发的 id=1 的回执
    if ($obj.id -eq 1) { $final = $obj; break }
  }
  if (-not $final) { throw '等回执超时' }

  $result.ok = $true
  $result.step = 'done'
  if ($final.result.exceptionDetails) {
    $result.payload = 'EXCEPTION: ' + ($final.result.exceptionDetails.text)
    if ($final.result.exceptionDetails.exception.description) {
      $result.payload += ' | ' + $final.result.exceptionDetails.exception.description
    }
    $result.ok = $false
  } else {
    $result.payload = [string]$final.result.result.value
  }

  try { $ws.CloseAsync([System.Net.WebSockets.WebSocketCloseStatus]::NormalClosure, 'done', $ct).Wait(3000) | Out-Null } catch { }
} catch {
  $result.payload = 'ERROR: ' + $_.Exception.Message
}

$text = ($result | ConvertTo-Json -Depth 4)
if ($Out) {
  # 覆盖前先备份，目录不存在则创建：避免 -Out 指向已有文件时静默清空
  $dir = Split-Path -Parent $Out
  if ($dir -and -not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
  if (Test-Path $Out) { Copy-Item $Out "$Out.bak" -Force }
  [IO.File]::WriteAllText($Out, $text, (New-Object System.Text.UTF8Encoding $false))
}
Write-Output $text
# 失败时用非零退出码，调用方不能只看 stdout 就当作成功
if (-not $result.ok) { exit 1 }
