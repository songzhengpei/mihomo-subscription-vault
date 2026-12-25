# Mihomo 主配置 `Edge 01 / 02 / 03` 自动化筛选与生成系统设计方案（v3 · 架构收口定稿）

> 文档状态：已完成独立架构复审与收口定稿，待拍板后进入 M1（云端实现与纯本地 Mock / 离线内核验证）。  
> 文档中的所有域名、节点名、Token 与配置路径均为占位示例，不包含任何生产凭据或真实订阅链接。

---

## 1. 系统定位与不可逾越的边界

本工具定位为一个**独立、轻量、可随时停用的本地自动化配置构建 CLI**：读取权威本地模板与订阅中心缓存快照 → 在国内家庭宽带低频克制探测 → 生成可解释的 `plan.json` 与无损补丁后的 `main` 配置 → 本地校验 → 由用户显式确认后发布至统一订阅中心。

核心硬边界：
1. **核心业务零侵入**：`src/` 保持 `main` `d83bbb0` 冻结不动；新代码完全隔离在 `tools/edge-builder/`（含独立 `tsconfig.json` / `vitest.config.ts`）与 `deploy/edge-builder/`。
2. **明确单一权威编辑权（Single Source of Truth）**：
   - **本地私有原稿 `private/main.source.yaml`** 是主配置的唯一权威编辑源（人工维护 DNS、规则、锚点与 Provider；Edge Builder 仅更新声明托管的策略组区域）。
   - **Vault（统一订阅中心）** 承担分发、版本留痕、托管同步与只读快照缓存。
   - **禁止**使用 `GET /api/providers/main/versions/:id/yaml` 作为无损编辑原稿（经核实该接口返回经 `yaml.dump(noRefs: true)` 重序列化的 `profile.yaml`，会丢失手写注释与 `&airportPrivateDNS` 锚点，破坏 `imm-main-sync` 托管同步）。
3. **三条清晰的网络与风控边界（实事求是，不含糊承诺）**：
   - **云端开发 / CI 阶段**：100% 离线与本地 Mock，**0 外部真实请求**，严禁访问个人机场订阅、专属 DoH 或真实机场节点。
   - **家庭宽带探测阶段**：Builder **0 机场订阅面板拉取**（只读本地文件或 Vault 已缓存快照）；仅在家庭宽带直连（iStoreOS `GID 65534`）下启动最小隔离 Mihomo，按需正常连接本次精选候选节点（IMM 仅 6–10 个候选，仅解析其用到的 2 个入口域名，与正常单客户端上网行为一致）。
   - **显式发布阶段（`publish`）**：承认调用 `POST /api/providers/main/upload` 会按现有 Vault 机制触发 `imm-main-sync` 与派生同步（已由家庭中继 v2 保护其解析出口走家庭宽带），并在发布前确认链路状态、发布后执行回读验收。

---

## 2. 上游拓扑、Mihomo 语义与排序契约

### 2.1 两家机场拓扑与流量定位
- **Flower（主力，大流量优先）**：约 88 个有效节点（`ss`），3 个入口（`gz` / `sh` / `bj`）。全局优先走 Flower。
- **IMM（ImmTelecom，少流量、严风控，仅作兜底与少量精选）**：约 106 个有效节点（`anytls`），2 个独立国内入口，使用个人专属 DoH。**严禁全量扫描**。
- **三个出口组流量体量**：`Edge 01`（主力日常） > `Edge 03`（AI 与 Google） > `Edge 02`（YouTube 去广告）。

### 2.2 Mihomo 排序与健康检查契约（收口修正）
1. **层间严格有序，同层保留 Provider 原顺序**：
   - Mihomo `filter` 只过滤不重排。为避免给每个单节点建隐藏组导致健康检查膨胀，**第一版明确约定：评分决定“入选资格”与“层间优先级（`proxies:` 顺序）”，同一隐藏子组内部保持 Provider 原有顺序**。
   - 如个别场景确需细分优先级（例如 `Edge 01` 的 IMM 双入口先后顺序、`Edge 02` 的 Flower 荷兰 01/02 置顶），仅按极少逻辑分层（2–3 个隐藏子组）表达，绝不按单节点铺开。
