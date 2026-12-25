import { Buffer } from "node:buffer";
import { isIP } from "node:net";
import { decode, encode } from "dns-packet";
import { isReservedAddress, validateUrl } from "../security/ssrf.ts";
import type { DnsDiagnostics, DnsMode, Env, FetchMode } from "../types.ts";
import { sha256Hex, readNetworkSettings } from "./storage.ts";

export type DnsResolutionMode = "off" | "required" | "explicit-policy";

export function dnsResolutionMode(slug: string, dnsMode?: DnsMode): DnsMode {
  return dnsMode ?? (slug === "imm" ? "required" : "off");
}

export interface ResolvedDnsRecord {
  domain: string;
  ip: string;
  ttl: number;
  resolvedAt: string;
  endpointHash: string;
}

export interface AirportDnsQuery {
  domain: string;
  endpoints: string[];
  preferred?: string[];
  previous?: ResolvedDnsRecord;
  force?: boolean;
}

// An alternate resolver (e.g. a private relay) can implement this per-task API.
export interface AirportDnsResolver {
  resolveA(query: AirportDnsQuery): Promise<ResolvedDnsRecord>;
}

const hardLimit = 24;
type Failure = DnsDiagnostics["kind"];
type DomainCounts = Pick<DnsDiagnostics, "totalDomains" | "failedDomains">;
const unavailable = "专用 DNS 未返回可用的 IPv4 地址";
const messages: Record<Failure, string> = {
  budget_exceeded: "专用 DNS 查询超过任务预算",
  missing_endpoint: "上游缺少可用于节点解析的专用 HTTPS DNS",
  timeout: "专用 DNS 查询 IPv4 地址超时",
  network: unavailable,
  empty: unavailable,
  no_public_ipv4: unavailable,
};

export function isDnsFailure(value: unknown): value is Failure {
  return typeof value === "string" && Object.hasOwn(messages, value);
}

export class AirportDnsError extends Error {
  readonly kind: Failure;
  readonly totalDomains?: number;
  readonly failedDomains?: number;
  constructor(reason: string, counts: DomainCounts = {}) {
    // Never forward an arbitrary message from a transport or DNS server.
    const kind = isDnsFailure(reason) ? reason : "network";
    super(messages[kind]);
    this.kind = kind;
    const { totalDomains, failedDomains } = counts;
    if (
      totalDomains !== undefined &&
      Number.isSafeInteger(totalDomains) &&
      totalDomains >= 0
    )
      this.totalDomains = totalDomains;
    if (
      failedDomains !== undefined &&
      Number.isSafeInteger(failedDomains) &&
      failedDomains >= 0
    )
      this.failedDomains = failedDomains;
  }
}

function record(input: unknown): Record<string, unknown> {
  return input && typeof input === "object" && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : {};
}

export function hostname(input: unknown): string | undefined {
  if (typeof input !== "string") return;
  const host = input.toLowerCase().replace(/\.$/, "");
  if (
    host.length <= 253 &&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(
      host,
    ) &&
    !isIP(host)
  )
    return host;
}

export function dohServers(input: unknown): string[] {
  const values = Array.isArray(input) ? input : [input];
  const endpoints = new Set<string>();
  for (const value of values) {
    if (
      typeof value !== "string" ||
      !value.startsWith("https://") ||
      !validateUrl(value).valid
    )
      continue;
    const url = new URL(value);
    if (url.username || url.password || (url.port && Number(url.port) < 1024))
      continue;
    const host = url.hostname.replace(/\.$/, "");
    if (isReservedAddress(host) || host.endsWith(".localhost")) continue;
    if (!hostname(host) && !isIP(host.replace(/^\[|\]$/g, ""))) continue;
    if (url.hash && url.hash !== "#DIRECT") continue;
    url.hash = "#DIRECT";
    endpoints.add(url.href);
    if (endpoints.size === hardLimit) break;
  }
  return [...endpoints];
}

