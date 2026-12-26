# 文档总索引（Documentation Index）

本索引把仓库内所有文档按**现行有效**与**历史归档**分层整理，方便人类开发者与 AI Agent 几秒内直达所需资料，避免误读过时方案。

---

## 一、AI Agent 与运维核心必读（现行最高优先级）

| 文档 | 适用场景 |
| --- | --- |
| [`AGENTS.md`](../AGENTS.md) | **第一入口**：三端运行时拓扑、**变更→部署决策矩阵**（改了什么该部署哪里、要不要碰中继）、云端/本地环境自检与发布命令、代码速查表、安全与防风控红线 |
| [`docs/anti-risk-control-design.md`](anti-risk-control-design.md) | **防风控总规范**：五层纵深防御架构、全局参数基线（Flower + IMM 24h 冷却 / 15m 防误触 / ≥60m 缓存 / 节点间隔 / 3600s 健康检查）及 7 条代码审查红线 |
| [`docs/ops-remote-deploy-runbook.md`](ops-remote-deploy-runbook.md) | **三端远程运维手册**：iStoreOS 持久化 SSH（CF Tunnel）、端口规划（`:8788` 中继 / `:8789` Edge Console）、Watchtower 防冲突、GitHub Actions 零泄漏上线 CF Worker 踩坑记录 |
| [`docs/maintenance.md`](maintenance.md) | **源码维护指南**：按功能定位源码与测试、Worker 存储/派生/聚合内部机制、离线预览与提交前检查 |

---

## 二、子系统部署与技术参考（现行有效）

| 文档 | 适用场景 |
| --- | --- |
| [`docs/deployment.md`](deployment.md) | Cloudflare Worker 首次部署、自定义域名、主密钥与实例升级 |
| [`docs/private-upstream-relay.md`](private-upstream-relay.md) | 家庭 iStoreOS 上游中继（`:8788`）、直连 GID 65534 与隧道自愈脚本 `relay-watch.sh` |
| [`tools/edge-builder/README.md`](../tools/edge-builder/README.md) | Edge Builder CLI 命令（`run` / `publish` / `inspect` / `serve`）、目录结构与离线排障 |
| [`docs/edge-builder-plan.md`](edge-builder-plan.md) | Edge 01 / 02 / 03 分层优选策略、四态探针模型、熔断与迟滞设计原理 |
| [`docs/vault-recovery.md`](vault-recovery.md) | 整桶 R2 备份、快照与实例迁移恢复 |
| [`SECURITY.md`](../SECURITY.md) | 凭据加密、鉴权与公开仓库安全边界 |

---

## 三、用户手册与兼容说明（现行有效）

| 文档 | 适用场景 |
| --- | --- |
| [`README.md`](../README.md) | 项目简介、本地离线预览与快速开始 |
| [`docs/usage.md`](usage.md) | 日常添加/更换订阅、上传文件、回滚、`main` 聚合与 Mihomo 配置示例 |
| [`docs/shadowrocket.md`](shadowrocket.md) | Shadowrocket（小火箭）扫码导入、URI 协议支持与跳过原因说明 |
| [`docs/subscription-format-support.md`](subscription-format-support.md) | 支持的订阅输入格式（YAML / URI / SIP008 等）与转换规则 |
| [`docs/upstream-fetch-compatibility.md`](upstream-fetch-compatibility.md) | 上游订阅拉取策略（直连 / 浏览器 / 家庭中继）兼容性说明 |
| [`docs/subscription-compatibility-validation.md`](subscription-compatibility-validation.md) | 客户端兼容性验收记录与回归清单 |

---

## 四、历史方案与废弃归档（仅供参考，切勿当作现行规范）

以下文档保留用于追溯历史设计背景，**日常开发与运维不需要阅读**：

- [`docs/archive/unified-subscription-backup-plan.md`](archive/unified-subscription-backup-plan.md) — 早期 SlClash 统一订阅备份与交换方案设计稿
- [`docs/archive/llm-credential-vault-plan.md`](archive/llm-credential-vault-plan.md) — 早期大模型 API 密钥保管功能设计稿
- [`docs/archive/vps-relay-legacy.md`](archive/vps-relay-legacy.md) — 已淘汰的旧版 VPS / Tailscale 中继方案（现行方案见 [`docs/private-upstream-relay.md`](private-upstream-relay.md)）
