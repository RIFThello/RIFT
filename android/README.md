# RIFT Mobile（Android 完整版 APK）

从 **1.16.0** 起，RIFT Mobile 不再是连接电脑的瘦客户端，而是把**完整的 RIFT 端游**装进了 APK：与 Windows 版同一套 Node.js 服务端（`server/`）、共享玩法（`shared/`）、网页客户端（`public/`）、Three.js（`vendor/`）与 `ws`，连同 Node.js 18.20.4 的 Android 原生运行时（`libnode.so`）一起打包。应用启动时由内嵌 Node 在本机运行同一个 `server/index.js`，原生 WebView 打开手机本机大厅。为手机改变的只有触屏操作层和原生启动外壳；地图、武器、改枪、账号、好友、房间号、AI 补齐、对战规则、权限和同步全部与电脑版共用同一份代码。

**手机本身即可开服、建房和联机。** 它也能在「手动连接其他服务器」页面加入电脑或另一部手机。手机做房主时，同一 Wi-Fi 的电脑或其他手机输入手机大厅显示的 5 位房间号，或粘贴邀请链接，即进入同一个服务器、同一个房间和同一场对局（双向端手互通）。

## 启动流程

1. **解压内置资源**：首次启动（或 APK 升级后 `versionCode` 变化时）`NodeRuntime` 按 APK assets 中的 `nodejs-project-files.txt` 清单，把 37 个文件（约 1.38 MB）复制到应用私有目录 `files/nodejs-project/`。路径会做 canonical 校验，防止路径穿越。
2. **启动同一套 Node 服务端**：`NodeRuntime` 设置 `TMPDIR`、`HOME`、`PORT=3000`、`HOST=0.0.0.0`、`RIFT_DISCOVERY_PORT=42858`、`RIFT_ACCOUNT_FILE=files/data/accounts.json`、`RIFT_PORT_FILE=files/local-port.txt`、`RIFT_LAN_HOSTS`（来自 Android `ConnectivityManager` 的 IPv4 局域网地址）后，在后台线程调用 JNI 桥 `nativeStart()`，由 nodejs-mobile 导出的 `node::Start()` 运行 `files/nodejs-project/server/index.js`。stdout/stderr 重定向到 `files/logs/server.log`。
3. **写入实际端口**：`server/index.js` 在监听成功后把实际端口写入 `RIFT_PORT_FILE`。首选 `3000`；若被占用，服务端沿用原有逻辑尝试 `3001`–`3009`，所以手机端不假设固定端口。
4. **加载本机大厅**：`MainActivity` 的后台任务轮询端口文件并对 `http://127.0.0.1:<端口>/healthz` 做回环健康检查；就绪后 WebView 加载 `http://127.0.0.1:<端口>/`，显示与电脑版相同的大厅并自动进入触屏模式（Android User-Agent）。之后与服务端的 WebSocket 走同一台手机的回环地址。
5. **失败与备用**：内嵌资源复制/Node 启动失败或超时时，原生层回到连接页并显示服务器日志尾部，可点「重试启动手机本机服务器」；也可在该页手动连接电脑/另一部手机。加载中或游戏中按「手动连接其他服务器」不会停止本机 Node 服务，只切换 WebView 的去向；返回本机大厅时重新使用已运行的服务器。

> Node 在 nodejs-mobile 中每个进程只能启动一次；如果内嵌服务端原生启动失败，需要彻底结束应用再打开。正常停止本机服务器的方式是退出应用（或让系统回收进程）。应用**没有前台服务**：手机做房主时应保持 RIFT 在前台并点亮屏幕，切到后台/锁屏过久可能被系统暂停或回收，导致房主服务器与对局结束。

## 两种联机方向

### 1. 手机作房主（默认）

- 打开 RIFT，等待本机大厅出现，直接在任一模式创建房间。手机自己也是该服务器的玩家。
- 手机大厅生成邀请链接使用 `welcome.server.hosts` 与 `server.port`；服务端 `lanIPv4Addresses()` 除了 `os.networkInterfaces()`，还会合并原生层通过 `RIFT_LAN_HOSTS` 传来的 IPv4（去重、校验、跳过回环/链路本地）。在 Android WebView 沙箱内 libuv 不一定能枚举 Wi-Fi 接口，这个变量保证邀请地址指向 Wi-Fi 局域网。
- 同一 Wi-Fi 下的电脑/另一台手机：在自己的 RIFT 里「加入房间」输入 5 位房间号（UDP 42858 自动发现房主），或粘贴手机大厅的邀请链接（客户端会切到该服务器并自动加入）。
- 需要路由器关闭 AP 隔离，允许同一局域网设备互访；电脑防火墙需允许 `node.exe` 的 TCP 游戏端口与 UDP 42858。

