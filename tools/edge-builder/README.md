# Edge Builder（Round 2 · 离线探针、状态缓存与隔离 Mihomo 引擎）

严格按 [`docs/edge-builder-plan.md`](../../docs/edge-builder-plan.md) v4 的 Round 1 + Round 2 范围实现，并包含主架构师对 Round 1 的源码 Review 修补。

> 本轮**没有** CLI（`run` / `publish` / `inspect`）、CAS `publisher.ts`、Vault 发布器、`deploy/edge-builder/` Docker 封装或 Round 4 实测；这些属于 Round 3/4，未创建占位实现。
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

| 文件                                | 职责                                                                          |
| ----------------------------------- | ----------------------------------------------------------------------------- |
| `src/policy.ts`                     | policy 严格解析、默认值与校验                                                 |
| `src/inputs.ts`                     | 本地输入加载、节点归一化、稳定 `configFingerprint`、显式入口映射              |
| `src/planner.ts`                    | 纯函数 `buildPlan`：四态熔断、三出口规则、国家滞后、Fail-Closed               |
| `src/yaml-patcher.ts`               | `yaml` Document AST 无损补丁、受控 `use:` 重排、Diff                          |
| `src/reporter.ts`                   | 证据可见且严格脱敏的 Markdown 报告与托管组 Diff                               |
| `src/state.ts`                      | `run.lock`、`probe-cache.json`、`last-verified.json`、不可变 `runs/<run-id>/` |
| `src/probes/connectivity.ts`        | Edge 01 单次 204 连通/延迟探针                                                |
| `src/probes/youtube.ts`             | Edge 02 单请求流式 `/premium` 探针、TTFB、`gl`、广告标记                      |
| `src/probes/ip-meta.ts`             | ipapi.is → ipinfo.io → Cloudflare trace 三级降级；出口指纹                    |
| `src/probes/ai-purity.ts`           | IP → Google → Gemini → 可选 ChatGPT 的严格串行早停管道                        |
| `src/probes/http.ts`                | 含首字节计时、流式截断、超时/中止、HTTP CONNECT 的共享 HTTP 客户端            |
| `src/mihomo-runner.ts`              | 两阶段隔离调度、临时引擎配置、独立回环 listener、环境白名单、进程回收         |
| `src/validator.ts`                  | 静态结构校验 + 正则实际命中 + 临时副本离线 `mihomo -t`                        |
| `src/child-process.ts`              | 跨平台 PID 检测、子进程树终止、环境变量白名单、临时目录重试清理               |
| `test/support/mock-mihomo.mjs`      | Mock E2E 用的离线伪引擎，只监听 `127.0.0.1` 并记录配置/环境摘要               |
| `test/support/mock-mihomo-test.mjs` | Validator 用的离线 `-t` 伪内核，只检查临时副本                                |

## Round 1 源码 Review 收口

- [yaml-patcher.ts](src/yaml-patcher.ts)：三个外层根组只保留模板拥有的非冲突字段 `icon`、`exclude-type`、`disable-udp`、`interface-name`、`routing-mark`；Edge 01 额外保留 `exclude-filter`。旧外层 `url` / `interval` / `timeout` / `tolerance` / `lazy` / `filter`、Edge 02/03 旧 `use` 与其他未声明字段仍全部清理；隐藏子组仍全量重建。
- [planner.ts](src/planner.ts)：`CountryRankingEntry` 增加 `residentialFlower`（高纯净 Flower 中 `hosting === false` 数量，降序）与 `avgAbuserScore`（非降级有效分均值，升序，无有效分排在后面），顺序为 `flowerHealthy` → `distinctFlowerEgress` → `residentialFlower` → `avgAbuserScore` → ASCII 国家码。
- Edge 01 候选或任一组已选 IMM 节点存在 `ingressId=unknown` → `INGRESS_UNKNOWN` 为 warning；仅未入候选的非 Edge 01 库存 unknown → 同一代码降为 info。
- `decidePrimary` 的 `previous-below-min-depth` 分支中若 `top === previous`，现在 `keptPrevious=true`。
- [reporter.ts](src/reporter.ts)：无 `ipMeta.country` 时，节点表的“国家码”列回退展示 `YT:<gl>`（例如 `YT:RU` / `YT:IT`）；国家排名行增加住宅型数量与平均 abuserScore。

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

