# Shadowrocket 节点订阅

[使用手册](usage.md) · [聚合与实时分发](usage.md#main-聚合与实时分发) · [开发与维护](maintenance.md)

## 在 iPhone 上导入

**用 iPhone 扫描电脑上的二维码**。在统一订阅中心找到目标订阅，点「复制链接 → 扫码导入 → Shadowrocket」。用小火箭扫描弹窗里的二维码，确认订阅名称并保存。二维码由浏览器在本地生成，深色模式下也保留白色背景。若链接太长或扫码不便，可点弹窗里的「复制订阅链接」取得 HTTPS 链接。

**在同一台手机上复制**。点「复制链接 → Shadowrocket · 小火箭」。在小火箭首页点「+」，选择 `Subscribe`，粘贴链接并保存。先保留原有可用配置，核对节点数，再选择节点做实际连接测试。

| 管理台入口 | 路径示例 | 客户端收到的内容 |
| --- | --- | --- |
| Shadowrocket · 小火箭 | `/sr/sub/home/<token>` | 按行排列的节点 URI，整体使用 UTF-8 和 Base64 编码 |
| Provider 节点链接 | `/provider/home/<token>` | 供 Mihomo 引用的 `proxies` 节点 YAML |
| Clash | `/config/home/<token>` | Clash / Mihomo 完整配置 YAML |

小火箭链接只更新节点。原有分流规则、策略组和全局 DNS 由客户端管理。旧版用户如果在小火箭里保存了 Provider 链接，请重新复制小火箭专用链接替换它。

> **二维码与下载链接同样需要保密。** 弹窗从自己的实例取得固定链接，在浏览器中编码成 `sub://<base64(shadowrocketUrl)>?remarks=<encodeURIComponent(name)>`。制码过程不调用第三方服务。Base64 可以还原，切勿将链接、二维码或订阅正文发给在线解码工具或贴入问题报告。

## 更新节点与刷新解析

- **服务商换了节点或凭据**。在后台点「更新」「保存并更新」或「上传更新」。确认发布结果后，再到小火箭刷新订阅。
- **入口 IP 发生变化**。在对应订阅的「…」菜单点「刷新解析 IP」，等待后台重新生成分发内容。此操作不重新抓取上游，也不新增历史版本。普通订阅默认不发专用 DNS 请求。
- **刚升级实例**。旧版小火箭缓存不会用于新版 `sr-3` 输出。普通单订阅可在下载时从已校验的文件临时生成。请为依赖专用 DNS 的订阅和 `main` 点「刷新解析 IP」或重新更新，确认状态后再刷新客户端。原来的 `/sr/sub/` 固定地址可继续使用。基础版本与依赖均未变化且通过校验时，旧版 `main` 的 Provider 仍可读取。

开启「使用机场专用 DoH 预解析入口 IP」后（`imm` 默认开启，其他订阅默认关闭），Worker 先按上游 `hosts` 展开别名，再用机场配置中的 HTTPS DNS（DoH）解析仍需查询的节点域名。选用公网 IPv4 作为连接地址。TLS 握手优先使用显式 `sni` 或 `servername`，地址被替换且未指定时保留原域名，尊重 `disable-sni`。私网或保留地址、循环别名都不会被当作有效入口。

DNS 的 TTL 只控制下一次构建能否复用记录。TTL 为 0 的实时结果可用于本次构建。已完整生成的订阅不会仅因 TTL 到期就停止下载。小火箭刷新只读取当前订阅，遇到解析故障请从管理台重试。

## 聚合订阅 main

要在小火箭里管理多个机场，导入 `main` 那一行的小火箭链接。主配置从本实例展开一层内部 Provider，最多 8 个来源，可使用 `exclude-filter`。更新、重复更新、回滚、恢复备份或刷新子订阅解析时，会自动重建相关的实时分发内容，`main` 的基础版本保持不变。

聚合时先过滤 `direct` 占位节点。Provider 对重名节点保留首个。小火箭保留各来源中的首个同名节点，例如两个机场都叫「香港 01」，后出现的节点会显示为「香港 01 [imm]」，后缀仍冲突时再加 `#2`。因此历史版本节点数、实时 Provider 节点数和 SR 导出数可能不同。

移除被引用的订阅或专用 DoH 失败后，聚合小火箭链接会返回 `503`，避免丢掉整个机场的节点。修复依赖后重建即可。聚合最多处理 2,000 个节点，每份分发正文上限 4 MiB，超限时构建失败。

## 支持的协议与跳过规则

下表说明服务端能导出的节点格式。上游输入校验另见[订阅格式支持](subscription-format-support.md)。导入后仍需在目标客户端验证协议和线路。

| 上游节点类型 | 导出内容与限制 |
| --- | --- |
| Trojan、AnyTLS | 保留密码、TLS 握手域名、证书校验选项、ALPN、客户端指纹和 UDP 选项。Trojan 支持 TCP、WebSocket 和 gRPC，AnyTLS 使用 TCP |
| Shadowsocks (`ss`) | 按 SIP002 输出。普通凭据使用 Base64URL，AEAD-2022（`2022-blake3-*`）的明文凭据使用百分号编码。支持 obfs 的 HTTP/TLS 模式和 v2ray-plugin 的 WebSocket 模式 |
| VLESS | 导出 UUID、flow、TLS 或 Reality 参数，支持 TCP、WebSocket、gRPC。Reality 需要握手域名、`reality-opts.public-key` 和 `client-fingerprint`。可填 `short-id` |
| VMess | 使用 V2RayN 的 Base64 JSON，包含服务器、端口、UUID、alterId、加密方式、传输和 TLS 信息。支持 TCP、WebSocket、gRPC |
| Hysteria2 | 以有效的 `port` 导出单端口 URI，保留 SNI、证书校验、混淆参数与 ALPN。仅有跳端口列表 `ports` 时跳过，记为 `unsupported_port_hopping` |
| TUIC | 支持 v5 的 UUID 和密码、拥塞控制、UDP 转发模式、ALPN 和 TLS 选项。使用 `token` 的 v4 跳过，记为 `unsupported_tuic_v4` |
| SOCKS5、HTTP | 支持可选的用户名和密码。HTTP 启用 `tls: true` 时导出 `https://` |

缺少必要参数、无法安全表达的插件或传输、无效地址及不支持的类型会计入跳过统计。Trojan、VLESS、VMess 的 WebSocket 请求头仅支持 `Host`。例如 Reality 缺少公钥会记为 `invalid_reality`，无法导出的插件或传输会记为 `unsupported_plugin` 或 `unsupported_transport`。不要为了增加导出数量而关闭证书校验。

## 常见问题

| 现象 | 处理方式 |
| --- | --- |
| 节点比预期少 | 点「复制链接 → 扫码导入 → Shadowrocket」查看导出数、跳过数和原因。暂无统计时先点「… → 刷新解析 IP」。另请核对过滤条件和重名 |
| `403` 或 `404` | 重新复制完整固定链接，核对下载 Token 和订阅是否仍在列表中 |
| `409` | 检查是否还有可导出的节点、是否使用了 `main` 之外的聚合标识。旧格式订阅请先更新 |
| `503` | 点击「解析异常」查看受影响入口数和上次成功时间。核对相关子订阅是否存在，专用解析是否有可用的 HTTPS DoH。先修复子订阅，再刷新 `main` |
| `500` | 检查版本和分发文件的完整性。可先尝试刷新解析重建，仍失败时检查基础版本或回滚 |
| 能导入但无法连接 | 分别在 Wi-Fi 与蜂窝网络测试，核对服务商提供的入口、认证和 TLS 握手域名。若内容刚变更，请确认客户端已刷新 |

反馈问题时只提供客户端版本、协议类型、节点数量和错误类别，隐去凭据与真实地址。
