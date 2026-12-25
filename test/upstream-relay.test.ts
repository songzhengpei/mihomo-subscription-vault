import { encode } from "dns-packet";
import { WorkerDnsResolver } from "../src/services/airport-dns.ts";
import { describe, expect, it, vi } from "vitest";
import {
  fetchRemoteSubscription,
  fetchRemoteDoh,
  createRelayServer,
  isPrivateAddress,
  resolvePublicAddresses,
  validateRemoteUrl,
} from "../scripts/upstream-relay.mjs";

const publicResolver = vi
  .fn()
  .mockResolvedValue([{ address: "203.0.114.10", family: 4 }]);

describe("private upstream relay", () => {
  it.each([200, 403])(
    "fetches only the supplied subscription URL with status %s, ignoring legacy authorization settings",
    async (status) => {
      vi.stubEnv(
        "RELAY_PREFLIGHTS",
        '{"https://airport.example":"https://airport.example/enable?token=old"}',
      );
      const sourceUrl = "https://airport.example/sub?token=new";
      const sourceBody =
        status === 200 ? "proxies: []" : "manual authorization required";
      const fetchImpl = vi
        .fn()
        .mockResolvedValue(new Response(sourceBody, { status }));
      const server = createRelayServer({ fetchImpl, resolver: publicResolver });
      await new Promise<void>((resolve) =>
        server.listen(0, "127.0.0.1", resolve),
      );
      try {
        const address = server.address() as { port: number };
        const response = await fetch(`http://127.0.0.1:${address.port}/fetch`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url: sourceUrl }),
        });
        expect(response.status).toBe(status);
        expect(await response.text()).toBe(sourceBody);
        expect(fetchImpl).toHaveBeenCalledOnce();
        expect(fetchImpl.mock.calls[0]?.[0].href).toBe(sourceUrl);
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
        vi.unstubAllEnvs();
      }
    },
  );

  it.each([
    "127.0.0.1",
    "10.0.0.1",
    "100.64.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "192.168.1.1",
    "198.18.0.1",
    "224.0.0.1",
    "::1",
    "fc00::1",
    "fe80::1",
    "::ffff:192.168.1.1",
    "::ffff:7f00:1",
    "0:0:0:0:0:ffff:c0a8:1",
    "64:ff9b::7f00:1",
    "2002:7f00:1::",
  ])("rejects private or reserved address %s", (address) => {
    expect(isPrivateAddress(address)).toBe(true);
  });

  it.each([
    "[::ffff:7f00:1]",
    "[::ffff:127.0.0.1]",
    "[::1]",
    "localhost.",
    "a.localhost.",
    "metadata.google.internal.",
  ])("blocks %s before DNS lookup", async (host) => {
    const resolver = vi.fn();
    await expect(
      validateRemoteUrl(`https://${host}/`, resolver),
    ).rejects.toThrow("URL_PRIVATE");
    expect(resolver).not.toHaveBeenCalled();
  });

  it("allows public IPv6 literals without a DNS lookup", async () => {
    const resolver = vi.fn();
    await validateRemoteUrl("https://[2606:4700:4700::1111]/", resolver);
    expect(resolver).not.toHaveBeenCalled();
    expect(isPrivateAddress("::ffff:808:808")).toBe(false);
    expect(isPrivateAddress("192.88.98.1")).toBe(false);
  });

  it("cancels the redirect body before rejecting a private destination", async () => {
    const cancel = vi.fn();
    const redirect = new Response(new ReadableStream({ cancel }), {
      status: 302,
      headers: { Location: "https://[::ffff:7f00:1]/private" },
    });
    const fetchImpl = vi.fn().mockResolvedValue(redirect);
    await expect(
      fetchRemoteSubscription(
        { url: "https://airport.example/sub" },
        { fetchImpl, resolver: publicResolver },
      ),
    ).rejects.toThrow("URL_PRIVATE");
    expect(cancel).toHaveBeenCalledOnce();
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it("requires HTTPS and rejects embedded credentials", async () => {
    await expect(
      validateRemoteUrl("http://public.example/sub", publicResolver),
    ).rejects.toThrow("URL_PROTOCOL");
    await expect(
      validateRemoteUrl(
        "https://user:secret@public.example/sub",
        publicResolver,
      ),
    ).rejects.toThrow("URL_CREDENTIALS");
  });

  it("rejects hostnames resolving to any private address", async () => {
    const resolver = vi.fn().mockResolvedValue([
      { address: "203.0.114.10", family: 4 },
      { address: "10.0.0.1", family: 4 },
    ]);
    await expect(
      validateRemoteUrl("https://mixed.example/sub", resolver),
    ).rejects.toThrow("URL_PRIVATE");
  });

  it("validates Fake-IP DNS environments through public DNS answers", async () => {
    const lookupImpl = vi
      .fn()
      .mockResolvedValue([{ address: "198.18.1.165", family: 4 }]);
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          Status: 0,
          Answer: [{ type: 1, data: "104.21.26.21" }],
        }),
      )
      .mockResolvedValueOnce(Response.json({ Status: 0, Answer: [] }));

    const addresses = await resolvePublicAddresses("airport.example", {
      lookupImpl,
      fetchImpl,
    });

    expect(addresses).toEqual([{ address: "104.21.26.21", family: 4 }]);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("uses the client UA and follows only validated redirects", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { Location: "https://cdn.example/profile" },
        }),
      )
      .mockResolvedValueOnce(
        new Response("proxies:\n  - name: relay", {
          status: 200,
          headers: {
            "Content-Type": "text/yaml",
            "Subscription-Userinfo": "upload=0; download=0; total=1",
          },
        }),
      );

    const result = await fetchRemoteSubscription(
      {
        url: "https://airport.example/sub",
        userAgent: "SlClash/v9.9.9 clash-verge Platform/android",
        maxBytes: 4096,
        maxRedirects: 2,
        timeoutMs: 5000,
      },
      { fetchImpl, resolver: publicResolver },
    );

    expect(result.status).toBe(200);
    expect(result.finalHost).toBe("cdn.example");
    expect(new TextDecoder().decode(result.body)).toContain("proxies:");
    expect(fetchImpl).toHaveBeenNthCalledWith(
      1,
      new URL("https://airport.example/sub"),
      expect.objectContaining({
        method: "GET",
        redirect: "manual",
        headers: expect.objectContaining({
          "User-Agent": "SlClash/v9.9.9 clash-verge Platform/android",
        }),
      }),
    );
  });

  it("enforces the response size limit", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response("x".repeat(2048), {
        headers: { "Content-Length": "2048" },
      }),
    );
    await expect(
      fetchRemoteSubscription(
        {
          url: "https://airport.example/sub",
          maxBytes: 1024,
        },
        { fetchImpl, resolver: publicResolver },
      ),
    ).rejects.toThrow("RESPONSE_TOO_LARGE");
  });
});

