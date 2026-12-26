import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { zstdDecompressSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { buildPlan } from "../src/planner";
import {
  buildEmptyRuleProviderStub,
  compileRe2Pattern,
  validateOfflineConfig,
  validateRegexMatches,
  validateStaticStructure,
} from "../src/validator";
import { patchMainYaml } from "../src/yaml-patcher";
import { healthyFixture } from "./support/fixtures";

const MOCK_CORE = fileURLToPath(
  new URL("./support/mock-mihomo-test.mjs", import.meta.url),
);
const roots: string[] = [];

async function newTempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "edge-builder-validator-test-"));
  roots.push(root);
  return root;
}

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

const MOCK_MAIN_SOURCE = [
  "proxy-providers:",
  "  Flower:",
  "    type: http",
  "    url: https://mock-provider.example.invalid/flower",
  "    health-check: { enable: true, url: https://mock-health.example.invalid/204 }",
  "  ImmTelecom:",
  "    type: http",
  "    url: https://mock-provider.example.invalid/imm",
  "rule-providers:",
  "  AdsDomain:",
  "    type: http",
  "    behavior: domain",
  "    format: yaml",
  "    url: https://mock-rules.example.invalid/ads.yaml",
  "    path: ./ruleset/ads.yaml",
  "    interval: 86400",
  "  AdsClassical:",
  "    type: http",
  "    behavior: classical",
  "    format: text",
  "    url: https://mock-rules.example.invalid/ads.txt",
  "    path: ./ruleset/ads.txt",
  "  AdsIp:",
  "    type: http",
  "    behavior: ipcidr",
  "    format: mrs",
  "    url: https://mock-rules.example.invalid/ads.mrs",
  "    path: ./ruleset/ads.mrs",
  "proxy-groups:",
  "  - name: Edge 01",
  "    type: select",
  "    proxies: [DIRECT]",
  "rules: [MATCH,DIRECT]",
  "",
].join("\n");

function generatedFixture(): {
  mainYaml: string;
  providerSnapshots: Record<string, string>;
} {
  const fixture = healthyFixture();
  const plan = buildPlan(fixture);
  if (plan.status === "blocked")
    throw new Error("healthy fixture must not be blocked");
  const mainYaml = patchMainYaml(MOCK_MAIN_SOURCE, plan).yaml;
  const providerSnapshots: Record<string, string> = {};
  for (const [provider, providerName] of [
    ["flower", "Flower"],
    ["imm", "ImmTelecom"],
  ] as const) {
    const proxies = fixture.nodes
      .filter((node) => node.provider === provider)
      .map((node) => ({
        name: node.displayName,
        type: "http",
        server: "127.0.0.1",
        port: 443,
      }));
    providerSnapshots[providerName] = stringify({ proxies }, { lineWidth: 0 });
  }
  return { mainYaml, providerSnapshots };
}

