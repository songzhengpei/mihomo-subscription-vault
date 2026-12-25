import { DEFAULT_EXCLUDED_REGIONS, normalizeCountryCode } from "../policy";
import type {
  IpMetaFacts,
  ObservationState,
  ProbeObservation,
} from "../planner";
import {
  DESKTOP_BROWSER_USER_AGENT,
  ProbeRequestError,
  extractNodeErrorCode,
  isAbortError,
  probeHttpRequest,
  throwIfAborted,
  type ProbeHttpClient,
} from "./http";
import { probeIpMeta, type IpMetaEndpoints } from "./ip-meta";

export const DEFAULT_GOOGLE_SEARCH_URL =
  "https://www.google.com/search?q=1&hl=en&gbv=1";
export const DEFAULT_GEMINI_URL = "https://gemini.google.com/app";
export const DEFAULT_CHATGPT_URL = "https://chatgpt.com/";
export const AI_READ_LIMIT_BYTES = 32 * 1024;

export interface AiPurityEndpoints {
  ipMeta?: IpMetaEndpoints;
  google?: string;
  gemini?: string;
  chatgpt?: string;
}

export interface AiPurityProbeOptions {
  endpoints?: AiPurityEndpoints;
  timeoutMs?: number;
  signal?: AbortSignal;
  httpClient?: ProbeHttpClient;
  proxyUrl?: string;
  /** Claude is always skipped (zero requests); only ChatGPT can be toggled. */
  chatgptEnabled?: boolean;
  blockedCountries?: readonly string[];
  /** Valid, non-expired cache entries; reused steps are not requested again. */
  cachedObservations?: AiPurityCachedObservations;
}

export type AiPurityCachedObservations = Partial<
  Pick<AiPurityResult, "ipMeta" | "google" | "gemini" | "chatgpt">
>;

export type AiStepFacts = {
  status?: number;
  reason: string;
  errorCode?: string;
} & Record<string, unknown>;

export interface AiPurityFacts {
  country: string | null;
  egressFingerprint: string | null;
  reason: string;
  blockedAt?: "ip-meta" | "ip-meta-country" | "google" | "gemini" | "chatgpt";
  degradedIpMeta: boolean;
}

export interface AiPurityResult {
  state: ObservationState;
  facts: AiPurityFacts;
  ipMeta: ProbeObservation<IpMetaFacts>;
  google: ProbeObservation<AiStepFacts>;
  gemini: ProbeObservation<AiStepFacts>;
  chatgpt: ProbeObservation<AiStepFacts>;
  /** Diagnostic only. It is not one of PlannerObservations' ProbeIds. */
  claude: ProbeObservation<{ enabled: false; requests: 0 }>;
}

const SKIPPED_CLAUDE: ProbeObservation<{ enabled: false; requests: 0 }> = {
  state: "SKIPPED",
  facts: { enabled: false, requests: 0 },
};

function skipped(
  reason: string,
  status?: number,
): ProbeObservation<AiStepFacts> {
  return {
    state: "SKIPPED",
    facts: status === undefined ? { reason } : { status, reason },
  };
}

