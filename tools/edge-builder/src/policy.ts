import { readFile } from "node:fs/promises";
import { parseDocument } from "yaml";
import { compileRe2Pattern } from "./re2";

export const EDGE_IDS = ["edge01", "edge02", "edge03"] as const;
export type EdgeId = (typeof EDGE_IDS)[number];

export const PROVIDER_KEYS = ["flower", "imm"] as const;
export type ProviderKey = (typeof PROVIDER_KEYS)[number];

/** Fixed, architecture-defined namespace for generated (managed) policy groups. */
export const EDGE_PREFIX: Record<EdgeId, string> = {
  edge01: "E01",
  edge02: "E02",
  edge03: "E03",
};

export const UDP_PREFIX = "UDP";

/** Configurable defaults taken from docs/edge-builder-plan.md v4. */
export const DEFAULT_AD_FREE_REGIONS = [
  "RU",
  "CN",
  "AL",
  "MD",
  "MM",
  "BA",
  "BS",
  "AM",
] as const;

export const DEFAULT_EXCLUDED_REGIONS = [
  "CN",
  "HK",
  "MO",
  "RU",
  "BY",
  "KP",
  "IR",
  "SY",
] as const;

export const DEFAULT_IMM_MAX_NODES_PER_RUN = 14;
export const IMM_MAX_CEILING = 20;
export const DEFAULT_FLOWER_PROBE_ENABLED = true;
export const DEFAULT_FLOWER_COOLDOWN_HOURS = 24;
export const DEFAULT_FLOWER_CACHE_TTL_HOURS = 2;
export const DEFAULT_FLOWER_PROBE_CONCURRENCY = 3;
export const DEFAULT_FLOWER_JITTER_MIN_MS = 1_500;
export const DEFAULT_FLOWER_JITTER_MAX_MS = 3_000;
export const DEFAULT_IMM_PROBE_ENABLED = true;
export const DEFAULT_IMM_COOLDOWN_HOURS = 24;
export const DEFAULT_IMM_CACHE_TTL_HOURS = 24;
export const DEFAULT_IMM_PROBE_CONCURRENCY = 2;
export const DEFAULT_IMM_JITTER_MIN_MS = 5_000;
export const DEFAULT_IMM_JITTER_MAX_MS = 8_000;

export interface ProviderProbeGuardPolicy {
  /** When false, this provider's probe stage is skipped (0 connections) and reuses verified/allowlist nodes. */
  enabled: boolean;
  /** Minimum cooldown hours between live probe runs for this provider (0 disables, max 168). */
  cooldownHours: number;
  /** Minimum cache TTL in hours for this provider's probe observations (1..168). */
  cacheTtlHours: number;
  /** Max concurrent probes for this provider. */
  concurrency: number;
  /** Minimum random delay in ms before each node probe. */
  jitterMinMs: number;
  /** Maximum random delay in ms before each node probe. */
  jitterMaxMs: number;
}

export interface IngressRule {
  /** Logical ingress label, never "unknown". */
  id: string;
  /** Exact `originalServer` values that belong to this ingress. */
  originalServers: string[];
}

export interface Policy {
  version: 1;
  /** Maximum unique IMM nodes probed in a single run (1..20, default 14). */
  immMaxNodesPerRun: number;
  providers: {
    flower: { name: string };
    imm: { name: string };
    /** Canonical provider order used for `use:` and for controlled reordering. */
    order: ProviderKey[];
  };
  managed: {
    /** Outer `Edge 01 / 02 / 03` groups managed by Edge Builder. */
    groups: Record<EdgeId, string>;
    /** Existing groups whose `use:` order is explicitly allowed to be corrected. */
    reorderUse: string[];
  };
  naming: {
    edge01: {
      auto: string;
      flowerLowMultiplier: string;
      /** Optional explicit hidden names for edge01.flowerLowMultiplierTiers (each starting with `E01 · `). */
      flowerLowMultiplierTierNames: string[];
      immFallback: string;
    };
    edge02: {
      auto: string;
      nodes: string;
      flowerPreferred: string;
      flowerBackup: string;
      immFallback: string;
    };
    edge03: {
      auto: string;
      /** Include `T1 / T2 / T3` prefix in E03 tier group names (default true). */
      includeTierNumber: boolean;
      /** Prefix dynamic E03 country/layer groups with the icon from `auto` (default false). */
      includeIcon: boolean;
      /** When true (and includeTierNumber is false), name countries `<auto> · <country>` (e.g. `🌐 E03 · 纯净 · 日本`). */
      includeAutoInCountryName: boolean;
      /** How to display dynamic ISO country codes in E03 tier names (`code` = JP, `zh` = 日本). */
      countryLabelStyle: "code" | "zh";
      /** E03 tier detail groups are named `E03 · T{n} · <suffix>` or `E03 · <country> · <suffix>`. */
      flowerLowMultiplierSuffix: string;
      flowerRegularSuffix: string;
      immFallbackSuffix: string;
    };
  };
  /** Exact originalServer -> logical ingress mapping, scoped per provider. */
  ingresses: Record<ProviderKey, IngressRule[]>;
  healthCheck: {
    url: string;
    intervalSeconds: number;
    timeoutMs: number;
    lazy: boolean;
  };
  circuitBreaker: {
    /** Strictly greater than this UNKNOWN ratio trips the affected edge. */
    maxUnknownRatio: number;
  };
  probes: {
    chatgpt: { enabled: boolean };
    /** Reserved, deliberately not implemented; validation requires false. */
    claude: { enabled: false };
    /** Lightweight STUN UDP forwarding probe for IMM UDP candidates (default true when udp.enabled). */
    udp: { enabled: boolean };
    /** Anti-risk-control guardrails for Flower probing. */
    flower: ProviderProbeGuardPolicy;
    /** Anti-risk-control guardrails for ImmTelecom probing. */
    imm: ProviderProbeGuardPolicy;
  };
  /** Explicit allowlists. Empty flower lists mean "all observed nodes". */
  candidates: {
    flowerLowMultiplier: string[];
    edge01: { imm: string[] };
    edge02: {
      flower: string[];
      /** Display-name regex prefilters; excluded before probing/planning. */
      flowerExcludePatterns: string[];
      imm: string[];
    };
    edge03: {
      flower: string[];
      /** Display-name regex prefilters; excluded before probing/planning. */
      flowerExcludePatterns: string[];
      immByCountry: Record<string, string[]>;
    };
  };
  edge01: {
    immFallbackCount: number;
    immMaxLatencyMs: number | null;
    /** Optional ordered tiers of low-multiplier Flower displayNames (default [] keeps single group). */
    flowerLowMultiplierTiers: string[][];
    /** When true, flatten Flower low-multiplier + IMM into one ordered auto group while keeping immFallback leaf. */
    flattenAuto: boolean;
  };
  edge02: {
    adFreeRegions: string[];
    preferredTtfbMs: number;
    maxTtfbMs: number;
    preferredType: "url-test" | "fallback";
    toleranceMs: number;
    /** Optional, default-empty temp preference; matched eligible nodes are promoted. */
    preferredPatterns: string[];
    /** Append Edge 01 auto/outer group as final fallback (and allow non-frozen zero-node degradation). */
    fallbackToEdge01: boolean;
    /** When true (and preferredType is fallback), merge Flower preferred/backup + IMM into one ordered leaf group. */
    flattenNodes: boolean;
  };
  edge03: {
    excludedRegions: string[];
    minHealthyDepth: number;
    leadNodes: number;
    leadEgressDomains: number;
    maxTiers: number;
    maxRegularPerCountry: number | null;
    maxImmPerCountry: number | null;
    rejectHosting: boolean;
    maxAbuserScore: number | null;
    /** When true, collapse each country's low/regular/IMM children into a single ordered fallback group. */
    flattenCountryTiers: boolean;
    /** Append Edge 01 auto/outer group as final fallback (and allow non-frozen zero-node degradation). */
    fallbackToEdge01: boolean;
  };
  udp: {
    /** When true, manage an outer UDP select group with IMM-only country groups aligned to Edge 03 ranking. */
    enabled: boolean;
    outerGroup: string;
    auto: string;
    includeIcon: boolean;
    countryLabelStyle: "code" | "zh";
    /** Optional direct group name appended to outer UDP select (e.g. "直连" or "DIRECT"); null omits. */
    directGroup: string | null;
    /** Keep ImmTelecom provider attached to outer UDP select for manual single-node selection. */
    includeImmProvider: boolean;
    /** Append Edge 01 IMM fallback group at the end of UDP auto/outer groups. */
    fallbackToEdge01Imm: boolean;
  };
}

