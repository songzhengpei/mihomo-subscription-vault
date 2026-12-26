# AGENTS.md — AI Agent 极速入口、环境运维与全局防风控红线

本文件是所有 **云端 Agent** 与 **本地 Agent** 接手本仓库时的第一阅读入口。读完本页即可完成：**① 秒懂三端架构与代码定位 ② 明确改了什么该部署哪里（无需反复问用户要不要上线、要不要更新中继）③ 严格遵守安全与全局防风控红线**。

---

## 1. 一图读懂三端运行时拓扑

本仓库同时承载 **3 个独立运行时组件**（外加一套自动化部署工作流），共用同一套 Git 仓库，但**各自独立发布、互不误伤**：

```text
浏览器 / Clash / Mihomo / Shadowrocket 客户端
   │  HTTPS
   ▼
[组件 1] Cloudflare Worker（统一订阅中心）
   • 源码：src/ + wrangler.* + scripts/deploy-production-ci.mjs
   • 职责：固定订阅链接 (/config, /provider, /sr/sub)、R2 存储、/admin 管理页（含「节点优选」Tab）
   • 私有 VPC 绑定：
       ├─ UPSTREAM_RELAY ──▶ iStoreOS 127.0.0.1:8788（组件 2）
       └─ EDGE_CONSOLE   ──▶ iStoreOS 127.0.0.1:8789（组件 3）
   ▼
家庭 iStoreOS 路由器（同一条 cloudflared 隧道，network_mode: host，零公网入站端口）
   ├─ [组件 2] mihomo-subscription-relay  (127.0.0.1:8788, GID 65534)
   │    • 源码：scripts/upstream-relay.mjs + deploy/vps-relay/（历史目录名，实际即家庭中继镜像）
   │    • 职责：家宽出口拉取敏感机场订阅 + 私域 DoH 校验
   └─ [组件 3] edge-console / Edge Builder (127.0.0.1:8789, GID 65534)
        • 源码：tools/edge-builder/src/ + deploy/edge-builder/
        • 职责：隔离 Mihomo 节点优选、规则生成、离线校验、CAS 安全发布到 Worker `main`
        • 路由器目录：/mnt/mydisk/edge-builder/{tools,deploy,private,state}
```

> **重要边界**：Edge 托管分组变更只改 `main` 主配置中的 `Edge 01 / 02 / 03` 托管组，**不影响 Shadowrocket（小火箭）派生输出**；`private/main.source.yaml`（宝塔托管底板）为唯一底板原稿，严禁从 Worker 下载已展开的 `profile.yaml` 反写底板。

---

## 2. 变更 → 部署决策矩阵（不用再问“要不要上线 / 要不要更新中继”）

修改代码后，**直接按改动文件路径对照下表执行部署**，没涉及的组件不要乱动：

| 本次改动路径 | Cloudflare Worker（线上订阅中心） | iStoreOS `edge-console`（`:8789`） | iStoreOS `upstream-relay`（`:8788`） | 额外动作 / 禁忌 |
| --- | :---: | :---: | :---: | --- |
| `src/`（API、渲染、`/admin` 前端 UI、`wrangler.*`） | **需要上线** | 不需要 | **绝对不要动** | 推 `main` 后触发 `deploy-production.yml` |
| `tools/edge-builder/src/` 或 `deploy/edge-builder/` | 不需要（除非同时改了 `src/`） | **需要重建** | **绝对不要动** | 同步代码到路由器重建容器 + **只读** `/api/status` 验活 |
| `scripts/upstream-relay.mjs` 或 `deploy/*relay*` | 不需要 | 不需要 | **需要更新** | 仅此场景才更新中继，完成后验 `/health` |
| 路由器 `private/policy.yaml`（分组命名、`interval`、阈值） | 不需要 | 不需要重建（实时读取） | **绝对不要动** | 如需同步线上 `main`，只走零探测 `--reuse-verified`（或 `main` 行「更新」），**严禁 `--probe`** |
| `docs/`、`AGENTS.md`、纯 `test/` 改动 | 不需要 | 不需要 | **绝对不要动** | 离线测试通过后直接推 Git |

