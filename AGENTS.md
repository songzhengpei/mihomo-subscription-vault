# AGENTS.md — 仓库工程规范与全局防风控红线

本文件为所有在本仓库协作的 AI Agent 与开发者提供强制约束。凡涉及订阅拉取、中继、节点探测、规则生成、前端触发按钮或定时任务的修改，**必须严格遵守以下红线**。

---

## 1. 公开仓库安全与零泄漏红线

- 本仓库为公开仓库，**严禁**在代码、文档、测试、日志或提交记录中写入：
  - 真实域名、机场订阅 URL、节点服务器地址/IP、个人账号/服务编号；
  - Cloudflare Account ID / Tunnel ID / R2 桶名、API Token、管理口令、`EDGE_CONSOLE_TOKEN`、SSH 私钥；
  - `private/` 目录下的真实策略或快照文件。
- 所有文档与示例配置统一使用占位符（如 `example.invalid`、`<YOUR_DOMAIN>`）。

---

## 2. 全局机场防风控强制准则（最高优先级）

> 完整设计、参数基线与审查清单见 [`docs/anti-risk-control-design.md`](docs/anti-risk-control-design.md)。  
> **核心原则：防风控规则作用于全局所有上游机场（Flower 与 ImmTelecom 一视同仁），禁止只保护单一机场。**

### 2.1 出口与链路隔离
1. **禁止海外云端 IP 直连敏感机场**：上游订阅拉取与 `imm` 私域 DoH 校验必须走家庭中继（`fetchMode: "relay"` + `UPSTREAM_RELAY`）。
2. **探针必须家宽直连**：`edge-builder` 探测与控制台服务必须运行在家庭网络（iStoreOS）且校验直连进程 GID（`--require-gid 65534`），子进程环境清除所有代理变量，防止代理环路或跨区出口。

### 2.2 频率与双层冷却（严禁绕过或削弱）
1. **全局 15 分钟防误触冷却**：控制台 `POST /api/jobs { action: "probe" }` 必须保持至少 15 分钟的全局防连点冷却（返回 `429 PROBE_COOLDOWN_ACTIVE`）。
2. **全局 24 小时持久化冷却**：Flower 与 ImmTelecom 均接入 `state/probe-cooldown.json` 持久化冷却账本（生产默认均 `24` 小时）。冷却期内自动跳过对应机场的真实探测（0 连接），沿用已验证或白名单节点。
3. **禁止在前端暴露强制绕过按钮**：`--force-probe` / `--force-imm` 仅限路由器命令行极端应急使用，不得做成网页一键按钮。
4. **开发与调试禁令**：
   - 调试代码、修改模板、调整分组命名或发版验证时，**严禁反复对真实机场执行 `--probe` 或高频拉取订阅**；
   - 必须优先使用离线单元测试（mock）、`--from-cache`、`--reuse-verified`（0 探测）或 `inspect`（0 探测漂移巡检）。

### 2.3 缓存、并发、节奏与规模底线
1. **全局缓存 TTL ≥ 60 分钟**：[`DEFAULT_PROBE_TTL_MS`](tools/edge-builder/src/state.ts) 中任何探针类型的默认 TTL 均不得低于 **60 分钟**（当前基线：`connectivity`/`google`/`gemini`/`chatgpt` 60 分钟、`youtube` 120 分钟、`ipMeta` 6 小时；策略层生产配置 Flower `6h`、IMM `24h`）。
2. **必须保留节点间随机抖动（Jitter）与并发上限**：
   - Flower：并发 `≤ 3`，节点间随机间隔 `1500～3000ms`；
   - ImmTelecom：并发 `≤ 2`，节点间随机间隔 `5000～8000ms`，单次探测上限 `immMaxNodesPerRun ≤ 20`；
   - 单节点内部的多套探测必须严格串行，不得对同一节点并发狂发多路请求。
3. **默认禁开未审批探针**：`probes.claude.enabled` 必须保持 `false`（0 请求）；新增任何外发探测目标前必须评估单节点请求放大倍数与风控风险。

### 2.4 客户端后台低噪与零探测优先
1. **客户端健康检查低频化**：Edge 托管自动分组（`healthCheck.intervalSeconds`）及底板 `proxy_providers_common` / `url-test` / `fallback` / `load-balance` 锚点统一推荐 **`interval: 3600`**（1 小时）+ `lazy: true`。
2. **日常操作零探测优先**：
   - 仅改底板规则、策略命名或同步最新模板 → 一律走 `--reuse-verified`（订阅列表 `main` 行「更新」或节点优选「更新规则」），**0 探测**；
   - 检查机场节点是否改名或删除 → 使用 `inspect`（「漂移巡检」），**0 探测**；
   - 严禁把“套用底板/更新规则”做成会顺带触发 `--probe` 的流程。

---

## 3. 代码修改与验证标准

任何修改提交前，在仓库根目录执行离线验证（禁止在测试中访问真实机场或外网）：

```bash
npm run typecheck
npx tsc -p tools/edge-builder/tsconfig.json --noEmit
npm test
npx vitest run --config tools/edge-builder/vitest.config.ts
```

---

## 4. 关键文档索引

- 全局防风控架构与代码审查清单：[`docs/anti-risk-control-design.md`](docs/anti-risk-control-design.md)
- 远程自动化部署与 iStoreOS 运维手册：[`docs/ops-remote-deploy-runbook.md`](docs/ops-remote-deploy-runbook.md)
- Edge Builder 架构设计：[`docs/edge-builder-plan.md`](docs/edge-builder-plan.md)
- 家庭私域上游中继设计：[`docs/private-upstream-relay.md`](docs/private-upstream-relay.md)
