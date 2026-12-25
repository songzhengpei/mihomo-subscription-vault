# Edge Builder（Round 1 · 纯离线骨架）

严格按 [`docs/edge-builder-plan.md`](../../docs/edge-builder-plan.md) v4（commit `0ae4662`）的 Round 1 范围实现。
本轮只包含纯函数规划、输入归一化、AST 无损补丁与脱敏报告；**没有**探针、Mihomo 引擎、CLI、Vault 发布或 `deploy/edge-builder/`（这些属于 Round 2/3）。

> 安全边界：本目录的代码与测试只使用 `.example` / `.example.invalid` 占位符和本地 Mock；
> 不发起任何网络请求，不读取真实订阅、专属 DoH 或真实节点。
> 真实 `private/`、`state/`、`out/`、`.env` 已被 `.gitignore` 排除。

## 验证命令

```powershell
# 独立 typecheck（根 tsconfig 不覆盖 tools/）
node node_modules/typescript/bin/tsc -p tools/edge-builder/tsconfig.json --noEmit

# 独立 vitest（root 固定在 tools/edge-builder）
node node_modules/vitest/vitest.mjs run --config tools/edge-builder/vitest.config.ts
```

## 当前文件

| 文件                  | 职责                                                                                                                  |
| --------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `src/policy.ts`       | policy 严格解析、默认值、命名/前缀/国家码/阈值校验                                                                    |
| `src/inputs.ts`       | 本地文件加载、Provider 节点归一化、稳定 `configFingerprint`、按 `originalServer` 显式映射 `ingressId`、主配置拓扑读取 |
| `src/planner.ts`      | 纯函数 `buildPlan`: 四态统计与熔断、Edge 01/02/03 规则、国家滞后、Fail-Closed、`plan.json` 结构                       |
| `src/yaml-patcher.ts` | 基于 `yaml` `parseDocument` 的托管组 AST 补丁、受控 `use:` 重排、托管组 Diff、阻断态拒绝渲染                          |
| `src/reporter.ts`     | 证据可见的 Markdown 报告（节点名/机场/国家/TTFB/四态/淘汰原因）与托管组 Diff；仅对敏感项严格脱敏                      |
| `test/*.test.ts`      | planner / yaml-patcher / inputs / policy / reporter 全部为本地离线测试                                                |

## `policy.example.yaml` 速览

- `providers.name / order`：Provider 名与规范 `use:` 顺序。
- `managed.groups`：三个外层托管策略组名；`managed.reorderUse`：仅这些组允许被重排 `use:`（单 Provider 组不会补全第二个）。
- `naming`：隐藏子组名，校验统一保留前缀 `E01 ·` / `E02 ·` / `E03 ·`（自动组为 `⚡ E0x ·`）。
- `ingresses.<provider>[]`：`{ id, originalServers[] }`，**精确匹配** `originalServer`；映射不到即 `unknown`，绝不按节点名猜测。
- `candidates`：`flowerLowMultiplier`、E01/E02 IMM 白名单、E02/E03 Flower 可选白名单、E03 IMM 按国白名单。
- `edge02.adFreeRegions`：政策数据白名单（可配）；排序逻辑里没有国家名分支，只有实测 TTFB 与 `gl` 白名单。
- `edge02.preferredPatterns`：默认 `[]` 的临时偏好；仅能把已过全部门槛的节点提升到优选层。
- `edge03` 滞后参数：`minHealthyDepth`（默认 3）、`leadNodes`（默认 2）、`leadEgressDomains`（默认 2）、`maxTiers`（2–3）。
- `probes.chatgpt.enabled`：Edge 03 第 4 步开关；`probes.claude.enabled` 显式保留、默认 `false`，设为 `true` 会在 policy 校验阶段报错（Claude 暂未启用，0 请求）。
- `healthCheck`：仅写入自动子组（外层 `select` 不写 `url` / `interval`，避免全量后台测速）。

## `NormalizedNode`

```ts
interface NormalizedNode {
  id: `${"flower" | "imm"}::${displayName}`;
  provider: "flower" | "imm";
  providerName: string; // proxy-providers key, e.g. Flower / ImmTelecom
  displayName: string; // exact node name used in filter regex
  originalServer: string; // provider snapshot server, before any local rewrite
  port: number;
  protocol: string; // proxy `type`, e.g. ss / anytls
  ingressId: string; // explicit map id, or "unknown"
  configFingerprint: string; // sha256 of all config except `name`
  sourceOrder: number; // original provider order, preserved within a layer
}
```

`configFingerprint` 只输出摘要，不复制密码、UUID、SNI、URL 等原始配置；同 Provider 内重名直接拒绝。

## `plan.json` 结构摘要

