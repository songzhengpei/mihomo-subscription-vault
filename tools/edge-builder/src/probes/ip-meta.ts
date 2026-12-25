import { createHash } from "node:crypto";
import type { IpMetaFacts, ProbeObservation } from "../planner";
import { normalizeCountryCode } from "../policy";
import {
  DESKTOP_BROWSER_USER_AGENT,
  ProbeRequestError,
  probeHttpRequest,
  throwIfAborted,
  type ProbeHttpClient,
} from "./http";

export const DEFAULT_IP_META_ENDPOINTS = Object.freeze({
  ipapi: "https://api.ipapi.is/",
  ipinfo: "https://ipinfo.io/json",
  cloudflareTrace: "https://www.cloudflare.com/cdn-cgi/trace",
});

export type IpMetaSource = "ipapi.is" | "ipinfo.io" | "cloudflare-trace";

export interface IpMetaEndpoints {
  ipapi?: string;
  ipinfo?: string;
  cloudflareTrace?: string;
}

export interface IpMetaProbeOptions {
  /** All three can be overridden for local-only tests or a controlled run. */
  endpoints?: IpMetaEndpoints;
  timeoutMs?: number;
  signal?: AbortSignal;
  httpClient?: ProbeHttpClient;
  proxyUrl?: string;
}

export const EGRESS_FINGERPRINT_HEX_LENGTH = 16;

/** Truncated SHA-256 only; the plaintext IP is never returned or persisted. */
export function fingerprintEgressIp(ip: string): string {
  return createHash("sha256")
    .update(`edge-builder:egress-ip:v1\n${ip.trim()}`)
    .digest("hex")
    .slice(0, EGRESS_FINGERPRINT_HEX_LENGTH);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null;
}

function booleanOrNull(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function scoreOrNull(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) && value >= 0 ? value : null;
  }
  if (typeof value === "string" && value.trim().length > 0) {
    // api.ipapi.is returns labeled strings such as "0.0012 (Low)".
    const leadingNumber = /^\s*(\d+(?:\.\d+)?)/.exec(value)?.[1];
    if (leadingNumber === undefined) return null;
    const parsed = Number(leadingNumber);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
  }
  return null;
}

function hostingFromType(value: unknown): boolean | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  if (normalized === "hosting") return true;
  if (normalized === "isp") return false;
  return null;
}

interface ParsedSource {
  ip: string;
  country: string;
  hosting: boolean | null;
  abuserScore: number | null;
}

function parseIpapi(body: string): ParsedSource | null {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return null;
  }
  if (!isRecord(value)) return null;
  const ip = text(value.ip);
  const location = isRecord(value.location) ? value.location : undefined;
  const rawCountry =
    location?.country_code ??
    location?.countryCode ??
    value.country_code ??
    value.countryCode;
  const country =
    typeof rawCountry === "string" ? normalizeCountryCode(rawCountry) : null;
  if (!ip || !country) return null;
  const hosting =
    booleanOrNull(value.is_datacenter) ??
    booleanOrNull(value.is_hosting) ??
    booleanOrNull(value.hosting) ??
    hostingFromType(isRecord(value.company) ? value.company.type : undefined) ??
    hostingFromType(isRecord(value.asn) ? value.asn.type : undefined);
  // api.ipapi.is exposes scores on company/asn in the real response. Older or
  // alternate payloads may have a top-level score, so keep that as fallback.
  const abuserScore =
    scoreOrNull(
      isRecord(value.company) ? value.company.abuser_score : undefined,
    ) ??
    scoreOrNull(isRecord(value.asn) ? value.asn.abuser_score : undefined) ??
    scoreOrNull(value.abuser_score ?? value.abuserScore);
  return { ip, country, hosting, abuserScore };
}

function parseIpinfo(body: string): ParsedSource | null {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return null;
  }
  if (!isRecord(value)) return null;
  const ip = text(value.ip);
  const country =
    typeof value.country === "string"
      ? normalizeCountryCode(value.country)
      : null;
  if (!ip || !country) return null;
  return {
    ip,
    country,
    hosting: booleanOrNull(value.hosting),
    abuserScore: scoreOrNull(value.abuser_score ?? value.abuserScore),
  };
}

function parseCloudflareTrace(body: string): ParsedSource | null {
  const values = new Map<string, string>();
  for (const line of body.split(/\r?\n/)) {
    const separator = line.indexOf("=");
    if (separator <= 0) continue;
    values.set(
      line.slice(0, separator).trim(),
      line.slice(separator + 1).trim(),
    );
  }
  const ip = text(values.get("ip"));
  const country =
    typeof values.get("loc") === "string"
      ? normalizeCountryCode(values.get("loc") ?? "")
      : null;
  if (!ip || !country) return null;
  return { ip, country, hosting: null, abuserScore: null };
}