export class PolicyError extends Error {
  constructor(
    public readonly path: string,
    message: string,
  ) {
    super(`${path}: ${message}`);
    this.name = "PolicyError";
  }
}

/** Creates a fresh policy containing only documented defaults (no private data). */
export function createDefaultPolicy(): Policy {
  return {
    version: 1,
    immMaxNodesPerRun: DEFAULT_IMM_MAX_NODES_PER_RUN,
    providers: {
      flower: { name: "Flower" },
      imm: { name: "ImmTelecom" },
      order: ["flower", "imm"],
    },
    managed: {
      groups: { edge01: "Edge 01", edge02: "Edge 02", edge03: "Edge 03" },
      reorderUse: [],
    },
    naming: {
      edge01: {
        auto: "⚡ E01 · 自动主力",
        flowerLowMultiplier: "E01 · Flower 0.2x",
        flowerLowMultiplierTierNames: [],
        immFallback: "E01 · IMM 精选兜底",
      },
      edge02: {
        auto: "⚡ E02 · 自动去广告",
        nodes: "E02 · 去广节点",
        flowerPreferred: "E02 · Flower 去广告优选",
        flowerBackup: "E02 · Flower 去广告备选",
        immFallback: "E02 · IMM 去广告兜底",
      },
      edge03: {
        auto: "⚡ E03 · 自动AI",
        includeTierNumber: true,
        includeIcon: false,
        includeAutoInCountryName: false,
        countryLabelStyle: "code",
        flowerLowMultiplierSuffix: "Flower 低倍率",
        flowerRegularSuffix: "Flower 常规",
        immFallbackSuffix: "IMM 兜底",
      },
    },
    ingresses: { flower: [], imm: [] },
    healthCheck: {
      url: "https://cp.cloudflare.com/generate_204",
      intervalSeconds: 300,
      timeoutMs: 5000,
      lazy: true,
    },
    circuitBreaker: { maxUnknownRatio: 0.5 },
    probes: {
      chatgpt: { enabled: true },
      claude: { enabled: false },
      udp: { enabled: true },
      flower: {
        enabled: DEFAULT_FLOWER_PROBE_ENABLED,
        cooldownHours: DEFAULT_FLOWER_COOLDOWN_HOURS,
        cacheTtlHours: DEFAULT_FLOWER_CACHE_TTL_HOURS,
        concurrency: DEFAULT_FLOWER_PROBE_CONCURRENCY,
        jitterMinMs: DEFAULT_FLOWER_JITTER_MIN_MS,
        jitterMaxMs: DEFAULT_FLOWER_JITTER_MAX_MS,
      },
      imm: {
        enabled: DEFAULT_IMM_PROBE_ENABLED,
        cooldownHours: DEFAULT_IMM_COOLDOWN_HOURS,
        cacheTtlHours: DEFAULT_IMM_CACHE_TTL_HOURS,
        concurrency: DEFAULT_IMM_PROBE_CONCURRENCY,
        jitterMinMs: DEFAULT_IMM_JITTER_MIN_MS,
        jitterMaxMs: DEFAULT_IMM_JITTER_MAX_MS,
      },
    },
    candidates: {
      flowerLowMultiplier: [],
      edge01: { imm: [] },
      edge02: { flower: [], flowerExcludePatterns: [], imm: [] },
      edge03: { flower: [], flowerExcludePatterns: [], immByCountry: {} },
    },
    edge01: {
      immFallbackCount: 4,
      immMaxLatencyMs: null,
      flowerLowMultiplierTiers: [],
      flattenAuto: false,
    },
    edge02: {
      adFreeRegions: [...DEFAULT_AD_FREE_REGIONS],
      preferredTtfbMs: 400,
      maxTtfbMs: 1200,
      preferredType: "url-test",
      toleranceMs: 80,
      preferredPatterns: [],
      fallbackToEdge01: false,
      flattenNodes: false,
    },
    edge03: {
      excludedRegions: [...DEFAULT_EXCLUDED_REGIONS],
      minHealthyDepth: 3,
      leadNodes: 2,
      leadEgressDomains: 2,
      maxTiers: 2,
      maxRegularPerCountry: null,
      maxImmPerCountry: null,
      rejectHosting: false,
      maxAbuserScore: null,
      flattenCountryTiers: false,
      fallbackToEdge01: false,
    },
    udp: {
      enabled: false,
      outerGroup: "UDP 代理",
      auto: "📡 UDP · 自动",
      includeIcon: true,
      countryLabelStyle: "zh",
      directGroup: null,
      includeImmProvider: true,
      fallbackToEdge01Imm: true,
    },
  };
}

export function normalizeCountryCode(value: string): string | null {
  const normalized = value.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(normalized) ? normalized : null;
}

type Obj = Record<string, unknown>;

function isRecord(value: unknown): value is Obj {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asObject(value: unknown, path: string): Obj {
  if (!isRecord(value)) throw new PolicyError(path, "必须是映射");
  return value;
}

function section(value: Obj, key: string, path: string): Obj | undefined {
  const raw = value[key];
  if (raw === undefined) return undefined;
  return asObject(raw, joinPath(path, key));
}

function joinPath(path: string, key: string): string {
  return path ? `${path}.${key}` : key;
}

function checkKeys(value: Obj, allowed: readonly string[], path: string): void {
  const set = new Set(allowed);
  for (const key of Object.keys(value)) {
    if (!set.has(key)) throw new PolicyError(joinPath(path, key), "未知字段");
  }
}

function nonEmptyString(value: unknown, path: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new PolicyError(path, "必须是非空字符串");
  }
  if (/[\r\n]/.test(value)) throw new PolicyError(path, "不能包含换行");
  return value;
}

function booleanValue(value: unknown, path: string): boolean {
  if (typeof value !== "boolean") throw new PolicyError(path, "必须是布尔值");
  return value;
}

function numberValue(
  value: unknown,
  path: string,
  options: { integer?: boolean; min?: number; max?: number } = {},
): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new PolicyError(path, "必须是有限数字");
  }
  if (options.integer && !Number.isInteger(value)) {
    throw new PolicyError(path, "必须是整数");
  }
  if (options.min !== undefined && value < options.min) {
    throw new PolicyError(path, `不能小于 ${options.min}`);
  }
  if (options.max !== undefined && value > options.max) {
    throw new PolicyError(path, `不能大于 ${options.max}`);
  }
  return value;
}

