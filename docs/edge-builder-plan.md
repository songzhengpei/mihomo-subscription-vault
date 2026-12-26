# Mihomo 主配置 `Edge 01 / 02 / 03` 自动化筛选与生成系统 — 架构规范与施工任务书（v4 · 最终定稿）

> **现行状态提示**：本文档记录 Edge Builder 最初的分轮建设规范（Round 1–3 已完工，早期第 1 条“`src/` 冻结”仅针对首期解耦阶段；目前「节点优选」管理页与 `/api/edge/*` 已原生集成进 `src/`，全局防风控与三端运维请一律以根目录 [`AGENTS.md`](../AGENTS.md)、[`anti-risk-control-design.md`](anti-risk-control-design.md) 和 [`ops-remote-deploy-runbook.md`](ops-remote-deploy-runbook.md) 为准）。
> **安全声明**：本仓库为公开仓库。文档中的所有域名、节点名、Token 与路径均为占位示例，**严禁将任何真实订阅链接、个人域名、节点凭据或运行产物提交至 Git**。

---

## 1. 核心架构红线（不可违反）

1. **首期解耦边界（历史注记）**：首期建设时曾要求不改 `src/`；现行规则见 [`AGENTS.md`](../AGENTS.md)（改 `src/` 与改 `tools/edge-builder/` 按各自部署矩阵独立发布）。
2. **权威编辑权与单向数据流**：
   - 本地私有文件 `private/main.source.yaml` 是主配置的**唯一权威编辑原稿**（人工维护 DNS、规则、`&airportPrivateDNS` 锚点与 Provider；Edge Builder 仅更新声明托管的策略组）。
   - **严禁**从 `GET /api/providers/main/versions/:id/yaml` 回拉历史配置作为编辑原稿（该接口返回经 `yaml.dump(noRefs: true)` 重序列化的 `profile.yaml`，会永久销毁注释与 `&airportPrivateDNS` 锚点，破坏 `imm-main-sync`）。
   - Vault 仅用于：只读缓存快照读取、发布分发、版本历史留痕与托管同步。
3. **三条网络与风控边界**：
   - **开发与测试阶段（Round 1–3）**：100% 本地 Mock 与离线回环测试，**严禁访问真实机场订阅、查询专属 DoH 或探测真实机场节点**。
   - **家庭宽带实测阶段（须主架构师验收 + 用户拍板后方可触发）**：Builder **0 机场订阅面板拉取**（只读本地文件或 Vault 已缓存快照）；仅在家庭宽带直连（iStoreOS `GID 65534` 或已确认国内直连的本机）下通过最小隔离 Mihomo 探测精选候选子集。
   - **显式发布阶段（`publish`）**：承认调用 `POST /api/providers/main/upload` 会按既有 Vault 机制触发 `imm-main-sync`（经已收口的家庭中继 v2 出口），并在发布后执行同步状态检查与分发回读验收。
4. **敏感信息隔离**：在写入任何业务代码之前，必须先更新 `.gitignore` 忽略 `private/`、`state/`、`out/`、`.env` 与本地测试临时目录；`report.md` 默认脱敏，不输出完整订阅 URL、Token、节点密码与敏感域名。

---

## 2. 上游拓扑与三个出口组最终结构规范

### 2.1 上游机场定位
- **Flower（主力，大流量优先）**：约 88 个有效节点（`ss`），3 个入口（`gz` / `sh` / `bj`）。全局优先用 Flower。
- **IMM（ImmTelecom，少流量、严风控，仅作兜底与少量精选）**：约 106 个有效节点（`anytls`），2 个独立国内入口，使用个人专属 DoH。**严禁全量扫描**。
- **流量排序**：`Edge 01`（主力日常） > `Edge 03`（AI 与 Google） > `Edge 02`（YouTube 去广告）。

