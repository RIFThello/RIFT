# RIFT VPS 一键部署（Docker Compose + Caddy + 自定义域名）

这套配置把 RIFT 跑在一台 Linux VPS 上，并由 Caddy 自动申请和续期 Let's Encrypt HTTPS 证书：

- `rift` 容器：RIFT 游戏服务器（Node，仅暴露在内部网络 `rift:3000`）。
- `caddy` 容器：公网 80 / 443 端口入口，反向代理 HTTP 与 WebSocket（`/ws`）到 RIFT，域名填写在 `.env` 后自动开启 HTTPS。
- 数据卷 `rift-data`：保存 `/app/data/accounts.json`（账号、好友、手机号绑定、会话令牌摘要）。重建镜像不会丢数据。
- 只有 80 和 443 对公网开放，3000 不需要暴露。

> 本目录的 Compose/Caddy 配置尚未在真实 VPS 上执行（开发机未安装 Docker CLI），首次上线时按下面步骤验证。

## 1. 先准备域名

1. 购买一个域名。个人项目建议 `.com`（约 10 美元/年）；`.xyz` 首年便宜但续费较贵；`.gg` 适合游戏品牌但价格更高。可选注册商：Cloudflare Registrar、Namecheap、Porkbun（需外币卡/PayPal），或阿里云 / 腾讯云（国内实名注册更方便）。
2. 在 DNS 服务商添加记录：
   - `A`记录：主机记录 `@`（或你想要的子域名，如 `play`）→ VPS 的公网 IPv4。
   - 如果 VPS 有 IPv6，可再添加 `AAAA` 记录。
   - 把 `www` 跳转到主域不是必须的；本配置只写一个域名。
3. 首次验证时建议使用 **DNS only / 仅解析**（Cloudflare 的小云朵关闭），让 Caddy 直接完成 HTTP-01 验证。拿到证书后如果确实需要 Cloudflare 代理，再开启并设为 SSL/TLS **Full (strict)**，同时确认 WebSockets 未被关闭。
4. 等待解析生效：`nslookup 你的域名`，确认返回 VPS IP。

### 免费二级域名方案（不购买域名）

想先用免费二级域名上线时，现有 Compose/Caddy 配置不需要改动，只要把 `deploy/.env` 里的 `DOMAIN` 换成免费域名即可。免费域名同样要求 VPS 有公网 IP，并且 80/443 能从公网访问。

**推荐：DuckDNS（`名字.duckdns.org`）**

1. 打开 <https://www.duckdns.org>，用 GitHub / Google / Twitter 等账号登录。
2. 创建一个子域名，例如 `rift-arena`，得到 `rift-arena.duckdns.org`。
3. 在该子域名的 `current ip` 中填入 VPS 的公网 IPv4，或打开更新 URL（把示例值换成自己的子域名和 token）：

   ```bash
   curl "https://www.duckdns.org/update?domains=rift-arena&token=你的TOKEN&ip=你的VPS公网IP"
   ```

4. 验证解析：`nslookup rift-arena.duckdns.org` 应返回 VPS IP。
5. 在 `/opt/rift/deploy/.env` 填写 `DOMAIN=rift-arena.duckdns.org`，再 `docker compose up -d --build`。

DuckDNS 在公共后缀列表（PSL）中，`rift-arena.duckdns.org` 会被 Let's Encrypt 当作独立域名计算证书限额，适合长期使用；VPS 公网 IP 变化时需要更新 DuckDNS 记录。

**免注册：sslip.io / nip.io（IP 编码在域名里）**

如果 VPS 公网 IPv4 是 `203.0.113.10`，可以直接使用：

- `rift.203-0-113-10.sslip.io`
- 或 `rift.203.0.113.10.nip.io`

它们会自动把域名解析到内嵌的 IP，无需注册账号或配置 DNS。已验证这类域名可以正常解析。注意：`sslip.io` / `nip.io` 不在公共后缀列表中，所有用户的证书共享 Let's Encrypt 每周 50 张的限额；如果证书签发报 `rateLimited`，稍后重试或改用 DuckDNS。域名不好记，也不适合作为长期品牌。

**不推荐用免费二级域名做这些事**

- 不要在免费域名上配置真实的手机号绑定短信（短信签名/回调通常需要自己的备案域名和资质）。
- 不要使用已停止服务的 Freenom 免费顶级域名（`.tk` / `.ml` 等）；`trycloudflare.com` 的随机临时隧道只适合临时演示，电脑/隧道关闭即失效。
- 免费域名可随时迁移：以后买了 `riftfps.com` 等正式域名，只需把 `DOMAIN` 改掉并把新域名解析到同一 VPS，Caddy 会自动签发新证书，账号数据不变。

