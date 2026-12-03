# Mihomo Subscription Vault

把会变化、会失效、格式不统一的代理订阅，保存为由你自己控制的固定 Mihomo
`proxy-providers` 地址。

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/songzhengpei/mihomo-subscription-vault)

数据、Worker、R2 Bucket 和访问凭据全部位于**你自己的 Cloudflare 账号**。项目维护者
不提供共享订阅服务，也无法访问你的订阅内容。

> 推荐方式只需要 Cloudflare，不需要购买 VPS，也不需要安装 Docker。一键部署默认包含
> Browser Rendering 回退；Docker Relay 留作少数上游仍然返回 HTTP 403 时的可选能力。

## 部署路线

第一次部署先完成默认 Cloudflare 方案，再按实际错误添加可选组件：

1. **普通订阅**：按[一键部署](#一键部署推荐)或[手动部署](#手动部署)建立 Worker + R2，添加订阅并下载验证。
2. **云端请求持续 403，但 VPS 能下载**：增加[私有 VPS Relay](docs/private-upstream-relay.md)，通过自己的 Tunnel + VPC 绑定到 Worker。
3. **VPS 也被拦截，但家庭网络能下载**：在 Relay 上增加[家庭 Tailscale 出口](docs/private-upstream-relay.md#家庭出口可选)，使用常开的路由器或 NAS。

第三种方案运行时需要 VPS 和家庭出口在线，**不依赖个人电脑开机**。家庭出口只改变
Relay 的下载路径，不改变 VPS 的系统默认路由。机场登录、验证码和获取新链接仍由你
在官网手动完成；项目不会自动登录机场，也不会自动生成或刷新机场 Token。

命令行部署前准备 Git、Node.js 22.12+（或受支持的 Node.js 24）和 npm；可选 Relay
另外需要一台安装 Docker Engine + Compose v2 的 Linux 主机。Windows 本机使用
PowerShell；Relay 文档中的 Bash 命令在 Linux VPS 上执行。

## 功能

- 管理多个上游订阅并生成固定下载地址
- 保存不可变历史快照，支持查看版本和一键回滚
- 统一转换 Clash/Mihomo YAML、JSON、Base64、通用 URI、SIP008 和 SSD
- 导入、导出统一备份，并支持 WebDAV 备份
- 生成 Mihomo、Slclash、Clash Verge Rev 和 OpenClash 可用的配置
- 管理页面使用用户名和密码登录，下载链接使用独立随机 Token
- 内置 SSRF 防护、响应大小限制、超时限制和安全重定向检查

## 一键部署（推荐）

准备一个 Cloudflare 账号和一个 GitHub 或 GitLab 账号，然后：

1. 点击上方 **Deploy to Cloudflare**；
2. 选择自己的 Cloudflare 账号，接受默认的 Worker、R2 和 Browser Rendering 配置；
3. 为 `INSTANCE_SECRET` 填写至少 32 个字符的随机值并妥善保存；
4. 等待 Cloudflare 完成构建和部署；
5. 打开部署结果中的 `workers.dev` 地址，页面会自动进入 `/setup`；
6. 再次输入 `INSTANCE_SECRET`，设置管理员用户名和密码；
7. 保存页面只显示一次的 API Token，然后进入管理后台。

账号需能够使用 R2 和 Browser Rendering；如平台提示先开通产品，按 Cloudflare 页面
完成后重试。资源额度和费用以你账号的产品页面为准。一键部署卡在仓库授权、资源创建
或构建时，先检查对应报错；也可以使用下方手动部署流程逐步定位。

Cloudflare 会从仓库配置自动创建并绑定私有 R2 Bucket，同时为 Worker 声明 Browser
Rendering Binding。部署流程会在你的 GitHub/GitLab 账号创建一份仓库副本，并配置后续
自动构建。官方流程说明见
[Deploy to Cloudflare buttons](https://developers.cloudflare.com/workers/platform/deploy-buttons/)。

### 生成 INSTANCE_SECRET

可直接使用密码管理器生成 32 个以上随机字符，也可以在本机执行：

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

`INSTANCE_SECRET` 是实例主密钥。首次初始化生成的管理员 Token、下载 Token、密码派生值
和会话密钥会先使用它进行 AES-GCM 加密，再写入私有 R2。不要把它提交到 Git、发给
他人或随意轮换；丢失后将无法解密实例配置。

## 开始使用

### 添加订阅

1. 打开 `https://<你的 Worker 地址>/admin`；
2. 使用初始化时设置的用户名和密码登录；
3. 添加订阅名称、Slug 和上游订阅地址；
4. 点击“测试并添加”；
5. 从管理页面复制固定 Provider 地址。

### Mihomo 配置示例

```yaml
proxy-providers:
  main:
    type: http
    url: "https://<你的 Worker 地址>/provider/main/<DOWNLOAD_TOKEN>"
    path: ./proxy_providers/main.yaml
    interval: 86400
    health-check:
      enable: true
      url: https://www.gstatic.com/generate_204
      interval: 300
```

同一段配置可以用于 Slclash、Clash Verge Rev 和 OpenClash。

### 更新订阅与更换机场链接

- **原链接仍有效**：在订阅列表点击“更新”。
- **机场生成了新链接或废弃了旧 Token**：先在机场官网获取新链接，再到对应订阅的
  “编辑”中替换地址，点击“保存并更新”。成功后会保存新链接，后续“更新”使用该链接。
- **机场只在短时间内允许下载**：获取链接或按官网要求开启下载后，及时回到本后台更新。
  窗口长度由机场决定；超时后需要重新到官网操作。
- **更新失败**：已有快照和固定下载地址继续可用；失败不会把错误页面发布为新订阅。

只在项目后台维护机场链接即可，VPS、路由器和 Tailscale 无需保存机场 Token。
客户端 Provider 的 `interval` 只会定期读取本项目已保存的快照，**不会触发机场更新**；
需要获取最新上游内容时，在后台执行更新。

Flower 和 ImmTelecom 的固定 Provider 链接会读取对应完整订阅的 `hosts`，用上游入口
替换节点的 `server` 并保留 TLS 握手使用的原域名或显式配置。Flower 的节点刷新间隔沿用
主配置里的设定。

### 手搓主配置中的 imm DNS 同步

同步适用于订阅列表中 Slug 为 `main` 的手搓配置。该配置的
`proxy-providers.ImmTelecom` 引用本实例的 `/provider/imm/…`，并定义
`airportPrivateDNS: &airportPrivateDNS`。imm 的上游链接应返回机场完整 Mihomo 配置，
里面要有节点和机场专用 DoH。

- 点 imm 的「更新」或「保存并更新」。项目按上游 `hosts` 映射生成给主配置使用的节点
  快照，验证节点域名能用专用 DoH 解析，再发布引用该快照的主配置。只有节点确实给出了
  新的别名时才替换地址。没有别名的节点用原域名验证。
- 客户端继续使用 `main` 那行的「复制完整配置」链接并开启完整配置刷新。首次同步成功后，
  主配置引用有版本的节点快照，客户端下次刷新完整配置时会同时拿到对应的节点和 DNS。
- imm 完整配置保留上游的节点地址、`hosts` 和 DNS；固定 Provider 链接输出映射后的节点，
  使用此链接的客户端仍需配置专用 DNS。若后台显示「主配置未同步」，新机场链接和原始订阅
  已经保存。已切换到版本化快照的主配置会继续使用上一版，排查
  提示后可再次点「更新」重试。验证范围是专用 DNS 解析，客户端节点延迟仍可在各自面板测速。

### 历史版本与备份

- 内容变化的成功更新会创建不可变历史版本，相同内容更新会去重；
- 回滚只切换最新版本指针，不会修改旧快照；
- 可从管理页面导出完整 ZIP 备份；
- 可配置 WebDAV 保存异地备份。

建议在升级 Worker 前导出一次完整备份。删除 Worker 不会自动删除 R2 Bucket；不要在
确认备份前手动删除 Bucket。

## 自定义域名（可选）

`workers.dev` 地址可以直接使用，自定义域名不是部署必需项。如果域名已经托管在同一
Cloudflare 账号，可以在 Dashboard 中进入：

`Workers & Pages → 你的 Worker → Settings → Domains & Routes → Add`

添加域名后无需重新初始化。应用默认根据当前请求地址生成 Provider 和导出链接。

## 手动部署

以下命令在本机仓库目录执行。先登录自己的 Cloudflare 账号并创建私有 Bucket：

```bash
git clone https://github.com/songzhengpei/mihomo-subscription-vault.git
cd mihomo-subscription-vault
npm ci
npx wrangler login
npx wrangler whoami
npx wrangler r2 bucket create mihomo-subscription-vault
```

如果 Bucket 已存在且属于本次实例，直接复用。打开 `wrangler.jsonc`，确认 Worker
`name` 和 `r2_buckets[0].bucket_name` 使用你自己的名称；多个实例必须使用不同的
Bucket，避免共享管理员设置和订阅数据。保留 `SUBSCRIPTION_BUCKET` 与 `BROWSER`
这两个 Binding 名称，它们由应用代码使用。

先验证再部署：

```bash
npm run typecheck
npm run format:check
npm test
npx wrangler deploy --dry-run --outdir=.wrangler/dist
npm run deploy
```

记录命令输出的 Worker 地址，然后设置**生产 Secret**。在交互提示中输入此前生成并
妥善保存的 `INSTANCE_SECRET`，不要把值写进命令行参数或 Git：

```bash
npx wrangler secret put INSTANCE_SECRET
```

也可以在 Worker 的 `Settings → Variables and Secrets` 中添加同名 **Secret** 并部署。
部署代码与设置 Secret 是两个步骤：本机 `.dev.vars` 只用于 `wrangler dev`，不会自动
上传为生产 Secret。

访问 `https://<你的 Worker 地址>/setup`，输入同一个 `INSTANCE_SECRET`，创建管理员并
保存仅显示一次的 API Token。完成后按[开始使用](#开始使用)添加一条真实订阅。

### 部署验收

完成以下检查才算部署成功：

1. `/admin` 可以登录；退出后不能继续执行管理操作。
2. 添加一条有效订阅，后台显示节点数和更新时间。
3. 复制 Provider 地址，在客户端或浏览器下载，内容包含 `proxies:` 和实际节点。
4. 关闭后台页面后，客户端仍能使用同一个固定地址。
5. 更换上游链接后“保存并更新”成功，固定 Provider 地址无需更换。
6. 导出一次 ZIP 备份，另行保管 `INSTANCE_SECRET`。备份、密钥和下载地址均属于私密数据。

### 本地开发

复制 `.dev.vars.example` 为 `.dev.vars`，将示例主密钥换为自己生成的值：

```bash
# Bash / macOS / Linux
cp .dev.vars.example .dev.vars
```

```powershell
# Windows PowerShell
Copy-Item -LiteralPath '.dev.vars.example' -Destination '.dev.vars'
```

然后运行 `npm run dev`。本地 R2 数据与生产隔离；不要为调试而覆盖生产 Secret。

### 后续升级

先从管理页面导出备份，再拉取代码、执行上述验证并重新部署。保留原 Bucket、
Worker 名称和 `INSTANCE_SECRET`，已有实例不要重新初始化。如果使用了单独的生产
配置，所有 Wrangler 部署、Secret 和日志命令都应附带
`--config wrangler.production.jsonc`，防止操作到默认实例。

通过 GitHub/GitLab 自动构建部署的实例，还需要把自己的生产配置同步到构建使用的
Wrangler 文件；不能只在本机忽略的文件里添加 VPC Binding，否则下一次自动部署会丢失。

## 部署结构

```text
Mihomo / Slclash / Browser
              │
              ▼
      Cloudflare Worker
       ├─ Admin UI / API
       ├─ Provider / Config API
       ├─ Converter / Validator
       ├─ 上游拉取：直连 → Browser Rendering 回退
       └─ R2 Bucket
          ├─ 加密实例设置
          ├─ 订阅元数据
          ├─ 当前版本指针
          └─ 不可变历史快照
```

默认部署使用 Worker、R2 和 Browser Rendering；浏览器只在直连返回 HTTP 403 时启动。
以下其余能力均为可选：

- **自定义域名**：可选，希望使用自己的域名时添加。
- **Login Rate Limit Binding**：可选，希望使用 Cloudflare 原生登录限流时添加。
- **Browser Rendering**：默认启用，直连 403 时尝试浏览器拉取。
- **VPS Docker Relay + VPC**：可选，直接请求和 Browser 回退仍然 403 时添加。
- **家庭 Tailscale 出口**：可选，VPS 机房 IP 也被上游拒绝时使用。

## 上游返回 HTTP 403

应用会先直接拉取订阅；仅当上游返回 HTTP 403 时，自动使用 Browser Rendering
重试。一键部署已经包含 `BROWSER` Binding，不需要额外配置。Browser Rendering
只在回退时启动，以减少配额消耗。当前额度请查看
[Cloudflare Browser Run 定价](https://developers.cloudflare.com/browser-run/pricing/)。

如果两种方式都失败，先在自己的普通网络确认链接有效：能下载真实节点才算有效，
HTTP 200 的登录页、错误文字或 Cloudflare 验证页都不算。按顺序检查：

1. 官网是否要求重新获取链接、登录或完成验证码，旧 Token 是否失效。
2. 是否错过了机场规定的下载窗口。
3. 后台 User-Agent 是否与机场支持的客户端一致。
4. 家庭网络成功而云端失败时，再部署私有 Relay；VPS 也失败才添加家庭出口。

VPS Relay 必须部署在你自己的服务器，并使用你自己的 Cloudflare Tunnel 与 VPC
Service。完整步骤见[可选私有上游中继](docs/private-upstream-relay.md)。

`deploy/vps-relay/` 不是完整 Docker 版应用，它只负责受限上游请求的最后一级回退。
默认方案可用时无需部署它。完整文档包含准备文件、Tunnel/VPC、路由器、Tailscale、
验收、升级与撤回步骤，所有示例都需要替换为部署者自己的资源。

## 给部署 Agent 的执行顺序

1. 阅读本 README，再按需要阅读[私有 Relay 部署手册](docs/private-upstream-relay.md)。
   先确认是新建实例还是升级；已有实例先备份，保留原密钥和 Bucket。
2. 记录目标 Cloudflare 账号、Worker/Bucket 名称、实际使用的 Wrangler 配置文件；
   家庭出口方案另外记录 VPS 登录方式和出口设备。不要复用项目维护者的资源。
3. 先完成 Worker 部署和真实订阅验收，再逐层增加 Relay、家庭出口；每层都有验证结果
   后才进入下一层。配置示例里的 `<...>` 都必须替换，不可当作真实值执行。
4. 由部署者在服务商页面自行处理登录、验证码、设备接入和出口授权。只持久化基础设施
   凭据，不增加机场自动登录或授权预访问，不把机场 Token 写入 VPS `.env`。
5. 交付时列出修改位置、已验证的下载结果、常驻组件、恢复步骤和仍需人工完成的动作。
   不把完整订阅链接、密钥、设备登录 URL 或备份内容放到公开提交与日志。

常见阻塞：`/setup` 提示缺少密钥时检查生产 Secret；R2 报错时检查账号与 Binding；
`/admin` 登录失效时重新登录；更新 403 时按上面的顺序排查。不要通过关闭 TLS、
放开私网访问或公开 Relay 端口解决问题。

## 旧版 Secret 配置兼容

已有实例可以继续使用以下 Worker Secrets，无需执行 `/setup`：

- `ADMIN_TOKEN`
- `DOWNLOAD_TOKEN`
- `ADMIN_USERNAME`
- `ADMIN_PASSWORD_HASH`
- `SESSION_SECRET`

当这五项配置完整有效时，应用优先使用旧版配置；`INSTANCE_SECRET` 初始化模式不会
覆盖已有数据。维护现有生产实例时可以复制 `wrangler.production.example.jsonc` 为
被 Git 忽略的 `wrangler.production.jsonc`，然后运行 `npm run deploy:production`。

## 支持范围

支持 Clash/Mihomo YAML 与 JSON、Base64 或未编码的通用代理 URI、SIP008、SSD，
以及 Clash Meta 和 Shadowrocket 常用节点 URI。完整协议、编码边界和明确排除项见
[订阅格式支持矩阵](docs/subscription-format-support.md)。

不转换 Surge、Stash、Quantumult/Quantumult X、sing-box 等客户端的完整专属配置。
Shadowrocket 完整配置文件也不转换，但其中常见的独立代理 URI 属于支持范围。

## 安全提示

- 只从本仓库或你信任的 Fork 部署；
- 不要提交 `.dev.vars`、Token、密码、订阅地址或 WebDAV 凭据；
- R2 Bucket 保持私有，不需要配置公开访问；
- Provider URL 中含下载 Token，不要发布到公开 Issue 或日志；
- 定期导出备份，并在升级后验证登录和 Provider 下载；
- 发现安全问题请阅读 [Security Policy](SECURITY.md)，不要公开披露凭据。

## 开发

```bash
npm ci
npm run dev
npm run typecheck
npm run format:check
npm test
```

当前项目使用 Cloudflare Workers、R2、TypeScript 和 Vitest。提交功能改动前请保证类型
检查、格式检查、完整测试和 Wrangler dry-run 全部通过。

## License

[MIT](LICENSE)