### 2.2 Mihomo 排序与控制权契约
- Mihomo `filter` 只过滤不重排；节点顺序由 `proxies:` 顺序 → `use:` 顺序 → Provider 内原顺序决定。
- **层间严格有序，同层保留 Provider 原顺序**：评分决定“入选资格”与“层间优先级（`proxies:` 顺序）”，同一隐藏子组内部保持 Provider 原序，不按单节点炸开隐藏组。
- **人类最高控制权（外层 `select` + 首项自动分层 `fallback`）**：三个出口组顶层均采用 `type: select`，第 1 项固定为自动分层 `fallback` 组（平时默认选中，享受全自动故障转移）；当发生突发故障或需要人工指定线路时，用户可在客户端直接点选下方选项立刻锁定、绝不被 `fallback` 抢回。
- **受控修正 `use:` 顺序**：仅对 `policy.yaml` 中显式声明的 `managed.reorderUse` 列表将 `[ImmTelecom, Flower]` 修正为 `[Flower, ImmTelecom]`，不全局盲扫误伤刻意单选某一机场的组。
- 所有隐藏自动子组使用统一前缀（`E01 · ` / `E02 · ` / `E03 · `）及 `hidden: true`（外层 `select` 直接暴露给用户点选的分组按需设 `hidden: true` 以保持面板整洁，同时仍可在父 `select` 组内测延迟与点选），每次运行幂等重建。

### 2.3 `Edge 01`（主力日常 + 紧急手动全量托底）
```text
Edge 01 (type: select)           ← 保持现有外层架构习惯，修正 use: [Flower, ImmTelecom]
├── ⚡ E01 · 自动主力              (type: fallback，平时默认选中；仅盯 8 个精选节点，绝不塞其余全量节点)
│   ├── E01 · Flower 0.2x         (hidden: true, type: fallback, use: [Flower], 4 个低倍率实验性节点)
│   └── E01 · IMM 精选兜底         (hidden: true, type: fallback, use: [ImmTelecom], ~4 个跨双入口/不同落地低延迟 IMM)
├── [保留原模板现有地区分组：港/台/新/美/日等，且在 reorderUse 中修正各自 use: [Flower, ImmTelecom]]
└── use: [Flower, ImmTelecom]     ← 全量单节点按「Flower 在前、IMM 在后」平铺托底，紧急救火秒点秒锁
```
- **核心约束**：`⚡ E01 · 自动主力` 中 4 个 Flower 0.2x 全挂时，**绝不经过 Flower 普通节点过渡**，直接 `fallback` 到约 4 个精选 IMM 节点（优先横跨 IMM 双独立入口与不同落地 IP）。不再在自动 `fallback` 内额外堆叠其余 180 个全量节点，既避免客户端后台测速风控，又通过外层 `select` 保留全部节点与地区分组的即时手动接管权。

### 2.4 `Edge 02`（YouTube 去广告 — 完全动态分级，禁止硬编码国家名）
```text
Edge 02 (type: select)           ← 仅展示精简 4 行，绝不平铺 194 个全量节点
├── ⚡ E02 · 自动去广告            (type: fallback，平时默认选中)
│   ├── E02 · Flower 去广告优选    (hidden: true, type: url-test 或 fallback, tolerance: 80ms；实测去广告且低 TTFB 的 Flower 节点)
│   ├── E02 · Flower 去广告备选    (hidden: true, type: fallback；实测去广告、延迟中等的其余 Flower 节点)
│   └── E02 · IMM 去广告兜底       (hidden: true, type: fallback；实测去广告且低延迟的 IMM 候选节点)
├── E02 · Flower 去广告优选        ← 允许在 Edge 02 内直接测延迟并手动锁定
├── E02 · Flower 去广告备选
└── E02 · IMM 去广告兜底
```
- **核心约束**：**严禁硬编码“荷兰优先”**！一切由实测结果动态决定：只要节点实测可连通、延迟达标、YouTube Premium 不可用且命中公认无广告地区（`RU`/`CN` 及白名单无广告小国），即按免费获取的实测 TTFB 自动分入“优选（如 `≤ 400ms`）”或“备选（`400–1200ms`）”层；一旦某节点未来恢复广告或变慢，自动淘汰或降级。（策略配置中仅保留默认留空的可选 `preferredPatterns` 供临时偏好。）

