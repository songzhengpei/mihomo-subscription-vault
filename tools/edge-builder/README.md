# Edge Builder（Round 3 · Vault 只读快照、CAS 发布验收与 iStoreOS Docker 封装）

严格按 [`docs/edge-builder-plan.md`](../../docs/edge-builder-plan.md) v4 的 Round 1–3 范围实现，并包含主架构师对 Round 1、Round 2 的源码 Review 修补。

> Round 3 已包含 `run` / `publish` / `inspect` CLI、Vault 只读快照与离线 `inspect`、CAS 发布/同步检查/回读验收/回执，以及 `deploy/edge-builder/` 的 iStoreOS Docker 封装。**没有执行 Round 4 家庭宽带实测**，测试与开发过程未访问真实机场订阅、专属 DoH 或真实节点。
>
> 安全边界：测试只使用 `.example` / `.example.invalid` 占位符、本地 Mock HTTP 服务与本机 `127.0.0.1` 回环。不会拉取真实机场订阅、查询专属 DoH 或探测真实节点，也不会自动下载 Mihomo 或 GeoIP 数据。真实 `private/`、`state/`、`out/`、`.env` 均被 `.gitignore` 排除；测试状态只写到操作系统临时目录。

## 验证命令

```powershell
# 独立 typecheck（根 tsconfig 不覆盖 tools/）
node node_modules/typescript/bin/tsc -p tools/edge-builder/tsconfig.json --noEmit

# 独立 vitest（root 固定在 tools/edge-builder）
node node_modules/vitest/vitest.mjs run --config tools/edge-builder/vitest.config.ts

# 如本机已有离线 Mihomo，可经环境变量指定（测试仍只连 127.0.0.1）
$env:MIHOMO_BIN = 'C:\path\to\mihomo.exe'
node node_modules/vitest/vitest.mjs run --config tools/edge-builder/vitest.config.ts test/mihomo-behavior.test.ts
```

`mihomo-behavior.test.ts` 只从 `MIHOMO_BIN` 或本机 `PATH` 查找已安装二进制，**不会联网下载**。当前环境未找到时，Vitest 会明确打印 `SKIPPED` 并跳过这 4 个真实内核测试；其余测试照常执行。设置 `MIHOMO_BIN` 后可启用这些只含回环地址的实测。

## 当前文件

| 文件                                     | 职责                                                                              |
| ---------------------------------------- | --------------------------------------------------------------------------------- |
| `src/policy.ts`                          | policy 严格解析、默认值与校验                                                     |
| `src/inputs.ts`                          | 本地/Vault 只读快照加载、节点归一化、`configFingerprint`、离线漂移 `inspectDrift` |
| `src/planner.ts`                         | 纯函数 `buildPlan`：四态熔断、三出口规则、国家滞后、Fail-Closed                   |
| `src/yaml-patcher.ts`                    | `yaml` Document AST 无损补丁、受控 `use:` 重排、Diff                              |
| `src/reporter.ts`                        | 证据可见且严格脱敏的 Markdown 报告与托管组 Diff                                   |
| `src/state.ts`                           | `run.lock`、`probe-cache.json`、`last-verified.json`、不可变 `runs/<run-id>/`     |
| `src/probes/connectivity.ts`             | Edge 01 单次 204 连通/延迟探针                                                    |
| `src/probes/youtube.ts`                  | Edge 02 单请求流式 `/premium` 探针、TTFB、`gl`、广告标记                          |
| `src/probes/ip-meta.ts`                  | ipapi.is → ipinfo.io → Cloudflare trace 三级降级；出口指纹                        |
| `src/probes/ai-purity.ts`                | IP → Google → Gemini → 可选 ChatGPT 的严格串行早停管道                            |
| `src/probes/http.ts`                     | 含首字节计时、流式截断、超时/中止、HTTP CONNECT 的共享 HTTP 客户端                |
| `src/mihomo-runner.ts`                   | 两阶段隔离调度、临时引擎配置、独立回环 listener、环境白名单、进程回收             |
| `src/validator.ts`                       | 静态结构校验 + 正则实际命中 + 临时副本离线 `mihomo -t`                            |
| `src/child-process.ts`                   | 跨平台 PID 检测、子进程树终止、环境变量白名单、临时目录重试清理                   |
| `src/re2.ts`                             | Go/RE2 头部内联 `(?i)(?m)(?s)` 到 JS RegExp flags 的安全转换                      |
| `src/publisher.ts`                       | 不可变 run → 依赖复核 → 构建期 CAS → 严格响应 → 回读 → last-verified/receipt      |
| `src/cli.ts`                             | 极简 `run` / `publish` / `inspect` 三命令                                         |
| `test/support/mock-mihomo.mjs`           | Mock E2E 用的离线伪引擎，只监听 `127.0.0.1` 并记录配置/环境摘要                   |
| `test/support/mock-mihomo-test.mjs`      | Validator 用的离线 `-t` 伪内核，只检查临时副本                                    |
| `deploy/edge-builder/Dockerfile`               | Node 24 Alpine 多阶段 bundle + 固定版本官方 Mihomo（amd64/arm64）                 |
| `deploy/edge-builder/docker-compose.yml`       | `user: "${EDGE_UID:-1000}:65534"`、host 网络、`--require-gid 65534`               |
| `deploy/edge-builder/.env.example`             | Vault / UID / Mihomo 版本占位符示例                                               |
| `deploy/edge-builder/render-istoreos-direct.sh` | 只读校验 fw4 65534 放行并注入真实 WAN IPv4 DNS 生成 `docker-compose.override.yml` |
| `deploy/edge-builder/check-direct.sh`          | 一次性只读容器预检：GID 65534、Mihomo 版本、无 Fake-IP DNS、nft 计数器递增        |

