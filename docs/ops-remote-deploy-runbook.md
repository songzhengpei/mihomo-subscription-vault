# 远程自动化部署与家庭路由器运维手册（防踩坑版）

本文档记录将 **统一订阅中心（Cloudflare Worker）** 与家里 **iStoreOS 路由器上的 Edge Builder 服务** 打通联动并实现自动化部署时的关键架构、真实踩坑点与零敏感信息复现流程。

> **安全红线**：本文档及公开仓库内**严禁**出现真实域名、Tunnel ID、R2 桶名、API Token、SSH 私钥或路由器内网口令。所有示例均使用占位符。

---

## 1. 架构与端口规划

统一订阅中心跑在 Cloudflare Workers，节点测速与 Mihomo 验证服务（`edge-console`）跑在家里 iStoreOS 路由器上，两者通过**同一条现成的 `cloudflared` 隧道 + Cloudflare Workers VPC Service** 内网互通：

```text
手机 / 桌面浏览器
   │  HTTPS（登录统一订阅中心）
   ▼
Cloudflare Worker（统一订阅中心，/admin「节点优选」标签页 + /api/edge/*）
   │  Workers VPC Service 绑定：
   │   • UPSTREAM_RELAY ──▶ iStoreOS 127.0.0.1:8788（上游抓取中继）
   │   • EDGE_CONSOLE   ──▶ iStoreOS 127.0.0.1:8789（节点优选后端，Bearer 鉴权）
   ▼
家庭 iStoreOS（同一条 cloudflared 隧道，network_mode: host，零公网入站端口）
   ├─ mihomo-subscription-relay  (127.0.0.1:8788)
   └─ edge-console               (127.0.0.1:8789, GID 65534 走直连策略)
```

### 重要边界说明

- **托管范围**：Edge 托管分组变更只改 `main` 主配置中的 `Edge 01 / 02 / 03` 托管组，**不影响 Shadowrocket（小火箭）派生输出**。
- **底板唯一真相源**：`private/main.source.yaml`（宝塔托管底板）为唯一底板原稿，**严禁**从 Worker 下载已展开的 `profile.yaml` 反写底板。

### 为什么必须把 `edge-console` 放在 `127.0.0.1:8789`？

- **踩坑点 1（端口冲突）**：`mihomo-subscription-relay` 与 `edge-console` 在 iStoreOS 上都使用 `network_mode: host`，其中 `mihomo-subscription-relay` 已经占用 `127.0.0.1:8788`。如果 `edge-console` 也默认用 `8788`，容器会启动失败或相互抢占。
- **解法**：`deploy/edge-builder/docker-compose.yml` 与 `.env.example` 统一默认 `EDGE_CONSOLE_HOST=127.0.0.1`、`EDGE_CONSOLE_PORT=8789`。只监听回环地址，不对外暴露明文端口。

### 为什么本地构建镜像要禁用 Watchtower？

- **踩坑点 2（Watchtower 误更新）**：iStoreOS 上如果装了 `containrrr/watchtower`，它会定期尝试拉取容器对应的镜像名。`edge-builder:local` 是路由器本地构建的镜像，不在 Docker Hub 上，Watchtower 会不断报错或干扰容器。
- **解法**：在 `deploy/edge-builder/docker-compose.yml` 的 `edge-console` 服务上固定加上标签：
  ```yaml
  labels:
    com.centurylinklabs.watchtower.enable: "false"
  ```

---

## 2. 远程 Agent / 运维通过 SSH + Cloudflare Tunnel 长期维护 iStoreOS

不要在路由器上开放公网 22 端口或传递 root 密码。我们的标准运维方式是**复用现有的 `cloudflared` 隧道长期维护一条受控 SSH 路由 + 专用 `ssh-ed25519` 公钥授权**，后续任何时候需要升级容器、排查日志或热修复都可以直接接管。

### 2.1 授权端（iStoreOS Dropbear 踩坑）

- **踩坑点 3（OpenWrt / iStoreOS 用的是 Dropbear，不是 OpenSSH）**：
  - SSH 公钥文件位置是 `/etc/dropbear/authorized_keys`，而不是 `~/.ssh/authorized_keys`。
  - 最省事的方式：在 iStoreOS 网页后台打开 **系统 → 管理权 → SSH 密钥**，粘贴专用运维公钥（`ssh-ed25519 ...`）并保存，系统会自动写入正确位置与权限。