### 2.5 `Edge 03`（AI 与 Google 专用 — 严格锁单国家 + 切换滞后）
```text
Edge 03 (type: select)           ← 仅展示精简 3–4 行，绝不平铺 194 个全量节点
├── ⚡ E03 · 自动AI                (type: fallback，平时默认选中)
│   ├── E03 · T1 · <主选国>        (hidden: true, type: fallback)
│   │   ├── E03 · T1 · Flower 低倍率  (若有该国高纯净低倍率节点则生成)
│   │   ├── E03 · T1 · Flower 常规    (该国高纯净 Flower 常规节点)
│   │   └── E03 · T1 · IMM 兜底       (该国高纯净 IMM 节点)
│   └── E03 · T2 · <备选国>        (hidden: true, type: fallback；结构同上，可选 T3)
├── E03 · T1 · <主选国>            ← 允许在 Edge 03 内直接测延迟并手动锁定到指定国家
└── E03 · T2 · <备选国>
```
- **国家排名与防抖规则**：
  1. **消除采样偏差**：第一梯队主选国排序仅基于 **Flower 高纯净可用节点纵深 + 独立出口 IP 数**（不让阶段 B 定向补测的 IMM 数量反过来放大第一阶段采样偏差）。
  2. **切换滞后（Hysteresis）**：若 `state/last-verified.json` 中的当前主选国本轮仍满足最低健康纵深（如 ≥ 3 个高纯净 Flower 节点），除非新候选国显著领先（如多出 ≥ 2 个高纯净节点或更多独立出口域），否则保持当前主选国不变。
  3. **严格同国优先**：同国内部严格按 `Flower 低倍率 → Flower 常规 → IMM`，仅当主选国全部纯净节点失效才切备选国。

---

## 3. 精简探针矩阵、三级防挂降级与并发控制

### 3.1 四态观测模型与整轮熔断
所有探针统一返回 `PASS` | `FAIL` | `UNKNOWN` | `SKIPPED` 并记录原始证据：
- **`PASS`**：明确正面证据；**`FAIL`**：明确负面证据；**`UNKNOWN`**：超时/限流/接口异常/结构变化（绝不直接当成节点死亡）；**`SKIPPED`**：未启用或早停跳过。
- **整轮熔断**：
  - 某公共探针单轮返回 `UNKNOWN` 比例过高（如 `> 50%`）→ 判定外部服务异常，冻结受影响出口组并保留 `last-verified.json` 中的上一次可信节点集。
  - 核心基线节点突发集体异常（如 Flower 4 个 0.2x 同时全挂）→ 冻结自动重排并标红告警。
  - 任一必需出口组（`Edge 01 / 02 / 03`）最终有效节点数为 0 → **硬失败（Fail-Closed）**，禁止发布且不可用 `--force` 绕过。

### 3.2 各组探针规范（最小 HTTP 请求 + 正交覆盖）