function headerValue(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string {
  const value = headers[name.toLowerCase()];
  if (Array.isArray(value)) return value.join(", ");
  return value ?? "";
}

function isBlockingHttpStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

function textOrNull(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

// ---------------------------------------------------------------------------
// Google /sorry, 429 and 送中/送港
// ---------------------------------------------------------------------------

const GOOGLE_BODY_BLOCKERS: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /\/sorry\/index|\/sorry(?:\?|#|\/|$)/i, reason: "sorry-page" },
  { pattern: /unusual traffic|异常流量/i, reason: "unusual-traffic" },
  { pattern: /送中|送港/, reason: "sent-to-cn-hk" },
  { pattern: /g-recaptcha|recaptcha\/api/i, reason: "captcha" },
];
function googleBlockReasonFromBody(text: string): string | null {
  for (const blocker of GOOGLE_BODY_BLOCKERS) {
    if (blocker.pattern.test(text)) return blocker.reason;
  }
  return null;
}

function googleRedirectReason(location: string): string | null {
  if (!location) return null;
  try {
    const url = new URL(location, "https://www.google.com");
    const decoded = decodeURIComponent(
      `${url.hostname}${url.pathname}${url.search}`,
    );
    if (/\/sorry(?:\/|$)/i.test(url.pathname)) return "sorry-redirect";
    if (/(?:^|\.)google\.(?:com\.(?:hk|cn)|cn)$/i.test(url.hostname)) {
      return "sent-to-cn-hk";
    }
    if (/[?&](?:gl|hl)=(?:cn|hk)(?:&|$)/i.test(decoded)) {
      return "sent-to-cn-hk";
    }
    if (/送中|送港/.test(decoded)) return "sent-to-cn-hk";
  } catch {
    if (/\/sorry/i.test(location)) return "sorry-redirect";
  }
  return null;
}

export async function probeGoogle(
  options: Omit<
    AiPurityProbeOptions,
    "endpoints" | "chatgptEnabled" | "blockedCountries"
  > & {
    url?: string;
  } = {},
): Promise<ProbeObservation<AiStepFacts>> {
  throwIfAborted(options.signal);
  const client = options.httpClient ?? probeHttpRequest;
  try {
    const response = await client({
      url: options.url ?? DEFAULT_GOOGLE_SEARCH_URL,
      method: "GET",
      headers: {
        Accept: "text/html,application/xhtml+xml",
        "Accept-Language": "en-US,en;q=0.9",
        "User-Agent": DESKTOP_BROWSER_USER_AGENT,
        Cookie: "SOCS=CAI",
      },
      timeoutMs: options.timeoutMs ?? 5000,
      signal: options.signal,
      proxyUrl: options.proxyUrl,
      maxBytes: AI_READ_LIMIT_BYTES,
      stopWhen: (body) =>
        googleBlockReasonFromBody(body.toString("utf8")) !== null,
    });
    const status = response.status;
    const location = headerValue(response.headers, "location");
    if (status >= 300 && status < 400) {
      const reason = googleRedirectReason(location);
      if (reason) return { state: "FAIL", facts: { status, reason } };
      return {
        state: "UNKNOWN",
        facts: { status, reason: "unexpected-redirect" },
      };
    }
    const bodyReason = googleBlockReasonFromBody(
      response.body.toString("utf8"),
    );
    if (bodyReason)
      return { state: "FAIL", facts: { status, reason: bodyReason } };
    if (status === 200)
      return { state: "PASS", facts: { status, reason: "ok" } };
    if (status === 429)
      return { state: "FAIL", facts: { status, reason: "rate-limited" } };
    if (isBlockingHttpStatus(status)) {
      return { state: "UNKNOWN", facts: { status, reason: "http-error" } };
    }
    return { state: "FAIL", facts: { status, reason: `http-${status}` } };
  } catch (error) {
    if (options.signal?.aborted || isAbortError(error)) throw error;
    const errorCode = extractNodeErrorCode(error);
    return {
      state: "UNKNOWN",
      facts: {
        reason:
          error instanceof ProbeRequestError
            ? error.code.toLowerCase()
            : "network",
        ...(errorCode ? { errorCode } : {}),
      },
    };
  }
}

// ---------------------------------------------------------------------------
// Gemini region block (redirect or early page text)
// ---------------------------------------------------------------------------

const GEMINI_BODY_BLOCKER =
  /country[-_ ]not[-_ ]supported|unsupported[-_ ](?:country|region)|not available in (?:your|this) (?:country|region)|isn['’]t available in (?:your|this) (?:country|region)|cannot be used in your country|所在(?:国家|地区)不支持|该地区不支持|不支持您所在/i;
const GEMINI_REDIRECT_BLOCKER =
  /country[-_]not[-_]supported|unsupported[-_ ]?(?:country|region)|region[-_ ]not[-_ ]supported|(?:country|region)[-_ ]not[-_ ]available/i;

function geminiBlockReason(text: string): string | null {
  return GEMINI_BODY_BLOCKER.test(text) ? "region-not-supported" : null;
}

export interface GeminiRedirectVerdict {
  state: "PASS" | "FAIL" | "UNKNOWN";
  reason: string;
}

/**
 * Redirects from /app are not uniformly benign. Only the Google account login
 * and the same-origin /app route are allowlisted; help/FAQ pages and
 * region-unsupported destinations are explicit failures.
 */
export function classifyGeminiRedirect(
  location: string,
): GeminiRedirectVerdict {
  const raw = location.trim();
  if (!raw) return { state: "UNKNOWN", reason: "missing-redirect-location" };
  let url: URL;
  try {
    url = new URL(raw, "https://gemini.google.com");
  } catch {
    return { state: "UNKNOWN", reason: "invalid-redirect-location" };
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  let path: string;
  let hash: string;
  let search: string;
  try {
    path = decodeURIComponent(url.pathname);
    hash = decodeURIComponent(url.hash);
    search = decodeURIComponent(url.search);
  } catch {
    path = url.pathname;
    hash = url.hash;
    search = url.search;
  }
  if (host === "consent.google.com" || host.endsWith(".consent.google.com")) {
    return { state: "UNKNOWN", reason: "consent-wall" };
  }
  if (
    host === "support.google.com" ||
    host.endsWith(".support.google.com") ||
    /(?:^|\/)faq(?:\/|$)/i.test(path)
  ) {
    return { state: "FAIL", reason: "faq-or-support-redirect" };
  }
  if (GEMINI_REDIRECT_BLOCKER.test(`${path}${hash}${search}`)) {
    return { state: "FAIL", reason: "region-not-supported-redirect" };
  }
  if (host === "accounts.google.com") {
    return { state: "PASS", reason: "whitelisted-accounts-redirect" };
  }
  if (host === "gemini.google.com" && (path === "/app" || path === "/app/")) {
    return { state: "PASS", reason: "whitelisted-same-domain-app-redirect" };
  }
  return { state: "UNKNOWN", reason: "unexpected-redirect" };
}

export async function probeGemini(
  options: Omit<
    AiPurityProbeOptions,
    "endpoints" | "chatgptEnabled" | "blockedCountries"
  > & {
    url?: string;
  } = {},
): Promise<ProbeObservation<AiStepFacts>> {
  throwIfAborted(options.signal);
  const client = options.httpClient ?? probeHttpRequest;
  try {
    const response = await client({
      url: options.url ?? DEFAULT_GEMINI_URL,
      method: "GET",
      headers: {
        Accept: "text/html,application/xhtml+xml",
        "Accept-Language": "en-US,en;q=0.9",
        "User-Agent": DESKTOP_BROWSER_USER_AGENT,
        Cookie: "SOCS=CAI",
      },
      timeoutMs: options.timeoutMs ?? 5000,
      signal: options.signal,
      proxyUrl: options.proxyUrl,
      maxBytes: 16 * 1024,
    });
    const status = response.status;
    const location = headerValue(response.headers, "location");
    if (status >= 300 && status < 400) {
      const verdict = classifyGeminiRedirect(location);
      return {
        state: verdict.state,
        facts: { status, reason: verdict.reason },
      };
    }
    const bodyReason = geminiBlockReason(response.body.toString("utf8"));
    if (bodyReason)
      return { state: "FAIL", facts: { status, reason: bodyReason } };
    if (status >= 200 && status < 300) {
      return { state: "PASS", facts: { status, reason: "ok" } };
    }
    if (status === 403 || status === 451) {
      return {
        state: "FAIL",
        facts: { status, reason: "region-or-access-blocked" },
      };
    }
    if (isBlockingHttpStatus(status)) {
      return { state: "UNKNOWN", facts: { status, reason: "http-error" } };
    }
    return { state: "UNKNOWN", facts: { status, reason: `http-${status}` } };
  } catch (error) {
    if (options.signal?.aborted || isAbortError(error)) throw error;
    const errorCode = extractNodeErrorCode(error);
    return {
      state: "UNKNOWN",
      facts: {
        reason:
          error instanceof ProbeRequestError
            ? error.code.toLowerCase()
            : "network",
        ...(errorCode ? { errorCode } : {}),
      },
    };
  }
}

// ---------------------------------------------------------------------------
// ChatGPT header/status/region check (optional)
// ---------------------------------------------------------------------------

const CHATGPT_REGION_BLOCKER =
  /not available in (?:your|this) (?:country|region|territory)|not supported in (?:your|this) (?:country|region|territory)|country, territory, or region|unsupported[-_ ](?:country|region)|所在(?:国家|地区)(?:不可用|不支持)|无法在您所在/i;

export async function probeChatGPT(
  options: Omit<
    AiPurityProbeOptions,
    "endpoints" | "chatgptEnabled" | "blockedCountries"
  > & {
    url?: string;
  } = {},
): Promise<ProbeObservation<AiStepFacts>> {
  throwIfAborted(options.signal);
  const client = options.httpClient ?? probeHttpRequest;
  try {
    const response = await client({
      url: options.url ?? DEFAULT_CHATGPT_URL,
      method: "GET",
      headers: {
        Accept: "text/html,application/xhtml+xml",
        "Accept-Language": "en-US,en;q=0.9",
        "User-Agent": DESKTOP_BROWSER_USER_AGENT,
      },
      timeoutMs: options.timeoutMs ?? 5000,
      signal: options.signal,
      proxyUrl: options.proxyUrl,
      maxBytes: 16 * 1024,
    });
    const status = response.status;
    const mitigated = headerValue(
      response.headers,
      "cf-mitigated",
    ).toLowerCase();
    if (mitigated) {
      return {
        state: "FAIL",
        facts: {
          status,
          reason: mitigated.includes("challenge")
            ? "cf-mitigated-challenge"
            : "cf-mitigated",
        },
      };
    }
    if (status === 403) {
      return { state: "FAIL", facts: { status, reason: "http-403" } };
    }
    const body = response.body.toString("utf8");
    if (status >= 200 && status < 400) {
      if (CHATGPT_REGION_BLOCKER.test(body)) {
        return { state: "FAIL", facts: { status, reason: "region-blocked" } };
      }
      return { state: "PASS", facts: { status, reason: "ok" } };
    }
    if (status === 451) {
      return { state: "FAIL", facts: { status, reason: "region-blocked" } };
    }
    if (status === 429 || status === 408 || status >= 500) {
      return { state: "UNKNOWN", facts: { status, reason: "http-error" } };
    }
    return { state: "FAIL", facts: { status, reason: `http-${status}` } };
  } catch (error) {
    if (options.signal?.aborted || isAbortError(error)) throw error;
    const errorCode = extractNodeErrorCode(error);
    return {
      state: "UNKNOWN",
      facts: {
        reason:
          error instanceof ProbeRequestError
            ? error.code.toLowerCase()
            : "network",
        ...(errorCode ? { errorCode } : {}),
      },
    };
  }
}

// ---------------------------------------------------------------------------
// Strict node-local serial pipeline
// ---------------------------------------------------------------------------

/**
 * Runs ip-meta -> Google -> Gemini -> optional ChatGPT one after another.
 * Every non-PASS step short-circuits; unrun probes are explicitly SKIPPED.
 * Claude is always the literal SKIPPED observation with zero requests.
 */
export async function probeAiPurity(
  options: AiPurityProbeOptions = {},
): Promise<AiPurityResult> {
  throwIfAborted(options.signal);
  const blocked = new Set(
    (options.blockedCountries ?? DEFAULT_EXCLUDED_REGIONS)
      .map((country) => normalizeCountryCode(country))
      .filter((country): country is string => country !== null),
  );
  const cached = options.cachedObservations ?? {};
  const ipMeta =
    cached.ipMeta ??
    (await probeIpMeta({
      endpoints: options.endpoints?.ipMeta,
      timeoutMs: options.timeoutMs,
      signal: options.signal,
      httpClient: options.httpClient,
      proxyUrl: options.proxyUrl,
    }));
  const metaFacts = ipMeta.facts;
  const base = {
    country: textOrNull(metaFacts?.country),
    egressFingerprint: textOrNull(metaFacts?.egressFingerprint),
    degradedIpMeta: metaFacts?.degraded === true,
  };
  const skippedAll = (
    state: ObservationState,
    facts: AiPurityFacts,
  ): AiPurityResult => ({
    state,
    facts,
    ipMeta,
    google: skipped("ip-meta-not-pass"),
    gemini: skipped("ip-meta-not-pass"),
    chatgpt: skipped("ip-meta-not-pass"),
    claude: SKIPPED_CLAUDE,
  });

  if (ipMeta.state !== "PASS") {
    return skippedAll(ipMeta.state, {
      ...base,
      reason: "ip-meta-unavailable",
      blockedAt: "ip-meta",
    });
  }
  const country = base.country ? normalizeCountryCode(base.country) : null;
  if (!country) {
    return skippedAll("UNKNOWN", {
      ...base,
      reason: "ip-meta-missing-country",
      blockedAt: "ip-meta",
    });
  }
  if (blocked.has(country)) {
    return skippedAll("FAIL", {
      ...base,
      country,
      reason: "ip-meta-excluded-country",
      blockedAt: "ip-meta-country",
    });
  }

  const google =
    cached.google ??
    (await probeGoogle({
      url: options.endpoints?.google,
      timeoutMs: options.timeoutMs,
      signal: options.signal,
      httpClient: options.httpClient,
      proxyUrl: options.proxyUrl,
    }));
  const googleSkipped = (
    state: ObservationState,
    reason: string,
    blockedAt: AiPurityFacts["blockedAt"],
  ): AiPurityResult => ({
    state,
    facts: { ...base, country, reason, blockedAt },
    ipMeta,
    google,
    gemini: skipped("google-not-pass"),
    chatgpt: skipped("google-not-pass"),
    claude: SKIPPED_CLAUDE,
  });
  if (google.state !== "PASS") {
    return googleSkipped(
      google.state,
      google.facts?.reason ?? "google-failed",
      "google",
    );
  }

  const gemini =
    cached.gemini ??
    (await probeGemini({
      url: options.endpoints?.gemini,
      timeoutMs: options.timeoutMs,
      signal: options.signal,
      httpClient: options.httpClient,
      proxyUrl: options.proxyUrl,
    }));
  const geminiSkipped = (
    state: ObservationState,
    reason: string,
    blockedAt: AiPurityFacts["blockedAt"],
  ): AiPurityResult => ({
    state,
    facts: { ...base, country, reason, blockedAt },
    ipMeta,
    google,
    gemini,
    chatgpt: skipped("gemini-not-pass"),
    claude: SKIPPED_CLAUDE,
  });
  if (gemini.state !== "PASS") {
    return geminiSkipped(
      gemini.state,
      gemini.facts?.reason ?? "gemini-failed",
      "gemini",
    );
  }

  if (options.chatgptEnabled === false) {
    return {
      state: "PASS",
      facts: {
        ...base,
        country,
        reason: "ok-chatgpt-disabled",
      },
      ipMeta,
      google,
      gemini,
      chatgpt: {
        state: "SKIPPED",
        facts: { reason: "chatgpt-disabled" },
      },
      claude: SKIPPED_CLAUDE,
    };
  }

  const chatgpt =
    cached.chatgpt ??
    (await probeChatGPT({
      url: options.endpoints?.chatgpt,
      timeoutMs: options.timeoutMs,
      signal: options.signal,
      httpClient: options.httpClient,
      proxyUrl: options.proxyUrl,
    }));
  if (chatgpt.state !== "PASS") {
    return {
      state: chatgpt.state,
      facts: {
        ...base,
        country,
        reason: chatgpt.facts?.reason ?? "chatgpt-failed",
        blockedAt: "chatgpt",
      },
      ipMeta,
      google,
      gemini,
      chatgpt,
      claude: SKIPPED_CLAUDE,
    };
  }

  return {
    state: "PASS",
    facts: { ...base, country, reason: "ok" },
    ipMeta,
    google,
    gemini,
    chatgpt,
    claude: SKIPPED_CLAUDE,
  };
}
