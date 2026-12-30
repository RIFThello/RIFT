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
  [string]$Version = '1.16.1',
  [string]$OutputDir = 'dist',
  [string]$PortableName = 'RIFT-portable'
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

双击本文件夹里的 RIFT.exe 即可启动：程序会启动内置 Node 服务器（默认允许
局域网加入）并直接在本程序自己的原生窗口中显示游戏画面（内嵌 WebView2，
默认最大化，无地址栏/标签页，不另开 Chrome/Edge 窗口）。

整个文件夹必须保持在一起：RIFT.exe、app\、runtime\、webview2\ 缺一不可。
可以把整个文件夹复制到任意位置/移动硬盘使用；不要把 RIFT.exe 单独拖出来。

房间号联机（5V5 团队竞技 / 大乱斗 / 1V1 单挑）：
  大厅选择「团队竞技」「大乱斗」或「单挑」→「创建房间」，获得 5 位房间号与邀请链接。
  - 同一 Wi-Fi 下直接输入 5 位房间号：程序会自动在局域网找到房主的房间并进入
    （需要 UDP 42858 可通行；首次运行请在 Windows 防火墙中允许 node.exe）。
  - 朋友打开同一个游戏地址：同样直接输入 5 位房间号即可。
  - 也可以粘贴房主「复制邀请链接」得到的
    http://<房主IP>:<端口>/?room=<房间号>（或直接用浏览器打开），自动连到房主服务器。
  - 房主点「开始对战」：5V5 / 大乱斗人数不足由 AI 补齐（5V5 至 10 人，大乱斗至 6 人）；
    1V1 仅允许 2 名真人（不补 AI），两人到齐后由房主开始。
  跨网络 / 不同网段时房间号广播无法发现房主：需房主地址可达（端口映射 / 公网服务器），
  并使用邀请链接加入。
  好友与账号保存在各自 RIFT 服务器；每个账号都有唯一的 8 位数字 UID，在「账号」或
  「好友」面板查看/复制。好友面板输入对方 UID 即可添加：本机找不到时会在同一局域网
  自动查找其他 RIFT 服务器并转发申请（双方需 1.9.0+、同一 Wi-Fi，允许 UDP 42858 与
  对方服务器端口）。跨服好友会显示在线状态，但 1V1 约战需双方进入同一台服务器。
  顶部「在线 X 人」显示的是当前服务器的连接人数。
  锥形视野：战斗中只渲染视线锥内（水平 ±45°、垂直 ±32°）的场景与玩家，锥外不渲染；
  不叠加视角阴影/暗角遮罩，画面边缘保持正常亮度；位置、动画、命中判定与网络数据照常
  保留，HUD 与枪模不受影响。
  LR-8 狙击步枪：6 倍镜，身体命中 100 点伤害（远距离不衰减）；满 75 护盾时
  不会一枪击杀（护盾吸收 75、生命扣 25），无盾时一枪击杀满血目标。AI 仍按
  0.64× 伤害倍率。每发子弹后必须拉栓 1.2 秒，期间不能开下一枪（切枪也不重置）；
  HUD 会显示“拉栓中”进度，枪栓有上抬、后拉、复位的动画与机械音效。
  改枪：大厅顶部“改枪”可为 VK-7 / C-9 / LR-8 / KV-12 分别选择枪口、瞄具、
  握把、弹匣；不同配件改变后坐力、散布、开镜速度/视野、弹匣与换弹等属性，
  不改变 LR-8 的 100 基础伤害。改枪只在局外进行，游客存本机，登录后存账号。
  摆头：按住 Q / E 向左 / 右探头，镜头、命中盒和射击起点同步偏移；下蹲滑铲时收正。
  随机地图：每局开始时服务器从六张地图中随机抽取——裂境竞技场、十字火线、
  四象堡垒、熔炉工厂、镜廊迷城、穹顶花园；换局会重新抽图且不连续重复。六张图
  的碰撞、出生点、AI 寻路、客户端预测、渲染与伤害判定使用同一份地图数据，
  所有玩家同步同一张图，HUD 左上角显示当前地图名。改枪、摆头与随机地图自 1.14.0 起。
  手机版（完整端游 + 触屏，自 1.16.0 起）：安装 RIFT-Mobile-$Version.apk（Android 7.0+，横屏）。
  APK 内置完整 RIFT 服务端与网页客户端（Node.js 18 运行时），打开即自动在本机开服
  并进入大厅，可单人、建房、联机，使用与电脑版相同的房间、地图、武器、账号和好友逻辑。
  手机作为房主：同一 Wi-Fi 的电脑或其他手机填写手机大厅显示的邀请地址、邀请链接或
  5 位房间号加入。手机加入电脑/另一台手机：点「手动连接其他服务器」，填写对方地址
  （如 192.168.1.3:3000）或粘贴邀请链接，也可只填 5 位房间号在同一 Wi-Fi 自动查找。
  手机自开服需保持应用在前台；退出应用或系统回收进程后会停止作为房主。
  触屏：左侧浮动摇杆移动（推到底自动冲刺）、右侧滑动瞄准，右下角按钮开火/开镜/
  跳跃/蹲滑/换弹/切枪/左右摆头，左上角菜单；进入战场不需要鼠标锁定。
  常见问题：所有设备需在同一 Wi-Fi；电脑防火墙允许 node.exe 访问专用网络（TCP 游戏
  端口与 UDP 42858）；路由器不要开启 AP 隔离。腾讯应用宝电脑版等不提供 WebGL 的
  安卓容器无法渲染 3D 战场，请在实体 Android 手机上运行 APK，电脑上直接使用 Windows 版。

