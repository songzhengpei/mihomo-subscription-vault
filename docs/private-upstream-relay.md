# 私有上游 Relay 与家庭出口部署手册

订阅下载与机场更新相互独立。仅手动上传或云端能成功抓取时，无需部署中继。对已确认需要家庭出口的来源，在管理页选「仅私有中继」可跳过前两次请求。自动模式仍先直连，遇到 403 再按绑定尝试浏览器和中继。

## 家庭直连

```text
管理员更新 → Worker → VPC Service → 家中 cloudflared → 127.0.0.1:8788 Relay → 机场
客户端刷新 → Worker → 已发布的 R2 快照
```

一台常开的 iStoreOS、Linux NAS 或小主机可以同时运行两个容器。Tailscale 可用于远程管理，不参与此路径。家里停机时，云端仍可分发 R2 中的版本。也可以直接[手动上传](usage.md#手动上传与后续更新)。

## 1. 准备家庭设备

- 在家中验证实际来源可以下载，确认设备可信、已隔离，Docker Engine、Compose v2、Bash 可用，Docker 自启动，持久化磁盘挂载正常。Relay 会接触完整订阅 URL，应限制它访问家庭内部服务。
- [Workers VPC 要求](https://developers.cloudflare.com/workers-vpc/configuration/tunnel/)使用 QUIC。允许 UDP 7844 出站，无需公网入站端口或公开域名。不要改成 HTTP/2。保持 Relay 只监听 IPv4 回环地址。不要给 8788 开端口转发。
- 以下命令在家庭设备的 root Bash 中执行。使用普通用户时先进入管理员环境。以 iStoreOS 的持久化目录为例，按实际挂载点调整。仓库名中的 `vps-relay` 是共享基础模板的历史路径。

```bash
# 在仓库根目录
docker compose version
docker info --format '{{.DockerRootDir}}'
df -h /mnt/mydisk
netstat -lnt | grep ':8788 ' || true
# 确认端口空闲后执行
bash deploy/prepare-home-relay.sh /mnt/mydisk/mihomo-subscription-relay
cd /mnt/mydisk/mihomo-subscription-relay
```

脚本拒绝覆盖已有路径。若设备没有 Git，只传输 `deploy/prepare-home-relay.sh`、`deploy/vps-relay/` 中受版本控制的 Dockerfile、.dockerignore、docker-compose.yml 及 `scripts/upstream-relay.mjs`，保留相对目录。不要上传开发机的私密配置。

## 2. 启动 Relay 与 Tunnel

在 Cloudflare 创建专用的[远程管理 Tunnel](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/get-started/create-remote-tunnel/)。已有专用隧道时先看下方迁移步骤。按模板使用的 cloudflared 运行组设置 Token 文件权限，镜像更换时用 `docker image inspect` 核对 GID。

```bash
cd /mnt/mydisk/mihomo-subscription-relay
docker pull cloudflare/cloudflared:latest
docker image inspect cloudflare/cloudflared:latest --format '{{.Config.User}}'
umask 077
read -rsp 'Tunnel token: ' token
printf '\n'
printf '%s' "$token" > tunnel-token
unset token
chown 0:65532 tunnel-token
chmod 0640 tunnel-token
docker compose config --quiet
docker compose up -d --build
docker compose ps
curl -fsS http://127.0.0.1:8788/health
docker compose logs --tail 30 tunnel
```

预期返回 `{"ok":true}`，Relay 为 healthy，Tunnel 注册 QUIC 连接。基础模板使用 `unless-stopped`。保持 `RELAY_USE_ENV_PROXY=0`、`RELAY_HTTP_PROXY=`，不要添加 Tailscale Compose 文件或在壳层覆盖这些变量。仅提供 VPC HTTP 服务时无需 ICMP 代理。确认真实 HTTP 请求通过，避免单凭 Tunnel 在线或 ICMP 告警判断结果。

### iStoreOS 与 OpenClash 共用路由器

如果容器正在运行，Cloudflare 却显示离线，先看 cloudflared 的 QUIC 超时日志。若目标落在 `198.18.0.0/15`，检查路由器是否返回了 Fake-IP。即使容器没有配置 HTTP 代理，OpenClash 仍可能接管 host 网络的 TCP 和 UDP。重启容器会沿用已有的 DNS 和用户组。

#### 首次启用直连

适用于按上文部署的两个容器。先确认路由器已为 GID 65534 放行本机 TCP 和 UDP，且两条规则排在重定向和标记规则之前。确认 WAN 解析文件里的 IPv4 DNS 可从宽带直接访问。以下结果仅供本机查看。

```sh
nft list chain inet fw4 openclash_output
nft list chain inet fw4 openclash_mangle_output
grep '^nameserver' /tmp/resolv.conf.d/resolv.conf.auto
```

在 Windows 仓库根目录运行下列命令。将 `home-router` 换成已核对 SSH 主机指纹的地址或别名。部署目录与上文不同时传入 `-Directory`。两项服务会短暂中断，现有 R2 快照仍可下载。

```powershell
./deploy/update-istoreos-relay.ps1 -Router home-router -CheckEgress
```

- [生成配置](../deploy/render-istoreos-direct.sh)会检查两条放行规则，从 WAN 读取最多三个 IPv4 DNS，排除回环地址和 Fake-IP。两个容器保持非 root 身份，主组改为 65534。Tunnel 保留附加组 65532 以读取原 Token。主机防火墙与其他容器不变。
- [应用配置](../deploy/activate-istoreos-direct.sh)会检查部署路径及本地镜像，遇到已有覆盖文件或多文件部署会停止。它在部署目录下备份基础配置，使用现有镜像重建这两个服务。Relay 健康且 Tunnel 注册后才保存 `docker-compose.override.yml`。启动或注册失败时尝试恢复原服务。后续公网检查失败不会触发回滚。
- 日常在部署目录运行 `docker compose up -d`，让 Compose 自动加载覆盖文件。只指定 `-f docker-compose.yml` 会漏载它。WAN DNS 是生成时的快照。更换宽带或升级 OpenClash 后重新核对 DNS 和放行规则。需要调整时，在私有部署目录更新两个服务的 `dns` 并重建。

#### 验证与排障

已有覆盖文件时可以单独运行[只读检查](../deploy/check-istoreos-relay.sh)。它通过本机 Relay 访问四个公开 IP 查询服务，这些站点会看到请求的来源 IP。检查不使用订阅地址，默认只报告对比结果和计数。

```powershell
./deploy/update-istoreos-relay.ps1 -Router home-router -CheckOnly
```

| 检查项 | 如何判断 |
|---|---|
| 本地状态 | 两个有效 GID 都是 65534，Relay 健康，隧道域名解析在 Fake-IP 范围外 |
| 实际出口 | 至少两个站点成功且出口一致。若能取得 Tailscale STUN 参考值，再核对是否一致。共享地址或多 WAN 可能造成差异，需要结合实际线路判断 |
| 分流记录 | 直连计数应增长。日志匹配数只作辅助，其他同时访问同一站点的进程也可能计入 |
| 端到端 | Cloudflare 隧道为 healthy。配置了[自动恢复](#隧道自动恢复)时，按下文验证 `relay:ok 200`。日志中的历史注册次数不能代表当前连接数 |

个别查询站拒绝连接不代表整个隧道故障。没有独立出口参考时，即使多个站点返回相同地址，也要单独核对家庭出口。出口检查不足两次成功、结果不一致或与参考值不符时，脚本会返回非零状态。

要排查重启后离线，可以在路由器部署目录对比以下结果。若路由器返回 Fake-IP 而容器返回真实地址，说明两条 DNS 路径已分开。Docker 随系统启动会沿用已有容器的设置，手动修改 Compose 文件后应先重建服务。

```sh
docker compose config --quiet
docker inspect -f '{{.Name}} {{.HostConfig.RestartPolicy.Name}} {{.Config.User}}' mihomo-subscription-relay mihomo-subscription-relay-tunnel
nslookup region1.v2.argotunnel.com 127.0.0.1
docker exec mihomo-subscription-relay node -e 'require("node:dns").resolve4("region1.v2.argotunnel.com", console.log)'
```

#### 回滚

仅在确认覆盖文件由本脚本生成后执行。保留原 Token、基础 Compose 和备份文件。回滚后复查隧道及健康探测。

```sh
test ! -e docker-compose.override.yml.disabled &&
  mv docker-compose.override.yml docker-compose.override.yml.disabled &&
  docker compose up -d --no-build --pull never relay tunnel
```

## 3. 绑定 Worker

回到开发机仓库。新环境创建指向本机回环的 [VPC Service](https://developers.cloudflare.com/workers-vpc/configuration/vpc-services/)。在下面和后续命令中替换占位符。已有绑定无需重复创建。

```powershell
npx wrangler whoami
npx wrangler vpc service create subscription-relay-home --type http --tunnel-id <TUNNEL_ID> --ipv4 127.0.0.1 --http-port 8788
```

合并以下字段到部署使用的私有配置，保留原有 Worker、域名、R2、限流、密钥和 Browser 绑定。不要将真实资源标识提交到公共仓库。

```json
{
  "vpc_services": [
    { "binding": "UPSTREAM_RELAY", "service_id": "<SERVICE_ID>", "remote": true }
  ]
}
```

```powershell
npx wrangler vpc service get <SERVICE_ID> --config wrangler.production.jsonc
npx wrangler deploy --config wrangler.production.jsonc --dry-run
npm run deploy:production
```

- 若报 10196，检查账号和 VPC 资源权限。Wrangler 登录需要对该服务的授权，本次使用 `connectivity:admin`。保留原有的 Worker、路由和账户权限。
- 目标用 `127.0.0.1`。若既有服务配置为 `localhost`，Tunnel 日志可能出现 `[::1]:8788 connection refused`。核对服务的专用用途、名称、端口和隧道后，可更新为固定 IPv4。共用服务不要直接改动。

```powershell
npx wrangler vpc service update <SERVICE_ID> --name <CURRENT_NAME> --type http --tunnel-id <TUNNEL_ID> --http-port 8788 --ipv4 127.0.0.1 --config wrangler.production.jsonc
```

## 4. 从 VPS 迁移与回切

1. 核对生产配置与实际 VPC Service、Tunnel ID 和容器归属。记录旧 Worker 版本和 Service ID，保留私有配置备份。新建独立 Tunnel 和服务可在隔离环境中先测。若原隧道只服务本项目，也可[为同一隧道增加连接器](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/configure-tunnels/tunnel-availability/)，保持原绑定。仅通过受保护的通道交付 Token，不输出到日志。
2. 两台设备同时在线时无法指定命中哪台。家庭设备健康后，先停旧 Tunnel，再停项目专用的旧 Relay 和出口容器。此时从 Worker 的私有绑定测试 `GET /health` 和 `POST /fetch`，用无凭据测试订阅验证节点解析、手动上传、ZIP 回导和再次在线更新。测试用独立桶。重启家庭容器后复测。
3. 若失败，重新启动旧设备的专用容器，停掉异常连接器。若更换过 Service ID，恢复原绑定并重新部署。保留原桶、下载 Token 和域名。连通性恢复前还可以手动上传。
4. 家庭路径独立通过后再移除旧容器、专用镜像和旧主机的 Tunnel Token。不要清空 Docker，不要移除仍在使用的 Tunnel 或 VPC Service。Tailscale 设备状态和历史配置按私密回退资料单独保护。若要轮换共享 Tunnel Token，先准备好新连接器的切换窗口。
5. 有效授权窗口内用真实来源验收。中继能下载测试文件不代表机场会接受过期链接。旧方案的完整操作另见 [VPS 兼容手册](archive/vps-relay-legacy.md)。

## 隧道自动恢复

只在运行专用家庭隧道的主机上启用。路由器每两分钟向 Worker 发送一次带独立凭据的 POST。Worker 通过生产 VPC 绑定访问固定的 `GET /health`。整个过程不读取订阅、不调用机场、不开放公网代理。Docker 的重启策略只处理进程退出，这个检查另行覆盖容器仍在运行但隧道无法转发的情况。

1. 准备 curl、flock、logger、Docker CLI 和 cron。使用密码管理器生成独立的 32 字节随机值，编码为 64 个十六进制字符。运行 `npx wrangler secret put RELAY_HEALTH_TOKEN --config wrangler.production.jsonc` 并在提示中填入。至少 32 个字符，不得复用管理员、下载或隧道凭据。
2. 在家庭设备上建立仅 root 可访问的持久目录，例如 `/mnt/mydisk/docker-maintenance/vault-watch`，权限 0700。放入 [relay-watch.sh](../deploy/relay-watch.sh)，权限 0700。在同目录用本机编辑器建立权限 0600 的 `probe.curl`，将下列两处占位符换成实际值。不要把密钥放在命令行、Git、请求 URL 或日志里。

   ```text
   url = "https://<Worker 域名>/internal/relay-health"
   header = "Authorization: Bearer <独立探测密钥>"
   ```

3. 进入该目录，执行 `curl -q -sS --max-time 18 --proto '=https' -X POST -K probe.curl -w ' %{http_code}'`，应得到 `relay:ok 200`。未认证、未配置密钥或误用 GET 返回 404，缺少中继绑定返回 503。再手动执行一次 `sh relay-watch.sh`。
4. 保留其他任务，在 root 的 crontab 增加以下一行。目录可调整。脚本默认使用本项目 Compose 的隧道容器名及回环端口 8788。

   ```cron
   */2 * * * * /bin/sh /mnt/mydisk/docker-maintenance/vault-watch/relay-watch.sh
   ```

只有连续三次收到 `relay:failed 502`、本机 Relay 正常且指定隧道容器正在运行，才重启该隧道。超过 5 分钟的探测间隔会重置连续计数。认证失败、普通网络超时、其他 5xx 等不确定响应打断计数。冷却 30 分钟，每次持续故障最多重启两次，成功后恢复额度。脚本使用文件锁防止重入。异常时查看 `logread -e vault-relay`、`watch.state` 及隧道日志。不要手工删除状态来连续重启。

验证恢复逻辑可在仓库根目录运行 `sh test/relay-watch.sh deploy/relay-watch.sh`，使用模拟时钟、网络和 Docker。停用时先移除这一条 cron，确认无运行任务，再撤销专用密钥和本机凭据。回滚到不提供探测接口的 Worker 前也应暂停该任务。

## 日常维护

点击「更新」沿用已保存的地址和方式。「仅私有中继」跳过直连和浏览器。中继不会代登录、生成 Token 或打开机场的下载窗口。家庭路由器其他代理插件也可能改变出口，遇到 403 要分别检查官网授权、UA 和网络。

## 升级至 Relay v2

**先升级家庭中继，确认私有绑定能访问 v2，再部署 Worker。** 旧中继的健康检查也会成功，但它没有 `/doh`。首次配置 GID 的 `update-istoreos-relay.ps1` 会复用现有镜像，不能用来升级代码。`prepare-home-relay.sh` 仅用于全新目录。

升级前，在私有位置备份脚本、Compose、环境文件、镜像和 Tunnel Token。检查当前部署使用仓库中的 `docker-compose.yml` 和可选的 `docker-compose.override.yml`、镜像名 `mihomo-subscription-relay:local`，并确认 Docker 可以构建 Node 24 镜像。仅在家庭直连部署使用本流程。v2 使用已校验的 IP 建立 HTTPS 连接并保留域名证书验证，不能使用旧版依赖环境代理的 VPS 配置。保持 `NODE_USE_ENV_PROXY=0`。

在 Windows 仓库根目录使用已验证主机密钥的 SSH 别名运行以下命令。入口通过标准输入传送新版 JS 与升级脚本。默认部署目录为 `/mnt/mydisk/mihomo-subscription-relay`，可用 `-Directory` 指定。

```powershell
.\deploy\upgrade-istoreos-relay.ps1 -Router my-router
```

也可以将两个新版文件单独传到路由器私有暂存目录，在原部署目录执行以下命令。不要提前覆盖正在使用的脚本。

```sh
cd /mnt/mydisk/mihomo-subscription-relay
sh /root/stage/upgrade-istoreos-relay.sh /root/stage/upstream-relay.mjs
curl -q -fsS --noproxy '*' http://127.0.0.1:8788/health
curl -q -fsS --noproxy '*' http://127.0.0.1:8788/capabilities
```

脚本给当前运行的镜像打上 `rollback-<时间>-<进程号>` 标签，只将 Dockerfile 与新版 JS 放入构建目录。仅重建 relay，保留 tunnel、token 和覆盖文件。验收会核对镜像 ID、有覆盖文件时的有效 GID 65534、健康响应 `{"ok":true}` 和能力响应 `{"version":2,"fetch":true,"doh":true}`。切换后任一检查失败会自动恢复旧脚本、旧镜像标签和 relay 容器。若 Docker 自身故障导致回滚失败，保留终端输出中的回滚标签及 `.relay-upgrade-lock/previous`，先恢复 Docker，再核对脚本、镜像和容器。确认没有升级进程后再处理残留的锁目录。

在 Worker 侧通过私有绑定检查 `GET /capabilities`，确认所有在线连接器都指向已升级的中继。用独立测试桶和模拟数据检查更新与刷新。**不要直接回滚至旧 Worker**，旧逻辑会从 Worker 直连专属 DoH。发生故障时暂停更新和 DNS 刷新，保留已发布的可用快照及仅中继策略。需要回切中继时可恢复备份脚本，将记录的回滚镜像重新打上 `mihomo-subscription-relay:local` 标签，使用 `docker compose up -d --no-deps --force-recreate --no-build --pull never relay` 恢复服务。

### 出口与失败处理

- `relay` 同时约束订阅获取和专属 DoH。未绑定、离线、超时、协议不匹配都会停止相应请求。文件上传与 ZIP 导入保留已有出口。绑定中继后，未保存出口的 `imm` 默认走中继。未绑定时，未指定出口仍沿用原有自动模式。需要强制仅家庭出口时应显式保存 `relay`，保留该绑定。
- `auto` 会先发起直连，专属 DoH 仅在 403 时尝试中继。`direct` 和 `browser` 的 DoH 都走 Worker 直连。`main` 内联解析在依赖仅中继订阅或共用其端点时提升到中继，显式指定直连或浏览器除外。订阅链接、DoH 路径和 DNS 报文不要写入日志。
- 一次级联共享 15 秒、24 次 HTTP 请求和最多 2 个并发查询。每个订阅分别缓存结果，托管配置与同一 `imm` 的小火箭同步复用查询。失败时请查看管理页诊断，避免重复刷新。
- 出口切换期间，R2 的 `vault/routes/<slug>.state` 阻止并发联网。保存失败后显示部分成功，状态为 `blocked` 时可明确选择仅私有中继重新在线更新。若设置损坏或中断留下 `pending:` 状态，先停写，核对已发布版本和操作记录，从可信备份恢复匹配的来源设置及出口状态，避免直接删除保护记录。
- 私有 `POST /doh` 接收 JSON 字段 `url`、`query`（标准 Base64）和 `timeoutMs`。请求最多 8192 字节，URL 最长 2048 字符，DNS 查询 12 至 4096 字节，响应最多 65535 字节。只用 HTTPS，不跟随跳转。默认允许 443、44443。确有需要时通过 relay 容器的 `RELAY_DOH_PORTS` 增加逗号分隔的端口（443 或 1024 至 65535）。旧 Compose 需在 relay 的 environment 中显式传入该变量。`/fetch` 始终只允许 443。

### 更新与流量核对

- 快速更新和批量更新会核对页面中的获取方式、地址和 User-Agent。若其他会话修改了这些设置，请刷新列表后再更新。自动模式下，浏览器或中继收到 401、429 后停止，显示该状态码。
- 家庭中继的订阅请求从解析域名到读完响应共用一次超时预算。重定向不重置计时。Worker 断开连接后，中继取消尚未完成的请求。专属 DoH 响应中的 Age 如存在，必须是十进制非负整数。
- 用模拟来源验证流量时，保持节点内容不变，只修改 Subscription-Userinfo。普通 Provider 和托管 imm 的条件请求即使返回 304 也应携带最新流量。统一导出同时识别 upload/download 和 up/down，完整字段优先。
- Worker 与家庭中继分别发布。更新 Worker 不会替换路由器上的脚本。按上面的升级步骤更新家庭中继后，可用本机 /health 和 /capabilities 核对服务状态与 v2 支持。两项检查都不请求机场或专属 DoH。
