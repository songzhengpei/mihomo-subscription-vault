# 独立保存与恢复 R2 内容

稳定版仍须保留 `vault/main-config/managed/imm/` 和 `profiles/` 下的配套对象，旧链接可能继续引用历史节点。整桶快照也会保存 `vault/main-config/managed/dns-check-v1.json`，它只记录摘要和验证时间，丢失后会在下一次同步重验。路由器的 cron、探测配置及 Worker 的 `RELAY_HEALTH_TOKEN` 独立于桶，切换实例时按[家庭部署手册](private-upstream-relay.md#隧道自动恢复)重新配对并验证。

订阅管理页的 ZIP 用于 SlClash 联动。整桶恢复单独使用 [r2-snapshot.ps1](../scripts/r2-snapshot.ps1)，无需在 Worker 新增导出接口，也无需在家庭设备常驻新程序。

## 范围与前提

- 复制整个专用桶内的对象路径和正文，包括历史与原文、主配置、来源设置、WebDAV 配置以及可能存在的其他私密数据。脚本不备份 Cloudflare 资源配置、Worker Secret、对象的 HTTP 元数据、生命周期规则或账号权限。另存部署版本、绑定和原密钥，尤其是 `INSTANCE_SECRET` 和仍在使用的 Token。
- 使用 PowerShell 7.2+ 和 rclone（本地演练为 1.76.1）。按 [Cloudflare 的 R2 说明](https://developers.cloudflare.com/r2/examples/rclone/) 配置只读的源端 `live`，为隔离的恢复桶单独配置读写端 `recovery`。为独立的备份位置配置 [crypt](https://rclone.org/crypt/) 端 `cold`，保留内容加密，妥善分开保存密码和配置。备份目录必须位于源桶及目标桶之外。工具只检查 remote 类型，不能判断底层存储是否独立或内容加密是否被关闭。
- 暂停所有写入并等待后台版本清理结束。跨对象复制无法提供事务快照。读取及[下载校验](https://rclone.org/commands/rclone_check/)会多次读取全部内容，会产生流量和请求。备份名称每次使用新目录。

## 备份及验证

以下为示例，请替换远端名称与桶名，凭据不写入仓库。

```powershell
$snapshot = 'cold:vault/' + [guid]::NewGuid().ToString('N')
$snapshot
./scripts/r2-snapshot.ps1 -Action Backup -Bucket live:source-bucket -Snapshot $snapshot
./scripts/r2-snapshot.ps1 -Action Verify -Snapshot $snapshot
```

保存输出的快照路径。脚本先算源端 SHA-256，复制并比对内容，然后把校验清单写入加密目录，最后再核对归档与清单。只接受成功完成校验的快照。中断后改用新目录重试。

## 还原到隔离环境

创建新的空桶，保持无写入者，不要把生产流量指向它。另开终端时先将 `$snapshot` 设为已记录的路径。

```powershell
./scripts/r2-snapshot.ps1 -Action Restore -Bucket recovery:empty-bucket -Snapshot $snapshot
```

还原前检查清单和目标空桶，还原后重新核对 SHA-256。若中断，隔离该桶并换新的空桶重试。切换前在私有测试环境确认能解密实例配置，核验订阅列表、固定链接、版本历史、main 依赖和 ZIP 导出。不要让测试实例写入生产 WebDAV 或真实上游。保留旧桶和原绑定以便回切。

本地已用模拟桶和真实 crypt 端验证复制、校验、空目录恢复、拒绝覆盖和篡改检测。实际 R2 权限、网络和完整服务恢复仍需在独立环境验收。