| 出口组 | 候选预筛 | 探针步骤与判定（单节点内严格串行 + 早停） |
| :--- | :--- | :--- |
| **`Edge 01`** | Flower 4 个 `0.2x` + IMM 白名单/预筛 ~6 个（跨双入口） | **仅 1 次请求**：轻量 `204` 连通与延迟检测（如 `https://cp.cloudflare.com/generate_204`）。 |
| **`Edge 02`** | 预筛潜在无广告区 Flower + 2–3 个 IMM 候选（跳过明确有广告的港/台/日/美/新主流区） | **仅 1 次请求**：无 Cookie 发 `GET https://www.youtube.com/premium`（必带 `Cookie: SOCS=CAI` 绕过欧盟 Consent 同意墙，流式读至提取关键字段或 256KB 即断开）。同时提取：① **实测 TTFB 延迟**（超 `1200ms` 或超时淘汰，免费用于优选/备选分层，不额外跑下载测速）；② **Google 内部 `INNERTUBE_CONTEXT_GL`**；③ **Premium 不可用标记**。准入条件：连通达标 + Premium 不可用 + `gl` 命中公认无广告白名单（`RU`, `CN`, `AL`, `MD`, `MM`, `BA`, `BS`, `AM` 等，可配）；拒绝单纯网络报错/无法确认去广告的节点。 |
| **`Edge 03`** | 阶段 A 先测 Flower 候选（跳过港/俄等排除区）→ 确定前 2 个优势国 → 阶段 B 定向从 IMM 白名单补测对应国别候选（跨组去重） | **默认关闭 Claude（0 请求）、不测 `api.openai.com`**。4 步串行早停：<br/>1. **出口 IP/国家/属性（1 次，三级防挂降级链）**：主源 `https://api.ipapi.is/`（拿国家 + `isp`/`hosting` + `abuser_score`）→ 失败/限流自动降级备源 1 `https://ipinfo.io/json` → 备源 2 `https://www.cloudflare.com/cdn-cgi/trace`。**硬早停**：超时或出口国落入 `{CN, HK, MO, RU, BY, KP, IR, SY}` 立刻淘汰；主源不可用时仅降级为不加欺诈/家宽分并在报告提示，绝不瘫痪。<br/>2. **Google `/sorry` 验证码与送中（1 次极轻 GET）**：`GET https://www.google.com/search?q=1&hl=en&gbv=1`（不拉静态资源），抓 `302 -> /sorry/index`、`429` 或送中/送港；不通过立刻早停。<br/>3. **Gemini 地区封锁（1 次极轻 GET，与步骤 2 正交互补）**：`GET https://gemini.google.com/app`（只读响应头/前几 KB），专门抓“外标 US/SG 但 Gemini 识别为 HK/CN 的广播 IP”；不通过立刻早停。<br/>4. **ChatGPT 客户端链路（1 次极轻 GET，可开关）**：`GET https://chatgpt.com/`（只读状态码与响应头，校验非 `403` / 非 Cloudflare `cf-mitigated: challenge` / 非地区封锁，贴合安卓/桌面客户端体验）。 |

### 3.3 并发、预算与隔离 Mihomo 引擎（整轮压在 ~1 分钟）
1. **单实例文件锁（`state/run.lock`）**：防止并发重入。
2. **单节点内严格串行 + 低并发慢测**：
   - **Flower（预筛去重 ~45–55 个节点）**：节点级并发默认 **`3`（可配 `1–5`）** + 节点间随机抖动 `0.5–1.0s`（约 35–45 秒）。
   - **IMM（全轮硬上限 `14` 个去重候选节点，覆盖三组并复用重叠）**：绝不扫全量 106 个；节点级并发默认 **`2`（可配 `1–4`）** + 节点间随机抖动 `1.0–2.0s`（约 20–25 秒）。
3. **临时隔离 Mihomo 引擎**：
   - 仅内联本次待测候选节点子集，**不挂 `proxy-providers`，禁用全部 `health-check` / `url-test` / `fallback`**，彻底防止启动瞬间全量并发测速 194 个节点。
   - 为并发槽位绑定独立 `127.0.0.1` 回环 `listeners` 端口，避免并发串节点。
   - 复用托管 `main` 的 `dns` / `hosts` 解析配置（仅作用于候选节点的 2 个入口域名）；**严禁向 Mihomo 子进程传递 `VAULT_ADMIN_TOKEN`**。
4. **节点身份与显式入口映射**：归一化模型分离 `provider`、`displayName`、`originalServer`、`port`、`protocol`、`ingressId`（优先由 `policy.yaml` 按 `originalServer` 显式映射 IMM 双入口，无法确认时标 `unknown` 并在报告告警）与 `configFingerprint`。

