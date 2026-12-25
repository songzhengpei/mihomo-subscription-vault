import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isMap, isScalar, isSeq, parseDocument } from "yaml";
import {
  EDGE_IDS,
  PROVIDER_KEYS,
  loadPolicyFile,
  type EdgeId,
  type Policy,
  type ProviderKey,
} from "./policy";

export type NodeId = `${ProviderKey}::${string}`;

export const UNKNOWN_INGRESS = "unknown";

/**
 * The normalized identity of one provider node.
 *
 * `originalServer` is the provider snapshot's server field, before any local
 * host override. `ingressId` comes only from an explicit policy mapping and is
 * never guessed from the displayName. The fingerprint hashes the whole proxy
 * config except `name`, so a same-name/different-config change is detectable.
 */
export interface NormalizedNode {
  id: NodeId;
  provider: ProviderKey;
  providerName: string;
  displayName: string;
  originalServer: string;
  port: number;
  protocol: string;
  ingressId: string;
  configFingerprint: string;
  /** Zero-based position in the provider snapshot (provider order is kept). */
  sourceOrder: number;
}

export class InputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InputError";
  }
}

export function makeNodeId(provider: ProviderKey, displayName: string): NodeId {
  return `${provider}::${displayName}`;
}

export function parseNodeId(
  id: string,
): { provider: ProviderKey; displayName: string } | null {
  const separator = id.indexOf("::");
  if (separator < 1) return null;
  const provider = id.slice(0, separator);
  if (provider !== "flower" && provider !== "imm") return null;
  const displayName = id.slice(separator + 2);
  if (displayName.length === 0) return null;
  return { provider, displayName };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function canonicalJson(value: unknown, stack: Set<object> = new Set()): string {
  if (value === null) return "null";
  if (typeof value === "string" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new InputError(
        "节点配置包含非有限数字，无法计算 configFingerprint",
      );
    }
    return JSON.stringify(value);
  }
  if (typeof value === "bigint") return JSON.stringify(value.toString());
  if (typeof value !== "object") {
    throw new InputError(
      "节点配置包含无法序列化的值，无法计算 configFingerprint",
    );
  }
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (stack.has(value)) {
    throw new InputError("节点配置存在循环引用，无法计算 configFingerprint");
  }
  stack.add(value);
  try {
    if (Array.isArray(value)) {
      return `[${value.map((item) => canonicalJson(item, stack)).join(",")}]`;
    }
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort();
    return `{${keys
      .map(
        (key) => `${JSON.stringify(key)}:${canonicalJson(record[key], stack)}`,
      )
      .join(",")}}`;
  } finally {
    stack.delete(value);
  }
}

/** Deterministic SHA-256 of connection-defining config (everything except name). */
export function fingerprintProxyConfig(proxy: Record<string, unknown>): string {
  const withoutName: Record<string, unknown> = {};
  for (const key of Object.keys(proxy)) {
    if (key !== "name") withoutName[key] = proxy[key];
  }
  return createHash("sha256")
    .update(`edge-builder:node-config:v1\n${canonicalJson(withoutName)}`)
    .digest("hex");
}

function buildIngressMap(
  policy: Policy,
  provider: ProviderKey,
): Map<string, string> {
  const result = new Map<string, string>();
  for (const rule of policy.ingresses[provider]) {
    for (const server of rule.originalServers) result.set(server, rule.id);
  }
  return result;
}

export function resolveIngressId(
  policy: Policy,
  provider: ProviderKey,
  originalServer: string,
): string {
  return (
    buildIngressMap(policy, provider).get(originalServer) ?? UNKNOWN_INGRESS
  );
}

function validPort(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isInteger(value) && value >= 1 && value <= 65535
      ? value
      : null;
  }
  if (typeof value === "string" && /^\d+$/.test(value)) {
    const parsed = Number(value);
    return Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535
      ? parsed
      : null;
  }
  return null;
}

/**
 * Normalizes raw provider proxies (already converted from YAML) without
 * mutating them. Display names must be unique within one provider.
 */
export function normalizeProviderNodes(
  provider: ProviderKey,
  rawProxies: readonly unknown[],
  policy: Policy,
): NormalizedNode[] {
  if (!PROVIDER_KEYS.includes(provider)) {
    throw new InputError(`未知 provider: ${String(provider)}`);
  }
  if (!Array.isArray(rawProxies)) {
    throw new InputError(`${provider} 节点列表必须是数组`);
  }
  const ingressMap = buildIngressMap(policy, provider);
  const providerName = policy.providers[provider].name;
  const names = new Set<string>();
  const nodes: NormalizedNode[] = [];

  for (const [index, item] of rawProxies.entries()) {
    if (!isRecord(item))
      throw new InputError(`${provider}[${index}] 不是节点对象`);
    const { name, server, port: rawPort, type } = item;
    if (typeof name !== "string" || name.length === 0) {
      throw new InputError(`${provider}[${index}].name 必须是非空字符串`);
    }
    if (/[\r\n\0]/.test(name)) {
      throw new InputError(`${provider}[${index}].name 不能包含换行或控制字符`);
    }
    if (names.has(name)) {
      throw new InputError(`${provider} 节点 displayName 重复：${name}`);
    }
    names.add(name);
    if (
      typeof server !== "string" ||
      server.length === 0 ||
      /[\r\n\0]/.test(server)
    ) {
      throw new InputError(`${provider}[${index}].server 必须是非空单行字符串`);
    }
    if (typeof type !== "string" || type.length === 0) {
      throw new InputError(`${provider}[${index}].type 必须是非空字符串`);
    }
    const port = validPort(rawPort);
    if (port === null)
      throw new InputError(`${provider}[${index}].port 必须是 1..65535 的整数`);

    try {
      const configFingerprint = fingerprintProxyConfig(item);
      nodes.push({
        id: makeNodeId(provider, name),
        provider,
        providerName,
        displayName: name,
        originalServer: server,
        port,
        protocol: type,
        ingressId: ingressMap.get(server) ?? UNKNOWN_INGRESS,
        configFingerprint,
        sourceOrder: index,
      });
    } catch (error) {
      if (error instanceof InputError) {
        throw new InputError(`${provider}[${index}]: ${error.message}`);
      }
      throw error;
    }
  }
  return nodes;
}