2. **受控修正 `use:` 顺序**：
   - 不全局盲扫所有策略组；仅对 `policy.yaml` 中显式声明的 `managed.reorderUse` 列表将 `[ImmTelecom, Flower]` 修正为 `[Flower, ImmTelecom]`。
3. **动态 Provider 引用 + 离线漂移检查**：
   - 隐藏子组继续通过 `use:` + 精确转义正则 `filter:` 引用 Provider，保持与后续机场订阅更新自动兼容；同时提供零探测命令 `edge-builder inspect` 随时检查机场是否改名或删除了已选节点。
4. **运行时健康与构建期纯净度的真实语义**：
   - 明确约定：`Edge 03` 的“严格锁单国家”语义为——**在最近一次可信构建确定的高纯净国家与节点名单内，按 Mihomo 运行时健康检查结果执行同国内故障转移**；构建完成后的实时出口变化由后续低频重跑或手动触发收敛。

---

## 3. 目录结构与极简 CLI 交互（拒绝碎片化体验）

### 3.1 独立工程目录
```text
mihomo-subscription-vault/
├── tools/edge-builder/           # 独立 TypeScript 子工程（零改动 src/）
│   ├── tsconfig.json             # 独立类型检查配置
│   ├── vitest.config.ts          # 独立测试配置（含本地 Mock 与 Worker 集成测试）
│   ├── policy.example.yaml       # 策略、探针开关、显式入口映射与白名单模板
│   ├── src/
│   │   ├── cli.ts                # 极简 CLI：run / publish / inspect
│   │   ├── policy.ts             # 策略校验与默认值
│   │   ├── inputs.ts             # 本地权威原稿 + Vault 只读快照加载 + 节点身份归一化
│   │   ├── state.ts              # 轻量状态管理（lock、cache、last-verified、runs/）
│   │   ├── mihomo-runner.ts      # 临时隔离 Mihomo（仅内联候选子集、禁后台 health-check）
│   │   ├── probes/
│   │   │   ├── connectivity.ts   # Edge 01：单次轻量 204 连通/延迟
│   │   │   ├── youtube.ts        # Edge 02：单次轻量 GET /premium（流式截断）
│   │   │   └── ai-purity.ts      # Edge 03：串行早停管道（IP/ASN → Google/Gemini → OpenAI；Claude 默认关）
│   │   ├── planner.ts            # 纯函数规划器：四态判定 + 熔断 + 国家滞后 → plan.json
│   │   ├── yaml-patcher.ts       # yaml Document AST 无损补丁器（保注释/锚点）
│   │   ├── validator.ts          # 静态结构校验 + 有效命中核对 + 离线 mihomo -t
│   │   ├── reporter.ts           # 默认脱敏的 Markdown 报告与托管组 Diff
│   │   └── publisher.ts          # 构建期 CAS 上传 + 同步状态判定 + 分发回读验收
│   └── test/
│       ├── planner.test.ts       # 规划、四态熔断、国家滞后、双入口约束单元测试
│       ├── yaml-patcher.test.ts  # AST 保注释/保 &airportPrivateDNS 锚点幂等测试
│       ├── mock-probe.test.ts    # 本地 Mock 88 Flower + 106 IMM 端到端探测测试
│       ├── mihomo-behavior.test.ts # 固定版本 Mihomo 离线回环行为验证（顺序/切/回切/空组）
│       └── vault-publish.test.ts # 直接复用现有 Worker 测试设施验证 CAS/部分失败/回读
└── deploy/edge-builder/          # iStoreOS Docker 直连封装（首选生产探测环境）
    ├── Dockerfile                # node:24-alpine + 固定版本官方 Mihomo
    ├── docker-compose.yml        # user: "${EDGE_UID:-1000}:65534" 宽带直连 + 私有卷挂载
    └── .env.example
```

### 3.2 极简 3 命令工作流（兼顾体验与确定性）
既保留“**发布的是已审阅的确定产物，绝不在发布时悄悄重测**”，又避免把日常使用拆成 6–7 条繁琐命令：