### 2. 手机加入电脑/另一台手机（手动连接页）

- 打开 RIFT 启动加载页时点「手动连接其他服务器」，或游戏中按 Android 返回键选「手动连接其他服务器」。
- 填写对方地址：`192.168.1.3:3000`、`http://192.168.1.3:3000`、`https://...` 或完整邀请链接，加可选房间号，点「连接这个服务器」；也可只填 5 位房间号点「仅凭房间号查找（同一 Wi-Fi）」。APK 原生层用 `RIFT-ROOM-FIND/1` 在 UDP 42858 查询，收到 `RIFT-ROOM-REPLY/1` 后打开 `http://房主IP:端口/?room=房间号`。
- 上次填写的地址保存在 SharedPreferences。地址/邀请规范化由 `ServerAddress.java` 完成（JVM 自测覆盖 IPv4/IPv6、裸 `IP:端口`、`host:port#CODE`、邀请链接 `?room=`、错误协议/端口等）。
- 电脑做房主时，电脑端 RIFT 必须先运行并创建/开放房间；手机与电脑在同一 Wi-Fi 最可靠，跨网络需要房主地址可达或公网/端口映射。

## 触屏操作

进入对局后点击「进入战场」即可开始触屏操作，不依赖鼠标锁定 / Pointer Lock：

- **移动**：左半屏浮动虚拟摇杆。按下位置会出现摇杆底座，拖动方向控制前后左右；向前推到底自动冲刺。
- **瞄准**：右半屏任意位置滑动（多指触控时左右手可同时操作）。开镜时灵敏度按 FOV 缩放。
- **右下按钮**：开火（按住，VK-7/C-9/KV-12 连发；LR-8 仍遵守 1.2 秒拉栓与开火确认）、开镜（按住）、跳跃、蹲 / 滑（按住；冲刺中按一下进入滑铲）、换弹、切枪、左摆头 / 右摆头（按住）。
- **左上「菜单」**：打开战斗菜单，可调整瞄准灵敏度、继续战斗、离开比赛。
- **底部状态条**：护盾、生命、当前武器与弹药。触屏状态条取代桌面底部的血条/弹药面板，避免被摇杆按钮遮挡。
- **必须横屏**：APK 锁定 `sensorLandscape`；手机浏览器访问时若为竖屏会显示旋转提示。
- **Android 返回键**：WebView 加载中返回连接页；游戏中弹出操作菜单，可选「继续游戏 / 返回手机本机大厅 / 手动连接其他服务器 / 退出应用」。

电脑端键鼠操作不受影响；同一网页客户端按设备能力切换。手机浏览器（包括 iPhone）打开房主地址也会自动进入触屏模式（需要支持 WebGL 的现代浏览器），但只有 APK 能在手机本地开服。

## 触屏界面实测截图

以下为同一网页客户端在 915×412 触屏环境中通过真实 Chrome 移动仿真运行的实测画面（不是原生启动页的截图；截图中为电脑端 + 手机端同房 1V1）：

| 手机版大厅 | 触屏 1V1 实战（熔炉工厂） | 触屏开火 / 切枪后 |
| --- | --- | --- |
| ![手机版大厅](../docs/screenshots/mobile-home.png) | ![触屏实战](../docs/screenshots/mobile-touch.png) | ![触屏操作后](../docs/screenshots/mobile-touch-action.png) |

## 构建 APK

脚本：`../scripts/build-android.ps1`。不需要 Gradle / Android Studio，使用 Android SDK 命令行工具完成原生 JNI 编译 → aapt2 → javac → d8 → ZIP 组装 → zipalign → apksigner。

需要：

- JDK 17（`javac`、`keytool`）
- Android SDK `platforms;android-34` 与 `build-tools;34.0.0`
- Android NDK r26d（本脚本用其 `clang++` 和 `libc++_shared.so`；本机默认 `sdk\ndk\26.3.11579264`）
- nodejs-mobile 运行时：`libnode.so`（`arm64-v8a` / `armeabi-v7a` / `x86_64`）与 `include/node/`。当前使用 npm 包 `nodejs-mobile-react-native@18.20.4` 中的 `android/libnode`（Node.js 18.20.4）。把该目录放到本机默认位置即可，不需要提交进仓库。

