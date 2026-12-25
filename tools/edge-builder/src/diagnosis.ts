import type { Plan, PlanAlert, ProbeGateStat, ProbeId } from "./planner";
import type { ValidationIssue } from "./validator";

export type DiagnosisCategory = "network" | "config" | "code";

export interface DiagnosisInput {
  errorCode?: string | null;
  errorMessage?: string | null;
  errorDetails?: Record<string, unknown> | null;
  plan?: Plan | null;
  validationIssues?: readonly ValidationIssue[] | null;
  runId?: string | null;
  action?: string | null;
  probeUnknownReasons?: Readonly<Record<string, number>> | null;
}

export interface DiagnosisSummary {
  category: DiagnosisCategory;
  /** Concise Chinese label for the badge. */
  label: string;
  /** Plain-Chinese 1-sentence root cause summary. */
  headline: string;
  /** Direct actionable next step for the operator. */
  suggestion: string;
  /** Machine error code or primary alert code. */
  code: string;
  /** Sanitized, human-readable evidence bullets (zero secrets/URLs/IPs). */
  evidence: string[];
  /** Ready-to-copy sanitized diagnostic bundle for developer troubleshooting. */
  diagnosticBundle: string;
}

const NETWORK_ERROR_CODES = new Set([
  "TIMEOUT",
  "NETWORK",
  "ABORTED",
  "CAS_CONFLICT",
  "DEPENDENCY_DRIFT",
  "VERSION_CHANGED_DURING_READ",
  "LOCK_HELD",
  "UPLOAD_OUTCOME_UNKNOWN",
  "READBACK_FAILED",
  "GID_MISMATCH",
  "GID_UNAVAILABLE",
]);

const CONFIG_ERROR_CODES = new Set([
  "VALIDATION_FAILED",
  "POLICY_ERROR",
  "PolicyError",
  "InputError",
  "SYNC_FAILED",
  "AGGREGATE_FAILED",
  "SETTINGS_NOT_SAVED",
  "MISSING_BASELINE_VERSION",
  "NO_LAST_VERIFIED",
  "NO_VALIDATED_RUN",
  "RUN_NOT_VALIDATED",
  "CACHE_MISS",
  "INVALID_ARGS",
]);

const CODE_ERROR_CODES = new Set([
  "INTERNAL_ERROR",
  "READBACK_MISMATCH",
  "ARTIFACT_INVALID",
  "ARTIFACT_INTEGRITY",
  "PLAN_INVALID",
  "INVALID_UPLOAD_RESPONSE",
  "CACHE_CORRUPT",
  "LAST_VERIFIED_CORRUPT",
  "STATE_WRITE_FAILED",
]);

const SITE_STRUCTURE_REASONS = new Set([
  "missing-signals-or-structure-changed",
  "truncated-before-fields",
  "missing-gl-with-purchase-signals",
  "invalid-response",
  "unexpected-redirect",
  "invalid-redirect-location",
  "missing-redirect-location",
]);

function sanitizeLine(value: string): string {
  return value
    .replace(/https?:\/\/[^\s)\]>]+/gi, "<redacted-url>")
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "<redacted-ip>")
    .replace(/\b[A-Za-z0-9_-]{28,}\b/g, "<redacted>")
    .trim();
}

function trippedProbes(plan: Plan | null | undefined): Array<[ProbeId, ProbeGateStat]> {
  if (!plan?.guard?.probes) return [];
  const entries: Array<[ProbeId, ProbeGateStat]> = [];
  for (const [probe, stat] of Object.entries(plan.guard.probes) as Array<
    [ProbeId, ProbeGateStat]
  >) {
    if (stat?.tripped) entries.push([probe, stat]);
  }
  return entries;
}

function dominantStructureMismatch(
  reasons: Readonly<Record<string, number>> | null | undefined,
): boolean {
  if (!reasons) return false;
  let structureCount = 0;
  let total = 0;
  for (const [reason, count] of Object.entries(reasons)) {
    if (typeof count !== "number" || count <= 0) continue;
    total += count;
    if (SITE_STRUCTURE_REASONS.has(reason)) structureCount += count;
  }
  return total > 0 && structureCount * 2 >= total;
}