1. **`edge-builder run`**（默认一键预览，**不发布**）
   - 自动完成：环境防呆检查 → 锁定快照与构建期基准 `mainVersion` → 加载缓存 / 家庭宽带受控探测 → 生成不可变 `plan.json` → 无损渲染 `main.generated.yaml` → 静态 + `mihomo -t` 校验 → 输出 `report.md` 与托管组 Diff。
   - 常用参数：
     - `--from-cache` / `--offline`：零真实探测，直接复用已有观测结果重算 `plan.json` 与重渲染（调排序策略极快）。
     - `--probe`：显式允许真实网络探测（在非明确配置自动探测时提供清晰边界，避免误触）。
2. **`edge-builder publish [--run <id>]`**（显式发布已审阅产物）
   - 默认读取最近一次通过校验的运行目录（或指定 `--run <id>`），**绝不重新探测或重新渲染**：
   - 复核 `flower` / `imm` 快照摘要是否漂移 → 携带**构建开始时记录的 `baselineMainVersion`** 作为 `X-Vault-Expected-Version` 上传 → 校验响应体中的 `mainConfigSync` / `aggregateFailed` / `settingsSaved` → 回读 `GET /config/main/<DOWNLOAD_TOKEN>` 核验目标策略组与托管引用 → 通过后更新 `state/last-verified.json` 并归档发布回执。
3. **`edge-builder inspect`**（零真实探测的配置漂移巡检）
   - 仅读本地原稿与 Vault 已缓存快照，检查当前线上 `Edge 01 / 02 / 03` 已选节点是否被机场改名、删除、或破坏双入口覆盖。适合挂高频/每周定时巡检，完全零风控成本。

### 3.3 双环境支持定位
- **iStoreOS Docker（`GID 65534`）**：**首选正式探测与定时运行环境**（复用现有家庭中继的宽带直连网络基础；支持手动 `docker compose run --rm` 与宿主机低频 crontab）。
- **国内 PC 本地 CLI**：原生共享同一套代码，适合离线调策略、运行 `inspect`、或在用户确认本机处于国内直连（未开全局代理套娃）时应急运行，无需额外跨平台复杂封装。

---

## 4. 防风控、并发与节点模型设计

### 4.1 节点统一身份模型（解耦名称、原始域名与逻辑入口）
所有节点在加载后统一归一化为：
```ts
interface NormalizedNode {
  provider: "Flower" | "ImmTelecom";
  displayName: string;          // 当前节点名称（用于最终 filter 正则）
  originalServer: string;       // 原始 server 字段（域名或 IP）
  port: number;
  protocol: string;
  ingressId: string | "unknown";// 逻辑入口：优先由 policy 显式映射，其次原始 server 特征，绝不纯靠名称猜
  configFingerprint: string;    // 协议/地址/端口/TLS 核心指纹（用于检测“同名换实”漂移与缓存键）
}
```
- **IMM 双入口识别**：优先在 `policy.yaml` 中维护显式逻辑入口映射（按 `originalServer` 域名/模式或显式分组白名单）；当无法可靠识别时标为 `unknown`，在报告中提示“双入口覆盖未确认”而不虚构覆盖成功。

### 4.2 家庭宽带并发与轻量硬护栏
取消过度复杂的 6 维持久化账本，保留 **3 道简单且绝对可靠的硬护栏**：
1. **单实例文件锁（`state/run.lock`）**：防止手动与定时任务并发重入。
2. **单节点内严格串行 + 节点级低并发（4–5）+ 抖动间隔**：
   - 同一个节点上的探针请求严格顺序执行，绝不并发。
   - **Flower**：节点级并发默认 **`4`（范围 `1–5`）**，单节点完成后随机抖动 `0.8–1.5s`。
   - **IMM**：**绝不扫全量 106 个节点**；先合并 `Edge 01 / 02 / 03` 全部 IMM 需求并去重，代码层硬限单轮总候选数 **`immMaxNodesPerRun`（默认 `10`）**，以并发 **`4`（范围 `1–5`）** + 节点间抖动 `1.5–3s` 慢测。
