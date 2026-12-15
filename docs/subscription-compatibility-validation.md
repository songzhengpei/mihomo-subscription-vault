# 订阅兼容性验收记录

## 2026-12-15 后端稳定版

### 生产只读验收

- 在部署前后请求三个完整配置、两个普通 Provider、独立主配置及 main 引用的版本化 Imm 快照。七个入口均返回 200，响应正文的 SHA-256、长度和条件 HEAD 状态与基线相同。未轮换订阅令牌，未修改代理、DNS 监听或管理接口配置。
- 使用 Mihomo v1.19.33 在隔离目录执行 `-t`，通过且无警告。30 个策略组没有循环引用。两个分订阅的 108 和 90 个节点与原始 hosts 映射后的入口、TLS 身份一致。验收未逐个连接节点。
- 对三条生产配置发送 `Accept: application/vnd.mihomo-unified-backup+zip; version=1`，将响应在内存中交给 `parseUnifiedImport`。全部通过，main 包含两个依赖。未向生产桶回灌。
- 家庭设备使用独立密钥经 Worker → VPC → 隧道 → Relay 探测成功，未认证访问返回 404。已观察到 cron 定时执行。断线、冷却、连续失败上限和恢复使用模拟 Docker 验证，没有人为中断线上隧道。

### 同步与性能

同一生产快照在云端预演两次，读取真实 R2，验证记录只写入临时内存。首次同步 4582 ms，其中 DNS 4332 ms。第二次复用有效验证记录，同步 275 ms。两次结果均为 `unchanged`。这是同一份内容的单组测量，不能推算机场下载速度或长期分位数。结果变化或超过 10 分钟后仍会重新验证。

### 回归方法

1. 执行 `npm run typecheck`、`npm run format:check`、`npm test` 和生产配置的 Wrangler dry-run。本轮 24 个文件、726 项通过，21 项既有用例跳过。
2. 在 SlClash 目录执行 `flutter test --no-pub test/services/backup test/services/unified_backup_export`，69 项通过。再用 `pwsh -File scripts/test-slclash.ps1 -Client <SlClash目录>` 执行跨项目 ZIP 往返。两轮 Worker 各通过 12 项，Flutter 导出、恢复和再次导出通过。覆盖本地数据库和模拟缓存，不包含真机与真实 WebDAV 覆盖恢复。
3. 执行 `sh test/relay-watch.sh deploy/relay-watch.sh`。使用生产探测时遵循[家庭部署手册](private-upstream-relay.md#隧道自动恢复)，不要在命令行或日志里输出凭据。

## 2026-12-14 家庭直连与双向备份

- 生产 Worker 已发布。管理页返回 200，包含新增和编辑的文件入口。未认证的列表与上传请求返回 401，错误的配置和 Provider 下载凭据返回 403。
- iStoreOS 上仅运行本项目的 Relay 和 cloudflared，监听 IPv4 回环，Tunnel 使用 QUIC。VPC 目标由 localhost 改为固定 IPv4，消除对未监听 IPv6 回环的尝试。确认 Docker 启用自启动并单独验证两个容器重启后重连。
- 通过真实远程 VPC 绑定，搭配隔离的本地 R2 模拟桶，用合成的单节点订阅验证私有中继下载、上传替换、ZIP 导出及回导，再通过同一固定链接读取在线更新。分别在停用 VPS、重启家庭容器及移除 VPS 部署后通过。没有写入生产订阅或测试真实机场授权窗口。
- Worker 23 个测试文件共 720 项通过，21 项既有用例跳过。SlClash 备份测试 69 项通过。两组跨仓库用例验证普通订阅及手动上传、原生 Provider、历史依赖的组合。使用 Flutter 实际数据库和恢复逻辑、临时文件及模拟缓存。WebDAV 测试使用模拟服务端。未做 Android 真机、整机断电或真实 WebDAV 覆盖恢复。
- 独立恢复工具用本地模拟桶与加密端验证备份、校验、空目录还原、拒绝覆盖及篡改检测。没有对生产桶做整桶还原。
- 固定链接本地计数中，旧映射版本 GET 由 9 次 R2 读取降至 4 次，新映射版本 GET 由 5 次降至 3 次，304 由 4 次降至 2 次。12 个目录、4 个活跃订阅且无隐藏依赖的全量导出由 45 次 GET 降至 29 次。以上没有计入实例配置读取，不等于生产延时降幅。

复测方法见 [README](../README.md)、[家庭部署](private-upstream-relay.md) 和 [整桶恢复](vault-recovery.md)。

---

## 历史记录（2026-07-26）

以下仅描述当时的版本、旧设备和测试结果。

## 403 兼容链路

- 本地普通网络：浏览器 User-Agent 返回 Base64 通用订阅；Clash/SlClash
  User-Agent 返回 Clash YAML。
- Worker 直连：HTTP 403。
- Browser Rendering：HTTP 403。
- 账户私有 VPC 中继：HTTP 200。
- Worker 的实际回退顺序：直连 -> Browser Rendering -> 私有中继。
- 普通成功请求仍在直连阶段结束，不增加中继依赖。
- 日志只记录 slug、随机 request ID、请求方法、状态码和耗时。

## 真实订阅添加与更新

使用隔离的临时 R2 bucket 和最终 Worker 代码，对 `dash.pqjc.site` 的真实订阅执行：

| 操作       | API 结果 | 节点数 | 版本结果     | 抓取方式         |
| ---------- | -------- | -----: | ------------ | ---------------- |
| 首次添加   | 成功     |     72 | 新版本       | relay / HTTP 200 |
| 第二次更新 | 成功     |     72 | 复用同一版本 | relay / HTTP 200 |

验证后删除了 10 个隔离对象和临时 bucket；临时 Worker 配置、日志和本地监听进程
也已清理。正式 R2 bucket 未写入探针数据。

## 自动化和部署验证

- `npm test`：17 个测试文件通过，588 个测试通过，21 个既有测试跳过。
- `npm run typecheck`：通过。
- 本次变更涉及的代码、测试和文档：Prettier 检查通过。
- `wrangler deploy --dry-run`：通过，R2、Browser Rendering、VPC service 和
  Rate Limiter 绑定正确。
- 后台页面回归：11 个 `admin-html` 测试通过。
- 生产后台烟雾测试：生产实例的 `/admin` 返回 HTTP 200，并包含
  登录表单。
- 真实链路复测对应的生产代码版本：
  `ba68e35e-7b5c-4c24-88d1-0f35dcc72343`。
- 提交本验收记录后的最终生产部署：
  `c9b9e750-6fc3-4ebf-9d37-129191fbad41`。

仓库原先已有两个与本次改动无关的 Prettier 告警：

- `src/services/storage.ts`
- `test/storage-version-publish.test.ts`

这两个文件不在本次差异中，没有为了格式化而扩大修改范围。

## 运行状态

- `MihomoSubscriptionVault-Relay`：Running。
- `MihomoSubscriptionVault-Tunnel`：Running。
- 本地中继健康检查：HTTP 200，`{"ok":true}`。
- 私有中继仅监听 `127.0.0.1`，由账户私有 VPC service 访问。
- 隔离测试端口和临时 bucket 均无残留。

## 格式范围

最终支持矩阵见 [订阅格式支持矩阵](subscription-format-support.md)。当前覆盖 8
类常见订阅内容形态、13 种规范化 URI 节点协议和 4 个常见 URI scheme
别名，并明确拒绝 Surge、Stash、Quantumult/Quantumult X 和 sing-box
专属配置。