## Round 1 源码 Review 收口

- [yaml-patcher.ts](src/yaml-patcher.ts)：三个外层根组只保留模板拥有的非冲突字段 `icon`、`exclude-type`、`disable-udp`、`interface-name`、`routing-mark`；Edge 01 额外保留 `exclude-filter`。旧外层 `url` / `interval` / `timeout` / `tolerance` / `lazy` / `filter`、Edge 02/03 旧 `use` 与其他未声明字段仍全部清理；隐藏子组仍全量重建。
- [planner.ts](src/planner.ts)：`CountryRankingEntry` 增加 `residentialFlower`（高纯净 Flower 中 `hosting === false` 数量，降序）与 `avgAbuserScore`（非降级有效分均值，升序，无有效分排在后面），顺序为 `flowerHealthy` → `distinctFlowerEgress` → `residentialFlower` → `avgAbuserScore` → ASCII 国家码。新增可选 `policy.edge02.fallbackToEdge01`（默认 `false`）：开启且 `Edge 01` 有效时，在 `⚡ E02 · 自动去广告` 末尾追加 `⚡ E01 · 自动主力`、外层 `Edge 02` 末尾追加 `Edge 01`；若探针未熔断但实测 0 个可用去广告节点，不阻断发布而是标为 `degraded` 并记录 `E02_DEGRADED_TO_EDGE01` 告警（熔断且无 `last-verified` 时仍严格 Fail-Closed）。
- Edge 01 候选或任一组已选 IMM 节点存在 `ingressId=unknown` → `INGRESS_UNKNOWN` 为 warning；仅未入候选的非 Edge 01 库存 unknown → 同一代码降为 info。
- `decidePrimary` 的 `previous-below-min-depth` 分支中若 `top === previous`，现在 `keptPrevious=true`。
- [reporter.ts](src/reporter.ts)：无 `ipMeta.country` 时，节点表的“国家码”列回退展示 `YT:<gl>`（例如 `YT:RU` / `YT:IT`）；国家排名行增加住宅型数量与平均 abuserScore。

## Round 2 源码 Review 收口（Round 3 开头修复）

- **YouTube 真实 HTML**：`youtube.ts` 在保留 `premiumUnavailable`/`isPremiumUnavailable` 结构化字段兼容的同时，读取 `INNERTUBE_CONTEXT_GL`、`countryCode`、`GL`；以 “YouTube Premium is not available in your country / not available in your region / This offer is not available” 等不可用文本判 `PASS`（须有非空 gl）；以 `Get YouTube Premium`、`Try it free`、`Start your free trial`、`Watch ad-free`、`offerParams` 等购买页特征判 `FAIL`；3xx `Location` 指向 `consent.youtube.com`/`consent.google.com` 明确记 `UNKNOWN(consent-wall)`，不跟随重定向；请求头增加桌面 Chrome User-Agent。
- **ip-meta 真实结构**：`ip-meta.ts` 读取 `company.abuser_score`、`asn.abuser_score` 并以顶层分回退；解析 `"0.0012 (Low)"` 数字前缀。hosting 依次读取 `is_datacenter`、`is_hosting`、`hosting`，缺失时回退 `company.type`/`asn.type`（`hosting`→true、`isp`→false）。
- **AI 探针头与 Gemini 重定向**：`ai-purity.ts` 的 Google/Gemini/ChatGPT 请求统一带桌面 UA，Google/Gemini 带 `Cookie: SOCS=CAI`。Gemini 3xx 不再默认放行：`/faq`、`support.google.com`、地区不支持路径 → `FAIL`；`consent.google.com` → `UNKNOWN(consent-wall)`；只有 `accounts.google.com` 或同域 `/app` 白名单 → `PASS`，其余 `UNKNOWN`。
- **Validator 实战兼容**：`re2.ts` 安全转换头部 `(?i)`、`(?m)`、`(?s)`、`(?im)` 等内联标志；Layer 2 对 `filter`/`exclude-filter` 都用它。Layer 3 临时副本还会把 `type: http` 的 `rule-providers` 替换为本 Vault 的本地 `type: file` stub（保留 behavior/format，yaml → `payload: []`，text → 空，mrs → 真实 zstd 压缩的零规则 MRSv1 头），不留 URL/interval/header 等远程字段。
- **Flower 正则预筛 + 缓存**：`policy.candidates.edge02/edge03.flowerExcludePatterns`（`string[]`，默认空，支持 RE2 头部 flags）在 runner 探测前和 planner 评估前生效，且排除优先于显式 `flower` 名单；示例 policy 给出账单信息条与港/台/日/美/新（E02）、港/俄/中（E03）示例。`runIsolatedProbes({cache})` 按 `configFingerprint+probeVersion+probeType` 命中未过期缓存；支持部分 probeType 复用、AI 分步注入缓存；`requireAllCached` 时任何缺失抛 `CACHE_MISS`，某阶段全部命中则不创建该阶段 Mihomo 子进程。