describe("validator / layer 1 static structure", () => {
  const proxy = (name: string) => ({
    name,
    type: "http",
    server: "127.0.0.1",
    port: 8080,
  });

  it("accepts a well-formed acyclic configuration with provider-backed groups", () => {
    const config = {
      "proxy-providers": { P: { type: "file", path: "./p.yaml" } },
      proxies: [proxy("node-a")],
      "proxy-groups": [
        { name: "Select", type: "select", proxies: ["node-a", "DIRECT"] },
        { name: "Leaf", type: "fallback", use: ["P"], filter: "^F-" },
        { name: "Top", type: "fallback", proxies: ["Single", "Leaf"] },
        { name: "Single", type: "select", proxies: ["node-a"] },
      ],
    };
    expect(validateStaticStructure(config, { proxyNames: ["F-a"] })).toEqual(
      [],
    );
  });

  it("reports duplicate names, dangling group/use references, empty groups and cycles", () => {
    const config = {
      "proxy-providers": { P: { type: "file", path: "./p.yaml" } },
      proxies: [proxy("node-a"), proxy("node-a")],
      "proxy-groups": [
        { name: "Self", type: "select", proxies: ["Self", "missing-node"] },
        { name: "Self", type: "select", proxies: ["DIRECT"] },
        { name: "Empty", type: "select", proxies: [] },
        { name: "BadUse", type: "select", use: ["MissingProvider"] },
        { name: "A", type: "select", proxies: ["B"] },
        { name: "B", type: "select", proxies: ["A"] },
        { name: "node-a", type: "select", proxies: ["DIRECT"] },
        { name: "DuplicateRef", type: "select", proxies: ["DIRECT", "DIRECT"] },
        { name: "BadTypes", type: "select", proxies: "not-an-array", use: "P" },
      ],
    };
    const codes = new Set(
      validateStaticStructure(config).map((issue) => issue.code),
    );
    for (const expected of [
      "DUPLICATE_PROXY_NAME",
      "GROUP_CYCLE",
      "DANGLING_PROXY_REF",
      "DUPLICATE_GROUP_NAME",
      "EMPTY_GROUP",
      "DANGLING_USE_REF",
      "NAME_COLLISION",
      "DUPLICATE_PROXY_REF",
      "GROUP_PROXIES_INVALID",
      "GROUP_USE_INVALID",
    ]) {
      expect(codes.has(expected), `missing ${expected}`).toBe(true);
    }
    const cycles = validateStaticStructure(config).filter(
      (issue) => issue.code === "GROUP_CYCLE",
    );
    expect(cycles.some((issue) => issue.message.includes("A -> B -> A"))).toBe(
      true,
    );
    expect(cycles.some((issue) => issue.message.includes("Self -> Self"))).toBe(
      true,
    );
  });

  it("reports YAML parse failure and missing proxy-groups instead of throwing", () => {
    expect(
      validateStaticStructure({ "proxy-providers": {} }).map(
        (issue) => issue.code,
      ),
    ).toContain("MISSING_PROXY_GROUPS");
    expect(
      validateStaticStructure({
        "proxy-groups": [{ name: 42, type: "" }],
      }),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "GROUP_NAME_INVALID" }),
      ]),
    );
    expect(validateStaticStructure(null)[0]?.code).toBe("CONFIG_NOT_OBJECT");
  });
});

