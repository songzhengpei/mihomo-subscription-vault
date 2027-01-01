# AGENTS.md — 仓库协作边界与发布决策

> 类型、格式、全量单测与防风控硬底线（`DEFAULT_PROBE_TTL_MS >= 60m`、并发/上限、24h/15m 冷却、禁网页暴露 `--force-probe`/`--force-imm`、`claude.enabled=false`）已由 `npm run verify` 与 CI 锁死；本文件仅保留机器无法判定的红线、发布决策与按需文档索引。

## 变更 → 部署决策矩阵

| 改动路径 | CF Worker | iStoreOS `edge-console` (`:8789`) | iStoreOS `upstream-relay` (`:8788`) | 备注 |
| --- | :---: | :---: | :---: | --- |
| `src/`、`wrangler.*` | 发布 | 不动 | **严禁触碰** | 推 `main` 后跑 `deploy-production.yml` |
| `tools/edge-builder/src/`、`deploy/edge-builder/` | 不动 | 重建 | **严禁触碰** | 同步代码重建并只读验 `/api/status` |
| `scripts/upstream-relay.mjs`、`deploy/*relay*` | 不动 | 不动 | 更新 | 仅此场景可动中继，完后验 `/health` |
| 路由器 `private/policy.yaml` | 不动 | 不重建 | **严禁触碰** | 实时读取；同步 `main` 仅走 `--reuse-verified` |
| `docs/`、`AGENTS.md`、纯 `test/` | 不动 | 不动 | **严禁触碰** | `npm run verify` 通过后直接提交 |

## 不可自动化红线

- **公开仓零泄漏**：代码、文档、测试、日志、Commit 与 PR **严禁**写入真实域名、VPS/Tailscale IP、机场订阅 URL、节点地址、账号/Tunnel/R2 ID、Token、口令、私钥或 `private/` 真实内容；示例统一用 `.example.invalid` / `<PLACEHOLDER>`。
- **不误伤生产中继**：未改 `scripts/upstream-relay.mjs` 或 `deploy/*relay*` 时，**严禁**重启、重建或触碰 `:8788` 中继服务。
- **禁止顺手实测机场**：开发、改模板、发版或验证期间，**严禁**执行真实 `--probe`、触发实时机场订阅抓取或触碰线上路由器 `:8788`/`:8789`；日常更新底板/规则一律零探测 `--reuse-verified` 或 `inspect`。
- **严禁任何海外 IP 直连机场**：严禁从任何海外 IP（包括但不限于海外 VPS、海外服务器、云端 Worker 直出、海外代理出口或未隔离本地脚本）直接请求任何机场订阅 URL 或机场私域 DoH URL——**哪怕仅 1 次单节点验证或只读探测也严格禁止**；排查或对比订阅默认只读 Vault 缓存与回执元数据，确需实时请求必须经家庭 iStoreOS（`GID 65534` 家宽物理直连）或家庭 `upstream-relay` 容器执行。
- **边界不可逆写**：Edge 托管分组仅影响 `main` 的 `Edge 01/02/03`（不影响 Shadowrocket 派生）；`private/main.source.yaml` 为唯一底板原稿，严禁用 Worker 已展开的 `profile.yaml` 反写；`--force-probe`/`--force-imm` 仅限路由器 CLI 应急，严禁接入网页/API。

## 按任务按需阅读（勿全量预读）

- 远程环境自检、SSH 通道、Worker / `edge-console` 增量发布命令：[`docs/ops-remote-deploy-runbook.md`](docs/ops-remote-deploy-runbook.md)
- 全局防风控五层架构、生产参数基线与 7 条审查清单：[`docs/anti-risk-control-design.md`](docs/anti-risk-control-design.md)
- 源码/测试模块定位、Worker 派生存储与离线预览：[`docs/maintenance.md`](docs/maintenance.md)
- 上游中继（`:8788`）运维与自愈：[`docs/private-upstream-relay.md`](docs/private-upstream-relay.md)
- 全部现行与归档文档导航：[`docs/INDEX.md`](docs/INDEX.md)

## 提交前统一离线验证

本地与 `.github/workflows/ci.yml` 共用同一 100% 离线门禁（不访问真实机场或外网）：

```bash
npm run verify
```
