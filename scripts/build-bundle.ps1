# Builds the Windows distribution of RIFT / 裂境:
#   dist\RIFT-portable\                 portable folder: RIFT.exe (launcher),
#                                       runtime\node.exe, app\, webview2\, version.json, README.txt
#   dist\RIFT-<version>-portable.zip    zip of the portable folder contents
#   dist\RIFT-Setup-<version>.exe       installer / upgrader (in-place upgrade, keeps user data)
#   dist\RIFT-readme.txt                overall usage / update notes
#
# Usage:
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\build-bundle.ps1 -Version 1.2.0

param(
  [string]$NodeExe = '',
  [string]$Version = '1.17.0',
  [string]$OutputDir = 'dist',
  [string]$PortableName = 'RIFT-portable',
  [string]$ServerUrl = 'http://192.168.1.3:3000'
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
if (-not (Test-Path -LiteralPath (Join-Path $fx 'Microsoft.CSharp.dll'))) { throw "找不到 $fx\Microsoft.CSharp.dll" }

$wvSrc = Join-Path $PSScriptRoot 'webview2'
foreach ($f in 'Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.WinForms.dll', 'WebView2Loader.dll') {
  if (-not (Test-Path -LiteralPath (Join-Path $wvSrc $f))) { throw "缺少 WebView2 SDK 文件：$wvSrc\$f" }
}
foreach ($f in 'RiftAppLauncher.cs', 'RiftInstaller.cs', 'RiftUninstaller.cs') {
  if (-not (Test-Path -LiteralPath (Join-Path $PSScriptRoot $f))) { throw "缺少源码文件：$PSScriptRoot\$f" }
}
$iconPath = Join-Path $PSScriptRoot 'rift.ico'
if (-not (Test-Path -LiteralPath $iconPath)) { throw "缺少图标文件：$iconPath（可先运行 python scripts\make-icon.py 生成）" }

$work = Join-Path $env:TEMP ('rift-bundle-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
$stage = Join-Path $work 'RIFT-portable'
$app = Join-Path $stage 'app'
$runtime = Join-Path $stage 'runtime'
$wvDst = Join-Path $stage 'webview2'
$tmp = Join-Path $work 'tmp'
$outDir = Join-Path $root $OutputDir
$utf8Bom = New-Object System.Text.UTF8Encoding($true)
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
if (-not $ServerUrl) { $ServerUrl = 'http://192.168.1.3:3000' }
$ServerUrl = $ServerUrl.Trim().TrimEnd('/')
if ($ServerUrl -notmatch '^https?://') { $ServerUrl = 'http://' + $ServerUrl }

function Invoke-Csc {
  param([string]$RspFile, [string]$What)
  $out = & $csc "@$RspFile" 2>&1
  if ($LASTEXITCODE -ne 0) {
    $out | ForEach-Object { Write-Output $_ }
    throw "$What csc failed with exit code $LASTEXITCODE"
  }
}

try {
  New-Item -ItemType Directory -Force -Path $app, $runtime, $wvDst, $tmp, $outDir | Out-Null

  Write-Output 'Staging application files...'
  foreach ($dir in 'public', 'shared', 'server', 'vendor') {
    Copy-Item -LiteralPath (Join-Path $root $dir) -Destination (Join-Path $app $dir) -Recurse -Force
  }
  # Never ship local account data inside the distribution.
  $dataDir = Join-Path $app 'server\data'
  if (Test-Path -LiteralPath $dataDir) { Remove-Item -LiteralPath $dataDir -Recurse -Force }
  Copy-Item -LiteralPath (Join-Path $root 'package.json') -Destination (Join-Path $app 'package.json') -Force
  $wsSrc = Join-Path $root 'node_modules\ws'
  if (-not (Test-Path -LiteralPath (Join-Path $wsSrc 'index.js'))) { throw '缺少 node_modules\ws，请保留项目自带依赖。' }
  $wsDst = Join-Path $app 'node_modules\ws'
  New-Item -ItemType Directory -Force -Path (Split-Path -Parent $wsDst) | Out-Null
  Copy-Item -LiteralPath $wsSrc -Destination $wsDst -Recurse -Force
  Copy-Item -LiteralPath $NodeExe -Destination (Join-Path $runtime 'node.exe') -Force
  foreach ($f in 'Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.WinForms.dll', 'WebView2Loader.dll', 'LICENSE.txt', 'NOTICE.txt') {
    Copy-Item -LiteralPath (Join-Path $wvSrc $f) -Destination (Join-Path $wvDst $f) -Force
  }
  # Every ordinary RIFT.exe launch is a client of this one server. The URL is
  # read from this text file (editable without rebuilding) and also baked into
  # RIFT.exe as a fallback.
  [IO.File]::WriteAllText((Join-Path $stage 'server-url.txt'), $ServerUrl + "`r`n", $utf8NoBom)
  $serverCmd = "@echo off`r`ncd /d `"%~dp0`"`r`nstart `"RIFT Server`" `"RIFT.exe`" --server --no-open`r`n"
  [IO.File]::WriteAllText((Join-Path $stage 'start-server.cmd'), $serverCmd, [Text.Encoding]::ASCII)
  Write-Output ("Bundled Node runtime: {0:N1} MB" -f ((Get-Item -LiteralPath (Join-Path $runtime 'node.exe')).Length / 1MB))

  # Build id = content hash of the bundled programs + version.
  $sb = New-Object System.Text.StringBuilder
  [void]$sb.Append("version=" + $Version + "`n")
  $sha = [System.Security.Cryptography.SHA256]::Create()
  $files = Get-ChildItem -LiteralPath $stage -Recurse -File | Sort-Object FullName
  foreach ($f in $files) {
    [void]$sb.Append($f.FullName.Substring($stage.Length).ToLowerInvariant()).Append('|').Append($f.Length).Append('|')
    [void]$sb.Append((Get-FileHash -LiteralPath $f.FullName -Algorithm SHA256).Hash.ToLowerInvariant()).Append("`n")
  }
  $buildHash = ($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($sb.ToString())) | ForEach-Object { $_.ToString('x2') }) -join ''
  $sha.Dispose()
  $buildId = $buildHash.Substring(0, 12)
  Write-Output ("BuildId: " + $buildId)

  $versionObj = [ordered]@{
    name = 'RIFT'
    product = 'RIFT / 裂境'
    version = $Version
    buildId = $buildId
    platform = 'win-x64'
    builtAt = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
    launcher = 'RIFT.exe'
  }
  [IO.File]::WriteAllText((Join-Path $stage 'version.json'), ($versionObj | ConvertTo-Json), $utf8NoBom)

    $portableReadme = @"
RIFT / 裂境 — 便携版 v$Version (build $buildId)
====================================================

当前版本采用“唯一服务器 + 多客户端”模式：一台 Windows 电脑运行唯一服务器，所有 Windows 和
Android 客户端都连接它；账号、好友、在线状态、房间号与对局全部由这台服务器统一管理。
普通启动 RIFT.exe 只是客户端，不会在本机启动第二个服务器；手机端也不再在手机本地开服。

一台电脑作为唯一服务器：
  1. 在服务器电脑的 RIFT 文件夹双击 start-server.cmd（等同 RIFT.exe --server --no-open）；
     也可用 RIFT.exe --server 同时开服并打开本机客户端。
  2. 服务器默认监听 0.0.0.0:3000。首次启动若 Windows 防火墙询问，请允许 node.exe 访问专用网络。
     同一 Wi-Fi 的其他电脑/手机连接 http://<服务器电脑IP>:3000；本构建默认地址见同目录 server-url.txt。
  3. 普通启动 RIFT.exe 就是客户端：读取同目录 server-url.txt 的地址并直接连接。
     也可临时用 RIFT.exe --server-url http://服务器IP:3000 指定。
  4. 服务器 IP 变化时，修改各 Windows 客户端同目录 server-url.txt 并重启客户端；
     手机端默认地址由打包参数 -ServerUrl 写入，连接失败时可在手机原生连接页修改。
  5. 服务器需保持运行。服务器账号数据默认在 %LOCALAPPDATA%\RIFT\data\accounts.json。

玩法与客户端：
  5V5 团队竞技（30 击杀 / 6 分钟 / 补至 10 人）、大乱斗（20 击杀 / 5 分钟 / 补至 6 人）、
  1V1 单挑（10 击杀 / 4 分钟 / 2 名真人、不补 AI）；六张随机地图；VK-7 / C-9 / LR-8 / KV-12
  与改枪；Q/E 摆头；锥形视野；服务器 40 Hz 模拟、20 Hz 快照。
  房间：大厅创建房间得到 5 位房间号和邀请链接，所有玩家在同一个服务器输入房间号或打开邀请链接
  加入，房主点“开始对战”。
  好友：注册/登录后按 8 位 UID 或用户名/呼号添加；因为所有客户端都在同一服务器，在线状态、
  好友申请与 1V1 约战对电脑和手机玩家同时生效。
  跨公网联机需要服务器公网可达（端口映射、公网 VPS 或内网穿透）；同一 Wi-Fi 用局域网地址即可。

手机版（RIFT-Mobile-$Version.apk，Android 7.0+，横屏，触屏操作）：
  默认连接唯一服务器并进入与电脑相同的大厅；账号、好友、房间和对局全部与电脑玩家共享。
  触屏：左侧摇杆（推到底自动冲刺）、右侧滑动瞄准、开火/开镜/跳跃/蹲滑/换弹/切枪/左右摆头/菜单。
  手机不再启动本机 Node 服务；连接失败请在手机原生连接页修改唯一服务器地址。
  腾讯应用宝电脑版等不提供 WebGL 的安卓容器无法运行 3D 战场，请在实体 Android 手机上运行 APK。

参数：
  RIFT.exe                     客户端：连接 server-url.txt 里的唯一服务器
  RIFT.exe --server-url URL    客户端：连接指定服务器地址
  RIFT.exe --server            服务器电脑：启动唯一服务器并打开本机客户端
  RIFT.exe --server --no-open   服务器电脑：只启动服务器并显示地址窗口（start-server.cmd 使用）
  RIFT.exe --no-open           兼容旧参数：同 --server --no-open
  RIFT.exe --port 3000         服务器模式：首选端口（占用时自动尝试后续端口）
  RIFT.exe --data-dir DIR      服务器模式：账号数据目录
  RIFT.exe --local             服务器模式：仅监听 127.0.0.1（只在本机调试）
  RIFT.exe --windowed          客户端窗口不最大化（默认最大化）
  RIFT.exe --browser           客户端：改用默认浏览器标签页打开

服务器电脑数据/日志：%LOCALAPPDATA%\RIFT\data\accounts.json、%LOCALAPPDATA%\RIFT\logs\server.log。
安装/升级：运行 RIFT-Setup-$Version.exe，会覆盖程序并保留服务器账号数据。
游戏画面由 Microsoft Edge WebView2 Runtime 内嵌渲染；缺少时会提示并回退到 Edge/Chrome 应用窗口。
"@
  [IO.File]::WriteAllText((Join-Path $stage 'README.txt'), $portableReadme, $utf8Bom)

  # ---- Launcher RIFT.exe ----
  $launcherCode = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'RiftAppLauncher.cs'), [Text.Encoding]::UTF8)
  $launcherCode = $launcherCode.Replace('__VERSION__', $Version).Replace('__BUILD_ID__', $buildId).Replace('__SERVER_URL__', $ServerUrl)
  $launcherCs = Join-Path $tmp 'RiftAppLauncher.cs'
  [IO.File]::WriteAllText($launcherCs, $launcherCode, $utf8Bom)
  $launcherRsp = Join-Path $tmp 'launcher.rsp'
  $lines = New-Object System.Collections.Generic.List[string]
  $lines.Add('/nologo'); $lines.Add('/target:winexe'); $lines.Add('/platform:x64'); $lines.Add('/optimize+')
  $lines.Add('/out:"' + (Join-Path $stage 'RIFT.exe') + '"')
  $lines.Add('/win32icon:"' + $iconPath + '"')
  foreach ($ref in 'System.dll', 'System.Core.dll', 'System.Windows.Forms.dll', 'System.Drawing.dll', 'System.IO.Compression.dll', 'System.IO.Compression.FileSystem.dll') {
    $lines.Add('/reference:"' + (Join-Path $fx $ref) + '"')
  }
  $lines.Add('/reference:"' + (Join-Path $wvSrc 'Microsoft.Web.WebView2.Core.dll') + '"')
  $lines.Add('/reference:"' + (Join-Path $wvSrc 'Microsoft.Web.WebView2.WinForms.dll') + '"')
  $lines.Add('"' + $launcherCs + '"')
  [IO.File]::WriteAllLines($launcherRsp, $lines, $utf8NoBom)
  Write-Output 'Compiling RIFT.exe (launcher)...'
  Invoke-Csc -RspFile $launcherRsp -What 'launcher'

  # ---- Uninstaller RIFT-Uninstall.exe ----
  $uninstCode = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'RiftUninstaller.cs'), [Text.Encoding]::UTF8)
  $uninstCode = $uninstCode.Replace('__VERSION__', $Version)
  $uninstCs = Join-Path $tmp 'RiftUninstaller.cs'
  [IO.File]::WriteAllText($uninstCs, $uninstCode, $utf8Bom)
  $uninstExe = Join-Path $tmp 'RIFT-Uninstall.exe'
  $uninstRsp = Join-Path $tmp 'uninstaller.rsp'
  $ulines = New-Object System.Collections.Generic.List[string]
  $ulines.Add('/nologo'); $ulines.Add('/target:winexe'); $ulines.Add('/platform:x64'); $ulines.Add('/optimize+')
  $ulines.Add('/out:"' + $uninstExe + '"')
  $ulines.Add('/win32icon:"' + $iconPath + '"')
  foreach ($ref in 'System.dll', 'System.Core.dll', 'System.Windows.Forms.dll', 'System.Drawing.dll') {
    $ulines.Add('/reference:"' + (Join-Path $fx $ref) + '"')
  }
  $ulines.Add('"' + $uninstCs + '"')
  [IO.File]::WriteAllLines($uninstRsp, $ulines, $utf8NoBom)
  Write-Output 'Compiling RIFT-Uninstall.exe...'
  Invoke-Csc -RspFile $uninstRsp -What 'uninstaller'

  # ---- Portable folder + zip ----
  $portableOut = Join-Path $outDir $PortableName
  if (Test-Path -LiteralPath $portableOut) {
    $resolved = (Resolve-Path -LiteralPath $portableOut).Path
    $resolvedOut = (Resolve-Path -LiteralPath $outDir).Path
    if (-not $resolved.StartsWith($resolvedOut + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
      throw "拒绝删除 dist 之外的目录：$resolved"
    }
    Remove-Item -LiteralPath $resolved -Recurse -Force
  }
  Copy-Item -LiteralPath $stage -Destination $portableOut -Recurse -Force

  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $portableZip = Join-Path $work ("RIFT-$Version-portable.zip")
  [System.IO.Compression.ZipFile]::CreateFromDirectory($stage, $portableZip, [System.IO.Compression.CompressionLevel]::Optimal, $false)
  Copy-Item -LiteralPath $portableZip -Destination (Join-Path $outDir ("RIFT-$Version-portable.zip")) -Force

  # ---- Installer payload + Setup EXE ----
  Copy-Item -LiteralPath $uninstExe -Destination (Join-Path $stage 'RIFT-Uninstall.exe') -Force
  $payloadZip = Join-Path $work 'payload.zip'
  [System.IO.Compression.ZipFile]::CreateFromDirectory($stage, $payloadZip, [System.IO.Compression.CompressionLevel]::Optimal, $false)
  Write-Output ("Installer payload: {0:N1} MB" -f ((Get-Item -LiteralPath $payloadZip).Length / 1MB))

  $instCode = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'RiftInstaller.cs'), [Text.Encoding]::UTF8)
  $instCode = $instCode.Replace('__VERSION__', $Version).Replace('__BUILD_ID__', $buildId)
  $instCs = Join-Path $tmp 'RiftInstaller.cs'
  [IO.File]::WriteAllText($instCs, $instCode, $utf8Bom)
  $setupExe = Join-Path $outDir ("RIFT-Setup-$Version.exe")
  if (Test-Path -LiteralPath $setupExe) { Remove-Item -LiteralPath $setupExe -Force }
  $instRsp = Join-Path $tmp 'installer.rsp'
  $ilines = New-Object System.Collections.Generic.List[string]
  $ilines.Add('/nologo'); $ilines.Add('/target:winexe'); $ilines.Add('/platform:x64'); $ilines.Add('/optimize+')
  $ilines.Add('/out:"' + $setupExe + '"')
  $ilines.Add('/win32icon:"' + $iconPath + '"')
  foreach ($ref in 'System.dll', 'System.Core.dll', 'System.Windows.Forms.dll', 'System.Drawing.dll', 'System.IO.Compression.dll', 'System.IO.Compression.FileSystem.dll', 'Microsoft.CSharp.dll') {
    $ilines.Add('/reference:"' + (Join-Path $fx $ref) + '"')
  }
  $ilines.Add('/resource:"' + $payloadZip + '",payload.zip')
  $ilines.Add('"' + $instCs + '"')
  [IO.File]::WriteAllLines($instRsp, $ilines, $utf8NoBom)
  Write-Output 'Compiling RIFT-Setup...'
  Invoke-Csc -RspFile $instRsp -What 'installer'

  # ---- Overall readme ----
    $readme = @"