## 2. VPS 建议

- **系统**：Ubuntu 22.04 / 24.04 LTS，x86_64。
- **配置**：最低 1 核 1GB 能跑，但推荐 **2 核 2GB 内存、5Mbps 以上带宽**，给 Node 40Hz 模拟、AI 和 Docker 留余量。
- **地域（实时 FPS 延迟很关键）**：
  - 面向中国大陆玩家且不想备案：优先香港 / 日本 / 新加坡 VPS（比欧美延迟低很多）。
  - 面向中国大陆玩家并准备长期公开运营：可考虑中国大陆 VPS，但域名在中国大陆服务器上对外提供 Web 服务通常需要 **ICP 备案**（约 1–3 周），请先完成备案再上线。
  - 只为海外朋友玩：选离玩家近的国际区域即可。
- 需要：公网 IPv4、安全组放行 TCP 80/443（以及 SSH 22）、**不要**放行 3000 给公网。

### 免费 VPS / 免费云选项（需要自己注册账号）

免费云服务器不可能匿名获得：都需要注册账户，多数还需要手机号和信用卡/借记卡验证（用于身份验证，不一定会扣费）。我无法替你注册、接受服务条款或完成实名/银行卡验证；你只需要注册并创建一台 Ubuntu 实例，把公网 IP 和 SSH 访问交给我，部署和域名由我完成。

> 逐屏操作清单见 [oracle-free-vps.md](oracle-free-vps.md)：从注册 Oracle、创建 Ubuntu 实例、下载 SSH 私钥，到放行 80/443 和把信息交给助手。

1. **Oracle Cloud Always Free（推荐长期免费）**
   - 官方文档：<https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm>
   - 每个账户永久免费额度包含：最多 2 台 `VM.Standard.E2.1.Micro`（AMD，1GB 内存）；或合计 2 OCPU / 12GB 内存的 `VM.Standard.A1.Flex`（Arm，可创建 1 台 1 OCPU + 6GB 或 2 OCPU + 12GB）；200GB 块存储；10TB/月出站流量。
   - 注册：<https://www.oracle.com/cloud/free/>，通常需要手机号和信用卡/借记卡验证；不要升级为 Pay As You Go、只使用 Always Free 资源不会产生费用。
   - **Home region 要慎选**（之后修改通常很麻烦）：面向中国大陆玩家建议 Singapore / Tokyo / Osaka；创建时必须选择 Always Free Eligible 的 Ubuntu 镜像，并分配公网 IPv4。
   - 创建后在实例的 VCN Security List / NSG 中放行入站 TCP 22、80、443（443/UDP 可选），**不要**放行 3000。
   - 注意：Oracle 官方保留回收“空闲实例”的权利（连续 7 天 CPU/网络等利用率过低，A1 还会看内存）；也可能遇到 Always Free 规格暂时无库存，换可用域或稍后重试。长期无人玩的实例有被回收风险。
2. **Google Cloud e2-micro Always Free（备选）**
   - 需要 Google Cloud 账户并绑定结算账户/银行卡；e2-micro 免费机时仅限 `us-west1`、`us-central1`、`us-east1` 三个美国区域，1GB 内存。
   - 服务器在美西，对面向中国大陆玩家的实时 FPS 延迟明显更高（常见 150–250ms 级别）；仅适合海外朋友或临时演示。
3. **Render 免费 Web Service（不适合当前版本持久化）**
   - 免费实例在 15 分钟没有 HTTP/WebSocket 消息后会休眠，下一次访问冷启动约 1 分钟；已有玩家的 WebSocket 消息可以阻止休眠。
   - 免费实例的本地文件系统在休眠/重新部署后会丢失，本项目目前在 `/app/data/accounts.json` 中保存账号与好友，直接部署到 Render 免费实例会导致账号数据丢失；除非后续改造成外部数据库/对象存储。且部署需要 GitHub/GitLab 仓库。
4. **不要使用的方案**：声称“永久免费、无需注册、无需信用卡”的陌生 VPS 清单（常为滥用/随时跑路）；Freenom 的 `.tk`/`.ml` 等免费顶级域名已停止服务。

免费 VPS 开好后，回到上一节用 DuckDNS 或 sslip.io 作为域名并启动部署。若只是想马上让朋友玩而不注册任何账号，只能使用本机 + `trycloudflare.com` 临时隧道（随机域名、电脑或进程关闭即失效），可在购买/注册 VPS 期间临时过渡。

## 3. 安装 Docker

