# RIFT / 裂境

**极简 3D 在线枪战 · 唯一服务器 + 多客户端 · Windows / Android 端手互通 · 5V5 团队竞技 / 大乱斗 / 1V1 单挑 · 六张随机地图 · 改枪 · Q/E 摆头 · 栓动狙击 · 好友约战**

**GitHub 仓库：<https://github.com/RIFThello/RIFT> · 下载：<https://github.com/RIFThello/RIFT/releases>**

![RIFT 5V5 实战](docs/screenshots/team-live.png)

## 1.17.0：唯一服务器 + 多客户端

从 **1.17.0** 起，RIFT 改为“**一台服务器，所有玩家都是客户端**”：

- 只运行一个 Node.js RIFT 服务端：它权威模拟 40 Hz 对局、20 Hz 快照，保存账号、好友、在线状态、房间号、好友约战和账号数据。
- **Windows 和 Android 都只是客户端**：普通启动不再各自启动本地服务器，全部连接同一个服务器地址。
- 所以电脑玩家和手机玩家在同一个大厅、同一份在线列表、同一套好友关系里；好友申请、在线状态和 1V1 约战不再需要在两台服务器之间转发。
- 当前这台 Windows 服务器默认为 `http://192.168.1.3:3000`。Windows 客户端地址保存在 `RIFT.exe` 同目录的 `server-url.txt`；Android 默认地址打包在 APK 的 `assets/rift-server-url.txt`，也可在手机原生连接页修改。
- 1.16.1 的手机横屏房间卡片触摸/开始按钮修复继续保留在 1.17.0 的网页客户端中。

![手机触屏版](docs/screenshots/mobile-touch.png)

## 这台 Windows 电脑作为唯一服务器

**启动唯一服务器（只需在服务器电脑上做）：**

```powershell
# 便携文件夹或安装目录中双击 start-server.cmd 即可；
# 它等价于：
.\RIFT.exe --server --no-open
```

服务器默认监听 `0.0.0.0:3000`，账号数据在 `%LOCALAPPDATA%\RIFT\data\accounts.json`，日志在 `%LOCALAPPDATA%\RIFT\logs\server.log`。首次启动若 Windows 防火墙询问，请允许 `node.exe` 访问专用网络；需要放行 TCP 3000 / UDP 42858。

也可以 `RIFT.exe --server` 在同一台电脑上同时开服务器并打开本机客户端窗口。服务器模式与客户端模式使用不同的单实例锁，因此同一文件夹里的 `RIFT.exe`（客户端）可以和服务器窗口同时运行。

**Windows 客户端：**

```powershell
.\RIFT.exe                                  # 客户端：读取同目录 server-url.txt
.\RIFT.exe --server-url http://192.168.1.3:3000   # 临时指定唯一服务器
.\RIFT.exe --browser                        # 用默认浏览器打开同一个服务器
```

普通 `RIFT.exe` 不再启动本地 Node 服务器。客户端窗口内嵌 Microsoft Edge WebView2，不打开浏览器标签页；服务器地址变化时编辑 `server-url.txt` 或使用 `--server-url`。

**Android 客户端：**

1. 安装 `RIFT-Mobile-1.17.0.apk`（Android 7.0+，arm64-v8a / armeabi-v7a / x86_64）。
2. 与服务器电脑连接同一 Wi-Fi 后打开应用。默认自动加载 `http://192.168.1.3:3000`（构建时 `-ServerUrl` 写入），直接进入与电脑相同的大厅。
3. 如果服务器换了地址，点「手动连接其他服务器」，填写 `http://服务器IP:3000` 后重新连接；应用会记住最近填写的地址。手机端不再启动本机服务器，也不再在手机本地开服。
4. 完整触屏操作：左侧浮动摇杆（推到底自动冲刺）、右侧滑动瞄准、开火/开镜/跳跃/蹲滑/换弹/切枪/左右摆头/菜单。

> 服务器电脑需要保持开机并运行 `start-server.cmd`。同一 Wi-Fi 使用上面的局域网地址即可；要让外网朋友加入，需要路由器端口转发、公网 VPS（见 [deploy/README.md](deploy/README.md)）或内网穿透，并保证服务器地址可从公网访问。Android 手机在没有连接同一 Wi-Fi 时，可在连接页填写可访问的公网/穿透地址。

