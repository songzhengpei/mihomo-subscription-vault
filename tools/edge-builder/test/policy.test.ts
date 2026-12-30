import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {
  PolicyError,
  createDefaultPolicy,
  parsePolicy,
  policyFromYaml,
} from "../src/policy";

describe("policy / defaults, example template and strict validation", () => {
  it("parses the public placeholder policy.example.yaml", async () => {
    const text = await readFile(
      new URL("../policy.example.yaml", import.meta.url),
      "utf8",
    );
    const policy = policyFromYaml(text);
    expect(policy.version).toBe(1);
    expect(policy.providers.order).toEqual(["flower", "imm"]);
    expect(policy.providers.flower.name).toBe("Flower");
    expect(policy.providers.imm.name).toBe("ImmTelecom");
    expect(policy.managed.groups).toEqual({
      edge01: "Edge 01",
      edge02: "Edge 02",
      edge03: "Edge 03",
    });
    expect(policy.managed.reorderUse).toContain("香港");
    expect(policy.candidates.flowerLowMultiplier).toHaveLength(4);
    expect(policy.candidates.edge03.immByCountry.US).toHaveLength(2);
    expect(policy.candidates.edge03.immByCountry.SG).toHaveLength(2);
    expect(
      policy.candidates.edge02.flowerExcludePatterns.length,
    ).toBeGreaterThan(0);
    expect(
      policy.candidates.edge03.flowerExcludePatterns.length,
    ).toBeGreaterThan(0);
    expect(policy.candidates.edge02.flowerExcludePatterns.join("\n")).toContain(
      "(?i)",
    );
    expect(policy.candidates.edge03.flowerExcludePatterns.join("\n")).toContain(
      "(?i)",
    );
    expect(policy.edge02.adFreeRegions).toContain("RU");
    expect(policy.edge02.preferredTtfbMs).toBe(400);
    expect(policy.edge02.maxTtfbMs).toBe(1200);
    expect(policy.edge02.preferredPatterns).toEqual([]);
    expect(policy.edge03.minHealthyDepth).toBe(3);
    expect(policy.edge03.leadNodes).toBe(2);
    expect(policy.edge03.leadEgressDomains).toBe(2);
    expect(policy.edge03.maxTiers).toBe(2);
    expect(policy.probes.chatgpt.enabled).toBe(true);
    expect(policy.probes.claude.enabled).toBe(false);
    expect(policy.immMaxNodesPerRun).toBeLessThanOrEqual(20);
    expect(policy.probes.flower.concurrency).toBeLessThanOrEqual(3);
    expect(policy.probes.flower.cooldownHours).toBeGreaterThanOrEqual(24);
    expect(policy.probes.imm.concurrency).toBeLessThanOrEqual(2);
    expect(policy.probes.imm.cooldownHours).toBeGreaterThanOrEqual(24);
    expect(text).toContain("claude:");
    expect(policy.ingresses.imm.map((rule) => rule.id)).toEqual([
      "imm-entry-a",
      "imm-entry-b",
    ]);
    // Everything in the public template is a placeholder.
    expect(text).not.toMatch(
      /https?:\/\/(?!cp\.cloudflare\.com\/generate_204)/,
    );
    expect(text).toContain(".example.invalid");
  });

  it("fills documented defaults and normalizes country codes", () => {
    const defaults = createDefaultPolicy();
    expect(parsePolicy({})).toEqual(defaults);
    expect(defaults.circuitBreaker.maxUnknownRatio).toBe(0.5);
    expect(defaults.edge01.immFallbackCount).toBe(4);
    expect(defaults.edge03.leadEgressDomains).toBe(2);
    expect(defaults.probes.claude.enabled).toBe(false);
    expect(defaults.candidates.edge02.flowerExcludePatterns).toEqual([]);
    expect(defaults.candidates.edge03.flowerExcludePatterns).toEqual([]);
    expect(defaults.edge03.excludedRegions).toEqual([
      "CN",
      "HK",
      "MO",
      "RU",
      "BY",
      "KP",
      "IR",
      "SY",
    ]);
    const policy = parsePolicy({
      edge02: { adFreeRegions: ["ru", " cn "] },
      edge03: { maxTiers: 3 },
      probes: { chatgpt: { enabled: false } },
    });
    expect(policy.edge02.adFreeRegions).toEqual(["RU", "CN"]);
    expect(policy.edge03.maxTiers).toBe(3);
    expect(policy.probes.chatgpt.enabled).toBe(false);
  });

  it("reserves probes.claude.enabled=false by default and rejects enabling it", () => {
    expect(createDefaultPolicy().probes.claude.enabled).toBe(false);
    const explicit = parsePolicy({
      probes: { claude: { enabled: false }, chatgpt: { enabled: false } },
    });
    expect(explicit.probes).toMatchObject({
      chatgpt: { enabled: false },
      claude: { enabled: false },
    });

    let thrown: unknown;
    try {
      parsePolicy({ probes: { claude: { enabled: true } } });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(PolicyError);
    expect((thrown as PolicyError).path).toBe("policy.probes.claude.enabled");
    expect((thrown as Error).message).toContain("暂未启用");
    expect((thrown as Error).message).toContain("0 请求");
  });

  it("rejects malformed or ambiguous policy input with a path", () => {
    const badInputs: unknown[] = [
      { version: 2 },
      { unknownKey: true },
      { providers: { order: ["flower"] } },
      { circuitBreaker: { maxUnknownRatio: 1.01 } },
      { edge02: { preferredPatterns: ["("] } },
      { candidates: { edge02: { flowerExcludePatterns: ["("] } } },
      { candidates: { edge03: { flowerExcludePatterns: ["[unterminated"] } } },
      { edge02: { preferredTtfbMs: 2000, maxTtfbMs: 1200 } },
      { edge03: { maxTiers: 4 } },
      { edge03: { excludedRegions: ["CHN"] } },
      { naming: { edge01: { auto: "not-prefixed" } } },
      { naming: { edge02: { flowerBackup: "E02 · Flower 去广告优选" } } },
      { managed: { reorderUse: ["A", "A"] } },
      {
        ingresses: {
          imm: [{ id: "unknown", originalServers: ["a.example.invalid"] }],
        },
      },
      {
        ingresses: {
          imm: [
            { id: "a", originalServers: ["same.example.invalid"] },
            { id: "b", originalServers: ["same.example.invalid"] },
          ],
        },
      },
      {
        candidates: {
          edge03: { immByCountry: { US: ["dup"], us: ["dup"] } },
        },
      },
      {
        candidates: { edge03: { immByCountry: { US: ["dup"], SG: ["dup"] } } },
      },
    ];
    for (const input of badInputs) {
      try {
        parsePolicy(input);
        throw new Error(`expected PolicyError for ${JSON.stringify(input)}`);
      } catch (error) {
        expect(error).toBeInstanceOf(PolicyError);
        expect((error as PolicyError).path.length).toBeGreaterThan(0);
      }
    }
  });

  it("rejects malformed policy YAML", () => {
    expect(() => policyFromYaml("version: [unterminated")).toThrow(PolicyError);
  });

  it("validates immMaxNodesPerRun, edge01.flowerLowMultiplierTiers, edge03 per-country caps and rejects excludePreservedGroups", () => {
    const ok = parsePolicy({
      version: 1,
      immMaxNodesPerRun: 20,
      candidates: {
        flowerLowMultiplier: ["F-low-1", "F-low-2", "F-low-3", "F-low-4"],
      },
      edge01: {
        flowerLowMultiplierTiers: [
          ["F-low-1", "F-low-2"],
          ["F-low-3", "F-low-4"],
        ],
      },
      edge03: {
        maxTiers: 3,
        maxRegularPerCountry: 5,
        maxImmPerCountry: 5,
      },
    });
    expect(ok.immMaxNodesPerRun).toBe(20);
    expect(ok.edge01.flowerLowMultiplierTiers).toEqual([
      ["F-low-1", "F-low-2"],
      ["F-low-3", "F-low-4"],
    ]);
    expect(ok.edge03.maxTiers).toBe(3);
    expect(ok.edge03.maxRegularPerCountry).toBe(5);
    expect(ok.edge03.maxImmPerCountry).toBe(5);

    const invalidCases = [
      { version: 1, immMaxNodesPerRun: 0 },
      { version: 1, immMaxNodesPerRun: 21 },
      { version: 1, edge01: { excludePreservedGroups: ["香港"] } },
      {
        version: 1,
        candidates: { flowerLowMultiplier: ["F-low-1"] },
        edge01: { flowerLowMultiplierTiers: [["F-regular-not-allowed"]] },
      },
      {
        version: 1,
        candidates: { flowerLowMultiplier: ["F-low-1", "F-low-2"] },
        edge01: { flowerLowMultiplierTiers: [["F-low-1"], ["F-low-1"]] },
      },
      {
        version: 1,
        candidates: { flowerLowMultiplier: ["F-low-1"] },
        edge01: { flowerLowMultiplierTiers: [[]] },
      },
      { version: 1, edge03: { maxRegularPerCountry: 0 } },
      { version: 1, edge03: { maxImmPerCountry: -1 } },
      { version: 1, edge02: { fallbackToEdge01: "yes" } },
    ];
    for (const input of invalidCases) {
      expect(() => parsePolicy(input)).toThrow(PolicyError);
    }

    expect(parsePolicy({ version: 1 }).edge02.fallbackToEdge01).toBe(false);
    expect(
      parsePolicy({ version: 1, edge02: { fallbackToEdge01: true } }).edge02
        .fallbackToEdge01,
    ).toBe(true);
  });

  it("supports custom icon prefixes, Edge 01 tier names, and localized unnumbered Edge 03 naming", () => {
    const custom = parsePolicy({
      version: 1,
      candidates: {
        flowerLowMultiplier: ["F-low-1", "F-low-2"],
      },
      edge01: {
        flowerLowMultiplierTiers: [["F-low-1"], ["F-low-2"]],
      },
      naming: {
        edge01: {
          auto: "⚡ E01 · Main",
          flowerLowMultiplierTierNames: ["E01 · 优选", "E01 · 备选"],
          immFallback: "E01 · IMM 备用",
        },
        edge02: {
          auto: "🍿 E02 · Media",
          flowerPreferred: "E02 · 优选",
          flowerBackup: "E02 · 备选",
          immFallback: "E02 · IMM 备用",
        },
        edge03: {
          auto: "🌐 E03 · AI",
          includeTierNumber: false,
          countryLabelStyle: "zh",
          flowerLowMultiplierSuffix: "低倍率",
          flowerRegularSuffix: "常规",
          immFallbackSuffix: "IMM 备用",
        },
      },
    });
    expect(custom.naming.edge01.auto).toBe("⚡ E01 · Main");
    expect(custom.naming.edge01.flowerLowMultiplierTierNames).toEqual([
      "E01 · 优选",
      "E01 · 备选",
    ]);
    expect(custom.naming.edge02.auto).toBe("🍿 E02 · Media");
    expect(custom.naming.edge03.auto).toBe("🌐 E03 · AI");
    expect(custom.naming.edge03.includeTierNumber).toBe(false);
    expect(custom.naming.edge03.countryLabelStyle).toBe("zh");

    // Reject alphanumeric leading prefixes and invalid style/prefix values.
    const invalidNamingCases = [
      { naming: { edge01: { auto: "My E01 · Main" } } },
      { naming: { edge02: { auto: "E02 · Media" } } },
      { naming: { edge03: { auto: "🌐 E02 · AI" } } },
      { naming: { edge01: { flowerLowMultiplierTierNames: ["优选"] } } },
      { naming: { edge03: { countryLabelStyle: "en" } } },
      { naming: { edge03: { includeTierNumber: "no" } } },
    ];
    for (const bad of invalidNamingCases) {
      expect(() => parsePolicy(bad)).toThrow(PolicyError);
    }

    // Icon-prefixed hidden subgroups for E01/E02 and includeIcon for E03.
    const iconed = parsePolicy({
      version: 1,
      candidates: {
        flowerLowMultiplier: ["F-low-1", "F-low-2"],
      },
      edge01: {
        flowerLowMultiplierTiers: [["F-low-1"], ["F-low-2"]],
      },
      naming: {
        edge01: {
          auto: "⚡ E01 · 主力",
          flowerLowMultiplierTierNames: [
            "⚡ E01 · 港新 0.2x",
            "⚡ E01 · 美日 0.2x",
          ],
          immFallback: "⚡ E01 · IMM 精选",
        },
        edge02: {
          auto: "🍿 E02 · 去广",
          flowerPreferred: "🍿 E02 · Flower 去广",
          flowerBackup: "🍿 E02 · Flower 候选",
          immFallback: "🍿 E02 · IMM 去广",
        },
        edge03: {
          auto: "🌐 E03 · 纯净",
          includeTierNumber: false,
          includeIcon: true,
          countryLabelStyle: "zh",
          flowerLowMultiplierSuffix: "低倍率",
          flowerRegularSuffix: "常规",
          immFallbackSuffix: "IMM 精选",
        },
      },
    });
    expect(iconed.naming.edge01.flowerLowMultiplierTierNames).toEqual([
      "⚡ E01 · 港新 0.2x",
      "⚡ E01 · 美日 0.2x",
    ]);
    expect(iconed.naming.edge01.immFallback).toBe("⚡ E01 · IMM 精选");
    expect(iconed.naming.edge02.flowerPreferred).toBe("🍿 E02 · Flower 去广");
    expect(iconed.naming.edge03.includeIcon).toBe(true);
  });

  it("parses and validates global probes.flower and probes.imm anti-risk-control settings", () => {
    const defaults = parsePolicy({ version: 1 });
    expect(defaults.probes.flower).toEqual({
      enabled: true,
      cooldownHours: 24,
      cacheTtlHours: 2,
      concurrency: 3,
      jitterMinMs: 1_500,
      jitterMaxMs: 3_000,
    });
    expect(defaults.probes.imm).toEqual({
      enabled: true,
      cooldownHours: 24,
      cacheTtlHours: 24,
      concurrency: 2,
      jitterMinMs: 5_000,
      jitterMaxMs: 8_000,
    });

    const custom = parsePolicy({
      version: 1,
      immMaxNodesPerRun: 14,
      probes: {
        flower: {
          enabled: true,
          cooldownHours: 24,
          cacheTtlHours: 6,
          concurrency: 3,
          jitterMinMs: 2_000,
          jitterMaxMs: 4_000,
        },
        imm: {
          enabled: false,
          cooldownHours: 48,
          cacheTtlHours: 36,
          concurrency: 2,
          jitterMinMs: 6_000,
          jitterMaxMs: 10_000,
        },
      },
    });
    expect(custom.immMaxNodesPerRun).toBe(14);
    expect(custom.probes.flower.cacheTtlHours).toBe(6);
    expect(custom.probes.imm).toEqual({
      enabled: false,
      cooldownHours: 48,
      cacheTtlHours: 36,
      concurrency: 2,
      jitterMinMs: 6_000,
      jitterMaxMs: 10_000,
    });

    const invalid = [
      { version: 1, probes: { flower: { concurrency: 6 } } },
      { version: 1, probes: { flower: { cooldownHours: -1 } } },
      { version: 1, probes: { imm: { enabled: "no" } } },
      { version: 1, probes: { imm: { cooldownHours: -1 } } },
      { version: 1, probes: { imm: { cacheTtlHours: 0 } } },
      { version: 1, probes: { imm: { concurrency: 5 } } },
      { version: 1, probes: { imm: { jitterMinMs: 9_000, jitterMaxMs: 5_000 } } },
    ];
    for (const input of invalid) {
      expect(() => parsePolicy(input)).toThrow(PolicyError);
    }
  });
});