登录 VPS 后（Ubuntu）：

```bash
curl -fsSL https://get.docker.com | sh
sudo usermod -aG docker "$USER"
newgrp docker
docker --version
docker compose version
```

> 如果不愿意使用 get.docker.com 脚本，可以按 Docker 官方文档添加 apt 仓库后安装 `docker-ce`、`docker-ce-cli`、`containerd.io`、`docker-buildx-plugin`、`docker-compose-plugin`。

## 4. 上传项目并启动

把整个项目目录（不需要 `node_modules` 也行，镜像内已有 `ws`；但保留也无妨）上传到 `/opt/rift`，例如在本机执行：

```powershell
scp -r C:\Users\wangrenhui\Documents\deepseek-harness\default-workspace <user>@<VPS_IP>:/opt/rift
```

若上传后多了 `default-workspace` 一层目录，进入它即可。

在 VPS 上：

```bash
cd /opt/rift/deploy
cp .env.example .env
nano .env                  # 把 DOMAIN 改成真实域名；配置真实短信网关（建议）
docker compose up -d --build
docker compose ps
docker compose logs --tail=60 caddy rift
curl -fsS https://你的域名/healthz
```

预期健康检查返回类似：

```json
{"name":"RIFT","ok":true,"online":0,"rooms":0,"publicRooms":0,"queues":{"team":{"count":0,"stage":"none","remainingMs":0}},"uptime":...}
```

然后用浏览器打开 `https://你的域名`。上线后先自测：注册两个账号 → 互相加好友 → 约战 1V1；再开两个浏览器进 5V5 队列。

## 5. 防火墙

只开放 SSH、80、443：

```bash
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw allow 443/udp
sudo ufw enable
sudo ufw status
```

云厂商控制台的安全组同样只放行上述端口，不要暴露 3000。RIFT 的 `3000` 只在 Docker 内部网络使用，Compose 中没有 publish。

## 6. 后续更新

```bash
cd /opt/rift      # 上传新代码覆盖项目文件后
cd deploy
docker compose up -d --build
```

- 账号数据在命名卷 `rift-data`，重建容器不会清空。
- 查看日志：`docker compose logs -f rift`；Caddy 日志：`docker compose logs -f caddy`。

### 备份账号数据

```bash
docker run --rm -v rift-data:/data -v "$PWD":/backup alpine \
  tar czf "/backup/rift-data-$(date +%F).tgz" -C /data .
```

把生成的 `rift-data-YYYY-MM-DD.tgz` 下载到安全位置保存。恢复时（先停服务）：

```bash
cd /opt/rift/deploy
docker compose stop rift
docker run --rm -v rift-data:/data -v "$PWD":/backup alpine \
  sh -c 'rm -rf /data/* && tar xzf /backup/你的备份文件.tgz -C /data'
docker compose start rift
```

## 7. 上线前必查

- **短信验证码**：不配置 `RIFT_SMS_WEBHOOK_URL` 时，绑定手机号会在网页上直接显示演示验证码，这不适合面向公众。请把 `RIFT_SMS_WEBHOOK_URL` 指向你自己的短信网关（需要能处理 POST JSON `{phone, code, app, purpose}`），或在关闭手机号绑定功能前先不要公开宣传该功能。
- **HTTPS**：必须通过上面的 `https://域名` 访问；不要直接暴露 3000。HTTPS 下浏览器会自动使用 `wss://`。
- **账号文件**：`accounts.json` 包含手机号、密码哈希、令牌摘要和好友关系，只在服务器本地卷中，不要公开下载或提交到代码仓库（`.gitignore` / `.dockerignore` 已排除）。
- **安全范围**：RIFT 仍是轻量级休闲对战实现，没有专业反作弊、验证码、防批量注册。公网开放后请做好备份与监控，必要时在 Caddy 前面加 Cloudflare 等防护。
- **域名解析未生效时**：Caddy 申请证书会失败，先检查 A 记录、安全组 80/443、DNS 缓存（`docker compose logs caddy` 可看到 ACME 错误）。

## 8. 不用 Docker 的原生部署（备选）

如果不想用 Docker：在 VPS 安装 Node.js 22+，把项目放到 `/opt/rift`，运行 `node server/index.js`，用 systemd 托管并设置 `RIFT_ACCOUNT_FILE=/var/lib/rift/accounts.json`；再用 Caddy/Nginx 反向代理到 `http://127.0.0.1:3000`。WebSocket 的升级头由 Caddy 自动处理；原生 systemd 配置需自行维护，当前仓库只提供了 Docker Compose 自动化版本。