export function dnsPolicyValue(
  policy: unknown,
  host: string,
  allowMultiLevelStar = false,
): unknown {
  const name = hostname(host);
  if (!name) return;
  let best = -1,
    value: unknown;
  for (const [key, candidate] of Object.entries(record(policy))) {
    if (hostname(key) === name) return candidate;
    const prefix = key.match(/^[+*]?\./)?.[0];
    if (!prefix) continue;
    const suffix = hostname(key.slice(prefix.length));
    if (!suffix) continue;
    const subdomain = name.endsWith("." + suffix);
    if (!subdomain && !(prefix === "+." && name === suffix)) continue;
    const multiLevelStar =
      prefix === "*." && name.slice(0, -suffix.length - 1).includes(".");
    if (multiLevelStar && !allowMultiLevelStar) continue;
    // Longest suffix first. On ties prefer a single level, then descendants only.
    const rank = multiLevelStar
      ? suffix.length
      : suffix.length * 4 + (prefix === "*." ? 3 : prefix === "." ? 2 : 1);
    if (rank > best) {
      best = rank;
      value = candidate;
    }
  }
  return value;
}

export function airportDnsTargets(
  input: unknown,
  domains: string[],
  mode: DnsResolutionMode,
): Map<string, string[]> {
  const targets = new Map<string, string[]>();
  if (mode === "off") return targets;
  const dns = record(input);
  const proxy = dns["proxy-server-nameserver"];
  const useProxy = Array.isArray(proxy) ? proxy.length > 0 : !!proxy;
  const policy =
    dns[useProxy ? "proxy-server-nameserver-policy" : "nameserver-policy"];
  const proxyDoh = dohServers(proxy);
  const generalDoh = dohServers(dns.nameserver);
  const defaults = useProxy ? proxyDoh : generalDoh;
  const seen = new Set<string>();
  let missing = 0;
  for (const domain of domains) {
    if (isIP(domain.replace(/^\[|\]$/g, ""))) continue;
    const target = hostname(domain);
    if (!target) throw new AirportDnsError("no_public_ipv4");
    if (seen.has(target)) continue;
    seen.add(target);
    let endpoints: string[];
    if (mode === "required") {
      // Match historical imm-main-sync compatibility: check proxy policy then
      // general policy, and fall back to nameserver DoH ahead of public proxy DNS.
      const proxyOverride = dnsPolicyValue(
        dns["proxy-server-nameserver-policy"],
        target,
        true,
      );
      const generalOverride = dnsPolicyValue(
        dns["nameserver-policy"],
        target,
        true,
      );
      const override =
        proxyOverride !== undefined ? proxyOverride : generalOverride;
      if (override !== undefined) {
        endpoints = dohServers(override);
        if (!endpoints.length && generalOverride !== undefined) {
          endpoints = dohServers(generalOverride);
        }
      } else {
        endpoints = [...new Set([...generalDoh, ...proxyDoh])];
      }
      if (!endpoints.length) {
        endpoints = [...new Set([...generalDoh, ...proxyDoh])];
      }
    } else {
      const override = dnsPolicyValue(policy, target);
      if (override === undefined && mode === "explicit-policy") continue;
      endpoints = override === undefined ? defaults : dohServers(override);
    }
    if (!endpoints.length) missing++;
    if (targets.size >= hardLimit) throw new AirportDnsError("budget_exceeded");
    targets.set(target, endpoints);
  }
  if (missing)
    throw new AirportDnsError("missing_endpoint", {
      totalDomains: targets.size,
      failedDomains: missing,
    });
  return targets;
}

function publicIPv4(ip: string) {
  return isIP(ip) === 4 && !isReservedAddress(ip);
}

export function isValidDnsRecord(entry: ResolvedDnsRecord): boolean {
  return (
    Number.isFinite(Date.parse(entry.resolvedAt)) &&
    Number.isSafeInteger(entry.ttl) &&
    entry.ttl >= 0 &&
    entry.ttl <= 0x7fffffff &&
    publicIPv4(entry.ip)
  );
}

// TTL governs reuse between builds. An uncached answer can still be used
// by every consumer of the current task, even when its TTL is zero.
export function isFreshDnsRecord(
  entry: ResolvedDnsRecord,
  now = Date.now(),
): boolean {
  const age = now - Date.parse(entry.resolvedAt);
  return isValidDnsRecord(entry) && age >= 0 && age < entry.ttl * 1000;
}