## `state.ts`

### 单实例 `run.lock`

- `acquireRunLock(stateDir)` 用 `open(..., "wx")` 独占创建 `<stateDir>/run.lock`；内容含 PID、随机 token、时间与主机名，Windows / POSIX 都可用。
- 第二个活动实例会得到 `RunLockError(code="LOCK_HELD")`；`release()` 幂等，且只删除 token 属于自己的锁。
- `inspectRunLock(stateDir)` 返回 `none` / `active` / `stale` / `unreadable`。已退出 PID 的 stale lock 在再次读取确认未被替换后清理；刚创建但尚未写完的锁有短暂宽限，避免误删活动锁。

### `probe-cache.json`

- **key 严格包含** `configFingerprint + probeVersion + probeType`（SHA-256），`createProbeCacheKey` / `readProbeCacheEntry` / `writeProbeCacheEntry` / `readCachedProbe` 均使用该 key。
- 分探针 TTL 默认值（毫秒）：`connectivity` 10 分钟、`youtube` 60 分钟、`ipMeta` 6 小时、`google` 30 分钟、`gemini` 30 分钟、`chatgpt` 15 分钟。各探针有独立 `CURRENT_PROBE_VERSIONS`；语义/解析规则变化时递增该版本即可自然失效。
- 不持久化 `evidence`；字段名像 IP / Token / 密码 / Cookie / URL / 凭据 / UUID 的项被丢弃，IP 字符串被替换为 `<redacted-ip>`。正式探针也只把截断 SHA-256 出口指纹写入 `facts.egressFingerprint`，从不把明文出口 IP 放进 observation。
- 写盘用同目录临时文件 + `fsync` + rename；读取发现损坏的 JSON/结构会抛 `StateError`（`CACHE_CORRUPT`），不会悄悄接受损坏缓存。读 TTL 过期返回 `null`；下一次写入会清掉过期项。

### `last-verified.json` 与 `runs/<run-id>/`

- `readLastVerified` / `writeLastVerified`：缺省返回 `null`，原子写入，结构校验失败抛 `LAST_VERIFIED_CORRUPT`。Round 3 的 `publisher.ts` 只在响应严格验收与线上回读均通过后写入，并同时记录 `nodeFingerprints` / `nodeIngressIds` 供离线漂移巡检。
- `writeRunArtifacts` 把输入 artifacts 先写进 `state/runs/.staging-*`，同时生成 `manifest.json`，最后整体 rename 到 `state/runs/<run-id>/`；目标已存在则拒绝覆盖（`RUN_EXISTS`），路径穿越、绝对路径、反斜杠、重复路径、非法 run-id 都拒绝。
- `RunManifest` 模型包含：`kind: "edge-builder-run-manifest"`、`runId`、`createdAt`、`baselineMainVersion`、`policyVersion`、`planStatus`、`inputDigests`（policy/mainSource/flower/imm 摘要）、`validation:{ok,issueCount}`（Round 3）、选中节点的指纹/入口基线，以及 `artifacts[{ path, sha256, bytes }]`。
- `readRunArtifact` 先查 manifest，再校验 SHA-256 与字节数（`ARTIFACT_INTEGRITY`）；`readRunArtifactText`、`listRunIds`、`verifyRunArtifacts` 配套提供。

## 探针（`src/probes/`）

全部支持 URL 依赖注入；`ProbeHttpClient` 可整体替换，`proxyUrl` 可指向本地隔离 Mihomo 的 `http://127.0.0.1:<port>` 回环 listener。默认目标使用规范中的公开 URL，但仓库测试从未请求这些默认地址。

