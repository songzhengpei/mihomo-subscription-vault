import { request as httpsRequest } from "node:https";
import { Readable } from "node:stream";
import { createGunzip, createBrotliDecompress } from "node:zlib";
import { lookup } from "node:dns/promises";
import { setDefaultResultOrder } from "node:dns";
import { createServer } from "node:http";
import { isIP } from "node:net";
import { pathToFileURL } from "node:url";

const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_PORT = 8788;
const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;
const DEFAULT_MAX_REDIRECTS = 3;
const DEFAULT_TIMEOUT_MS = 20_000;
const MAX_REQUEST_BYTES = 4096;
const RESPONSE_HEADERS = [
  "content-type",
  "subscription-userinfo",
  "profile-update-interval",
  "profile-web-page-url",
];

function isPrivateIPv4(address) {
  const parts = address.split(".").map(Number);
  if (
    parts.length !== 4 ||
    parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)
  ) {
    return true;
  }
  const [a, b, c] = parts;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 192 && b === 88 && c === 99) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  );
}

function expandIPv6(ip) {
  // Convert a dotted IPv4 tail to two words before counting the groups.
  if (ip.includes(".")) {
    const tail = ip.lastIndexOf(":") + 1;
    const bytes = ip.slice(tail).split(".").map(Number);
    if (
      bytes.length !== 4 ||
      bytes.some((b) => !Number.isInteger(b) || b < 0 || b > 255)
    )
      return null;
    ip =
      ip.slice(0, tail) +
      ((bytes[0] << 8) | bytes[1]).toString(16) +
      ":" +
      ((bytes[2] << 8) | bytes[3]).toString(16);
  }
  const halves = ip.split("::");
  if (halves.length > 2) return null;
  const before = halves[0] ? halves[0].split(":") : [];
  const after = halves[1] ? halves[1].split(":") : [];
  const missing = 8 - before.length - after.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const words = [...before, ...Array(missing).fill("0"), ...after];
  if (!words.every((word) => /^[0-9a-f]{1,4}$/i.test(word))) return null;
  return words.map((word) => Number.parseInt(word, 16));
}

function mappedIPv4(groups) {
  if (groups[5] !== 0xffff || !groups.slice(0, 5).every((word) => word === 0))
    return null;
  const high = groups[6];
  const low = groups[7];
  return [high >>> 8, high & 255, low >>> 8, low & 255].join(".");
}

function isPrivateIPv6(address) {
  const groups = expandIPv6(address.split("%", 1)[0]);
  if (!groups) return true;
  const mapped = mappedIPv4(groups);
  if (mapped) return isPrivateIPv4(mapped);
  const first = groups[0];
  return (
    (first & 0xe000) !== 0x2000 || // only global unicast 2000::/3
    (first === 0x2001 && (groups[1] < 0x200 || groups[1] === 0xdb8)) ||
    first === 0x2002 || // 6to4
    (first === 0x3fff && groups[1] < 0x1000) // documentation 3fff::/20
  );
}

export function isPrivateAddress(address) {
  const family = isIP(address);
  if (family === 4) return isPrivateIPv4(address);
  if (family === 6) return isPrivateIPv6(address);
  return true;
}

function isFakeIpAddress(address) {
  if (isIP(address) !== 4) return false;
  const [a, b] = address.split(".").map(Number);
  return a === 198 && (b === 18 || b === 19);
}

async function resolveWithDoh(hostname, fetchImpl = fetch, signal) {
  const addresses = [];
  for (const type of ["A", "AAAA"]) {
    signal?.throwIfAborted();
    const endpoint = new URL("https://dns.google/resolve");
    endpoint.searchParams.set("name", hostname);
    endpoint.searchParams.set("type", type);
    const response = await fetchImpl(endpoint, {
      redirect: "manual",
      headers: { Accept: "application/dns-json" },
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(5000)])
        : AbortSignal.timeout(5000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error("DNS_LOOKUP");
    }
    const result = await response.json();
    if (result.Status !== 0 && result.Status !== 3)
      throw new Error("DNS_LOOKUP");
    for (const answer of result.Answer || []) {
      if (
        (answer.type === 1 || answer.type === 28) &&
        typeof answer.data === "string"
      ) {
        addresses.push({
          address: answer.data,
          family: answer.type === 1 ? 4 : 6,
        });
      }
    }
  }
  return addresses;
}