### 2.2 隧道端（Cloudflare Zero Trust 新版界面字段变化）

- **踩坑点 4（新版 Zero Trust 界面合并了 Type 与 URL）**：
  1. 进入 Cloudflare Zero Trust → **Networks → Tunnels** → 点进正在运行的隧道（如 `mihomo-subscription-relay`）。
  2. 点击左下角 **`+ 添加路由`**（或顶部 **`路由`** 标签页）→ 选择 **添加已发布应用程序（Public Hostname）**。
  3. 填写方式：
     - **子域名**：填固定运维前缀，例如 `ssh-home`
     - **域**：选择托管在当前 Cloudflare 账号下的域名（如 `<your-domain>`）
     - **路径（optional）**：**留空**
     - **Service URL**：新版没有单独的 Type 下拉框，必须直接填写带协议的完整值 **`ssh://127.0.0.1:22`**
     - **其他应用程序设置**：保持默认即可，点击保存。
  4. 该路由与公钥作为长期运维通道保留；如需进一步收紧公网暴露面，可随时在该域名上叠加一层 Cloudflare Access Service Token，并在 iStoreOS 上关闭 SSH 密码登录（仅允许公钥登录）。

### 2.3 客户端连接（跨国链路超时与偶发断连踩坑）

- **踩坑点 5（跨国经过 Cloudflare Tunnel 首次 SSH 握手易超时 & 偶发 WebSocket 握手失败）**：
  - 远端云主机经 Cloudflare Edge 回连国内家庭宽带时，初次 `cloudflared access ssh` 握手与密钥交换可能需要 15–25 秒，默认的短超时会误判卡死；长连接或连续发包时也可能偶发一次 `websocket: bad handshake`，自动重试 1 次即可恢复。
  - 在 `~/.ssh/config` 中统一配置合理超时与心跳：
    ```sshconfig
    Host istoreos
      HostName ssh-home.<your-domain>
      User root
      IdentityFile ~/.ssh/<deploy-ed25519-key>
      IdentitiesOnly yes
      StrictHostKeyChecking accept-new
      BatchMode yes
      ConnectTimeout 30
      ServerAliveInterval 30
      ServerAliveCountMax 6
      ProxyCommand /path/to/cloudflared access ssh --hostname %h
    ```
  - 首次 `known_hosts` 写入后，常规命令通常可在数秒内稳定返回。

### 2.4 长期运维安全基线

1. **私钥绝不入库**：运维私钥仅保存在受控环境（或加密凭据库）中，严禁提交到公开仓库或粘贴进聊天记录。
2. **公钥可随时轮换**：若怀疑私钥泄露，直接到 iStoreOS **系统 → 管理权 → SSH 密钥** 替换该行公钥即可立刻吊销旧密钥。
3. **路由器侧零密码暴露**：建议仅保留密钥登录，并配合 Cloudflare Tunnel 避免直接暴露公网 IP 与 22 端口。

---

## 3. Cloudflare 生产部署与公开仓库安全要点

### 3.1 移动端传 Token 的正确渠道与权限踩坑

- **踩坑点 6（手机端可能不渲染内嵌凭证卡片）**：
  - 无论在何种客户端，**永远不要把 Cloudflare API Token 直接粘贴到聊天消息里**。
  - 通用且永久有效的做法：直接打开 GitHub 仓库的 Actions Secrets 页面：
    `https://github.com/<owner>/<repo>/settings/secrets/actions`
  - 新建 Repository Secret：`CLOUDFLARE_API_TOKEN`（以及与路由器 `.env` 同步的 `EDGE_CONSOLE_TOKEN`）。
- **踩坑点 7（自定义 Token 漏勾 Account 权限或 Account Resources 会报 `403` / `/accounts` 返回空）**：
  - 创建/编辑 Token 入口：`https://dash.cloudflare.com/profile/api-tokens`
  - 必须同时勾选 **Account 级权限** 与 **Account Resources（Include → 你的账号 / All accounts）**：
    - `Account → Account Settings: Read`（缺失时 `/accounts` 会返回空数组，本仓库 `scripts/deploy-production-ci.mjs` 已内置 `/zones` 与 `/memberships` 回退，但仍建议勾选）
    - `Account → Workers Scripts: Edit`（缺失时读 Worker settings 会报 `403: No access to the specified resource`）
    - `Account → Workers R2 Storage: Read`
    - `Account → Cloudflare Tunnel: Read`
    - `Account → Workers VPC: Edit`（用于创建/查询 `EDGE_CONSOLE` VPC Service）
    - `Zone → Workers Routes: Edit`
  - **小技巧**：原地点击 Token 的 `Edit → Update Token` 补齐权限后，Token 字符串保持不变，**无需重新修改 GitHub Secrets**。

