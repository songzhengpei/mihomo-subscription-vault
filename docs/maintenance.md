# 开发与 Agent 指南

[项目首页](../README.md) · [用户操作](usage.md) · [部署和升级](deployment.md) · [安全说明](../SECURITY.md)

## 接手一个任务

先用 `git status --short --branch` 确认当前分支和已有改动。按下表找到入口，再读同一行的测试。文档中的历史设计记录保留了当时的决策，当前行为以源码和回归测试为准。

| 任务 | 先读这里 | 对应测试 |
| --- | --- | --- |
| 改名称、页面、登录和移动布局 | [品牌与主题](../src/ui/identity.ts)、[登录](../src/ui/login.ts)、[页面组装](../src/ui/admin-html.ts)、[样式](../src/ui/styles.ts) | [管理页](../test/admin-html.test.ts)、[初始化](../test/setup.test.ts) |
| 改订阅列表、排序和更新记录 | [页面交互](../src/ui/workspace-client.ts)、[排序](../src/ui/sorting.ts)、[更新记录](../src/ui/activity.ts) | [排序](../test/sorting.test.ts)、[记录](../test/activity.test.ts) |
| 改订阅识别、校验、发布 | [更新](../src/services/updater.ts)、[格式转换](../src/services/subscription-converter.ts)、[存储](../src/services/storage.ts) | [校验](../test/validator.test.ts)、[发布](../test/storage-version-publish.test.ts) |
| 查客户端拿到的节点或配置 | [路由入口](../src/index.ts)、[节点](../src/routes/provider.ts)、[完整配置](../src/routes/config.ts)、[主配置同步](../src/services/imm-main-sync.ts) | [节点输出](../test/provider-materialize.test.ts)、[配置下载](../test/config-route.test.ts) |
| 改小火箭 URI 或排查节点跳过 | [下载路由](../src/routes/shadowrocket.ts)、[渲染与版本](../src/services/shadowrocket-renderer.ts)、[安全 hosts 展开](../src/services/shadowrocket-hosts.ts)、[协议序列化](../src/services/shadowrocket-serializer.ts) | [协议与 hosts](../test/shadowrocket-serializer.test.ts)、[下载与鉴权](../test/shadowrocket-route.test.ts) |
| 查专用 DoH、刷新解析与派生发布 | [DNS 解析](../src/services/airport-dns.ts)、[级联编排](../src/services/derived-sync.ts)、[清单与 CAS](../src/services/derived-storage.ts) | [解析与预算](../test/airport-dns.test.ts)、[更新与回滚](../test/derived-sync.test.ts)、[并发发布](../test/derived-storage.test.ts) |
| 查 `main` 聚合、重名和分发数量 | [依赖提取与双投影](../src/services/provider-projection.ts)、[主订阅分发](../src/services/main-delivery.ts)、[管理 API](../src/routes/api.ts) | [过滤与重名](../test/provider-projection.test.ts)、[级联与备份恢复](../test/shadowrocket-roundtrip.test.ts) |
| 改本地扫码和「刷新解析 IP」 | [二维码编码](../src/ui/qr.ts)、[菜单与交互](../src/ui/workspace-client.ts)、[预览数据](../scripts/preview-ui.mjs) | [二维码](../test/qr.test.ts)、[弹窗](../test/modal-interactions.test.ts)、[管理页](../test/admin-html.test.ts) |
| 改 API 密钥管理 | [密钥路由](../src/routes/llm-api.ts)、[加密](../src/security/llm-crypto.ts)、[存储](../src/services/llm-key-store.ts) | [密钥 API](../test/llm-api.test.ts)、[密钥存储](../test/llm-key-store.test.ts) |
| 改 SlClash 备份或 WebDAV | [导入](../src/services/unified-import.ts)、[导出](../src/services/unified-export.ts)、[WebDAV](../src/services/webdav-client.ts) | [导入](../test/unified-import-parser.test.ts)、[导出](../test/unified-export.test.ts)、[往返](../test/client-policy-cross-roundtrip.test.ts) |
| 查初始化或鉴权 | [首次配置](../src/routes/setup.ts)、[实例配置](../src/services/instance-config.ts)、[会话](../src/security/admin-session.ts) | [会话](../test/admin-session.test.ts)、[安全](../test/security.test.ts)、[Token](../test/tokens.test.ts) |

## 本地运行

使用 Node.js 22.12+ 或 24 和 npm。仓库根目录执行 `npm ci`。只改界面时可先用离线预览，演示数据和模拟请求都在 [preview-ui.mjs](../scripts/preview-ui.mjs)。

