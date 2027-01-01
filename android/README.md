# RIFT Mobile（Android 唯一服务器客户端）

从 **1.17.0** 起，Android 版是“唯一服务器 + 多客户端”架构里的**触屏客户端**，不再在手机本地启动 RIFT 服务器。所有电脑和手机连接同一台服务器，账号、好友、在线状态、房间号与对局全部由服务端统一管理。

- 电脑端用 [Windows 客户端/服务器](../README.md) 启动唯一服务器（`RIFT.exe --server --no-open` 或 `start-server.cmd`）。
- 手机端打开 APK 后直接加载服务器地址（构建参数 `-ServerUrl` 写入 `assets/rift-server-url.txt`，默认 `http://192.168.1.3:3000`），进入与电脑相同的大厅。
- 手机端也可在原生连接页修改服务器地址；手机不在本地启动 Node 服务。

## 启动流程

1. `MainActivity.onCreate()` 读取 `assets/rift-server-url.txt` 中的唯一服务器地址（默认 `http://192.168.1.3:3000`）。
2. 调用 `startCentralServer()`，在 WebView 中直接加载该地址，不调用 `NodeRuntime.start()`。
3. 连接失败时回到原生连接页，可修改服务器地址后重新连接；页面会提示检查服务器电脑是否开机、RIFT 服务器是否启动、是否在同一 Wi-Fi、Windows 防火墙 TCP 3000 等。
4. 地址、账号、好友与房间都由唯一服务器保存；手机和电脑不需要各自开服，也不再需要跨服务器 UDP 好友转发。

> 1.17.0 APK 仍打包了 Node 运行时资源（约 53 MB），但 Android 客户端启动路径不会加载或运行它。后续可另出不含 Node 的纯客户端包以减小体积。

## 触屏操作

进入对局后点击「进入战场」即可开始触屏操作，不依赖鼠标锁定 / Pointer Lock：

- **移动**：左半屏浮动虚拟摇杆；向前推到底自动冲刺。
- **瞄准**：右半屏任意位置滑动（多指触控时左右手可同时操作）；开镜时灵敏度按 FOV 缩放。
- **右下按钮**：开火（按住；LR-8 仍遵守 1.2 秒拉栓与开火确认）、开镜（按住）、跳跃、蹲 / 滑（按住；冲刺中按一下进入滑铲）、换弹、切枪、左摆头 / 右摆头（按住）。
- **左上「菜单」**：打开战斗菜单，可调整瞄准灵敏度、继续战斗、离开比赛。
- **底部状态条**：护盾、生命、当前武器与弹药。
- **必须横屏**：APK 锁定 `sensorLandscape`。
- **Android 返回键**：加载中返回连接页；游戏中弹出菜单，可选「继续游戏 / 返回唯一服务器 / 手动连接其他服务器 / 退出应用」。

电脑端键鼠操作不受影响；网页客户端按设备能力切换。手机浏览器（包括 iPhone）直接打开服务器地址也会自动使用触屏层，但不会本地开服。

## 房间、好友与跨端联机

- 所有 Windows 客户端与 Android 客户端都连接同一服务器，`/healthz` 的在线人数是全局真实在线人数。
- 同一服务器的电脑和手机进入同一大厅；创建房间得到 5 位房间号和邀请链接，另一端输入房间号或打开邀请链接即可进入同一房间，由房主点「开始对战」。
- 好友、账号、UID、在线状态、1V1 约战都只在这一台服务器的 `accounts.json` 中，因此电脑与手机玩家直接互为好友/可约战，不再依赖 UDP 42858 跨服务器查找（本版客户端之间的房间加入也不再依赖 UDP 广播）。
- 1.16.1 修复的手机横屏开始按钮（房间遮罩 pointer-events、触摸滚动、sticky 底部操作区、短横屏紧凑布局）在 1.17.0 中保留。
- 跨公网联机需要服务器电脑地址可从公网访问（端口转发、公网 VPS 或内网穿透）；同一 Wi-Fi 用服务器局域网地址 `http://192.168.1.3:3000`。

## 构建 APK

脚本：`scripts/build-android.ps1`。不需要 Gradle，使用 Android SDK 命令行工具完成原生 JNI 编译 → aapt2 → javac → d8 → ZIP 组装 → zipalign → apksigner。

需要：

- JDK 17（`javac`、`keytool`）
- Android SDK `platforms;android-34` 与 `build-tools;34.0.0`
- Android NDK r26d（编译 JNI 桥、提供 `libc++_shared.so`）
- nodejs-mobile 运行时（当前使用 `nodejs-mobile-react-native@18.20.4` 的 `android/libnode`，含 Node.js 18.20.4 的 `libnode.so` 与 `include/node`）。虽然客户端不再启动 Node，构建脚本目前仍打包它，后续可改成纯客户端构建。

默认工具链目录为 `%LOCALAPPDATA%\rift-android-tools`：

- `jdk17\`
- `sdk\`（`platforms\android-34`、`build-tools\34.0.0`、`ndk\26.3.11579264`）
- `node18\package\android\libnode\`

构建：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\build-android.ps1 `
  -ServerUrl 'http://192.168.1.3:3000'