RIFT / 裂境 — 安装包与启动器 v$Version (build $buildId)
========================================================

当前版本是“唯一服务器 + 多客户端”架构：一台 Windows 电脑运行唯一服务器，所有 Windows 和
Android 客户端都连接它。账号、好友、在线状态、房间号与对局全部保存在这台服务器上，客户端不再各自开服。

交付内容：
  $PortableName\                      完整便携文件夹（RIFT.exe 客户端 + 服务器程序 + 游戏资源）
  RIFT-$Version-portable.zip          同一便携文件夹的压缩包
  RIFT-Setup-$Version.exe             安装 / 升级程序
  RIFT-Mobile-$Version.apk            Android 触屏客户端（默认连接唯一服务器）

一、在服务器电脑上启动唯一服务器
  双击 start-server.cmd（等同 RIFT.exe --server --no-open），保持服务器运行。默认监听 0.0.0.0:3000；
  首次启动若 Windows 防火墙询问，请允许 node.exe 访问专用网络。服务器账号数据默认保存在
  %LOCALAPPDATA%\RIFT\data\accounts.json，日志在 %LOCALAPPDATA%\RIFT\logs\server.log。
  可用 --port 指定首选端口，--data-dir 指定账号目录。

二、客户端连接
  Windows：普通双击 RIFT.exe 即为客户端，读取同目录 server-url.txt 的服务器地址（默认
  http://192.168.1.3:3000），不启动本地服务器。服务器 IP 变化时编辑该文件即可；也可用
    RIFT.exe --server-url http://服务器IP:3000
  临时指定。
  Android：安装 RIFT-Mobile-$Version.apk；默认地址由打包参数 -ServerUrl 写入，打开即连接唯一服务器；
  连接失败时在原生连接页修改地址重试。手机端不再在手机本地开服。
  所有客户端连接同一个服务器后，电脑与手机进入同一大厅、同一房间、同一对局，好友列表、在线状态和
  1V1 约战全部共享，不再需要跨服务器 UDP 好友转发。