function stringArray(
  value: unknown,
  path: string,
  options: {
    nonEmptyItems?: boolean;
    unique?: boolean;
    emptyOk?: boolean;
  } = {},
): string[] {
  if (!Array.isArray(value)) throw new PolicyError(path, "必须是字符串数组");
  const { nonEmptyItems = true, unique = true, emptyOk = true } = options;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const [index, item] of value.entries()) {
    if (typeof item !== "string") {
      throw new PolicyError(`${path}[${index}]`, "必须是字符串");
    }
    if (nonEmptyItems && item.length === 0) {
      throw new PolicyError(`${path}[${index}]`, "必须是非空字符串");
    }
    if (/[\r\n]/.test(item)) {
      throw new PolicyError(`${path}[${index}]`, "不能包含换行");
    }
    if (unique && seen.has(item)) {
      throw new PolicyError(`${path}[${index}]`, "不能重复");
    }
    seen.add(item);
    out.push(item);
  }
  if (!emptyOk && out.length === 0) {
    throw new PolicyError(path, "至少需要一项");
  }
  return out;
}

function regexPatternArray(value: unknown, path: string): string[] {
  const patterns = stringArray(value, path);
  for (const [index, pattern] of patterns.entries()) {
    try {
      compileRe2Pattern(pattern);
    } catch {
      throw new PolicyError(`${path}[${index}]`, "不是合法正则表达式");
    }
  }
  return patterns;
}

function countryList(value: unknown, path: string): string[] {
  const raw = stringArray(value, path, { unique: false });
  const out: string[] = [];
  const seen = new Set<string>();
  for (const [index, item] of raw.entries()) {
    const code = normalizeCountryCode(item);
    if (!code) {
      throw new PolicyError(
        `${path}[${index}]`,
        "必须是两位 ISO 国家/地区代码",
      );
    }
    if (seen.has(code)) {
      throw new PolicyError(`${path}[${index}]`, "国家/地区代码重复");
    }
    seen.add(code);
    out.push(code);
  }
  return out;
}

function objectKeysOnly(
  value: Obj,
  allowed: readonly string[],
  path: string,
): void {
  checkKeys(value, allowed, path);
}