| 探针         | API                                                                                                                                                       | 语义                                                                                                                                                                                                                                                                                                                                                                  |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| connectivity | `probeConnectivity({ url?, timeoutMs?, signal?, httpClient?, proxyUrl? })`                                                                                | 单次 GET；仅 `204` 为 `PASS`，记录首字节延迟；429/5xx/超时/网络异常为 `UNKNOWN`                                                                                                                                                                                                                                                                                       |
| youtube      | `probeYoutube({ url?, timeoutMs?, signal?, httpClient?, proxyUrl? })`                                                                                     | 单次 GET `/premium`，必带 `Cookie: SOCS=CAI`、`Accept-Language: en-US,en;q=0.9`、`Accept-Encoding: gzip`；流式 gunzip 解压并边读边匹配，命中 `INNERTUBE_CONTEXT_GL`/`GL` 与不可用文本或语言无关的 `ytInitialData` 购买结构（`premiumPurchaseButtonRenderer` / `lpOffer*ViewModel` / `offerCards` / `purchaseButton` / `offerParams` 等）即断流，解压上限 2 MiB。输出首字节 `ttfbMs`、`gl`、`premiumUnavailable`、状态与截断标记；明确可购信号判 `FAIL`，同意墙/字段缺失/结构异常/截断/超时均 `UNKNOWN` |
| ip-meta      | `probeIpMeta({ endpoints?: { ipapi?, ipinfo?, cloudflareTrace? }, timeoutMs?, signal?, httpClient?, proxyUrl? })`                                         | 主源成功不请求备源；429/超时/HTTP/结构错误自动降级 ipinfo.io，再降级 Cloudflare trace；两者成功都标 `degraded:true`、缺风险/住宅分；全挂 `UNKNOWN`。出口 IP 只在内存中计算 `fingerprintEgressIp`（SHA-256 前 16 hex），返回值/证据/缓存不含明文 IP                                                                                                                    |
| ai-purity    | `probeAiPurity({ endpoints?: { ipMeta?, google?, gemini?, chatgpt? }, timeoutMs?, signal?, httpClient?, proxyUrl?, chatgptEnabled?, blockedCountries? })` | 一个节点严格串行：ip-meta → 排除国硬早停 → Google → Gemini → 可选 ChatGPT；任何非 `PASS` 立即停止，后续明确 `SKIPPED`。Google 检查 `/sorry` 重定向、429、送中/送港；Gemini 检查地区不支持重定向/页面；ChatGPT 检查 `403`、`cf-mitigated: challenge`、地区封锁。`chatgptEnabled:false` 时 0 请求；`result.claude` 固定 `SKIPPED` 且含 `requests:0`，不参与任何网络请求 |

`probeAiPurity` 返回 `AiPurityResult`，其中 `ipMeta/google/gemini/chatgpt` 可直接写入 `PlannerObservations`，`state/facts` 是整条管道的四态摘要，`claude` 仅作零请求诊断字段。

## `mihomo-runner.ts`

- `buildIsolatedMihomoConfig({ candidates, ports, resolver? })` 是纯函数：验证节点配置指纹后，只内联本阶段候选 `proxies`；不使用 `proxy-providers`/`proxy-groups`/`health-check`/`url-test`/`fallback`；为每个候选创建唯一随机 `127.0.0.1` 端口 listener，并用内部别名 `eb-f-*`/`eb-i-*` 绑定该节点，避免并发串节点。
- `allocateLoopbackPorts(count)` 在所有临时 socket 仍绑定时一次性取齐不重复端口，再释放。并发槽位只取相应节点的专属 listener，因此同节点不能并行。
- 调度硬约束：
  - **Flower**：默认并发 `3`，仅允许 `1–5`；默认 jitter `500–1000ms`。
  - **IMM**：默认并发 `2`，仅允许 `1–4`；默认 jitter `1000–2000ms`；同一轮**跨 Edge 01/02/03 去重后默认上限 `14`，可通过 `immMaxNodesPerRun` 调整至 `1–20`（代码硬天花板 `20`）**。预算优先级为 `edge01 (0)` > `edge02 (500)` > `edge03 (1000 + tierIndex)`，确保 `Edge 03` 多梯队不会挤掉 `Edge 02` IMM 兜底。
  - 单节点内所有套件（E01 connectivity、E02 youtube、E03 AI 串行管道）只进入一个任务、严格顺序执行。
- **阶段 A（Flower）**：从 88 个库存中只选择配置明确允许的 Flower 候选（示例为 50 个）；按低倍率/E02/E03 三个成员集合合并套件。跑完后用阶段 A 观测调用纯规划器，得到主选/备选国顺序。
- **阶段 B（IMM）**：仅面向阶段 A 确定的国家梯队、`edge01.imm`、`edge02.imm` 的白名单取并集；按 Edge 01 > 阶段 A 国家梯队 > Edge 02 的优先级排序、单节点三元组去重，再截断到 14；同轮共享节点只跑一次，同时保留其多个套件。非目标国和上限外 IMM 不进入引擎配置。
- 两个阶段各自启动一个**新的**隔离临时引擎，前一个在进入阶段 B 前已终止并清理；两阶段各自仅内联本阶段待测节点。
- `resolver?: { dns?, hosts? }` 用来传入托管 `main` 的解析片段；只保留能匹配当前候选 `originalServer` 域的 hosts 项与 nameserver-policy 规则，其余被剔除。
- 子进程由 `sanitizeChildEnvironment()` 白名单净化（仅运行所需的 PATH / SystemRoot / TEMP 等），不传 `VAULT_ADMIN_TOKEN`、云凭据、`NODE_OPTIONS` 等。
- `spawn` 后轮询各 loopback listener 就绪；启动失败、probe 异常或 AbortSignal 任一发生都会在 `finally` terminate 子进程树（Windows 先正常 kill，超时后 `taskkill /T /F`）并删除临时目录；正常结束也回收进程与临时目录。进程退出 hook 额外做一次 best-effort 同步清理。
- `runIsolatedProbes(options)` 返回 `{ observations, phaseA, phaseB, immUniqueProbedCount, engines }`。`options.probeNode` 可注入自定义执行器，`options.sleep/random` 让 Mock E2E 虚拟化 jitter；真实默认执行器由 `createDefaultProbeNode` 通过专属回环 HTTP listener 串行调用四个探针。
- `MihomoProbeCandidate` 必须同时带归一化节点与**内存中**的原始 `proxyConfig`；只写隔离临时配置，不写缓存/报告/manifest。`mihomoBinary` 默认取 `MIHOMO_BIN` 或 `mihomo`，不会下载。
- `cache?: { stateDir, mode?: "read-only"|"read-write", now?, requireAllCached? }`：接 `state/probe-cache.json`。每个节点按 probeType 命中未过期缓存即跳过该探针；AI 四个分步可分别命中；`read-only` 不写回；`requireAllCached:true` 时任何缺失直接 `CACHE_MISS`。若某阶段全部节点命中，该阶段完全不启动 Mihomo；只对仍需探测的节点分配 listener。