### 3.2 公开仓库（Public Repository）的 CI/CD 红线与 Wrangler 路径踩坑

如果仓库是 **Public 公开仓库**，GitHub Actions 日志对所有人可见，自动化发布必须遵守：

1. **绝不对 `pull_request` 暴露 Secrets**：`.github/workflows/deploy-production.yml` 仅通过 `workflow_dispatch` 触发，并限制 `github.repository == '<owner>/<repo>'`。
2. **禁止日志泄露生产标识**：`scripts/deploy-production-ci.mjs` 会对动态获取的 `accountId`、`bucket_name`、`service_id`、`tunnelId`、`hostname`、`EDGE_CONSOLE_TOKEN` 全部注册 `::add-mask::`，不把任何生产标识打印到公开日志。
3. **动态读取生产绑定避免手抄配置**：脚本在运行器内自动拉取现有生产 Worker 绑定（保留原 R2 桶与 `UPSTREAM_RELAY`）、按需创建/复用 `EDGE_CONSOLE` VPC Service（`127.0.0.1:8789`），生成临时配置完成部署后立即删除。
4. **踩坑点 8（Wrangler 临时配置必须放在仓库根目录）**：
   - Wrangler 会按 `--config` 文件所在目录解析 `"main": "src/index.ts"`。若把临时配置放进 `.wrangler/` 子目录，会报错 `The entry-point file at "src/index.ts" was not found`。
   - 必须把临时配置生成在仓库根目录（如 `.wrangler.production.ci.json`），并在 `finally` 中立即清理。

---

## 4. Worker 代理长耗时操作防超时

- **踩坑点 9（`publish` 同步执行易触发 Worker / VPC 超时）**：
  - `edge-builder publish --run <runId>` 需要上传主配置、触发 `imm-main-sync` 并做读回验收，整个链路可能超过 10 秒。
  - **解法**：
    - `edge-console` 的 `POST /api/runs/:runId/publish?async=1` 立即返回 `202 Accepted` 并在后台执行发布与读回验收；
    - Worker 的 `/api/edge/runs/:runId/publish` 固定使用异步模式；
    - 统一订阅中心前端通过轮询 `/api/edge/status` 实时展示发布耗时与结果，完成后自动失效订阅列表缓存。

---

## 5. 变更 → 部署决策矩阵与日常增量发布命令

开始部署前先用 **3 秒自检** 判断当前环境拥有哪些直连能力：

```bash
# 1. 检查能否触发 GitHub Actions 上线 Cloudflare Worker
gh auth status

# 2. 检查是否已打通家庭 iStoreOS 持久化 SSH（走 cloudflared access ssh）
ssh -o ConnectTimeout=10 istoreos 'echo istoreos_ok'

# 3. （仅本地环境可选）检查本地是否配置了 wrangler
npx wrangler whoami 2>/dev/null || true
```

### 5.1 变更 → 部署决策矩阵

修改代码后，按改动路径对照下表执行发布，未涉及的组件不要触碰：

| 本次改动路径 | Cloudflare Worker（线上订阅中心） | iStoreOS `edge-console`（`:8789`） | iStoreOS `upstream-relay`（`:8788`） | 额外动作 / 禁忌 |
| --- | :---: | :---: | :---: | --- |
| `src/`（API、渲染、`/admin` 前端 UI、`wrangler.*`） | **需要上线** | 不需要 | **绝对不要动** | 推 `main` 后触发 `deploy-production.yml` |
| `tools/edge-builder/src/` 或 `deploy/edge-builder/` | 不需要（除非同时改了 `src/`） | **需要重建** | **绝对不要动** | 同步代码到路由器重建容器 + **只读** `/api/status` 验活 |
| `scripts/upstream-relay.mjs` 或 `deploy/*relay*` | 不需要 | 不需要 | **需要更新** | 仅此场景才更新中继，完成后验 `/health` |
| 路由器 `private/policy.yaml`（分组命名、`interval`、阈值） | 不需要 | 不需要重建（实时读取） | **绝对不要动** | 如需同步线上 `main`，只走零探测 `--reuse-verified`（或 `main` 行「更新」），**严禁 `--probe`** |
| `docs/`、`AGENTS.md`、纯 `test/` 改动 | 不需要 | 不需要 | **绝对不要动** | 离线验证通过后直接推 Git |

