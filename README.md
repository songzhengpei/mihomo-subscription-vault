# 统一订阅中心

**上游订阅换了地址，手机、电脑和路由器上的链接都不用改。**

统一订阅中心部署在你自己的 Cloudflare 账号里。添加一次订阅，就可以给 Clash / Mihomo 和 Shadowrocket 分别生成固定链接。以后只需在后台换一次上游地址，点「保存并更新」，设备下次刷新就能读到新版本。上游抓取失败时，仍能下载上一次成功发布的配置。

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/songzhengpei/mihomo-subscription-vault)

[先在本地试用](#先在本地试用) · [部署自己的实例](#部署自己的实例) · [使用手册](docs/usage.md) · [AI Agent 入口](AGENTS.md) · [文档索引](docs/INDEX.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/subscriptions-dark.png">
  <img src="docs/images/subscriptions-light.png" alt="统一订阅中心的订阅列表。每条订阅可单独复制链接、更新或编辑，示例同时包含在线订阅与本地文件。">
</picture>

## 它适合我吗？

你需要自备订阅链接或文件，以及一个能使用 Workers 和 R2 的 Cloudflare 账号。项目不提供节点或公共订阅服务。

| 你想做的事 | 在统一订阅中心怎么做 |
| --- | --- |
| 手机、电脑和路由器共用一份订阅 | 给各设备选择对应的固定链接，在后台集中更新 |
| 一次刷新多个在线订阅 | 点「全部更新」，查看进度和结果汇总。文件订阅、正在更新的条目和 `main` 会跳过 |
| 在 iPhone 上用小火箭 | 点「复制链接 → 扫码导入 → Shadowrocket」，用小火箭扫描本地生成的二维码 |
| 已经写好了分流规则，只想替换节点 | 复制 Provider 节点链接，接入现有 Mihomo 配置 |
| 官网需要登录后才能下载 | 上传原始文件，以后用「上传更新」替换内容 |
| 新配置有问题 | 打开「历史版本」，下载旧配置或回滚 |
| 在 SlClash 和云端之间迁移订阅 | 使用本地 ZIP 或 WebDAV 交换订阅 |
| 在多台设备上取用大模型 API 密钥 | 在「API 密钥」页单独保存和复制密钥 |

**客户端刷新只读取已发布的内容。** 要获取新节点，在后台点「更新」或「上传更新」。只想重新解析节点的入口 IP 时，点该行的「… → 刷新解析 IP」，无需重新下载上游。完成后在客户端刷新订阅。

## 先在本地试用

安装 Node.js 22.12+ 或 24，在仓库根目录运行以下命令。试用无需 Cloudflare 账号。

```bash
npm ci
node scripts/preview-ui.mjs --html-only
```

用浏览器打开 `preview/admin-preview.html`。点「全部更新」查看汇总，再到「更新记录」查看各条订阅的获取方式和结果。演示只使用示例数据，刷新后订阅数据重置。请勿输入真实凭据。

## 部署自己的实例

1. 用密码管理器生成并保存一串随机字母和数字（至少 32 位），作为主密钥 `INSTANCE_SECRET`。也可以用[本地命令生成](docs/deployment.md#准备主密钥)。已有实例请走[升级流程](docs/deployment.md#升级已有实例)。
2. [点击部署到 Cloudflare](https://deploy.workers.cloudflare.com/?url=https://github.com/songzhengpei/mihomo-subscription-vault)，选择自己的账号，按提示授权代码仓库，配置 R2、浏览器绑定和 `INSTANCE_SECRET`。
3. 打开部署得到的地址，在 `/setup` 输入同一个主密钥，创建管理员。用复制按钮分别保存仅显示一次的管理员 API Token 和下载 Token。
4. 登录 `/admin`，点「添加订阅」。例如名称填「家庭网络」，固定标识填 `home`，粘贴自己的订阅地址，点「测试并添加」。
5. 看到节点数后，点「复制链接」，按下表选择。示例中的 `home` 是固定标识，`<token>` 是下载 Token 的占位符。

| 「复制链接」菜单 | 固定路径 | 用途 |
| --- | --- | --- |
| Clash | `/config/home/<token>` | 导入完整的 Clash / Mihomo YAML 配置 |
| Provider 节点链接 | `/provider/home/<token>` | 在已有配置中引用节点。参见 [Mihomo 示例](docs/usage.md#mihomo-配置示例) |
| Shadowrocket · 小火箭 | `/sr/sub/home/<token>` | 在小火箭中添加 Subscribe 订阅。参见[扫码步骤与协议支持](docs/shadowrocket.md) |

打开「复制链接 → 扫码导入」，选择 Shadowrocket 或 Clash / Mihomo。浏览器在本地生成二维码。SlClash 2.3.0 起可直接扫码添加。若客户端无法识别 `clash://`，请勾选「纯链接二维码」。同一台设备上可直接复制 HTTPS 链接。只想保存 YAML 文件时选「下载完整配置」。

用 `main` 汇总多个机场时，完整配置地址是 `/config/main/<token>`。子订阅更新后会自动重建实时分发内容，保留原来的主配置版本。可在添加或编辑订阅时开启专用 DoH，让 Worker 为小火箭预解析入口 IP，并为 TLS 连接保留握手域名。详见[聚合与解析](docs/usage.md#main-聚合与实时分发)。

> **请保管好固定链接、二维码和主密钥。** 链接和二维码都含下载凭据，请勿公开截图。主密钥用于加密实例配置、WebDAV 设置和大模型 API 密钥，丢失后无法解密。订阅 ZIP 不含大模型 API 密钥，迁移整个实例请看[整桶备份与恢复](docs/vault-recovery.md)。

## 按需深入

- **使用与排障**　[更换订阅、上传文件、回滚与备份](docs/usage.md) · [支持的订阅格式](docs/subscription-format-support.md) · [访问被拒绝怎么办](docs/deployment.md#订阅访问被拒绝)
- **部署与运维**　[命令行部署与自定义域名](docs/deployment.md) · [可选的家庭中继](docs/private-upstream-relay.md) · [远程自动化部署与路由器运维](docs/ops-remote-deploy-runbook.md) · [安全说明](SECURITY.md)
- **开发者与 AI Agent**　[AI Agent 总入口与部署矩阵](AGENTS.md) · [全局防风控设计](docs/anti-risk-control-design.md) · [源码维护指南](docs/maintenance.md) · [全部文档索引](docs/INDEX.md)

采用 [MIT 许可证](LICENSE)。