export function parsePolicy(input: unknown): Policy {
  const root = asObject(input, "policy");
  objectKeysOnly(
    root,
    [
      "version",
      "immMaxNodesPerRun",
      "providers",
      "managed",
      "naming",
      "ingresses",
      "healthCheck",
      "circuitBreaker",
      "probes",
      "candidates",
      "edge01",
      "edge02",
      "edge03",
      "udp",
    ],
    "policy",
  );

  const defaults = createDefaultPolicy();
  const version =
    root.version === undefined
      ? 1
      : numberValue(root.version, "policy.version", { integer: true });
  if (version !== 1)
    throw new PolicyError("policy.version", "仅支持 version: 1");

  const immMaxNodesPerRun =
    root.immMaxNodesPerRun === undefined
      ? defaults.immMaxNodesPerRun
      : numberValue(root.immMaxNodesPerRun, "policy.immMaxNodesPerRun", {
          integer: true,
          min: 1,
          max: IMM_MAX_CEILING,
        });

  // -------------------------------------------------------------------------
  // providers
  // -------------------------------------------------------------------------
  const providersRaw = section(root, "providers", "policy");
  let providers = defaults.providers;
  if (providersRaw) {
    checkKeys(providersRaw, ["flower", "imm", "order"], "policy.providers");
    const readProvider = (key: ProviderKey): { name: string } => {
      const raw = providersRaw[key];
      if (raw === undefined) return { ...defaults.providers[key] };
      const obj = asObject(raw, `policy.providers.${key}`);
      checkKeys(obj, ["name"], `policy.providers.${key}`);
      return {
        name:
          obj.name === undefined
            ? defaults.providers[key].name
            : nonEmptyString(obj.name, `policy.providers.${key}.name`),
      };
    };
    const flower = readProvider("flower");
    const imm = readProvider("imm");
    if (flower.name === imm.name) {
      throw new PolicyError(
        "policy.providers",
        "Flower 与 IMM 的 Provider name 不能相同",
      );
    }
    let order = providers.order;
    if (providersRaw.order !== undefined) {
      const rawOrder = stringArray(
        providersRaw.order,
        "policy.providers.order",
      );
      if (
        rawOrder.length !== PROVIDER_KEYS.length ||
        !PROVIDER_KEYS.every((key) => rawOrder.includes(key))
      ) {
        throw new PolicyError(
          "policy.providers.order",
          "必须是 flower 与 imm 的完整排列",
        );
      }
      order = rawOrder as ProviderKey[];
    }
    providers = { flower, imm, order };
  }

  // -------------------------------------------------------------------------
  // managed
  // -------------------------------------------------------------------------
  const managedRaw = section(root, "managed", "policy");
  let managed = defaults.managed;
  if (managedRaw) {
    checkKeys(managedRaw, ["groups", "reorderUse"], "policy.managed");
    const groupsRaw = managedRaw.groups;
    let groups = defaults.managed.groups;
    if (groupsRaw !== undefined) {
      const g = asObject(groupsRaw, "policy.managed.groups");
      checkKeys(g, EDGE_IDS, "policy.managed.groups");
      const read = (id: EdgeId): string =>
        g[id] === undefined
          ? defaults.managed.groups[id]
          : nonEmptyString(g[id], `policy.managed.groups.${id}`);
      groups = {
        edge01: read("edge01"),
        edge02: read("edge02"),
        edge03: read("edge03"),
      };
      if (new Set(Object.values(groups)).size !== EDGE_IDS.length) {
        throw new PolicyError(
          "policy.managed.groups",
          "三个外层组名必须互不相同",
        );
      }
    }
    const reorderUse =
      managedRaw.reorderUse === undefined
        ? defaults.managed.reorderUse
        : stringArray(managedRaw.reorderUse, "policy.managed.reorderUse");
    managed = { groups, reorderUse };
  }

  // -------------------------------------------------------------------------
  // naming
  // -------------------------------------------------------------------------
  const namingRaw = section(root, "naming", "policy");
  let naming = defaults.naming;
  if (namingRaw) {
    checkKeys(namingRaw, ["edge01", "edge02", "edge03"], "policy.naming");

    const readGroup = (
      edge: "edge01" | "edge02",
      key: string,
      fallback: string,
    ): string => {
      const raw = section(namingRaw, edge, "policy.naming");
      if (!raw || raw[key] === undefined) return fallback;
      return nonEmptyString(raw[key], `policy.naming.${edge}.${key}`);
    };

    const edge01Raw = namingRaw.edge01;
    const edge01 = defaults.naming.edge01;
    let edge01Obj: Obj | undefined;
    if (edge01Raw !== undefined) {
      edge01Obj = asObject(edge01Raw, "policy.naming.edge01");
      checkKeys(
        edge01Obj,
        [
          "auto",
          "flowerLowMultiplier",
          "flowerLowMultiplierTierNames",
          "immFallback",
        ],
        "policy.naming.edge01",
      );
    }
    const e1 = {
      auto: readGroup("edge01", "auto", edge01.auto),
      flowerLowMultiplier: readGroup(
        "edge01",
        "flowerLowMultiplier",
        edge01.flowerLowMultiplier,
      ),
      flowerLowMultiplierTierNames:
        edge01Obj?.flowerLowMultiplierTierNames === undefined
          ? [...edge01.flowerLowMultiplierTierNames]
          : stringArray(
              edge01Obj.flowerLowMultiplierTierNames,
              "policy.naming.edge01.flowerLowMultiplierTierNames",
            ),
      immFallback: readGroup("edge01", "immFallback", edge01.immFallback),
    };

    const edge02Raw = namingRaw.edge02;
    const edge02 = defaults.naming.edge02;
    if (edge02Raw !== undefined)
      checkKeys(
        asObject(edge02Raw, "policy.naming.edge02"),
        ["auto", "nodes", "flowerPreferred", "flowerBackup", "immFallback"],
        "policy.naming.edge02",
      );
    const e2 = {
      auto: readGroup("edge02", "auto", edge02.auto),
      nodes: readGroup("edge02", "nodes", edge02.nodes),
      flowerPreferred: readGroup(
        "edge02",
        "flowerPreferred",
        edge02.flowerPreferred,
      ),
      flowerBackup: readGroup("edge02", "flowerBackup", edge02.flowerBackup),
      immFallback: readGroup("edge02", "immFallback", edge02.immFallback),
    };

    const e3 = { ...defaults.naming.edge03 };
    const edge03Raw = namingRaw.edge03;
    if (edge03Raw !== undefined) {
      const obj = asObject(edge03Raw, "policy.naming.edge03");
      checkKeys(
        obj,
        [
          "auto",
          "includeTierNumber",
          "includeIcon",
          "includeAutoInCountryName",
          "countryLabelStyle",
          "flowerLowMultiplierSuffix",
          "flowerRegularSuffix",
          "immFallbackSuffix",
        ],
        "policy.naming.edge03",
      );
      if (obj.auto !== undefined) {
        e3.auto = nonEmptyString(obj.auto, "policy.naming.edge03.auto");
      }
      if (obj.includeTierNumber !== undefined) {
        e3.includeTierNumber = booleanValue(
          obj.includeTierNumber,
          "policy.naming.edge03.includeTierNumber",
        );
      }
      if (obj.includeIcon !== undefined) {
        e3.includeIcon = booleanValue(
          obj.includeIcon,
          "policy.naming.edge03.includeIcon",
        );
      }
      if (obj.includeAutoInCountryName !== undefined) {
        e3.includeAutoInCountryName = booleanValue(
          obj.includeAutoInCountryName,
          "policy.naming.edge03.includeAutoInCountryName",
        );
      }
      if (obj.countryLabelStyle !== undefined) {
        if (
          obj.countryLabelStyle !== "code" &&
          obj.countryLabelStyle !== "zh"
        ) {
          throw new PolicyError(
            "policy.naming.edge03.countryLabelStyle",
            '必须是 "code" 或 "zh"',
          );
        }
        e3.countryLabelStyle = obj.countryLabelStyle;
      }
      for (const key of [
        "flowerLowMultiplierSuffix",
        "flowerRegularSuffix",
        "immFallbackSuffix",
      ] as const) {
        const raw = obj[key];
        if (raw !== undefined) {
          e3[key] = nonEmptyString(raw, `policy.naming.edge03.${key}`);
        }
      }
    }
    naming = { edge01: e1, edge02: e2, edge03: e3 };
  }

  // -------------------------------------------------------------------------
  // ingresses
  // -------------------------------------------------------------------------
  const ingressesRaw = section(root, "ingresses", "policy");
  const ingresses: Record<ProviderKey, IngressRule[]> = {
    flower: [],
    imm: [],
  };
  if (ingressesRaw) {
    checkKeys(ingressesRaw, PROVIDER_KEYS, "policy.ingresses");
    for (const provider of PROVIDER_KEYS) {
      const list = ingressesRaw[provider];
      if (list === undefined) continue;
      if (!Array.isArray(list)) {
        throw new PolicyError(`policy.ingresses.${provider}`, "必须是数组");
      }
      const ids = new Set<string>();
      const servers = new Set<string>();
      const rules: IngressRule[] = [];
      for (const [index, rawRule] of list.entries()) {
        const path = `policy.ingresses.${provider}[${index}]`;
        const rule = asObject(rawRule, path);
        checkKeys(rule, ["id", "originalServers"], path);
        if (rule.id === undefined)
          throw new PolicyError(`${path}.id`, "缺少必填字段");
        const id = nonEmptyString(rule.id, `${path}.id`);
        if (id === "unknown")
          throw new PolicyError(`${path}.id`, "不能使用保留值 unknown");
        if (ids.has(id)) throw new PolicyError(`${path}.id`, "入口 id 重复");
        ids.add(id);
        if (rule.originalServers === undefined) {
          throw new PolicyError(`${path}.originalServers`, "缺少必填字段");
        }
        const originalServers = stringArray(
          rule.originalServers,
          `${path}.originalServers`,
          {
            emptyOk: false,
          },
        );
        for (const server of originalServers) {
          if (servers.has(server)) {
            throw new PolicyError(
              `${path}.originalServers`,
              "同一 provider 的 originalServer 映射重复",
            );
          }
          servers.add(server);
        }
        rules.push({ id, originalServers });
      }
      ingresses[provider] = rules;
    }
  }

  // -------------------------------------------------------------------------
  // healthCheck / circuitBreaker / probes
  // -------------------------------------------------------------------------
  const healthRaw = section(root, "healthCheck", "policy");
  let healthCheck = defaults.healthCheck;
  if (healthRaw) {
    checkKeys(
      healthRaw,
      ["url", "intervalSeconds", "timeoutMs", "lazy"],
      "policy.healthCheck",
    );
    const urlValue =
      healthRaw.url === undefined
        ? defaults.healthCheck.url
        : nonEmptyString(healthRaw.url, "policy.healthCheck.url");
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(urlValue);
    } catch {
      throw new PolicyError("policy.healthCheck.url", "必须是合法 URL");
    }
    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      throw new PolicyError("policy.healthCheck.url", "仅支持 http/https");
    }
    if (parsedUrl.username || parsedUrl.password) {
      throw new PolicyError("policy.healthCheck.url", "不得包含凭据");
    }
    healthCheck = {
      url: urlValue,
      intervalSeconds:
        healthRaw.intervalSeconds === undefined
          ? defaults.healthCheck.intervalSeconds
          : numberValue(
              healthRaw.intervalSeconds,
              "policy.healthCheck.intervalSeconds",
              {
                integer: true,
                min: 10,
                max: 86400,
              },
            ),
      timeoutMs:
        healthRaw.timeoutMs === undefined
          ? defaults.healthCheck.timeoutMs
          : numberValue(healthRaw.timeoutMs, "policy.healthCheck.timeoutMs", {
              integer: true,
              min: 100,
              max: 60000,
            }),
      lazy:
        healthRaw.lazy === undefined
          ? defaults.healthCheck.lazy
          : booleanValue(healthRaw.lazy, "policy.healthCheck.lazy"),
    };
  }

  const circuitRaw = section(root, "circuitBreaker", "policy");
  let circuitBreaker = defaults.circuitBreaker;
  if (circuitRaw) {
    checkKeys(circuitRaw, ["maxUnknownRatio"], "policy.circuitBreaker");
    circuitBreaker = {
      maxUnknownRatio:
        circuitRaw.maxUnknownRatio === undefined
          ? defaults.circuitBreaker.maxUnknownRatio
          : numberValue(
              circuitRaw.maxUnknownRatio,
              "policy.circuitBreaker.maxUnknownRatio",
              {
                min: 0,
                max: 1,
              },
            ),
    };
  }

  const probesRaw = section(root, "probes", "policy");
  let probes = defaults.probes;
  if (probesRaw) {
    checkKeys(
      probesRaw,
      ["chatgpt", "claude", "udp", "flower", "imm"],
      "policy.probes",
    );
    const chatRaw = section(probesRaw, "chatgpt", "policy.probes");
    const claudeRaw = section(probesRaw, "claude", "policy.probes");
    const udpProbeRaw = section(probesRaw, "udp", "policy.probes");
    const flowerRaw = section(probesRaw, "flower", "policy.probes");
    const immRaw = section(probesRaw, "imm", "policy.probes");
    const chatgpt = { ...defaults.probes.chatgpt };
    if (chatRaw) {
      checkKeys(chatRaw, ["enabled"], "policy.probes.chatgpt");
      chatgpt.enabled =
        chatRaw.enabled === undefined
          ? defaults.probes.chatgpt.enabled
          : booleanValue(chatRaw.enabled, "policy.probes.chatgpt.enabled");
    }
    const udpProbe = { ...defaults.probes.udp };
    if (udpProbeRaw) {
      checkKeys(udpProbeRaw, ["enabled"], "policy.probes.udp");
      udpProbe.enabled =
        udpProbeRaw.enabled === undefined
          ? defaults.probes.udp.enabled
          : booleanValue(udpProbeRaw.enabled, "policy.probes.udp.enabled");
    }
    let claudeEnabled: boolean = defaults.probes.claude.enabled;
    if (claudeRaw) {
      checkKeys(claudeRaw, ["enabled"], "policy.probes.claude");
      if (claudeRaw.enabled !== undefined) {
        claudeEnabled = booleanValue(
          claudeRaw.enabled,
          "policy.probes.claude.enabled",
        );
      }
    }
    if (claudeEnabled) {
      throw new PolicyError(
        "policy.probes.claude.enabled",
        "Claude 探针暂未启用，必须保持 false（0 请求）",
      );
    }
    const parseProviderGuard = (
      raw: Obj | undefined,
      base: ProviderProbeGuardPolicy,
      path: string,
      maxConcurrency: number,
    ): ProviderProbeGuardPolicy => {
      const out = { ...base };
      if (!raw) return out;
      checkKeys(
        raw,
        [
          "enabled",
          "cooldownHours",
          "cacheTtlHours",
          "concurrency",
          "jitterMinMs",
          "jitterMaxMs",
        ],
        path,
      );
      if (raw.enabled !== undefined) {
        out.enabled = booleanValue(raw.enabled, `${path}.enabled`);
      }
      if (raw.cooldownHours !== undefined) {
        out.cooldownHours = numberValue(
          raw.cooldownHours,
          `${path}.cooldownHours`,
          { min: 0, max: 168 },
        );
      }
      if (raw.cacheTtlHours !== undefined) {
        out.cacheTtlHours = numberValue(
          raw.cacheTtlHours,
          `${path}.cacheTtlHours`,
          { min: 1, max: 168 },
        );
      }
      if (raw.concurrency !== undefined) {
        out.concurrency = numberValue(raw.concurrency, `${path}.concurrency`, {
          integer: true,
          min: 1,
          max: maxConcurrency,
        });
      }
      if (raw.jitterMinMs !== undefined) {
        out.jitterMinMs = numberValue(raw.jitterMinMs, `${path}.jitterMinMs`, {
          integer: true,
          min: 0,
          max: 60_000,
        });
      }
      if (raw.jitterMaxMs !== undefined) {
        out.jitterMaxMs = numberValue(raw.jitterMaxMs, `${path}.jitterMaxMs`, {
          integer: true,
          min: 0,
          max: 60_000,
        });
      }
      if (out.jitterMaxMs < out.jitterMinMs) {
        throw new PolicyError(
          `${path}.jitterMaxMs`,
          "jitterMaxMs 不能小于 jitterMinMs",
        );
      }
      return out;
    };
    const flower = parseProviderGuard(
      flowerRaw,
      defaults.probes.flower,
      "policy.probes.flower",
      5,
    );
    const imm = parseProviderGuard(
      immRaw,
      defaults.probes.imm,
      "policy.probes.imm",
      4,
    );
    probes = { chatgpt, claude: { enabled: false }, udp: udpProbe, flower, imm };
  }

  // -------------------------------------------------------------------------
  // candidates
  // -------------------------------------------------------------------------
  const candidatesRaw = section(root, "candidates", "policy");
  const candidates: Policy["candidates"] = {
    flowerLowMultiplier: [],
    edge01: { imm: [] },
    edge02: { flower: [], flowerExcludePatterns: [], imm: [] },
    edge03: { flower: [], flowerExcludePatterns: [], immByCountry: {} },
  };
  if (candidatesRaw) {
    checkKeys(
      candidatesRaw,
      ["flowerLowMultiplier", "edge01", "edge02", "edge03"],
      "policy.candidates",
    );
    if (candidatesRaw.flowerLowMultiplier !== undefined) {
      candidates.flowerLowMultiplier = stringArray(
        candidatesRaw.flowerLowMultiplier,
        "policy.candidates.flowerLowMultiplier",
      );
    }
    const e1 = section(candidatesRaw, "edge01", "policy.candidates");
    if (e1) {
      checkKeys(e1, ["imm"], "policy.candidates.edge01");
      if (e1.imm !== undefined) {
        candidates.edge01.imm = stringArray(
          e1.imm,
          "policy.candidates.edge01.imm",
        );
      }
    }
    const e2 = section(candidatesRaw, "edge02", "policy.candidates");
    if (e2) {
      checkKeys(
        e2,
        ["flower", "flowerExcludePatterns", "imm"],
        "policy.candidates.edge02",
      );
      if (e2.flower !== undefined) {
        candidates.edge02.flower = stringArray(
          e2.flower,
          "policy.candidates.edge02.flower",
        );
      }
      if (e2.imm !== undefined) {
        candidates.edge02.imm = stringArray(
          e2.imm,
          "policy.candidates.edge02.imm",
        );
      }
      if (e2.flowerExcludePatterns !== undefined) {
        candidates.edge02.flowerExcludePatterns = regexPatternArray(
          e2.flowerExcludePatterns,
          "policy.candidates.edge02.flowerExcludePatterns",
        );
      }
    }
    const e3 = section(candidatesRaw, "edge03", "policy.candidates");
    if (e3) {
      checkKeys(
        e3,
        ["flower", "flowerExcludePatterns", "immByCountry"],
        "policy.candidates.edge03",
      );
      if (e3.flower !== undefined) {
        candidates.edge03.flower = stringArray(
          e3.flower,
          "policy.candidates.edge03.flower",
        );
      }
      if (e3.flowerExcludePatterns !== undefined) {
        candidates.edge03.flowerExcludePatterns = regexPatternArray(
          e3.flowerExcludePatterns,
          "policy.candidates.edge03.flowerExcludePatterns",
        );
      }
      if (e3.immByCountry !== undefined) {
        const map = asObject(
          e3.immByCountry,
          "policy.candidates.edge03.immByCountry",
        );
        const seen = new Set<string>();
        const immByCountry: Record<string, string[]> = {};
        for (const [rawCountry, rawNames] of Object.entries(map)) {
          const country = normalizeCountryCode(rawCountry);
          if (!country) {
            throw new PolicyError(
              `policy.candidates.edge03.immByCountry.${rawCountry}`,
              "必须是两位 ISO 国家/地区代码",
            );
          }
          if (Object.prototype.hasOwnProperty.call(immByCountry, country)) {
            throw new PolicyError(
              `policy.candidates.edge03.immByCountry.${rawCountry}`,
              "国家/地区代码重复",
            );
          }
          const names = stringArray(
            rawNames,
            `policy.candidates.edge03.immByCountry.${rawCountry}`,
          );
          for (const name of names) {
            if (seen.has(name)) {
              throw new PolicyError(
                `policy.candidates.edge03.immByCountry.${rawCountry}`,
                `候选节点在多个国家白名单中重复：${name}`,
              );
            }
            seen.add(name);
          }
          immByCountry[country] = names;
        }
        candidates.edge03.immByCountry = immByCountry;
      }
    }
  }

  // -------------------------------------------------------------------------
  // edge01 / edge02 / edge03
  // -------------------------------------------------------------------------
  const edge01Raw = section(root, "edge01", "policy");
  let edge01 = defaults.edge01;
  if (edge01Raw) {
    checkKeys(
      edge01Raw,
      [
        "immFallbackCount",
        "immMaxLatencyMs",
        "flowerLowMultiplierTiers",
        "flattenAuto",
      ],
      "policy.edge01",
    );
    let flowerLowMultiplierTiers = defaults.edge01.flowerLowMultiplierTiers;
    if (edge01Raw.flowerLowMultiplierTiers !== undefined) {
      if (!Array.isArray(edge01Raw.flowerLowMultiplierTiers)) {
        throw new PolicyError(
          "policy.edge01.flowerLowMultiplierTiers",
          "必须是二维字符串数组",
        );
      }
      const allowedLowSet = new Set(candidates.flowerLowMultiplier);
      const seenAcrossTiers = new Set<string>();
      const parsedTiers: string[][] = [];
      for (const [tierIndex, rawTier] of edge01Raw.flowerLowMultiplierTiers.entries()) {
        const tierPath = `policy.edge01.flowerLowMultiplierTiers[${tierIndex}]`;
        const names = stringArray(rawTier, tierPath, {
          nonEmptyItems: true,
          unique: true,
          emptyOk: false,
        });
        for (const [itemIndex, name] of names.entries()) {
          if (seenAcrossTiers.has(name)) {
            throw new PolicyError(
              `${tierPath}[${itemIndex}]`,
              `低倍率节点在多个分层中重复：${name}`,
            );
          }
          if (!allowedLowSet.has(name)) {
            throw new PolicyError(
              `${tierPath}[${itemIndex}]`,
              `节点不在 candidates.flowerLowMultiplier 白名单中（严禁混入普通 Flower 节点）：${name}`,
            );
          }
          seenAcrossTiers.add(name);
        }
        parsedTiers.push(names);
      }
      flowerLowMultiplierTiers = parsedTiers;
    }
    edge01 = {
      immFallbackCount:
        edge01Raw.immFallbackCount === undefined
          ? defaults.edge01.immFallbackCount
          : numberValue(
              edge01Raw.immFallbackCount,
              "policy.edge01.immFallbackCount",
              {
                integer: true,
                min: 1,
                max: 8,
              },
            ),
      immMaxLatencyMs:
        edge01Raw.immMaxLatencyMs === undefined
          ? defaults.edge01.immMaxLatencyMs
          : edge01Raw.immMaxLatencyMs === null
            ? null
            : numberValue(
                edge01Raw.immMaxLatencyMs,
                "policy.edge01.immMaxLatencyMs",
                {
                  min: 0,
                },
              ),
      flowerLowMultiplierTiers,
      flattenAuto:
        edge01Raw.flattenAuto === undefined
          ? defaults.edge01.flattenAuto
          : booleanValue(edge01Raw.flattenAuto, "policy.edge01.flattenAuto"),
    };
  }

  const edge02Raw = section(root, "edge02", "policy");
  let edge02 = defaults.edge02;
  if (edge02Raw) {
    checkKeys(
      edge02Raw,
      [
        "adFreeRegions",
        "preferredTtfbMs",
        "maxTtfbMs",
        "preferredType",
        "toleranceMs",
        "preferredPatterns",
        "fallbackToEdge01",
        "flattenNodes",
      ],
      "policy.edge02",
    );
    const preferredTtfbMs =
      edge02Raw.preferredTtfbMs === undefined
        ? defaults.edge02.preferredTtfbMs
        : numberValue(
            edge02Raw.preferredTtfbMs,
            "policy.edge02.preferredTtfbMs",
            { min: 0 },
          );
    const maxTtfbMs =
      edge02Raw.maxTtfbMs === undefined
        ? defaults.edge02.maxTtfbMs
        : numberValue(edge02Raw.maxTtfbMs, "policy.edge02.maxTtfbMs", {
            min: 1,
          });
    if (preferredTtfbMs > maxTtfbMs) {
      throw new PolicyError(
        "policy.edge02.preferredTtfbMs",
        "不能大于 policy.edge02.maxTtfbMs",
      );
    }
    let preferredType: "url-test" | "fallback" = defaults.edge02.preferredType;
    if (edge02Raw.preferredType !== undefined) {
      if (
        edge02Raw.preferredType !== "url-test" &&
        edge02Raw.preferredType !== "fallback"
      ) {
        throw new PolicyError(
          "policy.edge02.preferredType",
          "必须是 url-test 或 fallback",
        );
      }
      preferredType = edge02Raw.preferredType;
    }
    let preferredPatterns = defaults.edge02.preferredPatterns;
    if (edge02Raw.preferredPatterns !== undefined) {
      preferredPatterns = regexPatternArray(
        edge02Raw.preferredPatterns,
        "policy.edge02.preferredPatterns",
      );
    }
    edge02 = {
      adFreeRegions:
        edge02Raw.adFreeRegions === undefined
          ? defaults.edge02.adFreeRegions
          : countryList(edge02Raw.adFreeRegions, "policy.edge02.adFreeRegions"),
      preferredTtfbMs,
      maxTtfbMs,
      preferredType,
      toleranceMs:
        edge02Raw.toleranceMs === undefined
          ? defaults.edge02.toleranceMs
          : numberValue(edge02Raw.toleranceMs, "policy.edge02.toleranceMs", {
              min: 0,
              max: 60000,
            }),
      preferredPatterns,
      fallbackToEdge01:
        edge02Raw.fallbackToEdge01 === undefined
          ? defaults.edge02.fallbackToEdge01
          : booleanValue(
              edge02Raw.fallbackToEdge01,
              "policy.edge02.fallbackToEdge01",
            ),
      flattenNodes:
        edge02Raw.flattenNodes === undefined
          ? defaults.edge02.flattenNodes
          : booleanValue(edge02Raw.flattenNodes, "policy.edge02.flattenNodes"),
    };
  }

  const edge03Raw = section(root, "edge03", "policy");
  let edge03 = defaults.edge03;
  if (edge03Raw) {
    checkKeys(
      edge03Raw,
      [
        "excludedRegions",
        "minHealthyDepth",
        "leadNodes",
        "leadEgressDomains",
        "maxTiers",
        "maxRegularPerCountry",
        "maxImmPerCountry",
        "rejectHosting",
        "maxAbuserScore",
        "flattenCountryTiers",
        "fallbackToEdge01",
      ],
      "policy.edge03",
    );
    let maxAbuserScore = defaults.edge03.maxAbuserScore;
    if (
      edge03Raw.maxAbuserScore !== undefined &&
      edge03Raw.maxAbuserScore !== null
    ) {
      maxAbuserScore = numberValue(
        edge03Raw.maxAbuserScore,
        "policy.edge03.maxAbuserScore",
        { min: 0 },
      );
    }
    const maxRegularPerCountry =
      edge03Raw.maxRegularPerCountry === undefined ||
      edge03Raw.maxRegularPerCountry === null
        ? null
        : numberValue(
            edge03Raw.maxRegularPerCountry,
            "policy.edge03.maxRegularPerCountry",
            { integer: true, min: 1 },
          );
    const maxImmPerCountry =
      edge03Raw.maxImmPerCountry === undefined ||
      edge03Raw.maxImmPerCountry === null
        ? null
        : numberValue(
            edge03Raw.maxImmPerCountry,
            "policy.edge03.maxImmPerCountry",
            { integer: true, min: 1 },
          );
    edge03 = {
      excludedRegions:
        edge03Raw.excludedRegions === undefined
          ? defaults.edge03.excludedRegions
          : countryList(
              edge03Raw.excludedRegions,
              "policy.edge03.excludedRegions",
            ),
      minHealthyDepth:
        edge03Raw.minHealthyDepth === undefined
          ? defaults.edge03.minHealthyDepth
          : numberValue(
              edge03Raw.minHealthyDepth,
              "policy.edge03.minHealthyDepth",
              {
                integer: true,
                min: 1,
              },
            ),
      leadNodes:
        edge03Raw.leadNodes === undefined
          ? defaults.edge03.leadNodes
          : numberValue(edge03Raw.leadNodes, "policy.edge03.leadNodes", {
              integer: true,
              min: 1,
            }),
      leadEgressDomains:
        edge03Raw.leadEgressDomains === undefined
          ? defaults.edge03.leadEgressDomains
          : numberValue(
              edge03Raw.leadEgressDomains,
              "policy.edge03.leadEgressDomains",
              {
                integer: true,
                min: 1,
              },
            ),
      maxTiers:
        edge03Raw.maxTiers === undefined
          ? defaults.edge03.maxTiers
          : numberValue(edge03Raw.maxTiers, "policy.edge03.maxTiers", {
              integer: true,
              min: 2,
              max: 3,
            }),
      maxRegularPerCountry,
      maxImmPerCountry,
      rejectHosting:
        edge03Raw.rejectHosting === undefined
          ? defaults.edge03.rejectHosting
          : booleanValue(
              edge03Raw.rejectHosting,
              "policy.edge03.rejectHosting",
            ),
      maxAbuserScore,
      flattenCountryTiers:
        edge03Raw.flattenCountryTiers === undefined
          ? defaults.edge03.flattenCountryTiers
          : booleanValue(
              edge03Raw.flattenCountryTiers,
              "policy.edge03.flattenCountryTiers",
            ),
      fallbackToEdge01:
        edge03Raw.fallbackToEdge01 === undefined
          ? defaults.edge03.fallbackToEdge01
          : booleanValue(
              edge03Raw.fallbackToEdge01,
              "policy.edge03.fallbackToEdge01",
            ),
    };
  }

  const udpRaw = section(root, "udp", "policy");
  let udp = defaults.udp;
  if (udpRaw) {
    checkKeys(
      udpRaw,
      [
        "enabled",
        "outerGroup",
        "auto",
        "includeIcon",
        "countryLabelStyle",
        "directGroup",
        "includeImmProvider",
        "fallbackToEdge01Imm",
      ],
      "policy.udp",
    );
    let countryLabelStyle: "code" | "zh" = defaults.udp.countryLabelStyle;
    if (udpRaw.countryLabelStyle !== undefined) {
      if (
        udpRaw.countryLabelStyle !== "code" &&
        udpRaw.countryLabelStyle !== "zh"
      ) {
        throw new PolicyError(
          "policy.udp.countryLabelStyle",
          '必须是 "code" 或 "zh"',
        );
      }
      countryLabelStyle = udpRaw.countryLabelStyle;
    }
    const directGroup =
      udpRaw.directGroup === undefined
        ? defaults.udp.directGroup
        : udpRaw.directGroup === null
          ? null
          : nonEmptyString(udpRaw.directGroup, "policy.udp.directGroup");
    udp = {
      enabled:
        udpRaw.enabled === undefined
          ? defaults.udp.enabled
          : booleanValue(udpRaw.enabled, "policy.udp.enabled"),
      outerGroup:
        udpRaw.outerGroup === undefined
          ? defaults.udp.outerGroup
          : nonEmptyString(udpRaw.outerGroup, "policy.udp.outerGroup"),
      auto:
        udpRaw.auto === undefined
          ? defaults.udp.auto
          : nonEmptyString(udpRaw.auto, "policy.udp.auto"),
      includeIcon:
        udpRaw.includeIcon === undefined
          ? defaults.udp.includeIcon
          : booleanValue(udpRaw.includeIcon, "policy.udp.includeIcon"),
      countryLabelStyle,
      directGroup,
      includeImmProvider:
        udpRaw.includeImmProvider === undefined
          ? defaults.udp.includeImmProvider
          : booleanValue(
              udpRaw.includeImmProvider,
              "policy.udp.includeImmProvider",
            ),
      fallbackToEdge01Imm:
        udpRaw.fallbackToEdge01Imm === undefined
          ? defaults.udp.fallbackToEdge01Imm
          : booleanValue(
              udpRaw.fallbackToEdge01Imm,
              "policy.udp.fallbackToEdge01Imm",
            ),
    };
  }

  const policy: Policy = {
    version: 1,
    immMaxNodesPerRun,
    providers,
    managed,
    naming,
    ingresses,
    healthCheck,
    circuitBreaker,
    probes,
    candidates,
    edge01,
    edge02,
    edge03,
    udp,
  };

  validateNaming(policy);
  return policy;
}

