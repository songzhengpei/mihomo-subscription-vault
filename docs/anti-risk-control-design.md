# 全局防风控架构设计规范（Anti-Risk-Control Design）

本文档沉淀 **统一订阅中心（Cloudflare Worker）** 与 **节点优选引擎（Edge Builder / iStoreOS）** 在面对机场严格个人套餐风控时的完整防御体系、参数基线与迭代审查清单。

> **适用范围**：本规范作用于**全局所有上游机场**（Flower 与 ImmTelecom 及未来新增的任意订阅源），而非仅针对单一机场。

---

## 1. 风险模型与真实教训

机场对个人自用套餐的“异常使用”风控，通常由两大类行为特征触发：

1. **出口与归属异常（地域/IP 维度）**
   - 从海外云厂商/数据中心 IP（如 Cloudflare 边缘节点、海外 VPS）拉取订阅或进行 DoH 校验；
   - 同一账号短时间内从多个不同城市/ASN/代理环路同时建立大量连接。
2. **高频批量探测与并发扫节点（行为维度）**
   - **真实复盘教训**：在早期调试阶段，由于基础缓存 TTL 过短（10～30 分钟）、缺乏全局与按机场维度的持久化冷却锁、以及节点探测间隔较短，28 小时内累计触发了 **12 次全量 `--probe`**（其中 3 小时内连续触发 10 次），每次扫描跨多国/多地区的十余至数十个节点且单节点连续发起 6～8 路外网探测，最终触发个人套餐“异常使用”自动暂停。
   - **客户端放大效应**：若 `proxy-providers` 或多个自动分组（`url-test` / `fallback` / `load-balance`）的健康检查间隔过短（如 `300` 秒），再叠加多终端在线或在管理面板点击“全量测速”，会进一步放大对机场全节点集的并发握手。

---

## 2. 五层纵深防风控体系

```text
[层 5 · 客户端低噪]     底板锚点 + Edge 托管组统一 interval: 3600 + lazy: true
        │
[层 4 · 零探测优先]     改底板/同步规则走 --reuse-verified；查变动走 inspect（均 0 探测）
        │
[层 3 · 双层频率冷却]   Web/API 15 分钟防误触冷却 + 底层全局 24 小时持久化冷却账本
        │
[层 2 · 长效缓存与限速] 全局基础 TTL >= 60m（策略 Flower 6h / IMM 24h）+ 节点随机抖动 + 并发上限
        │
[层 1 · 出口与链路隔离] 订阅与 DoH 强制家庭 relay 中继；探针强制 GID 65534 家宽直连（清零代理变量）
```

### 第 1 层：出口与链路隔离（防海外 IP / 多地异常）
- **严禁任何海外 IP 直连机场（硬红线）**：严禁从任何海外 IP（包括但不限于海外 VPS、海外服务器、云端 Worker 直出、海外代理出口或未隔离本地脚本）直接请求任何机场订阅 URL 或机场私域 DoH URL——**哪怕仅 1 次单节点验证或只读探测也严格禁止**。排查或对比机场订阅默认只读 Vault 缓存与回执元数据；确需实时请求必须经家庭 iStoreOS（`GID 65534` 家宽物理直连）或家庭 `upstream-relay` 容器执行。
- **上游订阅与 DoH 校验**：敏感机场（`flower` / `imm`）的 `fetchMode` 锁定为 `relay`，通过 Cloudflare Workers VPC Service（`UPSTREAM_RELAY`）转发至家庭 iStoreOS 中继容器执行抓取与私域 DoH 校验，避免云端海外出口触碰机场域名。
- **节点探测直连隔离**：`edge-console` 与 `edge-builder` 运行于家庭 iStoreOS 容器，强制校验 `--require-gid 65534`（匹配路由器直连分流规则），并通过 `sanitizeChildEnvironment` 清空所有 `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` 环境变量，杜绝代理套代理与非预期出口。

### 第 2 层：长效缓存、节点节奏与规模上限（防短窗高频扫节点）
- **全局缓存 TTL 底线（≥ 60 分钟）**：[`tools/edge-builder/src/state.ts`](../tools/edge-builder/src/state.ts) 中 `DEFAULT_PROBE_TTL_MS` 统一拉长：
  - `connectivity`：`60 分钟`
  - `google` / `gemini` / `chatgpt`：`60 分钟`
  - `youtube`：`120 分钟`
  - `ipMeta`：`6 小时`
  - 策略层可按机场进一步拉长（`policy.probes.<provider>.cacheTtlHours`）：生产推荐 Flower `6 小时`、IMM `24 小时`。
- **并发与节点间随机抖动（Jitter）**：[`tools/edge-builder/src/mihomo-runner.ts`](../tools/edge-builder/src/mihomo-runner.ts) 两阶段隔离执行（Stage A 测 Flower → Stage B 测 IMM），单节点内所有探针严格串行，节点间强制随机延迟：
  - Flower：并发 `3`，随机间隔 `1500～3000ms`；
  - ImmTelecom：并发 `2`，随机间隔 `5000～8000ms`，单次去重节点上限 `immMaxNodesPerRun <= 20`。
- **可选静默保护模式**：`policy.probes.<provider>.enabled: false` 可在任意机场敏感期将其一键切入 0 连接保护模式，由 [`planner.ts`](../tools/edge-builder/src/planner.ts) 自动沿用 `last-verified.json` 或静态策略白名单节点，不触发熔断也不丢兜底组。