参数（命令行运行）：
  RIFT.exe                     默认：局域网开启（等同于 --lan），打开游戏窗口
  RIFT.exe --local             仅限本机游玩（--no-lan 同义）
  RIFT.exe --port 3000         指定首选端口（被占用时自动尝试后续端口）
  RIFT.exe --data-dir D:\RIFT\data   指定账号数据目录
  RIFT.exe --no-open           只启动服务并显示地址信息，不打开游戏画面
  RIFT.exe --windowed          游戏窗口不最大化（默认最大化）
  RIFT.exe --browser           备用：改用默认浏览器标签页打开游戏

默认数据位置（不在本文件夹内，移动/更新文件夹不会丢失）：
  %LOCALAPPDATA%\RIFT\data\accounts.json
日志：
  %LOCALAPPDATA%\RIFT\logs\server.log
WebView2 配置目录：
  %LOCALAPPDATA%\RIFT\webview2-profile

局域网：默认监听 0.0.0.0；首次启动若 Windows 防火墙询问，请允许 Node.js
访问网络；把 http://<本机IP>:<端口>/ 发给同一局域网的朋友即可。

安装/更新：运行发行包里的 RIFT-Setup-$Version.exe，可安装到当前用户目录并
创建“RIFT 启动器”桌面快捷方式；以后运行新版 Setup 会覆盖升级并保留账号数据。
此便携文件夹也可直接解压 RIFT-$Version-portable.zip 得到。

游戏画面由 Microsoft Edge WebView2 Runtime 内嵌渲染（Windows 10/11 通常自带）；
若系统没有该运行库，RIFT.exe 会提示并回退到 Edge/Chrome 应用窗口。
"@
  [IO.File]::WriteAllText((Join-Path $stage 'README.txt'), $portableReadme, $utf8Bom)

  # ---- Launcher RIFT.exe ----
  $launcherCode = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'RiftAppLauncher.cs'), [Text.Encoding]::UTF8)
  $launcherCode = $launcherCode.Replace('__VERSION__', $Version).Replace('__BUILD_ID__', $buildId)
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

交付内容：
  $PortableName\                      完整便携文件夹（内含下面的 RIFT.exe 和全部依赖）
  RIFT-$Version-portable.zip          同一便携文件夹的压缩包
  RIFT-Setup-$Version.exe             安装 / 升级程序
  RIFT.exe                            在便携文件夹或安装目录内：RIFT 启动器
                                      （双击启动内置服务器 + 原生游戏窗口）
RIFT-Mobile-$Version.apk            Android 手机完整版（内置服务端+客户端，自开服/联机/触屏）