const ZH_COUNTRY_LABELS: Readonly<Record<string, string>> = {
  AE: "阿联酋",
  AL: "阿尔巴尼亚",
  AM: "亚美尼亚",
  AR: "阿根廷",
  AT: "奥地利",
  AU: "澳大利亚",
  BA: "波黑",
  BE: "比利时",
  BG: "保加利亚",
  BR: "巴西",
  BS: "巴哈马",
  BY: "白俄罗斯",
  CA: "加拿大",
  CH: "瑞士",
  CL: "智利",
  CN: "中国",
  CO: "哥伦比亚",
  CZ: "捷克",
  DE: "德国",
  DK: "丹麦",
  EE: "爱沙尼亚",
  ES: "西班牙",
  FI: "芬兰",
  FR: "法国",
  GB: "英国",
  GR: "希腊",
  HK: "香港",
  HU: "匈牙利",
  ID: "印尼",
  IE: "爱尔兰",
  IL: "以色列",
  IN: "印度",
  IT: "意大利",
  JP: "日本",
  KR: "韩国",
  LU: "卢森堡",
  LV: "拉脱维亚",
  MD: "摩尔多瓦",
  MM: "缅甸",
  MO: "澳门",
  MX: "墨西哥",
  MY: "马来西亚",
  NL: "荷兰",
  NO: "挪威",
  NZ: "新西兰",
  PH: "菲律宾",
  PL: "波兰",
  PT: "葡萄牙",
  RO: "罗马尼亚",
  RU: "俄罗斯",
  SE: "瑞典",
  SG: "新加坡",
  TH: "泰国",
  TR: "土耳其",
  TW: "台湾",
  UA: "乌克兰",
  US: "美国",
  VN: "越南",
  ZA: "南非",
};

