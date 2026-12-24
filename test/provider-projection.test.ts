import { describe, expect, it } from "vitest";
import type { Env, ProxyNode } from "../src/types.ts";
import {
  assertLeafProvider,
  assertProjectionSize,
  extractMainProjection,
  projectProvider,
  projectShadowrocket,
  ProjectionError,
  sourcedProxies,
} from "../src/services/provider-projection.ts";

const origin = "https://vault.example";
const env = { PUBLIC_BASE_URL: origin, DOWNLOAD_TOKEN: "token" } as Env;
const provider = (slug: string) => origin + "/provider/" + slug + "/token";
const managed = origin + "/managed-provider/imm/" + "a".repeat(64) + "/token";
const config = (entries: unknown[]) =>
  JSON.stringify({ "proxy-providers": { ...entries } });

describe("main provider dependencies", () => {
  it("extracts one layer in document order without inline proxies, retaining the first filter per slug", () => {
    const main = [
      "proxy-providers:",
      "  primary: &primary",
      "    type: http",
      "    url: " + provider("flower"),
      "    exclude-filter: 'Quota'",
      "  secondary:",
      "    url: " + managed,
      "    exclude-filter: ['trial', 'backup']",
      "  duplicate:",
      "    <<: *primary",
      "    exclude-filter: 'another'",
      "  ordinaryImm:",
      "    url: " + provider("imm"),
      "hosts: {foo.example: bar.example}",
    ].join("\n");
    expect(extractMainProjection(main, env)).toEqual({
      inline: [],
      dependencies: [
        { slug: "flower", excludeFilter: ["Quota"] },
        { slug: "imm", excludeFilter: ["trial", "backup"] },
      ],
      hosts: { "foo.example": "bar.example" },
    });
    expect(
      extractMainProjection("proxies: []\n" + main, env).dependencies,
    ).toHaveLength(2);
  });

  it("keeps the original inline proxies even when no other full-config keys are present", () => {
    const raw =
      "proxies: [{name: Local, type: direct}]\nproxy-providers:\n  leaf: {url: " +
      provider("flower") +
      "}";
    expect(extractMainProjection(btoa(raw), env)).toMatchObject({
      inline: [{ name: "Local", type: "direct" }],
      dependencies: [{ slug: "flower" }],
    });
    expect(() =>
      extractMainProjection(raw.replace("direct", "trojan"), env),
    ).toThrow(ProjectionError);
  });

  it("does not follow external, unauthenticated or non-canonical provider URLs", () => {
    const canonical = provider("flower");
    const urls = [
      canonical.replace("https", "http"),
      canonical.replace("vault.example", "vault.example.evil"),
      canonical.replace("vault.example", "name@vault.example"),
      canonical.replace("token", "other"),
      canonical + "?q=1",
      canonical + "#",
      canonical + "/",
      canonical.replace("flower", "folder/../flower"),
      provider("Invalid"),
      provider("foo%2fbar"),
      managed.replace("imm", "flower"),
      managed.replace("aaaa", "xxxx"),
      "not a URL",
    ];
    const raw = config([
      ...urls.map((url) => ({ url })),
      { type: "file", url: canonical },
    ]);
    expect(extractMainProjection(raw, env).dependencies).toEqual([]);
    expect(() => assertLeafProvider(raw, env)).not.toThrow();
  });

  it("rejects self-references and children with internal dependencies, including encoded ones", () => {
    expect(() =>
      extractMainProjection(config([{ url: provider("main") }]), env),
    ).toThrow(ProjectionError);
    for (const url of [managed, provider("flower")]) {
      expect(() => assertLeafProvider(btoa(config([{ url }])), env)).toThrow(
        ProjectionError,
      );
    }
    expect(() =>
      assertLeafProvider("trojan://pw@site.example:443#a", env),
    ).not.toThrow();
  });

  it("allows eight unique dependencies and refuses a ninth", () => {
    const entries = Array.from({ length: 9 }, (_, i) => ({
      url: provider("leaf-" + i),
    }));
    expect(
      extractMainProjection(config(entries.slice(0, 8)), env).dependencies,
    ).toHaveLength(8);
    expect(() => extractMainProjection(config(entries), env)).toThrow(/8/);
  });
});

function node(name: string, server = "one.example"): ProxyNode {
  return { name, server, type: "trojan", port: 443, password: "pw" };
}

describe("sourced projections", () => {
  it("retains source indices before exclusion and rejects malformed filters", () => {
    const keep = node("Keep");
    const proxies = [node("QUOTA"), keep, node("test")];
    expect(
      sourcedProxies("imm", "uid", proxies, ["quota", "(?i)^Test$"]),
    ).toEqual([
      {
        sourceSlug: "imm",
        sourceUid: "uid",
        sourceIndex: 1,
        originalName: "Keep",
        proxy: keep,
      },
    ]);
    expect(() => sourcedProxies("imm", "uid", proxies, ["["])).toThrow(
      ProjectionError,
    );
    expect(() =>
      extractMainProjection(
        config([{ url: provider("imm"), "exclude-filter": [1] }]),
        env,
      ),
    ).toThrow(ProjectionError);
  });

  it("keeps the first connectable name for Clash, but retains cross-airport names for SR", () => {
    const first = node("香港 01");
    const second = node("香港 01", "second.example");
    const extra = node("Tokyo");
    const nodes = [
      ...sourcedProxies("main", "a", [{ name: first.name, type: "direct" }]),
      ...sourcedProxies("flower", "b", [
        first,
        node(first.name, "ignored.example"),
      ]),
      ...sourcedProxies("imm", "c", [second, extra, second]),
    ];
    expect(projectProvider(nodes)).toEqual([first, extra]);
    expect(projectShadowrocket(nodes)).toEqual([
      first,
      { ...second, name: "香港 01 [imm]" },
      extra,
    ]);
    expect(second.name).toBe("香港 01");
  });

  it("reserves later names when generating suffixes and compares SR display names", () => {
    const nodes = [
      ...sourcedProxies("flower", "a", [node("HK")]),
      ...sourcedProxies("imm", "b", [node(" HK\n"), node("HK [imm]")]),
    ];
    expect(projectShadowrocket(nodes).map((n) => n.name)).toEqual([
      "HK",
      "HK [imm] #2",
      "HK [imm]",
    ]);
  });

  it("rejects the aggregate over 2000 nodes before de-duplication", () => {
    const nodes = sourcedProxies(
      "flower",
      "a",
      Array.from({ length: 2000 }, (_, i) => node(String(i))),
    );
    for (const project of [projectProvider, projectShadowrocket]) {
      expect(project(nodes)).toHaveLength(2000);
      expect(() => project([...nodes, nodes[0]!])).toThrow(/2000/);
    }
  });

  it("checks the UTF-8 output bytes, not the character count", () => {
    const exact = "🚀".repeat(1024 * 1024);
    expect(() => assertProjectionSize(exact)).not.toThrow();
    expect(() => assertProjectionSize(exact + "!")).toThrow(/4 MiB/);
  });
});