```bash
node scripts/preview-ui.mjs --html-only
node scripts/preview-ui.mjs --tab login --html-only
```

两条命令生成同一个 `preview/admin-preview.html`，分别从订阅列表和登录页开始。预览用示例账号自动填充表单。测试时可依次更新「主配置」「备用线路」「香港专线」，分别验证成功、部分成功和失败。

改登录页、导航或弹窗时，检查窄屏和横屏下的中文标题、长内容、软键盘、深色模式及焦点恢复。README 的两张主题截图来自同一份离线示例列表，位于 [docs/images](images/)，不要用真实账户截图替换。

用示例数据打开「复制链接 → 扫码导入」，检查白底 SVG、中文备注、长链接、Esc 关闭和焦点返回。制码使用本地 Byte 模式、M 级纠错，Clash 页签测试 `clash://install-config` 和 HTTPS 纯链接两种模式。小火箭载荷为 `sub://<base64(shadowrocketUrl)>?remarks=<encodeURIComponent(name)>`。编码和验证都不能把订阅 URL 或二维码上传给外部服务。保留 iOS 一键复制路径的 `ClipboardItem` Promise 手势。测试「… → 刷新解析 IP」时，连续点击只应发起一次请求，完成后列表应反映最新状态。

要运行 Worker，在本地尚无 `.dev.vars` 时复制 [.dev.vars.example](../.dev.vars.example)，填入[单独生成的测试主密钥](deployment.md#准备主密钥)。运行 `npm run dev` 后按终端地址访问 `/setup`。开发、测试和公开示例都使用独立数据。

## 更新和下载经过哪些步骤

1. 管理员在后台点更新，或上传本地文件。[管理 API](../src/routes/api.ts) 调用更新服务，解析、校验通过后发布新版本。上传接口为 `POST /api/providers/<slug>/upload`，请求体为文件，使用 `Content-Type: application/octet-stream` 和 `X-Vault-Name: <encodeURIComponent(name)>`。 在线更新用 JSON 字段 `dnsMode`，上传用请求头 `X-Vault-Dns-Mode`。两者只接受 `off` 或 `required`，省略时保留已存设置。
2. 私有 R2 保存版本及当前指针。回滚切换指针。清理时会保留当前版本、近期版本和被历史版本锁定的依赖。通过版本引用读取的成功暂存原文会随所引用版本的清理失效。
3. 发布后按当前基础版本构建派生内容。管理员通过 `GET /api/providers/<slug>/links` 取得 `configUrl`、`providerUrl` 和 `shadowrocketUrl`，分别指向 `/config/<slug>/<token>`、`/provider/<slug>/<token>` 和 `/sr/sub/<slug>/<token>`。固定链接下载不触发上游抓取。更改展示名称时保持这些路径、下载凭据、存储键和加密参数兼容。
4. 需要排障时查看 Worker 日志中的 `provider-update:finished`，按最终状态、耗时和失败阶段排查。若为 `partial`，检查来源设置、记录写入以及更新响应里的 `mainConfigSync` 和 `shadowrocketSync`。对照 `GET /api/providers` 中的实时 `delivery` 与历史 `nodeCount`，其中 `delivery.skippedReasons` 按原因统计跳过数量。

[更新记录索引](../src/services/activity-log.ts) 位于 `vault/activity/v1.json`。管理员通过 `GET /api/activity` 查看，通过 `DELETE /api/activity` 清空。首次构建索引只补录能确认结果的最近记录。后续补全只处理仍在索引中的记录，避免已清空的记录重新出现。索引不包括原始地址、凭据或原始错误正文，也不进入订阅交换 ZIP。

## 派生与聚合的维护要点

- **构建边界**。更新、重复更新、回滚、ZIP / WebDAV 导入和管理员 `POST /api/providers/<slug>/refresh-dns` 会触发派生同步。后者使用已保存的源文件。子订阅变化会联动引用它的 `main`，删除子订阅指针后相应聚合失效。派生构建不创建 `main` 基础版本，不改写 `meta.json`，不向 SlClash 交换 ZIP 添加缓存。
- **刷新结果**。`data.outcome` 为 `ok`、`partial` 或 `failed`。`partial` 表示当前子订阅已刷新，`main` 未就绪。检查 `data.child`、`data.main` 和 `data.diagnostics`，失败响应也要读取 JSON。诊断只保留类别、计数、时间和上游可能失效的提示。
- **投影**。`main` 从已校验的 `raw.yaml` 识别本实例的 `/provider/<slug>/<token>` 和 `/managed-provider/imm/<digest>/<token>`。只允许一层、最多 8 个内部依赖，聚合预算为 2,000 个节点和每份正文 4 MiB。保留来源和过滤条件，Clash 取首个同名节点，小火箭对跨来源重名添加后缀。[Provider hosts](../src/services/provider-hosts.ts) 对 `flower` 和 `imm` 保留 `1.1.0`。其余完整配置命中节点映射时使用 `1.2.0`，未命中沿用 `1.0.0`。导入按原生成器版本复算。
- **解析**。托管主配置和小火箭共用一次任务的解析器，最多并发 2 个、24 次请求、总计 15 秒。小火箭按来源设置的 `dnsMode` 选择 `required` 或 `off`，未指定时仅 `imm` 默认开启，展开别名后解析公网 A 记录并保留 TLS 握手域名。跨任务复用按 CNAME 链最小 TTL 扣除 HTTP `Age`。TTL 为 0 时可完成本次构建。不能仅因 TTL 到期拒绝分发完整快照。若任一必需的专用解析失败，聚合小火箭订阅应返回 `503`，完整且校验通过的 Provider 仍可分发。
- **存储**。在 `vault/derived/v1/<slug>/<baseVersionId>/` 下，`current.json` 引用 `bodies/<sha256>.txt`、可选的 `bodies/<sha256>.yaml` 和 `dns/<digest>.json`。构建前捕获清单 ETag，发布时重新核对基础及依赖指纹，用条件写入防止旧任务覆盖新清单。基础版本安全删除后再尽力清理对应目录。
- **下载**。小火箭公开路由只读，`GET` 校验正文长度与 SHA-256，派生正文的 `GET` 和 `HEAD` 均须验证对象大小及 SHA-256 元数据。校验和缺失时返回 `500`，刷新重建时按 ETag 条件修复。聚合读取须在返回 `304` 前校验依赖、解析策略与当前基础版本，ETag 取实际分发正文的摘要。协议限制、跳过原因和响应码见[小火箭手册](shadowrocket.md)。

### 升级到 sr-3

部署后，旧版小火箭正文不会被当作 `sr-3` 输出。普通单订阅可从已校验的 Provider 和源文件在内存中构建，公开请求不会回写。对需要 DoH 的订阅和 `main`，在后台点「刷新解析 IP」或重新更新。基础和依赖指纹仍匹配且正文通过校验的旧 `aggregate-1` / `sr-2` Provider 可继续读取。

验收时检查小火箭的导出数和跳过原因，确认子订阅变化后 `main` 仍指向原基础版本。使用测试数据验证 `GET`、`HEAD`、条件请求及实际客户端导入，避免把服务端序列化测试当作真机连接验证。

## 提交前检查

先跑本次变更对应的测试，例如 `npx vitest run test/admin-html.test.ts test/setup.test.ts`，再执行完整检查。可对照 [CI 配置](../.github/workflows/ci.yml)。

```bash
npm run typecheck
npm run format:check
npm test
node scripts/preview-ui.mjs --html-only
npx wrangler deploy --dry-run --outdir=.wrangler/dist
git diff --check
```

修改家庭中继时，在具备 POSIX shell 的环境执行 `sh test/relay-watch.sh deploy/relay-watch.sh`。修改 SlClash 交换协议时，如有客户端工作区，准备 Flutter 和两端依赖后运行跨仓库回归。

```powershell
pwsh -NoProfile -File ./scripts/test-slclash.ps1 -Client 'D:\path\to\SlClash'
```

## 部署与交付

- **先识别实例。** 区分新建和升级，核对 Cloudflare 账号、Worker、R2 桶、域名和实际 Wrangler 配置。已有实例按[升级流程](deployment.md#升级已有实例)备份和核验。进行生产操作前确认本次任务包含发布。
- **核对配置。** 公开默认配置不含个人域名和私有中继。独立生产配置要同时用于预检、发布和部署状态查询。启用了中继时，另核对 Tunnel 和 Service 绑定，参见[私有中继手册](private-upstream-relay.md)。
- **明确验证范围。** 记录提交号、部署版本、流量比例、检查结果和回退路径。区分模拟数据、未登录的线上检查和经过授权的真实订阅验证。只检查到登录页时，不要声称已验证生产数据。
- **保护私有数据。** 不在提交、截图、日志或交付信息里粘贴主密钥、管理员凭据、完整下载链接、上游地址、设备授权链接或备份内容。服务商登录、验证码和设备授权由账号持有人完成。
