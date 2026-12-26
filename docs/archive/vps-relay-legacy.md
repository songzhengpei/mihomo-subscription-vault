# VPS 中继和 Tailscale 出口兼容部署

> 本文记录旧版部署。Relay v2 固定访问已校验的公网地址，不支持下文的 Node 环境代理配置。请勿将家庭升级脚本用于此部署。

2026-12-15 稳定版的[隧道自动恢复](private-upstream-relay.md#隧道自动恢复)针对家庭单机拓扑。旧 VPS 桥接部署不直接套用该脚本。切换连接器前先暂停旧的探测任务，确认生产绑定只指向预期设备后再启用。

这份手册只适用于仍需保留 VPS 的旧环境。使用 [iStoreOS 家庭直连](private-upstream-relay.md) 时跳过本页，无需开启出口节点。

## VPS 部署结果

```text
客户端 ──固定 Provider 地址──> Worker ──读取──> R2 快照
                                |
                            后台触发更新
                                |
                直连 → Browser Rendering → 私有 VPC Relay
                                              |
                              Cloudflare Tunnel（VPS）
                                              |
                                  127.0.0.1:8788 Relay
                                              |
                         VPS 直接出网，或可选家庭出口：
                                              |
                            127.0.0.1:1056 HTTP 代理
                                              |
                               Tailscale userspace 客户端
                                              |
                               常开的家庭路由器/NAS → 上游
```

自动模式下 Relay 在上游 403 后作为最后一级回退。VPS 转家庭出口方案需要两台设备在线，个人电脑
可以关机。它只改变 Relay 的下载路径，不修改 VPS 的系统默认路由。

Relay **只下载 Worker 传入的订阅 URL**，不会登录机场、处理验证码、生成链接或自动
访问授权页面。更换机场 Token 时，只在本项目后台编辑链接，无需改 VPS。

## 准备与执行位置

- **本机仓库目录**：Git、Node.js/npm、`npm ci` 完成；登录正确的 Cloudflare 账号，
  Worker 已能运行，并已保管实例密钥和备份。
- **Linux VPS**：Docker Engine、Compose v2、Git、`curl`、SSH 和 sudo 权限；可以拉取官方
  Node、cloudflared、可选 Tailscale 镜像。以下 VPS 命令使用 Bash。
- **Cloudflare 控制台**：有创建 Tunnel、VPC Service 和绑定 Worker 的权限。
- **可选家庭设备**：路由器/NAS/Linux 主机常开，已加入自己的 Tailscale 网络，家庭网络
  能下载上游，并能被配置为出口节点。

先检查，不要重装已经正常工作的 Docker：

```bash
# Linux VPS
docker --version
sudo docker compose version
sudo systemctl is-active docker
sudo ss -lntup
```

确认 `127.0.0.1:8788` 未被占用；家庭方案另需 `127.0.0.1:1056`，以及与现有
Tailscale 服务不冲突的 UDP 端口。模板使用 UDP 41642。不要停止别的项目来腾端口。

私有目录由 root 持有，普通用户不能直接 `cd` 进入。**下面所有 VPS 命令在 root Bash
终端执行**；每次 SSH 后先运行 `sudo -i`，再进入相应目录。示例里的 `sudo` 可保留。
首次准备源码可执行：

```bash
sudo -i
git clone https://github.com/songzhengpei/mihomo-subscription-vault.git /root/mihomo-subscription-vault
cd /root/mihomo-subscription-vault
```

已有仓库时进入实际目录，不重复 clone；不要在已有实例上直接照抄首次安装的覆盖命令。

## 1. 准备私有目录

以下示例在 VPS 的**仓库根目录**执行。如果代码只在本机，先把这些无凭据文件通过
SCP 传到 VPS，再执行安装。本文统一使用 `/opt/mihomo-subscription-relay`。
首次部署创建目录；升级已有实例时先按后文备份，不要覆盖自己的 `.env` 或 Token。

```bash
sudo install -d -m 0700 /opt/mihomo-subscription-relay
sudo install -m 0644 deploy/vps-relay/Dockerfile /opt/mihomo-subscription-relay/Dockerfile
sudo install -m 0644 deploy/vps-relay/.dockerignore /opt/mihomo-subscription-relay/.dockerignore
sudo install -m 0644 deploy/vps-relay/docker-compose.yml /opt/mihomo-subscription-relay/docker-compose.yml
sudo install -m 0644 deploy/vps-relay/docker-compose.tailscale.yml /opt/mihomo-subscription-relay/docker-compose.tailscale.yml
sudo install -m 0644 scripts/upstream-relay.mjs /opt/mihomo-subscription-relay/upstream-relay.mjs
sudo install -m 0600 deploy/vps-relay/.env.example /opt/mihomo-subscription-relay/.env
```

最终目录包含上述文件，以及稍后创建的 `tunnel-token` 和可选 `tailscale-state/`。
`.dockerignore` 仅允许构建所需文件进入镜像上下文；不要删除它后把整个凭据目录发给构建器。

## 2. 创建 Tunnel 并启动 Relay

在自己的 Cloudflare 账号创建一个专用、远程管理的 **Cloudflared Tunnel**，记下
Tunnel ID，取得安装提示中的 Tunnel Token。此处不需要发布公网 hostname，也不用
给路由器开端口。界面入口可能变化，见
[官方 Tunnel 创建说明](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/get-started/create-remote-tunnel/)。

在 VPS 交互终端输入 Token，不把值放进 shell 命令历史：

```bash
read -rsp 'Cloudflare Tunnel Token: ' relay_tunnel_token
printf '\n'
printf '%s' "$relay_tunnel_token" | sudo tee /opt/mihomo-subscription-relay/tunnel-token >/dev/null
unset relay_tunnel_token
sudo chown root:65532 /opt/mihomo-subscription-relay/tunnel-token
sudo chmod 0640 /opt/mihomo-subscription-relay/tunnel-token

cd /opt/mihomo-subscription-relay
sudo docker compose config --quiet
sudo docker compose up -d --build
sudo docker compose ps
curl --fail --silent --show-error http://127.0.0.1:8788/health
sudo docker compose logs --tail 30 tunnel
```

通过标准：Relay 为 healthy，健康接口返回 `{"ok":true}`，Tunnel 日志已建立连接，
控制台对应 Tunnel 显示在线。`ss -lntp` 中 8788 应只监听 `127.0.0.1`。

不需要开放公网 8788 或 1056。[Workers VPC 隧道要求](https://developers.cloudflare.com/workers-vpc/configuration/tunnel/)指定 QUIC，需要允许 UDP 7844 出站。若网络阻断，保留原来可用的中继或使用手动上传。HTTP/2 不能替代此路径的 QUIC。保持 Relay 只监听回环。

## 3. 创建 VPC Service 并绑定 Worker

在**本机仓库目录**执行，替换 `<YOUR_TUNNEL_ID>` 为上一步的 ID：

```bash
npx wrangler whoami
npx wrangler vpc service create subscription-relay --type http --tunnel-id <YOUR_TUNNEL_ID> --ipv4 127.0.0.1 --http-port 8788
```

记下返回的 **Service ID**。也可以在 Workers VPC 控制台创建同样的 HTTP Service，
选择这个 Tunnel，目标 IPv4 为 `127.0.0.1`，HTTP 端口为 `8788`。这里的 loopback
指向 Tunnel 所在的 VPS，不是本机或 Worker。官方步骤和权限要求见
[Workers VPC 入门](https://developers.cloudflare.com/workers-vpc/get-started/)及
[VPC Service 配置](https://developers.cloudflare.com/workers-vpc/configuration/vpc-services/)。

在**实际部署使用的 Wrangler 配置**顶层加入以下字段，保留原有 Worker 名称、R2、
Browser Binding、自定义域名等内容，不要用这个片段覆盖整个配置文件：

```jsonc
{
  // 保留现有其他字段，仅添加这个顶层字段
  "vpc_services": [
    {
      "binding": "UPSTREAM_RELAY",
      "service_id": "<YOUR_VPC_SERVICE_ID>",
      "remote": true,
    },
  ],
}
```

Binding 名必须是 `UPSTREAM_RELAY`。单独维护生产配置时，可复制
`wrangler.production.example.jsonc` 为被 Git 忽略的 `wrangler.production.jsonc`，
填入自己的**原有** Worker/Bucket 等配置，再加上 VPC。

```bash
# 使用独立生产配置的实例
npx wrangler deploy --config wrangler.production.jsonc --dry-run --outdir=.wrangler/dist
npm run deploy:production
```

若一直使用默认 `wrangler.jsonc`，修改该文件并运行 `npm run deploy`。自动构建也必须
读取同一份配置，防止后续推送移除 Binding。不要在公共模板提交维护者的真实 Service ID。

## 4. 验收普通 VPS 中继

在后台更新原先 403 的真实订阅。必要时先去官网取得新链接，在“编辑”中替换并
“保存并更新”。预期后台显示成功、节点数正确，固定 Provider 地址能下载实际节点。
健康检查成功只说明进程正常，不能代替真实订阅验收。

本机可查看 Worker 日志，配置文件参数要与部署一致：

```bash
npx wrangler tail --config wrangler.production.jsonc
```

应用完成日志中的 `method: "relay"` 表示使用了中继。不要把完整订阅 URL、Token 或
节点凭据贴到公开日志。普通 VPS 下载成功后无需执行家庭出口章节。

## 家庭出口（可选）

只在**VPS 机房网络仍失败、家庭网络成功**时执行。需要前面的 Relay + Tunnel + VPC；
家庭设备单独在线并不能让 Cloudflare Worker 自动访问它。

### 5. 在家庭设备提供出口

在已加入同一 tailnet 的家庭设备上，按其系统文档启用 IP forwarding 和出口广告。
普通 Linux 主机可按下列方式检查并持久化转发。OpenWrt/iStoreOS 优先使用系统持久化
配置，先确认既有设置，避免覆盖防火墙或已有子网路由：

```bash
# 仅普通 Linux 家庭出口主机；不要在 VPS 上执行
sysctl net.ipv4.ip_forward net.ipv6.conf.all.forwarding
sudo sh -c 'printf "net.ipv4.ip_forward=1\nnet.ipv6.conf.all.forwarding=1\n" > /etc/sysctl.d/99-subscription-exit.conf'
sudo sysctl -p /etc/sysctl.d/99-subscription-exit.conf
sudo tailscale set --advertise-exit-node
```

随后由所有者在 Tailscale 管理后台对应设备的路由设置中批准 **Use as exit node**。
网络策略也需要允许 VPS 设备使用出口；不要直接放开整个 tailnet 的权限。
广告、批准和使用是不同步骤，见 [Tailscale 官方出口节点说明](https://tailscale.com/docs/features/exit-nodes)。

**OpenWrt/iStoreOS 持久化：** 有些插件启动时会执行 `tailscale up --reset`，单次运行
`tailscale set` 会在重启后丢失。先查看已安装插件的配置和启动脚本，在插件管理的配置
中保存出口广告，并保留原有子网。若插件只提供“发布路由”字段且支持默认路由，可保留
原 LAN 网段并加入 `0.0.0.0/0,::/0`；具体字段以该插件为准，不要猜测 UCI 键名。
没有相应 UI 时，按插件文档配置持久化启动参数。

配置前备份相关配置；完成后经所有者安排重启或服务重启，确认出口仍被广告和批准。
不要在远程连接依赖该路由器时，未经安排直接重启设备。

### 6. 在 VPS 启动专用 Tailscale 客户端

此容器使用 userspace 网络和 loopback HTTP 代理，不创建宿主机 TUN，不需要
`NET_ADMIN`，不修改宿主机默认路由。见
[Tailscale userspace 文档](https://tailscale.com/docs/concepts/userspace-networking)。

在 **VPS 私有部署目录**执行：

```bash
cd /opt/mihomo-subscription-relay
sudo install -d -m 0700 tailscale-state
sudo docker compose -f docker-compose.yml -f docker-compose.tailscale.yml config --quiet
sudo docker compose -f docker-compose.yml -f docker-compose.tailscale.yml up -d egress
sudo docker compose -f docker-compose.yml -f docker-compose.tailscale.yml exec egress tailscale up --hostname=mihomo-subscription-egress --accept-dns=false --accept-routes=false
```

最后一个命令显示设备登录 URL。由所有者在浏览器中核对名称、登录自己的账号并批准
接入，然后命令完成。URL 是临时凭据，不要提交到 Git、写入文档或发到公开聊天。
此处不创建可重用 auth key，不需要每次更新订阅都登录 Tailscale。

列出设备，找到已批准的家庭出口的 Tailscale IP，替换 `<HOME_EXIT_TAILSCALE_IP>`：

```bash
sudo docker compose -f docker-compose.yml -f docker-compose.tailscale.yml exec egress tailscale status
sudo docker compose -f docker-compose.yml -f docker-compose.tailscale.yml exec egress tailscale set --exit-node=<HOME_EXIT_TAILSCALE_IP> --exit-node-allow-lan-access=false
sudo docker compose -f docker-compose.yml -f docker-compose.tailscale.yml exec egress tailscale ping <HOME_EXIT_TAILSCALE_IP>
curl --fail --silent --show-error --max-time 30 --proxy http://127.0.0.1:1056 https://example.com/ --output /dev/null
```

出口选择由 state 持久化。参数说明见 [Tailscale CLI](https://tailscale.com/docs/reference/tailscale-cli)。
`ping` 只证明设备可达，公开网页请求只证明代理可用，最终仍需真实订阅验收。
状态应显示已选择出口；检查 VPS 原默认路由和其他容器业务仍正常。

不要删除 `tailscale-state/`，它包含设备身份。检查管理后台设备密钥的到期时间，提前
安排续期；如需关闭设备到期，由所有者按自己的安全策略决定，不默认关闭。

### 7. 让 Relay 使用代理

编辑 VPS `/opt/mihomo-subscription-relay/.env`，仅修改以下值，其余配置保留：

```dotenv
RELAY_USE_ENV_PROXY=1
RELAY_HTTP_PROXY=http://127.0.0.1:1056
RELAY_PREFER_IPV6=0
TAILSCALE_STATE_DIR=./tailscale-state
```

Compose 通过 `NODE_USE_ENV_PROXY`、`HTTP_PROXY` 和 `HTTPS_PROXY` 让 Node 24 下载走
代理，健康检查仍走本机。此设置影响这个 Relay 的所有下载，不只某一个订阅。

```bash
cd /opt/mihomo-subscription-relay
sudo chmod 0600 .env
sudo docker compose -f docker-compose.yml -f docker-compose.tailscale.yml up -d --build relay
sudo docker compose -f docker-compose.yml -f docker-compose.tailscale.yml ps
curl --fail --silent --show-error http://127.0.0.1:8788/health
```

出口离线时更新会失败，不会自动改用其他代理。家庭方案后续维护也使用两个 `-f` 文件，
避免遗漏 egress 服务。

### 8. 验收完整流程

1. 在机场官网登录、完成验证码并获取链接，或按其规则启用下载窗口。
2. 后台编辑订阅，保存新链接并更新，检查成功提示、节点数、更新时间。
3. 重新打开编辑框，确认保存了新地址；固定 Provider 下载地址保持不变。
4. 客户端下载固定 Provider，确认真实节点并完成一次正常连接验证。
5. 关闭个人电脑后，用另一设备在后台更新有效链接，确认流程不依赖电脑转发。
6. 在维护窗口重启 egress 容器后再更新，确认 state、出口选择和路由器持久化设置有效。

第 5 项若已错过机场下载窗口，先手动获取链接再验收；不能以过期链接的 403 判断家庭
出口无效。失败时应继续提供旧快照，不把错误页面发布为新版本。

## 日常使用与自动化边界

- **链接未变且有效**：只点后台“更新”。
- **Token 废弃或链接更换**：官网取得新链接 → 后台“编辑”替换 → “保存并更新”。
- **短时下载窗口**：在机场规定时间内完成更新；不同机场的窗口长度不同。
- **官网登录过期/随机验证码**：由用户在官网处理，项目与 Relay 不会代替登录。
- **电脑关闭**：VPS + 家庭出口在线即可；如需官网操作，可以用手机。
- **客户端定时更新**：读取已发布快照，不会自动触发机场更新或续期。

不在 `.env` 保存机场 Token、授权页面或 Cookie。旧版本如有 `RELAY_PREFLIGHTS`，
升级时删除并重建 Relay；当前代码不会读取它。Tunnel Token 和 Tailscale 身份是必要
的基础设施凭据，仍需保留并单独保护。

## 可选 IPv6 出口

仅在 VPS 已有可用 IPv6 默认路由、上游有 AAAA 且真实下载成功时，考虑将 `.env` 中
`RELAY_PREFER_IPV6=1` 并重建 Relay。它只改变 Node DNS 结果优先级，不负责开通
Oracle/其他云平台 IPv6、修改安全组或系统网络，也不保证 IPv6 不被上游拦截。

```bash
ip -6 route show default
getent ahosts <UPSTREAM_HOSTNAME>
```

只有 IPv4 记录时此开关无助于解决 403。家庭代理启用时，需在家庭出口验证实际出网
路径，不能用 VPS 的 IPv6 检查结果推断家庭网络。

## 故障排查顺序

### 本机也无法下载

先在官网重新取得链接，确认不是订阅到期、Token 失效、窗口过期或不支持的 UA。
HTTP 200 也可能是登录 HTML 或错误文字，必须确认实际节点内容。

### Relay 健康，但 Worker 仍失败

确认实际配置有 `UPSTREAM_RELAY`，Service ID 对应正确 Tunnel，目标为
`127.0.0.1:8788`，Tunnel 在线。不要另建公开 URL，VPC Binding 就是私有入口。
区分“VPC/Tunnel 不通”与“Relay 已到达上游但上游返回 403”。

### 家庭出口失败

检查 egress、`tailscale status`、设备密钥到期、出口批准和网络策略，再检查家庭设备的
转发、防火墙和启动持久化。路由器的其他代理插件可能让请求再次走机房 IP，需根据实际
出口验证，不能只看 Tailscale 在线图标。

```bash
cd /opt/mihomo-subscription-relay
sudo docker compose -f docker-compose.yml -f docker-compose.tailscale.yml ps
sudo docker compose -f docker-compose.yml -f docker-compose.tailscale.yml exec egress tailscale status
sudo docker compose -f docker-compose.yml -f docker-compose.tailscale.yml logs --tail 30 egress
sudo ss -lntp
```

分享诊断信息前隐藏设备登录 URL、Token 和节点数据。不要输出 `.env`、`tunnel-token`
或 `tailscaled.state` 来诊断网络。Cloudflare 错误可对照
[官方 VPC 故障排查](https://developers.cloudflare.com/workers-vpc/reference/troubleshooting/)。

### URL_PRIVATE / 请求安全限制

Relay 只接受公网 HTTPS 443，逐次检查重定向，并限制大小、超时和 UA。私有地址、
loopback、保留网段和 Fake-IP DNS 结果会被拒绝。检查 VPS 实际 DNS，不关闭 SSRF
保护。localhost 只用于 VPC 的 Relay 服务目标，不可作为传入的上游订阅地址。

## 升级、备份与撤回

### 升级前

后台导出 ZIP，另存 `INSTANCE_SECRET`。VPS 备份原代码、Dockerfile、Compose、`.env`、
`tunnel-token` 和 Tailscale state，保持管理员专用权限。state 的一致性备份应在维护
窗口短暂停止 egress 后进行。应用备份不会自动包含 VPS 凭据。

替换代码前给当前镜像加回滚标签：

```bash
cd /opt/mihomo-subscription-relay
# 家庭方案先暂停 egress，保证设备状态备份一致；普通 VPS 方案跳过这一行
sudo docker compose -f docker-compose.yml -f docker-compose.tailscale.yml stop egress
relay_backup_dir=$(mktemp -d /root/mihomo-relay-backup.XXXXXX)
sudo cp -a /opt/mihomo-subscription-relay "$relay_backup_dir/"
printf 'Backup directory: %s\n' "$relay_backup_dir"
sudo docker image tag mihomo-subscription-relay:local mihomo-subscription-relay:rollback
# 家庭方案完成备份后恢复 egress，普通 VPS 方案跳过这一行
sudo docker compose -f docker-compose.yml -f docker-compose.tailscale.yml start egress
```

复制新代码、Dockerfile、`.dockerignore` 和 Compose，**不要覆盖原有 `.env` 和 Token**。
执行 `config --quiet` 后重建 relay，验证健康和实际更新；只有 Worker 或 Binding 变化
时才需重部署 Worker。新部署示例不能覆盖已有实例的账号和资源名。

回滚时恢复备份文件并重建。若只需恢复旧 Relay 镜像，在私有目录新建
`docker-compose.rollback.yml`：

```yaml
services:
  relay:
    image: mihomo-subscription-relay:rollback
    pull_policy: never
```

```bash
# 家庭方案；普通 VPS 方案删掉 -f docker-compose.tailscale.yml
sudo docker compose -f docker-compose.yml -f docker-compose.tailscale.yml -f docker-compose.rollback.yml up -d --no-build --pull never relay
curl --fail --silent --show-error http://127.0.0.1:8788/health
```

此时继续使用回滚 override，直到修复并验证新版本；不要立刻运行普通的 build 命令覆盖
回滚实例。镜像回滚不恢复配置文件，配置也改动时需同时恢复对应备份。

### 撤回家庭出口

将 `.env` 的 `RELAY_USE_ENV_PROXY=0`，重建 relay 并测试 VPS 直连，然后停止 egress。
原本受限的订阅可能再次失败，已有快照仍保留。不要删除 state 或撤销路由器出口批准，
除非所有者确认其他设备不再使用。

```bash
cd /opt/mihomo-subscription-relay
# 先编辑 .env 将 RELAY_USE_ENV_PROXY 改为 0
sudo docker compose -f docker-compose.yml -f docker-compose.tailscale.yml up -d --build relay
# 验证直连行为后再停止专用出口客户端
sudo docker compose -f docker-compose.yml -f docker-compose.tailscale.yml stop egress
```

### 撤回整个 Relay

从实际 Worker 配置移除 `UPSTREAM_RELAY` 并重新部署，验证默认下载与旧快照正常，
再停止专用容器。确认无其他使用者后，所有者可清理 Cloudflare 专用资源；先保留备份，
不要直接删除 Bucket、密钥或 Tailscale 身份。

## 部署交付清单

- 记录自有 Worker、Bucket、配置文件、VPC/Tunnel 名称及私有 VPS 目录。
- 记录是否启用家庭出口、所有者、设备身份续期方式、路由器持久化位置。
- 交付真实订阅验收结果，分别说明进程健康与下载成功的证据。
- 告知需要常开的组件，如何在官网获取新链接、如何只在后台替换地址。
- 交付备份和撤回方法；公开材料使用占位值，私密凭据另行保存。

云平台界面和 CLI 可能变化；本文在 2026-12-14 对照仓库工具及官方文档核对。
如参数不一致，先运行本地 `--help` 并核对官方说明，不凭猜测更改网络权限。