let zhRegionDisplayNames: Intl.DisplayNames | null | undefined;

export function formatCountryLabel(
  countryCode: string,
  style: "code" | "zh",
): string {
  const normalized = normalizeCountryCode(countryCode) ?? countryCode.trim();
  if (style !== "zh") return normalized;
  const direct = ZH_COUNTRY_LABELS[normalized];
  if (direct) return direct;
  if (zhRegionDisplayNames === undefined) {
    try {
      zhRegionDisplayNames = new Intl.DisplayNames(["zh-Hans"], {
        type: "region",
      });
    } catch {
      zhRegionDisplayNames = null;
    }
  }
  try {
    const formatted = zhRegionDisplayNames?.of(normalized);
    if (formatted && formatted.trim().length > 0) return formatted.trim();
  } catch {
    // Fall back to ISO country code when runtime ICU does not recognize it.
  }
  return normalized;
}

/**
 * Matches `<icon> <prefix> · <label>` where `<icon>` is a non-alphanumeric
 * single token (such as ⚡, 🍿, 🌐, 🎬, ✨) so managed auto groups stay cleanly
 * inside the reserved namespace without colliding with ordinary text groups.
 */
export function isManagedAutoGroupName(name: string, prefix: string): boolean {
  const marker = ` ${prefix} · `;
  const idx = name.indexOf(marker);
  if (idx <= 0) return false;
  const leading = name.slice(0, idx);
  if (/\s/.test(leading) || /[A-Za-z0-9]/.test(leading)) return false;
  const rest = name.slice(idx + marker.length);
  return rest.trim().length > 0 && !/[\r\n]/.test(name);
}

