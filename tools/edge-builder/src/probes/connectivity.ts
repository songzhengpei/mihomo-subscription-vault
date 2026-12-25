import type { ConnectivityFacts, ProbeObservation } from "../planner";
import {
  ProbeRequestError,
  isAbortError,
  probeHttpRequest,
  throwIfAborted,
  type ProbeHttpClient,
} from "./http";

export const DEFAULT_CONNECTIVITY_URL =
  "https://cp.cloudflare.com/generate_204";

export interface ConnectivityProbeOptions {
  /** Dependency injection for tests; production default is the public 204 URL. */
  url?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  httpClient?: ProbeHttpClient;
  proxyUrl?: string;
}

/** One lightweight GET; PASS only on an explicit 204 response. */
export async function probeConnectivity(
  options: ConnectivityProbeOptions = {},
): Promise<ProbeObservation<ConnectivityFacts>> {
  throwIfAborted(options.signal);
  const client = options.httpClient ?? probeHttpRequest;
  try {
    const response = await client({
      url: options.url ?? DEFAULT_CONNECTIVITY_URL,
      method: "GET",
      timeoutMs: options.timeoutMs ?? 5000,
      signal: options.signal,
      proxyUrl: options.proxyUrl,
      maxBytes: 4096,
    });
    if (response.status === 204) {
      return {
        state: "PASS",
        facts: { latencyMs: response.ttfbMs, status: 204 },
      };
    }
    if (
      response.status === 408 ||
      response.status === 429 ||
      response.status >= 500
    ) {
      return { state: "UNKNOWN", facts: { status: response.status } };
    }
    return {
      state: "FAIL",
      facts: { latencyMs: response.ttfbMs, status: response.status },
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
