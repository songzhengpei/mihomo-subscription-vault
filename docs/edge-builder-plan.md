# Mihomo 主配置 `Edge 01 / 02 / 03` 自动化筛选与生成系统设计方案

> 文档状态：设计待复核（暂不执行代码实现与任何真实节点探测）。  
> 文档中的所有域名、节点名、Token 与配置路径均为占位示例，不包含任何生产凭据或真实订阅链接。

---

## 1. 目标与边界

本方案用于在**不改动现有统一订阅中心核心代码**（`src/` 保持 `main` `d83bbb0` 冻结状态）的前提下，沉淀一套独立的自动化筛选与配置生成程序，替代人工手工改 YAML 并上传的维护方式：

1. **代码完全隔离**：新代码独立存放在 `tools/edge-builder/` 与 `deploy/edge-builder/`，不侵入订阅中心 Worker 主链路与存储结构。
2. **输入零上游扰动**：不直接请求机场面板订阅链接，不查询机场专属 DoH；仅读取本地 YAML 文件或统一订阅中心已缓存的快照。
3. **安全与风控红线**：
   - 严禁从海外云服务器（含云端开发/CI 环境）访问个人机场订阅、查询专属 DoH 或连接真实机场节点。
   - 真实节点探测仅在用户国内家庭宽带环境运行（iStoreOS `GID 65534` 宽带直连或国内本机直连），且需用户明确拍板后再进入实测阶段。
   - 云端环境仅做方案设计、代码开发与基于 100% 本地 Mock 数据的自动化测试。
4. **默认预览、显式发布**：默认仅本地生成新 `main` 配置、执行 `mihomo -t` 校验并输出变更报告与 Diff；仅当显式传入 `--publish` 时，才调用订阅中心 `POST /api/providers/main/upload`（带 CAS 乐观锁）发布。

---

## 2. 上游拓扑、流量原则与 Mihomo 语义

### 2.1 两家机场拓扑与全局流量策略
- **Flower（主力，大流量优先）**：约 88 个有效节点（`ss`），3 个入口（`gz` 约 40 / `sh` 约 31 / `bj` 约 17 欧非中东节点）。全局默认优先走 Flower。
- **IMM（ImmTelecom，少流量、严风控，仅作兜底与少量精选）**：约 106 个有效节点（`anytls`），2 个独立国内入口（约 68 + 38，覆盖不同地区），使用个人专属 DoH。**严禁全量扫描**。
- **三个出口组流量体量排序**：`Edge 01`（主力日常） > `Edge 03`（AI 与 Google） > `Edge 02`（YouTube 去广告）。

### 2.2 已验证的 Mihomo 排序机制
- Mihomo 的 `filter` 只做过滤不做重排；策略组内节点顺序由 `proxies:` 列表顺序 → `use:` provider 顺序 → provider 内原有节点顺序决定。
- 旧主配置存在 `use: [ImmTelecom, Flower]` 顺序写反的问题，需统一修正为 `use: [Flower, ImmTelecom]`（按策略规则仅修正目标/匹配组，不影响刻意单选某一机场的策略组）。
- 已在 Mihomo `v1.19.35` 实测确认：**使用嵌套 `fallback` + `hidden: true` 分层子组**可干净实现“按优先级分层排序 + 自动故障转移”，且继续通过 `use:` + 精确正则 `filter:` 引用 Provider，不将节点凭据内联硬编码进 `main` 配置，确保后续订阅更新后自动兼容。

---

## 3. 运行环境架构（iStoreOS Docker + 国内 PC 本地 CLI）

核心程序与运行环境完全解耦，同时兼容两种国内运行环境且几乎不引入额外复杂度：

- **核心程序（`tools/edge-builder/`）**：单一 Node.js / TypeScript CLI（复用仓库已有的 Node 22/24、`yaml` AST 库与 `vitest`），仅通过配置文件与环境变量接收输入路径、Vault 参数和 `mihomo` 二进制路径。
- **iStoreOS 路由器 Docker 模式（`deploy/edge-builder/`）**：
  - 轻量 `Dockerfile`（`node:24-alpine` + 对应架构官方 `mihomo` 二进制）。
  - `docker-compose.yml` 复用现有家庭中继的宽带直连机制（参考 `deploy/activate-istoreos-direct.sh`），配置 `user: "${EDGE_UID:-1000}:65534"`，使 Node 进程与子进程 `mihomo` 一并继承 `GID 65534`，彻底绕过透明代理走家庭宽带直连。
  - **手动触发为主**：`docker compose run --rm edge-builder`（预览）或追加 `--publish`（发布）。
  - **可选低频定时**：由宿主机 crontab（配合 `flock` 防重入，如每周执行一次）拉起一次性容器，不常驻后台守护进程。