describe("validator / layer 2 actual regex hits", () => {
  it("compiles filter/exclude-filter and reports effective matches from provider snapshots", () => {
    const config = {
      proxies: [{ name: "inline-node" }],
      "proxy-groups": [
        {
          name: "Good",
          type: "select",
          use: ["P"],
          filter: "^F-(?:alpha|beta)$",
        },
        {
          name: "Excluding",
          type: "select",
          use: ["P"],
          filter: "^F-",
          "exclude-filter": "^F-alpha$",
        },
        { name: "NoMatch", type: "select", use: ["P"], filter: "^NOPE$" },
        {
          name: "BadRegex",
          type: "select",
          use: ["P"],
          filter: "[unterminated",
        },
        {
          name: "MissingSnapshot",
          type: "select",
          use: ["Absent"],
          filter: "^F-",
        },
      ],
    };
    const providers = { P: ["F-alpha", "F-beta", "X"] };
    const result = validateRegexMatches(config, providers);
    const good = result.checks.find((check) => check.group === "Good");
    expect(good).toMatchObject({
      ok: true,
      filter: "^F-(?:alpha|beta)$",
      poolSize: 3,
      matchedNames: ["F-alpha", "F-beta"],
    });
    const excluding = result.checks.find(
      (check) => check.group === "Excluding",
    );
    expect(excluding).toMatchObject({
      ok: true,
      excludeFilter: "^F-alpha$",
      matchedNames: ["F-beta"],
    });
    const codes = result.issues.map((issue) => issue.code);
    expect(codes).toContain("FILTER_NO_MATCH");
    expect(codes).toContain("FILTER_INVALID");
    expect(
      result.issues.find((issue) => issue.code === "FILTER_NO_MATCH")?.group,
    ).toBe("NoMatch");
    const missing = result.checks.find(
      (check) => check.group === "MissingSnapshot",
    );
    expect(missing?.ok).toBe(false);
    expect(missing?.message).toContain("缺少");
  });

  it("evaluates Mihomo backtick-separated filters in filter order and supports multi-part exclude-filter", () => {
    const config = {
      "proxy-groups": [
        {
          name: "E01 · 美日",
          type: "fallback",
          use: ["Flower"],
          filter: "^美国 0\\.2x$`^日本 0\\.2x$",
        },
        {
          name: "MultiExclude",
          type: "select",
          use: ["Flower"],
          filter: "^日本 0\\.2x$`^美国 0\\.2x$`^新加坡 0\\.2x$",
          "exclude-filter": "^日本`^新加坡",
        },
        {
          name: "EscapedBacktick",
          type: "fallback",
          use: ["Flower"],
          filter: "^Node\\x60A$`^美国 0\\.2x$",
        },
      ],
    };
    const providers = {
      Flower: ["日本 0.2x", "新加坡 0.2x", "美国 0.2x", "Node`A"],
    };
    const result = validateRegexMatches(config, providers);
    expect(result.issues).toEqual([]);
    expect(
      result.checks.find((c) => c.group === "E01 · 美日")?.matchedNames,
    ).toEqual(["美国 0.2x", "日本 0.2x"]);
    expect(
      result.checks.find((c) => c.group === "MultiExclude")?.matchedNames,
    ).toEqual(["美国 0.2x"]);
    expect(
      result.checks.find((c) => c.group === "EscapedBacktick")?.matchedNames,
    ).toEqual(["Node`A", "美国 0.2x"]);
  });

  it("converts Go/RE2 leading inline flags instead of reporting EXCLUDE_FILTER_INVALID", () => {
    const exclude = "(?i)官网|剩余|到期";
    expect(compileRe2Pattern(exclude).flags).toBe("i");
    expect(compileRe2Pattern("(?im)^node-").flags).toBe("im");
    expect(compileRe2Pattern("(?s)a.b").dotAll).toBe(true);
    const flagged = compileRe2Pattern("(?im)^node-a$");
    expect(flagged.test("NODE-A\n")).toBe(true);
    expect(flagged.multiline).toBe(true);

    const config = {
      "proxy-groups": [
        {
          name: "Filtered",
          type: "select",
          use: ["P"],
          filter: "^.*$",
          "exclude-filter": exclude,
        },
      ],
    };
    const result = validateRegexMatches(config, {
      P: ["机场官网导航", "节点剩余流量", "套餐到期提醒", "Keep-Node"],
    });
    expect(result.issues).toEqual([]);
    expect(result.checks[0]).toMatchObject({
      ok: true,
      filter: "^.*$",
      excludeFilter: exclude,
      matchedNames: ["Keep-Node"],
    });
  });

  it("builds format-appropriate empty rule-provider stubs, including zstd-compressed MRS", () => {
    const yaml = buildEmptyRuleProviderStub("yaml", "domain");
    expect(yaml.data.toString("utf8")).toBe("payload: []\n");
    expect(yaml.behavior).toBe("domain");
    const text = buildEmptyRuleProviderStub("text", "classical");
    expect(text.data.byteLength).toBe(0);
    expect(text.format).toBe("text");
    const mrs = buildEmptyRuleProviderStub("mrs", "ipcidr");
    expect(mrs.format).toBe("mrs");
    const header = zstdDecompressSync(mrs.data);
    expect(header.byteLength).toBe(21);
    expect([...header.subarray(0, 5)]).toEqual([0x4d, 0x52, 0x53, 0x01, 0x01]);
    expect(header.readBigInt64BE(5)).toBe(0n);
    expect(header.readBigInt64BE(13)).toBe(0n);
  });

  it("resolves YAML merge keys (<<: *anchor) before static and regex validation", async () => {
    const mergedYaml = [
      "group_auto: &group_auto { type: url-test, use: [Flower] }",
      "hk_filter: &hk_filter { filter: '(?i)HK' }",
      "proxy-providers:",
      "  Flower: { type: http, url: 'https://mock.example.invalid/flower' }",
      "proxy-groups:",
      "  - name: HK-Auto",
      "    <<: [*group_auto, *hk_filter]",
      "rules: [MATCH,HK-Auto]",
    ].join("\n");
    const root = await newTempRoot();
    const result = await validateOfflineConfig({
      mainYaml: mergedYaml,
      providerSnapshots: {
        Flower:
          "proxies:\n  - { name: 'HK-01', type: ss, server: 'hk.example.invalid', port: 443 }\n",
      },
      mihomoBinary: process.execPath,
      mihomoArgs: [MOCK_CORE],
      tempRoot: root,
    });
    expect(result.ok, JSON.stringify(result.issues)).toBe(true);
    expect(result.regexChecks).toEqual([
      expect.objectContaining({
        group: "HK-Auto",
        ok: true,
        matchedNames: ["HK-01"],
      }),
    ]);
  });
});

