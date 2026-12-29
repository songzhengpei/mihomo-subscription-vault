import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  extractExistingTopology,
  inspectDrift,
  InputError,
  loadMainSourceFile,
  loadMainSourceFromUrl,
  loadVaultReadOnlySnapshot,
  parseProviderSnapshot,
  selectionIdsFromPlannerSelections,
  sha256HexText,
  VaultReadOnlyError,
  VaultRequestError,
  type MainSource,
  type NormalizedNode,
  type VaultFetch,
  type VaultReadOnlySnapshot,
} from "./inputs";
import {
  buildPlan,
  serializePlan,
  type LastVerifiedState,
  type Plan,
} from "./planner";
import {
  PolicyError,
  policyFromYaml,
  type Policy,
  type ProviderKey,
} from "./policy";
import {
  createRunId,
  acquireRunLock,
  listRunIds,
  pruneOldRuns,
  readLastVerified,
  readRunManifest,
  StateError,
  writeRunArtifacts,
} from "./state";
import {
  runIsolatedProbes,
  MihomoRunnerError,
  type RunnerOptions,
} from "./mihomo-runner";
import { renderReport } from "./reporter";
import {
  validateOfflineConfig,
  type OfflineValidationOptions,
  type OfflineValidationResult,
} from "./validator";
import {
  patchMainYaml,
  PlanBlockedError,
  type PatchResult,
} from "./yaml-patcher";
import { publishRun, PublishError } from "./publisher";
import { startConsoleServer } from "./console-server";

export interface CliIo {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
  fetchImpl?: VaultFetch;
  now?: () => Date;
  getgid?: () => number | undefined;
  random?: () => number;
  sleep?: RunnerOptions["sleep"];
  mihomoBinary?: string;
  mihomoArgs?: readonly string[];
  validateOfflineConfig?: (
    options: OfflineValidationOptions,
  ) => Promise<OfflineValidationResult>;
}

export class CliError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "CliError";
  }
}

const HELP = `Edge Builder — Vault 只读规划 / 显式发布 / 离线漂移巡检 / 移动版控制台

Usage:
  edge-builder run [--from-cache | --probe | --reuse-verified] [--require-gid <gid>]
  edge-builder publish [--run <run-id>]
  edge-builder inspect [--local]
  edge-builder serve [--host <host>] [--port <port>] [--require-gid <gid>]

run:
  默认从 Vault 只读加载快照，仅消费未过期的 state/probe-cache.json（缺失即失败，不启动内核）。
  提供 VAULT_ADMIN_TOKEN 时通过只读 GET /api/providers 锁定 baselineMainVersion（审阅后可直接 publish）；
  未提供 VAULT_ADMIN_TOKEN 时仅凭 VAULT_DOWNLOAD_TOKEN 执行纯只读预览（previewOnly: true，baselineMainVersion: null）。
  --from-cache      完全离线：使用本地 private 输入与观测缓存，不读取 Vault / 不启动内核。
  --probe           通过隔离 Mihomo 对缓存缺失节点进行受控本机回环探测。
  --skip-imm        强制跳过 IMM 节点探测（0 个 IMM 连接），沿用上次已验证或白名单节点。
  --include-imm     即使 policy.probes.imm.enabled=false 也允许探测 IMM（仍受 24h 冷却保护）。
  --force-imm       CLI 紧急参数：跳过 IMM 冷却期检查（慎用）。
  --reuse-verified  快速模式：跳过节点重测，直接沿用 last-verified.json 节点重新应用底板并执行三层校验。
  --require-gid     要求当前进程 GID 精确等于给定值（iStoreOS 宽带直连默认 65534）。

publish:
  仅消费已通过三层校验且 artifact SHA-256 完整的 state/runs/<id>；不重新探测或渲染。

inspect:
  零真实节点探测巡检：已配置 VAULT_BASE_URL + VAULT_DOWNLOAD_TOKEN 且未传 --local 时，
  仅凭下载链接只读拉取 Vault 快照（不需要 VAULT_ADMIN_TOKEN）；否则回退读取本地 private/providers/*.yaml。
  报告改名、删除、配置指纹变化及 IMM 双入口覆盖退化。
  --local           强制只读取本地 private/providers/*.yaml，不访问 Vault。

serve:
  启动仅限内网/Tailscale 访问的移动版 Web 控制台（需要 EDGE_CONSOLE_PASSCODE）。

环境变量:
  VAULT_BASE_URL, VAULT_DOWNLOAD_TOKEN, VAULT_ADMIN_TOKEN,
  EDGE_MAIN_SOURCE_URL, EDGE_CONSOLE_HOST, EDGE_CONSOLE_PORT, EDGE_CONSOLE_PASSCODE,
  EDGE_PRIVATE_DIR, EDGE_STATE_DIR, EDGE_POLICY_PATH,
  EDGE_MAIN_SOURCE_PATH, EDGE_FLOWER_SNAPSHOT_PATH, EDGE_IMM_SNAPSHOT_PATH,
  EDGE_BASELINE_MAIN_VERSION, MIHOMO_BIN
`;