```
Plan {
  schemaVersion: 1, kind: "edge-builder-plan", status: "ok"|"degraded"|"blocked",
  policyVersion,
  providers: { names: {flower,imm}, order: ProviderKey[] },
  managed: { groups: {edge01,edge02,edge03}, reorderUse: string[], hiddenPrefixes: ["E01","E02","E03"] },
  inventory: { total, providers: { total, ingressCounts, unknownIngress } },
  guard: {
    status: "clear"|"frozen"|"blocked",
    frozenEdges, failClosedEdges, baselineAnomaly, unknownRatioLimit,
    probes: Record<"connectivity"|"youtube"|"ipMeta"|"google"|"gemini"|"chatgpt",
                   { attempted, pass, fail, unknown, skipped, unknownRatio, tripped }>
  },
  edges: { edge01, edge02, edge03 },      // groupNames / frozen / effectiveNodes / counts / 可解释摘要
  selections: { edge01, edge02, edge03 }, // 仅选中的 NodeId；可写入 last-verified.json
  groups: ManagedGroupSpec[],             // 交给 yaml-patcher 的完整策略组定义
  alerts: { code, severity, edge?, message }[]
}
```

- `edges.edge01.ingressCoverage`：确认入口 ids、unknown 选中数、独立出口指纹数。
- `edges.edge02`: `preferredType`、`toleranceMs`、`thresholds`、`ttfb{minMs,maxMs}`、`preferredPatternMatches`。
- `edges.edge03`: `ranking[]`（仅 Flower `flowerHealthy` + `distinctFlowerEgress`）、`hysteresis`、`tiers[]`（国家、组名、子组名、各类计数）、`degradedIpMeta`。
- `groups` 的条目只含已定义的字段（如 `filter` / `use` / `tolerance` 等），每个隐藏自动子组都有 `hidden: true`；没有入选节点的 tier / 叶子组不会生成，父层 `proxies` 只引用实际存在的组。被 Fail-Closed 的根 `select` 可能没有子项，但 `yaml-patcher` 会拒绝渲染。
- `lastVerifiedFromPlan(plan)` 生成 `{ schemaVersion: 1, selections }`，Round 3 写入 `state/last-verified.json`。

## Reporter 调用约定

`renderReport({ plan, policy, nodes, observations, diff?, extraWarnings? })` 需要传入归一化节点、观测与 policy，才能产出逐节点明细。报告保留 displayName、机场、国家码、TTFB、connectivity 延迟、四态结论、淘汰原因与托管组 Diff；`observations.evidence` 从不渲染，`originalServer`、明文出口 IP、Token、密码/UUID、专属 DoH 与原始异常响应体只在严格脱敏边界内处理。URL 字段会去除 userinfo、隐藏 query、遮蔽疑似订阅/DoH 路径及不透明路径段。

## Round 1 关键语义（实现依据）