type AttemptFailure =
  "timeout" | "aborted" | "network" | "http-error" | "invalid-response";

interface Attempt {
  source: IpMetaSource;
  status?: number;
  failure?: AttemptFailure;
}

function requestFailure(error: unknown): AttemptFailure {
  if (error instanceof ProbeRequestError) {
    if (error.code === "TIMEOUT") return "timeout";
    if (error.code === "ABORTED") return "aborted";
    return "network";
  }
  return "network";
}

function primaryFailureCode(attempt: Attempt | undefined): string | undefined {
  if (!attempt || !attempt.failure) return undefined;
  if (attempt.failure === "http-error" && typeof attempt.status === "number") {
    return `http-${attempt.status}`;
  }
  return attempt.failure;
}

function factsFor(
  parsed: ParsedSource,
  source: IpMetaSource,
  degraded: boolean,
  primaryFailure?: string,
): IpMetaFacts {
  return {
    country: parsed.country,
    egressFingerprint: fingerprintEgressIp(parsed.ip),
    hosting: parsed.hosting,
    abuserScore: parsed.abuserScore,
    source,
    degraded,
    ...(primaryFailure ? { primaryFailure } : {}),
  };
}

/**
 * Three-level fallback: ipapi.is -> ipinfo.io/json -> Cloudflare trace.
 * A valid primary response is terminal. Any 429/timeout/HTTP/network/schema
 * failure advances to the next source; all three failing is UNKNOWN.
 */
export async function probeIpMeta(
  options: IpMetaProbeOptions = {},
): Promise<ProbeObservation<IpMetaFacts>> {
  throwIfAborted(options.signal);
  const client = options.httpClient ?? probeHttpRequest;
  const endpoints = { ...DEFAULT_IP_META_ENDPOINTS, ...options.endpoints };
  const timeoutMs = options.timeoutMs ?? 5000;
  const attempts: Attempt[] = [];

  const trySource = async (
    source: IpMetaSource,
    url: string,
    parse: (body: string) => ParsedSource | null,
    degraded: boolean,
    maxBytes: number,
  ): Promise<ProbeObservation<IpMetaFacts> | null> => {
    let response;
    try {
      response = await client({
        url,
        method: "GET",
        timeoutMs,
        signal: options.signal,
        proxyUrl: options.proxyUrl,
        maxBytes,
        headers: {
          Accept: "application/json,text/plain;q=0.9,*/*;q=0.1",
          "User-Agent": DESKTOP_BROWSER_USER_AGENT,
        },
      });
    } catch (error) {
      const failure = requestFailure(error);
      if (options.signal?.aborted || failure === "aborted") throw error;
      attempts.push({ source, failure });
      return null;
    }
    attempts.push({ source, status: response.status });
    if (response.status < 200 || response.status >= 300) {
      attempts[attempts.length - 1]!.failure = "http-error";
      return null;
    }
    const parsed = parse(response.body.toString("utf8"));
    if (!parsed) {
      attempts[attempts.length - 1]!.failure = "invalid-response";
      return null;
    }
    const primaryFailure = degraded
      ? primaryFailureCode(attempts[0])
      : undefined;
    return {
      state: "PASS",
      facts: factsFor(parsed, source, degraded, primaryFailure),
      evidence: { attempts: structuredClone(attempts) },
    };
  };

  const primary = await trySource(
    "ipapi.is",
    endpoints.ipapi,
    parseIpapi,
    false,
    256 * 1024,
  );
  if (primary) return primary;

  const backupOne = await trySource(
    "ipinfo.io",
    endpoints.ipinfo,
    parseIpinfo,
    true,
    64 * 1024,
  );
  if (backupOne) return backupOne;

  const backupTwo = await trySource(
    "cloudflare-trace",
    endpoints.cloudflareTrace,
    parseCloudflareTrace,
    true,
    16 * 1024,
  );
  if (backupTwo) return backupTwo;

  const primaryFailure = primaryFailureCode(attempts[0]);
  return {
    state: "UNKNOWN",
    facts: {
      country: null,
      egressFingerprint: null,
      hosting: null,
      abuserScore: null,
      source: "unavailable",
      degraded: true,
      ...(primaryFailure ? { primaryFailure } : {}),
    },
    evidence: { attempts: structuredClone(attempts) },
  };
}
