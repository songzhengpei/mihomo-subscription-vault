import type { ProbeObservation, YoutubeFacts } from "../planner";
import {
  ProbeRequestError,
  isAbortError,
  probeHttpRequest,
  throwIfAborted,
  type ProbeHttpClient,
} from "./http";

export const DEFAULT_YOUTUBE_PREMIUM_URL = "https://www.youtube.com/premium";
export const YOUTUBE_READ_LIMIT_BYTES = 256 * 1024;
export const YOUTUBE_HEADERS = Object.freeze({
  Cookie: "SOCS=CAI",
  "Accept-Language": "en-US,en;q=0.9",
  Accept: "text/html,application/xhtml+xml",
});

export interface YoutubeProbeOptions {
  url?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  httpClient?: ProbeHttpClient;
  proxyUrl?: string;
  /** Test-only override; production uses the hard 256 KiB cutoff. */
  maxBytes?: number;
}

export interface ParsedYoutubeSignals {
  gl: string | null;
  premiumUnavailable: boolean | null;
}

const GL_PATTERNS = [
  /"INNERTUBE_CONTEXT_GL"\s*:\s*"([A-Za-z]{2})"/,
  /"GL"\s*:\s*"([A-Za-z]{2})"/,
];
const PREMIUM_PATTERN =
  /"(?:premiumUnavailable|isPremiumUnavailable)"\s*:\s*(true|false)/i;
const CONSENT_PATTERN =
  /consent\.youtube\.com|consent\.google\.com|Before you continue to YouTube|We use cookies to deliver/i;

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
  return {
    gl,
    premiumUnavailable:
      premiumMatch?.[1] === "true"
        ? true
        : premiumMatch?.[1] === "false"
          ? false
          : null,
  };
}

function foundDecisiveFields(body: Buffer): boolean {
  const text = body.toString("utf8");
  const parsed = parseYoutubeSignals(text);
  return parsed.gl !== null && parsed.premiumUnavailable !== null;
}

/**
 * One GET (no account cookies, only the synthetic consent cookie) with
 * streaming parse. The socket is cut as soon as both fields are observed or
 * after 256 KiB, whichever comes first. TTFB is first body byte latency.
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
    if (response.status !== 200) {
      return {
        state: "UNKNOWN",
        facts: { ...baseFacts, reason: `http-${response.status}` },
      };
    }
    if (parsed.premiumUnavailable === false) {
      return {
        state: "FAIL",
        facts: {
          ...baseFacts,
          ...(parsed.gl === null ? { reason: "ads-restored-or-no-gl" } : {}),
        },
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
        reason: response.truncated
          ? "truncated-before-fields"
          : "missing-signals-or-structure-changed",
      },
    };
  } catch (error) {
    if (options.signal?.aborted || isAbortError(error)) throw error;
    return {
      state: "UNKNOWN",
      facts: {
        reason:
          error instanceof ProbeRequestError
            ? error.code.toLowerCase()
            : "network",
      },
    };
  }
}