function buildDiagnosticBundle(
  summary: Omit<DiagnosisSummary, "diagnosticBundle">,
  input: DiagnosisInput,
): string {
  const lines: string[] = [
    "[Edge Builder 脱敏诊断包]",
    `分类: ${summary.category} (${summary.label})`,
    `代码: ${summary.code}`,
  ];
  if (input.action) lines.push(`动作: ${input.action}`);
  if (input.runId) lines.push(`Run: ${input.runId}`);
  lines.push(`结论: ${summary.headline}`);
  if (input.plan) {
    lines.push(
      `Plan 状态: ${input.plan.status} | Guard: ${input.plan.guard.status} | FailClosed: ${input.plan.guard.failClosedEdges.join(",") || "无"}`,
    );
    const probeLine = (
      Object.entries(input.plan.guard.probes) as Array<[ProbeId, ProbeGateStat]>
    )
      .filter(([, stat]) => stat.attempted > 0)
      .map(
        ([id, stat]) =>
          `${id}(P:${stat.pass}/F:${stat.fail}/U:${stat.unknown}${stat.tripped ? ",熔断" : ""})`,
      )
      .join(" ");
    if (probeLine) lines.push(`探针四态: ${probeLine}`);
  }
  if (summary.evidence.length > 0) {
    lines.push("关键证据:");
    for (const item of summary.evidence.slice(0, 10)) {
      lines.push(`- ${item}`);
    }
  }
  return lines.join("\n");
}

function finalize(
  base: Omit<DiagnosisSummary, "diagnosticBundle">,
  input: DiagnosisInput,
): DiagnosisSummary {
  return {
    ...base,
    diagnosticBundle: buildDiagnosticBundle(base, input),
  };
}

function alertEvidence(alerts: readonly PlanAlert[] | undefined): string[] {
  if (!alerts?.length) return [];
  return alerts
    .filter((a) => a.severity === "error" || a.severity === "warning")
    .slice(0, 8)
    .map((a) => `[${a.code}] ${sanitizeLine(a.message)}`);
}

/**
 * Classifies any Edge Builder error, blocked plan, or validation failure into
 * three clear operator buckets:
 *   - network: transient jitter / rate-limit / concurrency -> retry later
 *   - config: airport node change / Baota template / policy.yaml -> adjust config
 *   - code: internal bug / corrupted state / target site HTML redesign -> report
 */