默认工具链目录 `%LOCALAPPDATA%\rift-android-tools`：

- `jdk17\`
- `sdk\`（`platforms\android-34`、`build-tools\34.0.0`、`ndk\26.3.11579264`）
- `node18\package\android\libnode\`（内含 `include\node\` 与 `bin\<abi>\libnode.so`）

构建：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\build-android.ps1
# 调试版（允许 WebView 远程调试，文件名带 -debug）
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\build-android.ps1 -Debuggable

# 如工具链/运行时装在别处
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\build-android.ps1 `
  -JdkHome 'C:\jdk17' -AndroidSdk 'C:\android-sdk' `
  -NdkHome 'C:\android-sdk\ndk\26.3.11579264' `
  -NodeRuntimeDir 'C:\nodejs-mobile\android\libnode'
```

可选参数：`-Abis @('arm64-v8a','armeabi-v7a','x86_64')` 只构建部分 ABI；`-OutputDir` 指定输出目录（默认 `dist`）。脚本会：

1. 把 `public/`、`shared/`、`server/`（排除 `server/data`）、`vendor/`、`node_modules/ws/` 与 `package.json` 复制到临时 `assets/nodejs-project/`，生成 `assets/nodejs-project-files.txt`。
2. 用 NDK clang++ 为每个 ABI 编译 `android/jni/rift_node_jni.cpp` 为 `libriftnode.so`，并收集对应 `libnode.so` 与 `libc++_shared.so`。
3. 用 aapt2/javac/d8 生成基础 APK，再**手动以正斜杠条目名**写入 `assets/nodejs-project/...`（避坑：aapt2 在 Windows 上 `-A` 会把资源名写成反斜杠，而 Android AssetManager 永远按正斜杠查找；另外 Windows PowerShell 5.1 的 `Get-ChildItem` 会把 `WANGRE~1` 这类 8.3 短路径展开为长用户名，脚本已用实际目录计算相对路径，避免资源路径多出字符）。
4. 写入 `classes.dex`、三个 ABIs 的 `lib/<abi>/libriftnode.so`、`libnode.so`、`libc++_shared.so`；对齐并签名。

生成 `dist\RIFT-Mobile-<version>.apk`（版本号取自 `AndroidManifest.xml`）。脚本末尾执行 `apksigner verify`、`aapt dump badging` 并输出 SHA-256。Debug 版文件名带 `-debug`，仅用于调试，不用于分发。

### 签名

APK 使用本目录 `signing/rift-android.jks` 的本地自签名证书（PKCS12，别名 `riftmobile`，有效期 10000 天）。密码保存在 `signing/signing.properties`，仅用于本机侧载与后续版本更新连续性，**不是应用商店或企业签名**。发布前请妥善保存这个 keystore；丢失后已安装用户无法覆盖升级，只能卸载后重装。不要把该 keystore/密码作为公开可分发源码的一部分。

## 原生部分

- `src/com/rift/mobile/MainActivity.java`：
  - `onCreate` 直接启动本机服务器流程（默认不显示连接页），加载中/游戏内返回键与全屏横屏控制；
  - `startLocalServer()`：后台 `NodeRuntime.start()` → 轮询 `local-port.txt` 与 `/healthz` → WebView 加载 `127.0.0.1` 大厅；支持超时/Node 退出/异常并显示日志尾部；
  - `collectLanHosts()`：`ConnectivityManager.getAllNetworks()` + `LinkProperties` 收集非回环、非链路本地 IPv4，传入 Node 用于邀请地址；
  - 手动连接页：本机大厅入口、其他房主地址/房间号直连、仅房间号 UDP 发现、最近地址、`ServerAddress`/`RoomDiscovery`；
  - WebView 配置（JS、DOM Storage、Database、无文件访问、明文 HTTP 兼容、调试版远程调试）、MulticastLock（用于 UDP 房间发现，`onDestroy` 释放）、返回键操作菜单。
- `src/com/rift/mobile/NodeRuntime.java`：加载 `c++_shared` / `node` / `riftnode`；按 `versionCode` 解压 assets（保留账号数据）；设置环境变量、删除旧端口文件、后台运行 `nativeStart()`、记录退出码；`tailLog()` 读取日志尾部。若 Node 原生启动失败，同进程不能再次调用 `node::Start`，需要重开应用。
- `jni/rift_node_jni.cpp`：JNI 符号 `Java_com_rift_mobile_NodeRuntime_nativeStart`；`setenv NODE_PATH`，把 stdout/stderr 重定向到日志文件，拼接 `argv` 后调用 `node::Start(argc, argv)`。
- `ServerAddress.java`：纯 Java 地址规范化（自动补 `http://`、校验 IP/端口、提取 `?room=` / `#房间号`、显式房间覆盖邀请链接中的房间）。
- `RoomDiscovery.java`：纯 Java 的 UDP 42858 房间发现，协议与桌面端 `server/discovery.js` 完全兼容。
- `res/`：应用图标、应用名、深色 Material 主题。
- `tests/`：JVM 自测入口，不依赖 Android 设备：