- **国内 PC 本地 CLI 模式**：在 Windows / macOS / Linux 本机直接运行同一 CLI 并指向本机 `mihomo` 二进制，无需任何代码分支。

```text
mihomo-subscription-vault/
├── tools/edge-builder/           # 独立探测、规划、补丁与发布模块（不修改 src/）
│   ├── src/
│   │   ├── cli.ts                # CLI 入口（run / probe / render / publish）
│   │   ├── policy.ts             # policy.yaml 策略与白名单加载校验
│   │   ├── safety.ts             # 防风控守卫（GID 校验、并发上限、IMM 预算硬控、节流）
│   │   ├── inputs.ts             # 本地文件 / Vault 缓存快照加载器
│   │   ├── cache.ts              # 持久化探测缓存（节点指纹 + 分探针 TTL）
│   │   ├── mihomo-runner.ts      # 临时隔离 Mihomo 探测引擎（仅内联候选子集、禁后台测速）
│   │   ├── probes/
│   │   │   ├── connectivity.ts   # 轻量 204 连通与延迟探针
│   │   │   ├── youtube.ts        # YouTube 去广告单请求探针
│   │   │   └── ai-purity.ts      # AI 与 Google 串行早停纯净度探针
│   │   ├── planner.ts            # Edge 01 / 02 / 03 评分排序与分层 fallback 规划
│   │   ├── yaml-patcher.ts       # yaml Document AST 保注释/保锚点无损补丁器
│   │   ├── validator.ts          # 离线 mihomo -t 校验 + fail-closed 结构检查
│   │   ├── reporter.ts           # Markdown 报告、淘汰原因与策略组 Diff
│   │   └── publisher.ts          # 可选 --publish 调用 /api/providers/main/upload（带 CAS）
│   ├── test/                     # 100% 本地 Mock 单元测试与集成测试
│   └── policy.example.yaml       # 默认规则、探针开关与 IMM 白名单配置模板
└── deploy/edge-builder/          # iStoreOS Docker 直连运行封装
    ├── Dockerfile
    ├── docker-compose.yml
    └── .env.example
```

---

## 4. 数据流与防风控工程设计

```mermaid
flowchart LR
    A["输入源（零机场直连）<br/>本地 YAML 或 Vault 缓存快照"] --> B["候选预筛 & IMM 白名单预算控量"]
    B --> C["缓存命中检查<br/>(probe-cache.json)"]
    C --> D["临时隔离 Mihomo<br/>单节点内串行 + 节点级低并发 4~5"]
    D --> E["Edge 01 / 02 / 03 规划<br/>+ 修正 use: [Flower, ImmTelecom]"]
    E --> F["AST 无损更新 main.yaml"]
    F --> G["离线 mihomo -t + 空组保护"]
    G --> H["默认产出 YAML + 报告/Diff"]
    H -->|"显式 --publish"| I["CAS 上传 /api/providers/main/upload"]
```

### 4.1 零订阅拉取、零专属 DoH 探测
- **Provider 节点输入**：直接读取本地 YAML，或从用户自己的统一订阅中心拉取已缓存快照（`/provider/flower/<DOWNLOAD_TOKEN>`，以及从 `/config/main/<DOWNLOAD_TOKEN>` 解析出的托管 IMM 快照与已解析 `hosts`）。
- **Base `main` 模板输入**：读取本地 `main.yaml`，或通过管理 API `GET /api/providers/main/versions/:versionId/yaml` 获取**未经重写的原始 base 模板**（确保重新上传后与 `src/services/imm-main-sync.ts` 的托管同步机制完全兼容，不发生二次叠加重写）。

### 4.2 临时隔离 Mihomo 探测引擎（防止内核隐式全量并发测速）
若使用包含完整 `proxy-providers` 或 `url-test` / `fallback` 的配置启动 Mihomo，内核会在启动瞬间对全部约 194 个节点同时发起并发 `health-check`。

本程序采用**最小隔离临时配置**启动本地 `mihomo`：
1. **仅内联本次待测的候选节点子集**，不配置 `proxy-providers`，不触发远程订阅更新，禁用所有 `health-check`、`url-test` 与 `fallback` 后台任务。
2. IMM 候选节点域名在生成临时配置前已通过托管快照 / `hosts` 完成替换，不发起任何专属 DoH 查询。
3. 仅监听 `127.0.0.1` 随机端口（无 TUN、无局域网监听）；利用 Mihomo `listeners` 为每个活跃槽位（共 4–5 个）绑定独立回环代理入口，或按代理名路由，确保同一时刻只有受控槽位发起连接，彻底避免共享全局 selector 带来的并发串扰。