export async function resolvePublicAddresses(
  hostname,
  { lookupImpl = lookup, fetchImpl = fetch, signal } = {},
) {
  const localAddresses = await lookupImpl(hostname, {
    all: true,
    verbatim: true,
  });
  if (
    localAddresses.length > 0 &&
    localAddresses.every(({ address }) => isFakeIpAddress(address))
  ) {
    return resolveWithDoh(hostname, fetchImpl, signal);
  }
  return localAddresses;
}

const DEFAULT_DOH_PORTS = [443, 44443];
function dohPorts() {
  const ports = new Set(DEFAULT_DOH_PORTS);
  for (const part of (process.env.RELAY_DOH_PORTS || "").split(",")) {
    const value = part.trim();
    if (!value) continue;
    const port = Number(value);
    if (
      !/^[0-9]+$/.test(value) ||
      (port !== 443 && (port < 1024 || port > 65535))
    )
      throw new Error("URL_PORT");
    ports.add(port);
  }
  return ports;
}

export async function validateRemoteUrl(
  urlString,
  resolver = resolvePublicAddresses,
) {
  return (await resolveTarget(urlString, resolver)).url;
}

async function resolveTarget(
  urlString,
  resolver,
  ports = new Set([443]),
  signal,
) {
  let url;
  try {
    url = new URL(urlString);
  } catch {
    throw new Error("URL_FORMAT");
  }
  if (url.protocol !== "https:") throw new Error("URL_PROTOCOL");
  if (url.username || url.password) throw new Error("URL_CREDENTIALS");
  if (!ports.has(Number(url.port || 443))) throw new Error("URL_PORT");

  const hostname = url.hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "");
  if (
    !hostname ||
    hostname === "localhost" ||
    hostname === "metadata.google.internal" ||
    hostname.endsWith(".localhost")
  ) {
    throw new Error("URL_PRIVATE");
  }

  const literalFamily = isIP(hostname);
  const addresses = literalFamily
    ? [{ address: hostname, family: literalFamily }]
    : await resolver(hostname, { all: true, verbatim: true, signal });
  if (
    addresses.length === 0 ||
    addresses.some(({ address }) => isPrivateAddress(address))
  ) {
    throw new Error("URL_PRIVATE");
  }
  return {
    url,
    addresses: addresses.map(({ address }) => ({
      address,
      family: isIP(address),
    })),
  };
}

// A fresh agent prevents connection reuse across validation decisions. Keep
// the URL hostname for Host, SNI and normal certificate verification.
function pinnedFetch(url, { method, headers, body, signal, addresses }) {
  return new Promise((resolve, reject) => {
    const req = httpsRequest(
      url,
      {
        method,
        headers,
        signal,
        agent: false,
        lookup(_host, opts, done) {
          if (opts.all) done(null, addresses);
          else done(null, addresses[0].address, addresses[0].family);
        },
      },
      (res) => {
        try {
          const headers = new Headers();
          for (const [name, value] of Object.entries(res.headers))
            if (typeof value === "string") headers.set(name, value);
          const encoding = headers
            .get("content-encoding")
            ?.trim()
            .toLowerCase();
          const decoder =
            encoding === "gzip"
              ? createGunzip()
              : encoding === "br"
                ? createBrotliDecompress()
                : null;
          if (encoding && encoding !== "identity" && !decoder)
            throw new Error("RESPONSE_BODY");
          if (decoder) {
            headers.delete("content-length");
            headers.delete("content-encoding");
            res.on("error", (e) => decoder.destroy(e));
            decoder.on("close", () => res.destroy());
          }
          const empty = [204, 205, 304].includes(res.statusCode);
          if (empty) res.destroy();
          resolve(
            new Response(
              empty ? null : Readable.toWeb(decoder ? res.pipe(decoder) : res),
              { status: res.statusCode, headers },
            ),
          );
        } catch (error) {
          res.destroy();
          reject(error);
        }
      },
    );
    req.on("error", (error) => reject(signal?.aborted ? signal.reason : error));
    req.end(body);
  });
}

function boundedInteger(value, fallback, minimum, maximum) {
  const number = Number(value);
  return Number.isInteger(number) && number >= minimum && number <= maximum
    ? number
    : fallback;
}

function normalizeUserAgent(value) {
  const userAgent =
    typeof value === "string" && value.trim()
      ? value.trim()
      : "clash-verge/v2.4.5";
  if (userAgent.length > 256 || /[\r\n\0]/.test(userAgent)) {
    throw new Error("USER_AGENT");
  }
  return userAgent;
}

