import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  InputError,
  extractExistingTopology,
  fingerprintProxyConfig,
  loadLocalInputs,
  makeNodeId,
  normalizeProviderNodes,
  parseMainSource,
  parseProviderYaml,
  resolveIngressId,
} from "../src/inputs";
import { createDefaultPolicy, type Policy } from "../src/policy";

function ingressPolicy(): Policy {
  const policy = createDefaultPolicy();
  policy.ingresses = {
    flower: [
      { id: "flower-gz", originalServers: ["flower-gz.example.invalid"] },
      { id: "flower-sh", originalServers: ["flower-sh.example.invalid"] },
    ],
    imm: [
      { id: "imm-entry-a", originalServers: ["imm-entry-a.example.invalid"] },
      { id: "imm-entry-b", originalServers: ["imm-entry-b.example.invalid"] },
    ],
  };
  return policy;
}

describe("inputs / normalized node identity and explicit ingress mapping", () => {
  it("normalizes provider nodes, maps ingress only by exact originalServer, and never copies credentials", () => {
    const policy = ingressPolicy();
    const raw = [
      {
        name: "looks-like-entry-b",
        type: "anytls",
        server: "imm-entry-a.example.invalid",
        port: 443,
        password: "PLACEHOLDER_SECRET_ONE",
      },
      {
        name: "entry-a-name-but-actually-b",
        type: "anytls",
        server: "imm-entry-b.example.invalid",
        port: "8443",
        password: "PLACEHOLDER_SECRET_TWO",
      },
      {
        name: "unmapped.example.invalid",
        type: "anytls",
        server: "unmapped.example.invalid",
        port: 9443,
        password: "PLACEHOLDER_SECRET_THREE",
      },
    ];
    const nodes = normalizeProviderNodes("imm", raw, policy);
    expect(nodes).toHaveLength(3);
    expect(nodes[0]).toMatchObject({
      id: makeNodeId("imm", "looks-like-entry-b"),
      provider: "imm",
      providerName: "ImmTelecom",
      displayName: "looks-like-entry-b",
      originalServer: "imm-entry-a.example.invalid",
      port: 443,
      protocol: "anytls",
      ingressId: "imm-entry-a",
      sourceOrder: 0,
    });
    expect(nodes[1]).toMatchObject({
      displayName: "entry-a-name-but-actually-b",
      originalServer: "imm-entry-b.example.invalid",
      port: 8443,
      ingressId: "imm-entry-b",
      sourceOrder: 1,
    });
    expect(nodes[2]).toMatchObject({
      originalServer: "unmapped.example.invalid",
      ingressId: "unknown",
      sourceOrder: 2,
    });
    for (const item of nodes) {
      expect(item.configFingerprint).toMatch(/^[0-9a-f]{64}$/);
      const serialized = JSON.stringify(item);
      expect(serialized).not.toContain("PLACEHOLDER_SECRET");
      expect(serialized).not.toContain("password");
    }
    // No displayName-based guessing: the name says the opposite of the server.
    expect(nodes[0]?.ingressId).not.toBe("imm-entry-b");
    expect(resolveIngressId(policy, "imm", "imm-entry-b.example.invalid")).toBe(
      "imm-entry-b",
    );
    expect(
      resolveIngressId(policy, "imm", "imm-entry-a.example.invalid.evil"),
    ).toBe("unknown");
    expect(
      resolveIngressId(policy, "flower", "imm-entry-a.example.invalid"),
    ).toBe("unknown");
  });

  it("computes a deterministic config fingerprint from all config fields except name", () => {
    const base = {
      name: "same-name",
      type: "ss",
      server: "host.example.invalid",
      port: 443,
      cipher: "aes-128-gcm",
      password: "PLACEHOLDER_SECRET",
      udp: true,
      "ws-opts": {
        path: "/placeholder",
        headers: { Host: "cdn.example.invalid" },
      },
    };
    const first = fingerprintProxyConfig(base);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(fingerprintProxyConfig({ ...base, name: "renamed" })).toBe(first);
    expect(JSON.stringify(base)).toContain("PLACEHOLDER_SECRET");
    expect(first).not.toContain("PLACEHOLDER_SECRET");
    expect(first).not.toContain("host.example.invalid");
    expect(fingerprintProxyConfig({ ...base, password: "changed" })).not.toBe(
      first,
    );
    expect(fingerprintProxyConfig({ ...base, udp: false })).not.toBe(first);
    expect(
      fingerprintProxyConfig({
        ...base,
        "ws-opts": {
          path: "/different",
          headers: { Host: "cdn.example.invalid" },
        },
      }),
    ).not.toBe(first);
    // Object key insertion order must not change the fingerprint.
    expect(
      fingerprintProxyConfig({
        "ws-opts": base["ws-opts"],
        udp: true,
        password: base.password,
        cipher: base.cipher,
        port: base.port,
        server: base.server,
        type: base.type,
        name: base.name,
      }),
    ).toBe(first);
  });

  it("parses provider YAML and rejects duplicate names, invalid ports and missing proxies", () => {
    const policy = ingressPolicy();
    const text = [
      "proxies:",
      "  - name: flower-gz-01",
      "    type: ss",
      "    server: flower-gz.example.invalid",
      "    port: 443",
      "    cipher: aes-128-gcm",
      "    password: PLACEHOLDER_SECRET",
      "  - name: flower-sh-01",
      "    type: ss",
      "    server: flower-sh.example.invalid",
      "    port: 8443",
      "    cipher: aes-128-gcm",
      "    password: PLACEHOLDER_SECRET",
    ].join("\n");
    const nodes = parseProviderYaml(text, "flower", policy);
    expect(nodes.map((item) => item.ingressId)).toEqual([
      "flower-gz",
      "flower-sh",
    ]);
    expect(nodes.every((item) => item.protocol === "ss")).toBe(true);

    expect(() =>
      parseProviderYaml(
        "proxies:\n  - {name: dup, type: ss, server: a.example.invalid, port: 443}\n  - {name: dup, type: ss, server: b.example.invalid, port: 443}\n",
        "flower",
        policy,
      ),
    ).toThrow(InputError);
    expect(() =>
      parseProviderYaml(
        "proxies:\n  - {name: bad-port, type: ss, server: a.example.invalid, port: 70000}\n",
        "flower",
        policy,
      ),
    ).toThrow(InputError);
    expect(() => parseProviderYaml("rules: []\n", "flower", policy)).toThrow(
      InputError,
    );
    expect(() =>
      parseProviderYaml("proxies: [unterminated", "flower", policy),
    ).toThrow(InputError);
    expect(() =>
      normalizeProviderNodes(
        "flower",
        [
          { name: "ok", type: "ss", server: "a.example.invalid", port: 443 },
          null,
        ],
        policy,
      ),
    ).toThrow(InputError);
  });
});