3. **临时隔离 Mihomo 引擎**：
   - 仅将本次待测候选子集内联写入临时配置，**不挂 `proxy-providers`、禁用全部 `health-check` / `url-test` / `fallback`**，彻底杜绝 Mihomo 启动时全量并发测速 194 个节点。
   - 为活跃并发槽位（4–5 个）分别绑定独立回环端口（`127.0.0.1` 随机端口 + `listeners` 定向绑定对应 proxy），避免并发切换全局 selector 导致探针串节点。
   - 复用托管 `main` 的 `dns` / `hosts` 解析配置（仅作用于这 6–10 个候选节点的入口域名，无全量 DNS 洪泛），并严格限制子进程环境变量（**绝不向 Mihomo 子进程传入 `VAULT_ADMIN_TOKEN`**）。

### 4.3 持久化目录与缓存键
```text
private/                        # 已加入 .gitignore，绝不入库
├── main.source.yaml            # 唯一权威主配置原稿
├── policy.yaml                 # 个人策略、IMM 白名单与入口映射
└── .env                        # 运行时凭据（仅 publish 读取 ADMIN_TOKEN）

state/                          # 已加入 .gitignore，权限 0700
├── run.lock                    # 单实例运行锁
├── probe-cache.json            # 观测缓存（键含 configFingerprint + probeVersion）
├── last-verified.json          # 上一次回读验收通过的可信发布记录与规划快照
└── runs/<run-id>/              # 不可变单轮产物（manifest / plan / report / main.generated.yaml）
```
- 短期缓存 TTL（如连通性 `6h`、YouTube `12h`、AI `24h`）用于防止调试和短时重跑重复发包；`last-verified.json` 承担跨周对比、国家滞后与熔断回退。

---

## 5. 精简探针矩阵、四态判定与熔断机制

### 5.1 四态观测模型与整轮熔断（吸收 P1 核心防误杀机制）
所有探针统一返回四态之一，绝不把“外部接口挂了/限流了”当成“节点全坏了”：
- **`PASS`**：获得明确正面证据（可入选）。
- **`FAIL`**：获得明确负面证据（如确认地区封锁、确认恢复广告、命中 `/sorry` 验证码，可淘汰）。
- **`UNKNOWN`**：超时、第三方 IP 接口限流、页面结构异常变化、解析失败等证据不足情况（**不触发直接淘汰**）。
- **`SKIPPED`**：该探针未启用（如 Claude）、早停跳过或未纳入候选（不作负面计分）。

**整轮熔断保护**：
- 若某公共外部探针接口在单轮内大面积返回 `UNKNOWN`（如超过 `50%` 候选节点），判定为**外部探针服务异常**，自动冻结受影响出口组（保留 `last-verified.json` 中上一次可信的节点清单）并标红告警。
- 若原有可信核心节点集突发集体异常（例如 Flower 4 个 0.2x 节点同时全挂，大概率是瞬时线路/家庭网络抖动），冻结自动重排并告警，等待人工确认。
- 任一必需出口组（`Edge 01 / 02 / 03`）最终有效节点数为 0 时，**硬失败（Fail-Closed）**，禁止发布且不可用 `--force` 绕过。

### 5.2 精简低请求探针矩阵（早停 + 默认关 Claude）

| 出口组 | 候选范围 | 单节点最大 HTTP 请求 | 探针逻辑与早停 |
| :--- | :--- | :--- | :--- |
| **`Edge 01`** | Flower 4 个 `0.2x` + IMM 白名单/预筛 4–6 个（跨双入口） | **1 次**（可配 1–2 次） | 轻量 `204` 连通与延迟检测。 |
| **`Edge 02`** | 固定含 Flower 荷兰 01/02 + 潜在无广告区 Flower 候选 + 2–4 个 IMM 候选（跳过明显有广告的港/台/日/美/新） | **1 次** | 单次无 Cookie `GET https://www.youtube.com/premium`（流式读取至关键字段或 256KB 即截断）。一次拿到：① 连通与延迟；② YouTube 实测 `INNERTUBE_CONTEXT_GL` / `countryCode`（识别送俄 `RU`/送中 `CN`/真实国）；③ Premium 不可用标记（自动识别 IT/GB 等恢复广告并剔除）。 |
| **`Edge 03`** | 阶段 A 先测 Flower 候选池（跳过港/俄等排除区），得出优势国后再从 IMM 白名单中定向挑少量节点（受全轮 IMM ≤ 10 硬限） | **最多 3–4 次**（不合格第 1 步即停） | **默认关闭 Claude（`probes.claude.enabled: false`）**。<br/>1. **IP/国家/ASN/风控分**（1 次 JSON 接口，支持主备源）：命中 `{CN,HK,MO,RU,BY,KP,IR,SY}` 或高风险直接早停。<br/>2. **Google `/sorry` 验证码 + Gemini 地区入口**（1–2 次极轻 GET，不拉静态资源）：触发验证码或地区不支持即早停。<br/>3. **OpenAI 可达性**（1 次极轻 `GET https://api.openai.com/v1/models` 校验非 403 地区封锁/非 CF 质询，零账号风险；`chatgpt.com/cdn-cgi/trace` 可选开关）。 |