**默认地址配置：**

- Windows：构建时 `-ServerUrl` 写入 `RIFT-portable-*/server-url.txt` 并作为 `RIFT.exe` 的兜底；运行时只需修改该文本文件。
- Android：构建时 `-ServerUrl` 写入 `assets/rift-server-url.txt`；客户端运行时可修改连接页中的地址。
- 当前唯一服务器在局域网内的地址由 `ipconfig` 查看（本机为 `192.168.1.3`）。建议在路由器里给服务器电脑固定 DHCP 地址。

## 当前版本下载

GitHub Release **v1.17.0**：<https://github.com/RIFThello/RIFT/releases/tag/v1.17.0>

- `RIFT-Mobile-1.17.0.apk` — Android 触屏客户端（约 53.08 MB，versionCode 11700）
- `RIFT-Setup-1.17.0.exe` — Windows 客户端 + 服务器安装/升级程序
- `RIFT-1.17.0-portable.zip` — Windows 客户端 + 服务器便携版（含 `start-server.cmd`、`server-url.txt`）
- `RIFT-1.15.0-portable.zip` — 历史 1.15.0 Windows 便携版（仅归档）
- `RIFT-readme.txt` — Windows 安装、启动唯一服务器、客户端连接说明

## 玩法

- **5V5 团队竞技**：最多 10 名真人，30 击杀或 6 分钟；不足由 AI 补齐。
- **大乱斗（FFA）**：最多 8 名真人，20 击杀或 5 分钟；AI 补齐至 6 人。
- **1V1 单挑**：2 名真人，10 击杀或 4 分钟；不补 AI，需要两名真人到齐后由房主开始。
- **房间号联机**：大厅创建房间得到 5 位房间号与邀请链接。所有客户端已连接同一台服务器，电脑或手机在同一大厅里输入房间号或打开邀请链接即可加入；房主点「开始对战」。
- **六张随机地图**：裂境竞技场、十字火线、四象堡垒、熔炉工厂、镜廊迷城、穹顶花园；每局随机且不连续重复。
- **四把武器**：VK-7 脉冲步枪、C-9 蜂鸟冲锋枪、LR-8 长弓狙击步枪（6 倍镜、100 身体伤害、1.2 秒拉栓）、KV-12 破阵霰弹枪；枪口/瞄具/握把/弹匣改枪。
- **移动与视角**：冲刺、蹲/滑铲、跳跃、Q/E 摆头、锥形视野、护盾/生命、延迟补偿；服务端 40 Hz 模拟、20 Hz 快照。
- **账号与好友**：注册/登录、30 天免登录令牌、手机号绑定（演示验证码）、唯一 8 位 UID。登录后按 UID 或用户名/呼号搜索添加好友；同一服务器内显示在线状态并可直接发起 1V1 约战。
- **手机浏览器**：不安装 APK 的 iPhone/平板可直接用浏览器打开同一服务器地址，网页会检测触屏并显示触屏控制层；但手机本地开服仅通过服务器电脑，客户端都不再自行开服。

## 源码运行与构建

需要 Node.js `>=18.20`（Android 内置运行时为 Node.js 18.20.4；Windows 分发内置 Node.js x64）。

```powershell
npm install
npm start                                  # 运行唯一服务器（默认 0.0.0.0:3000）
# 或
node server/index.js
```

服务端环境变量：`PORT`（默认 3000，占用时自动尝试后续端口）、`HOST`（默认 0.0.0.0）、`RIFT_ACCOUNT_FILE`、`RIFT_PUBLIC_URL`、`RIFT_DISCOVERY_PORT`、`RIFT_LAN_HOSTS`、`RIFT_PORT_FILE`。

**Windows 安装版/便携版：**

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\build-bundle.ps1 `
  -Version 1.17.0 -PortableName 'RIFT-portable-1.17.0' -ServerUrl 'http://192.168.1.3:3000'
```

**Android APK：**

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\build-android.ps1 `
  -ServerUrl 'http://192.168.1.3:3000'
```