interface CliPaths {
  privateDir: string;
  stateDir: string;
  policyPath: string;
  mainSourcePath: string;
  providers: Record<ProviderKey, string>;
}

function commandPaths(io: CliIo, env: NodeJS.ProcessEnv): CliPaths {
  const cwd = io.cwd ?? process.cwd();
  const privateDir = resolve(cwd, env.EDGE_PRIVATE_DIR ?? "private");
  const stateDir = resolve(cwd, env.EDGE_STATE_DIR ?? "state");
  return {
    privateDir,
    stateDir,
    policyPath: resolve(
      cwd,
      env.EDGE_POLICY_PATH ?? join(privateDir, "policy.yaml"),
    ),
    mainSourcePath: resolve(
      cwd,
      env.EDGE_MAIN_SOURCE_PATH ?? join(privateDir, "main.source.yaml"),
    ),
    providers: {
      flower: resolve(
        cwd,
        env.EDGE_FLOWER_SNAPSHOT_PATH ??
          join(privateDir, "providers", "flower.yaml"),
      ),
      imm: resolve(
        cwd,
        env.EDGE_IMM_SNAPSHOT_PATH ?? join(privateDir, "providers", "imm.yaml"),
      ),
    },
  };
}

function output(io: CliIo, value: unknown): void {
  (io.stdout ?? ((text: string) => process.stdout.write(text)))(
    `${JSON.stringify(value, null, 2)}\n`,
  );
}

function writeError(io: CliIo, value: unknown): void {
  (io.stderr ?? ((text: string) => process.stderr.write(text)))(
    `${JSON.stringify(value, null, 2)}\n`,
  );
}