*(注：报告与内部数据结构统一记录原始观测证据，例如“页面与地区信号符合预期”“已启用探针取得正面证据”，方便后续接口变化时仅替换单个探针解析器。)*

---

## 6. 三个出口组的分层 `fallback` 规划规则

所有托管隐藏子组使用固定前缀（`E01 · ` / `E02 · ` / `E03 · `）与 `hidden: true`，仅在 `policy.yaml` 明确声明的根组范围内做幂等更新。

### 6.1 `Edge 01`（主力日常，流量最大）
```text
Edge 01 (type: fallback)
├── E01 · Flower 0.2x          (hidden: true, type: fallback, use: [Flower])
└── E01 · IMM 精选兜底          (hidden: true, type: fallback, use: [ImmTelecom])
    # 若需显式区分 IMM 主/备入口顺序，可按双入口拆为 E01 · IMM 入口A / E01 · IMM 入口B 两层
```
- 保持 4 个 Flower 0.2x 在最前；全挂后**绝不经过 Flower 普通节点**，直接切到约 4 个精选低延迟 IMM 节点（优先覆盖 IMM 双入口 + 不同落地 IP/地区）。
- **已确认的业务权衡**：此直切策略代表“可用性体验优先于 IMM 用量保守”，极端情况下 Flower 0.2x 集体长时故障会导致日常流量持续走 IMM；本工具保持无常驻监控，由客户端/路由器侧留意流量即可。

### 6.2 `Edge 02`（YouTube 去广告，流量最少）
```text
Edge 02 (type: fallback)
├── E02 · Flower 荷兰优先       (hidden: true, type: fallback, use: [Flower], 精确锁定 Flower 荷兰 01、02)
├── E02 · Flower 去广告常规     (hidden: true, type: fallback, use: [Flower], 其余通过检测且可连通的 Flower 节点)
└── E02 · IMM 去广告兜底        (hidden: true, type: fallback, use: [ImmTelecom], 通过检测的 IMM 候选节点)
```
- 若 Flower 荷兰 01/02 中某节点实测明确 `FAIL`（超时或恢复广告），自动剔除并在报告顶部醒目告警；若为 `UNKNOWN`（瞬时探测异常），保守保留上一次可信状态并告警。

### 6.3 `Edge 03`（AI 与 Google 专用，流量第二大）
```text
Edge 03 (type: fallback)
├── E03 · T1 · <主选国家>       (hidden: true, type: fallback)
│   ├── E03 · T1 · Flower 低倍率 (若有高纯净低倍率节点则生成)
│   ├── E03 · T1 · Flower 常规   (该国高纯净 Flower 常规节点)
│   └── E03 · T1 · IMM 兜底      (该国高纯净 IMM 节点)
└── E03 · T2 · <备选国家>       (hidden: true, type: fallback)
    ├── E03 · T2 · Flower 低倍率 (若有)
    ├── E03 · T2 · Flower 常规
    └── E03 · T2 · IMM 兜底
```
- **国家梯队排序与切换滞后（防抖 + 消除采样偏差）**：
  1. **第一梯队资格与主选排序**：先仅基于 **Flower 高纯净可用节点纵深**（同时参考独立出口 IP 数，避免 10 个节点共用 1 个出口 IP 虚高）比较各国，避免“定向补测 IMM 反过来放大第一阶段采样偏差”。
  2. **国家切换滞后（Hysteresis）**：若 `last-verified.json` 中的当前主选国家本轮仍满足最低健康深度，除非新候选国的高纯净纵深显著领先（例如多出 ≥ 2 个有效节点或更多独立出口域），否则**保持当前主选国家不变**，最大化账号与会话长期稳定性。
  3. **同国内部优先级**：严格按 `Flower 高纯净低倍率 → Flower 高纯净常规 → IMM 同国高纯净`（国家连续性优先于切换到 T2 国家的 Flower），仅当 T1 全挂才切 T2。