```powershell
$jdk = "$env:LOCALAPPDATA\rift-android-tools\jdk17"
$out = "$env:TEMP\rift-java-selftest"
& "$jdk\bin\javac.exe" -encoding UTF-8 -d $out `
  android\src\com\rift\mobile\ServerAddress.java `
  android\src\com\rift\mobile\RoomDiscovery.java `
  android\tests\ServerAddressSelfTest.java android\tests\RoomDiscoverySelfTest.java
& "$jdk\bin\java.exe" -cp $out ServerAddressSelfTest
```

`RoomDiscoverySelfTest <房间号> [UDP端口] [超时毫秒]` 可对运行中的 RIFT 服务器做实际 UDP 发现测试。桌面电脑上用 Node 服务器异步启动后运行即可（不要在 Node 服务所在进程里 `spawnSync` 等待 Java，否则会阻塞 Node 服务器导致假失败）。

## 权限、数据与网络

- 权限：`INTERNET`、`ACCESS_NETWORK_STATE`、`ACCESS_WIFI_STATE`、`CHANGE_WIFI_MULTICAST_STATE`，全部为普通权限，安装时自动授予，无运行时弹窗。前两项用于连接/读取本机网络，后两项用于获取 Wi-Fi 局域网地址与在内嵌 Node 进程内保持 UDP 发现接收。
- `android:usesCleartextTraffic="true"`：连接局域网 `http://IP:端口`（包括本机回环 `http://127.0.0.1:端口`）与 `ws://` 需要；HTTPS/WSS 服务器同样可用，WebView 对证书错误一律取消并返回连接页。
- `android:extractNativeLibs="true"`：安装时把三套 ABI 的 `libnode.so` / `libriftnode.so` / `libc++_shared.so` 解出到 native library 目录，供 `System.loadLibrary` 加载。
- 应用私有数据：`files/nodejs-project/`（解压后的完整游戏/服务端）、`files/data/accounts.json`（账号/好友，更新保留）、`files/logs/server.log`（内嵌 Node 输出）、`files/local-port.txt`（当前实际端口）。WebView 的 localStorage 也保存在应用私有数据目录。
- `minSdk 24`（Android 7.0），`targetSdk 34`，`versionCode 11601`，`versionName 1.16.1`。
- libnode 18.20.4 的 ELF LOAD 段对齐为 4 KB（`0x1000`）；面向常见 4 KB 页大小的 Android 7.0+ 手机/模拟器。若设备使用其他页大小或极旧 WebView，请先更新系统 WebView 并在目标设备验收。
- WebView 渲染要求设备支持 WebGL（RIFT 的 3D 战场使用 Three.js/WebGL）。Android System WebView 过旧时请先更新「Android System WebView」或 Chrome。**腾讯应用宝电脑版（Androws）的 WebView 不提供 WebGL**，会出现“无法启动 3D 战场”，这不是服务端/联机逻辑问题，也不是支持的运行环境；请在实体 Android 手机上运行 APK，电脑上用 Windows 版。
- 局域网发现/加入失败常见原因：不同 Wi-Fi/访客网络、路由器 AP 隔离、Windows 防火墙阻止 `node.exe`（TCP 端口 + UDP 42858）、对方 RIFT 未启动或房间已关闭。可直接用邀请链接/完整地址连接，或让手机作房主。