### 4.3 家庭宽带并发与风控节流策略
放回家庭宽带直连运行后，无需全量死锁并发 1，采取更符合正常家庭多设备上网画像的克制策略：

- **单节点内严格串行**：同一个节点上的多个探针请求依次执行、绝不并发，并附带短暂间隔。
- **Flower 低并发慢测**：节点级并发默认 **`4`（可配 `1–5`）**，每个节点完成后附带随机抖动间隔（如 `0.8–1.5s`）。结合地区预筛与缓存，单轮耗时可控且不构成突刺流量。
- **IMM 极克制白名单慢测**：
  - 绝不扫描全量 106 个节点；整轮合计仅检测**白名单/规则预筛出的 6–10 个候选节点**（代码层设硬上限 `immMaxProbesPerRun`，默认 `10`）。
  - 节点级并发默认 **`4`（可配 `1–5`）**，节点间增加慢速随机间隔（如 `1.5–3s`），配合手动触发或低频运行，彻底避开 10–20 并发全量扫描的“评测机器人 / 多人共享”画像。
- **跨组结果共享 + 持久化缓存**：
  - 同一节点若同时被多个出口组引用，连通性、延迟与 IP/地区信息在单轮内直接复用，不重复请求。
  - `state/probe-cache.json` 按 `(provider, nodeName, server, port, probeType)` 缓存结果（例如连通性 `6h`、YouTube `12h`、AI 纯净度 `24h`），微调排序策略并重跑时零额外外网探测。
- **运行环境防呆守卫**：
  - Docker 模式默认校验运行进程 `GID == 65534`（可用 `--require-gid 65534` 强制开启）。
  - 支持启动前可选的直连出口sanity check（若检测到疑似海外云机房或未走预期直连环境则拒绝探测并退出）。

---

## 5. 精简探针矩阵与早停设计（最小化单节点 HTTP 请求数）

设计原则：**能 1 次请求拿齐信号绝不发 2 次；能用早停淘汰的节点绝不跑后续探针；不常用的服务默认关闭、做成可插拔开关。**

### 5.1 `Edge 01`（主力日常）探针
- **候选范围**：Flower 的 4 个 `0.2x` 实验性低倍率节点 + IMM 白名单/预筛的 4–6 个候选节点（覆盖 IMM 两个独立国内入口与不同落地地区）。
- **单节点请求数**：**仅 1 次**轻量 `204` 探测（如 `https://cp.cloudflare.com/generate_204` 或 `http://www.gstatic.com/generate_204`，可配 `1–2` 次取中位延迟）。

### 5.2 `Edge 02`（YouTube 去广告）探针
- **候选范围**：优先预筛目标池（固定包含 Flower 荷兰 01、02，外加欧非中东/历史潜在无广告区候选与 2–4 个 IMM 候选；默认跳过明确有广告且非目标的港/台/日/美/新等主流区，避免无意义请求）。
- **单节点请求数**：**仅 1 次**轻量 HTTP 请求：
  - 发送单次无 Cookie `GET https://www.youtube.com/premium`（`Accept-Language: en-US,en;q=0.9`），采用流式读取并在解析出关键字段或达到字节上限（如 `256KB`）后立即中断读取，不加载静态资源、不拉视频流、不使用浏览器。
  - **一次请求同时提取 3 项判定**：
    1. **实际连通性与延迟**（替代单独连通测试，直接剔除如埃及/尼日利亚等超时节点）。
    2. **YouTube 实测归属地区**（解析 `INNERTUBE_CONTEXT_GL` / `countryCode`，精准识别送俄 `RU`、送中 `CN` 或真实落地国）。
    3. **Premium 不可用 / 去广告状态**（匹配不可用提示标记或命中无广告国家集；如归属 `IT` / `GB` 等且返回正常付费页，则判定为“已恢复广告”并自动剔除）。

### 5.3 `Edge 03`（AI 与 Google 专用）探针
- **默认关闭 Claude 探测**：平时不用 Claude，配置中设为 `probes.claude.enabled: false`（保留插件接口，后续需要时开启一行配置即可）。
- **两阶段省流探测**：
  - **阶段 A（先测 Flower）**：先跳过名称/规则明确排除的港/俄/明显非 AI 节点，对 Flower 候选池跑 AI 纯净度，统计出高纯净节点最多的前 2–3 个优势国家。
  - **阶段 B（定向补测 IMM）**：仅针对阶段 A 胜出的前 2–3 个优势国家，从 IMM 白名单/对应国别候选中挑选少量节点（受全轮 IMM 总预算 6–10 个硬限制）进行探测，绝不盲测无关国家。