/** Extracts the leading icon token from `<icon> <prefix> · <label>`, if present. */
export function extractManagedGroupIcon(
  name: string,
  prefix: string,
): string | null {
  if (!isManagedAutoGroupName(name, prefix)) return null;
  const idx = name.indexOf(` ${prefix} · `);
  return idx > 0 ? name.slice(0, idx) : null;
}

/** A group name belongs to a managed hidden namespace for one edge prefix. */
export function isManagedNamespaceGroupName(
  name: string,
  prefix: string,
): boolean {
  return name.startsWith(`${prefix} · `) || isManagedAutoGroupName(name, prefix);
}

function validateNaming(policy: Policy): void {
  const e1 = policy.naming.edge01;
  const e2 = policy.naming.edge02;
  const e3 = policy.naming.edge03;

  if (!isManagedAutoGroupName(e1.auto, "E01")) {
    throw new PolicyError(
      "policy.naming.edge01.auto",
      '必须使用统一前缀 "<图标> E01 · "（如 "⚡ E01 · 主力"）',
    );
  }
  if (!isManagedNamespaceGroupName(e1.flowerLowMultiplier, "E01")) {
    throw new PolicyError(
      "policy.naming.edge01.flowerLowMultiplier",
      '隐藏子组必须使用统一前缀 "E01 · " 或 "<图标> E01 · "',
    );
  }
  for (const [index, tierName] of e1.flowerLowMultiplierTierNames.entries()) {
    if (!isManagedNamespaceGroupName(tierName, "E01")) {
      throw new PolicyError(
        `policy.naming.edge01.flowerLowMultiplierTierNames[${index}]`,
        '隐藏子组必须使用统一前缀 "E01 · " 或 "<图标> E01 · "',
      );
    }
  }
  if (!isManagedNamespaceGroupName(e1.immFallback, "E01")) {
    throw new PolicyError(
      "policy.naming.edge01.immFallback",
      '隐藏子组必须使用统一前缀 "E01 · " 或 "<图标> E01 · "',
    );
  }
  if (!isManagedAutoGroupName(e2.auto, "E02")) {
    throw new PolicyError(
      "policy.naming.edge02.auto",
      '必须使用统一前缀 "<图标> E02 · "（如 "🍿 E02 · 去广"）',
    );
  }
  for (const key of [
    "nodes",
    "flowerPreferred",
    "flowerBackup",
    "immFallback",
  ] as const) {
    if (!isManagedNamespaceGroupName(e2[key], "E02")) {
      throw new PolicyError(
        `policy.naming.edge02.${key}`,
        '隐藏子组必须使用统一前缀 "E02 · " 或 "<图标> E02 · "',
      );
    }
  }
  if (!isManagedAutoGroupName(e3.auto, "E03")) {
    throw new PolicyError(
      "policy.naming.edge03.auto",
      '必须使用统一前缀 "<图标> E03 · "（如 "🌐 E03 · 纯净"）',
    );
  }
  for (const key of [
    "flowerLowMultiplierSuffix",
    "flowerRegularSuffix",
    "immFallbackSuffix",
  ] as const) {
    if (/[\r\n]/.test(e3[key]) || e3[key].length === 0) {
      throw new PolicyError(
        `policy.naming.edge03.${key}`,
        "必须是非空且不带换行的后缀",
      );
    }
  }
  if (
    new Set([
      e3.flowerLowMultiplierSuffix,
      e3.flowerRegularSuffix,
      e3.immFallbackSuffix,
    ]).size !== 3
  ) {
    throw new PolicyError("policy.naming.edge03", "三个层级后缀必须互不相同");
  }

  if (policy.udp.enabled && !isManagedAutoGroupName(policy.udp.auto, UDP_PREFIX)) {
    throw new PolicyError(
      "policy.udp.auto",
      '必须使用统一前缀 "<图标> UDP · "（如 "📡 UDP · 自动"）',
    );
  }

  // All fixed group names must be globally unique, otherwise proxy groups and
  // generated filter groups collide in Mihomo.
  const e1TierNames = policy.edge01.flowerLowMultiplierTiers.map(
    (_, index) =>
      e1.flowerLowMultiplierTierNames[index] ??
      (index === 0
        ? `${e1.flowerLowMultiplier} · 优选`
        : index === 1
          ? `${e1.flowerLowMultiplier} · 备选`
          : `${e1.flowerLowMultiplier} · 梯队 ${index + 1}`),
  );
  const fixedNames = [
    policy.managed.groups.edge01,
    policy.managed.groups.edge02,
    policy.managed.groups.edge03,
    e1.auto,
    ...(policy.edge01.flowerLowMultiplierTiers.length > 0
      ? e1TierNames
      : [e1.flowerLowMultiplier]),
    e1.immFallback,
    e2.auto,
    ...(policy.edge02.flattenNodes
      ? [e2.nodes]
      : [e2.flowerPreferred, e2.flowerBackup, e2.immFallback]),
    e3.auto,
    ...(policy.udp.enabled ? [policy.udp.outerGroup, policy.udp.auto] : []),
  ];
  const seen = new Set<string>();
  for (const name of fixedNames) {
    if (seen.has(name)) {
      throw new PolicyError("policy.naming", `策略组名重复：${name}`);
    }
    seen.add(name);
  }
}

export function policyFromYaml(text: string): Policy {
  const doc = parseDocument(text, { uniqueKeys: true });
  if (doc.errors.length > 0) {
    throw new PolicyError("policy", doc.errors[0]?.message ?? "YAML 解析失败");
  }
  return parsePolicy(doc.toJS());
}

export async function loadPolicyFile(path: string): Promise<Policy> {
  return policyFromYaml(await readFile(path, "utf8"));
}