async function readDnsResponse(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) throw new AirportDnsError("empty");
  const bytes = Buffer.alloc(65535);
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        if (!length) throw new AirportDnsError("empty");
        return decode(bytes.subarray(0, length));
      }
      if (value.length > bytes.length - length) {
        await reader.cancel();
        throw new AirportDnsError("network");
      }
      bytes.set(value, length);
      length += value.length;
    }
  } finally {
    reader.releaseLock();
  }
}

function publicAnswers(
  answer: ReturnType<typeof decode>,
  host: string,
  age: number,
) {
  const question = answer.questions?.[0];
  if (
    answer.id !== 0 ||
    answer.type !== "response" ||
    ((answer.flags ?? 0) & 0x7a00) !== 0 ||
    answer.questions?.length !== 1 ||
    question?.type !== "A" ||
    question.class !== "IN" ||
    hostname(question.name) !== host
  )
    throw new AirportDnsError("network");
  // NXDOMAIN is a valid negative answer. SERVFAIL, REFUSED, etc. are
  // resolver failures and must not be presented as an empty DNS record.
  const rcode = (answer.flags ?? 0) & 0x0f;
  if (rcode) throw new AirportDnsError(rcode === 3 ? "empty" : "network");
  const seen = new Set<string>();
  let name: string | undefined = host;
  let ttl = 0x7fffffff;
  for (let hop = 0; name && hop <= 16; hop++) {
    if (seen.has(name)) return;
    seen.add(name);
    const addresses: string[] = [];
    let alias: string | undefined;
    for (const rr of answer.answers ?? []) {
      if (
        (rr.type !== "A" && rr.type !== "CNAME") ||
        rr.class !== "IN" ||
        hostname(rr.name) !== name
      )
        continue;
      const seconds = rr.ttl ?? 0;
      ttl = Math.min(ttl, seconds > 0x7fffffff ? 0 : seconds);
      if (rr.type === "CNAME") {
        const target = hostname(rr.data);
        if (!target || (alias && alias !== target)) return;
        alias = target;
      } else if (publicIPv4(rr.data)) addresses.push(rr.data);
    }
    if (addresses.length) {
      return { addresses, ttl: Math.max(0, ttl - age) };
    }
    name = alias;
  }
}

type Lookup = Omit<ResolvedDnsRecord, "ip"> & { addresses: string[] };

// One budget spans all subscriptions and transports in a cascade.
export class DnsBudget {
  private active = 0;
  private readonly waiting: (() => void)[] = [];
  private readonly deadline = Date.now() + 15000;
  private remaining: number;
  constructor(limit = hardLimit) {
    this.remaining = Number.isSafeInteger(limit)
      ? Math.min(limit, hardLimit)
      : 12;
  }
  async acquire() {
    if (this.active >= 2)
      await new Promise<void>((ready) => this.waiting.push(ready));
    else this.active++;
  }
  release() {
    const next = this.waiting.shift();
    if (next) next();
    else this.active--;
  }
  get left() {
    return this.deadline - Date.now();
  }
  attempt(endpoints: number) {
    const left = this.left;
    if (this.remaining <= 0 || left <= 0)
      throw new AirportDnsError("budget_exceeded");
    this.remaining--;
    const ms = Math.min(
      left,
      5000,
      Math.max(1500, Math.floor(left / endpoints)),
    );
    return {
      signal: AbortSignal.timeout(ms),
      timeoutMs: Math.max(500, ms - 500),
    };
  }
}

type Routing = {
  mode: FetchMode;
  relay?: Env["UPSTREAM_RELAY"];
  verify?: () => Promise<void>;
};

export function effectiveMode(
  env: Pick<Env, "UPSTREAM_RELAY">,
  slug: string,
  mode?: FetchMode,
): FetchMode {
  return mode ?? (slug === "imm" && env.UPSTREAM_RELAY ? "relay" : "auto");
}