> **一句话原则**：
> - 改了 `src/` → 上线 CF Worker；
> - 改了 `tools/edge-builder/` → 更新 iStoreOS `edge-console`；
> - 没改 `upstream-relay.mjs` / 中继脚本 → **永远不要重启或更新中继**；
> - 改代码或上线验证期间 → **永远不要顺手执行真实 `--probe` 或拉取真实机场订阅**。

---

## 3. 云端 Agent & 本地 Agent 环境运维手册

无论是云端 Agent（如远程容器/Devbox）还是本地 Agent，开始部署前先用 **3 秒自检** 判断当前环境拥有哪些直连能力：

```bash
# 1. 检查能否触发 GitHub Actions 上线 Cloudflare Worker
gh auth status

# 2. 检查是否已打通家庭 iStoreOS 持久化 SSH（走 cloudflared access ssh）
ssh -o ConnectTimeout=10 istoreos 'echo istoreos_ok'

# 3. （仅本地环境可选）检查本地是否配置了 wrangler
npx wrangler whoami 2>/dev/null || true
```

### 3.1 上线 Cloudflare Worker（云端/本地通用，推荐）
本项目已配置零泄漏自动发版工作流 `.github/workflows/deploy-production.yml`（由 `scripts/deploy-production-ci.mjs` 驱动，自动遮罩隐私 ID）：

```bash
git push origin main
gh workflow run deploy-production.yml --ref main
gh run list --workflow=deploy-production.yml --limit 1
# 拿到 run_id 后观察至完成：
gh run watch <run_id> --exit-status
```

### 3.2 更新家庭 iStoreOS `edge-console`（`:8789`）
路由器通过持久化 SSH 别名 `istoreos` 长期维护（配置细节见 [`docs/ops-remote-deploy-runbook.md`](docs/ops-remote-deploy-runbook.md)）。若隧道偶发抖动超时，带重试即可：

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

### 3.3 更新家庭 iStoreOS `upstream-relay`（`:8788`，仅改动中继代码时）
详细步骤与直连检查见 [`docs/private-upstream-relay.md`](docs/private-upstream-relay.md)，并在提交前执行离线回归 `sh test/relay-watch.sh deploy/relay-watch.sh`。

### 3.4 环境缺失时的处理
如果当前 Agent 既没有 `gh` 权限也没有 `ssh istoreos`，**不要瞎猜端口或凭据**：完成本地离线验证并提交分支后，明确告诉用户需要执行上面哪一段发布命令，或引导其参考 [`docs/ops-remote-deploy-runbook.md`](docs/ops-remote-deploy-runbook.md) 配好通道。

---

## 4. 代码目录极速定位地图

详细模块说明见 [`docs/maintenance.md`](docs/maintenance.md) 与文档总索引 [`docs/INDEX.md`](docs/INDEX.md)。

| 你要改什么 | 直接看这里 | 对应离线测试 |
| --- | --- | --- |
| Worker 路由入口与 `/admin` 管理 API | `src/index.ts`, `src/routes/api.ts`, `src/routes/edge-api.ts` | `test/integration.test.ts`, `test/edge-api.test.ts` |
| `/admin` 前端页面与「节点优选」Tab | `src/ui/admin-html.ts`, `src/ui/workspace.ts`, `src/ui/workspace-client.ts`, `src/ui/edge.ts`, `src/ui/styles.ts` | `test/admin-html.test.ts`, `test/modal-interactions.test.ts` |
| 订阅抓取、校验、存储、派生与 DoH | `src/services/{updater,validator,storage,airport-dns,imm-main-sync,derived-sync}.ts` | `test/validator.test.ts`, `test/airport-dns.test.ts`, `test/derived-sync.test.ts` |
| 小火箭（Shadowrocket）派生输出 | `src/routes/shadowrocket.ts`, `src/services/shadowrocket-*.ts` | `test/shadowrocket-*.test.ts` |
| Edge Builder 策略、规划、补丁与校验 | `tools/edge-builder/src/{policy,inputs,planner,yaml-patcher,validator,reporter}.ts` | `tools/edge-builder/test/{policy,planner,yaml-patcher,validator}.test.ts` |
| Edge Builder 探针、冷却账本、发布与控制台 | `tools/edge-builder/src/{mihomo-runner,state,publisher,cli,console-server,diagnosis}.ts` | `tools/edge-builder/test/{state,mock-e2e,vault-publish,console}.test.ts` |
| 家庭上游中继（`:8788`）与守护脚本 | `scripts/upstream-relay.mjs`, `deploy/vps-relay/`, `deploy/*relay*.sh` | `test/upstream-relay.test.ts`, `test/istoreos-relay.test.ts`, `test/relay-watch.sh` |
| 生产自动部署脚本与工作流 | `.github/workflows/deploy-production.yml`, `scripts/deploy-production-ci.mjs` | `test/deployment-config.test.ts` |

