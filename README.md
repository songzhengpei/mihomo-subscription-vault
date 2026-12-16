# 统一订阅中心

**上游订阅换了地址，手机、电脑和路由器上的链接都不用改。**

统一订阅中心是部署在你自己 Cloudflare 账号里的 Clash / Mihomo 订阅管理工具。导入订阅后，把生成的固定链接填到各台设备。以后只需在后台换一次上游地址，点「保存并更新」，设备下次刷新就能读到新版本。上游暂时不可用时，仍能下载上一次成功发布的配置。

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/songzhengpei/mihomo-subscription-vault)

[先在本地试用](#先在本地试用) · [部署自己的实例](#部署自己的实例) · [使用手册](docs/usage.md) · [开发与 Agent 指南](docs/maintenance.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/subscriptions-dark.png">
  <img src="docs/images/subscriptions-light.png" alt="统一订阅中心的订阅列表。每条订阅可单独复制链接、更新或编辑，示例同时包含在线订阅与本地文件。">
</picture>

## 它适合我吗？

你需要自备订阅链接或文件，以及一个能使用 Workers 和 R2 的 Cloudflare 账号。项目不提供节点或公共订阅服务。

| 你想做的事 | 在统一订阅中心怎么做 |
| --- | --- |
| 手机、电脑和路由器共用一份配置 | 导入同一条固定链接，在后台集中更新 |
| 已经写好了分流规则，只想替换节点 | 复制 Provider 节点链接，接入现有 Mihomo 配置 |
| 官网需要登录后才能下载 | 上传原始文件，以后用「上传更新」替换内容 |
| 新配置有问题 | 打开「历史版本」，下载旧配置或回滚 |
| 在 SlClash 和云端之间迁移订阅 | 使用本地 ZIP 或 WebDAV 交换订阅 |
| 在多台设备上取用大模型 API 密钥 | 在「API 密钥」页单独保存和复制密钥 |

**更新和刷新是两件事。** 在后台点「更新」会从上游获取新内容。客户端定时刷新只读取已经发布的版本。

## 先在本地试用

安装 Node.js 22.12+ 或 24，在仓库根目录运行以下命令。试用无需 Cloudflare 账号。

```bash
npm ci
node scripts/preview-ui.mjs --html-only
```

用浏览器打开 `preview/admin-preview.html`。点「主配置」的「更新」看成功结果，再更新「香港专线」体验失败提示。演示只使用示例数据，刷新即重置。请勿输入真实凭据。

## 部署自己的实例

1. 用密码管理器生成并保存一串随机字母和数字（至少 32 位），作为主密钥 `INSTANCE_SECRET`。也可以用[本地命令生成](docs/deployment.md#准备主密钥)。已有实例请走[升级流程](docs/deployment.md#升级已有实例)。
2. [点击部署到 Cloudflare](https://deploy.workers.cloudflare.com/?url=https://github.com/songzhengpei/mihomo-subscription-vault)，选择自己的账号，按提示授权代码仓库，配置 R2、浏览器绑定和 `INSTANCE_SECRET`。
3. 打开部署得到的地址，在 `/setup` 输入同一个主密钥，创建管理员。保存仅显示一次的管理员 API Token 和下载 Token。
4. 登录 `/admin`，点「添加订阅」。例如名称填「家庭网络」，固定标识填 `home`，粘贴自己的订阅地址，点「测试并添加」。
5. 看到节点数后，点「复制链接」，按下表选择，粘贴到客户端并刷新。

| 「复制链接」菜单 | 什么时候选 |
| --- | --- |
| Clash | 希望客户端直接导入完整配置 |
| Provider 节点链接 | 已有主配置，只需要节点。参见 [Mihomo 示例](docs/usage.md#mihomo-配置示例) |
| Shadowrocket · 小火箭 | 在 iPhone 上试用节点订阅。[兼容范围与验证方法](docs/shadowrocket.md) |
| 下载完整配置 | 希望保存一份当前版本的 YAML 文件 |

> **请保管好固定链接和主密钥。** 链接里含下载凭据，拿到链接的人可以读取对应内容。丢失主密钥会导致加密的实例配置无法解密。订阅 ZIP 不含大模型 API 密钥，迁移整个实例请看[整桶备份与恢复](docs/vault-recovery.md)。

## 按需深入

- **使用与排障**　[更换订阅、上传文件、回滚与备份](docs/usage.md) · [支持的订阅格式](docs/subscription-format-support.md) · [访问被拒绝怎么办](docs/deployment.md#订阅访问被拒绝)
- **部署与升级**　[命令行部署与自定义域名](docs/deployment.md) · [可选的家庭中继](docs/private-upstream-relay.md) · [安全说明](SECURITY.md)
- **开发者与 Agent**　[从任务定位源码、测试和发布步骤](docs/maintenance.md) · [兼容性验收记录](docs/subscription-compatibility-validation.md)

采用 [MIT 许可证](LICENSE)。