- `readLastVerified` / `writeLastVerified`：缺省返回 `null`，原子写入，结构校验失败抛 `LAST_VERIFIED_CORRUPT`。Round 2 只提供状态原语；按规范只有 Round 3 发布回读验收成功后才能写入。
- `writeRunArtifacts` 把输入 artifacts 先写进 `state/runs/.staging-*`，同时生成 `manifest.json`，最后整体 rename 到 `state/runs/<run-id>/`；目标已存在则拒绝覆盖（`RUN_EXISTS`），路径穿越、绝对路径、反斜杠、重复路径、非法 run-id 都拒绝。
- `RunManifest` 模型包含：`kind: "edge-builder-run-manifest"`、`runId`、`createdAt`、`baselineMainVersion`、`policyVersion`、`planStatus`、`inputDigests`（policy/mainSource/flower/imm 摘要）与 `artifacts[{ path, sha256, bytes }]`。
- `readRunArtifact` 先查 manifest，再校验 SHA-256 与字节数（`ARTIFACT_INTEGRITY`）；`readRunArtifactText`、`listRunIds`、`verifyRunArtifacts` 配套提供。

## 探针（`src/probes/`）

全部支持 URL 依赖注入；`ProbeHttpClient` 可整体替换，`proxyUrl` 可指向本地隔离 Mihomo 的 `http://127.0.0.1:<port>` 回环 listener。默认目标使用规范中的公开 URL，但仓库测试从未请求这些默认地址。

| 探针         | API                                                                                                                                                       | 语义                                                                                                                                                                                                                                                                                                                                                                  |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| connectivity | `probeConnectivity({ url?, timeoutMs?, signal?, httpClient?, proxyUrl? })`                                                                                | 单次 GET；仅 `204` 为 `PASS`，记录首字节延迟；429/5xx/超时/网络异常为 `UNKNOWN`                                                                                                                                                                                                                                                                                       |
| youtube      | `probeYoutube({ url?, timeoutMs?, signal?, httpClient?, proxyUrl? })`                                                                                     | 单次 GET `/premium`，必带 `Cookie: SOCS=CAI` 与 `Accept-Language: en-US,en;q=0.9`；边读边匹配，命中 `INNERTUBE_CONTEXT_GL`/`GL` 与 `premiumUnavailable` 即断流，最多 256 KiB。输出首字节 `ttfbMs`、`gl`、`premiumUnavailable`、状态与截断标记；明确 `premiumUnavailable=false` 才是恢复广告 `FAIL`，同意墙/字段缺失/结构异常/截断/超时均 `UNKNOWN`                    |
| ip-meta      | `probeIpMeta({ endpoints?: { ipapi?, ipinfo?, cloudflareTrace? }, timeoutMs?, signal?, httpClient?, proxyUrl? })`                                         | 主源成功不请求备源；429/超时/HTTP/结构错误自动降级 ipinfo.io，再降级 Cloudflare trace；两者成功都标 `degraded:true`、缺风险/住宅分；全挂 `UNKNOWN`。出口 IP 只在内存中计算 `fingerprintEgressIp`（SHA-256 前 16 hex），返回值/证据/缓存不含明文 IP                                                                                                                    |
| ai-purity    | `probeAiPurity({ endpoints?: { ipMeta?, google?, gemini?, chatgpt? }, timeoutMs?, signal?, httpClient?, proxyUrl?, chatgptEnabled?, blockedCountries? })` | 一个节点严格串行：ip-meta → 排除国硬早停 → Google → Gemini → 可选 ChatGPT；任何非 `PASS` 立即停止，后续明确 `SKIPPED`。Google 检查 `/sorry` 重定向、429、送中/送港；Gemini 检查地区不支持重定向/页面；ChatGPT 检查 `403`、`cf-mitigated: challenge`、地区封锁。`chatgptEnabled:false` 时 0 请求；`result.claude` 固定 `SKIPPED` 且含 `requests:0`，不参与任何网络请求 |