## `validator.ts`

`validateOfflineConfig({ mainYaml, providerSnapshots, mihomoBinary?, mihomoArgs?, timeoutMs?, tempRoot? })` 是三层总入口；`validateStaticStructure` 与 `validateRegexMatches` 也可以单独调用。

1. **静态结构**：YAML 解析、重名（节点/组）、悬空 `proxies` / `use` 引用、空组（无 proxies/use/include-all 来源）、自环与多组依赖环。
2. **正则实际命中**：对每个 `filter` / `exclude-filter` 先经 `compileRe2Pattern` 把 Go/RE2 头部 `(?i)(?m)(?s)` 转成 JS flags，再用对应 `use` Provider 快照的实际节点名计算有效命中，命中 0 个或正则非法即失败。
3. **离线内核**：只在 `mkdtemp(tmpdir()/tempRoot)` 临时副本里重写配置——把每个 `proxy-providers` 整段替换为 `{ type: file, path: ./providers/provider-N.yaml }`，快照写进临时目录；同时把远程 `type:http` `rule-providers` 换成同 behavior/format 的本地空 stub，不保留远程 URL/interval/header，**正式产物与输入 YAML 不会被改写**；再运行 `mihomo -t -d <tmp> -f <tmp>/main.yaml`。子进程环境同样白名单净化，带超时与进程回收，临时整目录最终删除。`no proxy-providers` 的最小校验配置也支持。

结果 `{ ok, issues, regexChecks, core }`；核心检查只有三层都通过才执行，任何一层失败都 `ok:false`。

## Vault 只读快照与漂移巡检（`inputs.ts`）

- `loadVaultReadOnlySnapshot({ policy, baseUrl, downloadToken, adminToken, fetchImpl?, timeoutMs?, signal? })`：
  - 只读 `GET /config/main/<DOWNLOAD_TOKEN>`，解析当前托管 `ImmTelecom` 的 `/managed-provider/imm/<sha256>/<token>`（或兼容 `/provider/imm/<token>`）引用、`dns` 与 `hosts`；随后只用同源下载链接读取 Flower Provider 与该托管 IMM 快照，托管路径的 64 位摘要必须等于下载内容 SHA-256。
  - `GET /api/providers` 只用于读当前 `main/flower/imm` 的 `latestVersion.versionId` 与 main 展示名；读取首尾各核对一次，版本变化则抛 `VERSION_CHANGED_DURING_READ`。该接口是本仓库 Vault 现有的只读版本元数据入口，需要 `VAULT_ADMIN_TOKEN`，但只发 GET，不写 Vault；token 不写状态、不传子进程、不拼接进错误消息。
  - **绝不调用** `GET /api/providers/main/versions/:id/yaml`；下载的 main 配置只用于提取托管 IMM 引用与 DNS/hosts，不写回 `private/main.source.yaml`。return 值包含 `baselineMainVersion`、`mainName`、`mainConfig{ yaml,sha256 }`、`providers.flower/imm{ yaml,sha256 }`、`immProviderUrl`、`dns?`、`hosts?`。
  - `extractVaultMainReferences` 只接受同一 Vault origin 且 token 匹配的 IMM Provider 路径；外部域名、凭据、查询串等直接拒绝。`parseProviderSnapshot` 同时返回归一化节点与仅供内存 runner 使用的 raw proxies。
- `inspectDrift({ policy, nodes, lastVerified?, mainSource?, baselineFingerprints?, baselineIngressIds? })` 是纯函数，不做网络/探针：
  - 优先取 `lastVerified.selections` 展平的三组 ID；没有 last-verified 时从当前原稿的 `E01/E02/E03 · …` 托管叶子组 `filter/exclude-filter + use` 对当前 Provider 快照实际匹配。
  - 同名节点仍在而指纹变化 → `NODE_FINGERPRINT_CHANGED`；旧选中 ID 消失且同 Provider 中有唯一相同基线指纹 → `NODE_RENAMED`；否则 `NODE_DELETED`。
  - 用 `nodeIngressIds` 基线比较每个 Edge 的已选 IMM 已知入口集合，原基线覆盖 ≥2 个入口而现在缺失 → `IMM_INGRESS_COVERAGE_DEGRADED`（无基线地图时对 Edge 01 做双入口基本检查）。没有指纹基线只发 info，不虚构指纹漂移；无任何选择来源才是 warning/`ok:false`。