---

## 7. 无损补丁、校验、发布验收与安全卫生

1. **YAML AST 无损补丁**：使用仓库已有的 `yaml` (`parseDocument`) 仅修改托管根组与托管隐藏子组，完整保留 `main.source.yaml` 的手写注释、`&airportPrivateDNS` 锚点及全部非托管区域；单测强制验证“连续运行两次字节级幂等”。
2. **三层本地校验**：
   - **静态结构校验**：无重名、无悬空引用、无循环依赖、无空组。
   - **有效命中核对**：用各子组正则在对应 Provider 节点集上精确求值，验证每层实际命中数与预期一致。
   - **离线 `mihomo -t` 校验**：仅在临时副本中将 Provider 指向本地缓存文件（绝不污染最终上传产物），执行固定版本 `mihomo -t -d <tmp> -f <tmp>/main.yaml`。
3. **CAS 发布与发布后回读验收（`edge-builder publish`）**：
   - 仅消费构建产物与构建期 `manifest.json`，使用**构建开始时的 `baselineMainVersion`** 作为 `X-Vault-Expected-Version` 调用 `POST /api/providers/main/upload`（`VAULT_ADMIN_TOKEN` 仅在此阶段读取）。
   - 若返回冲突（409）或依赖快照已变化，立即停止并提示重跑，绝不覆盖中途人工修改。
   - 严格检查响应体中的 `mainConfigSync.status`、`aggregateFailed`、`settingsSaved`（不把 `ok: true` 直接等同于全链路成功）。
   - 若上传请求超时，先查询线上当前版本状态再汇报，不盲目重传。
   - 提交后自动回读 `GET /config/main/<DOWNLOAD_TOKEN>`，确认线上实际分发配置包含预期 `Edge 01 / 02 / 03` 与托管引用；验证通过才写入 `state/last-verified.json`。
   - **人工恢复（不做自动回滚）**：`state/runs/` 留存上一次已验证配置；若遇异常由用户查看报告后决定在 Vault 后台回滚或重新上传上一份已验证产物，不触发可能带来二次风险的自动回滚。
4. **敏感信息默认脱敏与忽略**：
   - `private/`、`state/`、`out/`、`.env` 在第一个原型提交前即加入 `.gitignore`。
   - `report.md` 默认不打印完整订阅 URL、Token、节点密码与原始完整服务器域名，Diff 默认仅展示托管策略组变更。

---

## 8. 精简 3 阶段实施路线

| 里程碑 | 交付内容 | 验收标准 |
| :--- | :--- | :--- |
| **M1：云端实现与全套本地验证** | 独立交付 `tools/edge-builder/` 与 `deploy/edge-builder/`；配置独立 `tsconfig.json`、`vitest.config.ts` 与 `.gitignore` | ① 单元测试覆盖四态熔断、国家滞后、双入口约束、AST 保锚点幂等；② 本地 Mock 88 Flower + 106 IMM 端到端通过；③ 复用现有 Worker 测试设施验证 CAS 冲突 / `mainConfigSync` 失败 / 回读验收；④ 离线固定版本 Mihomo 回环测试验证嵌套 `fallback` 顺序、切/回切与健康检查行为；⑤ 原仓库 `npm test` & `npm run typecheck` 全绿。 |
| **M2：国内家庭宽带首次试跑** *(待你拍板)* | 在 iStoreOS（`GID 65534`）放置私有 `main.source.yaml` 与 `policy.yaml`，手动执行 `edge-builder run --probe` | 人工审阅 `report.md`、各节点实测证据、IMM 请求量与 `main.generated.yaml` Diff。 |
| **M3：正式发布与低频运维** | 执行 `edge-builder publish` 发布并通过回读验收；按需挂接低频定时 `inspect` 漂移巡检或按需更新 | 客户端实测 `Edge 01 / 02 / 03` 切换行为符合预期，且随时停用本工具不影响 Vault 独立运维。 |