const dohInput = {
  url: "https://dns.example:44443/private",
  query: Buffer.alloc(12).toString("base64"),
  timeoutMs: 1200,
};
const mime = "application/dns-message";
async function withRelay(
  fetchImpl: ReturnType<typeof vi.fn>,
  run: (base: string) => Promise<void>,
) {
  const server = createRelayServer({ fetchImpl, resolver: publicResolver });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    await run(
      "http://127.0.0.1:" + (server.address() as { port: number }).port,
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
describe("v2 relay", () => {
  it("T13/T14 preserves health, advertises capabilities and forwards maximum packets", async () => {
    const fetchImpl = vi.fn(
      async (_url: URL, _init: RequestInit) =>
        new Response(new Uint8Array(65535), {
          headers: {
            "Content-Type": mime,
            Age: "30",
            "Set-Cookie": "private",
            Location: "private",
          },
        }),
    );
    await withRelay(fetchImpl, async (base) => {
      expect(await (await fetch(base + "/health")).text()).toBe('{"ok":true}');
      expect(await (await fetch(base + "/capabilities")).json()).toEqual({
        version: 2,
        fetch: true,
        doh: true,
      });
      const input = {
        ...dohInput,
        url: dohInput.url.padEnd(2048, "a"),
        query: Buffer.alloc(4096).toString("base64"),
      };
      const response = await fetch(base + "/doh", {
        method: "POST",
        body: JSON.stringify(input),
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("X-Vault-Relay")).toBe("1");
      expect(response.headers.get("Age")).toBe("30");
      expect(response.headers.has("set-cookie")).toBe(false);
      expect(response.headers.has("location")).toBe(false);
      expect((await response.arrayBuffer()).byteLength).toBe(65535);
      expect(fetchImpl).toHaveBeenCalledWith(
        new URL(input.url),
        expect.objectContaining({
          addresses: [{ address: "203.0.114.10", family: 4 }],
          method: "POST",
          redirect: "manual",
          headers: expect.objectContaining({
            "Content-Type": mime,
            Accept: mime,
          }),
          body: Buffer.alloc(4096),
        }),
      );
      for (const [path, body] of [
        ["/doh", "x".repeat(8193)],
        ["/fetch", "x".repeat(4097)],
      ] as const) {
        const bad = await fetch(base + path, { method: "POST", body });
        expect(bad.status).toBe(502);
        expect(bad.headers.get("X-Vault-Relay-Error")).toBe(
          "REQUEST_TOO_LARGE",
        );
      }
      expect(fetchImpl).toHaveBeenCalledOnce();
    });
  });
  it.each([11, 4097])(
    "T14 rejects %i byte queries and noncanonical base64",
    async (size) => {
      const fetchImpl = vi.fn();
      for (const query of [
        Buffer.alloc(size).toString("base64"),
        dohInput.query + "!",
      ])
        await expect(
          fetchRemoteDoh(
            { ...dohInput, query },
            { fetchImpl, resolver: publicResolver },
          ),
        ).rejects.toThrow("REQUEST_BODY");
      expect(fetchImpl).not.toHaveBeenCalled();
    },
  );
  it("isolates allowed ports and rejects mixed address sets", async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(Buffer.alloc(12), { headers: { "Content-Type": mime } }),
    );
    const options = { fetchImpl, resolver: publicResolver };
    const url = "https://dns.example:8443/private";
    await expect(fetchRemoteDoh({ ...dohInput, url }, options)).rejects.toThrow(
      "URL_PORT",
    );
    try {
      vi.stubEnv("RELAY_DOH_PORTS", "8443");
      expect((await fetchRemoteDoh({ ...dohInput, url }, options)).status).toBe(
        200,
      );
      await expect(fetchRemoteSubscription({ url }, options)).rejects.toThrow(
        "URL_PORT",
      );
      await expect(
        fetchRemoteDoh(dohInput, {
          fetchImpl,
          resolver: vi
            .fn()
            .mockResolvedValue([
              { address: "8.8.8.8" },
              { address: "192.168.0.1" },
            ]),
        }),
      ).rejects.toThrow("URL_PRIVATE");
      for (const invalid of ["22", "65536", "1.2", "NaN"]) {
        vi.stubEnv("RELAY_DOH_PORTS", invalid);
        await expect(fetchRemoteDoh(dohInput, options)).rejects.toThrow(
          "URL_PORT",
        );
      }
      expect(fetchImpl).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it.each([302, 403, 500, 200])(
    "discards unsafe upstream bodies and headers (%s)",
    async (status) => {
      const cancel = vi.fn();
      const fetchImpl = vi.fn().mockResolvedValue(
        new Response(new ReadableStream({ cancel }), {
          status,
          headers: {
            Location: dohInput.url,
            "Content-Type": "text/plain",
            "Set-Cookie": "secret",
          },
        }),
      );
      await withRelay(fetchImpl, async (base) => {
        const response = await fetch(base + "/doh", {
          method: "POST",
          body: JSON.stringify(dohInput),
          redirect: "manual",
        });
        expect(response.status).toBe(status === 200 ? 502 : status);
        expect(response.headers.has("location")).toBe(false);
        expect(response.headers.has("set-cookie")).toBe(false);
        expect(await response.text()).not.toContain("private");
        expect(cancel).toHaveBeenCalledOnce();
        expect(fetchImpl).toHaveBeenCalledOnce();
      });
    },
  );
  it("rejects oversized DNS answers", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response(new Uint8Array(65536), {
        headers: { "Content-Type": mime },
      }),
    );
    await expect(
      fetchRemoteDoh(dohInput, { fetchImpl, resolver: publicResolver }),
    ).rejects.toThrow("RESPONSE_TOO_LARGE");
  });
});

// Exercise the production HTTPS adapter without opening any external sockets.
const httpsRequest = vi.hoisted(() => vi.fn());
vi.mock("node:https", () => ({ request: httpsRequest }));
it.each(["fetch", "doh"])(
  "pins %s socket lookup to validated IPs and retains the TLS hostname",
  async (route) => {
    const { Readable } = await import("node:stream");
    const resolver = vi
      .fn()
      .mockResolvedValueOnce([{ address: "8.8.8.8", family: 4 }])
      .mockResolvedValue([{ address: "127.0.0.1", family: 4 }]);
    httpsRequest.mockReset().mockImplementation((url, options, respond) => {
      expect(url.hostname).toBe("dns.example");
      expect(options.agent).toBe(false);
      expect(options.rejectUnauthorized).not.toBe(false);
      const done = vi.fn();
      options.lookup(url.hostname, { all: true }, done);
      expect(done).toHaveBeenCalledWith(null, [
        { address: "8.8.8.8", family: 4 },
      ]);
      options.lookup(url.hostname, { all: false }, done);
      expect(done).toHaveBeenLastCalledWith(null, "8.8.8.8", 4);
      return {
        on: vi.fn(),
        end() {
          const stream = Readable.from([Buffer.alloc(12)], {
            objectMode: false,
          });
          respond(
            Object.assign(stream, {
              statusCode: 200,
              headers: { "content-type": mime },
            }),
          );
        },
      };
    });
    const result =
      route === "doh"
        ? await fetchRemoteDoh(dohInput, { resolver })
        : await fetchRemoteSubscription(
            { url: "https://dns.example/sub" },
            { resolver },
          );
    expect(result.body.byteLength).toBe(12);
    expect(httpsRequest).toHaveBeenCalledOnce();
    expect(resolver).toHaveBeenCalledOnce();
  },
);

it("maps pinned /fetch AbortError timeouts to TIMEOUT and decodes uppercase GZIP", async () => {
  const { Readable } = await import("node:stream");
  const { gzipSync } = await import("node:zlib");
  const resolver = vi
    .fn()
    .mockResolvedValue([{ address: "8.8.8.8", family: 4 }]);

  // 1. Timeout during /fetch via pinnedFetch must surface X-Vault-Relay-Error: TIMEOUT.
  httpsRequest.mockReset().mockImplementation((_url, options) => {
    let onError: ((err: unknown) => void) | undefined;
    return {
      on(event: string, handler: (err: unknown) => void) {
        if (event === "error") onError = handler;
      },
      end() {
        const abort = new Error("The operation was aborted");
        abort.name = "AbortError";
        (abort as { cause?: unknown }).cause = new DOMException(
          "The operation was aborted due to timeout",
          "TimeoutError",
        );
        options.signal?.addEventListener("abort", () => onError?.(abort), {
          once: true,
        });
        onError?.(abort);
      },
    };
  });
  const server = createRelayServer({ resolver });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address() as { port: number };
    const timedOut = await fetch(`http://127.0.0.1:${address.port}/fetch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: "https://airport.example/sub",
        timeoutMs: 1000,
      }),
    });
    expect(timedOut.status).toBe(502);
    expect(timedOut.headers.get("x-vault-relay-error")).toBe("TIMEOUT");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  // 2. Uppercase Content-Encoding: GZIP is decoded and header is stripped.
  const zipped = gzipSync(Buffer.from("proxies: []"));
  httpsRequest.mockReset().mockImplementation((_url, _options, respond) => ({
    on: vi.fn(),
    end() {
      const stream = Readable.from([zipped], { objectMode: false });
      respond(
        Object.assign(stream, {
          statusCode: 200,
          headers: {
            "content-type": "text/yaml",
            "content-encoding": "GZIP",
            "content-length": String(zipped.byteLength),
          },
        }),
      );
    },
  }));
  const decoded = await fetchRemoteSubscription(
    { url: "https://airport.example/sub" },
    { resolver },
  );
  expect(new TextDecoder().decode(decoded.body)).toBe("proxies: []");
  expect(decoded.headers.has("content-encoding")).toBe(false);
  expect(decoded.headers.has("content-length")).toBe(false);
});

it("uses a single deadline across redirects and forwards only final subscription metadata", async () => {
  const fetchImpl = vi
    .fn()
    .mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: {
          Location: "https://cdn.example/sub",
          "Subscription-Userinfo": "total=1",
        },
      }),
    )
    .mockResolvedValueOnce(
      new Response("yaml", {
        headers: {
          "Subscription-Userinfo": "up=10; down=20; total=200",
          "Profile-Update-Interval": "12",
          "Profile-Web-Page-Url": "https://portal.example",
          "Set-Cookie": "secret",
          "Content-Disposition": "private",
        },
      }),
    );
  await withRelay(fetchImpl, async (base) => {
    const response = await fetch(base + "/fetch", {
      method: "POST",
      body: JSON.stringify({ url: "https://airport.example/sub" }),
    });
    expect(await response.text()).toBe("yaml");
    expect(response.headers.get("subscription-userinfo")).toBe(
      "up=10; down=20; total=200",
    );
    expect(response.headers.get("profile-update-interval")).toBe("12");
    expect(response.headers.get("profile-web-page-url")).toBe(
      "https://portal.example",
    );
    expect(response.headers.get("x-vault-upstream-host")).toBe("cdn.example");
    expect(response.headers.has("set-cookie")).toBe(false);
    expect(response.headers.has("content-disposition")).toBe(false);
    expect(fetchImpl.mock.calls[0]![1].signal).toBe(
      fetchImpl.mock.calls[1]![1].signal,
    );
  });
});

it.each([fetchRemoteSubscription, fetchRemoteDoh])(
  "never connects after client cancellation during DNS (%s)",
  async (run) => {
    const client = new AbortController();
    const fetchImpl = vi.fn();
    const resolver = vi.fn(async () => {
      client.abort();
      return [{ address: "8.8.8.8", family: 4 }];
    });
    await expect(
      run(
        { ...dohInput, url: "https://airport.example/sub" },
        { fetchImpl, resolver, clientSignal: client.signal },
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchImpl).not.toHaveBeenCalled();
  },
);

it.each(["0, 0", "", "-1", "invalid"])(
  "preserves DNS packets with malformed Age %j without TTL reuse",
  async (age) => {
    const packet = encode({
      id: 0,
      type: "response",
      questions: [{ name: "node.example", type: "A" }],
      answers: [{ name: "node.example", type: "A", ttl: 120, data: "8.8.8.8" }],
    });
    const fetchImpl = vi.fn(
      async () =>
        new Response(new Uint8Array(packet), {
          headers: { "Content-Type": mime, Age: age },
        }),
    );
    await withRelay(fetchImpl, async (base) => {
      const relay = {
        fetch: async (_url: string, init: RequestInit) => {
          const res = await fetch(base + "/doh", init);
          expect(res.headers.get("Age")).toBe("2147483647");
          return res;
        },
      } as unknown as Fetcher;
      const resolver = new WorkerDnsResolver({
        routing: { mode: "relay", relay },
      });
      expect(
        await resolver.resolveA({
          domain: "node.example",
          endpoints: [dohInput.url],
        }),
      ).toMatchObject({ ip: "8.8.8.8", ttl: 0 });
    });
  },
);

it.each([401, 429])(
  "preserves HTTP %d without consuming the upstream rejection page",
  async (status) => {
    const cancel = vi.fn();
    const fetchImpl = vi.fn(
      async () =>
        new Response(new ReadableStream({ cancel }), {
          status,
          headers: {
            "Content-Length": "99999999",
            "Subscription-Userinfo": "total=1",
          },
        }),
    );
    await withRelay(fetchImpl, async (base) => {
      const res = await fetch(base + "/fetch", {
        method: "POST",
        body: JSON.stringify({ url: "https://airport.example/sub" }),
      });
      expect(res.status).toBe(status);
      expect(await res.text()).toBe("");
      expect(res.headers.has("subscription-userinfo")).toBe(false);
      expect(cancel).toHaveBeenCalledOnce();
    });
  },
);

it.each([fetchRemoteSubscription, fetchRemoteDoh])(
  "rejects partial upstream payloads in %s",
  async (run) => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(Buffer.alloc(12), {
          status: 206,
          headers: { "Content-Type": mime },
        }),
    );
    await expect(
      run(
        { ...dohInput, url: "https://airport.example/sub" },
        { fetchImpl, resolver: publicResolver },
      ),
    ).rejects.toThrow("RESPONSE_BODY");
  },
);
