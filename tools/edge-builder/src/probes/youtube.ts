import type { ProbeObservation, YoutubeFacts } from "../planner";
import {
  DESKTOP_BROWSER_USER_AGENT,
  ProbeRequestError,
  extractNodeErrorCode,
  isAbortError,
  probeHttpRequest,
  throwIfAborted,
  type ProbeHttpClient,
} from "./http";

export const DEFAULT_YOUTUBE_PREMIUM_URL = "https://www.youtube.com/premium";
export const YOUTUBE_READ_LIMIT_BYTES = 2048 * 1024;
export const YOUTUBE_HEADERS = Object.freeze({
  Cookie: "SOCS=CAI",
  "Accept-Language": "en-US,en;q=0.9",
  Accept: "text/html,application/xhtml+xml",
  "Accept-Encoding": "gzip",
  "User-Agent": DESKTOP_BROWSER_USER_AGENT,
});

export interface YoutubeProbeOptions {
  url?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  httpClient?: ProbeHttpClient;
  proxyUrl?: string;
  /** Test-only override; production uses the hard 2 MiB decoded cutoff. */
  maxBytes?: number;
}

export interface ParsedYoutubeSignals {
  gl: string | null;
  premiumUnavailable: boolean | null;
  /** Stable evidence codes only; never raw page fragments. */
  unavailableSignals?: string[];
  purchaseSignals?: string[];
}

const GL_PATTERNS = [
  /\\?"INNERTUBE_CONTEXT_GL\\?"\s*:\s*\\?"([A-Za-z]{2})\\?"/,
  /\\?"countryCode\\?"\s*:\s*\\?"([A-Za-z]{2})\\?"/,
  /\\?"GL\\?"\s*:\s*\\?"([A-Za-z]{2})\\?"/,
];
const PREMIUM_PATTERN =
  /\\?"(?:premiumUnavailable|isPremiumUnavailable)\\?"\s*:\s*(true|false)/i;
const CONSENT_PATTERN =
  /consent\.youtube\.com|consent\.google\.com|Before you continue to YouTube|We use cookies to deliver/i;