## CAS 发布验收（`publisher.ts`）

`publishRun({ stateDir, baseUrl, downloadToken, adminToken, runId?, fetchImpl?, timeoutMs?, uploadTimeoutMs?, now? })` 仅消费已审阅产物：

1. 选择指定 run，或逆序选择 `state/runs` 中 manifest `validation.ok===true` 的最新 run；`validation.ok!==true` / blocked / 缺 `plan.json` 或 `main.generated.yaml` 一律 `RUN_NOT_VALIDATED` / `RUN_BLOCKED` / `ARTIFACT_INVALID`。`readRunArtifactText` 在解析前逐字节校验 manifest 的 SHA-256 + 字节数，绝不在发布时重新探测、重新规划或重新渲染。
2. 读取 manifest 中构建期 `baselineMainVersion` 与 `inputDigests.providers.flower/imm`，重新只读拉取 Vault 快照并比对摘要；漂移在任何 `POST` 之前以 `DEPENDENCY_DRIFT` 拦截。预检不拿“当前版本”提前替代 CAS。
3. 使用 `X-Vault-Expected-Version: <构建期baseline>`、`X-Vault-Name: <当前 main 展示名>`、`Authorization: Bearer <VAULT_ADMIN_TOKEN>` 调 `POST /api/providers/main/upload`，body 严格为不可变 `main.generated.yaml`。Worker 的冲突响应（400/409 且消息含刷新重试/版本变化）映射为 `CAS_CONFLICT`。
4. 对 `ok:true` 也不盲信：`mainConfigSync.status === "failed"` → `SYNC_FAILED`；`aggregateFailed === true` → `AGGREGATE_FAILED`；`settingsSaved === false` → `SETTINGS_NOT_SAVED`；缺 `ok:true`/data/versionId → `INVALID_UPLOAD_RESPONSE`。这些情况都**不**写 `last-verified.json`/`publish-receipt.json`，也不自动回滚。
5. 回读真实的 `GET /config/main/<DOWNLOAD_TOKEN>`：解析 YAML，要求三个外层组存在、预期隐藏组全部存在、整个 `proxy-groups` 与 `main.generated.yaml` 深度一致，且 `ImmTelecom.url` 恰为本 Vault 的 `/managed-provider/imm/<64hex>/<token>`、`path` 为 `./proxy_providers/imm-managed-<digest>.yaml`；不符 → `READBACK_MISMATCH`，不写验收状态、不自动回滚。
6. 上传超时/网络中断后**不重传**：先调用只读快照/元数据查询当前线上 main 版本，然后抛 `UPLOAD_OUTCOME_UNKNOWN`，错误 details 给 `currentMainVersion`、`retried:false`、`lastVerifiedWritten:false`；不能确认就明确要求人工核对。
7. 只有全部通过才原子写 `publish-receipt.json`（runId、baseline、新版本、依赖摘要、主配置/回读 SHA-256、`mainConfigSyncStatus`）和 `last-verified.json`（selections + 节点指纹/入口基线 + `verifiedAt`/`mainVersion`）。`readLastVerified`/`readPublishReceipt` 可回读；回执和错误 details 不含下载/管理 token。

## CLI（`src/cli.ts`）

`runCli(argv, io?)` 是纯入口（可测试注入 fetch/clock/gid），Docker 中由 esbuild 打包为单个 `edge-builder.mjs`。正式命令：

```text
edge-builder run [--from-cache | --probe | --reuse-verified] [--require-gid <gid>]
edge-builder publish [--run <run-id>]
edge-builder inspect [--local]
edge-builder serve [--host <host>] [--port <port>] [--require-gid <gid>]
```

