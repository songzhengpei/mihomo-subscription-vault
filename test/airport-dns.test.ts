import { decode, encode, type Answer } from "dns-packet";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AirportDnsError,
  airportDnsTargets,
  dnsPolicyValue,
  dnsResolutionMode,
  dohServers,
  isFreshDnsRecord,
  resolveAirportDns,
  WorkerDnsResolver,
} from "../src/services/airport-dns.ts";

const domain = "a.example.net";
const endpoint = "https://doh.example.net/dns-query";
const query = { domain, endpoints: [endpoint] };
const dns = { nameserver: [endpoint] };
const A = (ip: string, ttl = 60, name = domain): Answer => ({
  name,
  type: "A",
  ttl,
  data: ip,
});
function reply(answers: Answer[], age = 0, name = domain) {
  const packet = encode({
    id: 0,
    type: "response",
    questions: [{ name, type: "A" }],
    answers,
  });
  return new Response(new Uint8Array(packet), {
    headers: { "Content-Type": "application/dns-message", Age: String(age) },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("airport DNS policy", () => {
  it("never freezes ordinary subscriptions based on the nameserver alone", () => {
    expect(dnsResolutionMode("flower")).toBe("off");
    expect(dnsResolutionMode("unknown")).toBe("off");
    expect(dnsResolutionMode("imm")).toBe("required");
    expect(dnsResolutionMode("imm", "off")).toBe("off");
    expect(dnsResolutionMode("custom", "required")).toBe("required");
    expect(airportDnsTargets(dns, [domain], "off").size).toBe(0);
    expect(airportDnsTargets(dns, [domain], "explicit-policy").size).toBe(0);
    expect(
      airportDnsTargets(
        dns,
        [domain, domain.toUpperCase() + ".", "[2606:4700:4700::1111]"],
        "required",
      ).size,
    ).toBe(1);
    expect(() => airportDnsTargets({}, [domain], "required")).toThrow(/HTTPS/);
  });

  it("matches normalized exact keys, single labels, root-inclusive and descendant-only suffixes", () => {
    const policy = {
      "*.example.net": 1,
      "+.example.net": 2,
      ".example.net": 3,
      "B.EXAMPLE.NET.": 4,
      "+.zone.example.net": 5,
    };
    expect(dnsPolicyValue(policy, domain)).toBe(1);
    expect(dnsPolicyValue(policy, "example.net")).toBe(2);
    expect(dnsPolicyValue(policy, "b.a.example.net")).toBe(3);
    expect(dnsPolicyValue(policy, "b.example.net")).toBe(4);
    expect(dnsPolicyValue(policy, "zone.example.net")).toBe(5);
    expect(
      dnsPolicyValue({ "*.example.net": 1 }, "b.a.example.net"),
    ).toBeUndefined();
    expect(
      dnsPolicyValue({ ".example.net": 1 }, "example.net"),
    ).toBeUndefined();
    expect(dnsPolicyValue({ "+.example.net": 1 }, "b.a.example.net")).toBe(1);
    expect(dnsPolicyValue(policy, "badexample.net")).toBeUndefined();
  });

  it("enables proxy DNS policy only with nonempty proxy-server-nameserver", () => {
    const proxy = "https://other.example.org/dns-query";
    const policies = {
      "proxy-server-nameserver-policy": { [domain]: proxy },
      "nameserver-policy": { [domain]: endpoint },
    };
    expect(
      airportDnsTargets(policies, [domain], "explicit-policy").get(domain),
    ).toEqual([endpoint + "#DIRECT"]);
    expect(
      airportDnsTargets(
        { ...policies, "proxy-server-nameserver": [endpoint] },
        [domain],
        "explicit-policy",
      ).get(domain),
    ).toEqual([proxy + "#DIRECT"]);
  });

  it("falls back to general HTTPS policy and defaults for plain proxy DNS only in required mode", () => {
    const other = "https://other.example.org/dns-query";
    const settings = {
      ...dns,
      "proxy-server-nameserver": ["223.5.5.5"],
      "nameserver-policy": { [domain]: other },
    };
    const targets = airportDnsTargets(
      settings,
      [domain, "b.example.net"],
      "required",
    );
    expect(targets.get(domain)).toEqual([other + "#DIRECT"]);
    expect(targets.get("b.example.net")).toEqual([endpoint + "#DIRECT"]);
    expect(airportDnsTargets(settings, [domain], "explicit-policy").size).toBe(
      0,
    );
    expect(
      airportDnsTargets(
        {
          ...settings,
          "proxy-server-nameserver-policy": { [domain]: endpoint },
        },
        [domain],
        "required",
      ).get(domain),
    ).toEqual([endpoint + "#DIRECT"]);
    expect(() =>
      airportDnsTargets(
        { ...settings, nameserver: [] },
        ["b.example.net"],
        "required",
      ),
    ).toThrow();
    expect(
      airportDnsTargets(
        {
          "proxy-server-nameserver": [other],
          nameserver: [endpoint],
        },
        [domain],
        "required",
      ).get(domain),
    ).toEqual([endpoint + "#DIRECT", other + "#DIRECT"]);
    expect(
      airportDnsTargets(
        {
          "proxy-server-nameserver-policy": { "*.example.net": other },
          nameserver: [endpoint],
        },
        ["sub." + domain],
        "required",
      ).get("sub." + domain),
    ).toEqual([other + "#DIRECT"]);
  });

  it("rejects insecure, credentialed, local and low-port endpoints before fetching", () => {
    expect(
      dohServers([
        "http://doh.example.org",
        "https://user:pass@doh.example.org/",
        "https://[::1]",
        "https://[fd00::1]",
        "https://127.1",
        "https://169.254.169.254",
        "https://10.0.0.1",
        "https://localhost.",
        endpoint + "#proxy",
        "https://example.org:22/",
      ]),
    ).toEqual([]);
    expect(dohServers([endpoint, endpoint + "#DIRECT"])).toEqual([
      endpoint + "#DIRECT",
    ]);
  });
});

describe("sanitized DNS diagnostics", () => {
  it.each([
    [2, "network"],
    [3, "empty"],
  ] as const)("classifies DNS RCODE %d as %s", async (flags, kind) => {
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(
          new Uint8Array(
            encode({
              id: 0,
              type: "response",
              flags,
              questions: [{ name: domain, type: "A" }],
            }),
          ),
          { headers: { "content-type": "application/dns-message" } },
        ),
    );
    await expect(new WorkerDnsResolver().resolveA(query)).rejects.toMatchObject(
      { kind },
    );
  });
  it.each([
    "timeout",
    "network",
    "empty",
    "no_public_ipv4",
    "budget_exceeded",
    "missing_endpoint",
  ] as const)(
    "reports %s without disclosing resolver or domain data",
    async (kind) => {
      const secret = endpoint + "?token=password";
      const lookup = vi.fn(async () => {
        if (kind === "timeout") throw new DOMException(secret, "TimeoutError");
        if (kind === "network") throw new Error(secret);
        return reply(kind === "empty" ? [] : [A("192.168.1.1")]);
      });
      vi.stubGlobal("fetch", lookup);
      const result = await resolveAirportDns(
        new WorkerDnsResolver({
          maxRequests: kind === "budget_exceeded" ? 0 : 12,
        }),
        "required",
        kind === "missing_endpoint" ? {} : { nameserver: [secret] },
        [domain, domain.toUpperCase()],
      ).catch((e) => e);
      expect(result).toBeInstanceOf(AirportDnsError);
      expect(result).toMatchObject({ kind, totalDomains: 1, failedDomains: 1 });
      expect(String(result) + JSON.stringify(result)).not.toMatch(
        /example|192\.168|https:|token|password/,
      );
      if (kind === "budget_exceeded" || kind === "missing_endpoint")
        expect(lookup).not.toHaveBeenCalled();
    },
  );

  it("counts failures across all batches and strips third-party resolver errors", async () => {
    const resolveA = vi.fn(async ({ domain }: { domain: string }) => {
      if (domain.startsWith("b."))
        return {
          domain,
          ip: "1.1.1.1",
          resolvedAt: new Date().toISOString(),
          ttl: 60,
          endpointHash: "abc",
        };
      throw new Error("password@" + domain);
    });
    const result = await resolveAirportDns({ resolveA }, "required", dns, [
      domain,
      "b.example.org",
      "c.example.org",
    ]).catch((e) => e);
    expect(result).toMatchObject({
      kind: "network",
      totalDomains: 3,
      failedDomains: 2,
    });
    expect(resolveA).toHaveBeenCalledTimes(3);
    expect(String(result) + JSON.stringify(result)).not.toMatch(
      /password|example/,
    );
  });
});

describe("one bounded resolver per update", () => {
  it("subtracts Age from the smallest chain TTL and only returns a reachable public A", async () => {
    const alias = "alias.example.net";
    const lookup = vi.fn(async () =>
      reply(
        [
          A("1.1.1.1", 1, "unrelated.example.org"),
          { type: "CNAME", name: domain, data: alias, ttl: 40 },
          A("10.0.0.1", 60, alias),
          A("8.8.8.8", 60, alias),
        ],
        11,
      ),
    );
    vi.stubGlobal("fetch", lookup);
    const resolver = new WorkerDnsResolver();
    const [a, b] = await Promise.all([
      resolver.resolveA(query),
      resolveAirportDns(resolver, "required", dns, [domain]),
    ]);
    expect(a).toMatchObject({ domain, ip: "8.8.8.8", ttl: 29 });
    expect(b).toEqual([a]);
    expect(a.endpointHash).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(a)).not.toContain(endpoint);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(isFreshDnsRecord(a, Date.parse(a.resolvedAt) + 29000)).toBe(false);
  });

  it("preserves a valid previous IP on rotation, skips TTL-zero cache, prefers fresh shared answers", async () => {
    const lookup = vi
      .fn()
      .mockResolvedValueOnce(reply([A("1.1.1.1")]))
      .mockResolvedValueOnce(reply([A("8.8.8.8"), A("1.1.1.1")], 60))
      .mockResolvedValueOnce(reply([A("8.8.8.8")]));
    vi.stubGlobal("fetch", lookup);
    const first = await new WorkerDnsResolver().resolveA(query);
    expect(
      await new WorkerDnsResolver().resolveA({ ...query, previous: first }),
    ).toEqual(first);
    const second = await new WorkerDnsResolver().resolveA({
      ...query,
      previous: first,
      force: true,
    });
    expect(second).toMatchObject({ ip: "1.1.1.1", ttl: 0 });
    const shared = new WorkerDnsResolver();
    const third = await shared.resolveA({ ...query, previous: second });
    expect(third.ip).toBe("8.8.8.8");
    expect(await shared.resolveA({ ...query, previous: first })).toEqual(third);
    expect(lookup).toHaveBeenCalledTimes(3);
  });

  it("does not reuse results across a change of endpoint", async () => {
    const lookup = vi.fn(async () => reply([A("8.8.8.8")]));
    vi.stubGlobal("fetch", lookup);
    const resolver = new WorkerDnsResolver();
    const previous = await resolver.resolveA(query);
    const result = await resolver.resolveA({
      ...query,
      previous,
      endpoints: ["https://another.example.net/"],
    });
    expect(result.endpointHash).not.toBe(previous.endpointHash);
    expect(lookup).toHaveBeenCalledTimes(2);
  });

  it("shares rejected results, drops loops, mismatched questions and overlong packets", async () => {
    const lookup = vi
      .fn()
      .mockResolvedValueOnce(
        reply([{ type: "CNAME", name: domain, data: domain, ttl: 20 }]),
      )
      .mockResolvedValueOnce(reply([A("1.1.1.1")], 0, "bad.example.org"))
      .mockResolvedValueOnce(
        new Response(new Uint8Array(65536), {
          headers: { "Content-Type": "application/dns-message" },
        }),
      );
    vi.stubGlobal("fetch", lookup);
    const resolver = new WorkerDnsResolver();
    const request = {
      ...query,
      endpoints: [endpoint, endpoint + "2", endpoint + "3"],
    };
    await expect(resolver.resolveA(request)).rejects.toThrow(/IPv4/);
    await expect(resolver.resolveA(request)).rejects.toThrow(/IPv4/);
    expect(lookup).toHaveBeenCalledTimes(3);
  });

  it.each([
    [undefined, 12],
    [100, 24],
  ])(
    "caps external requests and concurrent lookups for maxRequests=%s",
    async (maxRequests, count) => {
      let active = 0,
        peak = 0;
      const lookup = vi.fn(async (_url: URL, init: RequestInit) => {
        active++;
        peak = Math.max(peak, active);
        const host = decode(Buffer.from(init.body as Uint8Array)).questions![0]!
          .name;
        await new Promise((r) => setTimeout(r, 1));
        active--;
        return reply([A("1.1.1.1", 60, host)], 0, host);
      });
      vi.stubGlobal("fetch", lookup);
      const resolver = new WorkerDnsResolver({ maxRequests });
      const tasks = Array.from({ length: count + 1 }, (_, i) =>
        resolver.resolveA({ ...query, domain: i + "." + domain }),
      );
      const results = await Promise.allSettled(tasks);
      expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
      expect(lookup).toHaveBeenCalledTimes(count);
      expect(peak).toBe(2);
    },
  );

  it("enforces the 15-second task deadline across retries", async () => {
    const now = vi.spyOn(Date, "now");
    const start = Date.now();
    const lookup = vi.fn(async () => {
      now.mockReturnValue(start + 16000);
      return new Response(null, { status: 503 });
    });
    vi.stubGlobal("fetch", lookup);
    await expect(
      new WorkerDnsResolver().resolveA({
        ...query,
        endpoints: [endpoint, endpoint + "2"],
      }),
    ).rejects.toThrow(/预算/);
    expect(lookup).toHaveBeenCalledTimes(1);
  });
});