async function readResponseBody(response, maxBytes) {
  const contentLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await response.body?.cancel();
    throw new Error("RESPONSE_TOO_LARGE");
  }
  if (!response.body) throw new Error("RESPONSE_BODY");

  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error("RESPONSE_TOO_LARGE");
      }
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  }

  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

async function withinDeadline(timeoutMs, clientSignal, run) {
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = clientSignal
    ? AbortSignal.any([clientSignal, timeout])
    : timeout;
  signal.throwIfAborted();
  // DNS lookup itself may outlive the timeout. Never connect after expiry.
  try {
    return await Promise.race([
      run(signal),
      new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        }),
      ),
    ]);
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    throw error;
  }
}

export async function fetchRemoteSubscription(
  input,
  {
    fetchImpl = pinnedFetch,
    resolver = resolvePublicAddresses,
    clientSignal = /** @type {AbortSignal | undefined} */ (undefined),
  } = {},
) {
  const maxBytes = boundedInteger(
    input.maxBytes,
    DEFAULT_MAX_BYTES,
    1024,
    20 * 1024 * 1024,
  );
  const maxRedirects = boundedInteger(
    input.maxRedirects,
    DEFAULT_MAX_REDIRECTS,
    0,
    10,
  );
  const timeoutMs = boundedInteger(
    input.timeoutMs,
    DEFAULT_TIMEOUT_MS,
    1000,
    60_000,
  );
  const userAgent = normalizeUserAgent(input.userAgent);
  return withinDeadline(timeoutMs, clientSignal, async (signal) => {
    let target = await resolveTarget(input.url, resolver, undefined, signal);

    for (let redirectCount = 0; ; redirectCount += 1) {
      signal.throwIfAborted();
      const { url: currentUrl, addresses } = target;
      const response = await fetchImpl(currentUrl, {
        addresses,
        method: "GET",
        headers: {
          "User-Agent": userAgent,
          Accept:
            "text/yaml, application/yaml, application/json, text/plain, */*",
          "Accept-Encoding": "gzip, br",
        },
        redirect: "manual",
        signal,
      });

      if (response.status === 401 || response.status === 429) {
        await response.body?.cancel().catch(() => {});
        return {
          status: response.status,
          finalHost: currentUrl.hostname,
          headers: new Headers(),
          body: new Uint8Array(),
        };
      }
      if (response.status === 206 || response.headers.has("content-range")) {
        await response.body?.cancel();
        throw new Error("RESPONSE_BODY");
      }
      const location = response.headers.get("location");
      if (response.status >= 300 && response.status < 400 && location) {
        await response.body?.cancel();
        if (redirectCount >= maxRedirects) throw new Error("REDIRECT_LIMIT");
        target = await resolveTarget(
          new URL(location, currentUrl).toString(),
          resolver,
          undefined,
          signal,
        );
        continue;
      }

      return {
        status: response.status,
        finalHost: currentUrl.hostname,
        headers: response.headers,
        body: await readResponseBody(response, maxBytes),
      };
    }
  });
}

const DNS_TYPE = "application/dns-message";
export async function fetchRemoteDoh(
  input,
  {
    fetchImpl = pinnedFetch,
    resolver = resolvePublicAddresses,
    clientSignal = /** @type {AbortSignal | undefined} */ (undefined),
  } = {},
) {
  const { query, url } = input;
  if (
    typeof url !== "string" ||
    url.length > 2048 ||
    typeof query !== "string" ||
    query.length > 5464
  )
    throw new Error("REQUEST_BODY");
  const body = Buffer.from(query, "base64");
  if (
    body.length < 12 ||
    body.length > 4096 ||
    body.toString("base64") !== query
  )
    throw new Error("REQUEST_BODY");
  const timeoutMs = boundedInteger(input.timeoutMs, 4500, 500, 15000);
  const run = async (signal) => {
    const target = await resolveTarget(url, resolver, dohPorts(), signal);
    signal.throwIfAborted();
    const upstream = await fetchImpl(target.url, {
      addresses: target.addresses,
      method: "POST",
      body,
      signal,
      redirect: "manual",
      headers: {
        "Content-Type": DNS_TYPE,
        Accept: DNS_TYPE,
        "Content-Length": String(body.length),
      },
    });
    const type = upstream.headers
      .get("content-type")
      ?.split(";")[0]
      .trim()
      .toLowerCase();
    if (
      upstream.status !== 200 ||
      upstream.headers.has("content-range") ||
      type !== DNS_TYPE
    ) {
      await upstream.body?.cancel();
      if (upstream.ok) throw new Error("RESPONSE_BODY");
      return { status: upstream.status, body: Buffer.alloc(0) };
    }
    const age = upstream.headers.get("age");
    return {
      status: upstream.status,
      body: await readResponseBody(upstream, 65535),
      // Preserve a valid packet, but consume the full DNS TTL on malformed Age.
      age: age === null ? undefined : /^[0-9]+$/.test(age) ? age : "2147483647",
    };
  };
  return withinDeadline(timeoutMs, clientSignal, run);
}