---

## 4. 独立工程结构、CLI 契约与发布验收

### 4.1 独立目录布局
```text
tools/edge-builder/
├── tsconfig.json                 # 独立 TS 配置（根目录未覆盖 tools/）
├── vitest.config.ts              # 独立测试配置
├── policy.example.yaml           # 规则、探针开关、白名单与显式入口映射模板
├── src/
│   ├── cli.ts                    # 极简 3 命令：run / publish / inspect
│   ├── policy.ts                 # 策略解析与默认值校验
│   ├── inputs.ts                 # 本地权威原稿 + Vault 只读快照加载 + 节点归一化
│   ├── state.ts                  # run.lock / probe-cache.json / last-verified.json / runs/<id>/
│   ├── mihomo-runner.ts          # 临时隔离 Mihomo 探测调度器
│   ├── probes/
│   │   ├── connectivity.ts       # Edge 01 轻量 204
│   │   ├── youtube.ts            # Edge 02 单请求 /premium + SOCS=CAI + TTFB
│   │   ├── ip-meta.ts            # 三级降级 IP 元数据（ipapi.is → ipinfo → cf trace）
│   │   └── ai-purity.ts          # Edge 03 正交早停管道（IP → Google → Gemini → ChatGPT）
│   ├── planner.ts                # 纯函数规划器：四态熔断 + 动态分级 + 国家滞后 → plan.json
│   ├── yaml-patcher.ts           # yaml Document AST 无损补丁（保注释与 &airportPrivateDNS）
│   ├── validator.ts              # 静态结构校验 + 正则命中核对 + 离线 mihomo -t
│   ├── reporter.ts               # 默认脱敏 Markdown 报告与托管组 Diff
│   └── publisher.ts              # 构建期 CAS 上传 + 同步字段校验 + 分发回读验收
└── test/
    ├── planner.test.ts
    ├── yaml-patcher.test.ts
    ├── probes.test.ts            # 覆盖 YouTube SOCS/RU/IT/超时、IP 三级降级、Google/Gemini 正交早停
    ├── mock-e2e.test.ts          # Mock 88 Flower + 106 IMM 端到端（含并发上限与 IMM ≤ 14 断言）
    ├── mihomo-behavior.test.ts   # 离线固定版本 Mihomo 回环验证（select/fallback/url-test/空组/测速次数）
    └── vault-publish.test.ts     # 复用现有 Worker 测试设施验证 CAS 冲突、mainConfigSync 失败、回读验收

deploy/edge-builder/
├── Dockerfile                    # node:24-alpine + 固定版本官方 Mihomo
├── docker-compose.yml            # user: "${EDGE_UID:-1000}:65534" 宽带直连（iStoreOS 首选环境）
└── .env.example
```

### 4.2 极简 3 命令交互
- **`edge-builder run [--from-cache] [--probe]`**（默认预览，**不发布**）：加锁 → 锁定 `baselineMainVersion` 与依赖摘要 → 缓存/受控探测 → 产出不可变 `runs/<id>/manifest.json` + `plan.json` → AST 无损渲染 `main.generated.yaml` → 三层校验 → 输出脱敏 `report.md` 与托管组 Diff。
- **`edge-builder publish [--run <id>]`**：仅消费已通过校验的确定产物（绝不重测/重渲染）；核对 `flower` / `imm` 快照摘要无漂移 → 携带构建期 `baselineMainVersion` 作为 `X-Vault-Expected-Version` 调用 `POST /api/providers/main/upload` → 严格校验响应体中 `mainConfigSync.status !== "failed"`、`aggregateFailed !== true`、`settingsSaved !== false` → 回读 `GET /config/main/<DOWNLOAD_TOKEN>` 验证线上实际配置 → 通过后写入 `state/last-verified.json`（不启用自动回滚，异常保留记录供人工恢复）。
- **`edge-builder inspect`**：纯离线/零真实探测巡检，核对当前线上配置选中的节点是否被机场改名、删除或破坏双入口覆盖。