const UNAVAILABLE_PATTERNS: Array<{ pattern: RegExp; code: string }> = [
  {
    pattern:
      /(?:YouTube\s+Premium|Premium)\s+(?:is\s+not|isn['’]t)\s+available\s+in\s+(?:your|this)\s+(?:country|region)/i,
    code: "premium-unavailable-in-country-or-region",
  },
  {
    pattern: /this\s+offer\s+is\s+not\s+available/i,
    code: "offer-not-available",
  },
];
const PURCHASE_PATTERNS: Array<{ pattern: RegExp; code: string }> = [
  { pattern: /get\s+youtube\s+premium/i, code: "get-premium-cta" },
  { pattern: /start\s+your\s+free\s+trial/i, code: "free-trial-cta" },
  { pattern: /try\s+it\s+free/i, code: "try-it-free-cta" },
  { pattern: /watch\s+ad[- ]?free/i, code: "watch-ad-free-cta" },
  { pattern: /\\?["']?offerParams\\?["']?\s*:/i, code: "offer-params" },
  {
    pattern: /\\?"premiumPurchaseButtonRenderer\\?"\s*:/,
    code: "premium-purchase-button-renderer",
  },
  {
    pattern:
      /\\?"lpOffer(?:Card|CardSection|CardOption|TableSection)ViewModel\\?"\s*:/,
    code: "lp-offer-view-model",
  },
  {
    pattern: /\\?"offer(?:Cards|Options|GroupRenderer)\\?"\s*:/,
    code: "offer-cards-or-options",
  },
  {
    pattern: /\\?"purchaseButton(?:Override)?\\?"\s*:/,
    code: "purchase-button",
  },
  {
    pattern: /\\?"unlimitedOfferModuleRenderer\\?"\s*:/,
    code: "unlimited-offer-module",
  },
];

function decodeBasicEntities(value: string): string {
  return value
    .replace(/&#(?:39|x27);/gi, "'")
    .replace(/&rsquo;|&#8217;/gi, "’")
    .replace(/&quot;/gi, '"')
    .replace(/&amp;/gi, "&");
}

function visibleText(html: string): string {
  return decodeBasicEntities(html.replace(/<[^>]*>/g, " "));
}

function matchedSignalCodes(
  text: string,
  patterns: ReadonlyArray<{ pattern: RegExp; code: string }>,
): string[] {
  return patterns
    .filter(({ pattern }) => pattern.test(text))
    .map(({ code }) => code);
}

export function parseYoutubeSignals(html: string): ParsedYoutubeSignals {
  let gl: string | null = null;
  for (const pattern of GL_PATTERNS) {
    const match = pattern.exec(html);
    if (match?.[1]) {
      gl = match[1].toUpperCase();
      break;
    }
  }
  const premiumMatch = PREMIUM_PATTERN.exec(html);
  const text = `${decodeBasicEntities(html)}\n${visibleText(html)}`;
  const unavailableSignals = matchedSignalCodes(text, UNAVAILABLE_PATTERNS);
  const purchaseSignals = matchedSignalCodes(text, PURCHASE_PATTERNS);
  const premiumUnavailable =
    premiumMatch?.[1] === "true"
      ? true
      : premiumMatch?.[1] === "false"
        ? false
        : unavailableSignals.length > 0
          ? true
          : purchaseSignals.length > 0
            ? false
            : null;
  return {
    gl,
    premiumUnavailable,
    ...(unavailableSignals.length > 0 ? { unavailableSignals } : {}),
    ...(purchaseSignals.length > 0 ? { purchaseSignals } : {}),
  };
}

function foundDecisiveFields(body: Buffer): boolean {
  const text = body.toString("utf8");
  const parsed = parseYoutubeSignals(text);
  return parsed.gl !== null && parsed.premiumUnavailable !== null;
}

/**
 * One GET (no account cookies, only the synthetic consent cookie) with
 * streaming parse (gzip-decoded when compressed). The socket is cut as soon as
 * both fields are observed or after 2 MiB decoded, whichever comes first.
 * TTFB is first wire body byte latency.
 */
export async function probeYoutube(
  options: YoutubeProbeOptions = {},
): Promise<ProbeObservation<YoutubeFacts>> {
  throwIfAborted(options.signal);
  const client = options.httpClient ?? probeHttpRequest;
  try {
    const response = await client({
      url: options.url ?? DEFAULT_YOUTUBE_PREMIUM_URL,
      method: "GET",
      headers: YOUTUBE_HEADERS,
      timeoutMs: options.timeoutMs ?? 5000,
      signal: options.signal,
      proxyUrl: options.proxyUrl,
      maxBytes: options.maxBytes ?? YOUTUBE_READ_LIMIT_BYTES,
      stopWhen: (body) => foundDecisiveFields(body),
    });
    const text = response.body.toString("utf8");
    const parsed = parseYoutubeSignals(text);
    const ttfbMs = Math.max(0, response.ttfbMs);
    const baseFacts: YoutubeFacts = {
      ttfbMs,
      gl: parsed.gl,
      premiumUnavailable: parsed.premiumUnavailable,
      status: response.status,
      truncated: response.truncated,
      bytesRead: response.bytesRead,
    };
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.location;
      const locationValue = Array.isArray(location)
        ? location.join(",")
        : (location ?? "");
      if (
        /(?:^|\.)consent\.(?:youtube|google)\.com$/i.test(
          (() => {
            try {
              return new URL(locationValue, "https://www.youtube.com").hostname;
            } catch {
              return "";
            }
          })(),
        )
      ) {
        return {
          state: "UNKNOWN",
          facts: { ...baseFacts, reason: "consent-wall" },
        };
      }
      return {
        state: "UNKNOWN",
        facts: { ...baseFacts, reason: `http-${response.status}` },
      };
    }
    if (response.status !== 200) {
      return {
        state: "UNKNOWN",
        facts: { ...baseFacts, reason: `http-${response.status}` },
      };
    }
    if (parsed.premiumUnavailable === false) {
      return {
        state: "FAIL",
        facts: { ...baseFacts, reason: "premium-purchase-signals" },
      };
    }
    if (parsed.premiumUnavailable === true && parsed.gl !== null) {
      return { state: "PASS", facts: baseFacts };
    }
    if (CONSENT_PATTERN.test(text)) {
      return {
        state: "UNKNOWN",
        facts: { ...baseFacts, reason: "consent-wall" },
      };
    }
    return {
      state: "UNKNOWN",
      facts: {
        ...baseFacts,
        ...(parsed.purchaseSignals === undefined
          ? {}
          : { reason: "missing-gl-with-purchase-signals" }),
        ...(parsed.purchaseSignals === undefined && response.truncated
          ? { reason: "truncated-before-fields" }
          : {}),
        ...(parsed.purchaseSignals === undefined && !response.truncated
          ? { reason: "missing-signals-or-structure-changed" }
          : {}),
      },
    };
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