async function readJsonRequest(request, limit = MAX_REQUEST_BYTES) {
  const chunks = [];
  let total = 0;
  for await (const chunk of request) {
    total += chunk.byteLength;
    if (total > limit) throw new Error("REQUEST_TOO_LARGE");
    chunks.push(chunk);
  }
  const body = Buffer.concat(chunks).toString("utf8");
  const parsed = JSON.parse(body);
  if (!parsed || typeof parsed !== "object" || typeof parsed.url !== "string") {
    throw new Error("REQUEST_BODY");
  }
  return parsed;
}

export function createRelayServer(options = {}) {
  return createServer(async (request, response) => {
    if (request.method === "GET" && request.url === "/health") {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end('{"ok":true}');
      return;
    }
    if (request.method === "GET" && request.url === "/capabilities") {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ version: 2, fetch: true, doh: true }));
      return;
    }
    const doh = request.url === "/doh";
    if (request.method !== "POST" || (!doh && request.url !== "/fetch")) {
      response.writeHead(404);
      response.end();
      return;
    }

    const client = new AbortController();
    response.once("close", () => {
      if (!response.writableFinished) client.abort();
    });
    const transport = { ...options, clientSignal: client.signal };
    try {
      if (doh) {
        const result = await fetchRemoteDoh(
          await readJsonRequest(request, 8192),
          transport,
        );
        const headers = {
          "X-Vault-Relay": "1",
          "Content-Length": String(result.body.byteLength),
        };
        if (result.body.byteLength) headers["Content-Type"] = DNS_TYPE;
        if (result.age) headers.Age = result.age;
        response.writeHead(result.status, headers);
        response.end(result.body);
        return;
      }
      const input = await readJsonRequest(request);
      const result = await fetchRemoteSubscription(input, transport);
      const headers = {
        "Content-Type": "application/octet-stream",
        "Content-Length": String(result.body.byteLength),
        "X-Vault-Relay": "1",
        "X-Vault-Upstream-Host": result.finalHost,
      };
      for (const name of RESPONSE_HEADERS) {
        const value = result.headers.get(name);
        if (value) headers[name] = value;
      }
      response.writeHead(result.status, headers);
      response.end(result.body);
    } catch (error) {
      if (client.signal.aborted) return;
      const code =
        error instanceof Error &&
        /^(URL_(FORMAT|PROTOCOL|CREDENTIALS|PORT|PRIVATE)|REQUEST_(BODY|TOO_LARGE)|RESPONSE_(BODY|TOO_LARGE)|DNS_LOOKUP|USER_AGENT|REDIRECT_LIMIT)$/.test(
          error.message,
        )
          ? error.message
          : (error instanceof DOMException && error.name === "TimeoutError") ||
              (error instanceof Error &&
                error.cause instanceof DOMException &&
                error.cause.name === "TimeoutError")
            ? "TIMEOUT"
            : "FETCH_FAILED";
      response.writeHead(502, {
        "Content-Type": "application/json",
        "X-Vault-Relay-Error": code,
        ...(doh ? { "X-Vault-Relay": "1" } : {}),
      });
      response.end(JSON.stringify({ ok: false, error: code }));
    }
  });
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  if (process.env.NODE_USE_ENV_PROXY === "1")
    throw new Error("PROXY_UNSUPPORTED");
  if (process.env.RELAY_PREFER_IPV6 === "1") {
    setDefaultResultOrder("ipv6first");
  }
  const host = process.env.RELAY_HOST || DEFAULT_HOST;
  const port = boundedInteger(process.env.RELAY_PORT, DEFAULT_PORT, 1, 65_535);
  const server = createRelayServer();
  server.listen(port, host, () => {
    console.log(`upstream-relay:listening host=${host} port=${port}`);
  });
}