- **单节点串行早停（Fail-Fast）管道**（每节点最多 3–4 次极轻量请求，不合格在第 1 步即终止）：
  1. **Step 1 — 出口 IP、真实国家、ASN 类型与风险分（1 次请求）**：
     - 调用单次高信息密度 JSON 接口（如 `ipapi.is` 或同类无验证码接口，支持在 `policy.yaml` 切换/配置备用源），一次拿到真实出口 IP、真实国家码、ASN、`isp/residential` vs `datacenter/hosting` 属性与欺诈/滥用分。
     - **立即早停**：连通失败、出口国家落入黑名单 `{CN, HK, MO, RU, BY, KP, IR, SY}`、或风险分超过硬阈值 → 立即终止该节点后续所有探测。
  2. **Step 2 — Google 无验证码 & Gemini 可用性（1–2 次轻量请求）**：
     - 轻量请求 Google 搜索页（如 `https://www.google.com/search?q=1&gbv=1`，禁止跟随无关资源）检测是否触发 `/sorry/index` 验证码重定向或送中/送港归属；不通过立即早停。
     - 轻量请求 `https://gemini.google.com/app`（校验 HTTP 状态、重定向与不可用地区标记）；不通过立即早停。
  3. **Step 3 — OpenAI 可用性（1 次极轻量请求）**：
     - 请求 `GET https://api.openai.com/v1/models`（不带 API Key）：可用地区稳定返回极小 JSON（`401 invalid_api_key`），封锁/不支持地区返回 `403 unsupported_country_region_territory` 或 Cloudflare 质询页。零账号登录风险、极低流量开销。
     - `chatgpt.com/cdn-cgi/trace` 作为可选增强开关（默认可关闭或按需开启，避免冗余请求）。
  4. **Step 4 — Claude（默认关闭）**：`enabled: false`，不发请求。

---

## 6. 三个出口组的分层 `fallback` 规划规则

所有由程序自动生成的隐藏子组均带有统一命名规范（如 `E01 · ...`、`E02 · ...`、`E03 · ...`）且标记 `hidden: true`。每次运行自动清理旧托管子组并重新生成，保证幂等。

### 6.1 `Edge 01`（主力日常，流量最大）
```text
Edge 01 (type: fallback)
├── E01 · Flower 0.2x          (hidden: true, type: fallback, use: [Flower], 精确匹配存活的 4 个 0.2x 节点)
└── E01 · IMM 精选兜底          (hidden: true, type: fallback, use: [ImmTelecom], 精确匹配选出的 ~4 个低延迟 IMM 节点)
```
- **直切原则**：4 个 Flower 0.2x 全部失效时，**绝不经过 Flower 普通节点过渡**，直接 `fallback` 到 IMM 精选组。
- **IMM 选点策略**：在存活 IMM 候选中，优先同时覆盖 IMM **两个独立国内入口**并尽量分散不同落地 IP/地区，在满足跨入口覆盖的前提下按延迟排序取约 4 个节点（必要时可按入口拆为两层子组或顺序子组以保证故障转移路径可控）。

### 6.2 `Edge 02`（YouTube 去广告，流量最少）
```text
Edge 02 (type: fallback)
├── E02 · Flower 荷兰优先       (hidden: true, type: fallback, use: [Flower], 精确置顶 Flower 荷兰 01、02)
├── E02 · Flower 去广告常规     (hidden: true, type: fallback, use: [Flower], 其余实测无广告且可连通的 Flower 节点)
└── E02 · IMM 去广告兜底        (hidden: true, type: fallback, use: [ImmTelecom], 实测无广告且可连通的 IMM 候选节点)
```
- **异常降级与告警**：若 Flower 荷兰 01 或 02 实测不可连通或恢复广告，自动摘除故障节点并在变更报告顶部给出显眼告警（同时提供策略开关决定是否允许强制保留）。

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
- **国家梯队排序规则**：
  1. 按**实测出口国家**聚合全部通过 AI 纯净度硬门槛的节点（不盲信节点名）。
  2. 以**该国高纯净可用节点数（降序）**为第一排序键，保证第一梯队国家节点纵深最充足；同数量时依次按**平均纯净度分（原生/家宽加分、低欺诈分优先） → 是否有 Flower 高纯净低倍率节点 → 中位延迟**决胜。
- **严格锁单国家**：只要第一梯队国家内还有任意 1 个纯净节点存活（按 `Flower 低倍率 → Flower 常规 → IMM` 依次故障转移），流量绝不跳往其他国家；仅当第一梯队全部纯净节点失效时，才 `fallback` 至第二梯队国家。