三、玩法
  5V5 团队竞技（30 击杀 / 6 分钟 / 补至 10 人）、大乱斗（20 击杀 / 5 分钟 / 补至 6 人）、
  1V1 单挑（10 击杀 / 4 分钟 / 2 名真人、不补 AI）；六张随机地图；VK-7 / C-9 / LR-8 / KV-12
  与改枪配件；Q/E 摆头；锥形视野。
  大厅创建房间得到 5 位房间号和邀请链接；同一服务器的电脑/手机输入房间号或打开邀请链接加入，
  房主点“开始对战”。5V5/大乱斗不足由 AI 补齐，1V1 仅 2 名真人且不补 AI。
  好友：注册/登录后每个账号有 8 位 UID，按 UID 或用户名/呼号添加；同一服务器内在线的电脑/手机
  好友可发起 1V1 约战，接受后进入两人私密房间。
  手机触屏：左侧摇杆（推到底自动冲刺）、右侧滑动瞄准、开火/开镜/跳跃/蹲滑/换弹/切枪/左右摆头/菜单。

四、安装与升级
  双击 RIFT-Setup-$Version.exe，默认安装到 %LOCALAPPDATA%\Programs\RIFT，并创建桌面/开始菜单的
  “RIFT 启动器”和卸载项。运行新版安装包会覆盖程序并保留服务器账号数据；升级前请先关闭正在运行的
  RIFT。静默安装/升级：
    RIFT-Setup-$Version.exe /S [/D=安装目录] [/LAUNCH] [/NODESKTOP]
  便携版直接解压 RIFT-$Version-portable.zip 即可；整个文件夹必须放在一起。

