param(
  [Parameter(Mandatory = $true)][string]$Server,
  [Parameter(Mandatory = $true)][string]$Token,
  [string]$Target = 'http://127.0.0.1:3080',
  [string]$Profile = 'web',
  [switch]$SkipPlugin,
  [switch]$DryRun
)

# dsh-mobile-relay 一键安装（Windows）
#   .\install.ps1 -Server http://1.2.3.4:8081 -Token xxxx
$ErrorActionPreference = 'Stop'
$Server = $Server.TrimEnd('/')
$InstallDir = Join-Path $env:LOCALAPPDATA 'dsh-relay'
$StartupDir = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup'
$RepoRoot = Split-Path -Parent $PSScriptRoot

function Step([string]$Text) { Write-Host "==> $Text" -ForegroundColor Cyan }
function Action([string]$Text) {
  Write-Host "    $Text"
  if (-not $DryRun) { Invoke-Expression $Text }
}

Step '检查 Node'
$node = Get-Command node -ErrorAction SilentlyContinue
if ($null -eq $node) { throw '没有找到 node，请先安装 Node 20+：https://nodejs.org' }
$version = (& node --version).TrimStart('v')
$major = [int]($version.Split('.')[0])
if ($major -lt 20) { throw "Node 版本过低：$version（需要 20+）" }
Write-Host "    node $version"

if (-not $SkipPlugin) {
  Step "安装插件到 profile: $Profile"
  $dsh = Get-Command dsh -ErrorAction SilentlyContinue
  if ($null -ne $dsh) {
    Action "dsh plugin --profile $Profile add dsh-mobile-chat"
  } else {
    Action "npx -y @deepseek-ai/dsh plugin --profile $Profile add dsh-mobile-chat"
  }
}

Step '生成客户端脚本'
if (-not $DryRun) { New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null }
$batPath = Join-Path $InstallDir 'start-client.bat'
$logPath = Join-Path $InstallDir 'relay-client.log'
Write-Host "    $batPath"
if (-not $DryRun) {
  $lines = @(
    '@echo off',
    'setlocal',
    "set SERVER=$Server",
    "set TOKEN=$Token",
    "set TARGET=$Target",
    ":loop",
    'node "' + (Join-Path $InstallDir 'client.mjs') + '" --server %SERVER% --token %TOKEN% --target %TARGET% --parallel 12 >> "' + $logPath + '" 2>&1',
    'timeout /t 5 /nobreak >nul',
    'goto loop'
  )
  Set-Content -Path $batPath -Value $lines -Encoding ascii
}

$vbsPath = Join-Path $InstallDir 'start-hidden.vbs'
Write-Host "    $vbsPath"
if (-not $DryRun) {
  $vbs = 'CreateObject("WScript.Shell").Run "cmd /c ""' + $batPath + '""", 0, False'
  Set-Content -Path $vbsPath -Value $vbs -Encoding ascii
}

Step '复制客户端程序'
$srcClient = Join-Path $RepoRoot 'client.mjs'
if (Test-Path $srcClient) {
  Write-Host "    $srcClient -> $InstallDir"
  if (-not $DryRun) { Copy-Item $srcClient (Join-Path $InstallDir 'client.mjs') -Force }
} else {
  Write-Host '    未找到 client.mjs（用 npm 全局安装时可忽略）'
}

Step '设置开机自启'
$startupVbs = Join-Path $StartupDir 'DSH-Relay-Client.vbs'
Write-Host "    $startupVbs"
if (-not $DryRun) {
  $vbs = 'CreateObject("WScript.Shell").Run "wscript.exe //B ""' + $vbsPath + '""", 0, False'
  Set-Content -Path $startupVbs -Value $vbs -Encoding ascii
}

Step '启动客户端'
if (-not $DryRun) {
  Start-Process -FilePath 'wscript.exe' -ArgumentList @('//B', $vbsPath) -WindowStyle Hidden
  Start-Sleep -Seconds 6
}

Step '自检'
if (-not $DryRun) {
  & node (Join-Path $RepoRoot 'bin.mjs') doctor --server $Server
}

Write-Host ''
Write-Host '完成。手机打开：' -ForegroundColor Green
Write-Host "  $Server/m" -ForegroundColor Green
Write-Host '在电脑上点 DSH 顶栏的手机图标，扫码配对即可。'
