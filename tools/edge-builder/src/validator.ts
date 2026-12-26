import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseDocument, stringify } from "yaml";
import { zstdCompressSync } from "node:zlib";
import { compileRe2Pattern } from "./re2";
import {
  removeDirectoryWithRetry,
  sanitizeChildEnvironment,
  terminateChildProcess,
} from "./child-process";

export type ValidationLayer = "static" | "regex" | "core";

export interface ValidationIssue {
  layer: ValidationLayer;
  code: string;
  message: string;
  group?: string;
}

export interface RegexCheck {
  group: string;
  filter: string | null;
  excludeFilter: string | null;
  poolSize: number;
  matchedNames: string[];
  ok: boolean;
  message?: string;
}

export interface CoreCheckResult {
  ran: boolean;
  ok: boolean;
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  durationMs: number;
  stdout: string;
  stderr: string;
  binary: string;
  launchError?: string;
}

export interface OfflineValidationResult {
  ok: boolean;
  issues: ValidationIssue[];
  regexChecks: RegexCheck[];
  core: CoreCheckResult | null;
}

export interface StaticValidationOptions {
  /** Known node names from provider snapshots (use references are separate). */
  proxyNames?: readonly string[];
}

const BUILTIN_PROXY_TARGETS = new Set([
  "DIRECT",
  "REJECT",
  "REJECT-DROP",
  "PASS",
  "COMPATIBLE",
  "GLOBAL",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function pushIssue(
  issues: ValidationIssue[],
  layer: ValidationLayer,
  code: string,
  message: string,
  group?: string,
): void {
  issues.push({
    layer,
    code,
    message,
    ...(group === undefined ? {} : { group }),
  });
}

/** YAML 1:1 safe parse for static validation; never fetches or executes tags. */
export function parseConfigDocument(yaml: string): {
  value?: unknown;
  issues: ValidationIssue[];
} {
  const issues: ValidationIssue[] = [];
  const document = parseDocument(yaml, { uniqueKeys: true, merge: true });
  if (document.errors.length > 0) {
    pushIssue(
      issues,
      "static",
      "YAML_PARSE_ERROR",
      `主配置不是合法 YAML：${document.errors[0]?.message ?? "未知错误"}`,
    );
    return { issues };
  }
  try {
    return { value: document.toJS(), issues };
  } catch (error) {
    pushIssue(
      issues,
      "static",
      "YAML_PARSE_ERROR",
      `主配置无法转换为普通对象：${error instanceof Error ? error.message : "未知错误"}`,
    );
    return { issues };
  }
}

function providerNamesFromConfig(config: Record<string, unknown>): string[] {
  return isRecord(config["proxy-providers"])
    ? Object.keys(config["proxy-providers"])
    : [];
}

/**
 * Layer 1: duplicate names, dangling group/use references, dependency cycles
 * and groups with no selectable source. This function is pure and never runs
 * Mihomo.
 */
export function validateStaticStructure(
  config: unknown,
  options: StaticValidationOptions = {},
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (!isRecord(config)) {
    pushIssue(issues, "static", "CONFIG_NOT_OBJECT", "主配置顶层必须是映射");
    return issues;
  }
  const rawProviders = config["proxy-providers"];
  if (rawProviders !== undefined && !isRecord(rawProviders)) {
    pushIssue(
      issues,
      "static",
      "PROVIDERS_INVALID",
      "proxy-providers 必须是映射",
    );
  }
  const providerNames = providerNamesFromConfig(config);
  if (!Array.isArray(config["proxy-groups"])) {
    pushIssue(
      issues,
      "static",
      "MISSING_PROXY_GROUPS",
      "主配置缺少 proxy-groups 数组",
    );
    return issues;
  }

  const inlineProxyNames = new Set<string>();
  if (config.proxies !== undefined && !Array.isArray(config.proxies)) {
    pushIssue(issues, "static", "PROXIES_INVALID", "proxies 必须是数组");
  }
  for (const [index, raw] of (Array.isArray(config.proxies)
    ? config.proxies
    : []
  ).entries()) {
    if (
      !isRecord(raw) ||
      typeof raw.name !== "string" ||
      raw.name.length === 0
    ) {
      pushIssue(
        issues,
        "static",
        "PROXY_NAME_INVALID",
        `proxies[${index}] 缺少非空 name`,
      );
      continue;
    }
    if (inlineProxyNames.has(raw.name)) {
      pushIssue(
        issues,
        "static",
        "DUPLICATE_PROXY_NAME",
        `proxies 中存在重名节点：${raw.name}`,
      );
    }
    inlineProxyNames.add(raw.name);
  }

  const groups: Array<{ group: Record<string, unknown>; name?: string }> = [];
  const groupNames = new Set<string>();
  const duplicateGroups = new Set<string>();
  for (const [index, raw] of (config["proxy-groups"] as unknown[]).entries()) {
    if (!isRecord(raw)) {
      pushIssue(
        issues,
        "static",
        "GROUP_INVALID",
        `proxy-groups[${index}] 必须是映射`,
      );
      continue;
    }
    if (typeof raw.name !== "string" || raw.name.length === 0) {
      pushIssue(
        issues,
        "static",
        "GROUP_NAME_INVALID",
        `proxy-groups[${index}] 缺少非空 name`,
      );
      groups.push({ group: raw });
      continue;
    }
    if (typeof raw.type !== "string" || raw.type.length === 0) {
      pushIssue(
        issues,
        "static",
        "GROUP_TYPE_INVALID",
        `策略组 ${raw.name} 缺少非空 type`,
        raw.name,
      );
    }
    if (groupNames.has(raw.name)) {
      duplicateGroups.add(raw.name);
      pushIssue(
        issues,
        "static",
        "DUPLICATE_GROUP_NAME",
        `proxy-groups 中存在重名策略组：${raw.name}`,
        raw.name,
      );
    }
    groupNames.add(raw.name);
    groups.push({ group: raw, name: raw.name });
  }

  const providerNameSet = new Set(providerNames);
  const knownProxyNames = new Set([
    ...BUILTIN_PROXY_TARGETS,
    ...groupNames,
    ...inlineProxyNames,
    ...(options.proxyNames ?? []),
  ]);

  for (const { group, name } of groups) {
    if (!name) continue;
    if (inlineProxyNames.has(name)) {
      pushIssue(
        issues,
        "static",
        "NAME_COLLISION",
        `策略组与内联节点重名：${name}`,
        name,
      );
    }
    const rawProxies = group.proxies;
    if (rawProxies !== undefined && !Array.isArray(rawProxies)) {
      pushIssue(
        issues,
        "static",
        "GROUP_PROXIES_INVALID",
        `策略组 ${name} 的 proxies 必须是数组`,
        name,
      );
    }
    const proxyRefs = Array.isArray(rawProxies) ? rawProxies : [];
    const seenRefs = new Set<string>();
    for (const [index, item] of proxyRefs.entries()) {
      if (typeof item !== "string" || item.length === 0) {
        pushIssue(
          issues,
          "static",
          "PROXY_REF_INVALID",
          `策略组 ${name} 的 proxies[${index}] 必须是非空字符串`,
          name,
        );
        continue;
      }
      if (seenRefs.has(item)) {
        pushIssue(
          issues,
          "static",
          "DUPLICATE_PROXY_REF",
          `策略组 ${name} 重复引用 ${item}`,
          name,
        );
      }
      seenRefs.add(item);
      if (!knownProxyNames.has(item)) {
        pushIssue(
          issues,
          "static",
          "DANGLING_PROXY_REF",
          `策略组 ${name} 引用了不存在的节点/组：${item}`,
          name,
        );
      }
    }
    const rawUse = group.use;
    if (rawUse !== undefined && !Array.isArray(rawUse)) {
      pushIssue(
        issues,
        "static",
        "GROUP_USE_INVALID",
        `策略组 ${name} 的 use 必须是数组`,
        name,
      );
    }
    const useRefs = Array.isArray(rawUse) ? rawUse : [];
    const seenProviders = new Set<string>();
    for (const [index, item] of useRefs.entries()) {
      if (typeof item !== "string" || item.length === 0) {
        pushIssue(
          issues,
          "static",
          "USE_REF_INVALID",
          `策略组 ${name} 的 use[${index}] 必须是非空字符串`,
          name,
        );
        continue;
      }
      if (seenProviders.has(item)) {
        pushIssue(
          issues,
          "static",
          "DUPLICATE_USE_REF",
          `策略组 ${name} 重复引用 Provider ${item}`,
          name,
        );
      }
      seenProviders.add(item);
      if (!providerNameSet.has(item)) {
        pushIssue(
          issues,
          "static",
          "DANGLING_USE_REF",
          `策略组 ${name} 的 use 引用了不存在的 Provider：${item}`,
          name,
        );
      }
    }
    const includeAll =
      group["include-all"] === true ||
      group["include-all-proxies"] === true ||
      group["include-all-providers"] === true;
    if (proxyRefs.length === 0 && useRefs.length === 0 && !includeAll) {
      pushIssue(
        issues,
        "static",
        "EMPTY_GROUP",
        `策略组 ${name} 为空：proxies/use 都没有任何来源`,
        name,
      );
    }
  }

  // Dependency graph only follows group -> group references in `proxies`.
  const adjacency = new Map<string, string[]>();
  for (const { group, name } of groups) {
    if (!name || duplicateGroups.has(name)) continue;
    const refs = asStringArray(group.proxies).filter(
      (ref) => groupNames.has(ref) && ref !== name,
    );
    adjacency.set(name, [...new Set(refs)]);
  }
  const reportedSelfCycles = new Set<string>();
  for (const item of groups) {
    const name = item.name;
    if (!name) continue;
    if (asStringArray(item.group.proxies).includes(name)) {
      if (reportedSelfCycles.has(name)) {
        adjacency.delete(name);
        continue;
      }
      reportedSelfCycles.add(name);
      pushIssue(
        issues,
        "static",
        "GROUP_CYCLE",
        `策略组依赖循环：${name} -> ${name}`,
        name,
      );
      adjacency.delete(name);
    }
  }
  const state = new Map<string, "visiting" | "done">();
  const stack: string[] = [];
  const reportedCycles = new Set<string>();
  const visit = (name: string): void => {
    const current = state.get(name);
    if (current === "done") return;
    if (current === "visiting") {
      const start = stack.indexOf(name);
      const cycle = [...stack.slice(start), name];
      const key = [...new Set(cycle)].sort().join("|");
      if (!reportedCycles.has(key)) {
        reportedCycles.add(key);
        pushIssue(
          issues,
          "static",
          "GROUP_CYCLE",
          `策略组依赖循环：${cycle.join(" -> ")}`,
          name,
        );
      }
      return;
    }
    state.set(name, "visiting");
    stack.push(name);
    for (const next of adjacency.get(name) ?? []) visit(next);
    stack.pop();
    state.set(name, "done");
  };
  for (const name of adjacency.keys()) visit(name);
  return issues;
}

/**
 * Extracts proxy names from a provider snapshot (`proxies:` mapping, or a
 * top-level proxy array). Used for real regex matching and offline file tests.
 */
export function parseProviderProxyList(yaml: string): unknown[] {
  const document = parseDocument(yaml, { uniqueKeys: true });
  if (document.errors.length > 0) {
    throw new Error(document.errors[0]?.message ?? "Provider YAML 解析失败");
  }
  const value = document.toJS() as unknown;
  const list = Array.isArray(value)
    ? value
    : isRecord(value) && Array.isArray(value.proxies)
      ? value.proxies
      : null;
  if (!list) throw new Error("Provider 快照缺少 proxies 数组");
  return list;
}

export function extractProviderProxyNames(yaml: string): string[] {
  const names: string[] = [];
  for (const [index, raw] of parseProviderProxyList(yaml).entries()) {
    if (
      !isRecord(raw) ||
      typeof raw.name !== "string" ||
      raw.name.length === 0
    ) {
      throw new Error(`Provider proxies[${index}] 缺少非空 name`);
    }
    names.push(raw.name);
  }
  return names;
}

export { compileRe2Pattern } from "./re2";

/**
 * Layer 2: compile every filter/exclude-filter and verify it really matches at
 * least one node in its own `use` providers (using the snapshots, not guesses).
 */
export function validateRegexMatches(
  config: unknown,
  providers: Readonly<Record<string, readonly string[]>>,
): { issues: ValidationIssue[]; checks: RegexCheck[] } {
  const issues: ValidationIssue[] = [];
  const checks: RegexCheck[] = [];
  if (!isRecord(config) || !Array.isArray(config["proxy-groups"])) {
    return { issues, checks };
  }
  const inlineProxyNames = Array.isArray(config.proxies)
    ? config.proxies
        .map((raw) =>
          isRecord(raw) && typeof raw.name === "string" ? raw.name : null,
        )
        .filter((name): name is string => name !== null)
    : [];

  for (const raw of config["proxy-groups"]) {
    if (!isRecord(raw) || typeof raw.name !== "string") continue;
    const name = raw.name;
    const filterValue = raw.filter;
    const excludeValue = raw["exclude-filter"];
    if (filterValue === undefined && excludeValue === undefined) continue;
    if (filterValue !== undefined && typeof filterValue !== "string") {
      pushIssue(
        issues,
        "regex",
        "FILTER_NOT_STRING",
        `策略组 ${name} 的 filter 必须是字符串正则`,
        name,
      );
      continue;
    }
    if (excludeValue !== undefined && typeof excludeValue !== "string") {
      pushIssue(
        issues,
        "regex",
        "EXCLUDE_FILTER_NOT_STRING",
        `策略组 ${name} 的 exclude-filter 必须是字符串正则`,
        name,
      );
      continue;
    }
    const filter = typeof filterValue === "string" ? filterValue : null;
    const excludeFilter =
      typeof excludeValue === "string" ? excludeValue : null;
    const includeRegexes: RegExp[] = [];
    const excludeRegexes: RegExp[] = [];
    let invalid = false;
    try {
      if (filter !== null && filter.length > 0) {
        // Mihomo splits `filter` on backtick (`) and evaluates each regex in
        // order, preserving filter order across matched nodes.
        for (const part of filter.split("`")) {
          includeRegexes.push(compileRe2Pattern(part));
        }
      }
    } catch {
      invalid = true;
      pushIssue(
        issues,
        "regex",
        "FILTER_INVALID",
        `策略组 ${name} 的 filter 不能编译为正则：${filter}`,
        name,
      );
    }
    try {
      if (excludeFilter !== null && excludeFilter.length > 0) {
        for (const part of excludeFilter.split("`")) {
          excludeRegexes.push(compileRe2Pattern(part));
        }
      }
    } catch {
      invalid = true;
      pushIssue(
        issues,
        "regex",
        "EXCLUDE_FILTER_INVALID",
        `策略组 ${name} 的 exclude-filter 不能编译为正则：${excludeFilter}`,
        name,
      );
    }
    if (invalid) {
      checks.push({
        group: name,
        filter,
        excludeFilter,
        poolSize: 0,
        matchedNames: [],
        ok: false,
        message: "正则无法编译",
      });
      continue;
    }
    const providerRefs = asStringArray(raw.use);
    const providerNodeNames: string[] = [];
    let missingProviderSnapshot = false;
    for (const provider of providerRefs) {
      const nodes = providers[provider];
      if (!nodes) {
        missingProviderSnapshot = true;
        continue;
      }
      providerNodeNames.push(...nodes);
    }
    if (missingProviderSnapshot) {
      checks.push({
        group: name,
        filter,
        excludeFilter,
        poolSize: providerNodeNames.length,
        matchedNames: [],
        ok: false,
        message: "缺少 use 中某些 Provider 的快照，无法核对正则实际命中",
      });
      continue;
    }
    const pool = [
      ...new Set([...asStringArray(raw.proxies), ...providerNodeNames]),
    ];
    // Only scalar proxy targets are candidates for regex matching; built-in
    // DIRECT/REJECT entries are not Provider nodes.
    const nodePool = pool.filter(
      (candidate) =>
        !BUILTIN_PROXY_TARGETS.has(candidate) ||
        inlineProxyNames.includes(candidate),
    );
    const included: string[] = [];
    if (includeRegexes.length === 0) {
      included.push(...nodePool);
    } else {
      const seenIncluded = new Set<string>();
      for (const regex of includeRegexes) {
        for (const candidate of nodePool) {
          if (!seenIncluded.has(candidate) && regex.test(candidate)) {
            seenIncluded.add(candidate);
            included.push(candidate);
          }
        }
      }
    }
    const effective =
      excludeRegexes.length === 0
        ? included
        : included.filter(
            (candidate) =>
              !excludeRegexes.some((regex) => regex.test(candidate)),
          );
    const ok = effective.length > 0;
    checks.push({
      group: name,
      filter,
      excludeFilter,
      poolSize: nodePool.length,
      matchedNames: effective,
      ok,
      ...(ok ? {} : { message: "正则实际命中 0 个节点" }),
    });
    if (!ok) {
      pushIssue(
        issues,
        "regex",
        "FILTER_NO_MATCH",
        `策略组 ${name} 的 filter/exclude-filter 实际命中 0 个节点（池大小 ${nodePool.length}）`,
        name,
      );
    }
  }
  return { issues, checks };
}

export interface OfflineValidationOptions {
  /** Generated YAML; the original string is never modified on disk. */
  mainYaml: string;
  /** Provider name -> local cached snapshot YAML. */
  providerSnapshots: Readonly<Record<string, string>>;
  /** Defaults to MIHOMO_BIN or `mihomo`; never downloaded automatically. */
  mihomoBinary?: string;
  mihomoArgs?: readonly string[];
  timeoutMs?: number;
  tempRoot?: string;
}

function capOutput(value: string, limit = 12_000): string {
  return value.length > limit ? value.slice(-limit) : value;
}

export interface EmptyRuleProviderStub {
  behavior: string;
  format: "yaml" | "text" | "mrs";
  extension: "yaml" | "txt" | "mrs";
  data: Buffer;
}

function normalizedRuleBehavior(value: unknown): string {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim().toLowerCase()
    : "classical";
}

/**
 * Builds a zero-rule stub in the original rule-provider format. MRS is a
 * zstd-compressed binary header (MRSv1, behavior byte, count=0, extraLen=0),
 * not plain text with a .mrs suffix.
 */
export function buildEmptyRuleProviderStub(
  formatValue: unknown,
  behaviorValue: unknown,
): EmptyRuleProviderStub {
  const behavior = normalizedRuleBehavior(behaviorValue);
  const rawFormat =
    typeof formatValue === "string" && formatValue.trim().length > 0
      ? formatValue.trim().toLowerCase()
      : "yaml";
  if (rawFormat === "mrs") {
    const behaviorByte =
      behavior === "domain"
        ? 0
        : behavior === "ipcidr"
          ? 1
          : behavior === "classical"
            ? 2
            : 255;
    const payload = Buffer.alloc(21);
    payload.write("MRS", 0, "latin1");
    payload[3] = 1;
    payload[4] = behaviorByte;
    payload.writeBigInt64BE(0n, 5);
    payload.writeBigInt64BE(0n, 13);
    return {
      behavior,
      format: "mrs",
      extension: "mrs",
      data: zstdCompressSync(payload),
    };
  }
  if (rawFormat === "text") {
    return {
      behavior,
      format: "text",
      extension: "txt",
      data: Buffer.from("", "utf8"),
    };
  }
  return {
    behavior,
    format: "yaml",
    extension: "yaml",
    data: Buffer.from("payload: []\n", "utf8"),
  };
}

async function writeOfflineTestCopy(
  tempDir: string,
  config: unknown,
  providerSnapshots: Readonly<Record<string, string>>,
): Promise<string> {
  if (!isRecord(config)) {
    throw new Error("主配置不是映射，无法准备离线测试副本");
  }
  let copy: Record<string, unknown> = { ...config };
  if (isRecord(config["proxy-providers"])) {
    const providers = structuredClone(config["proxy-providers"]) as Record<
      string,
      unknown
    >;
    const providersDir = join(tempDir, "providers");
    await mkdir(providersDir, { recursive: true });
    for (const [index, providerName] of Object.keys(providers).entries()) {
      const snapshot = providerSnapshots[providerName];
      if (snapshot === undefined) {
        throw new Error(`缺少 Provider ${providerName} 的本地快照`);
      }
      const proxyList = parseProviderProxyList(snapshot);
      const relativePath = `./providers/provider-${index}.yaml`;
      await writeFile(
        join(providersDir, `provider-${index}.yaml`),
        stringify({ proxies: proxyList }, { lineWidth: 0 }),
        "utf8",
      );
      // Replace the whole definition so remote URL/header/health-check fields
      // cannot survive into the temporary copy. Production files are untouched.
      providers[providerName] = { type: "file", path: relativePath };
    }
    copy = { ...copy, "proxy-providers": providers };
  }
  if (isRecord(config["rule-providers"])) {
    const rules = structuredClone(config["rule-providers"]) as Record<
      string,
      unknown
    >;
    const rulesDir = join(tempDir, "rules");
    for (const [index, providerName] of Object.keys(rules).entries()) {
      const original = rules[providerName];
      if (
        !isRecord(original) ||
        String(original.type).toLowerCase() !== "http"
      ) {
        continue;
      }
      const stub = buildEmptyRuleProviderStub(
        original.format,
        original.behavior,
      );
      await mkdir(rulesDir, { recursive: true });
      const relativePath = `./rules/provider-${index}.${stub.extension}`;
      await writeFile(
        join(rulesDir, `provider-${index}.${stub.extension}`),
        stub.data,
      );
      // Keep only local-file fields. url/header/proxy/interval/health-check-like
      // remote settings cannot survive into this disposable verification copy.
      rules[providerName] = {
        type: "file",
        behavior: stub.behavior,
        format: stub.format,
        path: relativePath,
      };
    }
    copy = { ...copy, "rule-providers": rules };
  }
  const mainPath = join(tempDir, "main.yaml");
  await writeFile(mainPath, stringify(copy, { lineWidth: 0 }), "utf8");
  return mainPath;
}

interface CoreProcessState {
  stdout: string;
  stderr: string;
  timedOut: boolean;
  spawnError: Error | null;
}

async function runMihomoTest(
  binary: string,
  args: readonly string[],
  tempDir: string,
  mainPath: string,
  timeoutMs: number,
): Promise<CoreCheckResult> {
  const started = Date.now();
  let child: ChildProcess | undefined;
  const state: CoreProcessState = {
    stdout: "",
    stderr: "",
    timedOut: false,
    spawnError: null,
  };
  try {
    child = spawn(binary, [...args, "-t", "-d", tempDir, "-f", mainPath], {
      cwd: tempDir,
      env: sanitizeChildEnvironment(),
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    const spawned = child;
    spawned.stdout?.on("data", (chunk: Buffer) => {
      state.stdout = capOutput(state.stdout + chunk.toString("utf8"));
    });
    spawned.stderr?.on("data", (chunk: Buffer) => {
      state.stderr = capOutput(state.stderr + chunk.toString("utf8"));
    });
    const exited = new Promise<{ code: number | null; signal: string | null }>(
      (resolve) => {
        let settled = false;
        const finish = (code: number | null, signal: string | null): void => {
          if (settled) return;
          settled = true;
          resolve({ code, signal });
        };
        spawned.once("error", (error) => {
          state.spawnError = error;
          finish(null, null);
        });
        spawned.once("exit", (code, signal) => finish(code, signal));
      },
    );
    let timeout: NodeJS.Timeout | undefined;
    const timedOut = new Promise<"timeout">((resolve) => {
      timeout = setTimeout(() => resolve("timeout"), timeoutMs);
      timeout.unref?.();
    });
    const result = await Promise.race([exited, timedOut]);
    if (timeout) clearTimeout(timeout);
    if (result === "timeout") {
      state.timedOut = true;
      await terminateChildProcess(spawned, Math.min(1500, timeoutMs));
    }
    const durationMs = Date.now() - started;
    const exitCode = state.timedOut
      ? null
      : (result as { code: number | null }).code;
    const signal = state.timedOut
      ? null
      : (result as { signal: string | null }).signal;
    return {
      ran: !state.spawnError,
      ok:
        !state.timedOut &&
        !state.spawnError &&
        exitCode === 0 &&
        signal === null,
      exitCode,
      signal,
      timedOut: state.timedOut,
      durationMs,
      stdout: state.stdout,
      stderr: state.stderr,
      binary,
      ...(state.spawnError ? { launchError: state.spawnError.message } : {}),
    };
  } catch (error) {
    return {
      ran: false,
      ok: false,
      exitCode: null,
      signal: null,
      timedOut: false,
      durationMs: Date.now() - started,
      stdout: state.stdout,
      stderr: state.stderr,
      binary,
      launchError: error instanceof Error ? error.message : String(error),
    };
  } finally {
    if (child?.pid !== undefined) {
      await terminateChildProcess(child, 1000).catch(() => undefined);
    }
  }
}

/**
 * Runs all three layers. Layer 3 writes only a fresh temporary copy under the
 * OS temp directory (never the formal generated file), swaps every
 * proxy-provider for a local file provider, runs `mihomo -t`, then removes it.
 */
export async function validateOfflineConfig(
  options: OfflineValidationOptions,
): Promise<OfflineValidationResult> {
  const issues: ValidationIssue[] = [];
  const parsed = parseConfigDocument(options.mainYaml);
  issues.push(...parsed.issues);
  if (parsed.value === undefined) {
    return { ok: false, issues, regexChecks: [], core: null };
  }
  const config = parsed.value;
  const providerNodes: Record<string, string[]> = {};
  const configuredProviders = isRecord(config)
    ? providerNamesFromConfig(config as Record<string, unknown>)
    : [];
  const snapshotNames = new Set(Object.keys(options.providerSnapshots));
  for (const name of configuredProviders) {
    const snapshot = options.providerSnapshots[name];
    if (snapshot === undefined) {
      pushIssue(
        issues,
        "regex",
        "PROVIDER_SNAPSHOT_MISSING",
        `缺少 Provider ${name} 的本地缓存快照，无法核对正则或离线校验`,
      );
      continue;
    }
    try {
      providerNodes[name] = extractProviderProxyNames(snapshot);
    } catch (error) {
      pushIssue(
        issues,
        "regex",
        "PROVIDER_SNAPSHOT_INVALID",
        `Provider ${name} 的本地快照非法：${error instanceof Error ? error.message : "未知错误"}`,
      );
    }
  }
  for (const name of snapshotNames) {
    if (!configuredProviders.includes(name)) {
      pushIssue(
        issues,
        "regex",
        "UNKNOWN_PROVIDER_SNAPSHOT",
        `提供了主配置未声明的 Provider 快照：${name}`,
      );
    }
  }
  issues.push(
    ...validateStaticStructure(config, {
      proxyNames: Object.values(providerNodes).flat(),
    }),
  );
  const regex = validateRegexMatches(config, providerNodes);
  issues.push(...regex.issues);

  let core: CoreCheckResult | null = null;
  if (issues.length === 0) {
    const root = options.tempRoot ?? tmpdir();
    await mkdir(root, { recursive: true });
    const tempDir = await mkdtemp(join(root, "edge-builder-validate-"));
    try {
      let mainPath: string;
      try {
        mainPath = await writeOfflineTestCopy(
          tempDir,
          config,
          options.providerSnapshots,
        );
      } catch (error) {
        pushIssue(
          issues,
          "core",
          "OFFLINE_COPY_FAILED",
          `准备离线测试副本失败：${error instanceof Error ? error.message : "未知错误"}`,
        );
        mainPath = "";
      }
      if (mainPath.length > 0) {
        core = await runMihomoTest(
          options.mihomoBinary ?? process.env.MIHOMO_BIN ?? "mihomo",
          options.mihomoArgs ?? [],
          tempDir,
          mainPath,
          options.timeoutMs ?? 20_000,
        );
        if (!core.ran) {
          pushIssue(
            issues,
            "core",
            "MIHOMO_NOT_STARTED",
            `无法启动 mihomo -t：${core.launchError ?? "未知错误"}`,
          );
        } else if (core.timedOut) {
          pushIssue(
            issues,
            "core",
            "MIHOMO_TEST_TIMEOUT",
            `离线 mihomo -t 超过 ${options.timeoutMs ?? 20_000}ms 超时。`,
          );
        } else if (!core.ok) {
          pushIssue(
            issues,
            "core",
            "MIHOMO_TEST_FAILED",
            `离线 mihomo -t 失败（exit=${String(core.exitCode)}）：${capOutput(core.stderr || core.stdout, 2000).trim()}`,
          );
        }
      }
    } finally {
      await removeDirectoryWithRetry(tempDir);
    }
  }
  return {
    ok: issues.length === 0 && core?.ok === true,
    issues,
    regexChecks: regex.checks,
    core,
  };
}

/** Convenience predicate used by callers that only need all-issues summary. */
export function hasValidationErrors(
  issues: readonly ValidationIssue[],
): boolean {
  return issues.some(
    (issue) =>
      issue.layer === "static" ||
      issue.layer === "regex" ||
      issue.layer === "core",
  );
}