一、直接使用便携文件夹
  进入 $PortableName\，双击 RIFT.exe。无需安装 Node.js，无需联网安装依赖。
  整个文件夹（RIFT.exe + app\ + runtime\ + webview2\）必须放在一起。

房间号联机（5V5 团队竞技 / 大乱斗 / 1V1 单挑）：
  大厅点「团队竞技」「大乱斗」或「单挑」→「创建房间」→ 得到 5 位房间号与邀请链接。
  - 同一 Wi-Fi 下直接输入 5 位房间号：程序会自动在局域网找到房主的房间并进入
    （需要 UDP 42858 可通行；首次运行请在 Windows 防火墙中允许 node.exe）。
  - 朋友打开同一个游戏地址：同样直接输入 5 位房间号即可。
  - 也可以粘贴房主「复制邀请链接」得到的
    http://<房主IP>:<端口>/?room=<房间号>（或直接用浏览器打开），自动连到房主服务器。
  - 房主点「开始对战」：5V5 / 大乱斗人数不足由 AI 补齐（5V5 至 10 人，大乱斗至 6 人）；
    1V1 仅允许 2 名真人（不补 AI），两人到齐后由房主开始。
  跨网络 / 不同网段时房间号广播无法发现房主：需房主地址可达（端口映射 / 公网服务器），
  并使用邀请链接加入。
  好友与账号保存在各自 RIFT 服务器；每个账号都有唯一的 8 位数字 UID，在「账号」或
  「好友」面板查看/复制。好友面板输入对方 UID 即可添加：本机找不到时会在同一局域网
  自动查找其他 RIFT 服务器并转发申请（双方需 1.9.0+、同一 Wi-Fi，允许 UDP 42858 与
  对方服务器端口）。跨服好友会显示在线状态，但 1V1 约战需双方进入同一台服务器。
  顶部「在线 X 人」显示的是当前服务器的连接人数。
  锥形视野：战斗中只渲染视线锥内（水平 ±45°、垂直 ±32°）的场景与玩家，锥外不渲染；
  不叠加视角阴影/暗角遮罩，画面边缘保持正常亮度；位置、动画、命中判定与网络数据照常
  保留，HUD 与枪模不受影响。
  LR-8 狙击步枪：6 倍镜，身体命中 100 点伤害（远距离不衰减）；满 75 护盾时
  不会一枪击杀（护盾吸收 75、生命扣 25），无盾时一枪击杀满血目标。AI 仍按
  0.64× 伤害倍率。每发子弹后必须拉栓 1.2 秒，期间不能开下一枪（切枪也不重置）；
  HUD 显示“拉栓中”进度，枪栓有上抬、后拉、复位动画和机械音效。
  改枪：大厅顶部“改枪”可为四把武器分别安装枪口、瞄具、握把、弹匣；配件会
  改变后坐力、散布、开镜、弹匣与换弹等属性，不改变 LR-8 基础伤害；局外修改，
  游客存本机，登录后存账号。
  摆头：按住 Q / E 向左 / 右探头，镜头、命中盒和射击起点同步偏移。
  随机地图：每局开始时服务器从六张地图随机抽取（裂境竞技场、十字火线、
  四象堡垒、熔炉工厂、镜廊迷城、穹顶花园），换局重新抽图且不连续重复。
  所有玩家的地图、碰撞、出生点、AI 寻路和客户端预测保持一致，HUD 左上角显示
  当前地图名。改枪、摆头与随机地图自 1.14.0 起。
  手机版（完整端游 + 触屏，自 1.16.0 起）：安装 RIFT-Mobile-$Version.apk（Android 7.0+，横屏）。
  打开应用会自动启动内置的完整 RIFT 服务端并进入本机大厅；手机本身即可开服、建房和联机，
  玩法、地图、武器、账号和好友逻辑与电脑版相同。手机做房主时，同一 Wi-Fi 的电脑或其他手机
  填写手机大厅的邀请地址/邀请链接/5 位房间号即可加入。手机要加入电脑或另一台手机时，
  点「手动连接其他服务器」，填写对方地址（如 192.168.1.3:3000）或房间号。
  触屏：左侧摇杆移动（推到底自动冲刺）、右侧滑动瞄准，右下按钮开火/开镜/跳跃/蹲滑/
  换弹/切枪/左右摆头，左上角菜单；进入战场无需鼠标锁定。
  手机自开服需保持应用在前台；连接失败请检查同一 Wi-Fi、对方 RIFT 是否运行、
  Windows 防火墙是否允许 node.exe（游戏端口与 UDP 42858），且路由器未开启 AP 隔离。
  应用宝电脑版等不提供 WebGL 的安卓容器无法渲染 3D 战场：请在实体手机上运行 APK。