---

## 5. 公开仓库安全与零泄漏红线

- 本仓库为公开仓库，**严禁**在代码、文档、测试、日志或提交记录中写入：
  - 真实域名、机场订阅 URL、节点服务器地址/IP、个人账号/服务编号；
  - Cloudflare Account ID / Tunnel ID / R2 桶名、API Token、管理口令、`EDGE_CONSOLE_TOKEN`、SSH 私钥；
  - `private/` 目录下的真实策略或快照文件。
- 所有示例统一使用占位符（如 `example.invalid`、`<YOUR_DOMAIN>`）。

---

## 6. 全局机场防风控强制准则（最高优先级）

> 完整架构、参数基线与 7 条审查清单见 [`docs/anti-risk-control-design.md`](docs/anti-risk-control-design.md)。  
> **核心原则：防风控规则作用于全局所有上游机场（Flower 与 ImmTelecom 一视同仁），禁止只保护单一机场。**

1. **出口隔离**：敏感机场订阅与 `imm` 私域 DoH 强制走家庭中继（`fetchMode: "relay"`）；探针强制跑在家庭 iStoreOS 且校验 `--require-gid 65534`、清空代理环境变量。
2. **双层冷却（严禁绕过或削弱）**：
   - 控制台 `POST /api/jobs { action: "probe" }` 保持全局 **15 分钟防误触冷却**（`429 PROBE_COOLDOWN_ACTIVE`）；
   - Flower 与 ImmTelecom 均接入 `state/probe-cooldown.json` **24 小时持久化冷却**；
   - `--force-probe` / `--force-imm` 仅限路由器命令行应急使用，**严禁做成网页按钮**；
   - 调试、改模板、发版验证时**严禁对真实机场反复 `--probe` 或高频拉取订阅**。
3. **缓存、并发与节奏底线**：
   - [`DEFAULT_PROBE_TTL_MS`](tools/edge-builder/src/state.ts) 任何探针默认 TTL **不得低于 60 分钟**（策略层生产配置 Flower `6h`、IMM `24h`）；
   - 保留并发上限与节点间随机抖动（Flower 并发 `≤ 3`、间隔 `1500～3000ms`；IMM 并发 `≤ 2`、间隔 `5000～8000ms`、单次 `≤ 20` 节点）；单节点内探针严格串行；
   - `probes.claude.enabled` 保持 `false`（0 请求）。
4. **零探测优先 & 客户端低噪**：
   - 改底板/改分组名/同步规则一律走 `--reuse-verified`（订阅列表 `main` 行「更新」或「更新规则」，0 探测）；查节点变动走 `inspect`（0 探测）；
   - Edge 自动分组与底板锚点统一推荐 `interval: 3600` + `lazy: true`。

---

## 7. 提交前离线验证清单

任何代码修改提交前，在仓库根目录执行（全部 100% 离线，不访问真实机场或外网）：

```bash
npm run typecheck
npx tsc -p tools/edge-builder/tsconfig.json --noEmit
npm test
npx vitest run --config tools/edge-builder/vitest.config.ts
```

如修改了中继守护脚本，再加跑：
```bash
sh test/relay-watch.sh deploy/relay-watch.sh
```