`probeAiPurity` 返回 `AiPurityResult`，其中 `ipMeta/google/gemini/chatgpt` 可直接写入 `PlannerObservations`，`state/facts` 是整条管道的四态摘要，`claude` 仅作零请求诊断字段。

## `mihomo-runner.ts`

- `buildIsolatedMihomoConfig({ candidates, ports, resolver? })` 是纯函数：验证节点配置指纹后，只内联本阶段候选 `proxies`；不使用 `proxy-providers`/`proxy-groups`/`health-check`/`url-test`/`fallback`；为每个候选创建唯一随机 `127.0.0.1` 端口 listener，并用内部别名 `eb-f-*`/`eb-i-*` 绑定该节点，避免并发串节点。
- `allocateLoopbackPorts(count)` 在所有临时 socket 仍绑定时一次性取齐不重复端口，再释放。并发槽位只取相应节点的专属 listener，因此同节点不能并行。
- 调度硬约束：
  - **Flower**：默认并发 `3`，仅允许 `1–5`；默认 jitter `500–1000ms`。
  - **IMM**：默认并发 `2`，仅允许 `1–4`；默认 jitter `1000–2000ms`；同一轮**跨 Edge 01/02/03 去重后硬上限 `14`**，不可配置放宽。
  - 单节点内所有套件（E01 connectivity、E02 youtube、E03 AI 串行管道）只进入一个任务、严格顺序执行。
- **阶段 A（Flower）**：从 88 个库存中只选择配置明确允许的 Flower 候选（示例为 50 个）；按低倍率/E02/E03 三个成员集合合并套件。跑完后用阶段 A 观测调用纯规划器，得到主选/备选国顺序。
- **阶段 B（IMM）**：仅面向阶段 A 确定的国家梯队、`edge01.imm`、`edge02.imm` 的白名单取并集；按 Edge 01 > 阶段 A 国家梯队 > Edge 02 的优先级排序、单节点三元组去重，再截断到 14；同轮共享节点只跑一次，同时保留其多个套件。非目标国和上限外 IMM 不进入引擎配置。
- 两个阶段各自启动一个**新的**隔离临时引擎，前一个在进入阶段 B 前已终止并清理；两阶段各自仅内联本阶段待测节点。
- `resolver?: { dns?, hosts? }` 用来传入托管 `main` 的解析片段；只保留能匹配当前候选 `originalServer` 域的 hosts 项与 nameserver-policy 规则，其余被剔除。
- 子进程由 `sanitizeChildEnvironment()` 白名单净化（仅运行所需的 PATH / SystemRoot / TEMP 等），不传 `VAULT_ADMIN_TOKEN`、云凭据、`NODE_OPTIONS` 等。
- `spawn` 后轮询各 loopback listener 就绪；启动失败、probe 异常或 AbortSignal 任一发生都会在 `finally` terminate 子进程树（Windows 先正常 kill，超时后 `taskkill /T /F`）并删除临时目录；正常结束也回收进程与临时目录。进程退出 hook 额外做一次 best-effort 同步清理。
- `runIsolatedProbes(options)` 返回 `{ observations, phaseA, phaseB, immUniqueProbedCount, engines }`。`options.probeNode` 可注入自定义执行器，`options.sleep/random` 让 Mock E2E 虚拟化 jitter；真实默认执行器由 `createDefaultProbeNode` 通过专属回环 HTTP listener 串行调用四个探针。
- `MihomoProbeCandidate` 必须同时带归一化节点与**内存中**的原始 `proxyConfig`；只写隔离临时配置，不写缓存/报告/manifest。`mihomoBinary` 默认取 `MIHOMO_BIN` 或 `mihomo`，不会下载。

## `validator.ts`

`validateOfflineConfig({ mainYaml, providerSnapshots, mihomoBinary?, mihomoArgs?, timeoutMs?, tempRoot? })` 是三层总入口；`validateStaticStructure` 与 `validateRegexMatches` 也可以单独调用。

