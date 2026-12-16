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

要运行 Worker，在本地尚无 `.dev.vars` 时复制 [.dev.vars.example](../.dev.vars.example)，填入[单独生成的测试主密钥](deployment.md#准备主密钥)。运行 `npm run dev` 后按终端地址访问 `/setup`。开发、测试和公开示例都使用独立数据。

## 更新和下载经过哪些步骤

1. 管理员在后台点更新，或上传本地文件。[管理 API](../src/routes/api.ts) 调用更新服务，解析、校验通过后发布新版本。上传接口为 `POST /api/providers/<slug>/upload`，请求体为文件，使用 `Content-Type: application/octet-stream` 和 `X-Vault-Name: <encodeURIComponent(name)>`。
2. 私有 R2 保存版本及当前指针。回滚切换指针。清理时会保留当前版本、近期版本和被历史版本锁定的依赖。通过版本引用读取的成功暂存原文会随所引用版本的清理失效。
3. 客户端用 `/config/<slug>/<token>` 读取完整配置，用 `/provider/<slug>/<token>` 读取节点。固定链接的下载不触发上游抓取。更改展示名称时保持这些路径、下载凭据、存储键和加密参数兼容。
4. 管理界面只显示简短结果。需要排障时查看 Worker 日志中的 `provider-update:finished`，按最终状态、耗时和失败阶段排查。若为 `partial`，检查来源设置、记录写入和主配置同步结果。

[更新记录索引](../src/services/activity-log.ts) 位于 `vault/activity/v1.json`。管理员通过 `GET /api/activity` 查看，通过 `DELETE /api/activity` 清空。首次构建索引只补录能确认结果的最近记录。后续补全只处理仍在索引中的记录，避免已清空的记录重新出现。索引不包括原始地址、凭据或原始错误正文，也不进入订阅交换 ZIP。

## 提交前检查

先跑本次变更对应的测试，例如 `npx vitest run test/admin-html.test.ts test/setup.test.ts`，再执行完整检查。可对照 [CI 配置](../.github/workflows/ci.yml)。

```bash
npm run typecheck
npm run format:check
npm test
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