export function createDnsResolver(
  env: Env,
  slug: string,
  mode: FetchMode,
  budget = new DnsBudget(),
  verify?: () => Promise<void>,
): AirportDnsResolver {
  return new WorkerDnsResolver({
    budget,
    routing: {
      mode,
      relay: env.UPSTREAM_RELAY,
      verify: async () => {
        await verify?.();
        const current = await readNetworkSettings(
          env.SUBSCRIPTION_BUCKET,
          slug,
        );
        if (
          current.corrupted ||
          (mode !== "relay" &&
            effectiveMode(env, slug, current.fetchMode) !== mode)
        )
          throw new AirportDnsError("network");
      },
    },
  });
}

async function relayDnsTransport(
  relay: NonNullable<Env["UPSTREAM_RELAY"]>,
  url: URL,
  payload: Uint8Array,
  signal: AbortSignal,
  timeoutMs: number,
) {
  const response = await relay.fetch("http://upstream-relay.internal/doh", {
    method: "POST",
    signal,
    redirect: "manual",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      url: url.href,
      query: Buffer.from(payload).toString("base64"),
      timeoutMs,
    }),
  });
  const error = response.headers.get("x-vault-relay-error");
  if (error !== null || response.headers.get("x-vault-relay") !== "1") {
    await response.body?.cancel();
    throw new AirportDnsError(error === "TIMEOUT" ? "timeout" : "network");
  }
  return response;
}

// Per-subscription cache. Managed and SR consumers share successes and failures.
export class WorkerDnsResolver implements AirportDnsResolver {
  private readonly pending = new Map<string, Promise<Lookup>>();
  private readonly endpointHashes = new Map<string, Promise<string>>();
  // Shared by all concurrent domains for this subscription in one job.
  private stopped = false;
  private readonly budget: DnsBudget;
  private readonly routing: Routing;
  constructor({
    maxRequests = 12,
    budget = new DnsBudget(maxRequests),
    routing = { mode: "direct" },
  }: { maxRequests?: number; budget?: DnsBudget; routing?: Routing } = {}) {
    this.budget = budget;
    this.routing = routing;
  }
  async resolveA(query: AirportDnsQuery): Promise<ResolvedDnsRecord> {
    const domain = hostname(query.domain);
    if (!domain) throw new AirportDnsError("no_public_ipv4");
    const endpoints = dohServers(query.endpoints);
    if (!endpoints.length) throw new AirportDnsError("missing_endpoint");
    const previous =
      query.previous?.domain === domain ? query.previous : undefined;
    const options = await Promise.all(
      endpoints.map(async (url) => {
        let digest = this.endpointHashes.get(url);
        if (!digest) {
          digest = sha256Hex(url);
          this.endpointHashes.set(url, digest);
        }
        return { url, hash: await digest };
      }),
    );
    const key = [domain, ...options.map((entry) => entry.hash)].join(":");
    let lookup = this.pending.get(key);
    if (!lookup) {
      if (
        !query.force &&
        previous &&
        isFreshDnsRecord(previous) &&
        options.some((e) => e.hash === previous.endpointHash)
      )
        return previous;
      if (this.pending.size >= hardLimit)
        throw new AirportDnsError("budget_exceeded");
      const preferred = new Set(query.preferred);
      options.sort(
        (a, b) => Number(preferred.has(b.hash)) - Number(preferred.has(a.hash)),
      );
      lookup = this.lookup(domain, options);
      this.pending.set(key, lookup);
    }
    const { addresses, ...record } = await lookup;
    const ip =
      previous && addresses.includes(previous.ip) ? previous.ip : addresses[0]!;
    return { ...record, ip };
  }