function requiredNumber(value: string | undefined, name: string): number {
  if (value === undefined || !/^\d+$/.test(value)) {
    throw new CliError("INVALID_ARGS", `${name} 必须是非负整数`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new CliError("INVALID_ARGS", `${name} 超出范围`);
  }
  return parsed;
}

interface ParsedCli {
  command: "help" | "run" | "publish" | "inspect" | "serve";
  fromCache?: boolean;
  probe?: boolean;
  reuseVerified?: boolean;
  skipImm?: boolean;
  includeImm?: boolean;
  forceImm?: boolean;
  forceProbe?: boolean;
  requireGid?: number;
  runId?: string;
  local?: boolean;
  host?: string;
  port?: number;
  allowNoAuth?: boolean;
}

export function parseCliArgs(argv: readonly string[]): ParsedCli {
  if (argv.length === 0 || argv.includes("--help") || argv.includes("-h")) {
    return { command: "help" };
  }
  const [command, ...rest] = argv;
  if (command === "run") {
    let fromCache = false;
    let probe = false;
    let reuseVerified = false;
    let skipImm = false;
    let includeImm = false;
    let forceImm = false;
    let forceProbe = false;
    let requireGid: number | undefined;
    for (let index = 0; index < rest.length; index += 1) {
      const arg = rest[index]!;
      if (arg === "--from-cache") fromCache = true;
      else if (arg === "--probe") probe = true;
      else if (arg === "--reuse-verified") reuseVerified = true;
      else if (arg === "--skip-imm") skipImm = true;
      else if (arg === "--include-imm") includeImm = true;
      else if (arg === "--force-imm") forceImm = true;
      else if (arg === "--force-probe") forceProbe = true;
      else if (arg === "--require-gid") {
        requireGid = requiredNumber(rest[++index], "--require-gid");
      } else if (arg.startsWith("--require-gid=")) {
        requireGid = requiredNumber(
          arg.slice("--require-gid=".length),
          "--require-gid",
        );
      } else {
        throw new CliError("INVALID_ARGS", `run 不认识参数 ${arg}`);
      }
    }
    const modeCount =
      Number(fromCache) + Number(probe) + Number(reuseVerified);
    if (modeCount > 1) {
      throw new CliError(
        "INVALID_ARGS",
        "--from-cache、--probe 与 --reuse-verified 不能同时使用",
      );
    }
    if (skipImm && includeImm) {
      throw new CliError(
        "INVALID_ARGS",
        "--skip-imm 与 --include-imm 不能同时使用",
      );
    }
    return {
      command: "run",
      fromCache,
      probe,
      reuseVerified,
      ...(skipImm ? { skipImm: true } : {}),
      ...(includeImm ? { includeImm: true } : {}),
      ...(forceImm ? { forceImm: true } : {}),
      ...(forceProbe ? { forceProbe: true } : {}),
      ...(requireGid === undefined ? {} : { requireGid }),
    };
  }
  if (command === "publish") {
    let runId: string | undefined;
    for (let index = 0; index < rest.length; index += 1) {
      const arg = rest[index]!;
      if (arg === "--run") {
        runId = rest[++index];
        if (!runId) throw new CliError("INVALID_ARGS", "--run 缺少 run-id");
      } else if (arg.startsWith("--run=")) {
        runId = arg.slice("--run=".length);
        if (!runId) throw new CliError("INVALID_ARGS", "--run 缺少 run-id");
      } else {
        throw new CliError("INVALID_ARGS", `publish 不认识参数 ${arg}`);
      }
    }
    return { command: "publish", ...(runId === undefined ? {} : { runId }) };
  }
  if (command === "inspect") {
    let local = false;
    for (const arg of rest) {
      if (arg === "--local") local = true;
      else throw new CliError("INVALID_ARGS", `inspect 不认识参数 ${arg}`);
    }
    return { command: "inspect", ...(local ? { local: true } : {}) };
  }
  if (command === "serve") {
    let host: string | undefined;
    let port: number | undefined;
    let requireGid: number | undefined;
    let allowNoAuth = false;
    for (let index = 0; index < rest.length; index += 1) {
      const arg = rest[index]!;
      if (arg === "--host") {
        host = rest[++index];
        if (!host) throw new CliError("INVALID_ARGS", "--host 缺少地址");
      } else if (arg.startsWith("--host=")) {
        host = arg.slice("--host=".length);
        if (!host) throw new CliError("INVALID_ARGS", "--host 缺少地址");
      } else if (arg === "--port") {
        port = requiredNumber(rest[++index], "--port");
      } else if (arg.startsWith("--port=")) {
        port = requiredNumber(arg.slice("--port=".length), "--port");
      } else if (arg === "--require-gid") {
        requireGid = requiredNumber(rest[++index], "--require-gid");
      } else if (arg.startsWith("--require-gid=")) {
        requireGid = requiredNumber(
          arg.slice("--require-gid=".length),
          "--require-gid",
        );
      } else if (arg === "--allow-no-auth") {
        allowNoAuth = true;
      } else {
        throw new CliError("INVALID_ARGS", `serve 不认识参数 ${arg}`);
      }
    }
    return {
      command: "serve",
      ...(host ? { host } : {}),
      ...(port !== undefined ? { port } : {}),
      ...(requireGid !== undefined ? { requireGid } : {}),
      ...(allowNoAuth ? { allowNoAuth } : {}),
    };
  }
  throw new CliError("INVALID_ARGS", `未知命令：${String(command)}`);
}

function requireGid(io: CliIo, expected: number | undefined): void {
  if (expected === undefined) return;
  const gid = io.getgid
    ? io.getgid()
    : typeof process.getgid === "function"
      ? process.getgid()
      : undefined;
  if (gid === undefined) {
    throw new CliError(
      "GID_UNAVAILABLE",
      "当前平台无法读取进程 GID；拒绝执行 --require-gid 校验。",
    );
  }
  if (gid !== expected) {
    throw new CliError(
      "GID_MISMATCH",
      `当前进程 GID=${gid}，但 --require-gid=${expected}`,
      { actualGid: gid, requiredGid: expected },
    );
  }
}

async function loadPolicyAndMain(
  paths: CliPaths,
  env: NodeJS.ProcessEnv,
  io: CliIo,
): Promise<{
  policy: Policy;
  policyYaml: string;
  mainSource: MainSource;
  mainSourceMode: "remote" | "local";
}> {
  const policyYaml = await readFile(paths.policyPath, "utf8");
  const policy = policyFromYaml(policyYaml);
  const remoteUrl = env.EDGE_MAIN_SOURCE_URL?.trim() ?? "";
  if (remoteUrl.length > 0) {
    const mainSource = await loadMainSourceFromUrl(remoteUrl, {
      fetchImpl: io.fetchImpl,
      ...(env.EDGE_VAULT_TIMEOUT_MS
        ? { timeoutMs: Number(env.EDGE_VAULT_TIMEOUT_MS) }
        : {}),
    });
    return { policy, policyYaml, mainSource, mainSourceMode: "remote" };
  }
  const mainSource = await loadMainSourceFile(paths.mainSourcePath);
  return { policy, policyYaml, mainSource, mainSourceMode: "local" };
}

interface LoadedProviderInput {
  yaml: string;
  sha256: string;
}

async function loadLocalProviders(
  paths: CliPaths,
): Promise<Record<ProviderKey, LoadedProviderInput>> {
  const result = {} as Record<ProviderKey, LoadedProviderInput>;
  for (const provider of ["flower", "imm"] as const) {
    const yaml = await readFile(paths.providers[provider], "utf8");
    result[provider] = { yaml, sha256: sha256HexText(yaml) };
  }
  return result;
}

function candidatesForRunner(
  policy: Policy,
  nodes: readonly NormalizedNode[],
  providers: Record<ProviderKey, LoadedProviderInput>,
): RunnerOptions["candidates"] {
  const rawByProvider: Record<
    ProviderKey,
    Map<string, Record<string, unknown>>
  > = {
    flower: new Map(),
    imm: new Map(),
  };
  for (const provider of ["flower", "imm"] as const) {
    const parsed = parseProviderSnapshot(
      providers[provider].yaml,
      provider,
      policy,
    );
    for (const raw of parsed.rawProxies) {
      if (typeof raw.name === "string")
        rawByProvider[provider].set(raw.name, raw);
    }
  }
  return nodes.map((node) => {
    const proxyConfig = rawByProvider[node.provider].get(node.displayName);
    if (!proxyConfig) {
      throw new InputError(`Provider 快照缺少节点原始配置：${node.id}`);
    }
    return { node, proxyConfig };
  });
}

async function loadNodesFromSnapshots(
  policy: Policy,
  providers: Record<ProviderKey, LoadedProviderInput>,
): Promise<NormalizedNode[]> {
  const nodes: NormalizedNode[] = [];
  for (const provider of ["flower", "imm"] as const) {
    nodes.push(
      ...parseProviderSnapshot(providers[provider].yaml, provider, policy)
        .nodes,
    );
  }
  return nodes;
}

function selectionBaselineMaps(plan: Plan, nodes: readonly NormalizedNode[]) {
  const idSets = selectionIdsFromPlannerSelections(plan.selections);
  const ids = new Set<string>();
  for (const values of Object.values(idSets)) {
    for (const id of values ?? []) ids.add(id);
  }
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const selectedNodeFingerprints: Record<string, string> = {};
  const selectedNodeIngressIds: Record<string, string> = {};
  for (const id of ids) {
    const node = nodeById.get(id as NormalizedNode["id"]);
    if (!node) continue;
    selectedNodeFingerprints[id] = node.configFingerprint;
    selectedNodeIngressIds[id] = node.ingressId;
  }
  return { selectedNodeFingerprints, selectedNodeIngressIds };
}

async function latestRunBaselineMaps(stateDir: string): Promise<{
  fingerprints?: Readonly<Record<string, string>>;
  ingressIds?: Readonly<Record<string, string>>;
}> {
  const ids = await listRunIds(stateDir);
  for (const id of [...ids].reverse()) {
    try {
      const manifest = await readRunManifest(stateDir, id);
      if (
        manifest.selectedNodeFingerprints ||
        manifest.selectedNodeIngressIds
      ) {
        return {
          ...(manifest.selectedNodeFingerprints
            ? { fingerprints: manifest.selectedNodeFingerprints }
            : {}),
          ...(manifest.selectedNodeIngressIds
            ? { ingressIds: manifest.selectedNodeIngressIds }
            : {}),
        };
      }
    } catch {
      // A corrupt/incomplete historical run is not a usable baseline.
    }
  }
  return {};
}

interface RunContext {
  io: CliIo;
  env: NodeJS.ProcessEnv;
  paths: CliPaths;
}

async function commandRun(
  parsed: ParsedCli,
  context: RunContext,
): Promise<number> {
  const { io, env, paths } = context;
  requireGid(io, parsed.requireGid);
  const now = io.now?.() ?? new Date();
  const lock = await acquireRunLock(paths.stateDir);
  try {
    const { policy, policyYaml, mainSource, mainSourceMode } =
      await loadPolicyAndMain(paths, env, io);
    const lastVerified = await readLastVerified(paths.stateDir);
    let providers: Record<ProviderKey, LoadedProviderInput>;
    let baselineMainVersion: string | null = null;
    let vault: VaultReadOnlySnapshot | null = null;
    let previewOnly = false;
    if (parsed.fromCache) {
      providers = await loadLocalProviders(paths);
      baselineMainVersion =
        lastVerified?.mainVersion ?? env.EDGE_BASELINE_MAIN_VERSION ?? null;
    } else {
      const adminToken = env.VAULT_ADMIN_TOKEN ?? "";
      vault = await loadVaultReadOnlySnapshot({
        policy,
        baseUrl: env.VAULT_BASE_URL ?? "",
        downloadToken: env.VAULT_DOWNLOAD_TOKEN ?? "",
        ...(adminToken.length > 0 ? { adminToken } : {}),
        fetchImpl: io.fetchImpl,
        timeoutMs: env.EDGE_VAULT_TIMEOUT_MS
          ? Number(env.EDGE_VAULT_TIMEOUT_MS)
          : undefined,
      });
      baselineMainVersion = vault.baselineMainVersion;
      previewOnly = baselineMainVersion === null;
      providers = {
        flower: vault.providers.flower,
        imm: vault.providers.imm,
      };
    }
    if (parsed.reuseVerified && !lastVerified) {
      throw new CliError(
        "NO_LAST_VERIFIED",
        "还没有上次已发布的 last-verified.json，无法使用 --reuse-verified。",
      );
    }
    const nodes = await loadNodesFromSnapshots(policy, providers);
    const runnerResult = parsed.reuseVerified
      ? {
          observations: {},
          phaseA: {
            cachedNodeIds: [],
            probedNodeIds: [],
            skippedReason: undefined as
              | "policy-disabled"
              | "explicit-skip"
              | "cooldown-active"
              | undefined,
            cooldownRemainingMs: undefined as number | undefined,
          },
          phaseB: {
            cachedNodeIds: [],
            probedNodeIds: [],
            skippedReason: undefined as
              | "policy-disabled"
              | "explicit-skip"
              | "cooldown-active"
              | undefined,
            cooldownRemainingMs: undefined as number | undefined,
          },
          engines: [],
        }
      : await runIsolatedProbes({
          policy,
          candidates: candidatesForRunner(policy, nodes, providers),
          lastVerified,
          mihomoBinary: io.mihomoBinary ?? env.MIHOMO_BIN ?? "mihomo",
          ...(io.mihomoArgs ? { mihomoArgs: io.mihomoArgs } : {}),
          ...(parsed.skipImm ? { skipImmProbe: true } : {}),
          ...(parsed.includeImm ? { includeImmProbe: true } : {}),
          ...(parsed.forceImm ? { ignoreImmCooldown: true } : {}),
          ...(parsed.forceProbe ? { ignoreCooldown: true } : {}),
          cache: {
            stateDir: paths.stateDir,
            mode: parsed.probe ? "read-write" : "read-only",
            requireAllCached: !parsed.probe,
            now: now.getTime(),
          },
          resolver:
            vault === null
              ? resolverFromMainSource(mainSource)
              : {
                  ...(vault.dns ? { dns: vault.dns } : {}),
                  ...(vault.hosts ? { hosts: vault.hosts } : {}),
                },
          ...(io.sleep ? { sleep: io.sleep } : {}),
          ...(io.random ? { random: io.random } : {}),
        });
    const flowerSkippedReason = runnerResult.phaseA.skippedReason;
    const immSkippedReason = runnerResult.phaseB.skippedReason;
    if (flowerSkippedReason && !lastVerified) {
      throw new CliError(
        "PROBE_COOLDOWN_ACTIVE",
        `Flower 探测处于防风控保护期（${flowerSkippedReason}），且尚无历史已验证配置可沿用。`,
      );
    }
    const immSkipMessage =
      immSkippedReason === "policy-disabled"
        ? "IMM 静默保护已开启（policy.probes.imm.enabled=false）：本次仅探测 Flower，IMM 兜底分组沿用已验证或策略白名单节点（0 个 IMM 连接）。"
        : immSkippedReason === "explicit-skip"
          ? "本次已通过 --skip-imm 跳过 IMM 探测（0 个 IMM 连接），IMM 兜底分组沿用已验证或策略白名单节点。"
          : immSkippedReason === "cooldown-active"
            ? `IMM 探测处于 ${policy.probes.imm.cooldownHours} 小时防风控冷却期内（剩余约 ${Math.max(1, Math.ceil((runnerResult.phaseB.cooldownRemainingMs ?? 0) / 60_000))} 分钟）：本次自动跳过 IMM 探测（0 个 IMM 连接），沿用已验证或白名单节点。`
            : undefined;
    const reuseAllByCooldown = Boolean(flowerSkippedReason);
    const plan = buildPlan({
      policy,
      nodes,
      observations: runnerResult.observations,
      lastVerified,
      existing: extractExistingTopology(mainSource, policy),
      ...(parsed.reuseVerified || reuseAllByCooldown
        ? { reuseLastVerified: true }
        : {}),
      ...(!reuseAllByCooldown && immSkippedReason
        ? { reuseImmSelections: true, immSkipReason: immSkipMessage }
        : {}),
    });
    const runId = createRunId(now);
    const createdAt = now.toISOString();
    const inputDigests = {
      policy: sha256HexText(policyYaml),
      mainSource: sha256HexText(mainSource.text),
      providers: {
        flower: providers.flower.sha256,
        imm: providers.imm.sha256,
      },
    };
    const selectedMaps = selectionBaselineMaps(plan, nodes);
    if (plan.status === "blocked") {
      const report = renderReport({
        plan,
        policy,
        nodes,
        observations: runnerResult.observations,
        previewOnly,
      });
      await writeRunArtifacts(paths.stateDir, {
        runId,
        createdAt,
        baselineMainVersion,
        policyVersion: policy.version,
        planStatus: plan.status,
        inputDigests,
        validation: {
          ok: false,
          issueCount: plan.guard.failClosedEdges.length,
        },
        ...selectedMaps,
        artifacts: [
          { path: "plan.json", content: serializePlan(plan) },
          { path: "report.md", content: report },
        ],
      });
      await pruneOldRuns(paths.stateDir, {
        keepLatestUnpublished: true,
      }).catch(() => undefined);
      throw new CliError(
        "PLAN_BLOCKED",
        "方案 Fail-Closed，已记录未通过校验的 run，拒绝生成主配置与发布。",
        { runId, failClosedEdges: plan.guard.failClosedEdges },
      );
    }
    const patch: PatchResult = patchMainYaml(mainSource.text, plan);
    const report = renderReport({
      plan,
      policy,
      nodes,
      observations: runnerResult.observations,
      diff: patch.diff,
      extraWarnings: patch.warnings,
      previewOnly,
    });
    const validator = io.validateOfflineConfig ?? validateOfflineConfig;
    const validation = await validator({
      mainYaml: patch.yaml,
      providerSnapshots: {
        [policy.providers.flower.name]: providers.flower.yaml,
        [policy.providers.imm.name]: providers.imm.yaml,
      },
      mihomoBinary: io.mihomoBinary ?? env.MIHOMO_BIN ?? "mihomo",
      ...(io.mihomoArgs ? { mihomoArgs: io.mihomoArgs } : {}),
      ...(env.EDGE_VALIDATE_TIMEOUT_MS
        ? { timeoutMs: Number(env.EDGE_VALIDATE_TIMEOUT_MS) }
        : {}),
    });
    const validationOk = validation.ok === true;
    const manifest = await writeRunArtifacts(paths.stateDir, {
      runId,
      createdAt,
      baselineMainVersion,
      policyVersion: policy.version,
      planStatus: plan.status,
      inputDigests,
      validation: {
        ok: validationOk,
        issueCount: validation.issues.length,
      },
      ...selectedMaps,
      artifacts: [
        { path: "plan.json", content: serializePlan(plan) },
        { path: "main.generated.yaml", content: patch.yaml },
        { path: "report.md", content: report },
        {
          path: "validation.json",
          content: `${JSON.stringify(
            {
              ok: validation.ok,
              issues: validation.issues,
              core: validation.core
                ? {
                    ran: validation.core.ran,
                    ok: validation.core.ok,
                    exitCode: validation.core.exitCode,
                    timedOut: validation.core.timedOut,
                    durationMs: validation.core.durationMs,
                  }
                : null,
            },
            null,
            2,
          )}\n`,
        },
        {
          path: "diff.json",
          content: `${JSON.stringify(patch.diff, null, 2)}\n`,
        },
      ],
    });
    await pruneOldRuns(paths.stateDir, {
      keepLatestUnpublished: true,
    }).catch(() => undefined);
    if (!validationOk) {
      throw new CliError(
        "VALIDATION_FAILED",
        "run 已落盘但三层校验未通过；manifest.validation.ok=false，publish 将拒绝该 run。",
        {
          runId,
          issueCount: validation.issues.length,
          issueCodes: [
            ...new Set(validation.issues.map((issue) => issue.code)),
          ],
        },
      );
    }
    output(io, {
      command: "run",
      ok: true,
      runId,
      createdAt,
      planStatus: plan.status,
      validationOk: manifest.validation?.ok === true,
      baselineMainVersion,
      previewOnly,
      mainSourceMode,
      cache: {
        phaseA: {
          cached: runnerResult.phaseA.cachedNodeIds.length,
          probed: runnerResult.phaseA.probedNodeIds.length,
        },
        phaseB: {
          cached: runnerResult.phaseB.cachedNodeIds.length,
          probed: runnerResult.phaseB.probedNodeIds.length,
        },
      },
      enginesStarted: runnerResult.engines.length,
      artifactPaths: manifest.artifacts.map((artifact) => artifact.path),
    });
    return 0;
  } finally {
    await lock.release();
  }
}

function resolverFromMainSource(mainSource: MainSource): {
  dns?: Record<string, unknown>;
  hosts?: Record<string, string | string[]>;
} {
  let value: unknown;
  try {
    value = mainSource.document.toJS();
  } catch {
    return {};
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }
  const record = value as Record<string, unknown>;
  const dns =
    typeof record.dns === "object" &&
    record.dns !== null &&
    !Array.isArray(record.dns)
      ? (record.dns as Record<string, unknown>)
      : undefined;
  const hosts: Record<string, string | string[]> = {};
  if (
    typeof record.hosts === "object" &&
    record.hosts !== null &&
    !Array.isArray(record.hosts)
  ) {
    for (const [key, entry] of Object.entries(
      record.hosts as Record<string, unknown>,
    )) {
      if (typeof entry === "string") hosts[key] = entry;
      else if (
        Array.isArray(entry) &&
        entry.every((item) => typeof item === "string")
      ) {
        hosts[key] = [...(entry as string[])];
      }
    }
  }
  return {
    ...(dns ? { dns } : {}),
    ...(Object.keys(hosts).length > 0 ? { hosts } : {}),
  };
}

async function commandPublish(
  parsed: ParsedCli,
  context: RunContext,
): Promise<number> {
  const { io, env, paths } = context;
  const result = await publishRun({
    stateDir: paths.stateDir,
    baseUrl: env.VAULT_BASE_URL ?? "",
    downloadToken: env.VAULT_DOWNLOAD_TOKEN ?? "",
    adminToken: env.VAULT_ADMIN_TOKEN ?? "",
    ...(parsed.runId ? { runId: parsed.runId } : {}),
    fetchImpl: io.fetchImpl,
    ...(env.EDGE_VAULT_TIMEOUT_MS
      ? { timeoutMs: Number(env.EDGE_VAULT_TIMEOUT_MS) }
      : {}),
    ...(env.EDGE_UPLOAD_TIMEOUT_MS
      ? { uploadTimeoutMs: Number(env.EDGE_UPLOAD_TIMEOUT_MS) }
      : {}),
    now: io.now?.() ?? new Date(),
  });
  output(io, {
    command: "publish",
    ok: true,
    runId: result.runId,
    baselineMainVersion: result.baselineMainVersion,
    publishedVersionId: result.publishedVersionId,
    acceptedAt: result.acceptedAt,
    readbackSha256: result.readbackSha256,
    lastVerifiedWritten: true,
    receiptWritten: true,
  });
  return 0;
}

async function commandInspect(
  parsed: ParsedCli,
  context: RunContext,
): Promise<number> {
  const { io, env, paths } = context;
  const { policy, mainSource, mainSourceMode } = await loadPolicyAndMain(
    paths,
    env,
    io,
  );
  const vaultBaseUrl = env.VAULT_BASE_URL?.trim() ?? "";
  const vaultDownloadToken = env.VAULT_DOWNLOAD_TOKEN?.trim() ?? "";
  const useVault =
    parsed.local !== true &&
    vaultBaseUrl.length > 0 &&
    vaultDownloadToken.length > 0;
  let providers: Record<ProviderKey, LoadedProviderInput>;
  if (useVault) {
    // Inspect never requires or sends VAULT_ADMIN_TOKEN.
    const vault = await loadVaultReadOnlySnapshot({
      policy,
      baseUrl: vaultBaseUrl,
      downloadToken: vaultDownloadToken,
      fetchImpl: io.fetchImpl,
      timeoutMs: env.EDGE_VAULT_TIMEOUT_MS
        ? Number(env.EDGE_VAULT_TIMEOUT_MS)
        : undefined,
    });
    providers = {
      flower: vault.providers.flower,
      imm: vault.providers.imm,
    };
  } else {
    providers = await loadLocalProviders(paths);
  }
  const nodes = await loadNodesFromSnapshots(policy, providers);
  const lastVerified: LastVerifiedState | null = await readLastVerified(
    paths.stateDir,
  );
  const fallbackMaps = await latestRunBaselineMaps(paths.stateDir);
  const report = inspectDrift({
    policy,
    nodes,
    lastVerified,
    mainSource,
    ...(lastVerified?.nodeFingerprints
      ? {}
      : fallbackMaps.fingerprints
        ? { baselineFingerprints: fallbackMaps.fingerprints }
        : {}),
    ...(lastVerified?.nodeIngressIds
      ? {}
      : fallbackMaps.ingressIds
        ? { baselineIngressIds: fallbackMaps.ingressIds }
        : {}),
  });
  output(io, {
    command: "inspect",
    snapshotSource: useVault ? "vault" : "local",
    mainSourceMode,
    ...report,
  });
  return report.ok ? 0 : 1;
}

function errorShape(error: unknown): {
  code: string;
  message: string;
  details?: Record<string, unknown>;
} {
  if (error instanceof CliError) {
    return {
      code: error.code,
      message: error.message,
      ...(Object.keys(error.details).length > 0
        ? { details: error.details }
        : {}),
    };
  }
  if (
    error instanceof PublishError ||
    error instanceof VaultReadOnlyError ||
    error instanceof VaultRequestError ||
    error instanceof StateError ||
    error instanceof MihomoRunnerError ||
    error instanceof PolicyError ||
    error instanceof InputError ||
    error instanceof PlanBlockedError
  ) {
    const details =
      "details" in error && typeof error.details === "object"
        ? (error.details as Record<string, unknown>)
        : undefined;
    return {
      code: "code" in error ? String(error.code) : error.name,
      message: error.message,
      ...(details ? { details } : {}),
    };
  }
  return {
    code: "INTERNAL_ERROR",
    message: error instanceof Error ? error.message : String(error),
  };
}

async function commandServe(
  parsed: ParsedCli,
  context: RunContext,
): Promise<number> {
  const { io, env, paths } = context;
  requireGid(io, parsed.requireGid);
  const host = parsed.host ?? env.EDGE_CONSOLE_HOST?.trim() ?? "127.0.0.1";
  const port =
    parsed.port ??
    (env.EDGE_CONSOLE_PORT
      ? requiredNumber(env.EDGE_CONSOLE_PORT.trim(), "EDGE_CONSOLE_PORT")
      : 8789);
  const handle = await startConsoleServer({
    stateDir: paths.stateDir,
    host,
    port,
    passcode: env.EDGE_CONSOLE_PASSCODE ?? "",
    allowNoAuth: parsed.allowNoAuth === true,
    ...(parsed.requireGid !== undefined
      ? { requireGid: parsed.requireGid }
      : {}),
  });
  output(io, {
    command: "serve",
    ok: true,
    url: handle.url,
    authRequired: parsed.allowNoAuth !== true,
  });
  await new Promise<void>((resolveStop) => {
    const shutdown = () => {
      process.off("SIGINT", shutdown);
      process.off("SIGTERM", shutdown);
      void handle.close().finally(resolveStop);
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
  });
  return 0;
}

export async function runCli(
  argv: readonly string[],
  io: CliIo = {},
): Promise<number> {
  const env = io.env ?? process.env;
  let command: ParsedCli["command"] = "help";
  try {
    const parsed = parseCliArgs(argv);
    command = parsed.command;
    if (parsed.command === "help") {
      (io.stdout ?? ((text: string) => process.stdout.write(text)))(HELP);
      return 0;
    }
    const context: RunContext = {
      io,
      env,
      paths: commandPaths(io, env),
    };
    if (parsed.command === "run") return await commandRun(parsed, context);
    if (parsed.command === "publish") {
      return await commandPublish(parsed, context);
    }
    if (parsed.command === "serve") {
      return await commandServe(parsed, context);
    }
    return await commandInspect(parsed, context);
  } catch (error) {
    writeError(io, {
      command,
      ok: false,
      error: errorShape(error),
    });
    return 1;
  }
}

const isMain =
  typeof process.argv[1] === "string" &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isMain) {
  runCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error: unknown) => {
      process.stderr.write(
        `${error instanceof Error ? error.message : String(error)}\n`,
      );
      process.exitCode = 1;
    });
}