describe("inputs / local main source and local file loading", () => {
  it("parses proxy-group topology and rejects malformed main YAML", () => {
    const policy = ingressPolicy();
    const text = [
      "proxy-groups:",
      "  - name: Edge 01",
      "    type: select",
      '    proxies: ["⚡ E01 · 自动主力", 香港]',
      "  - name: 香港",
      "    type: select",
      "    proxies: [DIRECT]",
      "    use: [ImmTelecom, Flower]",
      "rules: [MATCH,DIRECT]",
    ].join("\n");
    const source = parseMainSource(text);
    expect(source.groupNames).toEqual(["Edge 01", "香港"]);
    expect(source.text).toBe(text);
    const topology = extractExistingTopology(source, policy);
    expect(topology.edgeProxies.edge01).toEqual(["⚡ E01 · 自动主力", "香港"]);
    expect(topology.edgeProxies.edge02).toBeUndefined();
    expect(() => parseMainSource("proxy-groups: [unterminated")).toThrow(
      InputError,
    );
  });

  it("loads policy, main source and both provider snapshots from local files only", async () => {
    const dir = await mkdtemp(join(tmpdir(), "edge-builder-inputs-"));
    try {
      const policyFile = join(dir, "policy.yaml");
      const mainFile = join(dir, "main.source.yaml");
      const flowerFile = join(dir, "flower.yaml");
      const immFile = join(dir, "imm.yaml");
      const rawPolicy = {
        version: 1,
        managed: { groups: { edge01: "Edge 01" } },
        ingresses: {
          flower: [
            { id: "flower-gz", originalServers: ["flower-gz.example.invalid"] },
          ],
          imm: [
            {
              id: "imm-entry-b",
              originalServers: ["imm-entry-b.example.invalid"],
            },
          ],
        },
      };
      await writeFile(policyFile, JSON.stringify(rawPolicy, null, 2), "utf8");
      const mainText = [
        "# local test main source",
        "proxy-groups:",
        "  - name: Edge 01",
        "    type: select",
        '    proxies: ["⚡ E01 · 自动主力", 香港]',
        "  - name: 香港",
        "    type: select",
        "    proxies: [DIRECT]",
        "    use: [ImmTelecom, Flower]",
      ].join("\n");
      await writeFile(mainFile, mainText, "utf8");
      await writeFile(
        flowerFile,
        [
          "proxies:",
          "  - {name: flower-gz-01, type: ss, server: flower-gz.example.invalid, port: 443, cipher: aes-128-gcm, password: PLACEHOLDER_SECRET}",
        ].join("\n"),
        "utf8",
      );
      await writeFile(
        immFile,
        [
          "proxies:",
          "  - {name: imm-entry-b-01, type: anytls, server: imm-entry-b.example.invalid, port: 443, password: PLACEHOLDER_SECRET}",
        ].join("\n"),
        "utf8",
      );

      const inputs = await loadLocalInputs({
        policy: policyFile,
        mainSource: mainFile,
        providers: { flower: flowerFile, imm: immFile },
      });
      expect(inputs.policy.managed.groups.edge01).toBe("Edge 01");
      expect(inputs.nodes.map((item) => item.id)).toEqual([
        makeNodeId("flower", "flower-gz-01"),
        makeNodeId("imm", "imm-entry-b-01"),
      ]);
      expect(inputs.nodes.map((item) => item.ingressId)).toEqual([
        "flower-gz",
        "imm-entry-b",
      ]);
      expect(inputs.topology.edgeProxies.edge01).toEqual([
        "⚡ E01 · 自动主力",
        "香港",
      ]);
      expect(inputs.mainSource.groupNames).toEqual(["Edge 01", "香港"]);
      expect(inputs.mainSource.text).toBe(mainText);
      expect(JSON.stringify(inputs.nodes)).not.toContain("PLACEHOLDER_SECRET");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