- `run --from-cache`：完全离线，从本地 `private/` 的 policy/main.source/providers 文件加载，只消费未过期 probe cache（`read-only + requireAllCached`），不读 Vault、不启动 Mihomo；缺观测直接 `CACHE_MISS`，不会悄无声息地开始真实探测。
- `run`（默认）：从 Vault 只读加载快照，仍只消费 cache（缺失 `CACHE_MISS`），属于安全预览且不发布。提供 `VAULT_ADMIN_TOKEN` 时通过只读 `GET /api/providers` 锁定 `baselineMainVersion` 并校验读取期防漂移（`previewOnly: false`，审阅后可直接 `publish`）；未提供 `VAULT_ADMIN_TOKEN` 时允许仅凭 `VAULT_DOWNLOAD_TOKEN` 完成只读预览（`baselineMainVersion: null`、`previewOnly: true`，报告与摘要明确标示且不可直接 CAS 发布）。
- `run --probe`：Vault 只读加载后允许 runner 用隔离 Mihomo 对缓存缺失项作本机回环探测并回写 cache。
- `run --reuse-verified`：快速模式，跳过探针重测，直接沿用 `state/last-verified.json` 的上次可信节点选择（自动剔除当前快照中已消失的节点），重新应用最新宝塔底板并执行完整三层校验，供审阅后发布。
- `serve`：启动仅限内网 / Tailscale 访问的移动版 Web 控制台（`src/console-server.ts`、`src/console-ui.ts`、`src/diagnosis.ts`），默认必须设置 6 位以上的 `EDGE_CONSOLE_PASSCODE`；支持后台异步执行检测/重套底板/漂移巡检、一屏审阅节点增删清单、二次确认绑定 `runId` 发布，以及网络波动 / 配置变动 / 程序或改版三类失败归因与脱敏诊断包一键复制。
- `run` 串起：`run.lock` → 本地权威 main.source + 只读 Vault 快照/元数据（或 `--from-cache` 本地快照）→ runner 缓存/受控探测 → `buildPlan` → `patchMainYaml` → `validateOfflineConfig` → `writeRunArtifacts`。固定 run-id 下有 `plan.json`、`main.generated.yaml`、`report.md`、`validation.json`、`diff.json`；manifest 记录 `validation.ok`、baseline、输入摘要和选中节点指纹/入口基线。校验失败也会留下 `validation.ok:false` 的不可发布 run；blocked 只落 plan/report 且无主配置。
- 默认本地路径可用 `EDGE_PRIVATE_DIR`、`EDGE_STATE_DIR`、`EDGE_POLICY_PATH`、`EDGE_MAIN_SOURCE_PATH`、`EDGE_FLOWER_SNAPSHOT_PATH`、`EDGE_IMM_SNAPSHOT_PATH` 覆盖；可选 `EDGE_MAIN_SOURCE_URL` 配置后，`run` 与 `inspect` 会直接从该 URL 拉取原始 YAML 权威底稿（校验合法 YAML 与体积上限，失败直接 Fail-Closed 不回退本地文件，且错误信息/日志/报告/manifest 严禁回显 URL）；`--require-gid` 先于锁/Vault/网络执行，Windows 读不到 GID 时明确失败而非绕过。
- `publish [--run]` 只调 `publishRun`，不会读取本地 main.source 重新渲染。`inspect [--local]` 零真实节点探测：当设置了 `VAULT_BASE_URL` 与 `VAULT_DOWNLOAD_TOKEN` 且未传 `--local` 时，直接凭下载链接只读拉取 Vault 的 `/config/main/<token>`（提取托管 IMM 快照 URL）与 `/provider/flower/<token>`（不需要 `VAULT_ADMIN_TOKEN`）；未设置 Vault 环境变量或显式传 `--local` 时回退读取本地 `private/providers/*.yaml`，输出 JSON 报告（含 `snapshotSource`），存在 drift warning 返回码 1。
- 结果统一向 stdout/stderr 输出 JSON；错误对象 `{command,ok:false,error:{code,message,details?}}`，便于脚本判断，不打印 token/URL。

## iStoreOS Docker 封装（`deploy/edge-builder/`）

- `Dockerfile`：多阶段 `node:24-alpine`；`build` 阶段仅复制 `tools/edge-builder/src/` 并用固定 `esbuild@0.28.1` + `yaml@2.9.1` 打成一个 ESM；另一阶段用 `TARGETARCH` 选择官方 `MetaCubeX/mihomo` `v1.19.35` 的 amd64-compatible 或 arm64 `.gz`（`MIHOMO_VERSION` 可构建期固定覆盖）。runtime 不包含仓库 `src/`，也不含构建工具；入口 `tini → node /app/edge-builder.mjs`，`/tmp` tmpfs 供离线校验临时目录。
- `docker-compose.yml`：包含一次性 CLI 服务 `edge-builder` 与常驻移动控制台服务 `edge-console`（共享同一 `edge-builder:local` 镜像），均为 `user: "${EDGE_UID:-1000}:65534"`、`network_mode: host`、只读 rootfs、`no-new-privileges`，绑定 `../../private`（只读）与 `../../state`。
- `.env.example` 只有占位符；真实 `.env` 被 gitignore，无默认真实 Vault 地址/凭据。`EDGE_CONSOLE_PASSCODE` 为移动控制台启动必填口令（≥ 6 位）。
- `render-istoreos-direct.sh`（POSIX sh）：只读校验 `inet fw4` 的 `openclash_output` 与 `openclash_mangle_output` 存在 `meta skgid 65534 ... return`，提取真实 WAN IPv4 DNS 并为 `edge-builder` 与 `edge-console` 同时生成 `docker-compose.override.yml`，**不修改宿主机 fw4/DNS**。
- `check-direct.sh`（POSIX sh）：一次性只读容器预检，核验 GID 65534、Mihomo 版本、无 Fake-IP DNS 与 nft 计数器递增。
- `update-main.sh`（POSIX sh）：CLI 一键封装，支持 `probe` / `reuse` / `inspect` / `publish [run-id]` / `auto`，每次探测前自动刷新 WAN 直连 DNS override。
- `start-console.sh`（POSIX sh）：自动刷新 WAN 直连 DNS override、启动（或 `--build` 重建）`edge-console` 容器，并打印局域网 / Tailscale 统一访问地址。

```sh
# 在 iStoreOS 部署目录（deploy/edge-builder/）启动手机端移动控制台
sh ./start-console.sh --build

# CLI 一键命令示例
sh ./update-main.sh probe     # 完整检测并生成待审阅清单
sh ./update-main.sh reuse     # 仅重套宝塔底板（快速沿用上次可信节点）
sh ./update-main.sh inspect   # 零探测漂移巡检
sh ./update-main.sh publish   # 发布已校验的最新清单
```