1. **四态**：只有 `PASS` 能入选；`FAIL` 是明确负面证据；`UNKNOWN` / `SKIPPED` 不给正证据但也不当“死亡”。`attempted = PASS+FAIL+UNKNOWN`，`unknownRatio = UNKNOWN/attempted`，**严格大于** `maxUnknownRatio`（默认 0.5）才熔断。
2. **熔断**：`connectivity → Edge 01`、`youtube → Edge 02`、`ipMeta/google/gemini/chatgpt → Edge 03`。被冻结的出口组使用 `last-verified` 的 selection（只剔除当前快照不存在的节点并告警）；没有 last-verified 则 Fail-Closed，绝不拿本轮 fresh 选择顶替。
3. **核心基线异常**：配置的 Flower 低倍率基线节点本轮有效 `connectivity=PASS` 数为 **0**（全 FAIL、全 UNKNOWN、FAIL+UNKNOWN、含 SKIPPED/未观测等所有情况）时，额外冻结 Edge 01 自动重排并报 `E01_BASELINE_ANOMALY`（error）。只要仍有至少一个 PASS 就不触发。
4. **有效节点数**：指实际进入自动/分层选择的已证实节点数（外层 `use` 的全量 Provider 只用于紧急手动接管，不计入有效数）；任一必需组为 0 → `status: "blocked"`，`yaml-patcher` 抛 `PlanBlockedError` 拒绝渲染。
5. **Edge 01**：外层 `select` 的 `proxies` 第一个固定为 hidden `fallback` 自动组，其后是原模板保留下来的地区组（按原顺序；仅移除 E01 保留命名空间的旧生成项）；`use` 按 `providers.order`。自动组只指向 Flower 低倍率 + IMM 精选两个 hidden `fallback` 叶子，不含 Flower 普通节点。IMM 选择按“新入口权重 2 + 新落地指纹权重 1 → 延迟 → Provider 原序”贪心，再按 Provider 原序放回叶子 filter。
6. **Edge 02**：准入门槛 = `PASS` + `premiumUnavailable === true` + `gl` 命中 policy 白名单 + `0 ≤ ttfb ≤ maxTtfbMs`；TTFB `≤ preferredTtfbMs` → 优选（`url-test`，tolerance 默认 80ms），否则 → 备选；IMM 进兜底组。临时 `preferredPatterns` 只能提升已符合全部准入门槛的 Flower/IMM 节点，不绕过任何门槛。报告与选择均不做“某国家优先”的硬编码。
7. **Edge 03**：`ipMeta PASS`（必须拿到有效国家、不在硬排除列表）+ `google PASS` + `gemini PASS` +（启用时）`chatgpt PASS` 才算高纯净。国家排名**只统计高纯净 Flower**的节点深度 + egress 指纹去重数（`egressUnknown` 单列），IMM 数量不参与。`hysteresis`（收紧版）：上一轮主选仍 ≥`minHealthyDepth` 时，挑战国必须先在 Flower-only 排名中严格排在当前主选国前，且满足 `nodeLead ≥ leadNodes` **或** `(nodeLead ≥ 0 且 egressLead ≥ leadEgressDomains)` 才切换；否则保持当前主选国。排名更低的“挑战国”即使 egress 更多也不能顶替。T1→T2→… 严格按国家先后；国内层序固定 `Flower 低倍率 → Flower 常规 → IMM 兜底`，每个子组只含同一国家节点。
8. **YAML 补丁**：只改托管外层组、`E01/E02/E03` 保留命名空间中的生成组（旧生成组清理）、以及 `managed.reorderUse` 明确列出的 `use:`。未托管区域（DNS/hosts/rules/锚点/别名）保持原 AST 节点不动；复用已有标量/序列节点以保留注释。测试包含 `&airportPrivateDNS` 锚点、别名、注释，以及两轮连续（含重建 plan 后的第二轮）字节级 SHA-256 相等。
9. **脱敏报告**：默认保留节点 displayName、机场、国家码、TTFB/connectivity 延迟、逐节点四态结论、淘汰原因、托管组名与 filter/Diff；仅严格隐藏订阅 URL、Token、密码/UUID、`originalServer`、明文出口 IP、专属 DoH 与原始异常响应体。`observations.evidence` 从不进入报告；URL 字段的 userinfo、query、疑似订阅/DoH 路径与不透明长令牌段会被脱敏。

## 明确留给主架构师确认的实现取舍

v4 未规定 `policy.yaml` / `plan.json` 的精确字段名与部分阈值语义，本轮按上述结构落地，请复核：

1. **高纯净**的默认闭合为 `ipMeta + google + gemini + 启用时 chatgpt` 全 PASS；`rejectHosting` 默认 `false`、`maxAbuserScore` 默认 `null`，避免臆造阈值。主源降级时只在报告中提示，不施加硬阈值。
2. **“显著领先”**（按主架构师本轮收紧意见实现）：挑战国须在 Flower-only 排名中严格先于当前主选国，且 `nodeLead ≥ leadNodes`（默认 2）**或** `nodeLead ≥ 0 && egressLead ≥ leadEgressDomains`（默认 2）；“独立出口域”用探测层给出的不透明 `egressFingerprint` 去重。
3. **基线集体异常 / 熔断无 last-verified**：按 Fail-Closed 处理，不拿 fresh 结果绕过。基线异常按“Flower 0.2x 有效 PASS 数为 0”触发（不是只在全 FAIL 时触发）。
4. **有效节点数**不包含外层 `use` 的全量 Provider 托底（否则 Edge 01 永远不会 Fail-Closed）。
5. **Edge 01 “不同落地 IP”**：204 探针本身看不到出口 IP；`ConnectivityFacts.egressFingerprint` 为可选（Round 2 可接缓存指纹）。缺失时只能保证入口/延迟多样性，并在 `ingressCoverage` 如实显示而不是虚构。
6. **`preferredPatterns`** 仅作为“已合格节点的临时优选提升”，不绕过白名单/广告/TTFB 门槛；默认空。
7. **E03 T3**：`maxTiers` 支持 2–3（默认 2）；`Edge 03` 子组名按规范示例用 `E03 · T{n} · <suffix>`，不重复嵌国家码。
8. **政策默认国家名单**（`adFreeRegions` 的 `RU,CN,AL,MD,MM,BA,BS,AM` 与 E03 排除名单）作为可配默认值放在 `policy.ts` / 示例中；TTFB 分级与排序代码不含任何国家名分支。
9. **Reporter 的数据入口**：为了让逐节点国家码/TTFB/四态/淘汰原因可见，`renderReport` 现在要求调用方同时传入 `policy`、`nodes` 与 `observations`；Round 2 CLI 组装报告时需带上同一轮原始观测（原始 `evidence` 不渲染）。

Round 2/3 不在本轮范围内，未创建对应模块或占位实现。