---

## 7. 无损 YAML 补丁、校验与发布安全

1. **AST 无损编辑（`yaml` `parseDocument`）**：仅操作 `proxy-groups` 中的目标组与托管隐藏子组，完整保留 `airportPrivateDNS` 等 YAML 锚点、注释、`dns`、`hosts`、`proxy-providers`、`rules` 与 `rule-providers`。
2. **离线 `mihomo -t` 校验**：在临时目录写入生成的 `main.yaml` 及本地缓存 Provider 文件，执行 `mihomo -t -d <tmp> -f <tmp>/main.yaml`（纯离线语法与引用检查，不触发外部网络连接）。
3. **Fail-Closed 保护**：
   - `mihomo -t` 失败、任意托管组正则匹配出 0 个节点、或 `Edge 01 / 02 / 03` 任一出口有效节点数为 0 时，拒绝发布并以非零状态码退出。
   - 若某出口组节点数较上次大幅骤降（例如跌破配置最小阈值），在报告中标红告警并默认阻止自动发布（除非显式 `--force`）。
4. **默认预览 + 显式 `--publish`（CAS 乐观锁）**：
   - 默认产出 `out/main.generated.yaml`、`out/report.md`、`out/probe-results.json`。
   - 传入 `--publish` 时，读取 `VAULT_BASE_URL` 与 `VAULT_ADMIN_TOKEN`，先查当前 `main` 的 `versionId`，再携带 `Authorization: Bearer ...`、`X-Vault-Name` 与 `X-Vault-Expected-Version` 调用 `POST /api/providers/main/upload`，防止覆盖并发修改并自动联动订阅中心的 `imm-main-sync` 与版本留痕。

---

## 8. 云端 Mock 测试与分阶段推进

- **阶段 0（当前）**：方案推送云端，经复核并收口开放设计边界。
- **阶段 1（云端开发与 Mock 验证）**：在云端实现 `tools/edge-builder/` 与 `deploy/edge-builder/`，构建完整本地 Mock 测试套件（模拟 88 Flower + 106 IMM 双入口节点、YouTube RU/CN/NL/IT/GB/超时响应、IP 欺诈/Google `/sorry`/Gemini/OpenAI 响应、本地 Mock Vault CAS 上传，以及多轮 YAML AST 幂等测试），并跑通全仓库 `npm test` 与 `npm run typecheck`。
- **阶段 2（国内家庭宽带首次试跑，待用户拍板）**：用户在 iStoreOS（`GID 65534`）或国内本机以默认预览模式运行，核验 `out/report.md` 与 `out/main.generated.yaml`。
- **阶段 3（上线与低频维护）**：确认输出符合预期后，通过 `--publish` 发布到订阅中心，按需配置低频手动或定时执行。

---

## 9. 待复核与收口的开放议题（供架构评审参考）

以下几处设计边界在进入编码前值得重点推敲收口：

1. **输入源与 `imm-main-sync` 的一致性边界**：从 Vault 拉取 base `main` 模板与托管 IMM 快照时，若 `main` 中包含本地自定义锚点、动态 `proxy-providers` 路径或 `exclude-filter`，AST 补丁与离线 `mihomo -t` 的路径映射应如何保持严密一致。
2. **IMM 双入口与不同落地 IP 的识别可靠性**：`Edge 01` 要求 IMM 约 4 个兜底节点尽量横跨两个独立国内入口及不同落地 IP——入口识别应依赖 `server` 字段/域名特征、节点名称规则还是手工分组白名单，以及当节点被托管同步重写为 IP 后的识别退化处理。
3. **探针接口的长期稳定性与误判防护**：免费 IP/欺诈接口的限流与字段变化、YouTube 页面结构微调、以及 `api.openai.com/v1/models` 与网页端 `chatgpt.com` 偶尔存在风控差异时，如何平衡“最少 HTTP 请求数”与“低误判率”。
4. **策略组健康检查参数与嵌套 `fallback` 故障转移体感**：多层嵌套 `fallback`（尤其是 `Edge 03` 两层嵌套）在 Mihomo `v1.19.35` 下的 `interval`、`timeout`、`lazy`、健康检查 URL 设置，以及子组健康状态向上传递的时延与抖动控制。
5. **异常降级与回退策略**：当某次运行因瞬时网络抖动导致单个关键节点（如 `Edge 02` 的 Flower 荷兰 01/02 或 `Edge 01` 的 0.2x 节点）探测失败时，应立即摘除、重试一次，还是结合历史缓存做滞后/防抖（hysteresis），避免低频运行反而把好节点误踢出线上配置。