  private async lookup(
    domain: string,
    options: { url: string; hash: string }[],
  ): Promise<Lookup> {
    await this.budget.acquire();
    try {
      const payload = encode({
        type: "query",
        id: 0,
        flags: 256,
        questions: [{ name: domain, type: "A" }],
      });
      let failure: Failure = "network";
      for (const [index, endpoint] of options.entries()) {
        let signal: AbortSignal | undefined;
        let checkingPolicy = false;
        try {
          const url = new URL(endpoint.url);
          url.hash = "";
          const { mode, relay, verify } = this.routing;
          const attempt = async (useRelay: boolean) => {
            if (useRelay && !relay) throw new AirportDnsError("network");
            checkingPolicy = true;
            await verify?.();
            checkingPolicy = false;
            if (this.stopped) throw new AirportDnsError("network");
            const timing = this.budget.attempt(options.length - index);
            signal = timing.signal;
            if (useRelay)
              return relayDnsTransport(
                relay!,
                url,
                payload,
                signal,
                timing.timeoutMs,
              );
            return fetch(url, {
              method: "POST",
              headers: {
                "Content-Type": "application/dns-message",
                Accept: "application/dns-message",
              },
              body: new Uint8Array(payload),
              redirect: "manual",
              signal,
            });
          };
          let response = await attempt(mode === "relay");
          if (response.status === 403 && mode === "auto" && relay) {
            await response.body?.cancel();
            response = await attempt(true);
          }
          if (
            response.status !== 200 ||
            response.headers.has("content-range") ||
            response.headers
              .get("content-type")
              ?.split(";")[0]
              ?.trim()
              .toLowerCase() !== "application/dns-message"
          ) {
            if (response.status === 401 || response.status === 429)
              this.stopped = true;
            await response.body?.cancel();
            failure =
              response.status === 408 || response.status === 504
                ? "timeout"
                : "network";
            if (response.status === 401 || response.status === 429) break;
            continue;
          }
          const age = response.headers.get("Age") ?? "0";
          const packet = await readDnsResponse(response);
          const result = publicAnswers(
            packet,
            domain,
            /^\d+$/.test(age) ? Number(age) : Infinity,
          );
          if (result && this.budget.left > 0) {
            return {
              ...result,
              domain,
              endpointHash: endpoint.hash,
              resolvedAt: new Date().toISOString(),
            };
          }
          failure = result
            ? "budget_exceeded"
            : packet.answers?.length
              ? "no_public_ipv4"
              : "empty";
        } catch (error) {
          if (checkingPolicy || this.stopped)
            throw new AirportDnsError("network");
          if (
            error instanceof AirportDnsError &&
            error.kind === "budget_exceeded"
          )
            throw error;
          // Never expose fetch/decode diagnostics, which may include credentials.
          failure =
            signal?.aborted ||
            (error instanceof Error &&
              (error.name === "TimeoutError" || error.name === "AbortError"))
              ? "timeout"
              : error instanceof AirportDnsError
                ? error.kind
                : "network";
        }
      }
      throw new AirportDnsError(
        this.budget.left <= 0 ? "budget_exceeded" : failure,
      );
    } finally {
      this.budget.release();
    }
  }
}

export async function resolveDnsTargets(
  resolver: AirportDnsResolver,
  targets: Map<string, string[]>,
  preferred: string[] = [],
  previous: ResolvedDnsRecord[] = [],
  force = false,
): Promise<ResolvedDnsRecord[]> {
  const entries = [...targets];
  const records: ResolvedDnsRecord[] = [];
  let kind: Failure | undefined;
  // WorkerDnsResolver already limits active lookups across the entire job.
  const results = await Promise.allSettled(
    entries.map(([domain, endpoints]) =>
      resolver.resolveA({
        domain,
        endpoints,
        preferred,
        previous: previous.find((e) => e.domain === domain),
        force,
      }),
    ),
  );
  for (const result of results) {
    if (result.status === "fulfilled") records.push(result.value);
    else {
      const failure =
        result.reason instanceof AirportDnsError
          ? result.reason.kind
          : "network";
      // Do not misdiagnose a partial outage or exhausted budget as stale DNS.
      if (
        !kind ||
        kind === "empty" ||
        kind === "no_public_ipv4" ||
        failure === "budget_exceeded"
      )
        kind = failure;
    }
  }
  if (kind)
    throw new AirportDnsError(kind, {
      totalDomains: entries.length,
      failedDomains: entries.length - records.length,
    });
  return records;
}

export async function resolveAirportDns(
  resolver: AirportDnsResolver,
  mode: DnsResolutionMode,
  dns: unknown,
  domains: string[],
  previous: ResolvedDnsRecord[] = [],
  force = false,
): Promise<ResolvedDnsRecord[]> {
  return resolveDnsTargets(
    resolver,
    airportDnsTargets(dns, domains, mode),
    [],
    previous,
    force,
  );
}