### 5.2 上线 Cloudflare Worker（云端 / 本地通用）

```bash
git push origin main
gh workflow run deploy-production.yml --ref main
gh run list --workflow=deploy-production.yml --limit 1
# 拿到 run_id 后观察至完成：
gh run watch <run_id> --exit-status
```

### 5.3 增量更新家庭 iStoreOS `edge-console`（`:8789`）

若隧道偶发抖动超时，带重试即可；注意全程不碰 `:8788` 中继且不触发 `--probe`：

```bash
# 1. 同步 tools/edge-builder/src 到路由器（不覆盖 private/ 与 state/）
tar -cf - tools/edge-builder/src tools/edge-builder/policy.example.yaml \
  | ssh -o ConnectTimeout=25 -o ServerAliveInterval=15 istoreos 'tar -xf - -C /mnt/mydisk/edge-builder'

# 2. 重建并重启 edge-console 容器（注意：不碰 :8788 中继）
ssh -o ConnectTimeout=25 -o ServerAliveInterval=15 istoreos '
  set -e
  cd /mnt/mydisk/edge-builder/deploy/edge-builder
  docker compose build edge-console
  docker compose up -d --force-recreate edge-console
  sleep 3
  PASS=$(grep -E "^EDGE_CONSOLE_PASSCODE=" .env | cut -d= -f2-)
  curl -fsS -H "Authorization: Bearer $PASS" http://127.0.0.1:8789/api/status | head -c 400
'
```

> 注意：容器内 `/app/private` 为只读挂载（`:ro`）；如需修改 `private/policy.yaml`，必须在宿主机路径 `/mnt/mydisk/edge-builder/private/policy.yaml` 修改并保持属主 `1000:65534`、权限 `640`。

### 5.4 更新家庭 iStoreOS `upstream-relay`（`:8788`，仅改动中继代码时）

详细步骤与直连检查见 [`docs/private-upstream-relay.md`](private-upstream-relay.md)，并在提交前执行离线回归 `sh test/relay-watch.sh deploy/relay-watch.sh`（已包含在 `npm run verify`）。

若当前环境既无 `gh` 权限也无 `ssh istoreos`，完成本地 `npm run verify` 并提交分支后，直接告知用户需要执行的对应发布命令即可，切勿猜测端口或凭据。

---

## 6. 新环境 5 分钟重建与日常维护检查清单

- [ ] **iStoreOS 端**：
  - [ ] 确认 `mihomo-subscription-relay`（`127.0.0.1:8788`）与 `mihomo-subscription-relay-tunnel` 均处于 `Up` / 健康状态
  - [ ] 确认长期运维 SSH 路由（`ssh://127.0.0.1:22`）与 iStoreOS 公钥可用
  - [ ] 确认 `/mnt/mydisk/edge-builder/deploy/edge-builder/.env` 中已设置：
    - `EDGE_CONSOLE_HOST=127.0.0.1`
    - `EDGE_CONSOLE_PORT=8789`
    - `EDGE_CONSOLE_PASSCODE=<强随机口令，>= 6 位>`
  - [ ] 执行 `sh /mnt/mydisk/edge-builder/deploy/edge-builder/start-console.sh --build`
  - [ ] 本机验证：`curl -fsS http://127.0.0.1:8789/api/health` 返回 `{"ok":true,"authRequired":true}`
- [ ] **Cloudflare 端**：
  - [ ] GitHub Repository Secrets 已配置 `CLOUDFLARE_API_TOKEN`（含 Account 级权限）与 `EDGE_CONSOLE_TOKEN`（与路由器 `.env` 中 `EDGE_CONSOLE_PASSCODE` 一致）
  - [ ] 触发 `.github/workflows/deploy-production.yml` 自动同步 `EDGE_CONSOLE` VPC Service、密钥与生产 Worker
  - [ ] 打开统一订阅中心 → **「节点优选」**标签页验收连通性与发布审批流程