五、卸载
  设置 → 应用 → RIFT / 裂境 → 卸载，或运行 RIFT-Uninstall.exe。默认保留账号数据；/S /PURGE 可清除
  当前电脑上的数据。

六、命令行参数
  RIFT.exe                     客户端：连接 server-url.txt 中的唯一服务器
  RIFT.exe --server-url URL    客户端：临时指定服务器地址
  RIFT.exe --server            服务器电脑：启动唯一服务器并打开本机客户端
  RIFT.exe --server --no-open  服务器电脑：只启动服务器并显示地址窗口（start-server.cmd 使用）
  RIFT.exe --no-open           兼容旧参数：同 --server --no-open
  RIFT.exe --port 3000         服务器模式：首选端口（占用时自动尝试后续端口）
  RIFT.exe --data-dir DIR      服务器模式：账号数据目录
  RIFT.exe --local             服务器模式：仅监听 127.0.0.1
  RIFT.exe --windowed          客户端窗口不最大化（默认最大化）
  RIFT.exe --browser           客户端：用默认浏览器标签页打开

七、说明
  - 游戏窗口是 RIFT.exe 自己的原生窗口，内嵌 Microsoft Edge WebView2，默认最大化、无地址栏。
  - 服务器电脑与客户端电脑需要网络互通；同一 Wi-Fi 用服务器局域网 IP，公网联机需要端口映射/公网 VPS/
    内网穿透。建议服务器电脑常开并设置固定局域网 IP。
  - 腾讯应用宝电脑版等不提供 WebGL 的安卓容器无法运行 3D 战场；APK 请在实体 Android 手机上运行。
  - EXE/APK 为本地签名，不是应用商店签名。
"@
  [IO.File]::WriteAllText((Join-Path $outDir 'RIFT-readme.txt'), $readme, $utf8Bom)

  Write-Output ''
  Write-Output ("BUILD OK: RIFT " + $Version + " | BuildId " + $buildId)
  Get-ChildItem -LiteralPath $outDir | Where-Object { $_.Name -ne 'RIFT.exe' } | Select-Object Name, @{n='MB';e={[math]::Round($_.Length/1MB,2)}} | Format-Table -AutoSize | Out-String | Write-Output
  Write-Output ("Launcher SHA256: " + (Get-FileHash -LiteralPath (Join-Path $portableOut 'RIFT.exe') -Algorithm SHA256).Hash)
  Write-Output ("Setup SHA256:    " + (Get-FileHash -LiteralPath $setupExe -Algorithm SHA256).Hash)
} finally {
  if (Test-Path -LiteralPath $work) { Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue }
}