---

## 5. 本地开发 Agent 分轮交付与架构验收门禁

为确保代码质量与架构不跑偏，本地开发 Agent 须按以下 **4 个清晰轮次** 推进；**每完成一轮必须停止并向用户汇总本轮产出与验证证据，经主架构师审核通过后再进入下一轮**：

| 轮次 | 本轮交付范围 | 必须提交给主架构师的验收证据 |
| :--- | :--- | :--- |
| **Round 1：骨架、规划器与 AST 无损补丁（纯离线）** | ① 更新 `.gitignore` 防敏感文件泄露；② 建立 `tools/edge-builder/` 独立 `tsconfig.json` / `vitest.config.ts` / `policy.example.yaml`；③ 实现 `policy.ts`、`inputs.ts`（节点归一化 + 显式入口映射）、`planner.ts`（四态熔断 + Edge 01/02/03 全部规则 + 国家滞后 + 消除采样偏差）、`yaml-patcher.ts`（保注释与 `&airportPrivateDNS` 锚点幂等补丁）、`reporter.ts`（脱敏报告与 Diff）。 | `planner.test.ts` 与 `yaml-patcher.test.ts` 全部通过；两轮连续渲染字节级幂等证明；`git status` 确认 `src/` 零改动。 |
| **Round 2：探针管道、隔离 Mihomo 引擎与离线内核验证** | ① 实现 `state.ts`（`run.lock` + 缓存 + `last-verified` + `runs/`）；② 实现 4 个探针（`connectivity`、`youtube` 含 `SOCS=CAI` 与 TTFB、`ip-meta` 三级降级链、`ai-purity` 正交早停）；③ 实现 `mihomo-runner.ts`（隔离配置 + 独立回环槽位 + 并发 3/2 + IMM ≤ 14 硬限 + 环境变量隔离）；④ 实现 `validator.ts`（静态 + 正则命中 + 离线 `mihomo -t`）。 | `probes.test.ts`、`mock-e2e.test.ts`（验证 IMM 实测节点数 ≤ 14、单节点严格串行、并发上限、三级 IP 降级）与 `mihomo-behavior.test.ts`（真实离线 Mihomo 二进制在回环 Mock 上验证 `Edge 01/02/03` 外层 `select` + 嵌套 `fallback`/`url-test` 故障切换、回切与健康检查行为）全部通过。 |
| **Round 3：Vault 只读加载、CAS 发布验收、CLI 与 Docker 封装** | ① 补齐 `inputs.ts` Vault 只读快照加载与 `inspect` 漂移检查；② 实现 `publisher.ts`（构建期 CAS、超时查状态不盲传、`mainConfigSync` 部分失败拦截、`/config/main/<token>` 回读验收）；③ 组装 `cli.ts`（`run` / `publish` / `inspect`）；④ 编写 `deploy/edge-builder/`（`Dockerfile`、`docker-compose.yml` 含 `GID 65534`、`.env.example`）。 | `vault-publish.test.ts`（直接复用本仓库现有 Worker + Mock R2 测试设施验证正常发布、CAS 409 冲突、依赖漂移拦截、`mainConfigSync` 失败告警、回读不匹配失败）通过；原仓库 `npm test` & `npm run typecheck` 全绿；`tools/edge-builder` 独立 typecheck & test 全绿。 |
| **Round 4：家庭宽带首次预览试跑（严禁擅自提前执行！）** | **仅在前三轮经主架构师审核通过且用户明确拍板后启动**：在家庭宽带直连环境放置私有 `private/main.source.yaml` 与 `private/policy.yaml`，执行 `edge-builder run --probe`（不发布）。 | 将脱敏后的 `report.md`、实测耗时、IMM 请求统计与托管组 Diff 发回主架构师复核，确认无误后再拍板执行 `edge-builder publish` 上线。 |