## 当前验证范围（1.16.1）

- APK 构建成功（约 53.08 MB / 55,657,318 字节）；`apksigner verify` 使用 v2/v3 签名通过；`aapt dump badging` 校验包名 `com.rift.mobile`、versionCode `11601`、versionName `1.16.1`、minSdk 24 / targetSdk 34、应用标签与四项普通权限。
- 清单 `extractNativeLibs=true`；三套 ABI 均打包 `libriftnode.so`、`libnode.so`、`libc++_shared.so`；用 `llvm-readelf` 检查 NEEDED（`libnode.so`/`liblog.so`/`libc++_shared.so`/`libm.so`/`libdl.so`/`libc.so`）与每个 ABI 的 JNI 导出符号 `Java_com_rift_mobile_NodeRuntime_nativeStart`；APK 的 37 个资源条目与 `assets/nodejs-project-files.txt` 清单逐项对应、全部正斜杠；内嵌 `package.json` 为 1.16.1，`server/index.js` 含端口文件写入代码。
- **同版本 Node 运行验证**：Android 内置运行时为 Node.js 18.20.4；本机用 Windows 版 Node.js 18.20.4 运行仓库 55 项 Node 测试全部通过。把最终 APK 的 `assets/nodejs-project/` 按清单解出后用 Node.js 18.20.4 启动 `server/index.js`：`/healthz` 返回 ok、首页 HTTP 200。另用 Node 24 对同一解出目录验证首页、样式、主脚本、Three.js、共享模块均 200，`/ws` WebSocket 收到 `welcome`，`welcome.server.port` 等于实际端口，`welcome.server.hosts` 包含注入的 `RIFT_LAN_HOSTS`；`RIFT_PORT_FILE` 写入实际端口（含首选端口被占用时自动改用后续端口的逻辑由服务端原有测试/实现保证）。
- JVM 地址规范自测通过；JVM `RoomDiscovery.findRoom()` 与真实 Node RIFT 服务器异步实测，成功解析房主 IP/TCP 端口并返回房间号。
- 网页触屏层与端手互通由两套真实 Chrome 验收（1.15 引入；1.16.0 未改触屏逻辑，1.16.1 修复手机建房开始入口）：电脑端创建 1V1 房间、移动端通过邀请链接进入、双端同一房间（2 真人、0 AI）、房主开始后双方进入对局，手机端可正常开镜/开火/换弹/切枪/摆头/跳跃/蹲下/菜单/暂停恢复；服务端实际接受手机开火并保持弹药同步；双端快照互相可见；无控制台错误。
- **1.16.1 手机建房无法开始的修复与回归**：在 915×412 触屏横屏下复现：创建 5V5 房间后 `.hud { pointer-events:none }` 被 `.overlay` 继承，房间卡片无法接收触摸滚动，而“开始对战”按钮被挤到视口下方（top≈457，视口高 412），因此无法开始。修复：`.overlay` 明确恢复 `pointer-events:auto`；房间卡片启用 `overscroll-behavior:contain`、`-webkit-overflow-scrolling:touch`、`touch-action:pan-y`；底部操作区改为 sticky；短横屏增加紧凑布局（房间号、复制按钮、邀请信息、成员/提示与开始/退出按钮一屏可见）。用 CDP 在 915×412 触屏环境发送真实触摸事件点击「开始对战」：房间等待层关闭、HUD 倒计时启动（05:59）；桌面 1440×900 用鼠标点击也正常开始（06:00），两端控制台错误为 0。最终 APK 内嵌的 `styles.css` 已检查包含上述规则。
- **真机限制**：尚未在实体 Android 手机上安装运行（当前环境没有实体 Android 手机；尝试无硬件加速的 Android 11 x86_64 模拟器时 WHPX 不可用、TCG 在启动阶段崩溃，未进入系统）。腾讯应用宝电脑版无法提供 RIFT 所需的 WebGL，不能作为真机替代。APK 原生自动开服/WebView 加载路径已完成编译、打包检查、JNI/ELF 检查与同版本 Node 内嵌资源验证，但仍需在目标实体手机上做一次「首次启动 → 本机大厅 → 创建房间/本机开始」与「电脑用房间号/邀请链接加入手机房主」的验收；若遇到设备特定问题请记录 Android 版本、WebView 版本、手机 ABI 和 RIFT 日志。
