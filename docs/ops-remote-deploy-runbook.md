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

## 2. 远程 Agent / 运维通过临时 SSH 接入 iStoreOS 的标准流程

不要把家里路由器的 root 密码、个人 SSH 私钥或公网 22 端口交给云端。正确做法是**复用现有的 `cloudflared` 隧道开一条用完即删的临时 SSH 路由 + 临时公钥授权**：

### 2.1 授权端（iStoreOS Dropbear 踩坑）

- **踩坑点 3（OpenWrt / iStoreOS 用的是 Dropbear，不是 OpenSSH）**：
  - SSH 公钥文件位置是 `/etc/dropbear/authorized_keys`，而不是 `~/.ssh/authorized_keys`。
  - 最省事的方式：在 iStoreOS 网页后台打开 **系统 → 管理权 → SSH 密钥**，直接粘贴**临时生成的 `ssh-ed25519` 公钥**并保存，系统会自动写入正确位置与权限。

### 2.2 隧道端（Cloudflare Zero Trust 新版界面字段变化）

- **踩坑点 4（新版 Zero Trust 界面合并了 Type 与 URL）**：
  1. 进入 Cloudflare Zero Trust → **Networks → Tunnels** → 点进正在运行的隧道（如 `mihomo-subscription-relay`）。
  2. 点击左下角 **`+ 添加路由`**（或顶部 **`路由`** 标签页）→ 选择 **添加已发布应用程序（Public Hostname）**。
  3. 填写方式：
     - **子域名**：填一个临时前缀，例如 `ssh-home`
     - **域**：选择托管在当前 Cloudflare 账号下的域名（如 `<your-domain>`）
     - **路径（optional）**：**留空**
     - **Service URL**：新版没有单独的 Type 下拉框，必须直接填写带协议的完整值 **`ssh://127.0.0.1:22`**
     - **其他应用程序设置**：保持默认即可，点击保存。
  4. 如需长期保留，建议套一层 Cloudflare Access Service Token；如仅用于一次性部署，**部署验收后立刻删除该路由即可**。

### 2.3 客户端连接（跨国链路超时踩坑）

- **踩坑点 5（跨国经过 Cloudflare Tunnel 首次 SSH 握手易在 10 秒内超时）**：
  - 远端云主机经 Cloudflare Edge 回连国内家庭宽带时，初次 `cloudflared access ssh` 握手与密钥交换可能需要 15–25 秒，默认的短超时会误判卡死。
  - 在 `~/.ssh/config` 中统一配置合理超时与心跳：
    ```sshconfig
    Host istoreos
      HostName ssh-home.<your-domain>
      User root
      IdentityFile ~/.ssh/<temp-ed25519-key>
      IdentitiesOnly yes
      StrictHostKeyChecking accept-new
      BatchMode yes
      ConnectTimeout 30
      ServerAliveInterval 30
      ServerAliveCountMax 6
      ProxyCommand /path/to/cloudflared access ssh --hostname %h
    ```
  - 首次 `known_hosts` 写入后，常规命令通常可在数秒内稳定返回。

### 2.4 用完必做的安全清理（30 秒收尾）

1. Cloudflare Zero Trust → 隧道的 **路由** 页面 → 删除 `ssh-home.<your-domain>` 路由。
2. iStoreOS 后台 → **系统 → 管理权 → SSH 密钥** → 删除那一行临时公钥并保存。
3. 云端临时会话中销毁临时私钥（如仍活跃）。

---

## 3. Cloudflare 生产部署与公开仓库安全要点

### 3.1 移动端传 Token 的正确渠道

- **踩坑点 6（手机端可能不渲染内嵌凭证卡片）**：
  - 无论在何种客户端，**永远不要把 Cloudflare API Token 直接粘贴到聊天消息里**。
  - 通用且永久有效的做法：直接打开 GitHub 仓库的 Actions Secrets 页面：
    `https://github.com/<owner>/<repo>/settings/secrets/actions`
  - 新建 Repository Secret：`CLOUDFLARE_API_TOKEN`。