## 必交测试

- `test/probes.test.ts`：本地 `127.0.0.1` Mock；YouTube SOCS/UA 请求头、结构化与真实风格不可用文本/购买 CTA/offerParams、同意墙、consent 302、256 KiB 截断、首字节后超时；IP 真实 company/asn JSON、带标签分数、hosting 字段与 type 回退、主源成功单请求、429/超时/非法/全挂三级降级、无明文 IP；Google `/sorry`、排除国、Gemini `/faq`+support 重定向/账号与同域白名单、ChatGPT `cf-mitigated`、ChatGPT 关闭、Claude 固定 `SKIPPED`；AI 分步缓存注入不发对应请求。
- `test/mock-e2e.test.ts`：88 Flower + 106 IMM；阶段 A 50 Flower、阶段 B 去重 14（cap 丢 2）；所有节点调用一次、同节点并发恒 1、Flower 并发 3 / IMM 并发 2、阶段顺序与跨组复用；独立回环端口、无 providers/groups/health-check 配置、环境净化、正常/Abort 后进程与临时目录清理；DNS/hosts 仅候选域；新增完整缓存命中（两阶段零引擎/零 probeNode）、部分 probeType 命中仍探测其他套件且不刷新 TTL、`flowerExcludePatterns` 预筛。
- `test/state.test.ts`：单实例锁竞争、活动/已退出 PID stale、幂等 release；cache key、TTL、过期清理、版本/类型/指纹 miss、IPv4/IPv6/凭据脱敏与损坏 fail-closed；last-verified 往返；manifest/artifact 探针、不可变/防覆盖/防穿越、SHA-256 篡改检测与清理 staging。
- `test/validator.test.ts`：静态错误、正则命中/排除/无命中、Go/RE2 `(?i)(?im)(?s)` flags、生成配置三层离线模拟通过；临时副本重写 Provider 与三类 `rule-providers`（yaml/text/mrs，MRS 解压后校验头）为本地空 stub、输入不变、环境净化、非法 `-t` 退出码、缺 Provider 快照与缺二进制 fail-closed。
- `test/mihomo-behavior.test.ts`：仅当本机存在离线二进制时执行，否则打印原因并 skip；全部目标、节点与上游代理都在 `127.0.0.1`。覆盖隐藏子组 `/proxies.hidden` 可见与 PUT 手动切换、Provider 原序、fallback 首层全挂切第二层及恢复回切、真实 `mihomo -t` 通过/非法配置非零退出。测试中的本地 HTTP 上游代理拒绝任何非 `127.0.0.1` 目标，从机制上防止误出网。
- `test/planner.test.ts` / `test/yaml-patcher.test.ts` / `test/reporter.test.ts` 已加入 Round 1 Review 的回归断言。
- `test/vault-publish.test.ts`：动态加载本仓库真实 Worker 与既有 `test/shadowrocket-fixture.ts` 的 `MemoryBucket`（未自定义理想 API），经 `/api/providers/.../upload` 建立真实 flower/imm/main 状态并 mock 的只有本地 DoH DNS 应答。覆盖正常 CAS + `mainConfigSync` + `/config/main` 回读 + 双状态落盘；并发 main 更新 CAS 冲突；imm 依赖漂移；`ok:true` 但 `mainConfigSync.status=failed`；上传响应后真实并发写入导致回读不一致；上传超时只查当前版本不重传（请求仍只 1 次）；artifact 篡改 SHA-256 在任何网络访问前被拦截。
- `test/cli-inspect.test.ts`：真实 `runCli` 串起本地 fixture + 完整 probe-cache + 离线 mock core 的 `run --from-cache` 并核对不可变 run/无 lock 残留；GID 拒绝；缺缓存 `CACHE_MISS` 不启动引擎；`inspect` 改名/删节点/指纹变化/ IMM 双入口退化告警且零 fetch；`publish` 对 SHA-256 篡改与 `validation.ok:false` run 的拦截。

## 环境现状与未执行项

- `test/mihomo-behavior.test.ts` 的 4 条真实内核回环测试已在本机通过离线 Mihomo Meta `v1.19.35`（经 `MIHOMO_BIN` 指向本机已有二进制，全部连接严格限定在 `127.0.0.1`）实测全绿；未设置 `MIHOMO_BIN` 且 `PATH` 无 `mihomo` 时仍自动 `SKIPPED` 且不联网下载。`npm` 根与工具的其余测试均不依赖该二进制。
- **未启动 Round 4**：没有在家庭宽带运行 `run --probe`（或 Docker override），没有真实机场订阅/节点探测，也没有执行过真实 Vault `publish`；所有发布验收都是 Worker + `MemoryBucket` + 本地 DoH mock。
- Docker 文件为交付配置，未在本机实际 `docker build`/`docker compose up`（未联网拉取镜像或 Mihomo）。`deploy/edge-builder/.env.example` 仅占位符，真实 `.env`、`private/`、`state/` 保持忽略。
