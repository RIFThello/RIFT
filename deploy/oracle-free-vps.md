# 免费永久上线：Oracle Cloud Always Free 创建 RIFT 服务器

目标：拿到一台**长期在线、可 SSH 登录的 Ubuntu 云服务器**，之后由我完成 RIFT 部署和 `sslip.io` 免费 HTTPS 域名绑定。

为什么需要这一步：`sslip.io` / DuckDNS 只是免费“门牌号”；`sslip.io` 会按域名里写的 IP 解析到服务器。真正让网页 24 小时可访问的是一台长期开机的服务器。当前临时链接跑在这台电脑上，Pinggy 免费隧道 60 分钟到期，Cloudflare 临时隧道在当前网络被限流；免费云服务器都需要注册账号并完成手机号/银行卡验证，这一步必须由你本人完成。

> 下面按 Oracle Cloud 网页控制台 2026 年常见界面整理；按钮文字可能随改版略有差异。注册和创建实例本身免费，Always Free 资源不升级为付费账户不会扣费。以官方页面为准：<https://www.oracle.com/cloud/free/>。

## 1. 注册 Oracle Cloud 免费账号

1. 打开 <https://www.oracle.com/cloud/free/>，点 **Start for free**。
2. 填写邮箱、姓名、国家/地区（China 或实际所在地），按邮件完成验证。
3. 手机验证（接收短信验证码）。
4. 添加信用卡/借记卡做身份验证：Oracle 通常会做小额预授权验证，不升级到 Pay As You Go 不会对 Always Free 资源收费。虚拟卡/预付卡可能无法通过，按注册页提示为准。
5. 注册时选择 **Home region（主区域）**：
   - 面向中国大陆玩家，优先 **Singapore（新加坡）**、**Tokyo（东京）** 或 **Osaka（大阪）**。
   - 主区域之后迁移很麻烦，官网文档明确 Always Free 计算资源必须建在 Home region。
   - 不建议选美国/欧洲，FPS 延迟会高很多；也不建议选中国大陆区域（不需要备案的海外区域更适合 sslip.io 免费域名）。
6. 完成后登录 <https://cloud.oracle.com/>。

## 2. 创建 Ubuntu 实例

1. 左上角菜单 ☰ → **Compute → Instances → Create instance**。
2. **Name**：`rift-server`。
3. **Image**：点 Edit 选择 **Canonical Ubuntu**，版本选 **24.04** 或 **22.04**；确认带 **Always Free Eligible** 标记。
4. **Shape**：
   - 最简单：**VM.Standard.E2.1.Micro**（AMD，1 GB 内存，Always Free）。
   - 更宽裕：**VM.Standard.A1.Flex**（Ampere Arm），把 OCPU 设为 1、内存设为 6 GB（在 Always Free 合计 2 OCPU / 12 GB 额度内）。
   - 如果提示 **Out of host capacity**：换一个 Availability domain 再试，或改选 E2.1.Micro；这是免费规格暂时无库存，不是操作错误。
5. **Networking**：保留自动创建的 VCN/Public subnet，确认 **Assign a public IPv4 address** 为 Yes。
6. **SSH keys**：
   - 推荐你点 **Generate a key pair for me**，下载并保存私钥（`.key` 文件，不要发给任何人）。
   - 也可以选 **Paste public keys**，把我们生成的部署公钥粘贴进去（可以只加这一把专用公钥）。
   - 不要使用密码登录。
7. **Boot volume**：保持默认（约 50 GB，在 Always Free 200 GB 额度内）。
8. 点 **Create**，等待状态变为 **Running**（通常 1–3 分钟）。
9. 在实例详情页记下 **Public IP address**（公网 IPv4）。

## 3. 打开防火墙端口

Oracle 默认只放行 SSH（22），需要在 VCN 安全列表里额外放行 80 和 443：

1. 实例详情页 → **Networking** 标签 → 点击 VCN 名称。
2. 在 VCN 页面找到 **Security Lists** → 点 **Default Security List for …**。
3. **Add Ingress Rules**，添加：
   - Source Type: CIDR，Source CIDR: `0.0.0.0/0`，IP Protocol: TCP，Destination Port Range: `80`
   - 同样添加 TCP `443`
   - 确认 TCP `22` 存在（通常已有）
4. 保存。

说明：**不要**放行 3000。RIFT 部署后只在服务器内部监听 3000，由 Caddy 通过 80/443 对外提供 HTTPS 和 WebSocket。

## 4. 检查 SSH 能否登录

在你自己的电脑 PowerShell 里执行（把 `<私钥路径>` 和 `<IP>` 换掉）：

```powershell
ssh -i "<私钥路径>" ubuntu@<IP>
```

- Oracle Ubuntu 镜像默认用户名是 `ubuntu`。
- 首次连接会问是否信任主机指纹，输入 `yes`。
- 若提示私钥权限过宽，在 Windows 上右键私钥文件 → 属性 → 安全 → 只保留当前用户读取；或用 `icacls <私钥路径> /inheritance:r /grant:r "$($env:USERNAME):(R)"` 收紧权限。
- 登录成功后输入 `lsb_release -a` 应显示 Ubuntu；此时不要再输入 `exit`，先告诉助手“已登录”。

## 5. 交给助手完成

把下面信息发给助手即可：

- 服务器公网 IP：`<IP>`
- SSH 用户名：`ubuntu`（一般固定）
- 私钥文件路径（**只在本机告诉助手，不要粘贴到公开地方**），或把 Oracle 下载的私钥放到本机某个安全目录并把路径告诉助手
- 如果不想交出私钥：也可以由助手生成一把新的部署公钥，你把它加到实例的 `~/.ssh/authorized_keys`，之后助手用对应的私钥登录；首次配置仍需要你自己登录实例。

助手随后会执行：

1. 通过 SSH 登录并安装 Docker。
2. 把项目上传到 `/opt/rift`。
3. 在 `deploy/.env` 写入 `DOMAIN=rift.<VPS-IP-用横线连接>.sslip.io`。
4. `docker compose up -d --build`；Caddy 自动申请 Let's Encrypt 证书。
5. 从公网验证 `/healthz`、首页和 WSS；账号数据在 `rift-data` Docker 卷中持久化。

最终地址示例：公网 IP 为 `203.0.113.10` 时，正式地址是：

```
https://rift.203-0-113-10.sslip.io
```

不需要购买域名、不需要注册 DuckDNS；只要这台 Oracle 实例在运行且 80/443 畅通，这个 HTTPS 地址就一直有效。以后如果买了真正的域名（例如 `riftfps.com`），只需把新域名解析到同一 IP，改一下 `deploy/.env` 的 `DOMAIN` 并重启 Caddy，账号数据完全保留。

## 常见问题

- **注册被拒绝/无法验证卡片？** Oracle 对部分地区的免费注册审核较严，试 Google Cloud 免费 e2-micro（仅美国三个区，需要绑定结算卡，延迟高）或其他你已有的免费/低价 VPS 账号；或者先用当前临时隧道，等你方便时再注册。
- **Always Free 会不会收费？** 只使用 Always Free 标记的资源、账号停留在 Always Free（不升级 Pay As You Go）通常不收费；请勿创建超出免费额度的付费资源。Oracle 保留回收长期空闲实例的权利，小范围朋友试玩没问题，正式长期使用需留意实例活跃度或考虑升级/付费。
- **无法创建 A1.Flex？** 换可用域重试，或选择 E2.1.Micro；对 RIFT 小规模朋友局，1GB 内存足够。