# 调试版（WebView 远程调试，文件名带 -debug）
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\build-android.ps1 -Debuggable

# 其他工具链位置
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\build-android.ps1 `
  -JdkHome 'C:\jdk17' -AndroidSdk 'C:\android-sdk' `
  -NdkHome 'C:\android-sdk\ndk\26.3.11579264' `
  -NodeRuntimeDir 'C:\nodejs-mobile\android\libnode'
```

参数：`-ServerUrl` 写入 APK 内 `assets/rift-server-url.txt`（默认 `http://192.168.1.3:3000`）；`-Abis` 可只构建部分 ABI；`-OutputDir` 默认 `dist`。脚本生成 `dist\RIFT-Mobile-<version>.apk`（版本号取自 `AndroidManifest.xml`）。

脚本先把 `public/`、`shared/`、`server/`（排除 `server/data`）、`vendor/`、`node_modules/ws/` 与 `package.json` 复制到 `assets/nodejs-project/`，并生成 `nodejs-project-files.txt`；同时写入 `assets/rift-server-url.txt`。资源以手动正斜杠 ZIP 条目写入 APK（避免 Windows aapt2 反斜杠资源名与 8.3 短路径偏移问题）。

### 签名

APK 使用 `android/signing/rift-android.jks` 的本地自签名证书（PKCS12，别名 `riftmobile`，有效期 10000 天）。密码在 `android/signing/signing.properties`，仅用于本机侧载与版本更新连续性，**不是应用商店签名**。发布前请妥善保存 keystore；`.gitignore` 已排除 `android/signing/`，不要把它提交到公开仓库。

## 原生代码

- `src/com/rift/mobile/MainActivity.java`：读取 `assets/rift-server-url.txt`，默认直接加载唯一服务器；保留原生连接页用于修改服务器地址/失败重试；WebView 配置、返回键、全屏横屏、MulticastLock；**不再调用 `NodeRuntime.start()`**。
- `src/com/rift/mobile/NodeRuntime.java`、`jni/rift_node_jni.cpp`：保留的原生 Node 启动桥（1.16.x 自包含模式使用），1.17.0 的 Android 启动路径不使用。
- `src/com/rift/mobile/ServerAddress.java`：纯 Java 地址/邀请/房间号规范化（JVM 自测覆盖 IPv4/IPv6、裸 IP:端口、邀请链接、错误协议/端口等）。
- `src/com/rift/mobile/RoomDiscovery.java`：纯 Java UDP 42858 房间发现（旧机制保留；统一服务器模式不需要靠它找房主）。
- `res/`：应用图标、名称、深色 Material 主题。
- `tests/`：JVM 自测入口。

## 权限与数据

- 权限：`INTERNET`、`ACCESS_NETWORK_STATE`、`ACCESS_WIFI_STATE`、`CHANGE_WIFI_MULTICAST_STATE`（普通权限，安装自动授予，无运行时弹窗）。
- `usesCleartextTraffic=true`：允许连接局域网/自建服务器 `http://IP:3000` 与 `ws://`；HTTPS/WSS 同样可用。
- `extractNativeLibs=true`：三套 ABI 的原生库安装时解出。
- 客户端本地只保存 WebView 缓存/登录态和上次填写的服务器地址；账号、好友、房间数据在唯一服务器上。
- `minSdk 24`（Android 7.0），`targetSdk 34`，当前 versionCode `11700`、versionName `1.17.0`。

## 1.17.0 验证范围

- APK 构建成功：约 53.08 MB / 55,657,390 字节；`apksigner verify` v2/v3 通过；`aapt dump badging` 校验 `com.rift.mobile`、versionCode 11700、versionName 1.17.0、minSdk 24、targetSdk 34、四项权限。
- 包内 `assets/rift-server-url.txt` 为 `http://192.168.1.3:3000`；内嵌 `package.json` 为 1.17.0；三套 ABI 的原生库与 37 个资源清单通过检查（虽然后续客户端不启动内置 Node）。
- **同一服务器桌面 + 手机浏览器 E2E**：一个 Node 服务器；桌面 1440×900 与手机触屏 915×412 独立浏览器上下文都连接同一 URL；`/healthz online=2`；桌面创建 5V5 房间、手机用房间号加入，两端「真人 2/10 · AI 8」，手机非房主；桌面点开始后两端进入同一局，HUD 时间均 `06:00`，地图均「熔炉工厂」，控制台错误 0。
- 1.16.1 触摸修复回归：915×412 用真实 CDP 触摸点击「开始对战」，房间等待层隐藏、HUD 倒计时启动；桌面 1440×900 鼠标点击正常。1.17.0 保留了修复后的 CSS。
- 未在实体 Android 手机上安装验收（当前环境没有 Android 设备；应用宝电脑版 Win 容器不提供 WebGL）。仍需在真机上确认连接唯一服务器、进入大厅、加入房间和好友界面。
- Windows 端与服务器模式验证见主 [README](../README.md)。