二、用安装包安装
  双击 RIFT-Setup-$Version.exe → 选择目录 → 安装。默认安装到：
    %LOCALAPPDATA%\Programs\RIFT
  安装后会创建：
    - 桌面快捷方式「RIFT 启动器」
    - 开始菜单\RIFT 裂境\RIFT 启动器、卸载 RIFT
    - 控制面板/设置“应用”里的卸载项（当前用户，无需管理员）
  交互安装时默认勾选“安装完成后启动 RIFT”；取消勾选可只安装。

三、更新（升级）
  直接运行新版本的 RIFT-Setup-<新版本>.exe。安装器检测到旧版本后会覆盖升级
  程序文件（RIFT.exe、runtime、app、webview2 等），并保留：
    %LOCALAPPDATA%\RIFT\data\accounts.json     账号、好友、手机号绑定
    %LOCALAPPDATA%\RIFT\webview2-profile\      游戏登录状态
  升级不需要先卸载旧版；安装器会更新快捷方式、版本号与卸载登记信息。
  若 RIFT 正在运行，交互安装时会提示先关闭游戏窗口；静默升级会自动关闭。

四、静默安装 / 更新（适合脚本或以后自动更新）
  RIFT-Setup-$Version.exe /S
  RIFT-Setup-$Version.exe /S /D=D:\RIFT
  RIFT-Setup-$Version.exe /S /D=D:\RIFT /LAUNCH
  /S 无界面安装；/D 指定安装目录（默认沿用已安装目录或
  %LOCALAPPDATA%\Programs\RIFT）；/LAUNCH 安装后启动游戏。
  退出码 0 成功、1 失败；日志见 %LOCALAPPDATA%\RIFT\logs\setup.log。

五、卸载
  设置 → 应用 → RIFT / 裂境 → 卸载，或运行安装目录里的 RIFT-Uninstall.exe。
  默认保留账号数据；勾选“同时删除账号、好友、手机号数据与登录状态”或运行
  RIFT-Uninstall.exe /S /PURGE 可一并清除。静默卸载（保留数据）：
  RIFT-Uninstall.exe /S

六、运行行为与参数
  RIFT.exe 默认允许局域网加入（等同 --lan，监听 0.0.0.0）；首次启动若
  Windows 防火墙询问，请允许 Node.js 访问网络。把
  http://<本机IP>:<端口>/ 发给同一局域网的朋友即可一起玩。
  --local（或 --no-lan）  仅限本机，监听 127.0.0.1
  --port 3000             指定首选端口（默认从 3000 起自动找空闲端口）
  --data-dir <目录>       指定账号数据目录
  --no-open               只启动服务器并显示地址信息，不打开游戏画面
  --windowed              游戏窗口不最大化（默认最大化）
  --browser               备用：用默认浏览器标签页打开

  数据：%LOCALAPPDATA%\RIFT\data\accounts.json（不在安装目录 / 便携文件夹内）
  日志：%LOCALAPPDATA%\RIFT\logs\server.log

七、说明
  - 游戏窗口是 RIFT.exe 自己的原生窗口，内嵌 Microsoft Edge WebView2 控件
    （Windows 10/11 通常自带）渲染；不会另开 Chrome/Edge 窗口。任务管理器
    里的 msedgewebview2.exe 是内嵌运行库子进程，不是浏览器窗口。
  - 若系统缺少 WebView2 Runtime，RIFT.exe 会提示并回退到 Edge/Chrome 应用窗口。
  - 本 EXE 未做数字签名，首次运行 SmartScreen 可能提示：更多信息 → 仍要运行。
  - 这是本机 / 局域网版本；公开到互联网仍需公网服务器、域名/隧道和 HTTPS。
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