export function diagnoseOutcome(input: DiagnosisInput): DiagnosisSummary {
  const code = input.errorCode?.trim() || "";
  const message = input.errorMessage ? sanitizeLine(input.errorMessage) : "";
  const plan = input.plan ?? null;
  const issues = input.validationIssues ?? [];
  const evidence: string[] = [];

  if (message) evidence.push(message);
  for (const issue of issues.slice(0, 8)) {
    evidence.push(
      `[${issue.layer}/${issue.code}] ${issue.group ? `${issue.group}: ` : ""}${sanitizeLine(issue.message)}`,
    );
  }
  evidence.push(...alertEvidence(plan?.alerts));

  const tripped = trippedProbes(plan);
  for (const [probe, stat] of tripped) {
    const pct = (stat.unknownRatio * 100).toFixed(0);
    evidence.push(
      `探针 ${probe} UNKNOWN 比例 ${pct}%（${stat.unknown}/${stat.attempted}，PASS ${stat.pass} / FAIL ${stat.fail}）`,
    );
  }

  const dedupedEvidence = [...new Set(evidence)].slice(0, 10);

  // 1. Explicit validation failures -> almost always template / policy / airport rename.
  if (code === "VALIDATION_FAILED" || issues.length > 0) {
    const hasCoreOnly =
      issues.length > 0 && issues.every((issue) => issue.layer === "core");
    return finalize(
      {
        category: "config",
        label: "配置或底板校验未通过",
        headline: hasCoreOnly
          ? "离线 Mihomo 内核校验未通过，通常是宝塔底板规则引用了不存在的策略组或语法有误。"
          : "静态结构或节点正则校验未通过，通常是宝塔底板改动、策略组重名/悬空引用，或机场节点改名导致正则命中 0 个节点。",
        suggestion:
          "检查下方具体报错的策略组名，修正宝塔底板或 policy.yaml 后重新检测即可；当前线上 main 未受影响。",
        code: code || issues[0]?.code || "VALIDATION_FAILED",
        evidence: dedupedEvidence,
      },
      input,
    );
  }

  // 2. Plan blocked / circuit breaker analysis.
  if (plan?.status === "blocked" || code === "PLAN_BLOCKED" || code === "PlanBlockedError") {
    const hasReuseMissing = plan?.alerts.some(
      (a) => a.code === "REUSE_WITHOUT_LAST_VERIFIED",
    );
    if (hasReuseMissing) {
      return finalize(
        {
          category: "config",
          label: "缺少上次可信记录",
          headline: "当前还没有已验收的 last-verified.json，无法直接复用上次节点。",
          suggestion: "请先执行一次「完整检测并出清单」并发布，之后即可使用快速重套底板模式。",
          code: "REUSE_WITHOUT_LAST_VERIFIED",
          evidence: dedupedEvidence,
        },
        input,
      );
    }

    if (tripped.length > 0) {
      if (dominantStructureMismatch(input.probeUnknownReasons)) {
        return finalize(
          {
            category: "code",
            label: "疑似目标网站改版或解析异常",
            headline: `探针 ${tripped.map(([p]) => p).join(" / ")} 大面积返回结构异常而非超时，疑似目标站点页面改版。`,
            suggestion:
              "重试通常无法解决；请点下方「复制脱敏诊断包」发给开发者更新探针解析规则。",
            code: "PROBE_STRUCTURE_MISMATCH",
            evidence: dedupedEvidence,
          },
          input,
        );
      }
      return finalize(
        {
          category: "network",
          label: "网络波动触发熔断",
          headline: `探针 ${tripped.map(([p]) => p).join(" / ")} 的 UNKNOWN 比例超限，已自动熔断保护并阻止发布。`,
          suggestion:
            "大概率是临时网络抖动、目标站点限流（429）或同意墙；等几分钟后重新点一次「开始检测」即可。",
          code: "PROBE_UNKNOWN_BREAKER",
          evidence: dedupedEvidence,
        },
        input,
      );
    }

    if (plan?.guard.baselineAnomaly) {
      return finalize(
        {
          category: "network",
          label: "基线节点集体不通",
          headline: "Edge 01 的低倍率基线节点本轮全部未通过连通性检测，已自动阻断发布。",
          suggestion:
            "先确认家宽网络和机场线路是否临时维护，稍后重试；如果机场已下线这些低倍率节点，请更新 policy.yaml。",
          code: "E01_BASELINE_ANOMALY",
          evidence: dedupedEvidence,
        },
        input,
      );
    }

    return finalize(
      {
        category: "config",
        label: "无节点满足筛选门槛",
        headline: `探针本身正常，但 ${plan?.guard.failClosedEdges.join(" / ") || "部分出口"} 实测 0 个节点达标，已触发 Fail-Closed 禁止发布。`,
        suggestion:
          "这不是程序故障，而是当前机场节点质量或白名单未满足门槛；可检查报告中的淘汰原因，必要时调整 policy.yaml 或先更新机场订阅。",
        code: "EDGE_FAIL_CLOSED",
        evidence: dedupedEvidence,
      },
      input,
    );
  }

  // 3. Explicit code / integrity errors.
  if (CODE_ERROR_CODES.has(code)) {
    return finalize(
      {
        category: "code",
        label: "疑似程序或数据一致性异常",
        headline:
          code === "READBACK_MISMATCH"
            ? "上传后从 Vault 回读的配置与生成产物不一致，未写入验收状态。"
            : "执行过程遇到内部异常或状态文件损坏，已安全中止。",
        suggestion:
          "请点击下方「复制脱敏诊断包」发给开发者排查，排查前不要重复强制发布。",
        code,
        evidence: dedupedEvidence,
      },
      input,
    );
  }

  // 4. Explicit transient / network / concurrency errors.
  if (NETWORK_ERROR_CODES.has(code)) {
    const specialHeadline: Record<string, string> = {
      CAS_CONFLICT: "检测期间 Vault 线上主配置已被其他操作更新，触发版本防覆盖保护。",
      DEPENDENCY_DRIFT: "检测期间 Flower 或 ImmTelecom 订阅已发生更新，当前方案已过期。",
      LOCK_HELD: "路由器上已有另一个检测任务正在运行，防并发锁生效。",
      UPLOAD_OUTCOME_UNKNOWN:
        "上传主配置时网络超时，程序已主动查询线上状态且未盲目重传。",
      GID_MISMATCH: "容器未以 iStoreOS 直连 GID 65534 运行，已拒绝探测以防走代理环路。",
    };
    return finalize(
      {
        category: "network",
        label: "网络或环境临时冲突",
        headline:
          specialHeadline[code] ??
          "请求 Vault、宝塔或目标接口时发生网络超时/连接波动，当前线上配置未受影响。",
        suggestion:
          code === "UPLOAD_OUTCOME_UNKNOWN"
            ? "请先核对 Vault 当前版本是否已更新，再决定是否重新发布。"
            : code === "GID_MISMATCH"
              ? "请在路由器执行 sh ./start-console.sh 刷新直连配置后重试。"
              : "等片刻后重新点击「开始检测」即可恢复。",
        code,
        evidence: dedupedEvidence,
      },
      input,
    );
  }

  // 5. Explicit config / Vault sync / policy errors.
  if (CONFIG_ERROR_CODES.has(code)) {
    const specialHeadline: Record<string, string> = {
      SYNC_FAILED:
        "主配置已上传但 Vault 的 imm-main-sync 同步失败，常见原因是底板缺少 &airportPrivateDNS 锚点或家用 DoH 中继暂不可用。",
      AGGREGATE_FAILED:
        "Vault 聚合派生（小火箭/Provider）刷新失败，未写入验收状态。",
      NO_LAST_VERIFIED:
        "还没有上次已发布的验收记录，无法使用「仅重套底板」快模式。",
    };
    return finalize(
      {
        category: "config",
        label: "配置或上游输入需检查",
        headline:
          specialHeadline[code] ??
          "宝塔底板、policy.yaml 或 Vault 上游配置不符合预期，已拦截执行。",
        suggestion:
          code === "NO_LAST_VERIFIED"
            ? "先执行一次「完整检测并出清单」并确认发布，之后即可使用快速重套底板。"
            : "根据下方提示核对宝塔底板、policy.yaml 或 Vault 状态后重试。",
        code,
        evidence: dedupedEvidence,
      },
      input,
    );
  }

  // 6. Degraded (still publishable, advisory diagnosis).
  if (plan?.status === "degraded") {
    if (tripped.length > 0) {
      return finalize(
        {
          category: "network",
          label: "部分探针波动 · 已自动沿用上次结果",
          headline: `探针 ${tripped.map(([p]) => p).join(" / ")} 触发熔断，受影响出口已冻结并安全沿用上次已验收节点。`,
          suggestion:
            "若只想应用宝塔底板改动可以直接发布；若希望重新筛选节点，建议稍等几分钟再检测一次。",
          code: "PROBE_UNKNOWN_BREAKER",
          evidence: dedupedEvidence,
        },
        input,
      );
    }
    return finalize(
      {
        category: "config",
        label: "存在降级提示 · 仍可审阅发布",
        headline: "本次方案可生成并已通过校验，但存在降级或告警项，请发布前先看一眼清单。",
        suggestion: "核对下方告警信息，确认符合预期后再点击「确认发布」。",
        code: plan.alerts.find((a) => a.severity !== "info")?.code ?? "DEGRADED",
        evidence: dedupedEvidence,
      },
      input,
    );
  }

  // 7. Unknown fallback -> treat conservatively as code/investigation.
  return finalize(
    {
      category: "code",
      label: "未分类异常",
      headline: message || "任务执行失败且未命中已知波动或配置规则。",
      suggestion: "请点击「复制脱敏诊断包」发给开发者排查。",
      code: code || "UNKNOWN_ERROR",
      evidence: dedupedEvidence,
    },
    input,
  );
}