1. **静态结构**：YAML 解析、重名（节点/组）、悬空 `proxies` / `use` 引用、空组（无 proxies/use/include-all 来源）、自环与多组依赖环。
2. **正则实际命中**：对每个 `filter` / `exclude-filter` 编译 JS RegExp，使用对应 `use` Provider 快照的实际节点名计算有效命中，命中 0 个或正则非法即失败。
3. **离线内核**：只在 `mkdtemp(tmpdir()/tempRoot)` 临时副本里重写配置——把每个 `proxy-providers` 整段替换为 `{ type: file, path: ./providers/provider-N.yaml }`，快照写进临时目录，**正式产物与输入 YAML 不会被改写**；再运行 `mihomo -t -d <tmp> -f <tmp>/main.yaml`。子进程环境同样白名单净化，带超时与进程回收，临时整目录最终删除。`no proxy-providers` 的最小校验配置也支持。

结果 `{ ok, issues, regexChecks, core }`；核心检查只有三层都通过才执行，任何一层失败都 `ok:false`。

## 必交测试

- `test/probes.test.ts`：本地 `127.0.0.1` Mock；YouTube 请求头、RU 通过 / IT 恢复广告、同意墙、256 KiB 截断、超时；IP 主源成功单请求、429/超时/非法/全挂的三级降级；无明文 IP；Google `/sorry` 早停、排除国早停、Gemini 地区封锁、ChatGPT `cf-mitigated: challenge`、ChatGPT 关闭无请求、Claude 固定 `SKIPPED`。
- `test/mock-e2e.test.ts`：88 Flower + 106 IMM 完整库存；阶段 A 只调度 50 个 Flower、阶段 B 去重目标仅 14 个（需要 16 个、cap 丢 2 个）；所有节点调用一次、同节点无并发、Flower 最大并发 3 / IMM 最大并发 2、阶段 A 全结束后才进入 B；共享 IMM 节点同时带三组套件；每个节点独立 loopback 端口；两个引擎配置无 providers/groups/health-check/url-test/fallback、内联数分别 50/14；子进程环境无 token/AWS secret/NODE_OPTIONS；正常结束后进程不存在、临时目录为空；Abort 中止后同样清理；DNS/hosts 只保留候选域。
- `test/state.test.ts`：单实例锁竞争、活动/已退出 PID stale、幂等 release；cache key、TTL、过期清理、版本/类型/指纹 miss、脱敏与损坏 fail-closed；last-verified 往返；manifest/artifact 探针、不可变/防覆盖/防穿越、SHA-256 篡改检测与清理 staging。
- `test/validator.test.ts`：静态错误、正则命中/排除/无命中、生成配置三层离线模拟通过、输入不变、临时副本重写与环境净化、非法 `-t` 退出码、缺 Provider 快照 fail-closed。
- `test/mihomo-behavior.test.ts`：仅当本机存在离线二进制时执行，否则打印原因并 skip；全部目标、节点与上游代理都在 `127.0.0.1`。覆盖隐藏子组 `/proxies.hidden` 可见与 PUT 手动切换、Provider 原序、fallback 首层全挂切第二层及恢复回切、真实 `mihomo -t` 通过/非法配置非零退出。测试中的本地 HTTP 上游代理拒绝任何非 `127.0.0.1` 目标，从机制上防止误出网。
- `test/planner.test.ts` / `test/yaml-patcher.test.ts` / `test/reporter.test.ts` 已加入 Round 1 Review 的回归断言。

## 留给 Round 3 的连接点

1. `runIsolatedProbes` 接受 policy、归一化节点 + 内存 raw proxyConfig、last-verified，返回 planner 可直接消费的观测；CLI 组装时可自行把它与 `buildPlan` / `patchMainYaml` / `validateOfflineConfig` 串联。
2. `writeRunArtifacts` 的 manifest 已预留 `baselineMainVersion` 与输入摘要；发布前依赖漂移检查、CAS、Vault 回读与 `writeLastVerified` 的调用策略属于 Round 3 `publisher.ts`。
3. 未新增 `cli.ts`、`publisher.ts`、`deploy/edge-builder/`，也未启动 Round 4 实测。
