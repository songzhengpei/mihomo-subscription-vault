# 收藏馆 · Mihomo Subscription Vault

集中管理订阅、API 密钥和备份。收藏馆为订阅提供固定地址，支持 Clash 完整配置、Mihomo 节点列表和 Shadowrocket 节点订阅试用。

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/songzhengpei/mihomo-subscription-vault)

数据、Worker、R2 Bucket 和访问凭据全部位于**你自己的 Cloudflare 账号**。项目维护者
不提供共享订阅服务，也无法访问你的订阅内容。

> 默认只需 Worker 和私有 R2。需要人工授权时可从手机或电脑上传原始订阅。需要家庭出口一键更新时，一台常开的 iStoreOS 路由器或 Linux NAS 即可，不依赖 VPS、Tailscale 出口或电脑常开。

## 后端稳定版 · 2026-12-15

本版沿用现有 Worker、私有 R2、下载地址和 SlClash 交换格式。升级时保留现有域名、密钥与绑定，客户端无需重新导入。主配置中的管理接口、局域网代理和 DNS 监听设置由使用者决定。发布前请核对客户端最终采用的监听范围和访问控制。

- [本轮验收](docs/subscription-compatibility-validation.md)涵盖固定链接、原生 Mihomo 校验、特殊配置合并、跨项目 ZIP 往返和故障模拟。
- 使用家庭出口时可启用[隧道自动恢复](docs/private-upstream-relay.md#隧道自动恢复)。无需新增常驻进程或 VPS。原有下载链接不依赖这项任务。
- 管理员更新时查看 `provider-update:finished` 的最终状态和分段耗时。若为 `partial`，检查来源设置、记录写入和主配置同步结果，避免把上游下载成功当作整个更新完成。

## 部署路线

1. [部署 Worker](#一键部署推荐) 后先用自动模式验证。Worker 提供固定下载地址，R2 保存已发布版本。Browser Rendering 仅在自动回退或显式选择浏览器时参与。
2. 如果机场只允许人工登录后下载，可以[上传原始文件](#手动上传与后续更新)。后续可再次上传，或改为在线更新。
3. 如果家庭网络能下载而云端不能，可[在 iStoreOS 或 Linux 上直连](docs/private-upstream-relay.md)。家中只运行 cloudflared 和 Relay，选择「仅私有中继」。已有的 VPS 桥接方案可作为迁移期间的回切路径。

三条路径可以在同一实例内按订阅混用。电脑上的 Tailscale 只在需要远程管理家庭设备时使用。机场登录、验证码和授权窗口仍由用户在官网处理。

命令行部署需要 Git、Node.js 22.12+ 或 Node.js 24、npm。家庭中继另需 Docker Engine、Compose v2、Bash 及 UDP 7844 出站。Windows 本机的命令用 PowerShell，家庭设备的命令用 Bash。

## 功能

- 管理多个上游订阅并生成固定下载地址
- 保存不可变历史快照，支持查看版本和一键回滚
- 统一转换 Clash/Mihomo YAML、JSON、Base64、通用 URI、SIP008 和 SSD
- 支持本地 ZIP 和 WebDAV 与 SlClash 互导，另有[整桶恢复工具](docs/vault-recovery.md)
- 生成 Mihomo、SlClash、Clash Verge Rev 和 OpenClash 可用的配置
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

### 管理界面

桌面和手机共用顶部导航。手机上「备份与恢复」「更新记录」简写为「备份」「记录」。点放大镜或按 `/`，按名称或固定标识查找订阅和 API 密钥，按回车定位到首个结果。

| 想做的事 | 入口 | 操作 |
| --- | --- | --- |
| 把订阅导入客户端 | 订阅 → 订阅链接 | 点「复制链接」，选择 Clash 完整配置或 [Shadowrocket 节点订阅（试用）](docs/shadowrocket.md)。小火箭选项不含分流规则、DNS 或 hosts。 |
| 取用一把密钥 | API 密钥 | 点「复制」直接写入剪贴板。需要显示明文时点「查看」，关闭弹窗会清除显示的密钥。 |
| 迁移 SlClash 订阅 | 备份与恢复 | 下载订阅 ZIP、验证并导入本地 ZIP，或保存 WebDAV 配置后推送和恢复。两类订阅备份均不含 API 密钥。 |
| 查看更新是否成功 | 更新记录 | 可按结果筛选，查看耗时、节点数、错误摘要和主配置同步结果。服务端保留最近 100 条已结束的更新，刷新或重新登录后仍可查看。收起订阅行下方的详情不会删除记录。 |
| 取回旧配置 | 订阅 → … → 历史版本 | 按订阅和版本状态筛选，下载或回滚。仅下载不会切换当前版本。 |

订阅名称旁的 Slug 是固定链接中的标识。点「复制链接」可选择客户端、复制 Provider 节点链接或下载完整 YAML。订阅行可直接更新或编辑，点「…」查看历史版本或移除订阅。桌面拖动订阅行，手机长按后拖动，松手时按纵向位置排序。键盘聚焦行内按钮后可用 Alt + ↑ 或 Alt + ↓ 调整顺序。
手机上添加订阅或 API 密钥时，点输入框才会弹出键盘，表单可独立上下滚动。
「刷新列表」只重新读取列表。「更新」直接访问上游，文件来源显示「上传更新」。点退出直接登出。删除、覆盖、回滚和清空记录等操作仍需确认。

### 更新记录

展开「更新记录」中的一条记录，或点订阅行内的「查看详情」。请求编号可与 Worker 日志中的 `requestId` 对照。

- 成功时可查看实际请求顺序、HTTP 状态、各阶段耗时、内容格式和大小、节点统计、版本号、来源设置保存情况和主配置同步结果。文件上传没有上游 HTTP 状态。
- 部分成功时先确认订阅版本是否已发布，再检查来源设置、发布记录或主配置同步的具体异常。
- 失败时先看失败环节和原因。YAML 解析错误尽量定位到行列，网络问题可对照直连、浏览器和私有中继每次尝试的耗时及结果。客户端没有收到服务端响应时，请先刷新记录，再决定是否重试。

首次建立索引时检查最近 100 份抓取元数据，只补录明确完成或失败的请求。升级已有索引时只补充尚在列表中的记录，按原始请求编号恢复可识别的失败原因和内容大小，按对应版本恢复节点数。缺少证据的字段留空，清空过的记录不会重新出现。

管理员通过 `GET /api/activity` 查看记录，通过 `DELETE /api/activity` 清空。记录以摘要保存在私有 R2 的 `vault/activity/v1.json` 中，不保存来源地址、密钥或原始错误正文，不打入 SlClash 订阅备份。清空会影响本实例的所有会话，保留订阅、历史版本和原始备份。

### 添加订阅

1. 打开 `https://<你的 Worker 地址>/admin`；
2. 使用初始化时设置的用户名和密码登录；
3. 添加订阅名称、Slug 和上游订阅地址；
4. 点击“测试并添加”；
5. 点「复制链接」后选择「Clash」，将完整配置链接粘贴到客户端。要使用下方的 Mihomo 示例，点「复制链接」选择「复制 Provider 节点链接」。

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

同一段配置可以用于 SlClash、Clash Verge Rev 和 OpenClash。

### 更新订阅与更换机场链接

- **原链接仍有效**：在订阅列表点击“更新”。
- **机场生成了新链接或废弃了旧 Token**：先在机场官网获取新链接，再到对应订阅的
  “编辑订阅”中替换地址，点击“保存并更新”。成功后会保存新链接，后续“更新”使用该链接。
- **机场只在短时间内允许下载**：获取链接或按官网要求开启下载后，及时回到本后台更新。
  窗口长度由机场决定；超时后需要重新到官网操作。
- **更新失败**：已有快照和固定下载地址继续可用；失败不会把错误页面发布为新订阅。

只在项目后台维护机场链接即可。Relay 请求期间会收到完整 URL，无需在设备保存机场 Token。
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
- 客户端继续使用 `main` 那行「复制链接 → Clash」取得的完整配置地址并开启完整配置刷新。首次同步成功后，
  主配置引用有版本的节点快照，客户端下次刷新完整配置时会同时拿到对应的节点和 DNS。
- imm 完整配置保留上游的节点地址、`hosts` 和 DNS；固定 Provider 链接输出映射后的节点，
  使用此链接的客户端仍需配置专用 DNS。若后台显示「主配置未同步」，新机场链接和原始订阅
  已经保存。已切换到版本化快照的主配置会继续使用上一版，排查
  提示后可再次点「更新」重试。验证范围是专用 DNS 解析，客户端节点延迟仍可在各自面板测速。

同步时最多同时检查两个节点域名，整次最多 24 个 DoH 请求，每次超时 3 秒，不跟随跳转。最近 24 小时成功的入口可优先验证，客户端收到的 DNS 顺序保持原样。完整合并结果包含节点快照摘要，只有输出一致且上次验证成功不足 10 分钟时才能复用。验证记录过期、缺失或损坏会重新查询。更新失败保留已有可用快照，更新主配置时请留意同步状态。

读取主配置时并行读取基础配置和对应的托管配置。仅在上一次不需要重写、内容及鉴权上下文一致且没有动态依赖时，才可跳过重复的 YAML 处理。条件请求仍执行鉴权和完整性检查。ZIP 导出继续按原始版本及依赖关系处理。

### 手动上传与后续更新

在管理页「添加订阅」填写名称、Slug，在「获取方式」选择「上传订阅文件」，选择机场提供的原始 YAML 或节点文本。文件和在线来源使用相同的解析、校验、历史版本及回滚逻辑。默认上限 5 MiB。SlClash 统一 ZIP 走备份页。

- **只有文件**时，点原订阅的「上传更新」再选新文件。始终用原来的 Slug。文件不能提供机场响应头，本次版本可能缺少流量、到期信息和上游推荐间隔。
- **后续拿到有效地址**时，点「编辑订阅」，选择自动、直连、浏览器或私有中继，填地址后保存并更新。成功后可点「更新」在线获取。显式选择单一路径时，失败不会尝试其他出口。
- **已有地址但需要临时上传**时，在「编辑订阅」中切换到文件方式。保存文件会保留原来的在线地址、User-Agent 和抓取方式，之后「更新」仍走原来的在线路径。
- **客户端**继续使用同一个固定链接。SlClash 的刷新读取云端最新版本。只上传过文件的订阅仍需人提供新文件或绑定上游。父配置中指向普通固定链接的 Provider 会读到子订阅的最新内容，专用 DNS 管理的版本链接仍按版本读取，父配置保存的节点快照和归档依赖则锁定发布时的版本。要更新该快照需再发布父配置。

管理员 API 使用 `POST /api/providers/<slug>/upload`，请求体直接放文件，设置 `Content-Type: application/octet-stream` 和 `X-Vault-Name: <encodeURIComponent(name)>`。认证与在线更新相同。未通过校验的文件不会替换当前版本。

### 历史版本与 SlClash 备份

- 回滚只切换最新版本指针。自动清理保留当前版、近期版本及仍被其他历史版本锁定的依赖。新成功记录通过版本引用读取原文，版本清理后该暂存下载也会失效。失败原文和原有暂存保留。
- **本地 ZIP 和 WebDAV** 使用同一份 SlClash 交换格式。保留订阅 UID、列表顺序、当前选择及客户端更新策略。默认 WebDAV 目录为 `/clash-verge-rev-backup`，双方需指向同一目录。原生 Provider 在手机首次恢复后需先取得缓存，再从手机导出。
- **云端恢复**时，Worker 生成的交换包仍需对应 R2 版本原文。历史版本可能被清理。SlClash 自行生成的快照可用配置正文导入空桶，但客户端的云端固定链接无法还原原始机场地址或私有中继设置。保留同一实例的可信域名、下载 Token 和对应存储桶。不应公开 ZIP，它可包含节点、固定链接、原生 Provider URL 和依赖原文。
- **迁移或灾难恢复**请另存[加密整桶快照并验证](docs/vault-recovery.md)，另行保管 Worker 密钥、域名和绑定。两类备份分开保存。

有可用的 SlClash 工作区时，运行以下跨仓库回归。使用临时数据库、合成订阅、模拟网络和测试缓存，不读手机数据。需先准备项目依赖、Flutter 和客户端依赖。

```powershell
pwsh -NoProfile -File ./scripts/test-slclash.ps1 -Client 'D:\path\to\SlClash'
```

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
6. 导出 SlClash ZIP，迁移前另做整桶备份，单独保管 `INSTANCE_SECRET`。备份、密钥和下载地址均属于私密数据。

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

先导出交换 ZIP 和[加密桶快照](docs/vault-recovery.md)，再拉取代码、执行上述验证并重新部署。保留原 Bucket、
Worker 名称和 `INSTANCE_SECRET`，已有实例不要重新初始化。如果使用了单独的生产
配置，所有 Wrangler 部署、Secret 和日志命令都应附带
`--config wrangler.production.jsonc`，防止操作到默认实例。

通过 GitHub/GitLab 自动构建部署的实例，还需要把自己的生产配置同步到构建使用的
Wrangler 文件；不能只在本机忽略的文件里添加 VPC Binding，否则下一次自动部署会丢失。

## 部署结构

```text
Mihomo / SlClash / Browser
              │
              ▼
      Cloudflare Worker
       ├─ Admin UI / API
       ├─ Provider / Config API
       ├─ Converter / Validator
       ├─ 接收手动上传，或按订阅选择获取方式
       ├─ 自动模式  直连 → 403 时尝试浏览器 → 仍受限时尝试已绑定的中继
       ├─ 私有中继  VPC Service → Tunnel → 家中 Relay → 机场
       └─ R2 Bucket
          ├─ 加密实例设置
          ├─ 订阅元数据
          ├─ 当前版本指针
          └─ 不可变历史快照
```

默认部署使用 Worker、R2 和 Browser Rendering。自动模式下，直连返回 HTTP 403 才启动浏览器。
以下其余能力均为可选：

- **自定义域名**：可选，希望使用自己的域名时添加。
- **Login Rate Limit Binding**：可选，希望使用 Cloudflare 原生登录限流时添加。
- **Browser Rendering**：默认启用，直连 403 时尝试浏览器拉取。
- **家庭直连 Relay + VPC** 可在家中一台 Linux 设备运行 Relay 和 Tunnel，需要支持 QUIC 出站。
- **VPS Docker Relay + VPC** 可在 VPS 本身能获取上游，或需保留原有转发链路时使用。
- **VPS + Tailscale** 仅用于保留旧的桥接方式。家庭直连无需开启出口节点。

## 上游返回 HTTP 403

默认自动模式先直连。上游返回 HTTP 403 时，尝试使用 Browser Rendering
重试。一键部署已经包含 `BROWSER` Binding，不需要额外配置。Browser Rendering
在自动回退或显式选择浏览器时启动。当前额度请查看
[Cloudflare Browser Run 定价](https://developers.cloudflare.com/browser-run/pricing/)。

如果两种方式都失败，先在自己的普通网络确认链接有效：能下载真实节点才算有效，
HTTP 200 的登录页、错误文字或 Cloudflare 验证页都不算。按顺序检查：

1. 官网是否要求重新获取链接、登录或完成验证码，旧 Token 是否失效。
2. 是否错过了机场规定的下载窗口。
3. 后台 User-Agent 是否与机场支持的客户端一致。
4. 临时授权可直接上传原始文件。家庭网络长期有效时，可让家中一台常开的 Linux 设备运行现有 Relay 与 Tunnel，选择「仅私有中继」。这条路径无需 VPS 或 Tailscale。

[私有中继手册](docs/private-upstream-relay.md)介绍家庭直连和原 VPS 方案的部署、验证及回切。

## 给部署 Agent 的执行顺序

1. 阅读本 README，再按需要阅读[私有 Relay 部署手册](docs/private-upstream-relay.md)。
   先确认是新建实例还是升级；已有实例先备份，保留原密钥和 Bucket。
2. 记录目标 Cloudflare 账号、Worker/Bucket 名称、实际使用的 Wrangler 配置文件；
   家庭直连方案另记 Tunnel 与 Service ID。经 VPS 转发时再记录 VPS 和出口设备。不要复用项目维护者的资源。
3. 先验收 Worker 和订阅。需要额外出口时，单独验证选定的中继路径。配置示例里的 `<...>` 都必须替换，不可当作真实值执行。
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

运行 `node scripts/preview-ui.mjs --html-only` 后，可用浏览器打开 `preview/admin-preview.html` 离线试用。该页只使用演示数据，刷新会重置。模拟更新「主配置」会成功，「备用线路」会模拟订阅已更新但主配置同步失败，「香港专线」会返回 403。演示 ZIP 仅用于同一页面里的模拟恢复，请勿填写真实凭据。

当前项目使用 Cloudflare Workers、R2、TypeScript 和 Vitest。提交功能改动前请保证类型
检查、格式检查、完整测试和 Wrangler dry-run 全部通过。

## License

[MIT](LICENSE)