describe("validator / layer 3 offline mihomo -t in a disposable temp copy", () => {
  it("redirects Providers to local caches only in the temp copy, sanitizes env, and cleans up", async () => {
    const { mainYaml, providerSnapshots } = generatedFixture();
    const originalYaml = mainYaml;
    const originalProviders = { ...providerSnapshots };
    const root = await newTempRoot();
    const previous = process.env.VAULT_ADMIN_TOKEN;
    process.env.VAULT_ADMIN_TOKEN = "VALIDATOR_MUST_NOT_LEAK";
    try {
      const result = await validateOfflineConfig({
        mainYaml,
        providerSnapshots,
        mihomoBinary: process.execPath,
        mihomoArgs: [MOCK_CORE],
        timeoutMs: 5000,
        tempRoot: root,
      });
      expect(result.issues).toEqual([]);
      expect(result.ok).toBe(true);
      expect(result.core).toMatchObject({
        ran: true,
        ok: true,
        exitCode: 0,
        timedOut: false,
      });
      expect(result.regexChecks.length).toBeGreaterThan(0);
      expect(result.regexChecks.every((check) => check.ok)).toBe(true);
      const observation = JSON.parse(result.core?.stdout.trim() ?? "{}") as {
        mockCore: boolean;
        providerCount: number;
        providerObservations: Array<{ name: string; count: number }>;
        ruleProviderObservations: Array<{
          name: string;
          type: string;
          behavior: string;
          format: string;
          bytes: number;
        }>;
        envKeys: string[];
        sensitiveEnvPresent: string[];
        configPathInsideTemp: boolean;
      };
      expect(observation.mockCore).toBe(true);
      expect(observation.providerCount).toBe(2);
      expect(
        observation.providerObservations.map((item) => item.name).sort(),
      ).toEqual(["Flower", "ImmTelecom"]);
      expect(
        observation.providerObservations.every((item) => item.count > 0),
      ).toBe(true);
      expect(observation.ruleProviderObservations).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: "AdsDomain",
            type: "file",
            behavior: "domain",
            format: "yaml",
          }),
          expect.objectContaining({
            name: "AdsClassical",
            type: "file",
            behavior: "classical",
            format: "text",
            bytes: 0,
          }),
          expect.objectContaining({
            name: "AdsIp",
            type: "file",
            behavior: "ipcidr",
            format: "mrs",
          }),
        ]),
      );
      expect(observation.ruleProviderObservations).toHaveLength(3);
      expect(observation.configPathInsideTemp).toBe(true);
      expect(observation.sensitiveEnvPresent).toEqual([]);
      expect(observation.envKeys.map((key) => key.toUpperCase())).not.toContain(
        "VAULT_ADMIN_TOKEN",
      );
      expect(observation.envKeys.map((key) => key.toUpperCase())).not.toContain(
        "NODE_OPTIONS",
      );
      // Only the disposable copy was transformed. Inputs remain byte-identical.
      expect(mainYaml).toBe(originalYaml);
      expect(providerSnapshots).toEqual(originalProviders);
      expect(result.core?.stdout).toContain('"type"');
      expect(result.core?.stdout).not.toContain(
        "mock-provider.example.invalid",
      );
      expect(result.core?.stdout).not.toContain("mock-rules.example.invalid");
      expect(await readdir(root)).toEqual([]);
    } finally {
      if (previous === undefined) delete process.env.VAULT_ADMIN_TOKEN;
      else process.env.VAULT_ADMIN_TOKEN = previous;
    }
  });

  it("stops before spawning the core when regex hits fail, and never runs mihomo for invalid filters", async () => {
    const { mainYaml, providerSnapshots } = generatedFixture();
    const broken = mainYaml.replace(
      /filter: .+/,
      'filter: "^NO_SUCH_NODE_ANYWHERE$"',
    );
    expect(broken).not.toBe(mainYaml);
    const result = await validateOfflineConfig({
      mainYaml: broken,
      providerSnapshots,
      mihomoBinary: process.execPath,
      mihomoArgs: [MOCK_CORE],
    });
    expect(result.ok).toBe(false);
    expect(result.core).toBeNull();
    expect(result.issues.map((issue) => issue.code)).toContain(
      "FILTER_NO_MATCH",
    );
  });

  it("surfaces a non-zero mihomo -t as MIHOMO_TEST_FAILED and still removes the temp copy", async () => {
    const { mainYaml, providerSnapshots } = generatedFixture();
    const root = await newTempRoot();
    const result = await validateOfflineConfig({
      mainYaml,
      providerSnapshots,
      mihomoBinary: process.execPath,
      mihomoArgs: [MOCK_CORE, "--reject-test"],
      tempRoot: root,
    });
    expect(result.ok).toBe(false);
    expect(result.core).toMatchObject({ ran: true, ok: false, exitCode: 7 });
    expect(
      result.issues.find((issue) => issue.code === "MIHOMO_TEST_FAILED")
        ?.message,
    ).toContain("SIMULATED_OFFLINE_TEST_FAILURE");
    expect(await readdir(root)).toEqual([]);
  });

  it("fails closed when a configured provider has no local cached snapshot", async () => {
    const { mainYaml, providerSnapshots } = generatedFixture();
    const incomplete = { ...providerSnapshots };
    delete incomplete.ImmTelecom;
    const result = await validateOfflineConfig({
      mainYaml,
      providerSnapshots: incomplete,
      mihomoBinary: process.execPath,
      mihomoArgs: [MOCK_CORE],
    });
    expect(result.ok).toBe(false);
    expect(result.core).toBeNull();
    expect(result.issues.map((issue) => issue.code)).toContain(
      "PROVIDER_SNAPSHOT_MISSING",
    );
  });

  it("reports MIHOMO_NOT_STARTED for a missing local binary and cleans its temp copy", async () => {
    const { mainYaml, providerSnapshots } = generatedFixture();
    const root = await newTempRoot();
    const result = await validateOfflineConfig({
      mainYaml,
      providerSnapshots,
      mihomoBinary: join(root, "definitely-not-installed-mihomo.exe"),
      tempRoot: root,
      timeoutMs: 2000,
    });
    expect(result.ok).toBe(false);
    expect(result.core).toMatchObject({ ran: false, ok: false });
    expect(result.issues.map((issue) => issue.code)).toContain(
      "MIHOMO_NOT_STARTED",
    );
    expect(await readdir(root)).toEqual([]);
  });
});
