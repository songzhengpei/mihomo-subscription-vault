# 部署和升级统一订阅中心

[返回首页](../README.md) · [首次添加订阅](usage.md#添加第一条订阅) · [开发与验收](maintenance.md)

| 当前情况 | 从哪里开始 |
| --- | --- |
| 第一次使用，有 Cloudflare 和 GitHub 或 GitLab 账号 | [准备主密钥](#准备主密钥)，然后使用[一键部署](#一键部署) |
| 希望自己控制 Worker 和存储桶 | [命令行部署](#命令行部署) |
| 已经有运行中的实例 | [升级已有实例](#升级已有实例)，保留原来的资源和密钥 |
| 本地能下载，云端无法更新 | [排查访问限制](#订阅访问被拒绝)，也可直接[上传原始文件](usage.md#手动上传与后续更新) |

默认配置声明了 Cloudflare Worker、私有 R2 存储桶和浏览器绑定。R2 保存数据，Worker 负责管理界面、更新和固定链接下载。仅在选择浏览器或触发自动回退时才会启动浏览器。首次部署无需购买域名或搭建家庭中继。

## 准备主密钥

新实例只需设置一个 Worker Secret，名称为 `INSTANCE_SECRET`。程序要求至少 32 字节。可以直接用密码管理器生成 64 位随机十六进制字符串，或在自己的终端运行以下命令。

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

保存好输出，部署和初始化需要输入同一个值。服务使用它加密 R2 中的实例配置，包括管理员 Token、下载 Token、密码派生值和会话密钥。大模型 API 密钥也依赖它。请勿把它放进仓库、日志或聊天记录。随意替换会导致旧数据无法解密。

## 一键部署

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/songzhengpei/mihomo-subscription-vault)

1. 授权自己的代码托管账号，选择目标 Cloudflare 账号。按部署页的提示开通 R2 和浏览器服务，保留默认绑定名称。
2. 填入刚才生成的 `INSTANCE_SECRET`，等待构建完成。记下部署得到的 Worker 地址和创建的仓库副本。
3. 前往[初始化与验收](#初始化与验收)。如果卡在代码仓库授权、资源创建或构建，请检查对应任务的错误信息。

平台流程可查阅 [Cloudflare 部署按钮说明](https://developers.cloudflare.com/workers/platform/deploy-buttons/)。资源用量和额度以账号页面为准，浏览器相关费用见 [Browser Run 定价](https://developers.cloudflare.com/browser-run/pricing/)。

## 命令行部署

准备 Git、Node.js 22.12+ 或 24 和 npm。下面的命令针对新实例，使用仓库默认的 [wrangler.jsonc](../wrangler.jsonc)。

```bash
git clone https://github.com/songzhengpei/mihomo-subscription-vault.git
cd mihomo-subscription-vault
npm ci
npx wrangler login
npx wrangler whoami
```

核对账号和资源名。默认 Worker 和桶名都为 `mihomo-subscription-vault`。要改名，请同时修改配置中的 `name`、`r2_buckets[0].bucket_name` 和下面创建桶的命令。保留应用使用的绑定名 `SUBSCRIPTION_BUCKET` 和 `BROWSER`。每个实例使用独立的私有桶，已创建本实例专用桶时跳过创建步骤。

```bash
npx wrangler r2 bucket create mihomo-subscription-vault
npm run typecheck
npm run format:check
npm test
npx wrangler deploy --dry-run --outdir=.wrangler/dist
npm run deploy
npx wrangler secret put INSTANCE_SECRET
```

最后一步在交互提示中粘贴主密钥。也可以在 Worker 的 Settings → Variables and Secrets 中添加同名 Secret 并部署。开发用的 `.dev.vars` 不会自动上传。

## 初始化与验收

1. 打开部署得到的地址，首次访问会进入 `/setup`。输入同一个主密钥，设置管理员用户名和密码。妥善保存一次性显示的两个 Token。
2. 在 `/admin` 用用户名和密码登录。按[使用手册](usage.md)添加一条有权使用的订阅，检查节点数与更新时间。
3. 复制 Provider 节点链接，在自己的客户端验证能读到实际节点。关闭后台页面后，固定地址仍应可用。
4. 退出登录，确认管理界面重新要求登录。不要把带凭据的完整下载链接放进验收记录。

| 现象 | 检查项 |
| --- | --- |
| `/setup` 提示缺少密钥 | 确认生产 Worker 的 Secret 名称、长度和所选账号 |
| 初始化后又要求初始化 | 检查当前 Worker、R2 绑定、桶和主密钥，避免误写新实例 |
| 无法读取 R2 | 核对 `SUBSCRIPTION_BUCKET` 和账号权限，保持桶私有 |
| 后台会话失效 | 返回 `/admin` 重新登录 |
| 客户端收到登录页或空配置 | 确认复制的是「复制链接」中的客户端地址，并检查上游返回内容 |

## 自定义域名

`workers.dev` 地址可以直接使用。若域名已托管在同一个 Cloudflare 账号，可在 Workers & Pages → 目标 Worker → Settings → Domains & Routes → Add 绑定域名。

添加域名无需重新初始化。配置了 `PUBLIC_BASE_URL` 时，应用优先使用它生成链接。否则链接使用访问时的来源地址。迁移前核对已发给客户端的域名、受信来源和下载 Token，旧链接仍需要旧域名指向同一实例。

## 升级已有实例

产品改名为「统一订阅中心」后，代码仓库、npm 包和默认资源仍使用 `mihomo-subscription-vault`。更新现有实例时保留 Worker 名称、域名、私有桶、绑定、下载 Token 和所有原有密钥。已有实例无需再次初始化。

1. 记下当前版本和配置。先保存 SlClash 交换 ZIP 和[加密整桶快照](vault-recovery.md)，单独保存密钥与绑定。
2. 确认生产实际使用的 Wrangler 文件。如果使用独立配置，可参考 [wrangler.production.example.jsonc](../wrangler.production.example.jsonc) 核对本地 `wrangler.production.jsonc`。该文件受 Git 忽略，不要覆盖已有的生产配置。核对 `LOGIN_RATE_LIMITER` 绑定，设置 `observability.logs.invocation_logs` 为 `false`，避免记录含下载令牌的请求路径。生产示例关闭了 `workers_dev`，切换前请确认自定义域名可用，且客户端不再依赖旧地址。
3. 更新代码和依赖，执行[提交前检查](maintenance.md#提交前检查)。独立生产配置的构建预检、部署和版本核对命令如下。

```bash
npx wrangler deploy --config wrangler.production.jsonc --dry-run
npm run deploy:production
npx wrangler deployments status --config wrangler.production.jsonc
```

4. 验证原账号仍能登录、原订阅列表和历史版本可用、原固定链接仍能下载。若有异常，先核对绑定和密钥，再决定是否回到之前的 Worker 版本。回退代码不会自动回退桶内数据。

独立配置下的 Secret、日志等命令也要带上同一份 `--config`。使用仓库自动构建时，需要同步构建环境使用的配置。只在本机配置 VPC 绑定，下一次自动部署可能丢失该绑定。

### 旧版 Secret 兼容

当 `ADMIN_TOKEN` 和 `DOWNLOAD_TOKEN` 均非空时，程序优先使用旧版配置。要继续登录后台，还需保留有效的 `ADMIN_USERNAME`、`ADMIN_PASSWORD_HASH` 和 `SESSION_SECRET`。管理大模型 API 密钥、保存 WebDAV 配置或读取已加密配置都需要有效的 `INSTANCE_SECRET`。旧 WebDAV 明文配置仍可读取，升级后请在后台重新保存一次以完成加密。请保留原主密钥，否则已加密的配置无法解密。

## 订阅访问被拒绝

默认自动模式先直连。上游返回 HTTP 403 时，尝试使用 Browser Rendering
重试。一键部署已经包含 `BROWSER` Binding，不需要额外配置。Browser Rendering
在自动回退或显式选择浏览器时启动。当前额度请查看
[Cloudflare Browser Run 定价](https://developers.cloudflare.com/browser-run/pricing/)。

如果获取失败，先在自己的普通网络确认链接能下载真实节点。
HTTP 200 的登录页、错误文字或 Cloudflare 验证页都不算。建议依次检查以下几项。

1. 官网是否要求重新获取链接、登录或完成验证码，旧 Token 是否失效。
2. 是否错过了机场规定的下载窗口。
3. 后台「客户端标识」（User-Agent）是否与服务商支持的客户端一致。
4. 临时授权可直接上传原始文件。家庭网络长期有效时，可让家中一台常开的 Linux 设备运行现有 Relay 与 Tunnel，选择「仅私有中继」。这条路径无需 VPS 或 Tailscale。

[私有中继手册](private-upstream-relay.md)介绍家庭直连和原 VPS 方案的部署、验证及回切。

选择「仅直连」「仅浏览器」或「仅私有中继」时，只使用指定路径。自动模式下，若浏览器重试仍受限且已绑定私有中继，可继续尝试中继。不同订阅可以使用不同路径。

家庭出口可使用常开的 iStoreOS 路由器或 Linux NAS，运行 Relay 与 cloudflared。需要 Docker Engine、Compose v2、Bash 和 UDP 7844 出站。Relay 处理请求时会收到完整上游地址，无需把订阅 Token 保存到设备。登录、验证码和下载授权仍请在服务商官网完成。旧版 VPS 或 Tailscale 方案见[迁移参考](archive/vps-relay-legacy.md)。
