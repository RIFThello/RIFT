# Builds dist\RIFT.exe: a self-contained Windows x64 desktop app with an
# embedded portable Node.js runtime, the RIFT server/client, Three.js and
# WebView2 SDK assemblies (the game renders inside the app's own window).
#
# Requirements on the build machine:
#   - Windows PowerShell / PowerShell 7
#   - .NET Framework 4.x csc.exe (built into Windows)
#   - the project's node_modules\ws and a Windows x64 node.exe
#   - scripts\webview2\ with the WebView2 SDK assemblies (see below)
#
# Usage:
#   pwsh -File scripts\build-exe.ps1
#   pwsh -File scripts\build-exe.ps1 -NodeExe "C:\path\to\node.exe"

param(
  [string]$NodeExe = '',
  [string]$OutputDir = 'dist\legacy-singlefile',
  [string]$OutputName = 'RIFT-singlefile.exe'
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if (-not $NodeExe) {
  $candidates = @(
    'C:\Users\wangrenhui\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe',
    (Join-Path $env:ProgramFiles 'nodejs\node.exe')
  )
  $NodeExe = $candidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
}
if (-not $NodeExe -or -not (Test-Path -LiteralPath $NodeExe)) { throw '找不到 Windows x64 的 node.exe，请用 -NodeExe 指定路径。' }
$fx = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
$csc = Join-Path $fx 'csc.exe'
if (-not (Test-Path -LiteralPath $csc)) { throw "找不到 .NET Framework 编译器：$csc" }

$work = Join-Path $env:TEMP ('rift-exe-build-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
$stage = Join-Path $work 'stage'
$app = Join-Path $stage 'app'
$runtime = Join-Path $stage 'runtime'
$zip = Join-Path $work 'payload.zip'
$tempCs = Join-Path $work 'RiftLauncher.cs'
$rsp = Join-Path $work 'build.rsp'
try {
  New-Item -ItemType Directory -Force -Path $app, $runtime | Out-Null
  Write-Output 'Copying application files...'
  foreach ($dir in 'public', 'shared', 'server', 'vendor') {
    Copy-Item -LiteralPath (Join-Path $root $dir) -Destination (Join-Path $app $dir) -Recurse -Force
  }
  # Never ship local account data inside the executable.
  $dataDir = Join-Path $app 'server\data'
  if (Test-Path -LiteralPath $dataDir) { Remove-Item -LiteralPath $dataDir -Recurse -Force }
  Copy-Item -LiteralPath (Join-Path $root 'package.json') -Destination (Join-Path $app 'package.json') -Force
  $wsSrc = Join-Path $root 'node_modules\ws'
  if (-not (Test-Path -LiteralPath (Join-Path $wsSrc 'index.js'))) { throw '缺少 node_modules\ws，请先保留项目自带依赖。' }
  $wsDst = Join-Path $app 'node_modules\ws'
  New-Item -ItemType Directory -Force -Path (Split-Path -Parent $wsDst) | Out-Null
  Copy-Item -LiteralPath $wsSrc -Destination $wsDst -Recurse -Force
  Copy-Item -LiteralPath $NodeExe -Destination (Join-Path $runtime 'node.exe') -Force
  Write-Output ("Embedding Node runtime: {0:N1} MB" -f ((Get-Item -LiteralPath (Join-Path $runtime 'node.exe')).Length / 1MB))

  # WebView2 SDK: managed assemblies from Microsoft.Web.WebView2 1.0.4402.50
  # (lib\net462) and the win-x64 native loader. They are extracted with the
  # payload and resolved at runtime by RiftLauncher.cs, so RIFT.exe stays a
  # single file and never launches a separate browser window.
  $wvSrc = Join-Path $PSScriptRoot 'webview2'
  $wvFiles = 'Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.WinForms.dll', 'WebView2Loader.dll', 'LICENSE.txt', 'NOTICE.txt'
  foreach ($f in $wvFiles) {
    if (-not (Test-Path -LiteralPath (Join-Path $wvSrc $f))) {
      throw "缺少 WebView2 SDK 文件：$wvSrc\$f。请从 NuGet 包 Microsoft.Web.WebView2 1.0.4402.50 中取 lib\net462 的两个托管 dll 与 runtimes\win-x64\native\WebView2Loader.dll 放到 $wvSrc。"
    }
  }
  $wvDst = Join-Path $app 'webview2'
  New-Item -ItemType Directory -Force -Path $wvDst | Out-Null
  foreach ($f in $wvFiles) {
    Copy-Item -LiteralPath (Join-Path $wvSrc $f) -Destination (Join-Path $wvDst $f) -Force
  }
  Write-Output 'Embedding WebView2 SDK (embedded game window)...'

  Add-Type -AssemblyName System.IO.Compression.FileSystem
  Write-Output 'Compressing payload...'
  [System.IO.Compression.ZipFile]::CreateFromDirectory($stage, $zip, [System.IO.Compression.CompressionLevel]::Optimal, $false)
  Write-Output ("Payload: {0:N1} MB" -f ((Get-Item -LiteralPath $zip).Length / 1MB))

  $buildId = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.Substring(0, 12).ToLowerInvariant()
  $source = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'RiftLauncher.cs') -Raw -Encoding UTF8
  $source = $source.Replace('__BUILD_ID__', $buildId)
  [System.IO.File]::WriteAllText($tempCs, $source, (New-Object System.Text.UTF8Encoding($true)))

  $outDir = Join-Path $root $OutputDir
  New-Item -ItemType Directory -Force -Path $outDir | Out-Null
  $outExe = Join-Path $outDir $OutputName
  if (Test-Path -LiteralPath $outExe) { Remove-Item -LiteralPath $outExe -Force }

  $lines = New-Object System.Collections.Generic.List[string]
  $lines.Add('/nologo')
  $lines.Add('/target:winexe')
  $lines.Add('/platform:x64')
  $lines.Add('/optimize+')
  $lines.Add('/out:"' + $outExe + '"')
  $iconPath = Join-Path $PSScriptRoot 'rift.ico'
  if (Test-Path -LiteralPath $iconPath) { $lines.Add('/win32icon:"' + $iconPath + '"') }
  foreach ($ref in 'System.dll', 'System.Core.dll', 'System.Windows.Forms.dll', 'System.Drawing.dll', 'System.IO.Compression.dll', 'System.IO.Compression.FileSystem.dll') {
    $lines.Add('/reference:"' + (Join-Path $fx $ref) + '"')
  }
  $lines.Add('/reference:"' + (Join-Path $wvSrc 'Microsoft.Web.WebView2.Core.dll') + '"')
  $lines.Add('/reference:"' + (Join-Path $wvSrc 'Microsoft.Web.WebView2.WinForms.dll') + '"')
  $lines.Add('/resource:"' + $zip + '",payload.zip')
  $lines.Add('"' + $tempCs + '"')
  [System.IO.File]::WriteAllLines($rsp, $lines, (New-Object System.Text.UTF8Encoding($false)))

  Write-Output 'Compiling RIFT.exe...'
  $compileOutput = & $csc "@$rsp" 2>&1
  if ($LASTEXITCODE -ne 0) { $compileOutput | ForEach-Object { Write-Output $_ }; throw "csc failed with exit code $LASTEXITCODE" }
  if (-not (Test-Path -LiteralPath $outExe)) { throw '编译未生成 RIFT.exe' }
  $outInfo = Get-Item -LiteralPath $outExe
  Write-Output ''
  Write-Output ("BUILD OK: {0}" -f $outInfo.FullName)
  Write-Output ("Size: {0:N1} MB | BuildId: {1}" -f ($outInfo.Length / 1MB), $buildId)
  Write-Output ("SHA256: {0}" -f (Get-FileHash -LiteralPath $outExe -Algorithm SHA256).Hash)

  $readme = @"
RIFT / 裂境 — Windows 便携版 ($buildId)
=======================================
双击 RIFT.exe：程序自己启动内置服务器，并直接在程序自己的原生窗口中
显示游戏画面（内嵌 WebView2 控件，默认最大化，无浏览器标签页/地址栏，
不会另开 Chrome/Edge 窗口）。关闭游戏窗口即停止服务器。
默认允许局域网加入（监听 0.0.0.0）；首次启动若 Windows 防火墙询问，
请允许 Node.js 访问网络。

常用参数（在 PowerShell / 命令提示符中运行）：
  RIFT.exe --local               仅限本机游玩（默认允许局域网加入；--no-lan 同义）
  RIFT.exe --port 3000           指定首选端口（默认从 3000 开始，占用时自动尝试后续端口）
  RIFT.exe --data-dir D:\RIFT\data   指定账号与好友数据目录
  RIFT.exe --no-open             只启动服务并显示地址信息，不打开游戏画面
  RIFT.exe --windowed            游戏窗口不最大化（默认最大化）
  RIFT.exe --browser             备用：用系统默认浏览器标签页打开游戏

默认数据位置：
  %LOCALAPPDATA%\RIFT\data\accounts.json
运行日志：
  %LOCALAPPDATA%\RIFT\logs\server.log

首次启动会把内嵌的 Node.js 运行时与游戏文件解压到：
  %LOCALAPPDATA%\RIFT\runtime\$buildId
不会覆盖已有的账号数据。可执行文件未做代码签名，若 Windows SmartScreen 提示，
请选择“更多信息 → 仍要运行”。

游戏窗口基于 Microsoft Edge WebView2 Runtime（Windows 10/11 通常已自带）。
若系统没有安装该运行库，程序会提示并回退到 Edge/Chrome 应用窗口。

本程序仅包含 RIFT 游戏与本地服务器；要公开到互联网仍需要可访问的服务器、域名/隧道与 HTTPS。
"@
  [System.IO.File]::WriteAllText((Join-Path $outDir 'RIFT-readme.txt'), $readme, (New-Object System.Text.UTF8Encoding($true)))
} finally {
  if (Test-Path -LiteralPath $work) { Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue }
}