构建依赖 JDK 17、Android SDK platform/build-tools 34、NDK r26d、nodejs-mobile 的 libnode 运行时（本机默认位于 `%LOCALAPPDATA%\rift-android-tools\`）。脚本用 aapt2/javac/d8/zipalign/apksigner 构建，不需要 Gradle；详细说明见 [android/README.md](android/README.md)。

**Linux/云端部署：** [deploy/README.md](deploy/README.md) 提供 Docker Compose + Caddy + HTTPS 部署方案；任何能运行 `node server/index.js` 的机器都可作为唯一服务器，然后把其公网地址写入各客户端。

## 1.17.0 验证记录

- Node 测试：`npm test` 共 **55 项全部通过**（Node.js 18.20.4 与 24.22.3）。
- **同一服务器的桌面 + 手机浏览器 E2E**：一个 `node server/index.js` 实例；桌面 1440×900 与手机触屏 915×412 两个独立浏览器上下文都打开同一个 `http://127.0.0.1:PORT/?debug=1`。`/healthz` 显示 `online=2`；桌面创建 5V5 房间，手机输入同一个房间号加入，双方都显示「真人 2/10 · AI 8」且手机不是房主；桌面点击开始后，两端同时进入同一局，HUD 时间均为 `06:00`，地图均为「熔炉工厂」，两端控制台错误均为 0。
- **1.16.1 触摸修复保留**：915×412 触屏点击「开始对战」可启动对局（此前问题：房间遮罩继承 `pointer-events:none`、按钮在视口外）；桌面 1440×900 鼠标点击正常。
- **Windows 1.17.0**：便携版 `--smoke`/`--server` 正常；同一文件夹的 `--server --no-open` 与普通客户端可同时运行（单实例锁按模式区分），真实客户端连接后服务器 `online=1`；`--client-smoke` 通过 `server-url.txt` 和 `--server-url` 均返回 0；1.16.1 → 1.17.0 静默升级后旧/新版均启动成功，账号数据长度与 SHA-256 不变。
- **Android 1.17.0 静态检查**：versionCode 11700 / versionName 1.17.0；APK 内 `assets/rift-server-url.txt` 为 `http://192.168.1.3:3000`；`MainActivity` 不再调用 `NodeRuntime.start()`，启动路径只连接唯一服务器；v2/v3 签名通过；三套 ABI 原生库与 37 个内嵌资源清单完整。
- **尚未在实体 Android 手机上运行验收**（当前环境没有 Android 设备；应用宝电脑版 WebView 不提供 WebGL，无法替代真机）。手机端代码已通过触屏浏览器仿真和 APK 静态/打包检查，仍需在真机确认连接唯一服务器、大厅、房间与好友界面。

## 已知限制与说明

- **唯一服务器是单点**：服务器电脑关机、休眠或断网时所有客户端都无法游戏；服务器上的 `accounts.json` 是账号/好友的唯一数据源，请备份；服务器重启后进行中的对局和房间不恢复，账号与好友保留。
- **局域网 vs 公网**：当前默认地址为 `http://192.168.1.3:3000`，仅同一 Wi-Fi 可直接访问；外网玩家需要服务器地址公网可达（端口映射/公网 VPS/内网穿透），并建议 HTTPS/WSS 反向代理。本机未做公网暴露。
- **手机 APK 体积**：1.17.0 APK 仍约 53 MB，因为构建仍打包了 Node 运行时资源但客户端路径不再启动它；后续可改为纯客户端薄包以减小体积（不影响当前功能）。
- **签名**：Windows EXE 未做数字签名；APK 为本地自签名（v2/v3），不是应用商店签名。
- **腾讯应用宝电脑版（Androws）**：其 Android WebView 不提供 WebGL，会报“无法启动 3D 战场”；请在实体 Android 手机上运行 APK，电脑上直接使用 Windows 客户端。
- **账号/安全**：RIFT 是面向朋友联机的轻量实现；公网部署请自行增加 HTTPS、强密码、备份与必要的防护。

## 许可

项目代码用于个人学习与娱乐。Three.js 使用 MIT 许可（`vendor/THREE-LICENSE.txt`）；`ws` 使用 MIT 许可（`node_modules/ws/LICENSE`）。