- 创建 Token 入口：`https://dash.cloudflare.com/profile/api-tokens`
  - 所需最小权限：
    - `Account → Workers Scripts: Edit`
    - `Account → Workers R2 Storage: Read`
    - `Account → Cloudflare Tunnel: Read`
    - `Account → Workers VPC: Edit`（用于创建/查询 `EDGE_CONSOLE` VPC Service）
    - `Zone → Workers Routes: Edit`

### 3.2 公开仓库（Public Repository）的 CI/CD 红线

如果仓库是 **Public 公开仓库**，GitHub Actions 日志对所有人可见，自动化发布必须遵守：

1. **绝不对 `pull_request` 暴露 Secrets**：发布 workflow 只能由 `push` 到 `main` 或仓库所有者手动 `workflow_dispatch` 触发。
2. **禁止日志泄露生产标识**：不要把真实 R2 桶名、`UPSTREAM_RELAY` / `EDGE_CONSOLE` 的 `service_id`、自定义域名或 `wrangler.production.jsonc` 全文打印到标准输出。
3. **动态读取生产绑定避免手抄配置**：发布脚本可在运行器内存中调用 Cloudflare API 读取现有生产 Worker 的绑定列表（保留原 R2 桶与 `UPSTREAM_RELAY`），按需合并新的 `EDGE_CONSOLE` 绑定后生成临时配置并执行 `npx wrangler deploy`，跑完即销毁临时文件。

---

## 4. Worker 代理长耗时操作防超时

- **踩坑点 7（`publish` 同步执行易触发 Worker / VPC 超时）**：
  - `edge-builder publish --run <runId>` 需要上传主配置、触发 `imm-main-sync` 并做读回验收，整个链路可能超过 10 秒。
  - **解法**：
    - `edge-console` 的 `POST /api/runs/:runId/publish?async=1` 立即返回 `202 Accepted` 并在后台执行发布与读回验收；
    - Worker 的 `/api/edge/runs/:runId/publish` 固定使用异步模式；
    - 统一订阅中心前端通过轮询 `/api/edge/status` 实时展示发布耗时与结果，完成后自动失效订阅列表缓存。

---

## 5. 新环境 5 分钟重建检查清单

- [ ] **iStoreOS 端**：
  - [ ] 确认 `mihomo-subscription-relay`（`127.0.0.1:8788`）与 `mihomo-subscription-relay-tunnel` 均处于 `Up` / 健康状态
  - [ ] 确认 `/mnt/mydisk/edge-builder/deploy/edge-builder/.env` 中已设置：
    - `EDGE_CONSOLE_HOST=127.0.0.1`
    - `EDGE_CONSOLE_PORT=8789`
    - `EDGE_CONSOLE_PASSCODE=<强随机口令，>= 6 位>`
  - [ ] 执行 `sh /mnt/mydisk/edge-builder/deploy/edge-builder/start-console.sh --build`
  - [ ] 本机验证：`curl -fsS http://127.0.0.1:8789/api/health` 返回 `{"ok":true,"authRequired":true}`
- [ ] **Cloudflare 端**：
  - [ ] 复用现有隧道 ID 创建 Workers VPC Service（目标 `127.0.0.1:8789`），绑定为 `EDGE_CONSOLE`
  - [ ] 在 Worker 生产 Secrets 中写入 `EDGE_CONSOLE_TOKEN`（与路由器 `.env` 中 `EDGE_CONSOLE_PASSCODE` 完全一致）
  - [ ] 部署最新代码并打开统一订阅中心 → **「节点优选」**标签页验收连通性与发布审批流程
- [ ] **安全收尾**：
  - [ ] 如开启过临时 SSH 路由，确认已从 Cloudflare Tunnel 删除路由并从 iStoreOS 删除临时公钥
