param(
  [Parameter(Mandatory = $true)][string]$Expression,
  [int]$Port = 9333
)
# 通过 Chrome DevTools Protocol 在当前渲染进程里执行 JS，把结果按文本返回。
# 用途：核对界面上真实渲染的文本（比 OCR 截图可靠）。
$ErrorActionPreference = 'Stop'

$targets = (Invoke-WebRequest "http://127.0.0.1:$Port/json" -TimeoutSec 10 -UseBasicParsing).Content | ConvertFrom-Json
$page = $targets | Where-Object { $_.type -eq 'page' } | Select-Object -First 1
if (-not $page) { Write-Output '❌ 没有 page target'; exit 1 }

$ws = [System.Net.WebSockets.ClientWebSocket]::new()
$ws.ConnectAsync([Uri]$page.webSocketDebuggerUrl, [Threading.CancellationToken]::None).Wait(10000) | Out-Null

$payload = @{
  id     = 1
  method = 'Runtime.evaluate'
  params = @{
    expression    = $Expression
    returnByValue = $true
    awaitPromise  = $true
  }
} | ConvertTo-Json -Depth 8 -Compress

$bytes = [Text.Encoding]::UTF8.GetBytes($payload)
$seg = [ArraySegment[byte]]::new($bytes)
$ws.SendAsync($seg, [System.Net.WebSockets.WebSocketMessageType]::Text, $true, [Threading.CancellationToken]::None).Wait(10000) | Out-Null

$buf = New-Object byte[] 2097152
$sb = [Text.StringBuilder]::new()
do {
  $r = $ws.ReceiveAsync([ArraySegment[byte]]::new($buf), [Threading.CancellationToken]::None)
  $r.Wait(20000) | Out-Null
  [void]$sb.Append([Text.Encoding]::UTF8.GetString($buf, 0, $r.Result.Count))
} while (-not $r.Result.EndOfMessage)

$ws.Dispose()

$msg = $sb.ToString() | ConvertFrom-Json
if ($msg.result.exceptionDetails) {
  Write-Output ('❌ JS 异常: ' + $msg.result.exceptionDetails.text)
  Write-Output $msg.result.exceptionDetails.exception.description
  exit 1
}
$val = $msg.result.result.value
if ($null -eq $val) { Write-Output '(null)' } else { Write-Output $val }
