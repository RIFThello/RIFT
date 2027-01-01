param(
  [string]$JdkHome = '',
  [string]$AndroidSdk = '',
  [string]$NodeRuntimeDir = '',
  [string]$NdkHome = '',
  [string[]]$Abis = @('arm64-v8a', 'armeabi-v7a', 'x86_64'),
  [string]$ServerUrl = 'http://192.168.1.3:3000',
  [string]$OutputDir = 'dist',
  [switch]$Debuggable
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if (-not $ServerUrl) { $ServerUrl = 'http://192.168.1.3:3000' }
$ServerUrl = $ServerUrl.Trim().TrimEnd('/')
if ($ServerUrl -notmatch '^https?://') { $ServerUrl = 'http://' + $ServerUrl }

if (-not $JdkHome) {
  $candidates = @(
    $env:JAVA_HOME,
    (Join-Path $env:LOCALAPPDATA 'rift-android-tools\jdk17')
  ) | Where-Object { $_ -and (Test-Path -LiteralPath (Join-Path $_ 'bin\javac.exe')) }
  $JdkHome = $candidates | Select-Object -First 1
}
if (-not $JdkHome -or -not (Test-Path -LiteralPath (Join-Path $JdkHome 'bin\javac.exe'))) {
  throw '找不到 JDK 17（需要 javac/keytool）。请用 -JdkHome 指定，或安装到 %LOCALAPPDATA%\rift-android-tools\jdk17。'
}
if (-not $AndroidSdk) {
  $candidates = @(
    $env:ANDROID_HOME,
    $env:ANDROID_SDK_ROOT,
    (Join-Path $env:LOCALAPPDATA 'rift-android-tools\sdk')
  ) | Where-Object { $_ -and (Test-Path -LiteralPath (Join-Path $_ 'platforms\android-34\android.jar')) }
  $AndroidSdk = $candidates | Select-Object -First 1
}
$buildTools = if ($AndroidSdk) { Join-Path $AndroidSdk 'build-tools\34.0.0' } else { '' }
$androidJar = if ($AndroidSdk) { Join-Path $AndroidSdk 'platforms\android-34\android.jar' } else { '' }
if (-not $AndroidSdk -or -not (Test-Path -LiteralPath $androidJar)) {
  throw '找不到 Android SDK platform 34。请用 -AndroidSdk 指定，或安装 platforms;android-34。'
}
$aapt2 = Join-Path $buildTools 'aapt2.exe'
$aapt = Join-Path $buildTools 'aapt.exe'
$d8 = Join-Path $buildTools 'd8.bat'
$zipalign = Join-Path $buildTools 'zipalign.exe'
$apksigner = Join-Path $buildTools 'apksigner.bat'
foreach ($tool in @($aapt2, $aapt, $d8, $zipalign, $apksigner, (Join-Path $JdkHome 'bin\javac.exe'), (Join-Path $JdkHome 'bin\keytool.exe'))) {
  if (-not (Test-Path -LiteralPath $tool)) { throw "缺少 Android 构建工具：$tool" }
}

if (-not $NodeRuntimeDir) {
  $candidates = @(
    $env:RIFT_NODE_RUNTIME,
    (Join-Path $root 'android\libnode'),
    (Join-Path $env:LOCALAPPDATA 'rift-android-tools\node18\package\android\libnode')
  ) | Where-Object { $_ -and (Test-Path -LiteralPath (Join-Path $_ 'include\node\node.h')) }
  $NodeRuntimeDir = $candidates | Select-Object -First 1
}
if (-not $NodeRuntimeDir -or -not (Test-Path -LiteralPath (Join-Path $NodeRuntimeDir 'include\node\node.h'))) {
  throw '找不到 nodejs-mobile 运行时（libnode.so + include/node）。请用 -NodeRuntimeDir 指定，或放到 %LOCALAPPDATA%\rift-android-tools\node18\package\android\libnode。'
}
if (-not $NdkHome) {
  $ndkCandidates = @(
    $env:ANDROID_NDK_HOME,
    $env:ANDROID_NDK_ROOT,
    (Join-Path $AndroidSdk 'ndk\26.3.11579264')
  ) | Where-Object { $_ -and (Test-Path -LiteralPath (Join-Path $_ 'toolchains\llvm\prebuilt\windows-x86_64\bin')) }
  if (-not $ndkCandidates) {
    $ndkRoot = Join-Path $AndroidSdk 'ndk'
    if (Test-Path -LiteralPath $ndkRoot) {
      $ndkCandidates = @(Get-ChildItem -LiteralPath $ndkRoot -Directory | Sort-Object Name -Descending | ForEach-Object {
        if (Test-Path -LiteralPath (Join-Path $_.FullName 'toolchains\llvm\prebuilt\windows-x86_64\bin')) { $_.FullName }
      })
    }
  }
  $NdkHome = $ndkCandidates | Select-Object -First 1
}
if (-not $NdkHome -or -not (Test-Path -LiteralPath (Join-Path $NdkHome 'toolchains\llvm\prebuilt\windows-x86_64\bin'))) {
  throw '找不到 Android NDK（r26d 推荐）。请用 -NdkHome 指定，或安装到 Android SDK 的 ndk\26.3.11579264。'
}
$ndkBin = Join-Path $NdkHome 'toolchains\llvm\prebuilt\windows-x86_64\bin'
$ndkSysrootLib = Join-Path $NdkHome 'toolchains\llvm\prebuilt\windows-x86_64\sysroot\usr\lib'
$abiConfig = @{
  'arm64-v8a'   = @{ Compiler = 'aarch64-linux-android24-clang++.cmd'; Triple = 'aarch64-linux-android' }
  'armeabi-v7a' = @{ Compiler = 'armv7a-linux-androideabi24-clang++.cmd'; Triple = 'arm-linux-androideabi' }
  'x86_64'      = @{ Compiler = 'x86_64-linux-android24-clang++.cmd'; Triple = 'x86_64-linux-android' }
}
foreach ($abi in $Abis) {
  if (-not $abiConfig.ContainsKey($abi)) { throw "不支持的 ABI：$abi（可用：arm64-v8a、armeabi-v7a、x86_64）" }
  foreach ($required in @((Join-Path $ndkBin $abiConfig[$abi].Compiler), (Join-Path $NodeRuntimeDir "bin\$abi\libnode.so"), (Join-Path $ndkSysrootLib "$($abiConfig[$abi].Triple)\libc++_shared.so"))) {
    if (-not (Test-Path -LiteralPath $required)) { throw "缺少 $abi 的原生构建文件：$required" }
  }
}

$manifestSrc = Join-Path $root 'android\AndroidManifest.xml'
$resDir = Join-Path $root 'android\res'
$srcDir = Join-Path $root 'android\src'
$manifestText = [IO.File]::ReadAllText($manifestSrc, [Text.Encoding]::UTF8)
$versionMatch = [regex]::Match($manifestText, 'android:versionName="([^"]+)"')
if (-not $versionMatch.Success) { throw 'AndroidManifest.xml 缺少 versionName。' }
$version = $versionMatch.Groups[1].Value

$work = Join-Path $env:TEMP ('rift-android-build-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
$gen = Join-Path $work 'gen'
$classes = Join-Path $work 'classes'
$dex = Join-Path $work 'dex'
$compiledRes = Join-Path $work 'compiled-res.zip'
$classesJar = Join-Path $work 'app-classes.jar'
$assetsDir = Join-Path $work 'assets'
$nodeProject = Join-Path $assetsDir 'nodejs-project'
$nativeDir = Join-Path $work 'native'
$unaligned = Join-Path $work 'app-unaligned.apk'
$aligned = Join-Path $work 'app-aligned.apk'
$manifest = Join-Path $work 'AndroidManifest.xml'
$outDir = Join-Path $root $OutputDir
$outputName = if ($Debuggable) { "RIFT-Mobile-$version-debug.apk" } else { "RIFT-Mobile-$version.apk" }
$finalOut = Join-Path $outDir $outputName
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)

if ($Debuggable) {
  $manifestText = $manifestText.Replace('android:largeHeap="true"', 'android:largeHeap="true"' + "`r`n      android:debuggable=`"true`"")
}

try {
  New-Item -ItemType Directory -Force -Path $work, $gen, $classes, $dex, $outDir | Out-Null
  [IO.File]::WriteAllText($manifest, $manifestText, $utf8NoBom)

  Write-Output 'Staging embedded RIFT web/server assets...'
  New-Item -ItemType Directory -Force -Path $nodeProject, $nativeDir | Out-Null
  function Copy-StageTree {
    param([string]$SourceRelative, [string]$DestinationRelative, [string]$ExcludedChild = '')
    $sourcePath = Join-Path $root $SourceRelative
    if (-not (Test-Path -LiteralPath $sourcePath)) { throw "缺少需要嵌入 APK 的目录：$sourcePath" }
    # Get-ChildItem expands 8.3 short paths (WANGRE~1) to the long user name.
    # Derive the real directory from a direct child so relative paths never
    # mix the two spellings on machines whose TEMP path is shortened.
    $firstChild = Get-ChildItem -LiteralPath $sourcePath -Force | Select-Object -First 1
    if (-not $firstChild) { throw "需要嵌入 APK 的目录为空：$sourcePath" }
    $sourceActual = Split-Path -Parent $firstChild.FullName
    $excludePath = if ($ExcludedChild) { Join-Path $sourcePath $ExcludedChild } else { '' }
    foreach ($file in @(Get-ChildItem -LiteralPath $sourcePath -Recurse -File -Force)) {
      if ($ExcludedChild -and $file.FullName.StartsWith($sourceActual + [IO.Path]::DirectorySeparatorChar + $ExcludedChild + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { continue }
      $relative = $file.FullName.Substring($sourceActual.Length + 1)
      $target = Join-Path (Join-Path $nodeProject $DestinationRelative) $relative
      $parent = Split-Path -Parent $target
      if (-not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }
      Copy-Item -LiteralPath $file.FullName -Destination $target -Force
    }
  }
  Copy-StageTree 'public' 'public'
  Copy-StageTree 'shared' 'shared'
  Copy-StageTree 'server' 'server' 'data'
  Copy-StageTree 'vendor' 'vendor'
  Copy-StageTree 'node_modules\ws' 'node_modules\ws'
  Copy-Item -LiteralPath (Join-Path $root 'package.json') -Destination (Join-Path $nodeProject 'package.json') -Force
  $nodeProjectActual = Split-Path -Parent (Get-ChildItem -LiteralPath $nodeProject -Force | Select-Object -First 1).FullName
  $assetFiles = @(Get-ChildItem -LiteralPath $nodeProject -Recurse -File -Force | ForEach-Object {
    $_.FullName.Substring($nodeProjectActual.Length + 1).Replace('\', '/')
  } | Sort-Object)
  if ($assetFiles.Count -lt 20) { throw "嵌入资源不完整（仅 $($assetFiles.Count) 个文件）。" }
  [IO.File]::WriteAllLines((Join-Path $assetsDir 'nodejs-project-files.txt'), [string[]]$assetFiles, $utf8NoBom)
  $embeddedBytes = (Get-ChildItem -LiteralPath $nodeProject -Recurse -File -Force | Measure-Object Length -Sum).Sum
  Write-Output ("  embedded client/server: {0} files, {1:N2} MB" -f $assetFiles.Count, ($embeddedBytes / 1MB))
  [IO.File]::WriteAllText((Join-Path $assetsDir 'rift-server-url.txt'), $ServerUrl + "`r`n", $utf8NoBom)

  Write-Output 'Compiling native JNI bridge and collecting libnode runtimes...'
  $jniSource = Join-Path $root 'android\jni\rift_node_jni.cpp'
  $jniInclude = Join-Path $NodeRuntimeDir 'include\node'
  if (-not (Test-Path -LiteralPath $jniSource)) { throw "缺少 JNI 启动桥：$jniSource" }
  foreach ($abi in $Abis) {
    $cfg = $abiConfig[$abi]
    $abiDir = Join-Path $nativeDir $abi
    New-Item -ItemType Directory -Force -Path $abiDir | Out-Null
    $compiler = Join-Path $ndkBin $cfg.Compiler
    $libnodeDir = Join-Path $NodeRuntimeDir "bin\$abi"
    $jniOutput = Join-Path $abiDir 'libriftnode.so'
    Write-Output "  compiling $abi JNI bridge..."
    & $compiler '-shared' '-fPIC' '-O2' '-std=c++17' "-I$jniInclude" "-L$libnodeDir" '-Wl,-soname,libriftnode.so' '-o' $jniOutput $jniSource '-lnode' '-llog'
    if ($LASTEXITCODE -ne 0) { throw "$abi JNI 编译失败 ($LASTEXITCODE)" }
    Copy-Item -LiteralPath (Join-Path $libnodeDir 'libnode.so') -Destination (Join-Path $abiDir 'libnode.so') -Force
    Copy-Item -LiteralPath (Join-Path $ndkSysrootLib "$($cfg.Triple)\libc++_shared.so") -Destination (Join-Path $abiDir 'libc++_shared.so') -Force
  }

  Write-Output 'Compiling Android resources...'
  & $aapt2 compile --dir $resDir -o $compiledRes
  if ($LASTEXITCODE -ne 0) { throw "aapt2 compile 失败 ($LASTEXITCODE)" }
  & $aapt2 link -o $unaligned -I $androidJar --manifest $manifest -R $compiledRes --java $gen --auto-add-overlay --min-sdk-version 24 --target-sdk-version 34
  if ($LASTEXITCODE -ne 0) { throw "aapt2 link 失败 ($LASTEXITCODE)" }

  Write-Output 'Compiling Java sources...'
  $javaFiles = @(Get-ChildItem -LiteralPath $srcDir -Recurse -Filter '*.java' | ForEach-Object { $_.FullName })
  $javaFiles += @(Get-ChildItem -LiteralPath $gen -Recurse -Filter '*.java' | ForEach-Object { $_.FullName })
  $javac = Join-Path $JdkHome 'bin\javac.exe'
  # javac/keytool write routine deprecation/storage notes to stderr; keep the
  # build log clean while still relying on their exit codes.
  $previousErrorAction = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  & $javac -encoding UTF-8 -source 8 -target 8 -Xlint:-options -nowarn -classpath $androidJar -d $classes @javaFiles 2>$null
  $javacExit = $LASTEXITCODE
  $ErrorActionPreference = $previousErrorAction
  if ($javacExit -ne 0) { throw "javac 失败 ($javacExit)" }

  Write-Output 'Dexing...'
  $jar = Join-Path $JdkHome 'bin\jar.exe'
  & $jar --create --file $classesJar -C $classes .
  if ($LASTEXITCODE -ne 0) { throw "jar 失败 ($LASTEXITCODE)" }
  $env:JAVA_HOME = $JdkHome
  $env:PATH = (Join-Path $JdkHome 'bin') + ';' + $env:PATH
  & $d8 --release --min-api 24 --lib $androidJar --output $dex $classesJar
  if ($LASTEXITCODE -ne 0) { throw "d8 失败 ($LASTEXITCODE)" }
  $dexFile = Join-Path $dex 'classes.dex'
  if (-not (Test-Path -LiteralPath $dexFile)) { throw 'd8 没有生成 classes.dex。' }

  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $zip = [System.IO.Compression.ZipFile]::Open($unaligned, 'Update')
  try {
    [void][System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $dexFile, 'classes.dex', [System.IO.Compression.CompressionLevel]::Optimal)
    # Add assets ourselves instead of aapt2 -A: aapt2 on Windows stores
    # backslashes in asset entry names, which Android's AssetManager (always
    # opening forward-slash paths) cannot find. Zip entry names below are
    # deliberately built with forward slashes.
    [void][System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, (Join-Path $assetsDir 'nodejs-project-files.txt'), 'assets/nodejs-project-files.txt', [System.IO.Compression.CompressionLevel]::Optimal)
    [void][System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, (Join-Path $assetsDir 'rift-server-url.txt'), 'assets/rift-server-url.txt', [System.IO.Compression.CompressionLevel]::Optimal)
    foreach ($file in @(Get-ChildItem -LiteralPath $nodeProject -Recurse -File -Force)) {
      $relative = $file.FullName.Substring($nodeProjectActual.Length + 1).Replace('\', '/')
      [void][System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $file.FullName, "assets/nodejs-project/$relative", [System.IO.Compression.CompressionLevel]::Optimal)
    }
    foreach ($abi in $Abis) {
      foreach ($library in 'libriftnode.so', 'libnode.so', 'libc++_shared.so') {
        $libraryPath = Join-Path (Join-Path $nativeDir $abi) $library
        [void][System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $libraryPath, "lib/$abi/$library", [System.IO.Compression.CompressionLevel]::Optimal)
      }
    }
  } finally {
    $zip.Dispose()
  }

  Write-Output 'Aligning...'
  & $zipalign -f -p 4 $unaligned $aligned
  if ($LASTEXITCODE -ne 0) { throw "zipalign 失败 ($LASTEXITCODE)" }

  $signDir = Join-Path $root 'android\signing'
  New-Item -ItemType Directory -Force -Path $signDir | Out-Null
  $keystore = Join-Path $signDir 'rift-android.jks'
  $keyAlias = 'riftmobile'
  $storePass = 'RiftMobileLocal2026'
  $keyPass = 'RiftMobileLocal2026'
  if (-not (Test-Path -LiteralPath $keystore)) {
    Write-Output "Generating local APK signing key: $keystore"
    $previousErrorAction = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    & (Join-Path $JdkHome 'bin\keytool.exe') -genkeypair -v -keystore $keystore -storetype PKCS12 -alias $keyAlias -keyalg RSA -keysize 2048 -validity 10000 -storepass $storePass -keypass $keyPass -dname 'CN=RIFT Mobile, OU=RIFT, O=RIFT, L=Local, ST=Local, C=CN' 2>$null
    $keytoolExit = $LASTEXITCODE
    $ErrorActionPreference = $previousErrorAction
    if ($keytoolExit -ne 0) { throw "keytool 生成签名失败 ($keytoolExit)" }
    $props = "alias=$keyAlias`r`nstorePassword=$storePass`r`nkeyPassword=$keyPass`r`n"
    [IO.File]::WriteAllText((Join-Path $signDir 'signing.properties'), $props, $utf8NoBom)
  }

  Write-Output 'Signing APK (v1/v2/v3)...'
  & $apksigner sign --v4-signing-enabled false --ks $keystore --ks-key-alias $keyAlias --ks-pass "pass:$storePass" --key-pass "pass:$keyPass" --out $finalOut $aligned
  if ($LASTEXITCODE -ne 0) { throw "apksigner 签名失败 ($LASTEXITCODE)" }
  & $apksigner verify --verbose --print-certs $finalOut
  if ($LASTEXITCODE -ne 0) { throw "apksigner 校验失败 ($LASTEXITCODE)" }
  Write-Output ''
  Write-Output 'APK badging:'
  & $aapt dump badging $finalOut | Select-Object -First 8
  Write-Output ''
  Write-Output ("APK OK: " + $finalOut)
  Write-Output ("Size: {0:N2} MB" -f ((Get-Item -LiteralPath $finalOut).Length / 1MB))
  Write-Output ("SHA256: " + (Get-FileHash -LiteralPath $finalOut -Algorithm SHA256).Hash)
} finally {
  if (Test-Path -LiteralPath $work) {
    Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
  }
}
