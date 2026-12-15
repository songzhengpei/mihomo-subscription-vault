# 私有上游 Relay 与家庭出口部署手册

订阅下载与机场更新相互独立。仅手动上传或云端能成功抓取时，无需部署中继。对已确认需要家庭出口的来源，在管理页选「仅私有中继」可跳过前两次请求。自动模式仍先直连，遇到 403 再按绑定尝试浏览器和中继。

## 家庭直连

```text
管理员更新 → Worker → VPC Service → 家中 cloudflared → 127.0.0.1:8788 Relay → 机场
客户端刷新 → Worker → 已发布的 R2 快照
```

一台常开的 iStoreOS、Linux NAS 或小主机可以同时运行两个容器。Tailscale 可用于远程管理，不参与此路径。家里停机时，云端仍可分发 R2 中的版本。也可以直接[手动上传](../README.md#手动上传与后续更新)。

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
5. 有效授权窗口内用真实来源验收。中继能下载测试文件不代表机场会接受过期链接。旧方案的完整操作另见 [VPS 兼容手册](vps-relay-legacy.md)。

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

升级前在私有位置备份当前脚本、Compose、环境文件、镜像版本与 Tunnel Token。仅替换需要更新的受控文件，再执行 `docker compose up -d --build` 和第 4 节验证。不要把含 Token 的整个目录发给构建器。回切时还原上一组配置和镜像。若彻底撤回中继，先把相关来源改为可用的直连、浏览器或文件更新，再移除 Worker 绑定和专用容器。