/** Parses a local provider YAML snapshot (`proxies: [...]`). */
export function parseProviderYaml(
  text: string,
  provider: ProviderKey,
  policy: Policy,
): NormalizedNode[] {
  const document = parseDocument(text, { uniqueKeys: true });
  if (document.errors.length > 0) {
    throw new InputError(
      `${provider} 节点快照 YAML 解析失败：${document.errors[0]?.message ?? "未知错误"}`,
    );
  }
  let value: unknown;
  try {
    value = document.toJS();
  } catch (error) {
    throw new InputError(
      `${provider} 节点快照无法转换：${error instanceof Error ? error.message : "未知错误"}`,
    );
  }
  if (!isRecord(value))
    throw new InputError(`${provider} 节点快照顶层必须是映射`);
  if (!Array.isArray(value.proxies)) {
    throw new InputError(`${provider} 节点快照缺少 proxies 数组`);
  }
  return normalizeProviderNodes(provider, value.proxies, policy);
}

export async function loadProviderFile(
  path: string,
  provider: ProviderKey,
  policy: Policy,
): Promise<NormalizedNode[]> {
  return parseProviderYaml(await readFile(path, "utf8"), provider, policy);
}

/**
 * A parsed local main source. The original text and yaml Document are kept so
 * the patcher can work on the authoritative private template, never on a
 * re-serialized Vault download.
 */
export interface MainSource {
  text: string;
  document: ReturnType<typeof parseDocument>;
  groupNames: string[];
}

function stringField(value: unknown, key: string): string | undefined {
  if (!isMap(value)) return undefined;
  const field = (
    value as { get(key: string, keepScalar?: boolean): unknown }
  ).get(key, true);
  return isScalar(field) && typeof field.value === "string"
    ? field.value
    : undefined;
}

export function parseMainSource(text: string): MainSource {
  const document = parseDocument(text, { uniqueKeys: true });
  if (document.errors.length > 0) {
    throw new InputError(
      `main.source.yaml 解析失败：${document.errors[0]?.message ?? "未知错误"}`,
    );
  }
  const groups = document.get("proxy-groups", true);
  const groupNames: string[] = [];
  if (isSeq(groups)) {
    for (const item of groups.items) {
      const name = stringField(item, "name");
      if (name !== undefined) groupNames.push(name);
    }
  }
  return { text, document, groupNames };
}

export async function loadMainSourceFile(path: string): Promise<MainSource> {
  return parseMainSource(await readFile(path, "utf8"));
}

/** Existing child names of the three managed outer groups, in source order. */
export interface ExistingTopology {
  edgeProxies: Partial<Record<EdgeId, string[]>>;
}

export function extractExistingTopology(
  source: MainSource,
  policy: Policy,
): ExistingTopology {
  const groups = source.document.get("proxy-groups", true);
  const result: ExistingTopology = { edgeProxies: {} };
  if (!isSeq(groups)) return result;
  for (const edgeId of EDGE_IDS) {
    const outerName = policy.managed.groups[edgeId];
    for (const item of groups.items) {
      if (stringField(item, "name") !== outerName || !isMap(item)) continue;
      const proxies = item.get("proxies", true);
      if (!isSeq(proxies)) break;
      const names: string[] = [];
      for (const proxy of proxies.items) {
        if (isScalar(proxy) && typeof proxy.value === "string")
          names.push(proxy.value);
      }
      result.edgeProxies[edgeId] = names;
      break;
    }
  }
  return result;
}

export interface LocalInputPaths {
  policy: string;
  mainSource: string;
  providers: Record<ProviderKey, string>;
}

export interface LocalInputs {
  policy: Policy;
  mainSource: MainSource;
  nodes: NormalizedNode[];
  topology: ExistingTopology;
}

/**
 * Round-1 local-only loader. It never fetches a subscription URL and never
 * connects to a real provider: all input is read from explicitly local files.
 */
export async function loadLocalInputs(
  paths: LocalInputPaths,
): Promise<LocalInputs> {
  const policy = await loadPolicyFile(paths.policy);
  const mainSource = await loadMainSourceFile(paths.mainSource);
  const nodes: NormalizedNode[] = [];
  for (const provider of policy.providers.order) {
    nodes.push(
      ...(await loadProviderFile(paths.providers[provider], provider, policy)),
    );
  }
  return {
    policy,
    mainSource,
    nodes,
    topology: extractExistingTopology(mainSource, policy),
  };
}
