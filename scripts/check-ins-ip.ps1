#check-ins-ip.ps1
<#
  Instagram 登录页可达性检测（唯一准的判据：直接打 ins 登录页看返回码）

  背景（2026-12-02）：第三方 IP 信誉站查不出 Instagram 封禁。
  实测 157.238.145.123（被 IG 封登录页）与 205.238.47.147（正常）
  在 scamalytics 上的欺诈分、黑名单标记完全一样（都是 10 分 Low Risk）。
  IG 的风控是 Meta 私有评分，不进任何公开黑名单 → 只能自己打登录页看。

  用法（在项目根目录）：
    powershell -File scripts\check-ins-ip.ps1                    # 测 proxy-nodes.json 里全部节点
    powershell -File scripts\check-ins-ip.ps1 -Only 0,1,2        # 只测指定序号
    powershell -File scripts\check-ins-ip.ps1 -Url "https://www.tiktok.com/login"   # 换目标

  判定：
    200 = 可用（登录页能打开，可以登号）
    429 = 被限流/标记（IG 拒绝这个 IP 访问登录页，换 IP 段）
    000 = 连不上（节点本身挂了或密码错）
    其他 = 异常，人工看
#>
param(
  [string]$NodesFile = "E:\software\XNOWPost-data\data\proxy-nodes.json",
  [int[]]$Only = @(),
  [string]$Url = "https://www.instagram.com/accounts/login/",
  [int]$Timeout = 15
)

$UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36"

if (-not (Test-Path $NodesFile)) { Write-Host "找不到节点文件: $NodesFile" -ForegroundColor Red; exit 1 }
$j = Get-Content $NodesFile -Raw | ConvertFrom-Json
$nodes = @($j.nodes)
if ($Only.Count -gt 0) { $nodes = @($nodes | Where-Object { $Only -contains $_.index }) }
if ($nodes.Count -eq 0) { Write-Host "没有要测的节点" -ForegroundColor Yellow; exit 1 }

Write-Host ""
Write-Host "目标: $Url" -ForegroundColor Cyan
Write-Host "节点: $($nodes.Count) 个" -ForegroundColor Cyan
Write-Host ("-" * 78)
Write-Host ("{0,-10} {1,-17} {2,-6} {3}" -f "节点", "IP", "状态", "判定")
Write-Host ("-" * 78)

$ok = 0; $blocked = 0; $dead = 0; $other = 0
$result = @()

foreach ($n in $nodes) {
  $proxy = "socks5h://$($n.user):$($n.pass)@$($n.host):$($n.port)"
  $code = & curl.exe -s -o NUL -w "%{http_code}" -x $proxy -H "User-Agent: $UA" -H "Accept-Language: en-US,en;q=0.9" $Url --max-time $Timeout 2>$null
  if (-not $code) { $code = "000" }

  switch ($code) {
    "200" { $verdict = "可用"; $color = "Green";  $ok++ }
    "429" { $verdict = "IG 拒绝登录页"; $color = "Red"; $blocked++ }
    "000" { $verdict = "连不上"; $color = "DarkGray"; $dead++ }
    default { $verdict = "异常"; $color = "Yellow"; $other++ }
  }
  Write-Host ("proxy-{0,-3} {1,-17} {2,-6} {3}" -f $n.index, $n.host, $code, $verdict) -ForegroundColor $color
  $result += [pscustomobject]@{ index = $n.index; ip = $n.host; port = $n.port; code = $code; verdict = $verdict }
}

Write-Host ("-" * 78)
Write-Host ("合计: 可用 $ok · 被封 $blocked · 连不上 $dead · 异常 $other") -ForegroundColor Cyan
Write-Host ""
Write-Host "说明: 200 才敢用来登号；429 的段整段换掉，别一个个试。" -ForegroundColor DarkGray
Write-Host ""

$outDir = Split-Path $NodesFile -Parent
$outFile = Join-Path $outDir ("ins-ip-check-" + (Get-Date -Format "yyyyMMdd-HHmmss") + ".json")
$result | ConvertTo-Json -Depth 3 | Set-Content $outFile -Encoding UTF8
Write-Host "结果已存: $outFile" -ForegroundColor DarkGray