### 第 3 层：双层持久化冷却（防人为连点与频繁重测）
- **15 分钟防误触冷却（控制台/API 层）**：[`tools/edge-builder/src/console-server.ts`](../tools/edge-builder/src/console-server.ts) 在 `POST /api/jobs { action: "probe" }` 强制检查距上次探测是否满 15 分钟，未满直接返回 `429 PROBE_COOLDOWN_ACTIVE`。
- **24 小时持久化冷却（引擎层，覆盖 Flower + IMM）**：[`state/probe-cooldown.json`](../tools/edge-builder/src/state.ts) 持久化记录各机场最近一次真实探测时间与节点数。
  - 当任一机场处于 24 小时冷却期内，`runIsolatedProbes` 自动跳过该阶段（0 连接），沿用已验证/白名单节点；
  - 当 Flower 与 IMM **均处于** 24 小时冷却期内，控制台 `/api/jobs` 直接返回 `429 PROBE_COOLDOWN_ACTIVE`，前端「全量检测」按钮自动置灰并显示剩余冷却时间（[`src/ui/edge.ts`](../src/ui/edge.ts)）。
- **紧急逃生口隔离**：仅在路由器命令行保留 `--force-probe`（全局绕过冷却）与 `--force-imm`（仅绕过 IMM 冷却），**绝不暴露为网页按钮**。

### 第 4 层：零探测操作优先（把日常运维和测速彻底解耦）
- **改宝塔底板 / 改分组命名 / 改 `interval`**：在订阅列表点 `main` 行「更新」（`sync-main`）或在节点优选点「更新规则」（`--reuse-verified`），**0 探测**，不受冷却限制，几秒完成。
- **排查机场节点改名/下线**：点「漂移巡检」（`inspect`），仅做快照静态比对，**0 探测**，不受冷却限制。
- **重新筛选优选节点**：仅在确实需要换线且超过冷却期时，才点「全量检测」（`--probe`）。

### 第 5 层：客户端后台健康检查低噪化
- **Edge 自动托管分组**：路由器 `private/policy.yaml` 中 `healthCheck.intervalSeconds: 3600`、`lazy: true`。
- **宝塔底板非托管锚点**：建议以下 4 处统一设置为 `interval: 3600`（并保持 `lazy: true`）：
  1. `proxy_providers_common` 内的 `health-check.interval`（注意保留外层订阅拉取周期 `interval: 86400`）；
  2. `group_common_urltest`（`type: url-test`）；
  3. `group_common_fallback`（`type: fallback`）；
  4. `group_common_load`（`type: load-balance`）。
- **客户端使用习惯**：避免在 Zashboard / MetaCubeXD 等面板中对整份机场节点（上百节点）频繁点击“一键全部测速”。

---

## 3. 生产参数基线速查表

| 维度 | 参数项 | 代码默认值 | 生产推荐值 | 位置 |
|---|---|---|---|---|
| **全局防误触** | `globalProbeCooldownMs` | `15 min` | `15 min` | `tools/edge-builder/src/console-server.ts` |
| **全局缓存下限** | `DEFAULT_PROBE_TTL_MS` | `60m / 120m / 6h` | `>= 60 min` | `tools/edge-builder/src/state.ts` |
| **Flower 探测** | `enabled` / `cooldownHours` | `true` / `24h` | `true` / `24h` | `policy.yaml` (`probes.flower`) |
| **Flower 缓存/节奏** | `cacheTtlHours` / `concurrency` / `jitter` | `2h` / `3` / `1.5-3s` | `6h` / `3` / `1.5-3s` | `policy.yaml` (`probes.flower`) |
| **IMM 探测** | `enabled` / `cooldownHours` | `true` / `24h` | `true` / `24h` | `policy.yaml` (`probes.imm`) |
| **IMM 缓存/节奏** | `cacheTtlHours` / `concurrency` / `jitter` | `24h` / `2` / `5-8s` | `24h` / `2` / `5-8s` | `policy.yaml` (`probes.imm`) |
| **IMM 规模上限** | `immMaxNodesPerRun` | `14`（上限 `20`） | `20` | `policy.yaml` |
| **自动组健康检查** | `healthCheck.intervalSeconds` | `300` | `3600` | `policy.yaml` & 宝塔底板 |

---

## 4. 后续迭代强制审查清单（Code Review / Agent Checklist）

以后任何涉及本仓库的功能开发、重构或运维脚本变更，合入前必须逐项确认：

- [ ] **是否引入了新的真实外发请求？**（每增加 1 个目标站点，相当于乘以全部候选节点数；必须先评估请求放大倍数）
- [ ] **是否削弱了冷却保护？**（不得降低 15 分钟防误触或绕过 `probe-cooldown.json` 24 小时冷却）
- [ ] **是否缩短了缓存 TTL？**（任何探针默认 TTL 不得低于 60 分钟）
- [ ] **是否增加了并发或移除了节点间随机抖动？**（Flower 并发 ≤ 3、IMM 并发 ≤ 2，必须保留 jitter）
- [ ] **是否破坏了出口隔离或触发任何海外 IP 直连？**（严禁从任何海外 IP——含海外 VPS、海外服务器、云端 Worker 直出、海外代理出口或未隔离本地脚本——直接请求机场订阅 URL 或机场私域 DoH URL，哪怕仅 1 次只读探测也不允许；订阅拉取与 DoH 是否仍走家庭中继？探针是否仍校验 `GID 65534` 家宽直连且清空代理环境变量？）
- [ ] **日常无探测路径是否保持 0 探测？**（更新规则、同步底板、漂移巡检不得意外触发 `--probe`）
- [ ] **测试是否完全离线？**（单元测试与 CI 严禁连接真实机场订阅或真实代理节点）
